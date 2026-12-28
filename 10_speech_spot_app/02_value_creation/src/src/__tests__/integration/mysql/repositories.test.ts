/**
 * 結合テスト: MySQL のリポジトリ (#73)。TEST_DB_* があるときだけ走る (testDb.ts)。
 *
 * 留めるもの: migration が platform と同じ権限の利用者で、本番の当て方と同じ sql_mode で当たる、接続の照合順序と時刻帯、
 * 履歴の写し (前の trigger と同じ結果)、updated_at、ROLLBACK、同じ id の同時の削除、編集の途中の削除、開いた後に画像が変わった編集、時刻の形、JSON の行き来、UTC の 0 時の数え、FK。
 */
import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import type { RowDataPacket } from 'mysql2/promise';
import { hasTestDb, resetSchema } from './testDb';
import { getPool } from '@/infrastructure/db/pool';
import { getSpotRepository, getApiKeyRepository, getApiAccessLogRepository } from '@/infrastructure/repositories';
import { Spot } from '@/domain/models/spot/Spot';
import type { SpotUpdateResult } from '@/domain/repositories/ISpotRepository';
import { AccessLogWriteError } from '@/domain/repositories/IApiAccessLogRepository';
import { describeError } from '@/lib/describeError';
import { toDbDateTime, startOfTodayUtc } from '@/infrastructure/db/timestamps';

const API_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?\+00:00$/;

function newSpot(overrides: Partial<Parameters<typeof Spot.create>[0]> = {}): Spot {
  return Spot.create({
    title: '駅前 "広場"\n2 行目 \\ 😀',
    description: null,
    rating: 7,
    lat: 35.68123456789012,
    lng: 139.76712345678901,
    carAccessibility: 'brief_stop',
    bestTime: [14, 8, 10],
    audienceAttributes: ['ファミリー', '主婦'],
    imageUrls: [
      'https://r2.example.com/spots/1764400000000-a.jpg',
      'https://r2.example.com/spots/1712345678901-写真 テスト.jpg',
    ],
    ...overrides,
  });
}

async function rows<T extends RowDataPacket>(sql: string, params: unknown[] = []): Promise<T[]> {
  const [r] = await getPool().query<T[]>(sql, params);
  return r;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * spots の行を読むか消す文が、count 本そろって走っている (行の鍵を待っている) まで待つ (#107 のレビュー 1 回目の任意 2)。
 * 同じ利用者の接続は、PROCESSLIST で見える (PROCESS の権限は要らない)。prepared statement は COMMAND が Execute で、INFO に文が出る。
 */
async function waitForStatementsOnSpots(count: number): Promise<void> {
  for (let i = 0; i < 250; i++) {
    const [r] = await rows<RowDataPacket>(
      "SELECT COUNT(*) AS n FROM information_schema.PROCESSLIST WHERE ID <> CONNECTION_ID() AND COMMAND IN ('Query', 'Execute') AND INFO LIKE '%FROM spots WHERE id%'",
    );
    if (Number(r.n) >= count) return;
    await sleep(20);
  }
  throw new Error(`spots の行を待つ文が ${count} 本そろわない`);
}

describe.skipIf(!hasTestDb)('MySQL のリポジトリ (結合)', () => {
  beforeEach(async () => {
    await resetSchema();
  });

  afterAll(async () => {
    if (hasTestDb) await getPool().end();
  });

  describe('migration と接続', () => {
    it('0001 が当たり、表は 5 つとも utf8mb4_0900_bin', async () => {
      const tables = await rows<RowDataPacket>(
        'SELECT TABLE_NAME AS t, TABLE_COLLATION AS c FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() ORDER BY TABLE_NAME',
      );
      expect(tables.map((r) => r.t)).toEqual([
        'api_access_logs',
        'api_keys',
        'schema_migrations',
        'spot_history',
        'spots',
      ]);
      expect(new Set(tables.map((r) => r.c))).toEqual(new Set(['utf8mb4_0900_bin']));
      expect((await rows<RowDataPacket>('SELECT version FROM schema_migrations')).map((r) => r.version)).toEqual([
        '0001',
      ]);
    });

    it('migration を当てる接続の sql_mode はサーバーの既定のまま (本番で当てる mysql の CLI と同じ。IGNORE_SPACE なし。#129)', async () => {
      const { files, sessionSqlMode, globalSqlMode } = await resetSchema();
      expect(files.length).toBeGreaterThan(0);
      expect(sessionSqlMode).not.toContain('IGNORE_SPACE');
      expect(sessionSqlMode).toBe(globalSqlMode);
    });

    it('接続の照合順序は utf8mb4_0900_bin (値どうしの比べも字のまま)、時刻帯は +00:00、sql_mode はサーバーの既定', async () => {
      const [r] = await rows<RowDataPacket>(
        "SELECT @@collation_connection AS coll, @@session.time_zone AS tz, @@session.sql_mode AS mode, 'は' = 'ば' AS ha_ba, 'a' = 'A' AS a_a",
      );
      expect(r.coll).toBe('utf8mb4_0900_bin');
      expect(r.tz).toBe('+00:00');
      expect(String(r.mode)).not.toContain('IGNORE_SPACE');
      expect(String(r.mode)).toContain('STRICT_TRANS_TABLES');
      expect(Number(r.ha_ba)).toBe(0);
      expect(Number(r.a_a)).toBe(0);
    });

    it('trigger と関数は作れない (platform の利用者の権限)', async () => {
      await expect(
        getPool().query('CREATE TRIGGER t_probe BEFORE UPDATE ON spots FOR EACH ROW SET NEW.title = NEW.title'),
      ).rejects.toThrow();
      await expect(getPool().query('CREATE FUNCTION f_probe() RETURNS INT DETERMINISTIC RETURN 1')).rejects.toThrow();
    });
  });

  describe('spots と履歴', () => {
    it('作る: 行と、入れた行の写し (INSERT) を残す。読むと値が戻り、時刻は API の形', async () => {
      const repo = getSpotRepository();
      const { id } = await repo.insert(newSpot());

      const [item] = await repo.findAllForMap();
      expect(item.id).toBe(id);
      expect(item.title).toBe('駅前 "広場"\n2 行目 \\ 😀');
      expect(item.best_time).toEqual([8, 10, 14]);
      expect(item.audience_attributes).toEqual(['主婦', 'ファミリー']);
      expect(item.images).toEqual([
        'https://r2.example.com/spots/1764400000000-a.jpg',
        'https://r2.example.com/spots/1712345678901-写真 テスト.jpg',
      ]);
      expect(item.lat).toBe(35.68123456789012);
      expect(item.lng).toBe(139.76712345678901);
      expect(item.created_at).toMatch(API_TIME);

      const history = await rows<RowDataPacket>('SELECT spot_id, snapshot, operation FROM spot_history');
      expect(history).toHaveLength(1);
      expect(history[0].operation).toBe('INSERT');
      expect(history[0].spot_id).toBe(id);
      expect(history[0].snapshot).toEqual(item);
    });

    it('変える: 変える前の行の写し (UPDATE) を残し、updated_at を進める (値が変わらない更新でも)', async () => {
      const repo = getSpotRepository();
      const { id } = await repo.insert(newSpot());
      const [before] = await repo.findAllForMap();
      await sleep(5);

      const same = Spot.forUpdate(id, {
        title: before.title,
        description: null,
        rating: 7,
        lat: before.lat,
        lng: before.lng,
        carAccessibility: 'brief_stop',
        bestTime: before.best_time ?? [],
        audienceAttributes: before.audience_attributes ?? [],
        images: before.images,
      });
      await repo.update(same, before.images);

      const [after] = await repo.findAllForMap();
      expect(after.updated_at > before.updated_at).toBe(true);
      expect(after.created_at).toBe(before.created_at);
      const history = await rows<RowDataPacket>("SELECT snapshot FROM spot_history WHERE operation = 'UPDATE'");
      expect(history).toHaveLength(1);
      expect(history[0].snapshot).toEqual(before);
    });

    it('変える: id を返す。無い id は何も変えずに null (#121)、形の違う id は「データベースの更新に失敗しました」。履歴は変えた分だけ', async () => {
      const repo = getSpotRepository();
      const input = {
        title: 't',
        description: null,
        rating: 5,
        lat: 0,
        lng: 0,
        carAccessibility: 'allowed',
        bestTime: [],
        audienceAttributes: [],
        images: [],
      };
      const { id } = await repo.insert(newSpot());

      await expect(repo.update(Spot.forUpdate(id.toUpperCase(), input), [])).resolves.toEqual({ id }); // 小文字にして照らし、小文字の id を返す
      await expect(repo.update(Spot.forUpdate('00000000-0000-4000-8000-000000000000', input), [])).resolves.toBeNull();
      await repo.delete(id);
      await expect(repo.update(Spot.forUpdate(id, input), [])).resolves.toBeNull(); // もう消した id
      // 今ある画像を送っても null (消されたスポットを開いたままの画面は、たいてい画像を持つ。行が無いことを、画像の照らしより先に見る。#121・#123 のレビュー 1 回目の推奨 2)
      const [image] = newSpot().toInsertRecord().images as string[];
      await expect(repo.update(Spot.forUpdate(id, { ...input, images: [image] }), [image])).resolves.toBeNull();
      await expect(
        repo.update(Spot.forUpdate('00000000-0000-4000-8000-000000000000', { ...input, images: [image] }), [image]),
      ).resolves.toBeNull();
      await expect(repo.update(Spot.forUpdate('not-a-uuid', input), [])).rejects.toThrow(
        'データベースの更新に失敗しました',
      );
      const history = await rows<RowDataPacket>('SELECT operation FROM spot_history');
      expect(history.map((r) => r.operation).sort()).toEqual(['DELETE', 'INSERT', 'UPDATE']);
      expect(await rows<RowDataPacket>('SELECT id FROM spots')).toHaveLength(0);
    });

    it('変える: 行の鍵を待つ間に行が消されると、何も変えずに null。UPDATE の履歴は無い (編集の途中の削除。#121)', async () => {
      const repo = getSpotRepository();
      const { id } = await repo.insert(newSpot());

      // 3 つ目の接続で行を押さえ、編集が鍵を待つのを見てから、その接続で行を消して COMMIT する
      const holder = await getPool().getConnection();
      let update: Promise<SpotUpdateResult>;
      try {
        await holder.beginTransaction();
        await holder.query('SELECT id FROM spots WHERE id = ? FOR UPDATE', [id]);
        update = repo.update(
          Spot.forUpdate(id, {
            title: '編集',
            description: null,
            rating: 5,
            lat: 0,
            lng: 0,
            carAccessibility: 'allowed',
            bestTime: [],
            audienceAttributes: [],
            images: [],
          }),
          [],
        );
        await waitForStatementsOnSpots(1);
        await holder.query('DELETE FROM spots WHERE id = ?', [id]);
        await holder.commit();
      } catch (err) {
        await holder.rollback(); // 鍵を放す (待ちがそろわずに落ちたとき)
        throw err;
      } finally {
        holder.release();
      }

      await expect(update).resolves.toBeNull();
      expect(await rows<RowDataPacket>('SELECT id FROM spots')).toHaveLength(0);
      expect((await rows<RowDataPacket>('SELECT operation FROM spot_history')).map((r) => r.operation)).toEqual([
        'INSERT',
      ]);
    }, 30_000); // 鍵を待つ文がそろわないとき (waitForStatementsOnSpots は 250 回問い合わせて投げる。問い合わせが遅いと 5 秒より長くかかる)、test の時間切れより先に、その誤りで落ちるように。上限は #120 の後のほかの test (30 秒) とそろえる

    it('変える: 画面が今ある画像として送った URL が今の行に全部あれば変え、無いものがあれば何も変えずに images-changed。UPDATE の履歴は変えた分だけ (#123)', async () => {
      const repo = getSpotRepository();
      const a = 'https://r2.example.com/spots/1764400000000-a.jpg';
      const b = 'https://r2.example.com/spots/1712345678901-写真 テスト.jpg';
      const n = 'https://r2.example.com/spots/1764400000002-n.jpg';
      const { id } = await repo.insert(newSpot()); // 画像は [a, b]
      const [before] = await repo.findAllForMap();
      const edit = (images: string[]) =>
        Spot.forUpdate(id, {
          title: '編集',
          description: null,
          rating: 5,
          lat: 0,
          lng: 0,
          carAccessibility: 'allowed',
          bestTime: [],
          audienceAttributes: [],
          images,
        });

      // 今の行に無い URL (外された・替わった・ほかの spot の。字の大小が違うものも別の URL) を含むと、何も変えない
      for (const kept of [[a, n], [a.replace('-a.jpg', '-A.jpg')]]) {
        await expect(repo.update(edit([...kept]), kept)).resolves.toBe('images-changed');
      }
      expect(await repo.findAllForMap()).toEqual([before]);
      expect(await rows<RowDataPacket>("SELECT id FROM spot_history WHERE operation = 'UPDATE'")).toHaveLength(0);

      // 今ある画像の一部を外し、並べ替え、新しい画像を足すのは変える
      await expect(repo.update(edit([b, n]), [b])).resolves.toEqual({ id });
      const [after] = await repo.findAllForMap();
      expect(after.images).toEqual([b, n]);
      expect(
        (await rows<RowDataPacket>("SELECT snapshot FROM spot_history WHERE operation = 'UPDATE'")).map(
          (r) => r.snapshot,
        ),
      ).toEqual([before]);

      // 変えた後は、外した a を今ある画像として送ると拒む (開いたままの古い画面)
      await expect(repo.update(edit([a, b]), [a, b])).resolves.toBe('images-changed');
      expect(await repo.findAllForMap()).toEqual([after]);
    });

    it('変える: 今ある画像を並べ替えるだけの保存も変える (今ある画像は今の行の一部であればよく、順は問わない。#123 のレビュー 1 回目の推奨 1)', async () => {
      const repo = getSpotRepository();
      const a = 'https://r2.example.com/spots/1764400000000-a.jpg';
      const b = 'https://r2.example.com/spots/1712345678901-写真 テスト.jpg';
      const { id } = await repo.insert(newSpot()); // 画像は [a, b]
      const [before] = await repo.findAllForMap();
      expect(before.images).toEqual([a, b]);

      const reordered = Spot.forUpdate(id, {
        title: before.title,
        description: null,
        rating: 7,
        lat: before.lat,
        lng: before.lng,
        carAccessibility: 'brief_stop',
        bestTime: before.best_time ?? [],
        audienceAttributes: before.audience_attributes ?? [],
        images: [b, a],
      });
      await expect(repo.update(reordered, [b, a])).resolves.toEqual({ id });

      const [after] = await repo.findAllForMap();
      expect(after.images).toEqual([b, a]);
      expect(
        (await rows<RowDataPacket>("SELECT snapshot FROM spot_history WHERE operation = 'UPDATE'")).map(
          (r) => r.snapshot,
        ),
      ).toEqual([before]);
    });

    it('変える: 行の鍵を待つ間に画像が外されると、何も変えずに images-changed。UPDATE の履歴は無い (同時の編集。#123)', async () => {
      const repo = getSpotRepository();
      const a = 'https://r2.example.com/spots/1764400000000-a.jpg';
      const b = 'https://r2.example.com/spots/1712345678901-写真 テスト.jpg';
      const { id } = await repo.insert(newSpot()); // 画像は [a, b]

      // 3 つ目の接続で行を押さえ、編集が鍵を待つのを見てから、その接続で b を外して COMMIT する
      const holder = await getPool().getConnection();
      let update: Promise<SpotUpdateResult>;
      try {
        await holder.beginTransaction();
        await holder.query('SELECT id FROM spots WHERE id = ? FOR UPDATE', [id]);
        update = repo.update(
          Spot.forUpdate(id, {
            title: '編集',
            description: null,
            rating: 5,
            lat: 0,
            lng: 0,
            carAccessibility: 'allowed',
            bestTime: [],
            audienceAttributes: [],
            images: [a, b],
          }),
          [a, b],
        );
        await waitForStatementsOnSpots(1);
        await holder.query('UPDATE spots SET images = CAST(? AS JSON) WHERE id = ?', [JSON.stringify([a]), id]);
        await holder.commit();
      } catch (err) {
        await holder.rollback(); // 鍵を放す (待ちがそろわずに落ちたとき)
        throw err;
      } finally {
        holder.release();
      }

      await expect(update).resolves.toBe('images-changed');
      const [after] = await repo.findAllForMap();
      expect(after.images).toEqual([a]);
      expect(after.title).not.toBe('編集');
      expect((await rows<RowDataPacket>('SELECT operation FROM spot_history')).map((r) => r.operation)).toEqual([
        'INSERT',
      ]);
    }, 30_000); // 上の「行の鍵を待つ間に行が消される」と同じ上限

    it('変える: 途中で落ちたら ROLLBACK し、行も履歴も前のまま', async () => {
      const repo = getSpotRepository();
      const { id } = await repo.insert(newSpot());
      const [before] = await repo.findAllForMap();

      const tooLong = Spot.forUpdate(id, {
        title: 'あ'.repeat(70000), // TEXT (65,535 バイト) に入らない
        description: null,
        rating: 7,
        lat: 0,
        lng: 0,
        carAccessibility: 'allowed',
        bestTime: [],
        audienceAttributes: [],
        images: [],
      });
      await expect(repo.update(tooLong, [])).rejects.toThrow('データベースの更新に失敗しました');

      const [after] = await repo.findAllForMap();
      expect(after).toEqual(before);
      expect(await rows<RowDataPacket>("SELECT id FROM spot_history WHERE operation = 'UPDATE'")).toHaveLength(0);
    });

    it('消す: 消す前の行の写し (DELETE) を残して消し、true を返す。無い id は何も変えずに false (#107)、形の違う id は「削除に失敗しました」', async () => {
      const repo = getSpotRepository();
      const { id } = await repo.insert(newSpot());
      const [before] = await repo.findAllForMap();

      await expect(repo.delete(id.toUpperCase())).resolves.toBe(true);
      expect(await repo.findAllForMap()).toEqual([]);
      const history = await rows<RowDataPacket>(
        "SELECT spot_id, snapshot FROM spot_history WHERE operation = 'DELETE'",
      );
      expect(history).toHaveLength(1);
      expect(history[0].spot_id).toBe(id);
      expect(history[0].snapshot).toEqual(before);

      await expect(repo.delete('00000000-0000-4000-8000-000000000000')).resolves.toBe(false);
      await expect(repo.delete(id)).resolves.toBe(false); // もう消した id
      await expect(repo.delete('not-a-uuid')).rejects.toThrow('削除に失敗しました');
      expect(await rows<RowDataPacket>('SELECT id FROM spot_history')).toHaveLength(2); // INSERT と DELETE だけ
    });

    it('消す: 途中で落ちたら ROLLBACK し「削除に失敗しました」。行は残り、DELETE の履歴は無い (#107 のレビュー 1 回目の任意 1)', async () => {
      const repo = getSpotRepository();
      const { id } = await repo.insert(newSpot());
      const [before] = await repo.findAllForMap();
      // この test の間だけ、DELETE の履歴を表の CHECK で拒ませる (表は次の test の前に作り直される)
      await getPool().query(
        "ALTER TABLE spot_history ADD CONSTRAINT spot_history_no_delete_for_test CHECK (operation <> 'DELETE')",
      );

      await expect(repo.delete(id)).rejects.toThrow('削除に失敗しました');

      expect(await repo.findAllForMap()).toEqual([before]);
      expect(await rows<RowDataPacket>("SELECT id FROM spot_history WHERE operation = 'DELETE'")).toHaveLength(0);
    });

    it('消す: 同じ id を同時に 2 つ消すと、1 つだけが消して true、もう 1 つは false。DELETE の履歴は 1 行 (行の鍵。#107 のレビュー 1 回目の任意 2)', async () => {
      const repo = getSpotRepository();
      const { id } = await repo.insert(newSpot());

      // 3 つ目の接続で行を押さえ、2 つの削除が鍵を待つのを見てから放す (2 つを必ず重ねる)
      const holder = await getPool().getConnection();
      let deletes: Promise<boolean[]>;
      try {
        await holder.beginTransaction();
        await holder.query('SELECT id FROM spots WHERE id = ? FOR UPDATE', [id]);
        deletes = Promise.all([repo.delete(id), repo.delete(id.toUpperCase())]);
        await waitForStatementsOnSpots(2);
      } finally {
        await holder.rollback(); // 鍵を放す (待ちがそろわずに落ちたときも)
        holder.release();
      }
      const results = await deletes;

      expect([...results].sort()).toEqual([false, true]);
      expect(
        (await rows<RowDataPacket>("SELECT spot_id FROM spot_history WHERE operation = 'DELETE'")).map(
          (r) => r.spot_id,
        ),
      ).toEqual([id]);
      expect(await rows<RowDataPacket>('SELECT id FROM spots')).toHaveLength(0);
    });

    it('写しの小数は行と同じ double (MySQL が JSON の字から読むと 1 ulp ずれる 17 桁の値でも。#77)', async () => {
      const lat1 = 29.131741019051802;
      const lng1 = 127.34961919324151;
      const lat2 = 30.567891008890562;
      const lng2 = 127.79176573708591;
      // 前提: この 4 つは、JSON の字から読むとずれる値 (MySQL 8.4.13 で確かめた)
      const [plain] = await rows<RowDataPacket>('SELECT CAST(? AS JSON) AS j', [
        JSON.stringify([lat1, lng1, lat2, lng2]),
      ]);
      expect(plain.j).not.toEqual([lat1, lng1, lat2, lng2]);

      const repo = getSpotRepository();
      const { id } = await repo.insert(newSpot({ lat: lat1, lng: lng1 }));
      const [created] = await repo.findAllForMap();
      expect([created.lat, created.lng]).toEqual([lat1, lng1]);
      await repo.update(
        Spot.forUpdate(id, {
          title: 't',
          description: null,
          rating: 7,
          lat: lat2,
          lng: lng2,
          carAccessibility: 'allowed',
          bestTime: [],
          audienceAttributes: [],
          images: [],
        }),
        [],
      );
      const [updated] = await repo.findAllForMap();
      await repo.delete(id);

      const history = await rows<RowDataPacket>('SELECT operation, snapshot FROM spot_history');
      const snap = (op: string) => history.find((h) => h.operation === op)?.snapshot;
      expect(snap('INSERT')).toEqual(created);
      expect(snap('UPDATE')).toEqual(created);
      expect(snap('DELETE')).toEqual(updated);
      expect([snap('DELETE').lat, snap('DELETE').lng]).toEqual([lat2, lng2]);
    });

    it('一覧: created_at の新しい順。NULL の配列はそのまま (外部 API の古い順と、NULL の配列を Spot に直すのは use case。actions.test.ts と getSpotsApi.test.ts)', async () => {
      const repo = getSpotRepository();
      const first = await repo.insert(newSpot({ title: '一', bestTime: [], audienceAttributes: [], imageUrls: [] }));
      await sleep(5);
      const second = await repo.insert(newSpot({ title: '二' }));

      const map = await repo.findAllForMap();
      expect(map.map((s) => s.id)).toEqual([second.id, first.id]);
      expect(map[1].best_time).toBeNull();
      expect(map[1].audience_attributes).toBeNull();
      expect(map[1].images).toEqual([]);
    });

    it('表の CHECK と JSON の形 (DB の側の守り)', async () => {
      await expect(
        getPool().query(
          "INSERT INTO spots (id, title, rating, lat, lng, car_accessibility) VALUES ('00000000-0000-4000-8000-000000000001', 't', 11, 0, 0, 'allowed')",
        ),
      ).rejects.toThrow();
      await expect(
        getPool().query(
          "INSERT INTO spots (id, title, rating, lat, lng, car_accessibility) VALUES ('00000000-0000-4000-8000-000000000001', 't', 5, 0, 0, 'Allowed')",
        ),
      ).rejects.toThrow();
      await expect(
        getPool().query(
          "INSERT INTO spots (id, title, rating, lat, lng, car_accessibility, images) VALUES ('00000000-0000-4000-8000-000000000001', 't', 5, 0, 0, 'allowed', '{}')",
        ),
      ).rejects.toThrow();
    });
  });

  describe('API キーと利用の記録', () => {
    it('作る・hash で引く・切り替える (updated_at を進める)', async () => {
      const keys = getApiKeyRepository();
      await keys.insert({ appName: 'アプリ', keyHash: 'a'.repeat(64), keyPrefix: 'mssb_aaaaaaaa' });

      const found = await keys.findByHash('a'.repeat(64));
      expect(found).toMatchObject({ appName: 'アプリ', isActive: true });
      expect(await keys.findByHash('b'.repeat(64))).toBeNull();
      expect(await keys.findByHash('A'.repeat(64))).toBeNull(); // 字のまま比べる

      const [before] = await keys.findAllWithTodayUsage();
      await sleep(5);
      await keys.updateActiveStatus(found!.id, false);
      const [after] = await keys.findAllWithTodayUsage();
      expect(after.isActive).toBe(false);
      expect(after.updatedAt > before.updatedAt).toBe(true);
      expect(after.createdAt).toMatch(API_TIME);

      await expect(keys.updateActiveStatus('not-a-uuid', true)).rejects.toThrow('APIキーの更新に失敗しました');
      await expect(keys.insert({ appName: 'x', keyHash: 'a'.repeat(64), keyPrefix: 'p' })).rejects.toThrow(
        'APIキーの作成に失敗しました',
      );
    });

    it('今日 (UTC の 0 時から) の成功だけを数える。境の前は数えない', async () => {
      const keys = getApiKeyRepository();
      const logs = getApiAccessLogRepository();
      await keys.insert({ appName: 'app', keyHash: 'c'.repeat(64), keyPrefix: 'mssb_cccccccc' });
      const key = (await keys.findByHash('c'.repeat(64)))!;

      await logs.insert({ apiKeyId: key.id, responseStatus: 200, ipAddress: '203.0.113.7' });
      await logs.insert({ apiKeyId: key.id, responseStatus: 429, ipAddress: null });
      const today = startOfTodayUtc();
      const justBefore = new Date(today.getTime() - 1);
      await getPool().execute(
        'INSERT INTO api_access_logs (id, api_key_id, accessed_at, response_status) VALUES (UUID(), ?, ?, 200), (UUID(), ?, ?, 200)',
        [key.id, `${toDbDateTime(justBefore).slice(0, 19)}.999999`, key.id, toDbDateTime(today)],
      );

      expect(await logs.countTodaySuccessful(key.id)).toBe(2); // 今の 200 と、0 時ちょうどの 200
      const [withUsage] = await keys.findAllWithTodayUsage();
      expect(withUsage.todayAccessCount).toBe(2);
      const ips = await rows<RowDataPacket>('SELECT ip_address FROM api_access_logs WHERE response_status = 429');
      expect(ips[0].ip_address).toBeNull();
    });

    it('無い鍵への記録は FK で入らず、AccessLogWriteError を投げる (記録の失敗を飲み込まない。#119)', async () => {
      const logs = getApiAccessLogRepository();
      const err = await logs
        .insert({ apiKeyId: '00000000-0000-4000-8000-000000000000', responseStatus: 200, ipAddress: null })
        .then(
          () => undefined,
          (e: unknown) => e,
        );
      expect(err).toBeInstanceOf(AccessLogWriteError);
      expect(describeError(err)).toBe('AccessLogWriteError (code: ER_NO_REFERENCED_ROW_2)');
      expect(await rows<RowDataPacket>('SELECT id FROM api_access_logs')).toHaveLength(0);
    });
  });
});
