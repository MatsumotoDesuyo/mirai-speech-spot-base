// ===========================================
// 切り替え (my-server#1101 §12 の順 9) の照らし: export-from-postgres.sql の書き出し (JSONL) と、MySQL に入った行を、
// 4 表の全行・全列で比べる (#73。#77 のレビュー 1 回目)
// ===========================================
// 使い方 (このフォルダの上の src で `pnpm install` した後。mysql2 を使う。bash で流す):
//   read -rs DB_PASSWORD && export DB_PASSWORD    # 合言葉は打つだけ (引数と履歴に残さない)
//   DB_HOST=<…> DB_PORT=<…> DB_USER=<…> DB_NAME=<…> node db/convert/compare-with-mysql.mjs export.jsonl \
//     [--image-base-from <前の頭> [--image-base-from <前の頭 2> …] --image-base-to <新しい公開の URL>] [--history-images]
//   旗は to-mysql.mjs に渡したものと同じにする。流すのは import.sql を流した後、アプリが書き始める前。
//   --image-base-from は繰り返して、前の頭を複数渡せる (to-mysql.mjs と同じく、頭どうしが重なると止める。#77)。頭の値は repo に書かない。
// - 書き出しの各行から、MySQL に入っているはずの行を作り (画像の URL の頭の付け替えは、to-mysql.mjs とは別に書いた)、
//   MySQL の行と、列ごとに値で比べる。時刻は秒の小数を 6 桁にそろえて比べる。真偽は MySQL の 0/1 を直す。JSON の列は値で比べる。
// - 書き出しに無い行、MySQL に無い行、列の集まりの違い、書き出しの行の数 (_counts) との違いも数える。
// - 小数も double のまま比べる (1 ulp の違いも違いとして出す。to-mysql.mjs は JSON の中の小数を double のまま入れる。#77)。
// - 画像の URL の頭を替えたときは、spots.images と履歴の写しの images に残った前の頭の数を、合わせてと頭ごと (渡した順の番号) に出す (0 のはず)。
//   履歴の写しの中も替えた見込みで比べる (MO の決め。my-server#1214)。--history-images は、前の命令のために同じ意味で受ける。
// - 出すのは、表と id と列の名前と数だけ (値は出さない。利用者の IP と API キーの hash を含むため)。違いが 1 つでもあれば 1 で終わる。
// - 読むだけ (SELECT のほかの文を流さない)。
// - DB に繋げない・読めないときは、誤りの名前と code だけを出して 2 で終わる (利用者の名前と番地を出さない)。
import fs from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import mysql from 'mysql2/promise';

const fail = (message) => {
  process.stderr.write(`止めた: ${message}\n`);
  process.exit(2);
};

const args = process.argv.slice(2);
let input;
const imageBasesFrom = [];
let imageBaseTo;
let historyImages = false;
for (let i = 0; i < args.length; i++) {
  const arg = args[i];
  if (arg === '--image-base-from') imageBasesFrom.push(args[++i]);
  else if (arg === '--image-base-to') imageBaseTo = args[++i];
  else if (arg === '--history-images') historyImages = true;
  else if (arg.startsWith('--')) fail(`知らない旗: ${arg}`);
  else if (!input) input = arg;
  else fail('書き出しのファイルは 1 つだけ指定してください');
}
if (!input) fail('書き出しのファイル (export.jsonl) を指定してください');
if (imageBasesFrom.length > 0 !== Boolean(imageBaseTo))
  fail('--image-base-from と --image-base-to は一緒に指定してください');
if (imageBasesFrom.some((v) => !v || v.startsWith('--'))) fail('--image-base-from の値がありません');
if (historyImages && imageBasesFrom.length === 0)
  fail('--history-images は --image-base-from と --image-base-to と一緒に指定してください');
// 履歴の写しの中の画像の URL も替えた見込みで比べる (MO の決め。my-server#1214)。旗が無くても同じ
if (imageBasesFrom.length > 0) historyImages = true;
// 前の頭 (渡した順の番号を持つ)
const fromPrefixes = imageBasesFrom.map((v, i) => ({ no: i + 1, prefix: `${v.replace(/\/+$/, '')}/`, left: 0 }));
const fromPrefix = fromPrefixes.length > 0;
const toPrefix = imageBaseTo ? `${imageBaseTo.replace(/\/+$/, '')}/` : null;
// 頭どうし (前の頭と新しい頭も) が重なる (同じか、片方がもう片方の頭) ときは止める。どの頭に当たるかが 1 つに決まるように
const allPrefixes = [...fromPrefixes.map((f) => f.prefix), ...(toPrefix ? [toPrefix] : [])];
if (allPrefixes.some((a, i) => allPrefixes.some((b, j) => i !== j && a.startsWith(b))))
  fail('画像の頭どうしが重なっている (同じか、片方がもう片方の頭)');

const ENV_NAMES = ['DB_HOST', 'DB_PORT', 'DB_USER', 'DB_PASSWORD', 'DB_NAME'];
const missing = ENV_NAMES.filter((name) => !process.env[name]);
if (missing.length > 0) fail(`DB の接続の環境変数がありません: ${missing.join(', ')}`);

// --- 書き出しを読む
const TABLES = ['spots', 'spot_history', 'api_keys', 'api_access_logs'];
const exported = Object.fromEntries(TABLES.map((t) => [t, []]));
const counts = {};
// 行は \n だけで分ける。Node 24 の readline は、字の中の U+2028・U+2029 でも行を分ける (Postgres の JSON は、この 2 つの字を逃がさない。#77)
let lineNo = 0;
for (const rawLine of fs.readFileSync(input, 'utf8').split('\n')) {
  const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
  lineNo++;
  if (!line.trim()) continue;
  let rec;
  try {
    rec = JSON.parse(line);
  } catch {
    fail(`${lineNo} 行目が JSON でない`);
  }
  if (rec.table === '_counts') {
    counts[rec.name] = Number(rec.count);
    continue;
  }
  if (!(rec.table in exported)) fail(`${lineNo} 行目の表 (${String(rec.table).slice(0, 40)}) を知らない`);
  exported[rec.table].push(rec.row);
}

// --- 比べる形にそろえる
const PG_TIME = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2})(?:\.(\d{1,6}))?\+00:00$/;
const MY_TIME = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})(?:\.(\d{1,6}))?$/;
const time = (pattern, side) => (value) => {
  const m = typeof value === 'string' ? pattern.exec(value) : null;
  return m ? `${m[1]} ${m[2]}.${(m[3] ?? '').padEnd(6, '0')}` : `(${side} の時刻の形でない)`;
};
const pgTime = time(PG_TIME, '書き出し');
const myTime = time(MY_TIME, 'MySQL');
const fromOf = (url) => (typeof url === 'string' ? fromPrefixes.find((f) => url.startsWith(f.prefix)) : undefined);
const rewrite = (images) =>
  fromPrefix && Array.isArray(images)
    ? images.map((url) => {
        const f = fromOf(url);
        return f ? toPrefix + url.slice(f.prefix.length) : url;
      })
    : images;
// 前の頭が残った要素を、頭ごとに数える (新しい頭の下のものは数えない)
const countOldPrefixes = (images) => {
  if (!fromPrefix || !Array.isArray(images)) return;
  for (const url of images) {
    const f = fromOf(url);
    if (f && !url.startsWith(toPrefix)) f.left++;
  }
};

const TIME_COLUMNS = {
  spots: ['created_at', 'updated_at'],
  spot_history: ['created_at'],
  api_keys: ['created_at', 'updated_at'],
  api_access_logs: ['accessed_at'],
};
/** 書き出しの行 → MySQL に入っているはずの行 */
const expectedRow = (table, row) => {
  const r = { ...row };
  for (const c of TIME_COLUMNS[table]) r[c] = pgTime(r[c]);
  if (table === 'spots') r.images = rewrite(r.images);
  if (table === 'spot_history' && historyImages && r.snapshot && Array.isArray(r.snapshot.images)) {
    r.snapshot = { ...r.snapshot, images: rewrite(r.snapshot.images) };
  }
  return r;
};
/** MySQL の行 → 比べる形 */
const actualRow = (table, row) => {
  const r = { ...row };
  for (const c of TIME_COLUMNS[table]) r[c] = myTime(r[c]);
  if (table === 'api_keys') r.is_active = r.is_active === 1 ? true : r.is_active === 0 ? false : r.is_active;
  return r;
};

// --- MySQL を読む
// 繋ぐ・読む所の誤りは、名前と code だけを出して止める。mysql2 の文言は、DB の利用者の名前と番地を含むことがある
// (アプリの記録の 1 行 src/lib/describeError.ts と同じ形。#77 のレビュー 2 回目)
const describeError = (err) => {
  const name = typeof err?.name === 'string' && /^[A-Za-z]{1,40}$/.test(err.name) ? err.name : 'Error';
  const rawCode = err?.code ?? err?.cause?.code;
  const code = typeof rawCode === 'string' && /^[A-Z0-9_]{1,40}$/.test(rawCode) ? rawCode : 'なし';
  return `${name} (code: ${code})`;
};
let connection;
try {
  connection = await mysql.createConnection({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    dateStrings: true,
    flags: ['-IGNORE_SPACE'],
  });
} catch (err) {
  fail(`DB に繋げない: ${describeError(err)}`);
}
const problems = [];
const summary = [];
let readError = null;
try {
  await connection.query("SET NAMES utf8mb4 COLLATE utf8mb4_0900_bin, time_zone = '+00:00'");
  for (const table of TABLES) {
    const [mysqlRows] = await connection.query(`SELECT * FROM ${table}`);
    const actualById = new Map(mysqlRows.map((row) => [row.id, row]));
    let differing = 0;
    for (const row of exported[table]) {
      const id = String(row.id);
      const mine = actualById.get(row.id);
      if (!mine) {
        problems.push(`${table} ${id}: MySQL に無い`);
        differing++;
        continue;
      }
      actualById.delete(row.id);
      const expected = expectedRow(table, row);
      const actual = actualRow(table, mine);
      const columns = [...new Set([...Object.keys(expected), ...Object.keys(actual)])].sort();
      const bad = columns.filter(
        (c) => !(c in expected) || !(c in actual) || !isDeepStrictEqual(expected[c], actual[c]),
      );
      if (bad.length > 0) {
        problems.push(`${table} ${id}: 列 ${bad.join(', ')} が違う`);
        differing++;
      }
    }
    for (const id of actualById.keys()) {
      problems.push(`${table} ${String(id)}: 書き出しに無い行が MySQL にある`);
      differing++;
    }
    if (!(table in counts)) problems.push(`${table}: 書き出しに行の数 (_counts) が無い`);
    else if (counts[table] !== mysqlRows.length)
      problems.push(`${table}: MySQL の行 ${mysqlRows.length} と、書き出しの行の数 ${counts[table]} が合わない`);
    if (table === 'spots') for (const row of mysqlRows) countOldPrefixes(row.images);
    if (table === 'spot_history' && historyImages) for (const row of mysqlRows) countOldPrefixes(row.snapshot?.images);
    summary.push(`${table}: 書き出し ${exported[table].length} 行、MySQL ${mysqlRows.length} 行、違う行 ${differing}`);
  }
} catch (err) {
  readError = err;
} finally {
  await connection.end().catch(() => {});
}
if (readError) fail(`DB を読めない: ${describeError(readError)}`);
if (fromPrefix) {
  const oldPrefixLeft = fromPrefixes.reduce((n, f) => n + f.left, 0);
  const byPrefix = fromPrefixes.map((f) => `頭 ${f.no}: ${f.left}`).join('、');
  summary.push(
    `前の公開の URL の頭が残った画像: ${oldPrefixLeft} 件 (spots.images${historyImages ? ' と履歴の写し' : ''}。前の頭ごと: ${byPrefix})`,
  );
  if (oldPrefixLeft > 0) problems.push(`前の公開の URL の頭が ${oldPrefixLeft} 件残っている (前の頭ごと: ${byPrefix})`);
}
process.stdout.write(`${summary.join('\n')}\n`);
if (problems.length > 0) {
  process.stdout.write(
    `違い: ${problems.length} 件\n${problems.slice(0, 50).join('\n')}\n${problems.length > 50 ? `(ほか ${problems.length - 50} 件)\n` : ''}`,
  );
  process.exit(1);
}
process.stdout.write('違い: 0 件 (4 表の全行・全列が一致した)\n');
