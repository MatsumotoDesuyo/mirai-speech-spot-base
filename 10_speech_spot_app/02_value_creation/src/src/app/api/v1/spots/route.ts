import { NextRequest, NextResponse } from 'next/server';
import {
  GetSpotsApiUseCase,
  InvalidApiKeyError,
  ApiKeyDisabledError,
  RateLimitExceededError,
} from '@/application/usecases/GetSpotsApiUseCase';
import {
  getApiKeyRepository,
  getApiAccessLogRepository,
  getSpotRepository,
} from '@/infrastructure/repositories';
import { reportInvalidStoredSpots, reportUnexpectedError } from '@/lib/observability/unexpectedError';
import type { GeoJsonFeatureCollection } from '@/types/spot';

function errorResponse(status: number, code: string, message: string) {
  return NextResponse.json(
    { error: { code, message } },
    {
      status,
      headers: { 'Cache-Control': 'no-store' },
    }
  );
}

export async function GET(request: NextRequest) {
  try {
    const apiKey = request.headers.get('X-API-Key');
    // R-RL-03: 利用者の IP は X-Forwarded-For の先頭だけを読む。空か無ければ「IP なし」(null)。ほかの header は読まない
    const ip = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || null;

    const useCase = new GetSpotsApiUseCase(
      getApiKeyRepository(),
      getApiAccessLogRepository(),
      getSpotRepository(),
    );
    const { spots, totalRows, skipped } = await useCase.execute(apiKey, ip);
    // UC-GA-02: 保存の検査に通らずに飛ばした行は、数・規則・id をサーバーの記録に、種類だけを Sentry に送る (行の値は出さない。#76)
    reportInvalidStoredSpots(skipped, totalRows);

    // GeoJSON レスポンス構築
    const geojson: GeoJsonFeatureCollection = {
      type: 'FeatureCollection',
      metadata: {
        attribution: '演説スポットBase',
        license: 'AGPL-3.0',
        license_url: 'https://github.com/MatsumotoDesuyo/mirai-speech-spot-base/blob/main/LICENSE',
        generated_at: new Date().toISOString(),
        total_count: spots.length,
      },
      features: spots.map((spot) => ({
        type: 'Feature' as const,
        geometry: {
          type: 'Point' as const,
          coordinates: [spot.location.lng, spot.location.lat] as [number, number],
        },
        properties: {
          id: spot.id,
          title: spot.title,
          description: spot.description,
          rating: spot.rating.value,
          best_time: spot.bestTime.toNullable(),
          audience_attributes: spot.audienceAttributes.toNullable(),
          car_accessibility: spot.carAccessibility.value,
          images: [...spot.images],
          created_at: spot.createdAt,
          updated_at: spot.updatedAt,
        },
      })),
    };

    return NextResponse.json(geojson, {
      status: 200,
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err) {
    if (err instanceof InvalidApiKeyError) {
      return errorResponse(401, 'INVALID_API_KEY', err.message);
    }
    if (err instanceof ApiKeyDisabledError) {
      return errorResponse(403, 'API_KEY_DISABLED', err.message);
    }
    if (err instanceof RateLimitExceededError) {
      // 上限を超えた要求の 429 の記録を書けなかったときは、429 のまま返し、記録の失敗を想定外の誤りとして送る (UC-GA-E06。#119)
      if (err.recordError) reportUnexpectedError('api-v1-spots', err.recordError);
      return errorResponse(429, 'RATE_LIMIT_EXCEEDED', err.message);
    }
    // 想定外の誤り。理由はサーバーの記録と Sentry にだけ送り、応答には決まった文言を返す (#88)。
    // 鍵を照らせなかったとき (ApiKeyLookupError) と、利用の記録を書けなかったとき (AccessLogWriteError) もここ (UC-GA-E05・E06。#119)
    reportUnexpectedError('api-v1-spots', err);
    return errorResponse(500, 'INTERNAL_ERROR', 'An internal error occurred.');
  }
}
