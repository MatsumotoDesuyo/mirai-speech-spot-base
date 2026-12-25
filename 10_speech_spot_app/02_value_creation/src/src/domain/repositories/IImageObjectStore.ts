/**
 * 画像の置き場 (R2) の、スポットの画像の頭 (`spots/`) の下の一覧と、1 本ずつの消し (#123 の掃除)。
 * 実装は src/lib/r2/client.ts (`r2ImageObjectStore`)。まとめて消す命令と bucket の設定には触れない。
 */

/** スポットの画像の key の頭。上げる道 (generatePresignedUploadUrl) は、この頭の下に上げる */
export const SPOT_OBJECT_PREFIX = 'spots/';

export interface StoredImageObject {
  key: string;
  /** 置き場の最後の書き込みの時刻 (UTC の ms) */
  lastModifiedMs: number;
}

export interface IImageObjectStore {
  /** `spots/` の下の object を全部読む (全頁)。読めない・途中で切れたときは投げる */
  listSpotObjects(): Promise<StoredImageObject[]>;
  /** `spots/` の下の 1 本を消す。頭の違う key は、置き場に送らずに投げる */
  deleteSpotObject(key: string): Promise<void>;
}

/** key が `spots/` の下の 1 本か (頭の後ろに字があり、制御文字と `\` を含まず、`.`・`..` の段が無い) */
export function isSpotObjectKey(key: unknown): key is string {
  if (typeof key !== 'string' || !key.startsWith(SPOT_OBJECT_PREFIX) || key.length <= SPOT_OBJECT_PREFIX.length)
    return false;
  for (let i = 0; i < key.length; i++) {
    const code = key.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f || code === 0x5c) return false;
  }
  return !key.split('/').some((segment) => segment === '.' || segment === '..');
}

/** 置き場を読めなかった・消せなかった (#123)。置き場の SDK の誤りは cause にだけ置く (文言は bucket や口を含みうる) */
export class ImageObjectStoreError extends Error {
  readonly name = 'ImageObjectStoreError';
}
