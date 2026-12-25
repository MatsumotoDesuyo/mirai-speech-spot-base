import { S3Client, PutObjectCommand, ListObjectsV2Command, DeleteObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import {
  ImageObjectDeleteTimeoutError,
  ImageObjectStoreError,
  isSpotObjectKey,
  SPOT_OBJECT_PREFIX,
  type IImageObjectStore,
  type StoredImageObject,
} from '@/domain/repositories/IImageObjectStore';

const R2_ACCOUNT_ID = process.env.R2_ACCOUNT_ID!;
const R2_ACCESS_KEY_ID = process.env.R2_ACCESS_KEY_ID!;
const R2_SECRET_ACCESS_KEY = process.env.R2_SECRET_ACCESS_KEY!;
const R2_BUCKET_NAME = process.env.R2_BUCKET_NAME!;

// R2クライアント（サーバーサイドのみ）。画像の本体はサーバーを通らず、ブラウザが presigned URL で R2 に直に上げる。
// サーバーで上げる手 (uploadImage) は、使われていなかったので #63 で消した。
const r2Client = new S3Client({
  region: 'auto',
  endpoint: `https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
  credentials: {
    accessKeyId: R2_ACCESS_KEY_ID,
    secretAccessKey: R2_SECRET_ACCESS_KEY,
  },
});

const R2_BUCKET = R2_BUCKET_NAME;

// 公開URL生成
export function getPublicUrl(key: string): string {
  const publicUrl = process.env.NEXT_PUBLIC_R2_PUBLIC_URL;
  return `${publicUrl}/${key}`;
}

// Presigned URL生成（クライアントからの直接アップロード用）
export async function generatePresignedUploadUrl(
  fileName: string,
  contentType: string,
): Promise<{ uploadUrl: string; publicUrl: string; key: string }> {
  const sanitizedName = fileName.replace(/[^a-zA-Z0-9.-]/g, '_');
  const key = `spots/${Date.now()}-${sanitizedName}`;

  const command = new PutObjectCommand({
    Bucket: R2_BUCKET,
    Key: key,
    ContentType: contentType,
  });

  const uploadUrl = await getSignedUrl(r2Client, command, { expiresIn: 600 });
  const publicUrl = getPublicUrl(key);

  return { uploadUrl, publicUrl, key };
}

/**
 * 掃除の置き場の呼び出し 1 回の時間切れ (#123 のレビュー 1 回目の任意 3)。答えが返らないまま口の同時の守りが立ち続けないように。
 * 上げる署名 (generatePresignedUploadUrl) は置き場に呼び出しを送らないので当たらない
 */
const R2_CALL_TIMEOUT_MS = 30_000;

/** 一覧の頁の数の上限 (1 頁は最大 1,000 本。止まらない頁送りを止めるため。100 万本を超える置き場は、この作りの外) */
const MAX_LIST_PAGES = 1000;

/**
 * `spots/` の下の object を全部読む (#123 の掃除)。ListObjectsV2 を、続きの印で頁送りする。
 * 読めない・途中で切れた (続きがあるのに印が無い)・key や時刻の欠けた行があるときは、ImageObjectStoreError を投げる
 * (SDK の誤りは cause にだけ置く。文言は bucket や口を含みうる)
 */
export async function listSpotObjects(): Promise<StoredImageObject[]> {
  const objects: StoredImageObject[] = [];
  let continuationToken: string | undefined;
  for (let page = 0; page < MAX_LIST_PAGES; page++) {
    let response;
    try {
      response = await r2Client.send(
        new ListObjectsV2Command({ Bucket: R2_BUCKET, Prefix: SPOT_OBJECT_PREFIX, ContinuationToken: continuationToken }),
        { abortSignal: AbortSignal.timeout(R2_CALL_TIMEOUT_MS) },
      );
    } catch (err) {
      throw new ImageObjectStoreError('置き場の一覧を読めなかった', { cause: err });
    }
    for (const item of response.Contents ?? []) {
      const lastModifiedMs = item.LastModified instanceof Date ? item.LastModified.getTime() : Number.NaN;
      if (typeof item.Key !== 'string' || Number.isNaN(lastModifiedMs)) {
        throw new ImageObjectStoreError('置き場の一覧に、key か時刻の欠けた行がある');
      }
      objects.push({ key: item.Key, lastModifiedMs });
    }
    if (!response.IsTruncated) return objects;
    if (!response.NextContinuationToken) throw new ImageObjectStoreError('置き場の一覧が途中で切れた (続きの印が無い)');
    continuationToken = response.NextContinuationToken;
  }
  throw new ImageObjectStoreError('置き場の一覧の頁が上限を超えた');
}

/**
 * `spots/` の下の 1 本を消す (#123 の掃除)。頭の違う key は、置き場に送らずに投げる。
 * 時間切れの合図で止まったときは ImageObjectDeleteTimeoutError を投げる (置き場の側で消えたかは分からない。
 * #123 の PR-B のレビュー 2 回目の任意 2)。ほかの誤りは ImageObjectStoreError
 */
export async function deleteSpotObject(key: string): Promise<void> {
  if (!isSpotObjectKey(key)) throw new ImageObjectStoreError('spots/ の下の key ではない');
  const signal = AbortSignal.timeout(R2_CALL_TIMEOUT_MS);
  try {
    await r2Client.send(new DeleteObjectCommand({ Bucket: R2_BUCKET, Key: key }), { abortSignal: signal });
  } catch (err) {
    if (signal.aborted) {
      throw new ImageObjectDeleteTimeoutError('置き場の object の消しが時間切れになった', { cause: err });
    }
    throw new ImageObjectStoreError('置き場の object を消せなかった', { cause: err });
  }
}

/** 掃除の use case に渡す置き場 (#123) */
export const r2ImageObjectStore: IImageObjectStore = { listSpotObjects, deleteSpotObject };
