/**
 * 地図の頁のスポットの一覧 (GET /api/spots)。UC-BM-05 (#73)。
 *
 * ブラウザ (MapView) は DB を直に読まず、この API から受ける。中身は、前にブラウザが DB に投げていた問い合わせと同じ
 * (spots の全列、created_at の新しい順)。鍵は要らない (地図に出るのと同じデータ。外のアプリ向けの API は /api/v1/spots)。
 */
import { NextResponse } from 'next/server';
import { ListMapSpotsUseCase } from '@/application/usecases/ListMapSpotsUseCase';
import { getSpotRepository } from '@/infrastructure/repositories';

// build の時に静的に固めず (DB を読まず)、頼まれるたびにサーバーが読む
export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const spots = await new ListMapSpotsUseCase(getSpotRepository()).execute();
    return NextResponse.json(spots, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    // 理由はサーバーの記録にだけ残す (誤りの種類と code だけ。文言は接続先などを含みうるので出さない)。応答の本文には出さない
    console.error(`[GET /api/spots] スポットの一覧を読めなかった: ${describeError(err)}`);
    return NextResponse.json(
      { error: { code: 'INTERNAL_ERROR', message: 'An internal error occurred.' } },
      { status: 500, headers: { 'Cache-Control': 'no-store' } }
    );
  }
}

// 誤りの名前と code (誤り自身か、元の誤り (cause) の code)。名前は英字の 40 字まで (ほかは Error)、
// code は英大文字・数字・_ の 40 字まで (PGRST301・42P01・ECONNREFUSED・ER_ACCESS_DENIED_ERROR などの形) だけを出す
function describeError(err: unknown): string {
  const name = err instanceof Error && /^[A-Za-z]{1,40}$/.test(err.name) ? err.name : 'Error';
  const codeOf = (v: unknown): string =>
    v && typeof v === 'object' && 'code' in v ? String((v as { code: unknown }).code) : '';
  const cause = err instanceof Error ? (err as Error & { cause?: unknown }).cause : undefined;
  const code = codeOf(err) || codeOf(cause);
  return `${name} (code: ${/^[A-Z0-9_]{1,40}$/.test(code) ? code : 'なし'})`;
}
