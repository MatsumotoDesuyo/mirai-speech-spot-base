/**
 * Sentry (サーバーの側だけ) の init の options (#88)。純な関数と値だけを置き、@sentry/nextjs は型でだけ読む。
 *
 * 送らないもの (#88 の「頼むこと」4: IP・cookie・header・要求の本文・Server Action の引数と返り値・query・
 * API の鍵・スタックのローカル変数・DB の誤りの文言の中の値) は、既定に頼らず 4 つの層で落とす。
 * - L1 集める範囲: DATA_COLLECTION。全部の鍵を書く (ExhaustiveDataCollection)。SDK の版で鍵が増えたら `tsc` が止まる
 * - L2 integration と options: 外す integration (EXCLUDED_INTEGRATIONS)、breadcrumb 0、server_name を付けない、
 *   外への要求に trace の header を付けない、外から来た trace は組織の番号が合うときだけ続ける (strictTraceContinuation。
 *   DSN の host に組織の番号が無いときは比べられず続く。外から決められるのは trace の番号と親の番号だけで、率は tracesSampler が決める)
 * - L3 送る前の event: sanitizeEvent。許す一覧で作り直す。例外の文言は describeError の形 (名前と code) に置き換える
 * - L4 span: sanitizeSpan。attributes を許す一覧に絞る
 * Sentry の Logs と metrics は送らない (契約はログを stdout から platform が集める)。
 */
import type { ErrorEvent, EventHint, ExhaustiveDataCollection, NodeOptions } from '@sentry/nextjs';
import { describeError } from '@/lib/describeError';

/** traces の率 (platform の推しは 0.1 以下。#88 の J5) */
export const SENTRY_TRACES_SAMPLE_RATE = 0.1;

/** SENTRY_ENVIRONMENT が無いときの値。platform の知らせは prod だけを見るので、手元の event では鳴らない */
export const DEFAULT_SENTRY_ENVIRONMENT = 'dev';

/** platform が起動の時に渡す 3 つ (CICD.md の「Sentryの3つ」) */
export interface SentryConfig {
  dsn: string;
  environment: string;
  release: string | undefined;
}

/** 環境変数から読む。SENTRY_DSN が空か無ければ null (SDK を読み込まない。契約: ローカルは既定で無効) */
export function readSentryConfig(env: Record<string, string | undefined>): SentryConfig | null {
  const dsn = env.SENTRY_DSN?.trim();
  if (!dsn) return null;
  return {
    dsn,
    environment: env.SENTRY_ENVIRONMENT?.trim() || DEFAULT_SENTRY_ENVIRONMENT,
    release: env.SENTRY_RELEASE?.trim() || undefined,
  };
}

/** L1: 集める範囲。どの鍵も既定に任せず書く */
export const DATA_COLLECTION = {
  userInfo: false,
  cookies: false,
  httpHeaders: false,
  httpBodies: [],
  urlQueryParams: false,
  graphQL: { document: false, variables: false },
  genAI: { inputs: false, outputs: false },
  mcp: { inputs: false, outputs: false },
  databaseQueryData: false,
  queues: false,
  stackFrameVariables: false,
  // stack の frame の前後のコードの行 (サーバーの JS。public の repo のコードで、利用者の値は入らない)
  frameContextLines: 5,
} satisfies ExhaustiveDataCollection;

/**
 * L2: 外す integration。
 * - Console: console の出力を breadcrumb にする
 * - LocalVariables・LocalVariablesAsync: スタックのローカル変数を集める
 * - RequestData: 要求の中身 (header・cookie・本文・query・IP) を event に足す
 * - ProcessSession: プロセスの session を送る (要らない)
 * - Modules: 入っている package の一覧を event に足す (要らない)
 * - LinkedErrors: 誤りの cause の鎖を event に足す (cause の文言は DB の誤りの中身を含みうる。code は describeError が拾う)
 */
export const EXCLUDED_INTEGRATIONS: ReadonlySet<string> = new Set([
  'Console',
  'LocalVariables',
  'LocalVariablesAsync',
  'RequestData',
  'ProcessSession',
  'Modules',
  'LinkedErrors',
]);

export function selectIntegrations<T extends { name: string }>(defaults: T[]): T[] {
  return defaults.filter((integration) => !EXCLUDED_INTEGRATIONS.has(integration.name));
}

/** URL・名から query (? から後) と fragment を落とす */
function stripQuery<T extends string | undefined>(value: T): T {
  return (typeof value === 'string' ? value.replace(/[?#][\s\S]*$/, '') : value) as T;
}

/** 誤りの名前の形 (describeError と同じ: 英字の 40 字まで。ほかは Error) */
function safeName(name: unknown): string {
  return typeof name === 'string' && /^[A-Za-z]{1,40}$/.test(name) ? name : 'Error';
}

/** 自分で付ける tag だけを残す (alert=p2 と kind) */
const ALLOWED_TAGS = ['alert', 'kind'] as const;

type Frame = NonNullable<NonNullable<NonNullable<ErrorEvent['exception']>['values']>[number]['stacktrace']>['frames'];

function pickFrames(frames: Frame): Frame {
  return frames?.map((frame) => ({
    filename: frame.filename,
    function: frame.function,
    module: frame.module,
    lineno: frame.lineno,
    colno: frame.colno,
    in_app: frame.in_app,
    pre_context: frame.pre_context,
    context_line: frame.context_line,
    post_context: frame.post_context,
  }));
}

/**
 * L3: 送る前の event を、許す一覧で作り直す (beforeSend)。一覧に無い欄 (request・user・extra・breadcrumbs・modules・
 * server_name・frame の vars・message など) は、SDK の版が足すものも含めて落ちる。
 * 例外の文言は、内部の値 (接続先の番地・利用者の名・入力の字) を含みうるので、describeError の形 (名前と code) に置き換える。
 * 例外の無い event (message だけのもの) は送らない。
 */
export function sanitizeEvent(event: ErrorEvent, hint: EventHint): ErrorEvent | null {
  const values = event.exception?.values;
  const thrown = values?.[values.length - 1];
  if (!thrown) return null;

  const tags: Record<string, string> = {};
  for (const key of ALLOWED_TAGS) {
    const value = event.tags?.[key];
    if (typeof value === 'string') tags[key] = value;
  }

  const trace = event.contexts?.trace;
  const runtime = event.contexts?.runtime;
  const frames = pickFrames(thrown.stacktrace?.frames);

  return {
    type: undefined,
    event_id: event.event_id,
    timestamp: event.timestamp,
    level: event.level,
    platform: event.platform,
    release: event.release,
    environment: event.environment,
    sdk: event.sdk ? { name: event.sdk.name, version: event.sdk.version } : undefined,
    transaction: stripQuery(event.transaction),
    tags,
    fingerprint: event.fingerprint,
    exception: {
      values: [
        {
          type: safeName(thrown.type),
          value: describeError(hint.originalException ?? thrown.value),
          mechanism: thrown.mechanism
            ? { type: thrown.mechanism.type, handled: thrown.mechanism.handled }
            : undefined,
          stacktrace: frames ? { frames } : undefined,
        },
      ],
    },
    contexts: {
      ...(trace
        ? {
            trace: {
              trace_id: trace.trace_id,
              span_id: trace.span_id,
              parent_span_id: trace.parent_span_id,
              op: trace.op,
              status: trace.status,
            },
          }
        : {}),
      ...(runtime ? { runtime: { name: runtime.name, version: runtime.version } } : {}),
    },
  };
}

type StreamedSpan = Parameters<NonNullable<NodeOptions['beforeSendSpan']>>[0];

/**
 * L4: span に残す attributes。名を全部並べる (頭の字で通さない)。一覧に無い名は、SDK が後で足すものも含めて落ちる (event の側と同じ考え方)。
 * 落とすものの例: `sentry.status.message` (誤りの文言。DB に届かないときの接続先の番地と口、問い合わせの誤りの文言の中の値)、
 * `server.address`・`server.port`・`db.namespace` (DB の接続先と名)、`db.query.text`、`client.address`、`url.full`・`url.query`、
 * `http.request.header.*`、`user_agent.original`。#88 のレビュー 2 回目の必須 1 で、`sentry.`・`next.` の頭で通す形をやめた。
 */
const SPAN_ATTRIBUTE_KEYS: ReadonlySet<string> = new Set([
  // Sentry の印 (手元の受け口で読めた名。`sentry.status.message` は通さない)
  'sentry.origin',
  'sentry.op',
  'sentry.kind',
  'sentry.trace_lifecycle',
  'sentry.segment.name',
  'sentry.segment.id',
  'sentry.segment.name.source',
  'sentry.sample_rate',
  'sentry.sdk.name',
  'sentry.sdk.version',
  'sentry.sdk.integrations',
  'sentry.release',
  'sentry.environment',
  // Next の印 (route と span の種類だけ)
  'next.route',
  'next.rsc',
  'next.span_category',
  'next.span_name',
  'next.span_type',
  // 要求 (方法・応答の番号・route の名・path。query は落とす)
  'http.request.method',
  'http.response.status_code',
  'http.route',
  'url.path',
  // DB (種類・操作・表の名だけ)
  'db.system',
  'db.system.name',
  'db.operation.name',
  'db.collection.name',
]);

export function isAllowedSpanAttribute(key: string): boolean {
  return SPAN_ATTRIBUTE_KEYS.has(key);
}

/** L4: span を、許す欄と許す attributes だけで作り直す (beforeSendSpan)。links は落とす */
export function sanitizeSpan(span: StreamedSpan): StreamedSpan {
  const attributes: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(span.attributes ?? {})) {
    if (!isAllowedSpanAttribute(key)) continue;
    attributes[key] = key === 'url.path' && typeof value === 'string' ? stripQuery(value) : value;
  }
  return {
    trace_id: span.trace_id,
    parent_span_id: span.parent_span_id,
    span_id: span.span_id,
    name: stripQuery(span.name),
    start_timestamp: span.start_timestamp,
    end_timestamp: span.end_timestamp,
    status: span.status,
    is_segment: span.is_segment,
    attributes: attributes as StreamedSpan['attributes'],
  };
}

/** health のエンドポイント。platform が 1 分ごとに叩くので、traces に載せない (#88 の「頼むこと」6) */
export const HEALTH_PATH = '/api/health';

function pathOf(value: unknown): string | undefined {
  if (typeof value !== 'string' || value === '') return undefined;
  try {
    return new URL(value, 'http://localhost').pathname;
  } catch {
    return undefined;
  }
}

export interface TraceSamplingInput {
  name?: string;
  attributes?: Record<string, unknown>;
  normalizedRequest?: { url?: string };
}

/** 根の span が health の要求か (名・属性の path・要求の URL のどれかで見る。末尾の / の付いた形 (308 を返す) も含む) */
export function isHealthCheck({ name, attributes, normalizedRequest }: TraceSamplingInput): boolean {
  if (typeof name === 'string' && /^(?:GET|HEAD) \/api\/health\/?(?:[?#]|$)/.test(name)) return true;
  const candidates = [
    attributes?.['url.path'],
    attributes?.['http.target'],
    attributes?.['http.route'],
    attributes?.['next.route'],
    normalizedRequest?.url,
  ];
  return candidates.some((value) => {
    const path = pathOf(value);
    return path === HEALTH_PATH || path === `${HEALTH_PATH}/`;
  });
}

/** traces の率 (tracesSampler)。health は 0 (trace ごと送らない)、ほかは SENTRY_TRACES_SAMPLE_RATE */
export function sampleTraces(input: TraceSamplingInput): number {
  return isHealthCheck(input) ? 0 : SENTRY_TRACES_SAMPLE_RATE;
}

/** init の options。extra は test が transport を差し替えるときだけ使う */
export function buildSentryOptions(config: SentryConfig, extra: Partial<NodeOptions> = {}): NodeOptions {
  return {
    dsn: config.dsn,
    environment: config.environment,
    release: config.release,
    enabled: true,
    debug: false,
    spotlight: false,
    sampleRate: 1,
    // L1
    dataCollection: DATA_COLLECTION,
    // L2
    integrations: selectIntegrations,
    maxBreadcrumbs: 0,
    beforeBreadcrumb: () => null,
    includeServerName: false,
    sendClientReports: false,
    tracePropagationTargets: [],
    strictTraceContinuation: true,
    // node_modules の package (mysql2 など) のコードを、読み込む時に書き換えて診断の channel を足す仕組みを入れない。
    // 要るのは要求ごとの span (Next が出す) だけで、DB の span の欄 (接続先・利用者・SQL) は L4 で落とすため。
    // 入れると、standalone の出力に要るファイルが足りないという警告を起動のたびに出す (#88 の手元の確かめ)
    enableRuntimeChannelInjection: false,
    // traces
    traceLifecycle: 'stream',
    tracesSampler: sampleTraces,
    // L3・L4
    beforeSend: sanitizeEvent,
    beforeSendSpan: sanitizeSpan,
    // Sentry の Logs と metrics は送らない
    beforeSendLog: () => null,
    beforeSendMetric: () => null,
    ...extra,
  };
}
