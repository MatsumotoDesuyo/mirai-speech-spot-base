import { ApiKeyValue } from '@/domain/models/api-key/ApiKeyValue';
import type { IApiKeyRepository } from '@/domain/repositories/IApiKeyRepository';
import type { IApiAccessLogRepository } from '@/domain/repositories/IApiAccessLogRepository';
import type { ISpotRepository } from '@/domain/repositories/ISpotRepository';
import type { Spot } from '@/domain/models/spot/Spot';

const DAILY_RATE_LIMIT = 10;

export interface GetSpotsApiResult {
  spots: Spot[];
}

export class GetSpotsApiUseCase {
  constructor(
    private readonly apiKeyRepository: IApiKeyRepository,
    private readonly accessLogRepository: IApiAccessLogRepository,
    private readonly spotRepository: ISpotRepository,
  ) {}

  async execute(rawApiKey: string | null, ipAddress: string | null): Promise<GetSpotsApiResult> {
    // UC-GA-E01: APIキー未指定
    if (!rawApiKey) {
      throw new InvalidApiKeyError('X-API-Key header is required.');
    }

    // UC-GA-E02: APIキー検証
    const keyHash = ApiKeyValue.hashOf(rawApiKey);
    const keyRecord = await this.apiKeyRepository.findByHash(keyHash);
    if (!keyRecord) {
      throw new InvalidApiKeyError('Invalid API key.');
    }

    // UC-GA-E03: 無効化済み
    if (!keyRecord.isActive) {
      throw new ApiKeyDisabledError('This API key has been disabled.');
    }

    // R-RL-01: レート制限チェック (前の確かめ。錠を取らない。上限に達した後の要求は、一覧を読まずに 429)
    const todayCount = await this.accessLogRepository.countTodaySuccessful(keyRecord.id);
    if (todayCount >= DAILY_RATE_LIMIT) {
      // 超過もログ記録
      await this.accessLogRepository.insert({
        apiKeyId: keyRecord.id,
        responseStatus: 429,
        ipAddress,
      });
      throw rateLimitExceeded();
    }

    // スポットデータ取得 (落ちたら 500 で、成功を記録しない。R-RL-01 の「500 は数えない」)
    const spots = await this.spotRepository.findAll();

    // R-RL-01: 数え直して記録する。同じ鍵の要求を 1 本ずつに並べるので、同時に届いた要求でも 200 は上限を超えない (#78)。
    // 前の確かめの後に、ほかの要求が上限に達していたら、429 として記録して 429
    const outcome = await this.accessLogRepository.recordWithinDailyLimit({
      apiKeyId: keyRecord.id,
      ipAddress,
      limit: DAILY_RATE_LIMIT,
    });
    if (outcome === 'rate_limited') {
      throw rateLimitExceeded();
    }

    return { spots };
  }
}

function rateLimitExceeded(): RateLimitExceededError {
  return new RateLimitExceededError(`Daily API limit (${DAILY_RATE_LIMIT} requests) exceeded. Try again tomorrow.`);
}

export class InvalidApiKeyError extends Error {
  readonly name = 'InvalidApiKeyError';
}

export class ApiKeyDisabledError extends Error {
  readonly name = 'ApiKeyDisabledError';
}

export class RateLimitExceededError extends Error {
  readonly name = 'RateLimitExceededError';
}
