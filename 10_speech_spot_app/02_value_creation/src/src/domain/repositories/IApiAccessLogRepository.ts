/** 数え直して記録した結果。success は 200 を、rate_limited は 429 を記録した (#78) */
export type DailyLimitOutcome = 'success' | 'rate_limited';

export interface IApiAccessLogRepository {
  countTodaySuccessful(apiKeyId: string): Promise<number>;
  insert(data: { apiKeyId: string; responseStatus: number; ipAddress: string | null }): Promise<void>;
  /**
   * R-RL-01: 鍵ごとに今日の成功 (200) を数え直し、limit 未満なら 200 を、limit 以上なら 429 を記録する (#78)。
   * 同じ鍵の呼び出しは 1 本ずつに並べる。同時に呼ばれても、今日の 200 の記録は limit を超えない。
   */
  recordWithinDailyLimit(data: { apiKeyId: string; ipAddress: string | null; limit: number }): Promise<DailyLimitOutcome>;
}
