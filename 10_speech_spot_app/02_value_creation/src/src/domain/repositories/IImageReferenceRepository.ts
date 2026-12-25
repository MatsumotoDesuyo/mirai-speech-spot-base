/**
 * 画像の参照の読み (#123 の掃除)。spots の今の画像と、spot_history の写しの画像を読む。DB には書かない。
 * 実装は src/infrastructure/repositories/MySqlImageReferenceRepository.ts。
 */

/** 履歴の写しの中の画像の 1 つ (写しの行ごと、画像ごと) */
export interface HistoryImageReference {
  url: string;
  /** 写しのスポットの id (猶予は、key とスポットの組ごとに、その組の一番新しい写しで決める。#123 の PR-B のレビュー 2 回目の必須 1) */
  spotId: string;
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

/** 消す直前の引き直しで読む参照 (#123 のレビュー 1 回目の必須 1。key で照らすため、URL を全部読む) */
export interface ImageReferencesSince {
  /** spots の今の画像の URL (全部の行) */
  currentUrls: string[];
  /** since (readAt) 以後に書いた履歴の写しの中の画像の URL */
  historyUrls: string[];
}

export interface IImageReferenceRepository {
  /**
   * spots の今の画像と、履歴の写しの画像を、1 つの読みの取引 (REPEATABLE READ の一致した写し) で読む。
   * readAt は取引の前に読む (readAt と写しの始めの間に書かれた写しも、引き直しが拾う)。読めなければ投げる
   */
  readSnapshot(): Promise<ImageReferenceSnapshot>;
  /**
   * spots の今の画像と、since 以後に書いた履歴の写しの画像を、1 つの読みの取引で読む (消す直前の引き直し)。読めなければ投げる
   */
  readReferencesSince(since: string): Promise<ImageReferencesSince>;
}

/** 画像の参照を DB から読めなかった (#123) */
export class ImageReferenceReadError extends Error {
  readonly name = 'ImageReferenceReadError';
}
