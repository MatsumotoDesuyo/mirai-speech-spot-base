/**
 * インフラのテスト: 外部 API の 2 つのリポジトリ (MySqlApiKeyRepository・MySqlApiAccessLogRepository) の誤りの扱い (#119)
 *
 * 振る舞いテストはリポジトリの取り出し口ごとメモリの偽物に替えるので、MySQL のリポジトリの中で誤りを飲み込んでも落ちない。
 * ここで、DB に繋がずに (偽の pool と接続で) 次を留める。
 * - 鍵を照らす DB の誤りを、鍵が無いこと (null) にせず、ApiKeyLookupError で投げる (GetSpotsApi の UC-GA-E05)
 * - 利用の記録を書けない誤りを飲み込まず、AccessLogWriteError で投げる。数え直しの取引では COMMIT せずに ROLLBACK し、
 *   接続を返す (UC-GA-E06、RateLimit の R-RL-01)
 * - どの execute でも、SQL の `?` の数と渡す値の数が同じで、値に undefined が無い。本物では次のとおり落ちる
 *   (mysql2 3.25 を MySQL 8.4 に繋いで読んだ。PR #128 のレビュー 1 回目):
 *   - 値が `?` より多い: 道具が送る前に RangeError を投げる
 *   - 値が `?` より少ない・0 個: 道具は送り、サーバーが ER_WRONG_ARGUMENTS を返す
 *   - 値に undefined がある: 道具が送る前に TypeError を投げる (SQL の NULL は JS の null で渡す)
 *   前はこれらの誤りが記録の書き込みで飲み込まれ、本物の MySQL の結合テストでしか捕まらなかった
 *   (PR #113 のレビュー 2 回目の変異 MX6・MX7)。偽物は、DB に繋がずに 3 つとも投げる (少ないときはサーバーの代わりに投げる)
 * - 本物の DB の接続の道具で、DB に届かない (閉じた口) ときも同じ型と code になる (DB には繋がない)
 * 本物の SQL の誤り (列・型・FK・錠の順) は、MySQL の結合テスト (integration/mysql) が留める。
 */
import { describe, it, expect } from 'vitest';
import mysql from 'mysql2/promise';
import type { Pool } from 'mysql2/promise';
import { MySqlApiKeyRepository } from '@/infrastructure/repositories/MySqlApiKeyRepository';
import { MySqlApiAccessLogRepository } from '@/infrastructure/repositories/MySqlApiAccessLogRepository';
import { ApiKeyLookupError } from '@/domain/repositories/IApiKeyRepository';
import { AccessLogWriteError } from '@/domain/repositories/IApiAccessLogRepository';
import { describeError } from '@/lib/describeError';

const KEY_ID = '0b7f3c1e-5d2a-4e8b-9c41-6f2d8a3b7e90';

/** SQL の `?` の数 (字の中の `?` は分けない。2 つのリポジトリの SQL に、字の中の `?` は無い) */
function placeholders(sql: string): number {
  return (sql.match(/\?/g) ?? []).length;
}

/** 偽の DB。pool の execute と、取引の接続の execute を同じ手で受ける */
class FakeDb {
  /** 受けた execute (pool と接続の両方) */
  readonly calls: { sql: string; values: unknown[] }[] = [];
  /** `?` の数と値の数が違った execute */
  readonly mismatches: { sql: string; expected: number; received: number }[] = [];
  /** 値に undefined があった execute (何番目の値か) */
  readonly undefinedValues: { sql: string; index: number }[] = [];
  /** 取引の接続で起きたこと (順に) */
  readonly events: string[] = [];
  /** 当てはまる SQL の execute を、この誤りで落とす */
  failOn: { pattern: RegExp; error: unknown } | null = null;
  /** COMMIT を、この誤りで落とす */
  commitError: unknown = null;
  /** 鍵の hash で引いたときに行があるか */
  keyExists = true;
  /** 今日の 200 の数 (前の確かめと数え直しの両方) */
  todayCount = 0;

  async execute(sql: string, values: unknown[] = []): Promise<[unknown, unknown[]]> {
    this.calls.push({ sql, values });
    const expected = placeholders(sql);
    if (expected !== values.length) {
      this.mismatches.push({ sql, expected, received: values.length });
      throw new RangeError(`Too many or too few bind parameters: expected ${expected}, received ${values.length}`);
    }
    const index = values.findIndex((v) => v === undefined);
    if (index >= 0) {
      this.undefinedValues.push({ sql, index });
      throw new TypeError('Bind parameters must not contain undefined');
    }
    if (this.failOn && this.failOn.pattern.test(sql)) throw this.failOn.error;
    return [this.respond(sql), []];
  }

  private respond(sql: string): unknown {
    if (sql.includes('WHERE api_key_hash = ?')) {
      return this.keyExists ? [{ id: KEY_ID, app_name: 'アプリ', is_active: 1 }] : [];
    }
    if (sql.includes('FOR UPDATE')) return [{ id: KEY_ID }];
    if (sql.startsWith('SELECT COUNT(*)')) return [{ count: this.todayCount }];
    if (sql.includes('FROM api_keys k')) return [];
    return { affectedRows: 1 };
  }

  /** mysql2 の Pool の代わり (リポジトリが使う execute と getConnection だけ) */
  pool(): Pool {
    const connection = {
      execute: (sql: string, values?: unknown[]) => {
        this.events.push(`execute: ${sql.split(' ').slice(0, 3).join(' ')}`);
        return this.execute(sql, values);
      },
      beginTransaction: async () => {
        this.events.push('begin');
      },
      commit: async () => {
        this.events.push('commit');
        if (this.commitError) throw this.commitError;
      },
      rollback: async () => {
        this.events.push('rollback');
      },
      release: () => {
        this.events.push('release');
      },
    };
    return {
      execute: (sql: string, values?: unknown[]) => this.execute(sql, values),
      getConnection: async () => connection,
    } as unknown as Pool;
  }
}

/** DB の接続の道具が投げる誤りの形 (code つき。文言に接続先を含む) */
function dbError(code: string): Error {
  return Object.assign(new Error(`connect ${code} 10.0.0.5:3306`), { code });
}

describe('MySqlApiKeyRepository の誤りの扱い (#119)', () => {
  it('findByHash: 行があれば返し、無ければ null (鍵が無い。UC-GA-E02 の 401 の元)', async () => {
    const db = new FakeDb();
    const repo = new MySqlApiKeyRepository(db.pool());
    expect(await repo.findByHash('a'.repeat(64))).toEqual({ id: KEY_ID, appName: 'アプリ', isActive: true });
    db.keyExists = false;
    expect(await repo.findByHash('b'.repeat(64))).toBeNull();
  });

  it.each([
    ['接続できない', dbError('ECONNREFUSED'), 'ApiKeyLookupError (code: ECONNREFUSED)'],
    [
      '値の数の誤り (道具が送る前に投げる RangeError)',
      new RangeError('Too many bind parameters'),
      'ApiKeyLookupError (code: なし)',
    ],
  ])(
    'findByHash: 照らせない (%s) ときは、null にせず ApiKeyLookupError で投げる。元の誤りは cause に残る (UC-GA-E05)',
    async (_, original, described) => {
      const db = new FakeDb();
      db.failOn = { pattern: /api_key_hash/, error: original };
      const repo = new MySqlApiKeyRepository(db.pool());

      const err = await repo.findByHash('a'.repeat(64)).then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(err).toBeInstanceOf(ApiKeyLookupError);
      expect((err as Error).cause).toBe(original);
      // stdout と Sentry に出るのは、名前と code だけ (文言の接続先は出ない)
      expect(describeError(err)).toBe(described);
    },
  );
});

describe('本物の DB の接続の道具 (mysql2) で、DB に届かないとき (#119)', () => {
  it('閉じた口 (127.0.0.1 の 1 番) への pool: findByHash は ApiKeyLookupError (code: ECONNREFUSED)、記録は AccessLogWriteError を投げる', async () => {
    const pool = mysql.createPool({
      host: '127.0.0.1',
      port: 1,
      user: 'u',
      password: 'x',
      database: 'd',
      connectionLimit: 1,
    });
    try {
      const keyErr = await new MySqlApiKeyRepository(pool).findByHash('a'.repeat(64)).then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(keyErr).toBeInstanceOf(ApiKeyLookupError);
      expect(describeError(keyErr)).toBe('ApiKeyLookupError (code: ECONNREFUSED)');

      const logErr = await new MySqlApiAccessLogRepository(pool)
        .insert({ apiKeyId: KEY_ID, responseStatus: 429, ipAddress: null })
        .then(
          () => undefined,
          (e: unknown) => e,
        );
      expect(logErr).toBeInstanceOf(AccessLogWriteError);
      expect(describeError(logErr)).toBe('AccessLogWriteError (code: ECONNREFUSED)');
    } finally {
      await pool.end();
    }
  });
});

describe('MySqlApiAccessLogRepository の誤りの扱い (#119)', () => {
  it('insert: 書けないときは飲み込まず、AccessLogWriteError で投げる。元の誤りは cause に残る', async () => {
    const db = new FakeDb();
    const original = Object.assign(new Error('Cannot add or update a child row'), { code: 'ER_NO_REFERENCED_ROW_2' });
    db.failOn = { pattern: /^INSERT INTO api_access_logs/, error: original };
    const repo = new MySqlApiAccessLogRepository(db.pool());

    const err = await repo.insert({ apiKeyId: KEY_ID, responseStatus: 429, ipAddress: null }).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(AccessLogWriteError);
    expect((err as Error).cause).toBe(original);
    expect(describeError(err)).toBe('AccessLogWriteError (code: ER_NO_REFERENCED_ROW_2)');
  });

  it.each([
    ['上限の内', 9, 'success', 200],
    ['上限に達した', 10, 'rate_limited', 429],
  ] as const)(
    'recordWithinDailyLimit: %s なら、錠 → 数え → 記録 (%s) → COMMIT の順で、接続を返す',
    async (_, count, outcome, status) => {
      const db = new FakeDb();
      db.todayCount = count;
      const repo = new MySqlApiAccessLogRepository(db.pool());

      expect(await repo.recordWithinDailyLimit({ apiKeyId: KEY_ID, ipAddress: '203.0.113.7', limit: 10 })).toBe(
        outcome,
      );
      expect(db.events).toEqual([
        'begin',
        'execute: SELECT id FROM',
        'execute: SELECT COUNT(*) AS',
        'execute: INSERT INTO api_access_logs',
        'commit',
        'release',
      ]);
      const insert = db.calls.find((c) => c.sql.startsWith('INSERT INTO api_access_logs'))!;
      expect(insert.values.slice(1)).toEqual([KEY_ID, status, '203.0.113.7']);
    },
  );

  it.each([
    ['上限の内 (200 の記録)', 9],
    ['上限に達した (429 の記録)', 10],
  ])(
    'recordWithinDailyLimit: %s を書けないときは、COMMIT せずに ROLLBACK し、AccessLogWriteError を包み直さずに投げる。接続は返す (UC-GA-E06)',
    async (_, count) => {
      const db = new FakeDb();
      db.todayCount = count;
      const original = Object.assign(new Error('Data too long for column'), { code: 'ER_DATA_TOO_LONG' });
      db.failOn = { pattern: /^INSERT INTO api_access_logs/, error: original };
      const repo = new MySqlApiAccessLogRepository(db.pool());

      const err = await repo.recordWithinDailyLimit({ apiKeyId: KEY_ID, ipAddress: null, limit: 10 }).then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(err).toBeInstanceOf(AccessLogWriteError);
      expect((err as Error).cause).toBe(original);
      expect(describeError(err)).toBe('AccessLogWriteError (code: ER_DATA_TOO_LONG)');
      expect(db.events).toEqual([
        'begin',
        'execute: SELECT id FROM',
        'execute: SELECT COUNT(*) AS',
        'execute: INSERT INTO api_access_logs',
        'rollback',
        'release',
      ]);
    },
  );

  it.each([
    ['錠', /FOR UPDATE/],
    ['数え', /^SELECT COUNT/],
  ])(
    'recordWithinDailyLimit: %s の失敗は、今のまま決まった文言の Error で包んで投げ、ROLLBACK する',
    async (_, pattern) => {
      const db = new FakeDb();
      db.failOn = { pattern, error: dbError('ER_LOCK_WAIT_TIMEOUT') };
      const repo = new MySqlApiAccessLogRepository(db.pool());

      const err = await repo.recordWithinDailyLimit({ apiKeyId: KEY_ID, ipAddress: null, limit: 10 }).then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(err).toBeInstanceOf(Error);
      expect(err).not.toBeInstanceOf(AccessLogWriteError);
      expect((err as Error).message).toBe('An internal error occurred.');
      expect(db.events).toContain('rollback');
      expect(db.events).not.toContain('commit');
      expect(db.events.at(-1)).toBe('release');
    },
  );

  it('recordWithinDailyLimit: COMMIT の失敗は、決まった文言の Error で包んで投げ、ROLLBACK して接続を返す', async () => {
    const db = new FakeDb();
    db.commitError = dbError('PROTOCOL_CONNECTION_LOST');
    const repo = new MySqlApiAccessLogRepository(db.pool());

    await expect(repo.recordWithinDailyLimit({ apiKeyId: KEY_ID, ipAddress: null, limit: 10 })).rejects.toThrow(
      'An internal error occurred.',
    );
    expect(db.events.slice(-3)).toEqual(['commit', 'rollback', 'release']);
  });
});

describe('execute の値の数と undefined (#119。PR #113 のレビュー 2 回目の MX6・MX7、PR #128 のレビュー 1 回目の推奨 2)', () => {
  it('偽物は、`?` の数と値の数が違う execute と、値に undefined がある execute を投げて記録する (対照)', async () => {
    const db = new FakeDb();
    await expect(db.execute('SELECT ? AS a', [1, 2])).rejects.toThrow(RangeError);
    await expect(db.execute('SELECT ?, ? AS a', [1])).rejects.toThrow(RangeError);
    await expect(db.execute('SELECT ?, ? AS a', [1, undefined])).rejects.toThrow(TypeError);
    // SQL の NULL (JS の null) は通す
    await expect(db.execute('SELECT ?, ? AS a', [1, null])).resolves.toBeDefined();
    expect(db.mismatches).toHaveLength(2);
    expect(db.undefinedValues).toEqual([{ sql: 'SELECT ?, ? AS a', index: 1 }]);
  });

  it('IP の無い記録 (R-RL-03 の「IP なし」) は、値を undefined にせず null で渡す (前の確かめの 429 と、数え直しの記録の両方)', async () => {
    const db = new FakeDb();
    const logs = new MySqlApiAccessLogRepository(db.pool());

    await logs.insert({ apiKeyId: KEY_ID, responseStatus: 429, ipAddress: null });
    await logs.recordWithinDailyLimit({ apiKeyId: KEY_ID, ipAddress: null, limit: 10 });

    const inserts = db.calls.filter((c) => c.sql.startsWith('INSERT INTO api_access_logs'));
    expect(inserts.map((c) => c.values.slice(1))).toEqual([
      [KEY_ID, 429, null],
      [KEY_ID, 200, null],
    ]);
    expect(db.undefinedValues).toEqual([]);
  });

  it('2 つのリポジトリのどの execute も、SQL の `?` の数と値の数が同じで、値に undefined が無い (7 つの文を全部通す)', async () => {
    const db = new FakeDb();
    const keys = new MySqlApiKeyRepository(db.pool());
    const logs = new MySqlApiAccessLogRepository(db.pool());

    await keys.insert({ appName: 'アプリ', keyHash: 'a'.repeat(64), keyPrefix: 'mssb_aaaaaaaa' });
    await keys.findByHash('a'.repeat(64));
    await keys.findAllWithTodayUsage();
    await keys.updateActiveStatus(KEY_ID, false);
    await logs.countTodaySuccessful(KEY_ID);
    await logs.insert({ apiKeyId: KEY_ID, responseStatus: 429, ipAddress: null });
    await logs.recordWithinDailyLimit({ apiKeyId: KEY_ID, ipAddress: null, limit: 10 });

    expect(db.mismatches).toEqual([]);
    expect(db.undefinedValues).toEqual([]);
    // 鍵の 4 つ (作る・hash で引く・一覧・切り替え) と、記録の 3 つ (数え・記録・錠)。数えは前の確かめと数え直しで同じ文
    expect(new Set(db.calls.map((c) => c.sql)).size).toBe(7);
  });
});
