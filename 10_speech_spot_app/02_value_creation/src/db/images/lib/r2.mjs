// R2 (S3 の口) への上げ・消し (#24・#26 の段 4・6 と、その戻す手)。アプリの依存の @aws-sdk/client-s3 を使う (新しい依存なし)。
// 鍵は、この仕事だけの鍵 (MO の決め C) を環境変数で受ける。アプリの鍵の名 (R2_*) と分け、値は出力に出さない。
//   N24_R2_ACCESS_KEY_ID・N24_R2_SECRET_ACCESS_KEY・N24_R2_BUCKET と、N24_R2_ACCOUNT_ID (本番の R2 の口) か N24_R2_ENDPOINT (手元の試し) の
//   どちらか 1 つ (両方あれば止める。どちらを向くかを黙って決めない)
import { createHash } from 'node:crypto';
import { DeleteObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';

const NAMES = ['N24_R2_ACCESS_KEY_ID', 'N24_R2_SECRET_ACCESS_KEY', 'N24_R2_BUCKET'];

// 値の形 (R2 の決まり): アカウントの ID と鍵の ID は小文字の 16 進 32 桁、秘密は小文字の 16 進 64 桁、bucket は小文字・数字・- の 3〜63 字で
// 頭と末尾は小文字か数字。手元の口は http(s)://ホスト[:口]。前後の空白・改行・引用符や大文字があると、置き場が返す字と 1 字ずれて
// 誤りの字から外れない (PR #137 のレビュー 1 回目の推奨 1) ので、形が違えば名だけを出して、何も送らずに止まる
const SHAPES = {
  N24_R2_ACCOUNT_ID: [/^[0-9a-f]{32}$/, '小文字の 16 進 32 桁'],
  N24_R2_ACCESS_KEY_ID: [/^[0-9a-f]{32}$/, '小文字の 16 進 32 桁'],
  N24_R2_SECRET_ACCESS_KEY: [/^[0-9a-f]{64}$/, '小文字の 16 進 64 桁'],
  N24_R2_BUCKET: [/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/, '小文字・数字・- の 3〜63 字、頭と末尾は小文字か数字'],
  N24_R2_ENDPOINT: [/^https?:\/\/[A-Za-z0-9.-]+(:\d{1,5})?\/?$/, 'http(s)://ホスト[:口]'],
};

export const md5Hex = (buf) => createHash('md5').update(buf).digest('hex');

/**
 * 環境変数から口を作る。足りない・口が 2 つ・値の形が違う、のどれでも、名前だけを出して投げる (値は出さない)。
 * dest は宛先 (口の種類・口・バケット) の sha256 の頭 8 字 (platform の線にそろえる。記録と status で宛先を見分けるため。値は出さない)
 * @param {Record<string, string | undefined>} [env]
 */
export function clientFromEnv(env = process.env) {
  const missing = NAMES.filter((n) => !env[n]);
  if (!env.N24_R2_ENDPOINT && !env.N24_R2_ACCOUNT_ID) missing.push('N24_R2_ACCOUNT_ID か N24_R2_ENDPOINT');
  if (missing.length) throw new Error(`鍵の環境変数が無い: ${missing.join('、')}`);
  if (env.N24_R2_ENDPOINT && env.N24_R2_ACCOUNT_ID)
    throw new Error('N24_R2_ENDPOINT と N24_R2_ACCOUNT_ID の両方がある (どちらか 1 つにする)');
  const bad = Object.keys(SHAPES).filter((n) => env[n] && !SHAPES[n][0].test(env[n]));
  if (bad.length)
    throw new Error(
      `鍵の環境変数の形が違う (前後の空白・改行・引用符・大文字が無いかを見る): ${bad.map((n) => `${n} (${SHAPES[n][1]})`).join('、')}`,
    );
  const local = Boolean(env.N24_R2_ENDPOINT);
  const endpoint = local ? env.N24_R2_ENDPOINT : `https://${env.N24_R2_ACCOUNT_ID}.r2.cloudflarestorage.com`;
  const client = new S3Client({
    region: 'auto',
    endpoint,
    forcePathStyle: local, // 手元の試しの偽物は道の形で受ける
    credentials: { accessKeyId: env.N24_R2_ACCESS_KEY_ID, secretAccessKey: env.N24_R2_SECRET_ACCESS_KEY },
    // 中身の照らしは、こちらで計算した Content-MD5 で行う。SDK の既定の checksum (CRC32 の後付け) は、要るときだけにする
    // (S3 互換の置き場で扱いが分かれる所を避ける)
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  });
  const dest = createHash('sha256')
    .update(`${local ? 'local' : 'r2'}\n${endpoint}\n${env.N24_R2_BUCKET}`)
    .digest('hex')
    .slice(0, 8);
  return {
    client,
    bucket: env.N24_R2_BUCKET,
    kind: local ? '手元の口 (N24_R2_ENDPOINT)' : '本番の R2 (N24_R2_ACCOUNT_ID の口)',
    dest,
  };
}

/**
 * 出力に出す誤りの字から、鍵の秘密・鍵の ID・置き場の口・アカウント・バケットの値と、ホストの名と URL を外す (公開の場に貼られても値が出ないように)
 * @param {unknown} message
 * @param {Record<string, string | undefined>} [env]
 */
export function cleanMessage(message, env = process.env) {
  let s = String(message ?? '');
  // 鍵の ID は要求の頭に載るので、S3 互換の置き場が誤りの文言にそのまま返しうる。秘密は送らないが、念のため同じく外す。
  // 値そのものに加えて、前後の空白・改行・引用符を落とした形も、大文字・小文字を問わずに外す (長いものから)。
  // 外せるのは値がまるごとの字で入っているときだけ (一部だけ・途中で割った形・base64 にした形・3 字より短い値は外れない)
  const forms = new Set();
  for (const v of [
    env.N24_R2_SECRET_ACCESS_KEY,
    env.N24_R2_ACCESS_KEY_ID,
    env.N24_R2_ENDPOINT,
    env.N24_R2_ACCOUNT_ID,
    env.N24_R2_BUCKET,
  ]) {
    if (!v) continue;
    for (const f of [v, v.trim(), v.replace(/^[\s"'`]+|[\s"'`]+$/g, '')]) if (f.length >= 3) forms.add(f);
  }
  for (const f of [...forms].sort((a, b) => b.length - a.length)) {
    s = s.replace(new RegExp(f.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), '<…>');
  }
  s = s.replace(/https?:\/\/[^\s'")]+/g, '<URL>');
  // ホストの名の形 (点で繋がった名で、最後の区切りが字で始まる)。末尾を決め打ちにしない。前が / か \ のもの (パスの中のファイルの名) は残す
  s = s.replace(
    /(?<![\\/\w.-])(?:[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\.)+[A-Za-z](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?![\w-])/g,
    '<host>',
  );
  return s;
}

/** object を読む (中身は取らない)。無ければ exists: false */
export async function headObject({ client, bucket }, key) {
  try {
    const r = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
    return {
      exists: true,
      size: Number(r.ContentLength),
      etag: String(r.ETag ?? '').replace(/"/g, ''),
      type: r.ContentType ?? null,
    };
  } catch (e) {
    const status = e?.$metadata?.httpStatusCode;
    if (status === 404 || e?.name === 'NotFound' || e?.name === 'NoSuchKey') return { exists: false };
    throw e;
  }
}

/** 置き場の object が、この大きさと md5 のものか */
export async function objectMatches(r2, key, size, md5) {
  const h = await headObject(r2, key);
  return h.exists && h.size === size && h.etag === md5;
}

/**
 * key に 1 つ上げる (段 4 と、古い object を上げ直す戻す手)。毎回、先に置き場を読む (手元の記録には頼らない):
 * 同じ大きさ・同じ md5 のものがあれば上げない (already)。違うものがあれば上書きせずに投げる。
 * 上げた後に読み直し、大きさと md5 (ETag) を照らす
 */
export async function putVerified(r2, key, body, contentType) {
  const md5 = md5Hex(body);
  const before = await headObject(r2, key);
  if (before.exists) {
    if (before.size === body.length && before.etag === md5) return { result: 'already', md5 };
    throw new Error('その key に、違う中身の object が既にある (上書きしない)');
  }
  await r2.client.send(
    new PutObjectCommand({
      Bucket: r2.bucket,
      Key: key,
      Body: body,
      ContentType: contentType,
      ContentMD5: Buffer.from(md5, 'hex').toString('base64'),
    }),
  );
  if (!(await objectMatches(r2, key, body.length, md5))) throw new Error('上げた後の読み直しが合わない');
  return { result: 'uploaded', md5 };
}

/** key を 1 つ消す (段 6 と、新しい object を消す戻す手)。消した後に読み直し、無いことを照らす。初めから無ければ gone */
export async function deleteVerified(r2, key) {
  const before = await headObject(r2, key);
  if (!before.exists) return { result: 'gone' };
  await r2.client.send(new DeleteObjectCommand({ Bucket: r2.bucket, Key: key }));
  if ((await headObject(r2, key)).exists) throw new Error('消した後も読める');
  return { result: 'deleted', size: before.size };
}
