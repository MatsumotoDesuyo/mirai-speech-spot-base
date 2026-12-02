import { Spot } from '@/domain/models/spot/Spot';
import { ImagePublicUrl } from '@/domain/models/spot/ImagePublicUrl';
import type { ISpotRepository } from '@/domain/repositories/ISpotRepository';

const MAX_IMAGES = 10;

export interface CreateSpotCommand {
  passcode: string;
  title: string;
  description: string;
  rating: number;
  lat: number;
  lng: number;
  bestTime: number[];
  audienceAttributes: string[];
  carAccessibility: string;
  imageUrls: string[];
}

export class CreateSpotUseCase {
  constructor(
    private readonly spotRepository: ISpotRepository,
    private readonly passcode: string,
    /** 画像の公開の URL (NEXT_PUBLIC_R2_PUBLIC_URL)。R-SV-09 */
    private readonly imagePublicUrl: string | undefined,
  ) {}

  async execute(command: CreateSpotCommand): Promise<{ id: string }> {
    // R-AU-01: パスコード検証
    if (command.passcode !== this.passcode) {
      throw new AuthenticationError('パスコードが正しくありません');
    }

    // R-SV-07: 画像枚数制限
    if (command.imageUrls.length > MAX_IMAGES) {
      throw new ImageLimitError(`画像は最大${MAX_IMAGES}枚までです`);
    }

    // R-SV-09: 画像の URL は、画像の公開の URL の下にあるものだけ
    assertImageUrlsUnderPublicUrl(command.imageUrls, this.imagePublicUrl);

    // ドメインモデル生成（バリデーション + ソート）
    const spot = Spot.create({
      title: command.title,
      description: command.description || null,
      rating: command.rating,
      lat: command.lat,
      lng: command.lng,
      carAccessibility: command.carAccessibility,
      bestTime: command.bestTime,
      audienceAttributes: command.audienceAttributes,
      imageUrls: command.imageUrls,
    });

    return this.spotRepository.insert(spot);
  }
}

/** R-SV-09: どれか 1 つでも、画像の公開の URL の下に無ければ止める (公開の URL が読めないときも止める) */
export function assertImageUrlsUnderPublicUrl(imageUrls: readonly string[], imagePublicUrl: string | undefined): void {
  if (imageUrls.length === 0) return;
  const base = ImagePublicUrl.parse(imagePublicUrl);
  if (!base || imageUrls.some((url) => !base.contains(url))) {
    throw new InvalidImageUrlError('画像の URL が正しくありません');
  }
}

export class AuthenticationError extends Error {
  readonly name = 'AuthenticationError';
}

export class ImageLimitError extends Error {
  readonly name = 'ImageLimitError';
}

export class InvalidImageUrlError extends Error {
  readonly name = 'InvalidImageUrlError';
}
