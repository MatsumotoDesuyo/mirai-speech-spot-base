import type { ISpotRepository } from '@/domain/repositories/ISpotRepository';
import { ValidationError } from '@/domain/models/ValidationError';

/**
 * スポットの id の形 (UUID)。管理者が手で打つので、リポジトリに渡す前に照らす (#88)。
 * 形の違う id を入力の誤り (ValidationError) にして、想定外の誤り (Sentry に送るもの) と分ける。
 * リポジトリ (MySqlSpotRepository.ts) の中の照らしは、そのまま残る。
 */
const SPOT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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

    // UC-DS-E03: スポットIDの形。パスワードの後に照らす (パスワードを知らない者に、照らしの結果を見せない)
    if (!SPOT_ID.test(spotId)) {
      throw new ValidationError('スポットIDの形が正しくありません');
    }

    await this.spotRepository.delete(spotId);
  }
}

export class AdminAuthenticationError extends Error {
  readonly name = 'AdminAuthenticationError';
}
