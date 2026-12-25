/**
 * 結合テスト: 画像の参照の読み (MySqlImageReferenceRepository) と、掃除の流れ (SweepImagesUseCase) を本物の MySQL で (#123)。
 * TEST_DB_* があるときだけ走る (testDb.ts)。
 *
 * 留めるもの: 履歴は本物のリポジトリ (MySqlSpotRepository) の作る・変える・消すで書く。
 * - spots の今の画像と、履歴の写しの画像 (時刻と操作) を、1 つの読みの取引で読む。日本語・空白の URL も字のまま
 * - 引き直し (isReferencedSince): 今の行が指すか、読んだ後に書いた写しが持つか (字のまま。大小の違う字は別)
 * - 掃除の流れ: 場面 1 (削除) は 1 時間、場面 2 (編集で外す) は 24 時間、場面 3・4 (指されたことが無い) は 24 時間の後に候補になり、
 *   ほかのスポットが指す画像は消さない。置き場は偽物 (消した key を記録する)
 */
import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import type { RowDataPacket } from 'mysql2/promise';
import { hasTestDb, resetSchema } from './testDb';
import { getPool } from '@/infrastructure/db/pool';
import { getImageReferenceRepository, getSpotRepository } from '@/infrastructure/repositories';
import { Spot } from '@/domain/models/spot/Spot';
import type { IImageObjectStore, StoredImageObject } from '@/domain/repositories/IImageObjectStore';
import { SweepImagesUseCase } from '@/application/usecases/SweepImagesUseCase';

const BASE = 'https://r2.example.com';
const HOUR = 60 * 60 * 1000;
const url = (key: string) => `${BASE}/${key}`;

function newSpot(imageUrls: string[]): Spot {
  return Spot.create({
    title: '掃除の結合',
    description: null,
    rating: 7,
    lat: 35.68,
    lng: 139.76,
    carAccessibility: 'allowed',
    bestTime: [],
    audienceAttributes: [],
    imageUrls,
  });
}

function edit(id: string, images: string[]): Spot {
  return Spot.forUpdate(id, {
    title: '掃除の結合',
    description: null,
    rating: 7,
    lat: 35.68,
    lng: 139.76,
    carAccessibility: 'allowed',
    bestTime: [],
    audienceAttributes: [],
    images,
  });
}

async function rows<T extends RowDataPacket>(sql: string): Promise<T[]> {
  const [r] = await getPool().query<T[]>(sql);
  return r;
}

class FakeStore implements IImageObjectStore {
  constructor(public objects: StoredImageObject[]) {}
  readonly deleted: string[] = [];
  async listSpotObjects() {
    return this.objects;
  }
  async deleteSpotObject(key: string) {
    this.deleted.push(key);
  }
}

describe.skipIf(!hasTestDb)('画像の参照の読みと掃除 (結合、MySQL)', () => {
  beforeEach(async () => {
    await resetSchema();
  });

  afterAll(async () => {
    if (hasTestDb) await getPool().end();
  });

  it('readSnapshot: spots の今の画像と、履歴の写しの画像を、時刻と操作つきで読む (URL は字のまま)', async () => {
    const spots = getSpotRepository();
    const a = url('spots/1766400000000-a.jpg');
    const b = url('spots/1712345678901-写真 テスト.jpg');
    const { id } = await spots.insert(newSpot([a, b]));
    await spots.update(edit(id, [a]), [a, b]); // b を外す
    const { id: other } = await spots.insert(newSpot([]));
    await spots.delete(other);

    const snapshot = await getImageReferenceRepository().readSnapshot();

    expect(snapshot.currentUrls).toEqual([a]);
    expect(snapshot.readAt).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{6}$/);
    const byOp = (op: string) =>
      snapshot.historyRefs
        .filter((r) => r.operation === op)
        .map((r) => r.url)
        .sort();
    expect(byOp('INSERT')).toEqual([a, b].sort()); // 作るときの写し (画像の無いスポットの写しは画像を持たない)
    expect(byOp('UPDATE')).toEqual([a, b].sort()); // 変える前の行の写し (b を持つ)
    expect(byOp('DELETE')).toEqual([]);
    // 写しの時刻は、履歴の行の created_at (UTC) と同じ
    const [h] = await rows<RowDataPacket>("SELECT created_at FROM spot_history WHERE operation = 'UPDATE'");
    const updateRef = snapshot.historyRefs.find((r) => r.operation === 'UPDATE')!;
    expect(updateRef.createdAtMs).toBe(Date.parse(`${String(h.created_at).replace(' ', 'T')}Z`));
  });

  it('isReferencedSince: 今の行が指せば真。読んだ後に書いた写しが持てば真。前の写しだけなら偽 (字のまま)', async () => {
    const spots = getSpotRepository();
    const refs = getImageReferenceRepository();
    const a = url('spots/1766400000000-a.jpg');
    const b = url('spots/1766400000001-b.jpg');
    const { id } = await spots.insert(newSpot([a, b]));
    await spots.update(edit(id, [a]), [a, b]); // b を外した写し (読む前)
    const { readAt } = await refs.readSnapshot();

    expect(await refs.isReferencedSince([a], readAt)).toBe(true); // 今の行が指す
    expect(await refs.isReferencedSince([b], readAt)).toBe(false); // 読む前の写しだけ
    expect(await refs.isReferencedSince([a.replace('-a.jpg', '-A.jpg')], readAt)).toBe(false); // 大小の違う字は別
    expect(await refs.isReferencedSince([], readAt)).toBe(false);

    await new Promise((resolve) => setTimeout(resolve, 5));
    await spots.update(edit(id, [a, b]), [a]); // 読んだ後に b を戻して、また外す (写しが 2 つ書かれる)
    await spots.update(edit(id, [a]), [a, b]);
    expect(await refs.isReferencedSince([b], readAt)).toBe(true); // 読んだ後の写しが持つ
    expect(await refs.isReferencedSince(['https://r2.example.com/spots/none.jpg', b], readAt)).toBe(true); // どれか 1 つ
  });

  it('掃除: 場面 1〜4 の猶予のとおりに候補になり、ほかのスポットが指す画像は消さない (消すモード、置き場は偽物)', async () => {
    const spots = getSpotRepository();
    const keep = 'spots/1766400000000-keep.jpg'; // 今指されている
    const shared = 'spots/1766400000001-shared.jpg'; // 削除したスポットと、残るスポットの両方が持つ
    const removed = 'spots/1766400000002-removed.jpg'; // 編集で外した (場面 2)
    const deleted = 'spots/1766400000003-deleted.jpg'; // 削除したスポットだけが持つ (場面 1)
    const orphan = 'spots/1766400000004-orphan.jpg'; // 指されたことが無い (場面 3・4)
    const { id: kept } = await spots.insert(newSpot([url(keep), url(shared), url(removed)]));
    await spots.update(edit(kept, [url(keep), url(shared)]), [url(keep), url(shared), url(removed)]);
    const { id: gone } = await spots.insert(newSpot([url(shared), url(deleted)]));
    await spots.delete(gone);

    const written = Date.now();
    const store = () =>
      new FakeStore(
        [keep, shared, removed, deleted, orphan].map((key) => ({ key, lastModifiedMs: written - 2 * HOUR })),
      );
    const sweep = async (afterMs: number) => {
      const s = store();
      const result = await new SweepImagesUseCase(
        getImageReferenceRepository(),
        s,
        BASE,
        'delete',
        () => Date.now() + afterMs,
      ).execute();
      return { deleted: s.deleted, result };
    };

    // 外してすぐ: 指されたことの無い object (上がって 2 時間) も、まだ消さない
    expect((await sweep(0)).deleted).toEqual([]);
    // 1 時間と少し後: 削除で外れた画像だけ
    expect((await sweep(1 * HOUR + 60_000)).deleted).toEqual([deleted]);
    // 24 時間と少し後: 編集で外した画像と、指されたことの無い object も (shared と keep は残る)
    const late = await sweep(24 * HOUR + 60_000);
    expect(late.deleted).toEqual([deleted, removed, orphan].sort());
    expect(late.result.counts).toMatchObject({
      referencedObjects: 2,
      candidatesDeleted: 1,
      candidatesRemoved: 1,
      candidatesNeverReferenced: 1,
    });
    expect(late.result.aborts).toEqual([]);
  });

  it('掃除: 数えるだけのモードでは、候補を数えるが消さない。DB にも書かない', async () => {
    const spots = getSpotRepository();
    await spots.insert(newSpot([url('spots/1766400000000-keep.jpg')]));
    const before = await rows<RowDataPacket>('SELECT COUNT(*) AS n FROM spot_history');
    const s = new FakeStore([
      { key: 'spots/1766400000000-keep.jpg', lastModifiedMs: Date.now() - 48 * HOUR },
      { key: 'spots/1766400000009-orphan.jpg', lastModifiedMs: Date.now() - 48 * HOUR },
    ]);
    const result = await new SweepImagesUseCase(getImageReferenceRepository(), s, BASE, 'count').execute();

    expect(s.deleted).toEqual([]);
    expect(result.counts).toMatchObject({ candidates: 1, deleted: 0 });
    expect(await rows<RowDataPacket>('SELECT COUNT(*) AS n FROM spot_history')).toEqual(before);
  });
});
