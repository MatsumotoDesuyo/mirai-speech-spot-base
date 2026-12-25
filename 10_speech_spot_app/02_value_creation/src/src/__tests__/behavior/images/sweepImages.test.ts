/**
 * 振る舞いテスト: 画像の掃除の流れ (SweepImagesUseCase。#123)
 *
 * 仕様根拠:
 *   - ImageManagement.md の「置き場から消す」(IS-05〜IS-07)
 *   - 計画 (#123 の 8048200383) の「2. 掃除の作り」: 一覧 → DB の読み → 規則 → (消すモードで、止める照らしに当たらなければ)
 *     候補ごとに DB を引き直してから 1 本ずつ消す。数えるだけのモードでは置き場にも DB にも書かない
 *
 * 置き場は偽物 (一覧を返し、消した key を記録する)、DB の参照も偽物 (helpers/inMemoryRepositories.ts)。
 */
import { describe, it, expect, beforeEach } from 'vitest';
import type { IImageObjectStore, StoredImageObject } from '@/domain/repositories/IImageObjectStore';
import { ImageObjectDeleteTimeoutError, ImageObjectStoreError } from '@/domain/repositories/IImageObjectStore';
import { ImageReferenceReadError } from '@/domain/repositories/IImageReferenceRepository';
import {
  ImageSweepConfigError,
  MISSING_REFERENCE_LIMIT,
  sha256OfKeys,
  SweepImagesUseCase,
  type ImageSweepMode,
} from '@/application/usecases/SweepImagesUseCase';
import { InMemoryImageReferenceRepository } from '../../helpers/inMemoryRepositories';

const BASE = 'https://r2.example.com';
const HOUR = 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 25, 12, 0, 0);
const url = (key: string) => `${BASE}/${key}`;
const LIVE = 'spots/1766600000000-live.jpg';
const ORPHAN_A = 'spots/1766400000000-a.jpg';
const ORPHAN_B = 'spots/1766400000001-b.jpg';

class FakeStore implements IImageObjectStore {
  objects: StoredImageObject[] = [];
  readonly deleted: string[] = [];
  /** 消すときに投げる key */
  readonly failingKeys = new Set<string>();
  /** 消すときに時間切れにする key */
  readonly timeoutKeys = new Set<string>();
  failingList = false;
  readonly calls: string[] = [];

  async listSpotObjects(): Promise<StoredImageObject[]> {
    this.calls.push('list');
    if (this.failingList) throw new ImageObjectStoreError('置き場の一覧を読めなかった');
    return this.objects;
  }

  async deleteSpotObject(key: string): Promise<void> {
    this.calls.push(`delete ${key}`);
    if (this.failingKeys.has(key)) throw new ImageObjectStoreError('置き場の object を消せなかった');
    if (this.timeoutKeys.has(key)) throw new ImageObjectDeleteTimeoutError('置き場の object の消しが時間切れになった');
    this.deleted.push(key);
  }
}

let store: FakeStore;
let refs: InMemoryImageReferenceRepository;

function run(mode: ImageSweepMode, imagePublicUrl: string | undefined = BASE) {
  return new SweepImagesUseCase(refs, store, imagePublicUrl, mode, () => NOW).execute();
}

beforeEach(() => {
  store = new FakeStore();
  refs = new InMemoryImageReferenceRepository();
  store.objects = [
    { key: LIVE, lastModifiedMs: NOW - 99 * HOUR },
    { key: ORPHAN_B, lastModifiedMs: NOW - 30 * HOUR },
    { key: ORPHAN_A, lastModifiedMs: NOW - 30 * HOUR },
  ];
  refs.snapshot = { readAt: '2026-12-25 12:00:00.000000', currentUrls: [url(LIVE)], historyRefs: [] };
});

describe('画像の掃除の流れ (SweepImagesUseCase)', () => {
  it('IS-07: 数えるだけのモードでは、候補を数えるが、引き直しも消しもしない', async () => {
    const result = await run('count');

    expect(store.calls).toEqual(['list']);
    expect(refs.rechecks).toEqual([]);
    expect(result).toMatchObject({
      mode: 'count',
      aborts: [],
      recheckFailed: false,
      recheckStopped: false,
      deletedKeys: [],
    });
    expect(result.counts).toMatchObject({
      listed: 3,
      referencedObjects: 1,
      candidates: 2,
      candidatesNeverReferenced: 2,
      deleted: 0,
    });
    expect(result.deletedKeysSha256).toBe(sha256OfKeys([]));
  });

  it('IS-07: 消すモードでは、候補を key の順に、引き直してから 1 本ずつ消す。消した key の並びの sha256 を返す', async () => {
    const result = await run('delete');

    expect(store.calls).toEqual(['list', `delete ${ORPHAN_A}`, `delete ${ORPHAN_B}`]);
    expect(refs.rechecks).toEqual(['2026-12-25 12:00:00.000000', '2026-12-25 12:00:00.000000']); // 候補ごとに、読んだ時刻以後を読み直す
    expect(result.deletedKeys).toEqual([ORPHAN_A, ORPHAN_B]);
    expect(result.deletedKeysSha256).toBe(sha256OfKeys([ORPHAN_A, ORPHAN_B]));
    expect(result.deletedKeysSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(result.counts).toMatchObject({ deleted: 2, skippedRecheck: 0, failed: 0 });
  });

  it('IS-06: 引き直しで、読んだ後に指された (か、その key を持つ写しが書かれた) object は消さない (key で照らす)', async () => {
    refs.addedCurrentUrls.push(url(ORPHAN_A.toUpperCase().replace('SPOTS/', 'spots/'))); // 大小の字だけ違う形で指された
    refs.addedHistoryUrls.push(`${url(ORPHAN_B)}?v=1`); // 決まった形でない形で指して外した
    const result = await run('delete');

    expect(store.deleted).toEqual([]);
    expect(result.counts).toMatchObject({ deleted: 0, skippedRecheck: 2 });
  });

  it('IS-06: 引き直しで、今の画像に決まった形でない URL (読んだ後に入った) を見つけたら、そこで止める (必須 1)', async () => {
    refs.addedCurrentUrls.push(`${url(ORPHAN_A)}?v=1`);
    const result = await run('delete');

    expect(store.deleted).toEqual([]);
    expect(result.recheckStopped).toBe(true);
    expect(result.counts).toMatchObject({ deleted: 0, skippedRecheck: 0 });
  });

  it('IS-06: 引き直しで DB を読めなければ、そこで止める (それまでに消した分は返す)', async () => {
    store.objects.push({ key: 'spots/1766400000002-c.jpg', lastModifiedMs: NOW - 30 * HOUR });
    let calls = 0;
    const original = refs.readReferencesSince.bind(refs);
    refs.readReferencesSince = async (since) => {
      calls++;
      if (calls === 2) throw new ImageReferenceReadError('画像の参照を引き直せなかった');
      return original(since);
    };
    const result = await run('delete');

    expect(store.deleted).toEqual([ORPHAN_A]);
    expect(result.recheckFailed).toBe(true);
    expect(result.deletedKeys).toEqual([ORPHAN_A]);
  });

  it('消せなかった object は数えて、残りは続ける', async () => {
    store.failingKeys.add(ORPHAN_A);
    const result = await run('delete');

    expect(store.deleted).toEqual([ORPHAN_B]);
    expect(result.counts).toMatchObject({ deleted: 1, failed: 1 });
    expect(result.deletedKeys).toEqual([ORPHAN_B]);
  });

  it('消しが時間切れになったら、その回はそこで止め (残りを消さない)、その key を「消えたか分からない」として返す (レビュー 2 回目の任意 2)', async () => {
    store.objects.push({ key: 'spots/1766400000002-c.jpg', lastModifiedMs: NOW - 30 * HOUR });
    store.timeoutKeys.add(ORPHAN_B);
    const result = await run('delete');

    expect(store.calls).toEqual(['list', `delete ${ORPHAN_A}`, `delete ${ORPHAN_B}`]); // c は消しに行かない
    expect(result.deletedKeys).toEqual([ORPHAN_A]); // 消えたか分からない key は、消した key と sha256 に入れない
    expect(result.deletedKeysSha256).toBe(sha256OfKeys([ORPHAN_A]));
    expect(result.uncertainKeys).toEqual([ORPHAN_B]);
    expect(result.counts).toMatchObject({ candidates: 3, deleted: 1, failed: 0, uncertain: 1 });
  });

  it('IS-05: 消すモードでも、止める照らしに当たれば 1 本も消さない (引き直しもしない)', async () => {
    refs.snapshot.currentUrls.push('https://images.example.org/spots/x.jpg');
    const result = await run('delete');

    expect(result.aborts).toEqual(['unmappable-reference']);
    expect(store.calls).toEqual(['list']);
    expect(refs.rechecks).toEqual([]);
    expect(result.counts.candidates).toBe(2);
  });

  it(`IS-05: 指されているのに無い画像の上限は、消すモードでだけ照らす (今の上限は ${MISSING_REFERENCE_LIMIT})`, async () => {
    refs.snapshot.currentUrls.push(url('spots/gone.jpg'));
    const counted = await run('count');
    const deleting = await run('delete');

    expect(MISSING_REFERENCE_LIMIT).toBe(0);
    expect(counted.aborts).toEqual([]);
    expect(counted.counts.missingReferenced).toBe(1);
    expect(deleting.aborts).toEqual(['missing-references']);
    expect(store.deleted).toEqual([]);
  });

  it('置き場の一覧か DB を読めなければ投げる (消さない)', async () => {
    store.failingList = true;
    await expect(run('delete')).rejects.toBeInstanceOf(ImageObjectStoreError);

    store.failingList = false;
    refs.failing = true;
    await expect(run('delete')).rejects.toBeInstanceOf(ImageReferenceReadError);
    expect(store.deleted).toEqual([]);
  });

  it('画像の公開の URL が無いか URL の形でなければ、置き場に触れずに投げる', async () => {
    for (const value of [undefined, '', 'not a url']) {
      await expect(new SweepImagesUseCase(refs, store, value, 'delete', () => NOW).execute()).rejects.toBeInstanceOf(
        ImageSweepConfigError,
      );
    }
    expect(store.calls).toEqual([]);
  });
});
