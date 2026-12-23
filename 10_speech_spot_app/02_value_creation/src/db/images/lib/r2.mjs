// R2 (S3 の口) への上げ・消し (#24・#26 の段 4・6)。アプリの依存の @aws-sdk/client-s3 を使う (新しい依存なし)。
// 鍵は、この仕事だけの鍵 (MO の決め C) を環境変数で受ける。アプリの鍵の名 (R2_*) と分け、値は出力に出さない。
//   N24_R2_ACCESS_KEY_ID・N24_R2_SECRET_ACCESS_KEY・N24_R2_BUCKET と、N24_R2_ACCOUNT_ID (R2 の口を作る) か N24_R2_ENDPOINT (手元の試し)
import { createHash } from 'node:crypto';
import { DeleteObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';

const NAMES = ['N24_R2_ACCESS_KEY_ID', 'N24_R2_SECRET_ACCESS_KEY', 'N24_R2_BUCKET'];

/** 環境変数から口を作る。足りなければ、名前だけを出して投げる (値は出さない) */
export function clientFromEnv(env = process.env) {
  const missing = NAMES.filter((n) => !env[n]);
  if (!env.N24_R2_ENDPOINT && !env.N24_R2_ACCOUNT_ID) missing.push('N24_R2_ACCOUNT_ID か N24_R2_ENDPOINT');
  if (missing.length) throw new Error(`鍵の環境変数が無い: ${missing.join('、')}`);
  const endpoint = env.N24_R2_ENDPOINT || `https://${env.N24_R2_ACCOUNT_ID}.r2.cloudflarestorage.com`;
  const client = new S3Client({
    region: 'auto',
    endpoint,
    forcePathStyle: Boolean(env.N24_R2_ENDPOINT), // 手元の試しの偽物は道の形で受ける
    credentials: { accessKeyId: env.N24_R2_ACCESS_KEY_ID, secretAccessKey: env.N24_R2_SECRET_ACCESS_KEY },
    // 中身の照らしは、こちらで計算した Content-MD5 で行う。SDK の既定の checksum (CRC32 の後付け) は、要るときだけにする
    // (S3 互換の置き場で扱いが分かれる所を避ける)
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  });
  return { client, bucket: env.N24_R2_BUCKET };
}

export const md5Hex = (buf) => createHash('md5').update(buf).digest('hex');

/** object を読む (中身は取らない)。無ければ exists: false */
export async function headObject({ client, bucket }, key) {
  try {
    const r = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
    return { exists: true, size: Number(r.ContentLength), etag: String(r.ETag ?? '').replace(/"/g, ''), type: r.ContentType ?? null };
  } catch (e) {
    const status = e?.$metadata?.httpStatusCode;
    if (status === 404 || e?.name === 'NotFound' || e?.name === 'NoSuchKey') return { exists: false };
    throw e;
  }
}

/**
 * 新しい key に 1 つ上げる (段 4)。先に読み、同じ大きさ・同じ md5 のものがあれば上げない (続きから流す)。
 * 違うものがあれば上書きせずに投げる。上げた後に読み直し、大きさと md5 (ETag) を照らす
 */
export async function uploadOne(r2, key, body) {
  const md5 = md5Hex(body);
  const before = await headObject(r2, key);
  if (before.exists) {
    if (before.size === body.length && before.etag === md5) return { result: 'already', md5 };
    throw new Error('新しい key に、違う中身の object が既にある (上書きしない)');
  }
  await r2.client.send(new PutObjectCommand({
    Bucket: r2.bucket,
    Key: key,
    Body: body,
    ContentType: 'image/jpeg',
    ContentMD5: Buffer.from(md5, 'hex').toString('base64'),
  }));
  const after = await headObject(r2, key);
  if (!after.exists || after.size !== body.length || after.etag !== md5) throw new Error('上げた後の読み直しが合わない');
  return { result: 'uploaded', md5 };
}

/** 古い key を 1 つ消す (段 6)。消した後に読み直し、無いことを照らす。初めから無ければ gone */
export async function deleteOne(r2, key) {
  const before = await headObject(r2, key);
  if (!before.exists) return { result: 'gone' };
  await r2.client.send(new DeleteObjectCommand({ Bucket: r2.bucket, Key: key }));
  const after = await headObject(r2, key);
  if (after.exists) throw new Error('消した後も読める');
  return { result: 'deleted', size: before.size };
}
