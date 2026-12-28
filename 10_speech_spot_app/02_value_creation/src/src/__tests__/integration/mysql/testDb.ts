/**
 * MySQL の結合テストの用意 (#73)
 *
 * - 走るのは、環境変数 TEST_DB_HOST・TEST_DB_PORT・TEST_DB_USER・TEST_DB_PASSWORD・TEST_DB_NAME が全部あるときだけ。
 *   無ければ skipped。CI は job app の service の mysql に向けて、隔離の水準ごとに流し、skipped が 1 件でもあれば落とす
 *   (.github/workflows/ci.yml の「MySQL integration tests」。#120)。
 * - 宛先は 127.0.0.1 か localhost だけ (表を落として作り直すため)。本番の DB_* とは名前を分けている。
 * - 手元の用意は TestStrategy.md の「MySQL の結合テスト」(mysql:8.4、utf8mb4_0900_bin の database、platform と同じ 9 種の権限の利用者)。
 * - アプリの pool (src/infrastructure/db/pool.ts) が読む DB_* は、ここで TEST_DB_* の値にする (import の前に)。
 * - migration は、本番で人が当てる mysql の CLI と同じく、接続の sql_mode をサーバーの既定のままにして当てる
 *   (mysql2 が既定で足す IGNORE_SPACE を外す。#129。repositories.test.ts が、当てた接続の sql_mode を見る)。
 */
import fs from 'node:fs';
import path from 'node:path';
import mysql from 'mysql2/promise';
import type { RowDataPacket } from 'mysql2/promise';

const NAMES = ['HOST', 'PORT', 'USER', 'PASSWORD', 'NAME'] as const;

export const hasTestDb = NAMES.every((n) => Boolean(process.env[`TEST_DB_${n}`]));

if (hasTestDb) {
  const host = process.env.TEST_DB_HOST!;
  if (host !== '127.0.0.1' && host !== 'localhost') {
    throw new Error('MySQL の結合テストは、127.0.0.1 か localhost の DB にだけ流す (表を落として作り直すため)');
  }
  for (const n of NAMES) process.env[`DB_${n}`] = process.env[`TEST_DB_${n}`];
}

const MIGRATIONS_DIR = path.resolve(__dirname, '../../../../db/migrations');

/** resetSchema が当てた migration と、当てた接続の sql_mode */
export interface ResetSchemaResult {
  files: string[];
  /** 当てた接続の @@SESSION.sql_mode (当てる前に読む) */
  sessionSqlMode: string;
  /** サーバーの既定 (@@GLOBAL.sql_mode)。本番の mysql の CLI は、接続の sql_mode をこのままにする */
  globalSqlMode: string;
}

/** 表を全部落として、migration を頭から当て直す (platform と同じ権限の利用者で、本番の当て方と同じ sql_mode で) */
export async function resetSchema(): Promise<ResetSchemaResult> {
  const connection = await mysql.createConnection({
    host: process.env.TEST_DB_HOST,
    port: Number(process.env.TEST_DB_PORT),
    user: process.env.TEST_DB_USER,
    password: process.env.TEST_DB_PASSWORD,
    database: process.env.TEST_DB_NAME,
    multipleStatements: true, // migration のファイルを流すためだけ (アプリの pool では使わない)
    // mysql2 は既定で IGNORE_SPACE の旗を送り、接続の sql_mode に IGNORE_SPACE が足される。本番で migration を当てる
    // mysql の CLI は足さない (--ignore-spaces を付けない)。外して、関数の名と ( の間の空白を同じに読ませる (#129)
    flags: ['-IGNORE_SPACE'],
    // CI は run ごとに新しい mysqld で、この接続が最初に入る (合言葉の cache が空)。TLS なしで RSA の公開鍵を受け取るのを許す
    // (mysql2 3.26 から明示が要る。無いと PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED で止まる。アプリの pool と同じ。PR #147)
    allowPublicKeyRetrieval: true,
  });
  try {
    const [[mode]] = await connection.query<RowDataPacket[]>(
      'SELECT @@SESSION.sql_mode AS sessionSqlMode, @@GLOBAL.sql_mode AS globalSqlMode',
    );
    await connection.query('DROP TABLE IF EXISTS api_access_logs, api_keys, spot_history, spots, schema_migrations');
    const files = fs
      .readdirSync(MIGRATIONS_DIR)
      .filter((f) => f.endsWith('.sql'))
      .sort();
    for (const file of files) {
      await connection.query(fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8'));
    }
    return { files, sessionSqlMode: String(mode.sessionSqlMode), globalSqlMode: String(mode.globalSqlMode) };
  } finally {
    await connection.end();
  }
}
