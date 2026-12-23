/**
 * MySQL の結合テストの用意 (#73)
 *
 * - 走るのは、環境変数 TEST_DB_HOST・TEST_DB_PORT・TEST_DB_USER・TEST_DB_PASSWORD・TEST_DB_NAME が全部あるときだけ。
 *   無ければ skipped。CI は job app の service の mysql に向けて、隔離の水準ごとに流し、skipped が 1 件でもあれば落とす
 *   (.github/workflows/ci.yml の「MySQL integration tests」。#120)。
 * - 宛先は 127.0.0.1 か localhost だけ (表を落として作り直すため)。本番の DB_* とは名前を分けている。
 * - 手元の用意は TestStrategy.md の「MySQL の結合テスト」(mysql:8.4、utf8mb4_0900_bin の database、platform と同じ 9 種の権限の利用者)。
 * - アプリの pool (src/infrastructure/db/pool.ts) が読む DB_* は、ここで TEST_DB_* の値にする (import の前に)。
 */
import fs from 'node:fs';
import path from 'node:path';
import mysql from 'mysql2/promise';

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

/** 表を全部落として、migration を頭から当て直す (platform と同じ権限の利用者で) */
export async function resetSchema(): Promise<string[]> {
  const connection = await mysql.createConnection({
    host: process.env.TEST_DB_HOST,
    port: Number(process.env.TEST_DB_PORT),
    user: process.env.TEST_DB_USER,
    password: process.env.TEST_DB_PASSWORD,
    database: process.env.TEST_DB_NAME,
    multipleStatements: true, // migration のファイルを流すためだけ (アプリの pool では使わない)
  });
  try {
    await connection.query('DROP TABLE IF EXISTS api_access_logs, api_keys, spot_history, spots, schema_migrations');
    const files = fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
    for (const file of files) {
      await connection.query(fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8'));
    }
    return files;
  } finally {
    await connection.end();
  }
}
