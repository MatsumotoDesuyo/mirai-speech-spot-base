import { Spot } from '@/domain/models/spot/Spot';
import type { ISpotRepository } from '@/domain/repositories/ISpotRepository';
import {
  AuthenticationError,
  ImageLimitError,
  assertImageUrlList,
  assertImageUrlsUnderPublicUrl,
} from './CreateSpotUseCase';
import { SpotNotFoundError } from './DeleteSpotUseCase';
import { ValidationError } from '@/domain/models/ValidationError';
import { assertSpotIdFormat } from '@/domain/models/spot/SpotId';

const MAX_IMAGES = 10;

export interface UpdateSpotCommand {
  passcode: string;
  spotId: string;
  title: string;
  description: string;
  rating: number;
  lat: number;
  lng: number;
  bestTime: number[];
  audienceAttributes: string[];
  carAccessibility: string;
  existingImages: string[];
  newImageUrls: string[];
}

export class UpdateSpotUseCase {
  constructor(
    private readonly spotRepository: ISpotRepository,
    private readonly passcode: string,
    /** 画像の公開の URL (NEXT_PUBLIC_R2_PUBLIC_URL)。R-SV-09 */
    private readonly imagePublicUrl: string | undefined,
  ) {}

  async execute(command: UpdateSpotCommand): Promise<{ id: string }> {
    // R-AU-01: パスコード検証
    if (command.passcode !== this.passcode) {
      throw new AuthenticationError('パスコードが正しくありません');
    }

    if (!command.spotId) {
      throw new ValidationError('スポットIDが指定されていません');
    }

    // UC-US-E04: スポットIDの形 (UUID)。リポジトリより前、パスコードの後に照らす (削除と同じ。パスコードを知らない者に、照らしの結果を見せない)
    assertSpotIdFormat(command.spotId);

    // R-SV-09: 画像の URL は字の配列 (今ある画像も、新しい画像も。Server Action は受けた JSON をそのまま渡すので、形から確かめる)
    assertImageUrlList(command.existingImages);
    assertImageUrlList(command.newImageUrls);

    const allImages = [...command.existingImages, ...command.newImageUrls];

    // R-SV-07: 画像枚数制限
    if (allImages.length > MAX_IMAGES) {
      throw new ImageLimitError(`画像は最大${MAX_IMAGES}枚までです`);
    }

    // R-SV-09: 画像の URL は、画像の公開の URL の下にあるものだけ (今ある画像も、新しい画像も)
    assertImageUrlsUnderPublicUrl(allImages, this.imagePublicUrl);

    // ドメインモデルでバリデーション + ソート適用
    const spot = Spot.forUpdate(command.spotId, {
      title: command.title,
      description: command.description || null,
      rating: command.rating,
      lat: command.lat,
      lng: command.lng,
      carAccessibility: command.carAccessibility,
      bestTime: command.bestTime,
      audienceAttributes: command.audienceAttributes,
      images: allImages,
    });

    // UC-US-E02: 行が無ければ (編集の途中で消されたなど)、リポジトリは何も変えずに null を返す (#121)
    // UC-US-E05: 画面が送った今ある画像に、今の行に無いものがあれば (地図の頁が一覧を読んだ後に画像が変わった)、何も変えずに 'images-changed' を返す (#123)
    const result = await this.spotRepository.update(spot, command.existingImages);
    if (!result) {
      throw new SpotNotFoundError('このスポットは削除されたため、保存できませんでした');
    }
    if (result === 'images-changed') {
      throw new SpotImagesChangedError('ほかの人がこのスポットの画像を変えたため、保存できませんでした。閉じて、開き直してください。');
    }
    return result;
  }
}

/**
 * 地図の頁が一覧を読んだ後に (編集の画面の今ある画像は、その一覧の行から来る)、スポットの画像が変わっていた (ほかの人が外した・替えたなど。UC-US-E05。#123)。
 * 開いたままの古い画面が、外された画像 (後の掃除で置き場から消える) を指し直すのを止める。入力の誤りとして扱い、Sentry に送らない
 */
export class SpotImagesChangedError extends Error {
  readonly name = 'SpotImagesChangedError';
}
