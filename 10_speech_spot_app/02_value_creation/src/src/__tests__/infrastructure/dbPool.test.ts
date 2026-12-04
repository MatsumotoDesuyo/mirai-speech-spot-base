/**
 * DB の pool の設定 (src/infrastructure/db/pool.ts の buildPoolOptions) のテスト (#73)
 */
import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
import { buildPoolOptions, DbConfigError, POOL_CONNECTION_LIMIT, SESSION_SQL } from '@/infrastructure/db/pool';

const ENV = { DB_HOST: 'db.test', DB_PORT: '3306', DB_USER: 'u', DB_PASSWORD: 'p', DB_NAME: 'speech_spots' };

describe('buildPoolOptions', () => {
  it('5 つの環境変数の値で、本数 5 の pool の設定を作る', () => {
    const options = buildPoolOptions(ENV);

    expect(options).toMatchObject({
      host: 'db.test',
      port: 3306,
      user: 'u',
      password: 'p',
      database: 'speech_spots',
      connectionLimit: 5,
    });
    expect(POOL_CONNECTION_LIMIT).toBe(5);
    expect(POOL_CONNECTION_LIMIT).toBeLessThanOrEqual(10); // platform の上限 (pool は 10 本まで、同時 20 本まで)
  });

  it('時刻は字のまま受け、IGNORE_SPACE の旗を外し、1 回に複数の文を流さない', () => {
    const options = buildPoolOptions(ENV);

    expect(options.dateStrings).toBe(true);
    expect(options.timezone).toBe('Z');
    expect(options.flags).toEqual(['-IGNORE_SPACE']);
    expect(options.multipleStatements).toBeUndefined();
  });

  it('TLS は使わない (platform の形)。公開鍵は固定しない', () => {
    const options = buildPoolOptions(ENV) as Record<string, unknown>;

    expect(options.ssl).toBeUndefined();
    expect(options.serverPublicKey).toBeUndefined();
  });

  it('5 つのどれかが無ければ、名前だけを出して止める (値は出さない)', () => {
    expect(() => buildPoolOptions({ ...ENV, DB_PASSWORD: '', DB_HOST: undefined })).toThrow(DbConfigError);
    try {
      buildPoolOptions({ ...ENV, DB_PASSWORD: '', DB_HOST: undefined });
    } catch (err) {
      const message = (err as Error).message;
      expect(message).toContain('DB_HOST');
      expect(message).toContain('DB_PASSWORD');
      expect(message).not.toContain('db.test');
    }
  });

  it('DB_PORT が口の番号でなければ止める', () => {
    for (const port of ['abc', '0', '70000', '33.06']) {
      expect(() => buildPoolOptions({ ...ENV, DB_PORT: port })).toThrow(DbConfigError);
    }
  });

  it('接続ごとの初めに、照合順序 utf8mb4_0900_bin と時刻帯 +00:00 にそろえる', () => {
    expect(SESSION_SQL).toBe("SET NAMES utf8mb4 COLLATE utf8mb4_0900_bin, time_zone = '+00:00'");
  });

  it('mysql2 を 3.26 以降に上げたら、TLS の無い接続で公開鍵を受け取る設定 (allowPublicKeyRetrieval) を明示する', () => {
    // 3.26.0 から、TLS の無い接続で RSA の公開鍵を受け取るには明示が要る (無いと、mysqld の作り直しの後の最初の接続で止まる)。
    // 3.24.x にはこの設定が無い (渡すと「知らない設定」の警告になる)。上げる PR で、buildPoolOptions に足す
    const version = createRequire(import.meta.url)('mysql2/package.json').version as string;
    const [major, minor] = version.split('.').map(Number);
    const needsExplicit = major > 3 || (major === 3 && minor >= 26);
    const options = buildPoolOptions(ENV) as Record<string, unknown>;

    if (needsExplicit) {
      expect(options.allowPublicKeyRetrieval).toBe(true);
    } else {
      expect(options.allowPublicKeyRetrieval).toBeUndefined();
    }
  });
});
