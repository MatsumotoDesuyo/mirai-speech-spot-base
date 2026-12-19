import type { ISpotRepository } from '@/domain/repositories/ISpotRepository';
import { assertSpotIdFormat } from '@/domain/models/spot/SpotId';

export class DeleteSpotUseCase {
  constructor(
    private readonly spotRepository: ISpotRepository,
    private readonly adminPassword: string,
  ) {}

  async execute(spotId: string, password: string): Promise<void> {
    // R-AU-02: 管理者パスワード検証
    if (password !== this.adminPassword) {
      throw new AdminAuthenticationError('管理者パスワードが正しくありません');
    }

    // UC-DS-E03: スポットIDの形 (UUID)。リポジトリより前、パスワードの後に照らす (パスワードを知らない者に、照らしの結果を見せない)
    assertSpotIdFormat(spotId);

    await this.spotRepository.delete(spotId);
  }
}

export class AdminAuthenticationError extends Error {
  readonly name = 'AdminAuthenticationError';
}
