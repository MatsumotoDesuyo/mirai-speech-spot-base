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
  /**
   * `spots/` の下の 1 本を消す。頭の違う key は、置き場に送らずに投げる。
   * 時間切れのときは ImageObjectDeleteTimeoutError を投げる (置き場の側で消えたかは分からない)
   */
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

/**
 * 決まった形の key か: `spots/` の後ろが 1 つの段で、英数字・`.`・`_`・`-` だけ (`.`・`..` の段を除く)。
 * 上げる道 (generatePresignedUploadUrl) は、名前の英数字と `.`・`-` のほかの字を `_` に替えて `spots/<時刻>-<名前>` を作るので、
 * どの上げ方の key も、この形になる (#123 のレビュー 1 回目の必須 1)
 */
export function isCanonicalSpotKey(key: unknown): key is string {
  if (typeof key !== 'string' || !/^spots\/[A-Za-z0-9._-]+$/.test(key)) return false;
  const name = key.slice(SPOT_OBJECT_PREFIX.length);
  return name !== '.' && name !== '..';
}

/** 置き場を読めなかった・消せなかった (#123)。置き場の SDK の誤りは cause にだけ置く (文言は bucket や口を含みうる) */
export class ImageObjectStoreError extends Error {
  readonly name = 'ImageObjectStoreError';
}

/**
 * 置き場の消しが時間切れになった (#123 の PR-B のレビュー 2 回目の任意 2)。置き場の側では消えているかもしれない
 * (消えたか分からない)。掃除は、その回をそこで止め、その key を別に出す
 */
export class ImageObjectDeleteTimeoutError extends Error {
  readonly name = 'ImageObjectDeleteTimeoutError';
}
