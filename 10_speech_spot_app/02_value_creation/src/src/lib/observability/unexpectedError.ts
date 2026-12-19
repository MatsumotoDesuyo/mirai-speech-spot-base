/**
 * Server Action と route の catch の中で、想定外の誤りを扱う手 (#88)。
 *
 * 想定した誤り (認証・入力・回数の制限) は、呼び手が型で見分けて、今のまま利用者に返す (ここには来ない)。
 * 想定外の誤りは、ここで次の 2 つを行う。
 * - stdout に 1 行: `[<口>] 想定外の誤り (<種類>): <名前> (code: <code>)`。文言は出さない (describeError)。Sentry が無効でも出る
 * - Sentry に送る (初期化しているときだけ。送る数の抑えの内で)。送る前の event の中身は sentryOptions.ts が絞る
 *
 * 利用者に返す文言は messageForUnexpectedError で決める (#88 の J6)。
 */
import 'server-only';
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

/** 想定外の誤りを、stdout に 1 行残し、Sentry に送る */
export function reportUnexpectedError(kind: UnexpectedErrorKind, err: unknown): void {
  const { where, alertP2 } = UNEXPECTED_ERROR_KINDS[kind];
  const decision =
    err instanceof BrokenInputError
      ? reportToSentry(kind, err, { alertP2: false, limitKey: `${kind}:input`, pool: 'external' })
      : reportToSentry(kind, err, { alertP2 });
  const note =
    decision === 'interval'
      ? ' (Sentry へは送らない: 同じ種類の間隔の内)'
      : decision === 'daily-limit'
        ? ' (Sentry へは送らない: 1 日の上限)'
        : '';
  console.error(`[${where}] 想定外の誤り (${kind}): ${describeError(err)}${note}`);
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
