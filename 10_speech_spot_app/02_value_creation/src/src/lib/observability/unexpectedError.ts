/**
 * Server Action と route の catch の中で、想定外の誤りを扱う手 (#88)。
 *
 * 想定した誤り (認証・入力・回数の制限) は、呼び手が型で見分けて、今のまま利用者に返す (ここには来ない)。
 * 想定外の誤りは、ここで次の 2 つを行う。
 * - stdout に 1 行: `[<口>] 想定外の誤り (<種類>): <名前> (code: <code>)`。文言は出さない (describeError)。Sentry が無効でも出る
 * - Sentry に送る (初期化しているときだけ。送る数の抑えの内で)。送る前の event の中身は sentryOptions.ts が絞る
 *
 * 利用者に返す文言は messageForUnexpectedError で決める (#88 の J6)。
 *
 * 外部 API の一覧で、保存の検査に通らない行を飛ばしたときの知らせ (reportInvalidStoredSpots。#76) も、同じ送る手と抑えを使うのでここに置く。
 */
import 'server-only';
import { ApiKeyLookupError } from '@/domain/repositories/IApiKeyRepository';
import { DbConfigError } from '@/infrastructure/db/pool';
import { describeError } from '@/lib/describeError';
import { reportToSentry } from './sentry';

/**
 * 想定外の誤りの種類。where は stdout の行の頭に出す口の名。
 * alertP2 の種類 (書き込みの道と地図の一覧の読み) は、tag `alert=p2` と固定の fingerprint `["speech-spots", "<種類>"]` を付けて送る
 * (新規の issue で platform の通知が 1 回鳴る。#88 の J3)。ただし、受けた入力の字が壊れている誤り (BrokenInputError) には付けない。
 */
export const UNEXPECTED_ERROR_KINDS = {
  'spot-create': { where: 'action createSpot', alertP2: true },
  'spot-update': { where: 'action updateSpot', alertP2: true },
  'spot-delete': { where: 'action deleteSpot', alertP2: true },
  'upload-urls': { where: 'action getUploadUrls', alertP2: true },
  'spots-list': { where: 'GET /api/spots', alertP2: true },
  'api-v1-spots': { where: 'GET /api/v1/spots', alertP2: false },
  'apikey-create': { where: 'action createApiKey', alertP2: false },
  'apikey-list': { where: 'action listApiKeys', alertP2: false },
  'apikey-toggle': { where: 'action toggleApiKey', alertP2: false },
} as const satisfies Record<string, { where: string; alertP2: boolean }>;

export type UnexpectedErrorKind = keyof typeof UNEXPECTED_ERROR_KINDS;

/**
 * 受けた入力の字が壊れている誤り (Server Action が受けた JSON の字を読めない)。合言葉を照らす前に起き、
 * 利用者の側か、細工された client が起こす。元の SyntaxError は cause にだけ置く (文言は送った字を含む)。
 * 想定外の誤りとして Sentry には送るが、platform の通知に載せる種類ではないので alert=p2 を付けない (#88。PM の判断)。
 * 送る数の抑えは、種類と別の数えの名 (`<種類>:input`) と、外の者が起こせる側の枠 (external) で数える
 * (外の者が何をしても、本物の想定外の誤りの知らせの間隔と 1 日の枠を減らさないため。#88 のレビュー 1 回目の必須 2)。
 * 型で見分ける (SyntaxError の型だけでは見ない。入力でない所の SyntaxError を入力の誤りに数えないため。同じレビューの任意 1)。
 */
export class BrokenInputError extends Error {
  readonly name = 'BrokenInputError';
}

/**
 * 想定外の誤りを、stdout に 1 行残し、Sentry に送る。
 * 外の者が起こせる誤りは、alert=p2 を付けず、種類と別の数えの名と、外の者が起こせる側の枠 (external) で数える:
 * - BrokenInputError (受けた入力の字が壊れている): 数えの名 `<種類>:input`
 * - ApiKeyLookupError (外部 API の鍵を照らせなかった。#119): 数えの名 `<種類>:key-lookup`。
 *   鍵を確かめる前に起きるので、DB が落ちている間は、鍵を持たない誰でも起こせる。main で数えると、鍵の無い要求を
 *   1 分おきに送るだけで本物の想定外の誤りの 1 日の枠を使い切れる (#88 のレビュー 1 回目の必須 2 と同じ考え方)
 */
export function reportUnexpectedError(kind: UnexpectedErrorKind, err: unknown): void {
  const { where, alertP2 } = UNEXPECTED_ERROR_KINDS[kind];
  const decision =
    err instanceof BrokenInputError
      ? reportToSentry(kind, err, { alertP2: false, limitKey: `${kind}:input`, pool: 'external' })
      : err instanceof ApiKeyLookupError
        ? reportToSentry(kind, err, { alertP2: false, limitKey: `${kind}:key-lookup`, pool: 'external' })
        : reportToSentry(kind, err, { alertP2 });
  console.error(`[${where}] 想定外の誤り (${kind}): ${describeError(err)}${sentryNote(decision)}`);
}

/** 送る数の抑えで Sentry に送らなかったとき、stdout の行の末尾に足す字 */
function sentryNote(decision: ReturnType<typeof reportToSentry>): string {
  return decision === 'interval'
    ? ' (Sentry へは送らない: 同じ種類の間隔の内)'
    : decision === 'daily-limit'
      ? ' (Sentry へは送らない: 1 日の上限)'
      : '';
}

/** 外部 API の一覧で、保存の検査に通らない行を飛ばしたときの種類 (#76) */
export const INVALID_STORED_SPOTS_KIND = 'api-v1-spots-invalid-rows';

/** stdout の行に出す id の数の上限 (残りは数だけ) */
export const INVALID_STORED_SPOT_IDS_SHOWN = 20;

/**
 * この種類を Sentry に送った UTC の日 (`YYYY-MM-DD`) の置き場の globalThis の名前。プロセスに 1 つ (再起動で空に戻る)。
 * Next の build は route の組と Server Action の組で module を別々に持つので、module の変数ではなく globalThis に置く (sentry.ts と同じ形)。
 */
export const INVALID_STORED_SPOTS_SENT_DAY_KEY = '__miraiSpeechSpotInvalidStoredSpotsSentDay';

const sentDayHolder = globalThis as typeof globalThis & { [INVALID_STORED_SPOTS_SENT_DAY_KEY]?: string };

/** stdout の行に出してよい id の形 (アプリが作る UUID) */
const SPOT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * 保存の検査に通らない行を飛ばしたことを、Sentry に送る誤り。文言は決まった字で、行の値を持たない
 * (Sentry に届くのは名前だけ。sentryOptions.ts の sanitizeEvent が describeError の形に置き換える)。
 */
export class InvalidStoredSpotError extends Error {
  readonly name = 'InvalidStoredSpotError';
}

/**
 * 外部 API の一覧 (GET /api/v1/spots) で、保存の検査 (R-SV-02〜06) に通らずに飛ばした行を知らせる (UC-GA-02。#76)。
 * - stdout に 1 行: 飛ばした数 / 全部の行の数、規則の番号ごとの数、id (UUID の形のものだけ、INVALID_STORED_SPOT_IDS_SHOWN 件まで。残りは数だけ)。
 *   id は地図と外部 API で公開している値で、直す人が行を特定するために出す。行の値 (題・説明・聴衆の属性・時間帯・緯度・経度・画像) と、
 *   検査の誤りの文言 (聴衆の属性の誤りの文言は、投稿の値を含む) は出さない
 * - Sentry に、UTC の 1 日に 1 件まで (送る数の抑えの内で): 種類 INVALID_STORED_SPOTS_KIND、誤りの名前だけ。数・id・値は送らない。
 *   alert=p2 は付けない (外部 API の読みは p2 の外。#88 の J3)。呼ぶ回数は鍵を持つ外の者が決めるので、外の枠 (external) で数える。
 *   1 日 1 件にするのは、検査に通らない行が残る間、この種類が外の枠 (1 日 10 件) を使い切り、その日の catch の外の誤りと
 *   SDK が自分で捕まえた誤りを Sentry に行かせなくしないため (PR #109 のレビュー 1 回目の推奨 1)。2 件目からは知らせを足さない
 *   (数と id は stdout の行が毎回持つ)。送れた日だけを覚え、送る数の抑えで送れなかった日は、同じ日にまた送る
 */
export function reportInvalidStoredSpots(
  skipped: readonly { id: string; rules: readonly string[] }[],
  totalRows: number,
): void {
  if (skipped.length === 0) return;
  const today = new Date(Date.now()).toISOString().slice(0, 10);
  let decision: ReturnType<typeof reportToSentry> | 'sent-today';
  if (sentDayHolder[INVALID_STORED_SPOTS_SENT_DAY_KEY] === today) {
    decision = 'sent-today';
  } else {
    decision = reportToSentry(
      INVALID_STORED_SPOTS_KIND,
      new InvalidStoredSpotError('保存の検査に通らない行を飛ばした'),
      { alertP2: false, pool: 'external' },
    );
    if (decision === 'send') sentDayHolder[INVALID_STORED_SPOTS_SENT_DAY_KEY] = today;
  }

  const perRule = new Map<string, number>();
  for (const { rules } of skipped) {
    for (const rule of rules) perRule.set(rule, (perRule.get(rule) ?? 0) + 1);
  }
  const rules = [...perRule.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([rule, count]) => `${rule}=${count}`)
    .join(', ');
  const shown = skipped
    .map(({ id }) => id)
    .filter((id) => SPOT_ID.test(id))
    .slice(0, INVALID_STORED_SPOT_IDS_SHOWN);
  const rest = skipped.length - shown.length;
  const ids = [shown.join(', '), rest > 0 ? `ほか ${rest} 件` : ''].filter(Boolean).join(' ');

  console.error(
    `[${UNEXPECTED_ERROR_KINDS['api-v1-spots'].where}] 保存の検査に通らない行を飛ばした (${INVALID_STORED_SPOTS_KIND}): ` +
      `${skipped.length} 件 / 全 ${totalRows} 件。規則: ${rules}。id: ${ids}` +
      (decision === 'sent-today' ? ' (Sentry へは送らない: この種類は 1 日 1 件)' : sentryNote(decision)),
  );
}

/** 内部の文言がそのまま画面に出る形の誤りのとき、利用者に返す決まった文言 */
export const UNEXPECTED_ERROR_MESSAGE = '予期せぬエラーが発生しました';

/** エンジンが投げる誤り (文言はコードの名や入力の字を含みうる) */
const ENGINE_ERRORS = [TypeError, RangeError, ReferenceError, SyntaxError, EvalError, URIError];

/**
 * 想定外の誤りのとき、利用者に返す文言 (#88 の J6)。
 * - 内部の文言がそのまま画面に出る形は、決まった文言 (UNEXPECTED_ERROR_MESSAGE) に替える:
 *   DB の接続の環境変数が無い (DbConfigError。変数の名が出る)、受けた JSON の字が壊れている (BrokenInputError)、
 *   エンジンの誤り (TypeError・SyntaxError など)、Error でない値
 * - それ以外 (リポジトリが包み直した決まった文言。例: 「削除に失敗しました」) は、今のまま返す。元の誤りは cause にだけある
 * 画像の上げ先の発行 (getUploadUrls) は、署名の SDK の誤りを包まないので、呼び手がいつも決まった文言を返す。
 */
export function messageForUnexpectedError(err: unknown): string {
  if (!(err instanceof Error)) return UNEXPECTED_ERROR_MESSAGE;
  if (err instanceof DbConfigError || err instanceof BrokenInputError) return UNEXPECTED_ERROR_MESSAGE;
  if (ENGINE_ERRORS.some((engineError) => err instanceof engineError)) return UNEXPECTED_ERROR_MESSAGE;
  return err.message;
}

/** 画像の掃除の口 (#123) の想定外の誤りの種類 */
export const IMAGE_SWEEP_ERROR_KIND = 'image-sweep';

/** 画像の掃除の誤りを Sentry に送った UTC の日の置き場の globalThis の名前 (INVALID_STORED_SPOTS_SENT_DAY_KEY と同じ形) */
export const IMAGE_SWEEP_SENT_DAY_KEY = '__miraiSpeechSpotImageSweepSentDay';

const imageSweepSentDayHolder = globalThis as typeof globalThis & { [IMAGE_SWEEP_SENT_DAY_KEY]?: string };

/**
 * 画像の掃除の口 (POST /api/internal/image-sweep) の想定外の誤り (置き場や DB を読めない・設定が無い) を、stdout に毎回 1 行、
 * Sentry には UTC の 1 日に 1 件まで送る (#123 のレビュー 1 回目の推奨 3)。
 * 掃除は毎時なので、同じ失敗が続くと 1 日 24 件になり、本物の想定外の誤りの枠 (main。1 日 50 件) の半ばを使う。
 * 知らせは platform のタイマーの見張り (口の 500) が出すので、Sentry は 1 日 1 件で足りる。alert=p2 は付けない (知らせを 2 つにしない)。
 * 送れた日だけを覚え、送る数の抑えで送れなかった日は、同じ日にまた送る (reportInvalidStoredSpots と同じ形)
 */
export function reportImageSweepError(err: unknown): void {
  const today = new Date(Date.now()).toISOString().slice(0, 10);
  let decision: ReturnType<typeof reportToSentry> | 'sent-today';
  if (imageSweepSentDayHolder[IMAGE_SWEEP_SENT_DAY_KEY] === today) {
    decision = 'sent-today';
  } else {
    decision = reportToSentry(IMAGE_SWEEP_ERROR_KIND, err, { alertP2: false });
    if (decision === 'send') imageSweepSentDayHolder[IMAGE_SWEEP_SENT_DAY_KEY] = today;
  }
  console.error(
    `[POST /api/internal/image-sweep] 想定外の誤り (${IMAGE_SWEEP_ERROR_KIND}): ${describeError(err)}` +
      (decision === 'sent-today' ? ' (Sentry へは送らない: この種類は 1 日 1 件)' : sentryNote(decision)),
  );
}
