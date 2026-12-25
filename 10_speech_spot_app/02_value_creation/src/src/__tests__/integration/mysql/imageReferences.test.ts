/**
 * 結合テスト: 画像の参照の読み (MySqlImageReferenceRepository) と、掃除の流れ (SweepImagesUseCase) を本物の MySQL で (#123)。
 * TEST_DB_* があるときだけ走る (testDb.ts)。
 *
 * 留めるもの: 履歴は本物のリポジトリ (MySqlSpotRepository) の作る・変える・消すで書く。
 * - spots の今の画像と、履歴の写しの画像 (スポット・時刻・操作) を、1 つの読みの取引で読む。日本語・空白の URL も字のまま。
 *   今の画像を読んだ後に、ほかの接続が commit した写しは読まない (READ COMMITTED の DB でも。#123 の PR-B のレビュー 2 回目の任意 1)
 * - 引き直しの読み (readReferencesSince): 今の画像と、読んだ時刻以後の写しの URL。決まった形でない URL が読んだ後に入ると、
 *   掃除は引き直しで止まって消さない (#123 のレビュー 1 回目の必須 1)
 * - 掃除の流れ: 場面 1 (削除) は 1 時間、場面 2 (編集で外す) は 24 時間、場面 3・4 (指されたことが無い) は 24 時間の後に候補になり、
 *   ほかのスポットが指す画像は消さない。置き場は偽物 (消した key を記録する)
 * - 猶予は、key とスポットの組ごとに、その組の一番新しい写しで決め、スポットをまたいでは一番遅いものを取る
 *   (#123 の PR-B のレビュー 2 回目の必須 1 の 5 つの筋書き)。時が経った形は、それまでの写しの時刻を前にずらして作る
 */
import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import type { Pool, PoolConnection, RowDataPacket } from 'mysql2/promise';
import { hasTestDb, resetSchema } from './testDb';
import { getPool } from '@/infrastructure/db/pool';
import { getImageReferenceRepository, getSpotRepository } from '@/infrastructure/repositories';
import { MySqlImageReferenceRepository } from '@/infrastructure/repositories/MySqlImageReferenceRepository';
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

function edit(id: string, images: string[], title = '掃除の結合'): Spot {
  return Spot.forUpdate(id, {
    title,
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

/** それまでの履歴の写しを、ms だけ前にずらす (その後の操作との間に、時が経った形) */
async function ageHistory(ms: number): Promise<void> {
  await getPool().query('UPDATE spot_history SET created_at = created_at - INTERVAL ? MICROSECOND', [ms * 1000]);
}

const pause = () => new Promise((resolve) => setTimeout(resolve, 5));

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
    expect(new Set(snapshot.historyRefs.map((r) => r.spotId))).toEqual(new Set([id])); // 写しのスポット
    // 写しの時刻は、履歴の行の created_at (UTC) と同じ
    const [h] = await rows<RowDataPacket>("SELECT created_at FROM spot_history WHERE operation = 'UPDATE'");
    const updateRef = snapshot.historyRefs.find((r) => r.operation === 'UPDATE')!;
    expect(updateRef.createdAtMs).toBe(Date.parse(`${String(h.created_at).replace(' ', 'T')}Z`));
  });

  it('readSnapshot は一致した写しで読む: 今の画像を読んだ後・履歴を読む前に、ほかの接続が commit した写しは読まない (READ COMMITTED の DB でも。任意 1)', async () => {
    const spots = getSpotRepository();
    const a = url('spots/1766400000000-a.jpg');
    const b = url('spots/1766400000001-b.jpg');
    const { id } = await spots.insert(newSpot([a, b]));
    // 読みの接続を包み、今の画像を読んだ直後に、ほかの接続で b を外して commit する
    const pool = getPool();
    let injected = false;
    const wrapped = {
      query: pool.query.bind(pool),
      getConnection: async () => {
        const connection = await pool.getConnection();
        return {
          query: async (...args: Parameters<PoolConnection['query']>) => {
            const result = await connection.query(...args);
            if (!injected && String(args[0]).startsWith('SELECT j.url FROM spots')) {
              injected = true;
              expect(await spots.update(edit(id, [a]), [a, b])).toEqual({ id });
            }
            return result;
          },
          release: () => connection.release(),
        };
      },
    } as unknown as Pool;

    const snapshot = await new MySqlImageReferenceRepository(wrapped).readSnapshot();

    expect(injected).toBe(true);
    expect(snapshot.currentUrls.sort()).toEqual([a, b].sort());
    // 外した写し (UPDATE) は、取引を始めた後に commit されたので読まない (水準を REPEATABLE READ に決めているため)
    expect(snapshot.historyRefs.map((r) => r.operation)).toEqual(['INSERT', 'INSERT']);
    const [count] = await rows<RowDataPacket>("SELECT COUNT(*) AS n FROM spot_history WHERE operation = 'UPDATE'");
    expect(Number(count.n)).toBe(1); // 外した写しは書かれている
  });

  it('readReferencesSince: 今の画像の URL と、読んだ時刻以後の写しの URL を、字のまま読む', async () => {
    const spots = getSpotRepository();
    const refs = getImageReferenceRepository();
    const a = url('spots/1766400000000-a.jpg');
    const b = url('spots/1766400000001-b.jpg');
    const { id } = await spots.insert(newSpot([a, b]));
    await spots.update(edit(id, [a]), [a, b]); // b を外した写し (読む前)
    const { readAt } = await refs.readSnapshot();

    expect(await refs.readReferencesSince(readAt)).toEqual({ currentUrls: [a], historyUrls: [] }); // 読む前の写しは入らない

    await new Promise((resolve) => setTimeout(resolve, 5));
    await spots.update(edit(id, [a, `${b}?v=1`]), [a]); // 読んだ後に、b を決まった形でない形で足して、また外す
    await spots.update(edit(id, [a]), [a, `${b}?v=1`]);
    const since = await refs.readReferencesSince(readAt);
    expect(since.currentUrls).toEqual([a]);
    expect(since.historyUrls.sort()).toEqual([a, a, `${b}?v=1`].sort()); // 読んだ後の写し 2 つ (変える前の行)
  });

  it('掃除: 読んだ後に、外して 25 時間たった画像を決まった形でない形 (?v=1) で足すと、引き直しが止めて消さない (必須 1。消すモード)', async () => {
    const spots = getSpotRepository();
    const real = getImageReferenceRepository();
    const keep = 'spots/1766400000000-keep.jpg';
    const target = 'spots/1766400000001-target.jpg';
    const { id } = await spots.insert(newSpot([url(keep), url(target)]));
    await spots.update(edit(id, [url(keep)]), [url(keep), url(target)]); // target を外す
    // 読みの直後に、ほかの人が target を ?v=1 の形で足す (消す直前の引き直しの前)
    const refs = {
      readSnapshot: async () => {
        const snapshot = await real.readSnapshot();
        await spots.update(edit(id, [url(keep), `${url(target)}?v=1`]), [url(keep)]);
        return snapshot;
      },
      readReferencesSince: (since: string) => real.readReferencesSince(since),
    };
    const store = new FakeStore([keep, target].map((key) => ({ key, lastModifiedMs: Date.now() - 48 * HOUR })));
    const result = await new SweepImagesUseCase(refs, store, BASE, 'delete', () => Date.now() + 25 * HOUR).execute();

    expect(result.aborts).toEqual([]); // 読んだ時点では決まった形の参照だけ
    expect(result.recheckStopped).toBe(true);
    expect(store.deleted).toEqual([]);
    // 次の回は、決まった形でない参照で止まる
    const next = await new SweepImagesUseCase(real, store, BASE, 'delete', () => Date.now() + 25 * HOUR).execute();
    expect(next.aborts).toEqual(['noncanonical-reference']);
    expect(store.deleted).toEqual([]);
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

  describe('猶予はスポットごとに、その key を持つ一番新しい写しで決める (レビュー 2 回目の必須 1。消すモード、置き場は偽物)', () => {
    const KEEP = 'spots/1766400000000-keep.jpg'; // 今指されている (DB の画像が 0 の照らしに当たらないように)
    const K = 'spots/1766400000001-k.jpg';
    const MINUTE = 60_000;

    beforeEach(async () => {
      await getSpotRepository().insert(newSpot([url(KEEP)]));
    });

    /** 今から afterMs 後に掃除を流し、消した key と結果を返す (置き場の object は 48 時間前に上がった形) */
    async function sweepAt(afterMs: number) {
      const store = new FakeStore([KEEP, K].map((key) => ({ key, lastModifiedMs: Date.now() - 48 * HOUR })));
      const result = await new SweepImagesUseCase(
        getImageReferenceRepository(),
        store,
        BASE,
        'delete',
        () => Date.now() + afterMs,
      ).execute();
      expect(result.aborts).toEqual([]);
      return { deleted: store.deleted, result };
    }

    it('1. 作る → 題だけ変える (画像は外さない) → 2 時間後に削除: 削除から 1 時間を過ぎたら候補', async () => {
      const spots = getSpotRepository();
      const { id } = await spots.insert(newSpot([url(K)]));
      await pause();
      expect(await spots.update(edit(id, [url(K)], '題だけ変える'), [url(K)])).toEqual({ id });
      await ageHistory(2 * HOUR);
      expect(await spots.delete(id)).toBe(true);

      expect((await sweepAt(1 * HOUR - MINUTE)).deleted).toEqual([]);
      const after = await sweepAt(1 * HOUR + MINUTE);
      expect(after.deleted).toEqual([K]);
      expect(after.result.counts).toMatchObject({ candidatesDeleted: 1, candidatesRemoved: 0 });
    });

    it('2. 作る → 2 時間後に削除: 削除から 1 時間', async () => {
      const spots = getSpotRepository();
      const { id } = await spots.insert(newSpot([url(K)]));
      await ageHistory(2 * HOUR);
      expect(await spots.delete(id)).toBe(true);

      expect((await sweepAt(1 * HOUR - MINUTE)).deleted).toEqual([]);
      expect((await sweepAt(1 * HOUR + MINUTE)).deleted).toEqual([K]);
    });

    it('3. 作る → 2 時間後に画像を外す: 外してから 24 時間 (削除の 1 時間では消さない)', async () => {
      const spots = getSpotRepository();
      const { id } = await spots.insert(newSpot([url(K)]));
      await ageHistory(2 * HOUR);
      expect(await spots.update(edit(id, []), [url(K)])).toEqual({ id });

      expect((await sweepAt(1 * HOUR + MINUTE)).deleted).toEqual([]);
      expect((await sweepAt(24 * HOUR - MINUTE)).deleted).toEqual([]);
      const after = await sweepAt(24 * HOUR + MINUTE);
      expect(after.deleted).toEqual([K]);
      expect(after.result.counts).toMatchObject({ candidatesDeleted: 0, candidatesRemoved: 1 });
    });

    it('4. 作る → 画像を外す → 2 時間後に題だけ変える: 外してから 24 時間 (後の編集で延びも縮みもしない)', async () => {
      const spots = getSpotRepository();
      const { id } = await spots.insert(newSpot([url(K)]));
      await pause();
      expect(await spots.update(edit(id, []), [url(K)])).toEqual({ id });
      await ageHistory(2 * HOUR);
      expect(await spots.update(edit(id, [], '題だけ変える'), [])).toEqual({ id });

      // 外したのは 2 時間前なので、今から 22 時間後に 24 時間になる
      expect((await sweepAt(0)).deleted).toEqual([]);
      expect((await sweepAt(22 * HOUR - MINUTE)).deleted).toEqual([]);
      const after = await sweepAt(22 * HOUR + MINUTE);
      expect(after.deleted).toEqual([K]);
      expect(after.result.counts).toMatchObject({ candidatesRemoved: 1 });
    });

    it('5. 2 つのスポットが同じ画像を指し、片方で画像を外し、2 時間後にもう片方を削除: 遅い方の期限 (外してから 24 時間)', async () => {
      const spots = getSpotRepository();
      const { id: a } = await spots.insert(newSpot([url(K)]));
      const { id: b } = await spots.insert(newSpot([url(K)]));
      expect(await spots.update(edit(b, []), [url(K)])).toEqual({ id: b });
      await ageHistory(2 * HOUR);
      expect(await spots.delete(a)).toBe(true);

      // 削除の期限 (1 時間後) に縮まず、外した期限 (外して 24 時間 = 今から 22 時間後) まで待つ
      expect((await sweepAt(1 * HOUR + MINUTE)).deleted).toEqual([]);
      expect((await sweepAt(22 * HOUR - MINUTE)).deleted).toEqual([]);
      const after = await sweepAt(22 * HOUR + MINUTE);
      expect(after.deleted).toEqual([K]);
      expect(after.result.counts).toMatchObject({ candidatesRemoved: 1, candidatesDeleted: 0 });
    });
  });
});
