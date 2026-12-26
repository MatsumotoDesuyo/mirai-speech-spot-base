/**
 * platform の MySQL への接続の pool (#73)。サーバーだけが使う (ブラウザに配る JS に入れない)。
 *
 * - 接続の 5 つは、起動の時の環境変数 DB_HOST・DB_PORT・DB_USER・DB_PASSWORD・DB_NAME (#72。CICD.md の「DBの接続の5つ」)。
 *   どれかが無いときは、最初に使うときに、変数の名前 (値ではない) を出して止める。
 * - pool は最初に使うときに作る (import の時には作らない)。build と health は DB に触れない。
 * - pool はプロセスに 1 つ。globalThis に置く (POOL_GLOBAL_KEY)。Next の build は、Route Handler の組と Server Action の組で、
 *   このモジュールを別々に持つ。モジュールの変数に置くと、組ごとに pool ができ、1 つのプロセスが 10 本まで開く
 *   (#77 のレビュー 1 回目で見つかった。repositoriesEntry.test.ts が、モジュールが 2 つあっても pool が 1 つであることを確かめる)。
 * - 本数は 5 (platform の上限は、利用者ごとに同時 20 本。deploy の入れ替えの間に古いコンテナと並んでも 10 本)。
 * - 接続ごとの初めに、照合順序を utf8mb4_0900_bin に、時刻帯を +00:00 にそろえる (SESSION_SQL)。
 *   mysql2 は接続の始めの受け渡し (handshake) でこの照合順序を選べない (番号 309 が 1 バイトに入らない)。
 *   そろえる問い合わせが失敗したら、その接続を壊す (違う照合順序のまま問い合わせを流さない)。
 * - TLS は使わない (platform の形。同じホストの内の網)。作り直したばかりの mysqld への最初の接続は
 *   (サーバーの合言葉の cache が空なので)、サーバーの RSA の公開鍵を受け取って合言葉を送る。mysql2 3.25 までは、これを既定で行った。
 *   3.26.0 から、TLS の無い接続でこれを行うには allowPublicKeyRetrieval: true の明示が要る (無いと、その接続は
 *   PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED で止まる)。buildPoolOptions はこれを明示する (PR #147。dbPool.test.ts が確かめる)。
 *   明示したときの受け渡しは 3.25 の既定と同じ (公開鍵は固定しない。serverPublicKey は渡さない)。
 *   鍵を受け取りに行くのは、作り直しの後に限らない。サーバーが完全な認証を求めれば、cache が温まっていても受け取りに行く。
 *   網の途中でサーバーになりすませる者は、どの接続でもこれを求められ、この設定が真なら、自分の鍵で包んだ合言葉を受け取れる。
 *   今の本番の接続も同じ道を通っていて、この設定で露出は広がらない。害の大きさは、アプリと mysqld の間の網
 *   (同じホストの内の網) に割り込める者がいるかで決まる。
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
    // TLS の無い接続で、サーバーの RSA の公開鍵を受け取って合言葉を送るのを許す (mysql2 3.26 から明示が要る。上の説明)
    allowPublicKeyRetrieval: true,
  };
}

/** pool を置く globalThis の名前。NODE_ENV によらず、プロセスに 1 つ (上の説明) */
export const POOL_GLOBAL_KEY = '__miraiSpeechSpotDbPool';

const holder = globalThis as typeof globalThis & { [POOL_GLOBAL_KEY]?: Pool };

export function getPool(): Pool {
  const existing = holder[POOL_GLOBAL_KEY];
  if (existing) return existing;
  const pool = mysql.createPool(buildPoolOptions());
  pool.pool.on('connection', (connection) => {
    connection.query(SESSION_SQL, (err: unknown) => {
      if (err) connection.destroy();
    });
  });
  holder[POOL_GLOBAL_KEY] = pool;
  return pool;
}
