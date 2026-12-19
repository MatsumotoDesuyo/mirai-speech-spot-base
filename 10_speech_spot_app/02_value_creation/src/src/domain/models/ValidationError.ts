/**
 * 入力の検査の誤り (#88)。利用者が直せる、想定した誤りで、文言は利用者にそのまま見せる。
 *
 * Server Action と route は、この型の誤りを Sentry に送らない (想定外の誤りだけを送る)。
 * 素の Error で投げると、想定外の誤り (リポジトリが包んだ DB の誤りなど) と型で見分けられないので、入力の検査はこの型で投げる。
 */
export class ValidationError extends Error {
  readonly name = 'ValidationError';
}

/**
 * 引数の形が違うときの文言。Server Action は、ブラウザに配る JS にある id で誰でも、どの値でも呼べるので、
 * 口の最初で引数の形を照らし、違えば入力の誤りにする (合言葉を照らす前に想定外の誤りを起こさせない。#88 のレビュー 1 回目の必須 2)。
 */
export const INVALID_ARGUMENTS_MESSAGE = '入力の形が正しくありません';
