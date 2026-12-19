/**
 * サーバーの起動の時に Next.js が 1 回呼ぶ (instrumentation)。#88
 *
 * Sentry (errors と traces) を、サーバーの側だけで初期化する。ブラウザの側 (instrumentation-client) は置かない。
 * - SENTRY_DSN が空か無ければ、SDK を読み込まない (CICD.md の「Sentryの3つ」)。起動の記録に 1 行だけ出す
 * - next.config.ts は withSentryConfig で包まない (#88 の J2。包むと、頁の HTML に trace の meta が入るなど、ブラウザに配るものが変わる)
 * - このファイルは src/app の隣に置く (next build は、ここからだけ読む)
 */
import type { Instrumentation } from 'next';

export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  const { startSentry } = await import('./lib/observability/sentry');
  await startSentry();
}

/** Next が受けた、catch の外の誤り (頁の描画など)。Sentry が無効なら何もしない。alert=p2 は付けない (#88 の J7) */
export const onRequestError: Instrumentation.onRequestError = async (error, request, context) => {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  const { reportRequestError } = await import('./lib/observability/sentry');
  reportRequestError(error, request, context);
};
