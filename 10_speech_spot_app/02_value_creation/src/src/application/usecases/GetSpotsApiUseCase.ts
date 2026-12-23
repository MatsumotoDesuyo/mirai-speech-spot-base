import { ApiKeyValue } from '@/domain/models/api-key/ApiKeyValue';
import type { IApiKeyRepository } from '@/domain/repositories/IApiKeyRepository';
import { AccessLogWriteError } from '@/domain/repositories/IApiAccessLogRepository';
import type { IApiAccessLogRepository } from '@/domain/repositories/IApiAccessLogRepository';
import type { ISpotRepository, SpotListItem } from '@/domain/repositories/ISpotRepository';
import { Spot } from '@/domain/models/spot/Spot';
import { Rating } from '@/domain/models/spot/Rating';
import { Location } from '@/domain/models/spot/Location';
import { CarAccessibility } from '@/domain/models/spot/CarAccessibility';
import { BestTime } from '@/domain/models/spot/BestTime';
import { AudienceAttributes } from '@/domain/models/spot/AudienceAttributes';
import { ValidationError } from '@/domain/models/ValidationError';

const DAILY_RATE_LIMIT = 10;

/** 行を Spot に直すときに当てる、保存の検査の規則の番号 (SpotValidation.md。DB の列ごとに 1 つ) */
export type SpotRuleId = 'R-SV-02' | 'R-SV-03' | 'R-SV-04' | 'R-SV-05' | 'R-SV-06';

/** 保存の検査に通らずに飛ばした行 (UC-GA-02。#76)。行の値は持たない */
export interface SkippedSpot {
  id: string;
  /** 当たった規則の番号 (番号の順) */
  rules: SpotRuleId[];
}

export interface GetSpotsApiResult {
  /** 返すスポット (作った日時の古い順) */
  spots: Spot[];
  /** DB の行の数 (飛ばした行を含む) */
  totalRows: number;
  /** 飛ばした行 (作った日時の古い順) */
  skipped: SkippedSpot[];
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

    // UC-GA-E02: APIキー検証 (照らせなかったとき (ApiKeyLookupError) は、鍵の誤りにせず、そのまま投げる。UC-GA-E05。#119)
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
      // 超過もログ記録。この 429 の記録は上限の数えに入らないので、書けなくても 429 を返す。
      // 書けなかったことは RateLimitExceededError に添え、route が想定外の誤りとして送る (UC-GA-E06。#119)
      let recordError: AccessLogWriteError | undefined;
      try {
        await this.accessLogRepository.insert({
          apiKeyId: keyRecord.id,
          responseStatus: 429,
          ipAddress,
        });
      } catch (err) {
        if (!(err instanceof AccessLogWriteError)) throw err;
        recordError = err;
      }
      throw rateLimitExceeded(recordError);
    }

    // スポットデータ取得 (UC-GA-02。#76。落ちたら 500 で、成功を記録しない。R-RL-01 の「500 は数えない」)
    // 行の形のまま読み (findAllForMap は新しい順)、古い順に 1 行ずつ Spot に直す。保存の検査に通らない行は飛ばす
    // (前のリポジトリの findAll は、検査に通らない行が 1 つでもあると全体で投げたので使わなかった。findAll は #121 で消した)
    const rows = await this.spotRepository.findAllForMap();
    const spots: Spot[] = [];
    const skipped: SkippedSpot[] = [];
    for (const row of [...rows].sort(byCreatedAtThenId)) {
      const result = toSpot(row);
      if (result.spot) spots.push(result.spot);
      else skipped.push({ id: row.id, rules: result.rules });
    }

    // R-RL-01: 数え直して記録する。同じ鍵の要求を 1 本ずつに並べるので、同時に届いた要求でも 200 は上限を超えない (#78)。
    // 前の確かめの後に、ほかの要求が上限に達していたら、429 として記録して 429。
    // 記録を書けなかったら (AccessLogWriteError)、そのまま投げる (500。記録の無い 200 を返さない。UC-GA-E06。#119)
    const outcome = await this.accessLogRepository.recordWithinDailyLimit({
      apiKeyId: keyRecord.id,
      ipAddress,
      limit: DAILY_RATE_LIMIT,
    });
    if (outcome === 'rate_limited') {
      throw rateLimitExceeded();
    }

    return { spots, totalRows: rows.length, skipped };
  }
}

function rateLimitExceeded(recordError?: AccessLogWriteError): RateLimitExceededError {
  return new RateLimitExceededError(`Daily API limit (${DAILY_RATE_LIMIT} requests) exceeded. Try again tomorrow.`, recordError);
}

/**
 * 外部 API の並び: 作った日時の古い順、同じ日時の中は id の順 (UC-GA-01)。
 * 前の findAll (`ORDER BY created_at ASC`) で見えた並びと同じにする (PR #109 のレビュー 1 回目の任意 1)。
 * - 作った日時は、API の時刻の字 (toApiTimestamp の形 `YYYY-MM-DDTHH:MM:SS[.小数]+00:00`。小数の末尾の 0 は落ちている) のまま
 *   字の符号の順で比べる。この形では字の順が日時の順と同じ (`+` は `.` と数字より前なので、小数なし < 小数あり、`.5+` < `.51`)
 * - id は字の符号の順で比べる (DB の照合順序 utf8mb4_0900_bin と同じ。localeCompare は使わない)
 */
function byCreatedAtThenId(a: SpotListItem, b: SpotListItem): number {
  if (a.created_at !== b.created_at) return a.created_at < b.created_at ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * DB の行を、保存の検査 (R-SV-02〜06) とソートを通して Spot に直す。前のリポジトリの findAll と同じ直し方。
 * 検査に通らない列 (ValidationError) があれば Spot を作らず、当たった規則の番号を返す。
 * ValidationError でない誤り (配列でない値など。DB の CHECK が守るので、起きればコードか DB の形の誤り) は投げる (500)。
 * 全部の行を飛ばして、空の 200 を返さないため。
 */
function toSpot(row: SpotListItem): { spot: Spot; rules?: undefined } | { spot?: undefined; rules: SpotRuleId[] } {
  const rules: SpotRuleId[] = [];
  const check = <T>(rule: SpotRuleId, make: () => T): T | undefined => {
    try {
      return make();
    } catch (err) {
      if (!(err instanceof ValidationError)) throw err;
      rules.push(rule);
      return undefined;
    }
  };

  const rating = check('R-SV-02', () => Rating.create(row.rating));
  const carAccessibility = check('R-SV-03', () => CarAccessibility.create(row.car_accessibility));
  const location = check('R-SV-04', () => Location.create(row.lat, row.lng));
  const bestTime = check('R-SV-05', () => (row.best_time ? BestTime.create(row.best_time) : BestTime.empty()));
  const audienceAttributes = check('R-SV-06', () =>
    row.audience_attributes ? AudienceAttributes.create(row.audience_attributes) : AudienceAttributes.empty(),
  );
  if (!rating || !carAccessibility || !location || !bestTime || !audienceAttributes) return { rules };

  return {
    spot: Spot.reconstruct({
      id: row.id,
      title: row.title,
      description: row.description,
      rating,
      location,
      carAccessibility,
      bestTime,
      audienceAttributes,
      images: row.images,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }),
  };
}

export class InvalidApiKeyError extends Error {
  readonly name = 'InvalidApiKeyError';
}

export class ApiKeyDisabledError extends Error {
  readonly name = 'ApiKeyDisabledError';
}

export class RateLimitExceededError extends Error {
  readonly name = 'RateLimitExceededError';

  /**
   * @param recordError 前の確かめで上限を超えた要求の 429 の記録を、書けなかったときの誤り (#119)。
   *   上限の数えに入らない記録なので、応答は 429 のまま。route が想定外の誤りとして送る
   */
  constructor(
    message: string,
    readonly recordError?: AccessLogWriteError,
  ) {
    super(message);
  }
}
