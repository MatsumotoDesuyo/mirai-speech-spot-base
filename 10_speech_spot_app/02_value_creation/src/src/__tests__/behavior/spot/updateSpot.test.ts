/**
 * 振る舞いテスト: UpdateSpot
 *
 * 仕様根拠:
 *   - UseCase: UpdateSpot (UC-US-01 ~ UC-US-03, UC-US-E01 ~ UC-US-E03)
 *   - Rule: SpotValidation (R-SV-01 ~ R-SV-07, R-SV-09)
 *   - Rule: Authentication (R-AU-01)
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { repos, resetRepositories } from '../../helpers/inMemoryRepositories';
import {
  buildSpotFormData,
  VALID_SPOT_DATA,
} from '../../helpers/formDataHelper';

// --- Mocks ---
// リポジトリの取り出し口を、メモリの上の偽物に差し替える (DB の道具によらない)
vi.mock('@/infrastructure/repositories', async () =>
  (await import('../../helpers/inMemoryRepositories')).repositoriesModuleMock());

vi.stubEnv('PASSCODE', 'test-passcode');
vi.stubEnv('NEXT_PUBLIC_R2_PUBLIC_URL', 'https://r2.example.com');

const { updateSpot } = await import('@/app/actions/spot');

describe('UpdateSpot', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetRepositories();
    vi.stubEnv('NEXT_PUBLIC_R2_PUBLIC_URL', 'https://r2.example.com');
  });

  // ===========================================
  // 正常系
  // ===========================================

  describe('正常系', () => {
    it('UC-US-01: スポットの全項目を更新できる', async () => {
      const formData = buildSpotFormData({
        ...VALID_SPOT_DATA,
        spotId: 'existing-spot-id',
        title: '更新後のタイトル',
        rating: 9,
        existingImages: [],
      });
      const result = await updateSpot(formData);

      expect(result.success).toBe(true);
      expect(result.data?.id).toBe('existing-spot-id');

      expect(repos.spot.updated[0]?.id).toBe('existing-spot-id');
      const updateCall = repos.spot.updated[0]?.record;
      expect(updateCall?.title).toBe('更新後のタイトル');
      expect(updateCall?.rating).toBe(9);
    });

    it('UC-US-01: 更新時にbestTimeが昇順ソートされる', async () => {
      const formData = buildSpotFormData({
        ...VALID_SPOT_DATA,
        spotId: 'existing-spot-id',
        bestTime: [19, 8, 12],
        existingImages: [],
      });
      await updateSpot(formData);

      const updateCall = repos.spot.updated[0]?.record;
      expect(updateCall?.best_time).toEqual([8, 12, 19]);
    });

    it('UC-US-01: 更新時にaudienceAttributesが定義順でソートされる', async () => {
      const formData = buildSpotFormData({
        ...VALID_SPOT_DATA,
        spotId: 'existing-spot-id',
        audienceAttributes: ['高齢者', '学生', '主婦'],
        existingImages: [],
      });
      await updateSpot(formData);

      const updateCall = repos.spot.updated[0]?.record;
      expect(updateCall?.audience_attributes).toEqual(['主婦', '学生', '高齢者']);
    });

    it('UC-US-02: ピン位置（緯度・経度）を更新できる', async () => {
      const formData = buildSpotFormData({
        ...VALID_SPOT_DATA,
        spotId: 'existing-spot-id',
        lat: 34.6937,
        lng: 135.5023,
        existingImages: [],
      });
      await updateSpot(formData);

      const updateCall = repos.spot.updated[0]?.record;
      expect(updateCall?.lat).toBe(34.6937);
      expect(updateCall?.lng).toBe(135.5023);
    });

    it('UC-US-03: 既存画像を維持しつつ新規画像URLを追加できる', async () => {
      const formData = buildSpotFormData({
        ...VALID_SPOT_DATA,
        spotId: 'existing-spot-id',
        existingImages: ['https://r2.example.com/spots/old-image.jpg'],
        imageUrls: ['https://r2.example.com/spots/new-image.jpg'],
      });
      await updateSpot(formData);

      const updateCall = repos.spot.updated[0]?.record;
      expect(updateCall?.images).toEqual([
        'https://r2.example.com/spots/old-image.jpg',
        'https://r2.example.com/spots/new-image.jpg',
      ]);
    });

    it('UC-US-01: updatedAtが更新される', async () => {
      const formData = buildSpotFormData({
        ...VALID_SPOT_DATA,
        spotId: 'existing-spot-id',
        existingImages: [],
      });
      await updateSpot(formData);

      const updateCall = repos.spot.updated[0]?.record;
      expect(updateCall?.updated_at).toBeDefined();
    });
  });

  // ===========================================
  // 異常系
  // ===========================================

  describe('異常系', () => {
    it('UC-US-E01 / R-AU-01: パスコードが不正な場合は拒否される', async () => {
      const formData = buildSpotFormData({
        ...VALID_SPOT_DATA,
        spotId: 'existing-spot-id',
        passcode: 'wrong-passcode',
        existingImages: [],
      });
      const result = await updateSpot(formData);

      expect(result.success).toBe(false);
      expect(result.error).toContain('パスコード');
      expect(repos.spot.updated).toHaveLength(0);
    });

    it('UC-US-E02: スポットIDが未指定の場合はエラーが返される', async () => {
      const formData = buildSpotFormData({
        ...VALID_SPOT_DATA,
        existingImages: [],
      });
      // spotIdフィールドを設定しない
      const result = await updateSpot(formData);

      expect(result.success).toBe(false);
      expect(repos.spot.updated).toHaveLength(0);
    });

    it('R-SV-01: タイトルが空の場合は拒否される', async () => {
      const formData = buildSpotFormData({
        ...VALID_SPOT_DATA,
        spotId: 'existing-spot-id',
        title: '',
        existingImages: [],
      });
      const result = await updateSpot(formData);

      expect(result.success).toBe(false);
      expect(repos.spot.updated).toHaveLength(0);
    });

    it('R-SV-03: carAccessibilityが不正値の場合は拒否される', async () => {
      const formData = buildSpotFormData({
        ...VALID_SPOT_DATA,
        spotId: 'existing-spot-id',
        carAccessibility: 'invalid',
        existingImages: [],
      });
      const result = await updateSpot(formData);

      expect(result.success).toBe(false);
      expect(repos.spot.updated).toHaveLength(0);
    });

    it('画像が合計10枚を超える場合は拒否される', async () => {
      const existingImages = Array.from({ length: 6 }, (_, i) => `https://r2.example.com/spots/old${i}.jpg`);
      const imageUrls = Array.from({ length: 5 }, (_, i) => `https://r2.example.com/spots/new${i}.jpg`);
      const formData = buildSpotFormData({
        ...VALID_SPOT_DATA,
        spotId: 'existing-spot-id',
        existingImages,
        imageUrls,
      });
      const result = await updateSpot(formData);

      expect(result.success).toBe(false);
      expect(result.error).toContain('10');
      expect(repos.spot.updated).toHaveLength(0);
    });

    it('UC-US-E03 / R-SV-09: 新しい画像の URL が画像の公開の URL の下に無ければ拒否される', async () => {
      const formData = buildSpotFormData({
        ...VALID_SPOT_DATA,
        spotId: 'existing-spot-id',
        existingImages: ['https://r2.example.com/spots/old-image.jpg'],
        imageUrls: ['https://images.example.org/spots/new-image.jpg'],
      });
      const result = await updateSpot(formData);

      expect(result.success).toBe(false);
      expect(result.error).toBe('画像の URL が正しくありません');
      expect(repos.spot.updated).toHaveLength(0);
    });

    it('UC-US-E03 / R-SV-09: 今ある画像として送られた URL も、画像の公開の URL の下に無ければ拒否される', async () => {
      const formData = buildSpotFormData({
        ...VALID_SPOT_DATA,
        spotId: 'existing-spot-id',
        existingImages: ['https://images.example.org/spots/old-image.jpg'],
        imageUrls: [],
      });
      const result = await updateSpot(formData);

      expect(result.success).toBe(false);
      expect(result.error).toBe('画像の URL が正しくありません');
      expect(repos.spot.updated).toHaveLength(0);
    });

    it('R-SV-09: 今ある画像と新しい画像の要素が字でなければ拒否される (入れ子の配列に外の URL を混ぜたものを含む)', async () => {
      const nested = JSON.stringify([['https://r2.example.com/spots/a.jpg', 'https://evil.example/x.png']]);
      for (const field of ['existingImages', 'imageUrls']) {
        const formData = buildSpotFormData({
          ...VALID_SPOT_DATA,
          spotId: 'existing-spot-id',
          existingImages: [],
          imageUrls: [],
        });
        formData.set(field, nested);
        const result = await updateSpot(formData);

        expect(result.success).toBe(false);
        expect(result.error).toBe('画像の URL が正しくありません');
      }
      expect(repos.spot.updated).toHaveLength(0);
    });

    it('R-SV-09: 今ある画像と新しい画像の並びが配列でなければ、同じ文言で拒否される', async () => {
      for (const field of ['existingImages', 'imageUrls']) {
        for (const value of ['"https://r2.example.com/spots/a.jpg"', '{"length":1}', 'null']) {
          const formData = buildSpotFormData({
            ...VALID_SPOT_DATA,
            spotId: 'existing-spot-id',
            existingImages: [],
            imageUrls: [],
          });
          formData.set(field, value);
          const result = await updateSpot(formData);

          expect(result.success).toBe(false);
          expect(result.error).toBe('画像の URL が正しくありません');
        }
      }
      expect(repos.spot.updated).toHaveLength(0);
    });

    it('R-SV-09: 画像の公開の URL が無いときは、画像つきの編集を拒否し、画像なしの編集は受ける', async () => {
      vi.stubEnv('NEXT_PUBLIC_R2_PUBLIC_URL', '');
      const withImage = await updateSpot(buildSpotFormData({
        ...VALID_SPOT_DATA,
        spotId: 'existing-spot-id',
        existingImages: ['https://r2.example.com/spots/old-image.jpg'],
        imageUrls: [],
      }));
      const withoutImage = await updateSpot(buildSpotFormData({
        ...VALID_SPOT_DATA,
        spotId: 'existing-spot-id',
        existingImages: [],
        imageUrls: [],
      }));
      vi.stubEnv('NEXT_PUBLIC_R2_PUBLIC_URL', 'https://r2.example.com');

      expect(withImage.success).toBe(false);
      expect(withImage.error).toBe('画像の URL が正しくありません');
      expect(withoutImage.success).toBe(true);
      expect(repos.spot.updated).toHaveLength(1);
    });

    it('データベースエラーの場合はエラーが返される', async () => {
      repos.spot.failing = true;

      const formData = buildSpotFormData({
        ...VALID_SPOT_DATA,
        spotId: 'existing-spot-id',
        existingImages: [],
      });
      const result = await updateSpot(formData);

      expect(result.success).toBe(false);
    });
  });
});
