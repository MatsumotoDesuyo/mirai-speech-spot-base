/**
 * Sentry に送る数の抑え (#88 の J4)。Sentry の枠 (errors の数) は組織で共有なので、壊れたまま同じ誤りが続いても送りすぎない。
 * - 同じ数えの名 (key。ふつうは種類) は REPORT_INTERVAL_MS に 1 件まで
 * - 1 日 (UTC) の上限を、2 つの枠で別々に数える (#88 のレビュー 1 回目の必須 2)
 *   - main: 本物の想定外の誤り (DB に届かない、など)。REPORT_DAILY_LIMIT 件まで
 *   - external: 外の者 (合言葉を知らない者・細工された client) が起こせる誤り (壊れた入力、Next が受けた catch の外の誤り、
 *     SDK が自分で捕まえた誤り、外部 API の鍵を照らせなかった誤り (#119))。EXTERNAL_REPORT_DAILY_LIMIT 件まで。
 *     外の者が何をしても、main の枠は減らない
 * 数えはプロセスの中だけ (再起動で 0 に戻る)。抑えた分も、stdout の 1 行は呼び手が出す。
 */
export const REPORT_INTERVAL_MS = 60_000;
export const REPORT_DAILY_LIMIT = 50;
export const EXTERNAL_REPORT_DAILY_LIMIT = 10;

export type ReportPool = 'main' | 'external';

const DAILY_LIMITS: Record<ReportPool, number> = {
  main: REPORT_DAILY_LIMIT,
  external: EXTERNAL_REPORT_DAILY_LIMIT,
};

export interface ReportLimiterState {
  /** key ごとの、最後に送った時刻 (ms) */
  lastSentAt: Map<string, number>;
  /** 数えている日 (UTC の YYYY-MM-DD) */
  day: string;
  /** その日に送った数 (枠ごと) */
  sentToday: Record<ReportPool, number>;
}

/** send: 送る。interval: 同じ key の間隔の内。daily-limit: その枠の 1 日の上限に達した */
export type ReportDecision = 'send' | 'interval' | 'daily-limit';

export function createReportLimiterState(): ReportLimiterState {
  return { lastSentAt: new Map(), day: '', sentToday: { main: 0, external: 0 } };
}

/** 送ってよいかを決め、送るなら数える */
export function takeReportSlot(
  state: ReportLimiterState,
  key: string,
  now: number,
  pool: ReportPool = 'main',
): ReportDecision {
  const day = new Date(now).toISOString().slice(0, 10);
  if (state.day !== day) {
    state.day = day;
    state.sentToday = { main: 0, external: 0 };
  }
  const last = state.lastSentAt.get(key);
  if (last !== undefined && now - last < REPORT_INTERVAL_MS) return 'interval';
  if (state.sentToday[pool] >= DAILY_LIMITS[pool]) return 'daily-limit';
  state.lastSentAt.set(key, now);
  state.sentToday[pool] += 1;
  return 'send';
}
