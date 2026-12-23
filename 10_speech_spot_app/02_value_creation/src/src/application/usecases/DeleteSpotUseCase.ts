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

    // UC-DS-E02: 行が無ければ、リポジトリは何も変えずに false を返す (#107)
    const deleted = await this.spotRepository.delete(spotId);
    if (!deleted) {
      throw new SpotNotFoundError('指定されたスポットが見つかりません');
    }
  }
}

export class AdminAuthenticationError extends Error {
  readonly name = 'AdminAuthenticationError';
}

/**
 * 消す・変えるスポットが無い。削除 (打ち間違い・もう消した id など。#107) と、編集 (編集の途中で消された。UpdateSpotUseCase。#121) の両方で使う。
 * 文言は、投げる use case がそれぞれ渡す。入力の誤りとして扱い、Sentry に送らない
 */
export class SpotNotFoundError extends Error {
  readonly name = 'SpotNotFoundError';
}
