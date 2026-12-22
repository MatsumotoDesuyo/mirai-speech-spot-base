/**
 * 振る舞いテスト: DeleteSpot
 *
 * 仕様根拠:
 *   - UseCase: DeleteSpot (UC-DS-01, UC-DS-E01 ~ UC-DS-E03)
 *   - Rule: Authentication (R-AU-02)
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { repos, resetRepositories } from '../../helpers/inMemoryRepositories';

// --- Mocks ---
// リポジトリの取り出し口を、メモリの上の偽物に差し替える (DB の道具によらない)
vi.mock('@/infrastructure/repositories', async () =>
  (await import('../../helpers/inMemoryRepositories')).repositoriesModuleMock());

vi.mock('@/lib/r2/client', () => ({
  uploadImage: vi.fn(),
}));

vi.stubEnv('ADMIN_PASSWORD', 'test-admin-password');

const { deleteSpot } = await import('@/app/actions/spot');

// スポットの id は UUID の形 (DeleteSpotUseCase が、リポジトリの前に形を照らす。#88)
const SPOT_ID = '0b7f3c1e-5d2a-4e8b-9c41-6f2d8a3b7e90';
// UUID の形で、行の無い id (打ち間違い・もう消した id など。#107)
const MISSING_ID = '7c2e9a4d-1f3b-4c5e-8d6a-2b9f0e1c3d47';

describe('DeleteSpot', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetRepositories();
  });

  // ===========================================
  // 正常系
  // ===========================================

  describe('正常系', () => {
    it('UC-DS-01: 正しい管理者パスワードでSpotが削除される', async () => {
      const result = await deleteSpot(SPOT_ID, 'test-admin-password');

      expect(result.success).toBe(true);
      expect(repos.spot.deleted).toEqual([SPOT_ID]);
    });

    it('UC-DS-01: 大文字の UUID の形のスポットIDも、拒まずにリポジトリに渡す (リポジトリは小文字にして照らす)', async () => {
      const result = await deleteSpot(SPOT_ID.toUpperCase(), 'test-admin-password');

      expect(result.success).toBe(true);
      expect(repos.spot.deleted).toEqual([SPOT_ID.toUpperCase()]);
    });
  });

  // ===========================================
  // 異常系
  // ===========================================

  describe('異常系', () => {
    it('UC-DS-E01 / R-AU-02: 管理者パスワードが不正な場合は拒否される', async () => {
      const result = await deleteSpot('spot-id', 'wrong-password');

      expect(result.success).toBe(false);
      expect(result.error).toContain('管理者パスワード');
      expect(repos.spot.deleted).toHaveLength(0);
    });

    it('UC-DS-E01 / R-AU-02: 管理者パスワードが不正なら、行の無いスポットIDでもパスワードの誤りだけを返す (スポットがあるかを見せない)', async () => {
      repos.spot.missingIds.add(MISSING_ID);

      const result = await deleteSpot(MISSING_ID, 'wrong-password');

      expect(result).toEqual({ success: false, error: '管理者パスワードが正しくありません' });
    });

    it('UC-DS-E02: 存在しないスポットIDの場合は拒否される', async () => {
      repos.spot.missingIds.add(MISSING_ID);

      const result = await deleteSpot(MISSING_ID, 'test-admin-password');

      expect(result).toEqual({ success: false, error: '指定されたスポットが見つかりません' });
      expect(repos.spot.deleted).toHaveLength(0);
    });

    it('データベースエラーの場合はエラーが返される', async () => {
      repos.spot.failing = true;

      const result = await deleteSpot(SPOT_ID, 'test-admin-password');

      expect(result.success).toBe(false);
      expect(result.error).toContain('削除');
    });

    it('UC-DS-E03: スポットIDの形が正しくない場合は、リポジトリに渡さずに拒否される', async () => {
      const result = await deleteSpot('spot-id', 'test-admin-password');

      expect(result.success).toBe(false);
      expect(result.error).toBe('スポットIDの形が正しくありません');
      expect(repos.spot.deleted).toHaveLength(0);
    });
  });
});
