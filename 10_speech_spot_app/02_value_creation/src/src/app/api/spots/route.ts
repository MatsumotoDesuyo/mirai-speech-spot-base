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
  } catch {
    return NextResponse.json(
      { error: { code: 'INTERNAL_ERROR', message: 'An internal error occurred.' } },
      { status: 500, headers: { 'Cache-Control': 'no-store' } }
    );
  }
}
