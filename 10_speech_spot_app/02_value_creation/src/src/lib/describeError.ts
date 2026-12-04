/**
 * サーバーの記録に出す、誤りの短い説明 (#73)。誤りの名前と code (誤り自身か、元の誤り (cause) の code) だけを出す。
 * 誤りの文言は出さない (DB の誤りの文言は、接続先の番地などを含みうる)。
 * - 名前は英字の 40 字まで (ほかの形は Error)
 * - code は英大文字・数字・_ の 40 字まで (PGRST301・42P01・ECONNREFUSED・ER_ACCESS_DENIED_ERROR などの形)。ほかは「なし」
 */
export function describeError(err: unknown): string {
  const name = err instanceof Error && /^[A-Za-z]{1,40}$/.test(err.name) ? err.name : 'Error';
  const codeOf = (v: unknown): string =>
    v && typeof v === 'object' && 'code' in v ? String((v as { code: unknown }).code) : '';
  const cause = err instanceof Error ? (err as Error & { cause?: unknown }).cause : undefined;
  const code = codeOf(err) || codeOf(cause);
  return `${name} (code: ${/^[A-Z0-9_]{1,40}$/.test(code) ? code : 'なし'})`;
}
