/**
 * platform の MySQL への接続の pool (#73)。サーバーだけが使う (ブラウザに配る JS に入れない)。
 *
 * - 接続の 5 つは、起動の時の環境変数 DB_HOST・DB_PORT・DB_USER・DB_PASSWORD・DB_NAME (#72。CICD.md の「DBの接続の5つ」)。
 *   どれかが無いときは、最初に使うときに、変数の名前 (値ではない) を出して止める。
 * - pool は最初に使うときに 1 つ作る (import の時には作らない)。build と health は DB に触れない。
 * - 本数は 5 (platform の上限は、利用者ごとに同時 20 本。deploy の入れ替えの間に古いコンテナと並んでも 10 本)。
 * - 接続ごとの初めに、照合順序を utf8mb4_0900_bin に、時刻帯を +00:00 にそろえる (SESSION_SQL)。
 *   mysql2 は接続の始めの受け渡し (handshake) でこの照合順序を選べない (番号 309 が 1 バイトに入らない)。
 *   そろえる問い合わせが失敗したら、その接続を壊す (違う照合順序のまま問い合わせを流さない)。
 * - TLS は使わない (platform の形。同じホストの内の網)。作り直したばかりの mysqld への最初の接続は、
 *   サーバーの RSA の公開鍵を受け取って合言葉を送る。mysql2 3.24.x はこれを既定で行う (明示の設定は無い)。
 *   3.26.0 から、TLS の無い接続でこれを行うには allowPublicKeyRetrieval: true の明示が要る。
 *   mysql2 を 3.26 以降に上げるときは、buildPoolOptions にこの設定を足す (dbPool.test.ts がそれを確かめる)。
 */
import 'server-only';
import mysql from 'mysql2/promise';
import type { Pool, PoolOptions } from 'mysql2/promise';

/** pool の本数 (platform の上限 20 のうち) */
export const POOL_CONNECTION_LIMIT = 5;

/** 接続ごとの初めに流す問い合わせ */
export const SESSION_SQL = "SET NAMES utf8mb4 COLLATE utf8mb4_0900_bin, time_zone = '+00:00'";

const ENV_NAMES = ['DB_HOST', 'DB_PORT', 'DB_USER', 'DB_PASSWORD', 'DB_NAME'] as const;

export class DbConfigError extends Error {
  readonly name = 'DbConfigError';
}

/** 環境変数から pool の設定を作る。足りないときは名前だけを出して止める (値は出さない) */
export function buildPoolOptions(env: Record<string, string | undefined> = process.env): PoolOptions {
  const missing = ENV_NAMES.filter((name) => !env[name]);
  if (missing.length > 0) {
    throw new DbConfigError(`DB の接続の環境変数がありません: ${missing.join(', ')}`);
  }
  const port = Number(env.DB_PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new DbConfigError('DB_PORT が口の番号 (1〜65535) ではありません');
  }
  return {
    host: env.DB_HOST,
    port,
    user: env.DB_USER,
    password: env.DB_PASSWORD,
    database: env.DB_NAME,
    connectionLimit: POOL_CONNECTION_LIMIT,
    waitForConnections: true,
    queueLimit: 0,
    enableKeepAlive: true,
    // DATETIME を字のまま受ける (timestamps.ts で API の形に直す)。JS の Date に直すと、マイクロ秒が落ちる
    dateStrings: true,
    timezone: 'Z',
    // mysql2 は既定で IGNORE_SPACE の旗を送り、接続の sql_mode に IGNORE_SPACE が足される。外して、サーバーの既定のままにする
    flags: ['-IGNORE_SPACE'],
  };
}

let pool: Pool | null = null;
// next dev は module を作り直すので、pool をプロセスに 1 つだけ持つ (本番とテストでは module の中に持つ)
const devHolder = globalThis as typeof globalThis & { __miraiDbPool?: Pool };

export function getPool(): Pool {
  if (process.env.NODE_ENV === 'development' && devHolder.__miraiDbPool) return devHolder.__miraiDbPool;
  if (!pool) {
    pool = mysql.createPool(buildPoolOptions());
    pool.pool.on('connection', (connection) => {
      connection.query(SESSION_SQL, (err: unknown) => {
        if (err) connection.destroy();
      });
    });
    if (process.env.NODE_ENV === 'development') devHolder.__miraiDbPool = pool;
  }
  return pool;
}
