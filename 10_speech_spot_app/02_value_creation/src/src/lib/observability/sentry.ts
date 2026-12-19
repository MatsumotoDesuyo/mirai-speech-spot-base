/**
 * Sentry の SDK の置き場 (#88)。サーバーの側だけで使う。
 *
 * - SENTRY_DSN が空か無ければ、SDK を読み込まない (import もしない)。起動の記録に 1 行だけ出す。
 * - DSN があるときだけ @sentry/nextjs を動的に読み込み、init して、globalThis の 1 つの置き場に置く
 *   (Next の build は route の組と Server Action の組で module を別々に持つので、module の変数ではなく globalThis に置く。
 *   src/infrastructure/db/pool.ts と同じ形)。
 * - 送る数の抑え (reportLimiter.ts) も同じ置き場に持つ (プロセスに 1 つ)。
 * - DSN の値は、どこにも出さない。
 *
 * 呼び手: src/instrumentation.ts (起動と onRequestError) と src/lib/observability/unexpectedError.ts (catch の中の想定外の誤り)。
 */
import type * as SentryNextjs from '@sentry/nextjs';
import type { NodeOptions } from '@sentry/nextjs';
import { buildSentryOptions, readSentryConfig } from './sentryOptions';
import { createReportLimiterState, takeReportSlot } from './reportLimiter';
import type { ReportDecision, ReportLimiterState } from './reportLimiter';

/** 使う SDK の口 (読み込んだ @sentry/nextjs の module) */
export type SentryApi = Pick<
  typeof SentryNextjs,
  'init' | 'captureException' | 'captureRequestError' | 'withScope' | 'flush' | 'close'
>;

/** 置き場の globalThis の名前 */
export const SENTRY_GLOBAL_KEY = '__miraiSpeechSpotSentry';

interface SentryHolder {
  api: SentryApi;
  limiter: ReportLimiterState;
}

const holder = globalThis as typeof globalThis & { [SENTRY_GLOBAL_KEY]?: SentryHolder };

/** onRequestError (catch の外の誤り) の種類の名 */
export const REQUEST_ERROR_KIND = 'request-error';

/** fingerprint の頭 (契約の例の形 `["<アプリ名>", "<種類>"]`) */
export const FINGERPRINT_APP = 'speech-spots';

export interface StartSentryOptions {
  env?: Record<string, string | undefined>;
  load?: () => Promise<SentryApi>;
  /** test が transport を差し替えるときだけ使う */
  extraOptions?: Partial<NodeOptions>;
  log?: (line: string) => void;
}

/** 記録に出す字を、英数字と . _ : - だけにする (環境変数の値をそのまま記録に流さない) */
function printable(value: string | undefined): string {
  return value ? value.replace(/[^A-Za-z0-9._:-]/g, '?').slice(0, 80) : 'なし';
}

/**
 * 起動の時に 1 回呼ぶ。初期化したら true。
 * SENTRY_DSN が空か無ければ、SDK を読み込まずに false を返す。
 */
export async function startSentry({
  env = process.env,
  load = () => import('@sentry/nextjs'),
  extraOptions,
  log = (line) => console.log(line),
}: StartSentryOptions = {}): Promise<boolean> {
  const config = readSentryConfig(env);
  if (!config) {
    log('[sentry] 無効: SENTRY_DSN が無いので、Sentry の SDK を読み込まない');
    return false;
  }
  const api = await load();
  const client = api.init(buildSentryOptions(config, extraOptions));
  if (!client) {
    log('[sentry] 無効: SDK の初期化が client を返さなかった');
    return false;
  }
  holder[SENTRY_GLOBAL_KEY] = { api, limiter: createReportLimiterState() };
  log(`[sentry] 有効: environment=${printable(config.environment)} release=${printable(config.release)}`);
  return true;
}

/** 初期化しているか */
export function isSentryEnabled(): boolean {
  return holder[SENTRY_GLOBAL_KEY] !== undefined;
}

export interface ReportOptions {
  /** tag `alert=p2` と、種類ごとの固定の fingerprint を付けるか (新規の issue で platform の通知が 1 回鳴る) */
  alertP2: boolean;
  /** 送る数の抑えの数えの名。無ければ種類 (kind) */
  limitKey?: string;
  /** その数えの名の、1 日の上限 (全体の上限とは別に) */
  limitKeyDaily?: number;
}

/**
 * catch の中の想定外の誤りを送る。送らなかったときは、その理由を返す (disabled: 初期化していない)。
 */
export function reportToSentry(
  kind: string,
  err: unknown,
  { alertP2, limitKey = kind, limitKeyDaily }: ReportOptions,
  now: number = Date.now(),
): ReportDecision | 'disabled' {
  const state = holder[SENTRY_GLOBAL_KEY];
  if (!state) return 'disabled';
  const decision = takeReportSlot(state.limiter, limitKey, now, limitKeyDaily);
  if (decision !== 'send') return decision;
  state.api.captureException(
    err,
    alertP2
      ? { level: 'error', tags: { kind, alert: 'p2' }, fingerprint: [FINGERPRINT_APP, kind] }
      : { level: 'error', tags: { kind } },
  );
  return 'send';
}

/** onRequestError (Next が受けた、catch の外の誤り) を送る。alert=p2 は付けない */
export function reportRequestError(...args: Parameters<SentryApi['captureRequestError']>): void {
  const state = holder[SENTRY_GLOBAL_KEY];
  if (!state) return;
  if (takeReportSlot(state.limiter, REQUEST_ERROR_KIND, Date.now()) !== 'send') return;
  state.api.withScope((scope) => {
    scope.setTag('kind', REQUEST_ERROR_KIND);
    state.api.captureRequestError(...args);
  });
}

/** 送り残しを送って閉じ、置き場を空にする (test の後始末と、手元の確かめに使う) */
export async function stopSentry(timeoutMs = 2000): Promise<void> {
  const state = holder[SENTRY_GLOBAL_KEY];
  if (!state) return;
  delete holder[SENTRY_GLOBAL_KEY];
  await state.api.close(timeoutMs);
}
