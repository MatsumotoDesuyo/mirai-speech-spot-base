/**
 * 地図の頁のスポットの一覧 (GET /api/spots)。UC-BM-05 (#73)。
 *
 * ブラウザ (MapView) は DB を直に読まず、この API から受ける。中身は spots の全列を、created_at の新しい順に並べたもの
 * (DB の列名のまま)。鍵は要らない (地図に出るのと同じデータ。外のアプリ向けの API は /api/v1/spots)。
 */
import { NextResponse } from 'next/server';
import { ListMapSpotsUseCase } from '@/application/usecases/ListMapSpotsUseCase';
import { getSpotRepository } from '@/infrastructure/repositories';
import { reportUnexpectedError } from '@/lib/observability/unexpectedError';

// build の時に静的に固めず (DB を読まず)、頼まれるたびにサーバーが読む
export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const spots = await new ListMapSpotsUseCase(getSpotRepository()).execute();
    return NextResponse.json(spots, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    // 理由はサーバーの記録 (誤りの種類と code だけ。文言は接続先などを含みうるので出さない) と Sentry にだけ送る (#88)。
    // 応答の本文には出さない
    reportUnexpectedError('spots-list', err);
    return NextResponse.json(
      { error: { code: 'INTERNAL_ERROR', message: 'An internal error occurred.' } },
      { status: 500, headers: { 'Cache-Control': 'no-store' } }
    );
  }
}
