/**
 * 画像の参照の読み (#123 の掃除)。spots の今の画像と、spot_history の写しの画像を読む。DB には書かない。
 * 実装は src/infrastructure/repositories/MySqlImageReferenceRepository.ts。
 */

/** 履歴の写しの中の画像の 1 つ (写しの行ごと、画像ごと) */
export interface HistoryImageReference {
  url: string;
  /** 写しを書いた時刻 (UTC の ms) */
  createdAtMs: number;
  operation: 'INSERT' | 'UPDATE' | 'DELETE';
}

/** 1 つの読みの取引 (一致した写し) で読んだ参照 */
export interface ImageReferenceSnapshot {
  /** 読んだ時刻 (DB の時計。MySQL の DATETIME(6) の字、UTC)。消す直前の引き直し (isReferencedSince) に渡す */
  readAt: string;
  /** spots の今の画像の URL (全部の行の images を並べたもの。重なりあり) */
  currentUrls: string[];
  /** spot_history の写しの中の画像 */
  historyRefs: HistoryImageReference[];
}

export interface IImageReferenceRepository {
  /** spots の今の画像と、履歴の写しの画像を、1 つの読みの取引で読む。読めなければ投げる */
  readSnapshot(): Promise<ImageReferenceSnapshot>;
  /**
   * どれかの URL を、今どれかのスポットが指しているか、since (readAt) より後に書いた履歴の写しが持つか (消す直前の引き直し)。
   * 読めなければ投げる
   */
  isReferencedSince(urls: readonly string[], since: string): Promise<boolean>;
}

/** 画像の参照を DB から読めなかった (#123) */
export class ImageReferenceReadError extends Error {
  readonly name = 'ImageReferenceReadError';
}
