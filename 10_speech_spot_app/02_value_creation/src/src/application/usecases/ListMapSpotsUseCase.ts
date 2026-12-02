import type { ISpotRepository, SpotListItem } from '@/domain/repositories/ISpotRepository';

/** UC-BM-05: 地図の頁が読むスポットの一覧 (#73。ブラウザは DB を直に読まず、サーバーの API から受ける) */
export class ListMapSpotsUseCase {
  constructor(private readonly spotRepository: ISpotRepository) {}

  async execute(): Promise<SpotListItem[]> {
    return this.spotRepository.findAllForMap();
  }
}
