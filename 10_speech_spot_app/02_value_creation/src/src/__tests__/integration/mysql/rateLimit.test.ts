/**
 * 結合テスト: 外部 API の 1 日の上限 (鍵ごとに 10 回) を、同時に届いた要求でも守る (#78)。TEST_DB_* があるときだけ走る (testDb.ts)。
 *
 * 留めるもの: 同じ鍵に同時に送った要求のうち、200 はちょうど 10 で、残りは 429 (429 も記録する。R-RL-01)。
 * 前の日の 200 は数えない (R-RL-02)。鍵をまたいで混ざらない。管理の画面の切り替え (同じ鍵の行の錠) と重なっても 500 にならない。
 * 別の pool 2 つ (deploy の入れ替えで並ぶ 2 つのコンテナの形) からでも 10。記録の INSERT だけが落ちたときは、取引を取り消して投げ、
 * route は 500 を返す (記録の無い 200 を返さない。前の確かめの 429 の記録だけは、書けなくても 429。#119)。
 * 隔離の水準は、MySQL 8.4 の既定 (REPEATABLE READ) と READ COMMITTED の両方の mysqld で走らせて、PR に記録する (#78)。
 * 競りは回ごとに揺れうるので、同時の回は繰り返す (ROUNDS)。
 */
import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { NextRequest } from 'next/server';
import mysql from 'mysql2/promise';
import type { RowDataPacket } from 'mysql2/promise';
import { hasTestDb, resetSchema } from './testDb';
import { ApiKeyValue } from '@/domain/models/api-key/ApiKeyValue';
import { AccessLogWriteError } from '@/domain/repositories/IApiAccessLogRepository';
import { describeError } from '@/lib/describeError';
import { toDbDateTime, startOfTodayUtc } from '@/infrastructure/db/timestamps';

const apiRoute = await import('@/app/api/v1/spots/route');
const { getPool, buildPoolOptions, SESSION_SQL } = await import('@/infrastructure/db/pool');
const { getApiKeyRepository, getApiAccessLogRepository } = await import('@/infrastructure/repositories');
const { MySqlApiAccessLogRepository } = await import('@/infrastructure/repositories/MySqlApiAccessLogRepository');

/** 同時の回を繰り返す数 */
const ROUNDS = 3;

let keySeq = 0;

/** 鍵を 1 つ作り、生の鍵と id を返す */
async function newKey(): Promise<{ raw: string; id: string }> {
  keySeq += 1;
  const raw = `mssb_rate-limit-test-${keySeq}`;
  const keys = getApiKeyRepository();
  await keys.insert({
    appName: `上限 ${keySeq}`,
    keyHash: ApiKeyValue.hashOf(raw),
    keyPrefix: `mssb_${String(keySeq).padStart(8, '0')}`,
  });
  const found = await keys.findByHash(ApiKeyValue.hashOf(raw));
  return { raw, id: found!.id };
}

/** 一覧の読みに時間がかかるよう、検査を通る行を入れておく (本番は 679 行。#76 の 7363364946) */
async function seedSpots(n: number): Promise<void> {
  const values = Array.from({ length: n }, (_, i) => [
    `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
    `スポット ${i}`,
    5,
    35 + i / 1000,
    139 + i / 1000,
    'allowed',
  ]);
  await getPool().query('INSERT INTO spots (id, title, rating, lat, lng, car_accessibility) VALUES ?', [values]);
}

/** 同じ鍵で n 本を同時に送り、返った status を数える */
async function burst(raw: string, n: number): Promise<Record<number, number>> {
  const responses = await Promise.all(
    Array.from({ length: n }, () =>
      apiRoute.GET(new NextRequest('http://localhost/api/v1/spots', { headers: { 'X-API-Key': raw } })),
    ),
  );
  const tally: Record<number, number> = {};
  for (const r of responses) tally[r.status] = (tally[r.status] ?? 0) + 1;
  return tally;
}

/** 鍵の、記録の status ごとの数 (今日の分も前の日の分も) */
async function logged(apiKeyId: string, since?: Date): Promise<Record<number, number>> {
  const [rows] = await getPool().query<RowDataPacket[]>(
    'SELECT response_status AS s, COUNT(*) AS n FROM api_access_logs WHERE api_key_id = ? AND accessed_at >= ? GROUP BY response_status',
    [apiKeyId, toDbDateTime(since ?? new Date(0))],
  );
  return Object.fromEntries(rows.map((r) => [Number(r.s), Number(r.n)]));
}

// 同時の回は、同じ鍵の要求を DB の錠で 1 本ずつ流すので時間がかかる (手元の Docker で 60 本 × 3 回が 5.6 秒になった回がある)。
// 既定の 5 秒で切らず、60 秒を待つ
describe.skipIf(!hasTestDb)('外部 API の 1 日の上限 (同時の要求。結合、MySQL)', { timeout: 60_000 }, () => {
  beforeEach(async () => {
    await resetSchema();
    await seedSpots(200);
  });

  afterAll(async () => {
    if (hasTestDb) await getPool().end();
  });

  it('R-RL-01: 同じ鍵に同時に 60 本 → 200 はちょうど 10、残り 50 は 429 (500 は 0)。記録も 200 が 10、429 が 50', async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const key = await newKey();
      const tally = await burst(key.raw, 60);
      expect({ round, tally }).toEqual({ round, tally: { 200: 10, 429: 50 } });
      expect({ round, logged: await logged(key.id) }).toEqual({ round, logged: { 200: 10, 429: 50 } });
    }
  });

  it('R-RL-02: 前の日の 200 が 10、今日の 200 が 9 の鍵に同時に 10 本 → 200 はちょうど 1 (境の前は数えない)', async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const key = await newKey();
      const justBefore = `${toDbDateTime(new Date(startOfTodayUtc().getTime() - 1)).slice(0, 19)}.999999`;
      const now = toDbDateTime(new Date());
      const rows = [
        ...Array.from({ length: 10 }, (_, i) => [
          `10000000-0000-4000-8000-${String(round * 100 + i).padStart(12, '0')}`,
          key.id,
          justBefore,
          200,
        ]),
        ...Array.from({ length: 9 }, (_, i) => [
          `20000000-0000-4000-8000-${String(round * 100 + i).padStart(12, '0')}`,
          key.id,
          now,
          200,
        ]),
      ];
      await getPool().query('INSERT INTO api_access_logs (id, api_key_id, accessed_at, response_status) VALUES ?', [
        rows,
      ]);

      const tally = await burst(key.raw, 10);
      expect({ round, tally }).toEqual({ round, tally: { 200: 1, 429: 9 } });
      expect({ round, today: await logged(key.id, startOfTodayUtc()) }).toEqual({ round, today: { 200: 10, 429: 9 } });
    }
  });

  it('R-RL-01: 2 つの鍵に同時に 30 本ずつ → どちらも 200 はちょうど 10 (鍵をまたいで混ざらない)', async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const a = await newKey();
      const b = await newKey();
      const [ta, tb] = await Promise.all([burst(a.raw, 30), burst(b.raw, 30)]);
      expect({ round, a: ta, b: tb }).toEqual({ round, a: { 200: 10, 429: 20 }, b: { 200: 10, 429: 20 } });
      expect({ round, a: await logged(a.id), b: await logged(b.id) }).toEqual({
        round,
        a: { 200: 10, 429: 20 },
        b: { 200: 10, 429: 20 },
      });
    }
  });

  it('UC-GA-E06 / R-RL-01: 記録を書けない要求 (route を通す) は 200 にならず (500 か、前の確かめの 429)、記録も残らない。ふつうの要求の 200 はちょうど 10 (#119)', async () => {
    const key = await newKey();
    const original = console.error;
    const errors: string[] = [];
    console.error = (...a: unknown[]) => {
      errors.push(a.join(' '));
    };
    let statuses: number[];
    try {
      // 記録を書けない要求 (ip_address の列に入らない長さの X-Forwarded-For) と、ふつうの要求を同時に送る
      const responses = await Promise.all(
        Array.from({ length: 30 }, (_, i) =>
          apiRoute.GET(
            new NextRequest('http://localhost/api/v1/spots', {
              headers: { 'X-API-Key': key.raw, 'X-Forwarded-For': i % 2 === 0 ? 'x'.repeat(70000) : '203.0.113.7' },
            }),
          ),
        ),
      );
      statuses = responses.map((r) => r.status);
    } finally {
      console.error = original;
    }
    // 書けない 15 本は 200 にならない: 数え直しまで進めば 500、前の確かめで上限を超えていれば 429 (その記録は書けなくても 429)。
    // ふつうの 15 本は、200 がちょうど 10 で、残り 5 は 429 (書けない要求は 200 を数えに足さない)
    const bad = statuses.filter((_, i) => i % 2 === 0);
    const ok = statuses.filter((_, i) => i % 2 === 1);
    expect(bad.filter((s) => s !== 500 && s !== 429)).toEqual([]);
    expect({ 200: ok.filter((s) => s === 200).length, 429: ok.filter((s) => s === 429).length }).toEqual({
      200: 10,
      429: 5,
    });
    expect(await logged(key.id)).toEqual({ 200: 10, 429: 5 });
    expect(errors.join('\n')).toContain(
      '[GET /api/v1/spots] 想定外の誤り (api-v1-spots): AccessLogWriteError (code: ER_DATA_TOO_LONG)',
    );
  });

  it('R-RL-01: 同時の要求の間に、管理の画面が同じ鍵の有効・無効を切り替えても (同じ行の錠)、200 はちょうど 10 で、500 は 0', async () => {
    const keys = getApiKeyRepository();
    for (let round = 0; round < ROUNDS; round++) {
      const key = await newKey();
      // 有効のまま切り替える (UPDATE api_keys の X の錠を取る。応答の数は変えない)
      const [tally] = await Promise.all([
        burst(key.raw, 30),
        ...Array.from({ length: 5 }, () => keys.updateActiveStatus(key.id, true)),
      ]);
      expect({ round, tally }).toEqual({ round, tally: { 200: 10, 429: 20 } });
    }
  });

  describe('リポジトリの数え直し (recordWithinDailyLimit)', () => {
    it('別の pool 2 つ (deploy の入れ替えで並ぶ 2 つのコンテナの形) から同じ鍵に同時に 30 本ずつ → 200 の記録はちょうど 10', async () => {
      // pool.ts の getPool と同じ設定と、接続ごとの初めの問い合わせで、もう 1 つ pool を作る
      const other = mysql.createPool(buildPoolOptions());
      other.pool.on('connection', (connection) => {
        connection.query(SESSION_SQL, (err: unknown) => {
          if (err) connection.destroy();
        });
      });
      try {
        const repoA = getApiAccessLogRepository();
        const repoB = new MySqlApiAccessLogRepository(other);
        for (let round = 0; round < ROUNDS; round++) {
          const key = await newKey();
          const call = (repo: typeof repoA) =>
            repo.recordWithinDailyLimit({ apiKeyId: key.id, ipAddress: null, limit: 10 });
          const outcomes = await Promise.all([
            ...Array.from({ length: 30 }, () => call(repoA)),
            ...Array.from({ length: 30 }, () => call(repoB)),
          ]);
          expect({ round, success: outcomes.filter((o) => o === 'success').length }).toEqual({ round, success: 10 });
          expect({ round, logged: await logged(key.id) }).toEqual({ round, logged: { 200: 10, 429: 50 } });
        }
      } finally {
        await other.end();
      }
    });

    it('記録の INSERT だけが落ちたときは、取引を取り消して AccessLogWriteError を投げる (記録の無い success を返さない。#119)。錠は外れ、次の呼び出しは通る', async () => {
      const logs = getApiAccessLogRepository();
      const key = await newKey();
      // ip_address (TEXT) に入らない長さ (65535 バイトを超える)。strict の sql_mode で、その INSERT だけが落ちる
      const err = await logs.recordWithinDailyLimit({ apiKeyId: key.id, ipAddress: 'x'.repeat(70000), limit: 10 }).then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(err).toBeInstanceOf(AccessLogWriteError);
      expect(describeError(err)).toBe('AccessLogWriteError (code: ER_DATA_TOO_LONG)');
      expect(await logged(key.id)).toEqual({});

      await expect(
        logs.recordWithinDailyLimit({ apiKeyId: key.id, ipAddress: '203.0.113.7', limit: 10 }),
      ).resolves.toBe('success');
      expect(await logged(key.id)).toEqual({ 200: 1 });
    });

    it('上限に達した鍵の 429 の記録が数え直しの中で落ちたときも、取引を取り消して投げる。記録は増えない (#119)', async () => {
      const logs = getApiAccessLogRepository();
      const key = await newKey();
      for (let i = 0; i < 10; i++) {
        await expect(logs.recordWithinDailyLimit({ apiKeyId: key.id, ipAddress: null, limit: 10 })).resolves.toBe(
          'success',
        );
      }
      await expect(
        logs.recordWithinDailyLimit({ apiKeyId: key.id, ipAddress: 'x'.repeat(70000), limit: 10 }),
      ).rejects.toBeInstanceOf(AccessLogWriteError);
      expect(await logged(key.id)).toEqual({ 200: 10 });
      await expect(logs.recordWithinDailyLimit({ apiKeyId: key.id, ipAddress: null, limit: 10 })).resolves.toBe(
        'rate_limited',
      );
      expect(await logged(key.id)).toEqual({ 200: 10, 429: 1 });
    });

    it('鍵の行が無いときは投げる (500。決まった文言)。錠は残らない', async () => {
      const logs = getApiAccessLogRepository();
      await expect(
        logs.recordWithinDailyLimit({ apiKeyId: '00000000-0000-4000-8000-000000000000', ipAddress: null, limit: 10 }),
      ).rejects.toThrow('An internal error occurred.');
      const key = await newKey();
      await expect(logs.recordWithinDailyLimit({ apiKeyId: key.id, ipAddress: null, limit: 10 })).resolves.toBe(
        'success',
      );
    });
  });
});
