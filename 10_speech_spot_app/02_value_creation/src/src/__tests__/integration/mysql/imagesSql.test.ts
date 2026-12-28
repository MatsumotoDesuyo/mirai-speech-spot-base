/**
 * 結合テスト: 既にある画像の URL を替える SQL (db/images/lib/sql.mjs。#24・#26 の段 5)
 *
 * 根拠: #24・#26 の計画 (#24 の 7999407205 の 5) と MO の決め H (updated_at を上げる)・L (履歴の中の古い URL も替える)。
 * 本番の mysql の CLI と同じく、1 つの接続で SQL のファイルを頭から流す (誤りで止まったら、接続を閉じて transaction を取り消す)。
 * 留めるもの:
 *   - spots の並びが新しい URL になり、updated_at が上がる。変える前の行が履歴に 1 行足される (古い URL を持つ)。
 *   - 前からある履歴の中の古い URL が、並びの位置のまま新しい URL になる。台帳に無い URL と、緯度・経度の小数は 1 ulp も変わらない。
 *   - 今の並びが台帳と違う spot がある・同じ回を 2 度流す・上限の外の位置に古い URL がある・回の外の spot が古い URL を指す、のどれでも、
 *     何も変わらずに止まる (誤り 1146)。誤りで止まらずに続きを流す形 (mysql の --force と source の形) と、途中で繋ぎ直した形でも、何も変わらない。
 *   - 回の外の spot の履歴は替えない (照らしの SQL の old_in_history_all に出る)。
 *   - 流した出力に行が出ない (spot の id を出さない)。逆向きの SQL で戻る。照らしの SQL の数が見込みと合う。schema_migrations に何も残らない。
 */
import { describe, it, expect, beforeEach } from 'vitest';
import mysql from 'mysql2/promise';
import type { RowDataPacket } from 'mysql2/promise';
import { hasTestDb, resetSchema } from './testDb';
import { batchSql, verifySql } from '../../../../db/images/lib/sql.mjs';

const BASE = 'https://images.example.com';
const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const C = '33333333-3333-4333-8333-333333333333'; // 回に入れない spot
const old = (s: string) => `${BASE}/spots/1700000000000-${s}.jpg`;
const NEW = {
  a1: `${BASE}/spots/1800000000001-aaaaaaa1-0000-4000-8000-000000000000.jpg`,
  a2: `${BASE}/spots/1800000000002-aaaaaaa2-0000-4000-8000-000000000000.jpg`,
  b1: `${BASE}/spots/1800000000003-bbbbbbb1-0000-4000-8000-000000000000.jpg`,
};
const ITEMS = [
  { spotId: A, oldImages: [old('a1'), old('a2')], newImages: [NEW.a1, NEW.a2] },
  { spotId: B, oldImages: [old('b1')], newImages: [NEW.b1] },
];
// 17 桁の小数 (JSON の字から読み直すと 1 ulp ずれうる値の形)
const LAT = 35.681236718297344;
const LNG = 139.76712344912381;

async function connect() {
  return mysql.createConnection({
    host: process.env.TEST_DB_HOST,
    port: Number(process.env.TEST_DB_PORT),
    user: process.env.TEST_DB_USER,
    password: process.env.TEST_DB_PASSWORD,
    database: process.env.TEST_DB_NAME,
    multipleStatements: true,
    flags: ['-IGNORE_SPACE'],
  });
}

/** mysql の CLI と同じ流し方: 頭から流し、誤りなら接続を閉じる (transaction は取り消される)。誤りの番号を返す */
async function runFile(sql: string): Promise<number | null> {
  const c = await connect();
  try {
    await c.query(sql);
    return null;
  } catch (e) {
    return (e as { errno?: number }).errno ?? -1;
  } finally {
    await c.end();
  }
}

/** SQL のファイルを文に分ける (文は行の末の ; で終わる。頭の注記の行は外す) */
function statements(sql: string): string[] {
  const out: string[] = [];
  let cur: string[] = [];
  for (const line of sql.split('\n')) {
    if (cur.length === 0 && (line.startsWith('--') || line.trim() === '')) continue;
    cur.push(line);
    if (line.endsWith(';')) {
      out.push(cur.join('\n'));
      cur = [];
    }
  }
  return out;
}

/**
 * 誤りで止まらずに続きを流す形 (mysql の --force と、対話の source の形)。connections に分けて流すと、途中で繋ぎ直した形になる
 * (前の接続を閉じて、次の接続で続きを流す)。誤りの番号と、行を返した文の数を返す
 */
async function runContinuing(
  sql: string,
  split: number[] = [],
  init?: string,
): Promise<{ errors: number[]; rowsReturned: number }> {
  const all = statements(sql);
  const cuts = [0, ...split, all.length];
  const errors: number[] = [];
  let rowsReturned = 0;
  for (let k = 0; k < cuts.length - 1; k++) {
    const c = await connect();
    try {
      if (init) await c.query(init); // 接続の既定の設定 (サーバーの既定が違う形を作る)
      for (const st of all.slice(cuts[k], cuts[k + 1])) {
        try {
          const [res] = await c.query(st);
          if (Array.isArray(res) && res.length > 0) rowsReturned++;
        } catch (e) {
          errors.push((e as { errno?: number }).errno ?? -1);
        }
      }
    } finally {
      await c.end();
    }
  }
  return { errors, rowsReturned };
}

async function q<T = RowDataPacket>(sql: string, params: unknown[] = []): Promise<T[]> {
  const c = await connect();
  try {
    await c.query('SET NAMES utf8mb4 COLLATE utf8mb4_0900_bin');
    const [rows] = await c.query<RowDataPacket[]>(sql, params);
    return rows as T[];
  } finally {
    await c.end();
  }
}

async function seed() {
  await resetSchema();
  const insertSpot =
    'INSERT INTO spots (id, title, rating, lat, lng, car_accessibility, images, updated_at) VALUES (?, ?, 5, ?, ?, ?, CAST(? AS JSON), ?)';
  await q(insertSpot, [
    A,
    'a',
    LAT,
    LNG,
    'allowed',
    JSON.stringify([old('a1'), old('a2')]),
    '2026-01-01 00:00:00.000000',
  ]);
  await q(insertSpot, [B, 'b', LAT, LNG, 'allowed', JSON.stringify([old('b1')]), '2026-01-01 00:00:00.000000']);
  await q(insertSpot, [C, 'c', LAT, LNG, 'allowed', JSON.stringify([old('c1')]), '2026-01-01 00:00:00.000000']);
  const hist =
    "INSERT INTO spot_history (id, spot_id, snapshot, operation) VALUES (?, ?, JSON_OBJECT('id', ?, 'lat', CAST(? AS DOUBLE), 'lng', CAST(? AS DOUBLE), 'images', CAST(? AS JSON)), ?)";
  // A の前の版: 並びの位置が今と違う (a2 が 0 番)、台帳に無い画像 (外した画像) を含む
  await q(hist, [
    'a0000000-0000-4000-8000-000000000001',
    A,
    A,
    LAT,
    LNG,
    JSON.stringify([old('a2'), old('gone'), old('a1')]),
    'INSERT',
  ]);
  await q(hist, ['a0000000-0000-4000-8000-000000000002', A, A, LAT, LNG, JSON.stringify([old('a1')]), 'UPDATE']);
  await q(hist, ['b0000000-0000-4000-8000-000000000001', B, B, LAT, LNG, JSON.stringify([old('b1')]), 'INSERT']);
  await q(hist, ['c0000000-0000-4000-8000-000000000001', C, C, LAT, LNG, JSON.stringify([old('c1')]), 'INSERT']);
}

const images = async (id: string) =>
  (await q<{ images: string[] }>('SELECT images FROM spots WHERE id = ?', [id]))[0].images;
const historyOf = async (id: string) =>
  q<{ id: string; operation: string; images: string[]; lat: number; lng: number }>(
    "SELECT id, operation, snapshot->'$.images' AS images, CAST(snapshot->'$.lat' AS DOUBLE) AS lat, CAST(snapshot->'$.lng' AS DOUBLE) AS lng FROM spot_history WHERE spot_id = ? ORDER BY created_at, id",
    [id],
  );
const verify = async () =>
  Object.fromEntries(
    (
      await q<{ k: string; n: number }>(verifySql({ batch: 'trial', items: ITEMS }).split('\n').slice(2).join('\n'))
    ).map((r) => [r.k, Number(r.n)]),
  );

describe.skipIf(!hasTestDb)('#24・#26: 画像の URL を替える SQL (結合)', () => {
  beforeEach(seed);

  it('前向き: spots は新しい URL、updated_at が上がり、変える前の行が履歴に足され、前からの履歴の古い URL は位置のまま替わる', async () => {
    expect(await verify()).toMatchObject({
      batch_spots: 2,
      batch_images_total: 3,
      batch_images_new: 0,
      batch_images_old: 3,
      old_in_spots: 3,
      old_in_history: 4,
      new_in_history: 0,
    });
    const before = await q<{ id: string; u: string }>(
      'SELECT id, DATE_FORMAT(updated_at, "%Y-%m-%d %H:%i:%s.%f") AS u FROM spots',
    );
    expect(await runFile(batchSql({ batch: 'trial', items: ITEMS }).sql)).toBeNull();

    expect(await images(A)).toEqual([NEW.a1, NEW.a2]);
    expect(await images(B)).toEqual([NEW.b1]);
    expect(await images(C)).toEqual([old('c1')]); // 回の外は変わらない
    const after = await q<{ id: string; u: string }>(
      'SELECT id, DATE_FORMAT(updated_at, "%Y-%m-%d %H:%i:%s.%f") AS u FROM spots',
    );
    const u = (rows: { id: string; u: string }[], id: string) => rows.find((r) => r.id === id)!.u;
    expect(u(after, A) > u(before, A)).toBe(true);
    expect(u(after, C)).toBe(u(before, C));

    const ha = await historyOf(A);
    expect(ha).toHaveLength(3);
    // 前からの行: 位置のまま新しい URL に。台帳に無い URL はそのまま
    expect(ha.find((h) => h.operation === 'INSERT')!.images).toEqual([NEW.a2, old('gone'), NEW.a1]);
    expect(ha.filter((h) => h.operation === 'UPDATE').map((h) => h.images)).toContainEqual([NEW.a1]);
    // いま足した変える前の行: 古い URL を持つ
    expect(ha.filter((h) => h.operation === 'UPDATE').map((h) => h.images)).toContainEqual([old('a1'), old('a2')]);
    for (const h of [...ha, ...(await historyOf(B)), ...(await historyOf(C))]) {
      expect(h.lat).toBe(LAT); // 1 ulp も変わらない
      expect(h.lng).toBe(LNG);
    }
    expect((await historyOf(C))[0].images).toEqual([old('c1')]);
    expect(await verify()).toMatchObject({
      batch_spots: 2,
      batch_images_total: 3,
      batch_images_new: 3,
      batch_images_old: 0,
      old_in_spots: 0,
      old_in_history: 3,
      new_in_history: 4,
    });
    expect(await q('SELECT version FROM schema_migrations WHERE version LIKE "n24-%"')).toHaveLength(0);
  });

  it('今の並びが台帳と違う spot がある (流す前に投稿者が直した) と、何も変わらずに止まる', async () => {
    await q('UPDATE spots SET images = CAST(? AS JSON) WHERE id = ?', [JSON.stringify([old('b1'), old('x')]), B]);
    const before = await q('SELECT id, images, updated_at FROM spots ORDER BY id');
    const histBefore = await q('SELECT id, snapshot FROM spot_history ORDER BY id');
    expect(await runFile(batchSql({ batch: 'trial', items: ITEMS }).sql)).toBe(1146); // 照らしの NULL
    expect(await q('SELECT id, images, updated_at FROM spots ORDER BY id')).toEqual(before);
    expect(await q('SELECT id, snapshot FROM spot_history ORDER BY id')).toEqual(histBefore);
    expect(await q('SELECT version FROM schema_migrations WHERE version LIKE "n24-%"')).toHaveLength(0);
  });

  it('同じ回を 2 度流しても、2 度目は何も変えずに止まる', async () => {
    const sql = batchSql({ batch: 'trial', items: ITEMS }).sql;
    expect(await runFile(sql)).toBeNull();
    const snap = await q('SELECT id, images, updated_at FROM spots ORDER BY id');
    const hist = await q('SELECT id, snapshot FROM spot_history ORDER BY id');
    expect(await runFile(sql)).toBe(1146);
    expect(await q('SELECT id, images, updated_at FROM spots ORDER BY id')).toEqual(snap);
    expect(await q('SELECT id, snapshot FROM spot_history ORDER BY id')).toEqual(hist);
  });

  it('履歴の中の、上限 (10) の外の位置に古い URL があると、何も変えずに止まる', async () => {
    const many = Array.from({ length: 10 }, (_, i) => old(`f${i}`)).concat([old('a1')]);
    await q(
      "INSERT INTO spot_history (id, spot_id, snapshot, operation) VALUES ('a0000000-0000-4000-8000-000000000009', ?, JSON_OBJECT('images', CAST(? AS JSON)), 'UPDATE')",
      [A, JSON.stringify(many)],
    );
    const before = await q('SELECT id, images FROM spots ORDER BY id');
    expect(await runFile(batchSql({ batch: 'trial', items: ITEMS }).sql)).toBe(1146);
    expect(await q('SELECT id, images FROM spots ORDER BY id')).toEqual(before);
  });

  it('逆向きの SQL で、spots と前からの履歴が古い URL に戻る (戻したことも履歴に残る)', async () => {
    expect(await runFile(batchSql({ batch: 'trial', items: ITEMS }).sql)).toBeNull();
    expect(await runFile(batchSql({ batch: 'trial', items: ITEMS, reverse: true }).sql)).toBeNull();
    expect(await images(A)).toEqual([old('a1'), old('a2')]);
    expect(await images(B)).toEqual([old('b1')]);
    const ha = await historyOf(A);
    expect(ha).toHaveLength(4);
    expect(ha.find((h) => h.operation === 'INSERT')!.images).toEqual([old('a2'), old('gone'), old('a1')]);
    for (const h of ha) {
      expect(h.lat).toBe(LAT);
      expect(h.lng).toBe(LNG);
    }
    expect(await verify()).toMatchObject({
      batch_images_new: 0,
      batch_images_old: 3,
      old_in_spots: 3,
      new_in_history: 3,
    });
  });

  const snapshot = async () => ({
    spots: await q('SELECT id, images, updated_at FROM spots ORDER BY id'),
    history: await q('SELECT id, snapshot FROM spot_history ORDER BY id'),
    migrations: await q('SELECT version FROM schema_migrations ORDER BY version'),
  });

  it('誤りで止まらずに続きを流す形 (--force・source) でも、照らしが合わなければ何も変わらない (サーバーの側で ROLLBACK を選ぶ)', async () => {
    await q('UPDATE spots SET images = CAST(? AS JSON) WHERE id = ?', [JSON.stringify([old('b1'), old('x')]), B]);
    const before = await snapshot();
    for (const reverse of [false, true]) {
      const r = await runContinuing(batchSql({ batch: 'trial', items: ITEMS, reverse }).sql);
      expect(r.errors).toContain(1146); // 合わなかったことは誤りで知らせる
      expect(await snapshot()).toEqual(before);
    }
  });

  it('途中で接続が切れて繋ぎ直した形 (続きを新しい接続で流す) でも、何も変わらない', async () => {
    const before = await snapshot();
    const sql = batchSql({ batch: 'trial', items: ITEMS }).sql;
    const n = statements(sql).length;
    for (const cut of [5, Math.floor(n / 2), n - 8]) {
      const r = await runContinuing(sql, [cut]);
      expect(r.errors).toContain(1146);
      expect(await snapshot()).toEqual(before);
    }
  });

  it('照らしが合わないとき、どの文の所で繋ぎ直しても (切れた文から新しい接続で流し直す)、何も変わらない (前向き・逆向き)', async () => {
    // 印 (@n24_run) を立てる文と、transaction を外さない印 (autocommit = 0) を同じ文にしているので、印を立てる文が新しい接続で流し直されても、
    // 書く文は自動の確定にならない
    await q('UPDATE spots SET images = CAST(? AS JSON) WHERE id = ?', [JSON.stringify([old('b1'), old('x')]), B]);
    const before = await snapshot();
    for (const reverse of [false, true]) {
      const sql = batchSql({ batch: 'trial', items: ITEMS, reverse }).sql;
      const n = statements(sql).length;
      for (let cut = 1; cut < n; cut++) {
        const r = await runContinuing(sql, [cut]);
        expect(r.errors.length, `切る所 ${cut}`).toBeGreaterThan(0);
        expect(await snapshot(), `切る所 ${cut}`).toEqual(before);
      }
    }
  }, 120_000);

  it('正しい前提で、どの文の所で繋ぎ直しても、何も変わらないか全部替わるかのどちらか (新しい接続の既定の時刻帯が UTC でなくても updated_at は UTC)', async () => {
    const sql = batchSql({ batch: 'trial', items: ITEMS }).sql;
    const n = statements(sql).length;
    const BEFORE = { batch_images_new: 0, batch_images_old: 3, old_in_spots: 3, old_in_history: 4, new_in_history: 0 };
    const AFTER = { batch_images_new: 3, batch_images_old: 0, old_in_spots: 0, old_in_history: 3, new_in_history: 4 };
    const outcomes: string[] = [];
    // 頭の設定と印の文の所、spot の文の中、終わりの確定の前後 (後ろから 11 文が確定と誤りの文)
    for (const cut of [1, 2, 3, 4, Math.floor(n / 2), ...Array.from({ length: 11 }, (_, i) => n - 11 + i)]) {
      await seed();
      await runContinuing(sql, [cut], "SET time_zone = '+09:00'");
      const v = await verify();
      const hist = Number((await q<{ c: number }>('SELECT COUNT(*) AS c FROM spot_history'))[0].c);
      if (v.batch_images_new === 0) {
        expect(v, `切る所 ${cut}`).toMatchObject(BEFORE);
        expect(hist, `切る所 ${cut}`).toBe(4);
        outcomes.push('before');
      } else {
        expect(v, `切る所 ${cut}`).toMatchObject(AFTER);
        expect(hist, `切る所 ${cut}`).toBe(6);
        const [{ d }] = await q<{ d: number }>(
          'SELECT MAX(ABS(TIMESTAMPDIFF(SECOND, updated_at, UTC_TIMESTAMP(6)))) AS d FROM spots WHERE id IN (?, ?)',
          [A, B],
        );
        expect(Number(d), `切る所 ${cut}`).toBeLessThan(600);
        outcomes.push('after');
      }
    }
    // 印の文より前で切れた形と、確定の後で切れた形は替わる。spot の文の中で切れた形は変わらない
    expect(outcomes.slice(0, 2)).toEqual(['after', 'after']);
    expect(outcomes.slice(2, 5)).toEqual(['before', 'before', 'before']);
    expect(outcomes.at(-1)).toBe('after');
  }, 120_000);

  it('PREPARE が通らない形 (prepared statement の上限など) で続きを流しても、確定しない (合わない前提でも正しい前提でも何も変わらない)', async () => {
    // サーバーが PREPARE を断る形を、PREPARE の文を通らない文に替えて作る (誤りで止まらずに続きを流す、--force・source の形)
    const broken = (sql: string) =>
      sql
        .split('\n')
        .map((l) =>
          /^PREPARE n24_(end|fail) FROM @n24_(end|fail);$/.test(l)
            ? l.replace(/FROM @n24_\w+;$/, "FROM 'NOT A STATEMENT';")
            : l,
        )
        .join('\n');
    const fwd = broken(batchSql({ batch: 'trial', items: ITEMS }).sql);
    const rev = broken(batchSql({ batch: 'trial', items: ITEMS, reverse: true }).sql);
    expect(fwd).toContain("PREPARE n24_end FROM 'NOT A STATEMENT';");
    const unchanged = async (sql: string) => {
      const before = await snapshot();
      const r = await runContinuing(sql);
      expect(r.errors.length).toBeGreaterThan(0);
      expect(await snapshot()).toEqual(before);
    };
    // 正しい前提: COMMIT の文が動かないので、条件なしの ROLLBACK で取り消され、次の autocommit = 1 も確定にならない
    await unchanged(fwd);
    // 合わない前提 (流す前に投稿者が直した)
    await q('UPDATE spots SET images = CAST(? AS JSON) WHERE id = ?', [JSON.stringify([old('b1'), old('x')]), B]);
    await unchanged(fwd);
    // 逆向き: ふつうに前向きを流した後に、正しい前提と合わない前提で
    await seed();
    expect(await runFile(batchSql({ batch: 'trial', items: ITEMS }).sql)).toBeNull();
    await unchanged(rev);
    await q('UPDATE spots SET images = CAST(? AS JSON) WHERE id = ?', [JSON.stringify([NEW.b1, old('x')]), B]);
    await unchanged(rev);
  });

  it('流した出力に行が出ない (行の鍵は INTO で取る。spot の id を出さない)', async () => {
    const r = await runContinuing(batchSql({ batch: 'trial', items: ITEMS }).sql);
    expect(r.errors).toEqual([]);
    expect(r.rowsReturned).toBe(0);
    expect(await images(A)).toEqual([NEW.a1, NEW.a2]);
  });

  it('回の外の spot が回の古い URL を指していると、何も変えずに止まる', async () => {
    await q('UPDATE spots SET images = CAST(? AS JSON) WHERE id = ?', [JSON.stringify([old('c1'), old('a2')]), C]);
    const before = await snapshot();
    expect(await runFile(batchSql({ batch: 'trial', items: ITEMS }).sql)).toBe(1146);
    expect(await snapshot()).toEqual(before);
  });

  it('回の外の spot の履歴にある回の古い URL は替えない (照らしの SQL の old_in_history_all に出る)', async () => {
    await q(
      "INSERT INTO spot_history (id, spot_id, snapshot, operation) VALUES ('c0000000-0000-4000-8000-000000000002', ?, JSON_OBJECT('images', CAST(? AS JSON)), 'UPDATE')",
      [C, JSON.stringify([old('a1')])],
    );
    expect(await runFile(batchSql({ batch: 'trial', items: ITEMS }).sql)).toBeNull();
    const hc = await historyOf(C);
    expect(hc.map((h) => h.images)).toContainEqual([old('a1')]);
    expect(await verify()).toMatchObject({ old_in_history: 3, old_in_history_all: 4 });
  });
});
