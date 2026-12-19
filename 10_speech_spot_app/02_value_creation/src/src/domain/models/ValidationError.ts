/**
 * 入力の検査の誤り (#88)。利用者が直せる、想定した誤りで、文言は利用者にそのまま見せる。
 *
 * Server Action と route は、この型の誤りを Sentry に送らない (想定外の誤りだけを送る)。
 * 素の Error で投げると、想定外の誤り (リポジトリが包んだ DB の誤りなど) と型で見分けられないので、入力の検査はこの型で投げる。
 */
export class ValidationError extends Error {
  readonly name = 'ValidationError';
}
