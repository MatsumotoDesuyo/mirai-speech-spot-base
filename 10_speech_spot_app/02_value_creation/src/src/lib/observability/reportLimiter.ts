/**
 * Sentry に送る数の抑え (#88 の J4)。Sentry の枠 (errors の数) は組織で共有なので、壊れたまま同じ誤りが続いても送りすぎない。
 * - 同じ数えの名 (key。ふつうは種類) は REPORT_INTERVAL_MS に 1 件まで
 * - 全体で、1 日 (UTC) に REPORT_DAILY_LIMIT 件まで
 * - key ごとの 1 日の上限 (keyDailyLimit) を渡したときは、その key はそれも超えない
 *   (利用者の側が起こせる誤りに使う。全体の上限を使い切って、ほかの種類の知らせを止めないため)
 * 数えはプロセスの中だけ (再起動で 0 に戻る)。抑えた分も、stdout の 1 行は呼び手が毎回出す。
 */
export const REPORT_INTERVAL_MS = 60_000;
export const REPORT_DAILY_LIMIT = 50;

export interface ReportLimiterState {
  /** key ごとの、最後に送った時刻 (ms) */
  lastSentAt: Map<string, number>;
  /** 数えている日 (UTC の YYYY-MM-DD) */
  day: string;
  /** その日に送った数 (全体) */
  sentToday: number;
  /** その日に送った数 (key ごと) */
  sentTodayByKey: Map<string, number>;
}

/** send: 送る。interval: 同じ key の間隔の内。daily-limit: 1 日の上限 (全体か key ごと) に達した */
export type ReportDecision = 'send' | 'interval' | 'daily-limit';

export function createReportLimiterState(): ReportLimiterState {
  return { lastSentAt: new Map(), day: '', sentToday: 0, sentTodayByKey: new Map() };
}

/** 送ってよいかを決め、送るなら数える */
export function takeReportSlot(
  state: ReportLimiterState,
  key: string,
  now: number,
  keyDailyLimit?: number,
): ReportDecision {
  const day = new Date(now).toISOString().slice(0, 10);
  if (state.day !== day) {
    state.day = day;
    state.sentToday = 0;
    state.sentTodayByKey.clear();
  }
  const last = state.lastSentAt.get(key);
  if (last !== undefined && now - last < REPORT_INTERVAL_MS) return 'interval';
  if (state.sentToday >= REPORT_DAILY_LIMIT) return 'daily-limit';
  const sentByKey = state.sentTodayByKey.get(key) ?? 0;
  if (keyDailyLimit !== undefined && sentByKey >= keyDailyLimit) return 'daily-limit';
  state.lastSentAt.set(key, now);
  state.sentToday += 1;
  state.sentTodayByKey.set(key, sentByKey + 1);
  return 'send';
}
