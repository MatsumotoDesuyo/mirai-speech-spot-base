// ===========================================
// 切り替え (my-server#1101 §12 の順 9) のデータの変換: export-from-postgres.sql の書き出し (JSONL) を、MySQL に入れる SQL にする (#73)
// ===========================================
// 使い方 (このフォルダの上の src で `pnpm install` した後。mysql2 の escape を使う。bash で流す。Windows PowerShell 5.1 の > は、
// 頭に BOM を付け、改行を CRLF にする):
//   node db/convert/to-mysql.mjs export.jsonl [--image-base-from <前の頭> [--image-base-from <前の頭 2> …] --image-base-to <新しい公開の URL>] [--history-images] > import.sql
//   mysql --default-character-set=utf8mb4 -h <DB_HOST> -P <DB_PORT> -u <DB_USER> -p <DB_NAME> < import.sql
// - id・時刻・配列・履歴の写しは、値のまま移す (時刻は UTC の DATETIME(6) の字に直す)。
// - --image-base-from/--image-base-to: spots.images の各要素の頭 (前の頭 + /) を、新しい公開の URL + / に替える。
//   --image-base-from は繰り返して、前の頭を複数渡せる (どれも --image-base-to に替える。#77)。頭どうしが重なる (同じか、片方がもう片方の頭) と止める。
//   渡したどの頭でもない要素があれば止める。spot_history の写しの images も替える (MO の決め。my-server#1214。#77)。
//   頭の値 (ホストの名前) は repo に書かない。当日に命令の引数で渡す。出力には頭の番号 (渡した順) と数だけを出す。
//   --history-images は、前の命令のために同じ意味で受ける。--image-base-from/--image-base-to と一緒に使う (それだけでは止める)。
// - JSON の列の中の小数 (履歴の写しの lat・lng など) は、double のまま入れる。MySQL 8.4 は JSON の字を読むとき、17 桁の小数を
//   1 ulp ずらして保存することがある (#77)。安全な整数でない数 (小数と、絶対値が 2^53 以上の数) は、JSON_SET で double の literal
//   (指数の形。SQL の読みは正しく丸める) から入れ直す。
// - 値の形が違う行 (時刻の NULL、+00:00 でない時刻、64 字でない api_key_hash、TEXT に入らない長さ など) があれば、
//   表と id と列だけを出して止める (値は出さない)。
// - 出す SQL は、頭で接続の sql_mode を MySQL 8.4 の既定 (strict) に決める。字の中の \ の逃がし (mysql2 の escape) が、
//   サーバーの sql_mode (NO_BACKSLASH_ESCAPES の有無) によらず同じに読まれるように。
// - 出す SQL は 1 つの transaction。最後に表ごとの行の数を、書き出しの数 (_counts) と照らし、合わなければ
//   schema_migrations に NULL を入れて止める (mysql の CLI は誤りで止まり、transaction は取り消される)。
// - 出力 (import.sql) は利用者の IP と API キーの hash を含む。repo に入れない。扱いは platform の dump と同じ。
import fs from 'node:fs';
import mysql from 'mysql2';

const fail = (message) => {
  process.stderr.write(`止めた: ${message}\n`);
  process.exit(1);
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
// 履歴の写しの中の画像の URL も替える (MO の決め。my-server#1214)。旗が無くても替える
if (imageBasesFrom.length > 0) historyImages = true;
const trimBase = (v) => (v ? v.replace(/\/+$/, '') : v);
// 前の頭 (渡した順の番号を持つ)
const fromPrefixes = imageBasesFrom.map((v, i) => ({ no: i + 1, prefix: `${trimBase(v)}/`, spots: 0, history: 0 }));
const fromPrefix = fromPrefixes.length > 0;
const toPrefix = imageBaseTo ? `${trimBase(imageBaseTo)}/` : null;
// 頭どうし (前の頭と新しい頭も) が重なる (同じか、片方がもう片方の頭) ときは止める。どの頭に当たるかが 1 つに決まるように
const allPrefixes = [...fromPrefixes.map((f) => f.prefix), ...(toPrefix ? [toPrefix] : [])];
if (allPrefixes.some((a, i) => allPrefixes.some((b, j) => i !== j && a.startsWith(b))))
  fail('画像の頭どうしが重なっている (同じか、片方がもう片方の頭)');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PG_TIME = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2})(\.\d{1,6})?\+00:00$/;
const TEXT_MAX_BYTES = 65535;
const CAR = new Set(['allowed', 'brief_stop', 'not_allowed']);
const OPS = new Set(['INSERT', 'UPDATE', 'DELETE']);

const problems = [];
const problem = (table, id, column, what) => problems.push(`${table} ${id ?? '(id なし)'} ${column}: ${what}`);

const toDbTime = (table, id, column, value) => {
  if (typeof value !== 'string') {
    problem(table, id, column, '時刻が無い (NULL)');
    return null;
  }
  const m = PG_TIME.exec(value);
  if (!m) {
    problem(table, id, column, '時刻の形が +00:00 の ISO の形でない');
    return null;
  }
  return `${m[1]} ${m[2]}${m[3] ?? ''}`;
};
const text = (table, id, column, value, { nullable = false, maxBytes = TEXT_MAX_BYTES } = {}) => {
  if (value === null || value === undefined) {
    if (!nullable) problem(table, id, column, 'NULL は入らない');
    return null;
  }
  if (typeof value !== 'string') {
    problem(table, id, column, '字でない');
    return null;
  }
  if (Buffer.byteLength(value, 'utf8') > maxBytes) problem(table, id, column, `${maxBytes} バイトを超える`);
  return value;
};
const uuid = (table, id, column, value) => {
  if (typeof value !== 'string' || !UUID.test(value)) problem(table, id, column, 'UUID の形でない');
  return value;
};
const stringArray = (table, id, column, value, { nullable }) => {
  if (value === null) {
    if (!nullable) problem(table, id, column, 'NULL は入らない');
    return null;
  }
  if (!Array.isArray(value) || value.some((v) => typeof v !== 'string')) problem(table, id, column, '字の配列でない');
  return value;
};
const rewriteImages = (table, id, column, images) => {
  if (!fromPrefix || !Array.isArray(images)) return images;
  return images.map((url) => {
    const from = typeof url === 'string' ? fromPrefixes.find((f) => url.startsWith(f.prefix)) : undefined;
    if (!from) {
      problem(table, id, column, '渡した前の頭のどれの下にも無い画像の URL がある');
      return url;
    }
    from[table === 'spots' ? 'spots' : 'history']++;
    return toPrefix + url.slice(from.prefix.length);
  });
};

const rows = { spots: [], spot_history: [], api_keys: [], api_access_logs: [] };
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
  if (!(rec.table in rows)) fail(`${lineNo} 行目の表 (${String(rec.table).slice(0, 40)}) を知らない`);
  rows[rec.table].push(rec.row);
}

// --- 値を確かめて、MySQL の列の値にする
const spots = rows.spots.map((r) => {
  const t = 'spots';
  const id = uuid(t, r.id, 'id', r.id);
  if (!Number.isInteger(r.rating) || r.rating < 1 || r.rating > 10) problem(t, id, 'rating', '1〜10 の整数でない');
  if (r.best_time !== null && (!Array.isArray(r.best_time) || r.best_time.some((v) => !Number.isInteger(v)))) {
    problem(t, id, 'best_time', '整数の配列でない');
  }
  for (const c of ['lat', 'lng']) if (typeof r[c] !== 'number' || !Number.isFinite(r[c])) problem(t, id, c, '数でない');
  if (!CAR.has(r.car_accessibility)) problem(t, id, 'car_accessibility', '決めた 3 つの値でない');
  return {
    id,
    title: text(t, id, 'title', r.title),
    description: text(t, id, 'description', r.description, { nullable: true }),
    rating: r.rating,
    best_time: r.best_time,
    lat: r.lat,
    lng: r.lng,
    audience_attributes: stringArray(t, id, 'audience_attributes', r.audience_attributes, { nullable: true }),
    car_accessibility: r.car_accessibility,
    images: rewriteImages(t, id, 'images', stringArray(t, id, 'images', r.images, { nullable: false })),
    created_at: toDbTime(t, id, 'created_at', r.created_at),
    updated_at: toDbTime(t, id, 'updated_at', r.updated_at),
  };
});
const history = rows.spot_history.map((r) => {
  const t = 'spot_history';
  const id = uuid(t, r.id, 'id', r.id);
  if (!OPS.has(r.operation)) problem(t, id, 'operation', '決めた 3 つの値でない');
  if (!r.snapshot || typeof r.snapshot !== 'object' || Array.isArray(r.snapshot))
    problem(t, id, 'snapshot', 'オブジェクトでない');
  const snapshot =
    historyImages && r.snapshot && Array.isArray(r.snapshot.images)
      ? { ...r.snapshot, images: rewriteImages(t, id, 'snapshot.images', r.snapshot.images) }
      : r.snapshot;
  return {
    id,
    spot_id: uuid(t, id, 'spot_id', r.spot_id),
    snapshot,
    operation: r.operation,
    created_at: toDbTime(t, id, 'created_at', r.created_at),
  };
});
const keyIds = new Set();
const keys = rows.api_keys.map((r) => {
  const t = 'api_keys';
  const id = uuid(t, r.id, 'id', r.id);
  keyIds.add(id);
  if (typeof r.api_key_hash !== 'string' || !/^[0-9a-f]{64}$/.test(r.api_key_hash))
    problem(t, id, 'api_key_hash', '64 字の 16 進でない');
  if (typeof r.is_active !== 'boolean') problem(t, id, 'is_active', '真偽でない');
  return {
    id,
    app_name: text(t, id, 'app_name', r.app_name),
    api_key_hash: r.api_key_hash,
    api_key_prefix: text(t, id, 'api_key_prefix', r.api_key_prefix, { maxBytes: 32 }),
    is_active: r.is_active,
    created_at: toDbTime(t, id, 'created_at', r.created_at),
    updated_at: toDbTime(t, id, 'updated_at', r.updated_at),
  };
});
const logs = rows.api_access_logs.map((r) => {
  const t = 'api_access_logs';
  const id = uuid(t, r.id, 'id', r.id);
  const apiKeyId = uuid(t, id, 'api_key_id', r.api_key_id);
  if (!keyIds.has(apiKeyId)) problem(t, id, 'api_key_id', 'api_keys に無い鍵を指す');
  if (!Number.isInteger(r.response_status)) problem(t, id, 'response_status', '整数でない');
  return {
    id,
    api_key_id: apiKeyId,
    accessed_at: toDbTime(t, id, 'accessed_at', r.accessed_at),
    response_status: r.response_status,
    ip_address: text(t, id, 'ip_address', r.ip_address, { nullable: true }),
  };
});

for (const [table, list] of Object.entries({ spots, spot_history: history, api_keys: keys, api_access_logs: logs })) {
  if (!(table in counts)) problems.push(`${table}: 書き出しに行の数 (_counts) が無い`);
  else if (counts[table] !== list.length)
    problems.push(`${table}: 書き出した行 ${list.length} と行の数 ${counts[table]} が合わない`);
}
if (problems.length > 0) {
  process.stderr.write(`止めた: 値の形が違うものが ${problems.length} 件\n${problems.slice(0, 50).join('\n')}\n`);
  process.exit(1);
}

// --- SQL を出す
const e = (v) => mysql.escape(v);
// JSON の字の中の、安全な整数 (絶対値が 2^53 未満の整数) でない数を、JSON の path と値の組にして集める。
// 小数のほか、2^64 を超える整数の値も、MySQL が JSON の字を読むときにずらすことがある (#77 のレビュー 3 回目の任意 1)
const jsonPath = (keys) => `$${keys.map((k) => (typeof k === 'number' ? `[${k}]` : `.${JSON.stringify(k)}`)).join('')}`;
const nonIntegerNumbers = (value, keys = [], found = []) => {
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) found.push([jsonPath(keys), value]);
  } else if (Array.isArray(value)) {
    value.forEach((v, i) => nonIntegerNumbers(v, [...keys, i], found));
  } else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) nonIntegerNumbers(v, [...keys, k], found);
  }
  return found;
};
let exactDoubles = 0;
// JSON の列の値。安全な整数でない数は、MySQL が JSON の字を読むときにずらさないよう、double の literal から JSON_SET で入れ直す
const json = (v) => {
  if (v === null || v === undefined) return 'NULL';
  const text = e(JSON.stringify(v));
  const doubles = nonIntegerNumbers(v);
  if (doubles.length === 0) return text;
  exactDoubles += doubles.length;
  return `JSON_SET(CAST(${text} AS JSON), ${doubles.map(([p, n]) => `${e(p)}, ${n.toExponential()}`).join(', ')})`;
};
const out = [];
out.push('-- #73 の to-mysql.mjs が作った。利用者の IP と API キーの hash を含む。repo に入れない');
// mysql2 の escape は \ で逃がす。NO_BACKSLASH_ESCAPES のサーバーでも同じに読まれるよう、この接続の sql_mode を決める (\ を含まない文)
out.push(
  "SET SESSION sql_mode = 'ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION';",
);
out.push('SET NAMES utf8mb4 COLLATE utf8mb4_0900_bin;');
out.push("SET time_zone = '+00:00';");
out.push('START TRANSACTION;');
const chunked = (list, size, fn) => {
  for (let i = 0; i < list.length; i += size) fn(list.slice(i, i + size));
};
chunked(keys, 200, (part) =>
  out.push(
    'INSERT INTO api_keys (id, app_name, api_key_hash, api_key_prefix, is_active, created_at, updated_at) VALUES\n' +
      part
        .map(
          (r) =>
            `(${e(r.id)}, ${e(r.app_name)}, ${e(r.api_key_hash)}, ${e(r.api_key_prefix)}, ${r.is_active ? 'TRUE' : 'FALSE'}, ${e(r.created_at)}, ${e(r.updated_at)})`,
        )
        .join(',\n') +
      ';',
  ),
);
chunked(logs, 200, (part) =>
  out.push(
    'INSERT INTO api_access_logs (id, api_key_id, accessed_at, response_status, ip_address) VALUES\n' +
      part
        .map(
          (r) => `(${e(r.id)}, ${e(r.api_key_id)}, ${e(r.accessed_at)}, ${e(r.response_status)}, ${e(r.ip_address)})`,
        )
        .join(',\n') +
      ';',
  ),
);
chunked(spots, 200, (part) =>
  out.push(
    'INSERT INTO spots (id, title, description, rating, best_time, lat, lng, audience_attributes, car_accessibility, images, created_at, updated_at) VALUES\n' +
      part
        .map(
          (r) =>
            `(${e(r.id)}, ${e(r.title)}, ${e(r.description)}, ${e(r.rating)}, ${json(r.best_time)}, ${e(r.lat)}, ${e(r.lng)}, ${json(r.audience_attributes)}, ${e(r.car_accessibility)}, ${json(r.images)}, ${e(r.created_at)}, ${e(r.updated_at)})`,
        )
        .join(',\n') +
      ';',
  ),
);
chunked(history, 200, (part) =>
  out.push(
    'INSERT INTO spot_history (id, spot_id, snapshot, operation, created_at) VALUES\n' +
      part
        .map((r) => `(${e(r.id)}, ${e(r.spot_id)}, ${json(r.snapshot)}, ${e(r.operation)}, ${e(r.created_at)})`)
        .join(',\n') +
      ';',
  ),
);
// 行の数の照らし。合わなければ NOT NULL の列に NULL を入れて止める (transaction は取り消される)
out.push(
  'INSERT INTO schema_migrations (version) VALUES (IF(' +
    `(SELECT COUNT(*) FROM spots) = ${spots.length} AND (SELECT COUNT(*) FROM spot_history) = ${history.length} AND ` +
    `(SELECT COUNT(*) FROM api_keys) = ${keys.length} AND (SELECT COUNT(*) FROM api_access_logs) = ${logs.length}, ` +
    "'import-supabase', NULL));",
);
out.push('COMMIT;');
out.push(
  "SELECT 'spots' AS t, COUNT(*) AS n FROM spots UNION ALL SELECT 'spot_history', COUNT(*) FROM spot_history " +
    "UNION ALL SELECT 'api_keys', COUNT(*) FROM api_keys UNION ALL SELECT 'api_access_logs', COUNT(*) FROM api_access_logs;",
);
process.stdout.write(`${out.join('\n')}\n`);
process.stderr.write(
  `作った: spots ${spots.length}、spot_history ${history.length}、api_keys ${keys.length}、api_access_logs ${logs.length}` +
    `${
      fromPrefix
        ? `、画像の URL の頭を替えた (spots.images の要素 ${spots.reduce((n, s) => n + (s.images?.length ?? 0), 0)} 件${historyImages ? '、履歴の写しも' : ''}。` +
          `前の頭ごと: ${fromPrefixes.map((f) => `頭 ${f.no} は spots ${f.spots}・履歴 ${f.history}`).join('、')})`
        : ''
    }` +
    `、JSON の中の小数 ${exactDoubles} 個を double のまま入れた\n`,
);
