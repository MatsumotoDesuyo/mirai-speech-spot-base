/** 数え直して記録した結果。success は 200 を、rate_limited は 429 を記録した (#78) */
export type DailyLimitOutcome = 'success' | 'rate_limited';

/**
 * 利用の記録を書けなかった (#119)。記録の失敗を飲み込まずに、これを投げる。元の誤りは cause に置く (文言は外に出さない)。
 * 200 の記録は 1 日の上限の数えそのものなので、書けないまま 200 を返すと上限が外れる。
 */
export class AccessLogWriteError extends Error {
  readonly name = 'AccessLogWriteError';
}

export interface IApiAccessLogRepository {
  countTodaySuccessful(apiKeyId: string): Promise<number>;
  /** 記録を 1 行書く。書けなかったときは AccessLogWriteError を投げる (#119) */
  insert(data: { apiKeyId: string; responseStatus: number; ipAddress: string | null }): Promise<void>;
  /**
   * R-RL-01: 鍵ごとに今日の成功 (200) を数え直し、limit 未満なら 200 を、limit 以上なら 429 を記録する (#78)。
   * 同じ鍵の呼び出しは 1 本ずつに並べる。同時に呼ばれても、今日の 200 の記録は limit を超えない。
   * 記録を書けなかったときは、何も残さず (取引を取り消して) AccessLogWriteError を投げる。記録の無い success は返さない (#119)。
   */
  recordWithinDailyLimit(data: { apiKeyId: string; ipAddress: string | null; limit: number }): Promise<DailyLimitOutcome>;
}
