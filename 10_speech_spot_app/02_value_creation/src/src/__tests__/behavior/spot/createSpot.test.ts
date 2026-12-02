/**
 * 振る舞いテスト: CreateSpot
 *
 * 仕様根拠:
 *   - UseCase: CreateSpot (UC-CS-01 ~ UC-CS-03, UC-CS-E01 ~ UC-CS-E03, UC-CS-E05)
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

// Server Action のインポート（モック設定後）
const { createSpot } = await import('@/app/actions/spot');

describe('CreateSpot', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetRepositories();
    vi.stubEnv('NEXT_PUBLIC_R2_PUBLIC_URL', 'https://r2.example.com');
  });

  // ===========================================
  // 正常系
  // ===========================================

  describe('正常系', () => {
    it('UC-CS-01: 正しいパスコードと有効データでSpotが作成される', async () => {
      const formData = buildSpotFormData(VALID_SPOT_DATA);
      const result = await createSpot(formData);

      expect(result.success).toBe(true);
      expect(result.data?.id).toBe('new-spot-id');
      expect(repos.spot.inserted).toHaveLength(1);
    });

    it('UC-CS-01: bestTimeが昇順ソートされて保存される', async () => {
      const formData = buildSpotFormData({
        ...VALID_SPOT_DATA,
        bestTime: [14, 8, 10],
      });
      await createSpot(formData);

      const insertCall = repos.spot.inserted[0];
      expect(insertCall.best_time).toEqual([8, 10, 14]);
    });

    it('UC-CS-01: audienceAttributesが定義順でソートされて保存される', async () => {
      const formData = buildSpotFormData({
        ...VALID_SPOT_DATA,
        audienceAttributes: ['ファミリー', '学生', '主婦'],
      });
      await createSpot(formData);

      const insertCall = repos.spot.inserted[0];
      expect(insertCall.audience_attributes).toEqual(['主婦', '学生', 'ファミリー']);
    });

    it('UC-CS-02: 画像URL付きでSpotが作成される', async () => {
      const formData = buildSpotFormData({
        ...VALID_SPOT_DATA,
        imageUrls: ['https://r2.example.com/spots/image1.jpg', 'https://r2.example.com/spots/image2.jpg'],
      });
      const result = await createSpot(formData);

      expect(result.success).toBe(true);
      const insertCall = repos.spot.inserted[0];
      expect(insertCall.images).toEqual(['https://r2.example.com/spots/image1.jpg', 'https://r2.example.com/spots/image2.jpg']);
    });

    it('UC-CS-03: 任意項目なしでSpotが作成される', async () => {
      const formData = buildSpotFormData({
        passcode: 'test-passcode',
        title: '必須項目のみテスト',
        rating: 5,
        lat: 35.0,
        lng: 139.0,
        bestTime: [],
        audienceAttributes: [],
        carAccessibility: 'not_allowed',
      });
      const result = await createSpot(formData);

      expect(result.success).toBe(true);
      const insertCall = repos.spot.inserted[0];
      expect(insertCall.description).toBeNull();
      expect(insertCall.best_time).toBeNull();
      expect(insertCall.audience_attributes).toBeNull();
    });
  });

  // ===========================================
  // 異常系
  // ===========================================

  describe('異常系', () => {
    it('UC-CS-E01 / R-AU-01: パスコードが不正な場合は拒否される', async () => {
      const formData = buildSpotFormData({
        ...VALID_SPOT_DATA,
        passcode: 'wrong-passcode',
      });
      const result = await createSpot(formData);

      expect(result.success).toBe(false);
      expect(result.error).toContain('パスコード');
      expect(repos.spot.inserted).toHaveLength(0);
    });

    it('UC-CS-E02 / R-SV-01: タイトルが空の場合は拒否される', async () => {
      const formData = buildSpotFormData({
        ...VALID_SPOT_DATA,
        title: '',
      });
      const result = await createSpot(formData);

      expect(result.success).toBe(false);
      expect(repos.spot.inserted).toHaveLength(0);
    });

    it('UC-CS-E03 / R-SV-02: rating が 0 の場合は拒否される', async () => {
      const formData = buildSpotFormData({
        ...VALID_SPOT_DATA,
        rating: 0,
      });
      const result = await createSpot(formData);

      expect(result.success).toBe(false);
      expect(repos.spot.inserted).toHaveLength(0);
    });

    it('R-SV-03: carAccessibility が不正値の場合は拒否される', async () => {
      const formData = buildSpotFormData({
        ...VALID_SPOT_DATA,
        carAccessibility: 'invalid_value',
      });
      const result = await createSpot(formData);

      expect(result.success).toBe(false);
      expect(result.error).toContain('選挙カー');
      expect(repos.spot.inserted).toHaveLength(0);
    });

    it('R-SV-07: 画像が10枚を超える場合は拒否される', async () => {
      const imageUrls = Array.from({ length: 11 }, (_, i) => `https://r2.example.com/spots/image${i}.jpg`);
      const formData = buildSpotFormData({
        ...VALID_SPOT_DATA,
        imageUrls,
      });
      const result = await createSpot(formData);

      expect(result.success).toBe(false);
      expect(result.error).toContain('10');
      expect(repos.spot.inserted).toHaveLength(0);
    });

    it('UC-CS-E05 / R-SV-09: 画像の公開の URL の下に無い画像の URL は拒否される', async () => {
      const formData = buildSpotFormData({
        ...VALID_SPOT_DATA,
        imageUrls: ['https://r2.example.com/spots/image1.jpg', 'https://images.example.org/spots/image2.jpg'],
      });
      const result = await createSpot(formData);

      expect(result.success).toBe(false);
      expect(result.error).toBe('画像の URL が正しくありません');
      expect(repos.spot.inserted).toHaveLength(0);
    });

    it('R-SV-09: host が同じでも protocol か port が違えば拒否される', async () => {
      for (const url of ['http://r2.example.com/spots/image1.jpg', 'https://r2.example.com:8443/spots/image1.jpg']) {
        const result = await createSpot(buildSpotFormData({ ...VALID_SPOT_DATA, imageUrls: [url] }));

        expect(result.success).toBe(false);
        expect(result.error).toBe('画像の URL が正しくありません');
      }
      expect(repos.spot.inserted).toHaveLength(0);
    });

    it('R-SV-09: 画像の URL の要素が字でなければ拒否される (入れ子の配列に外の URL を混ぜたものを含む)', async () => {
      const values = [
        [['https://r2.example.com/spots/a.jpg', 'https://evil.example/x.png']],
        ['https://r2.example.com/spots/a.jpg', ['https://r2.example.com/spots/b.jpg']],
        [1],
        [null],
        [{ url: 'https://r2.example.com/spots/a.jpg' }],
      ];
      for (const value of values) {
        const formData = buildSpotFormData(VALID_SPOT_DATA);
        formData.set('imageUrls', JSON.stringify(value));
        const result = await createSpot(formData);

        expect(result.success).toBe(false);
        expect(result.error).toBe('画像の URL が正しくありません');
      }
      expect(repos.spot.inserted).toHaveLength(0);
    });

    it('R-SV-09: 画像の URL の並びが配列でなければ、同じ文言で拒否される', async () => {
      for (const value of ['"https://r2.example.com/spots/a.jpg"', '{"0":"https://r2.example.com/spots/a.jpg","length":1}', 'null', '1']) {
        const formData = buildSpotFormData(VALID_SPOT_DATA);
        formData.set('imageUrls', value);
        const result = await createSpot(formData);

        expect(result.success).toBe(false);
        expect(result.error).toBe('画像の URL が正しくありません');
      }
      expect(repos.spot.inserted).toHaveLength(0);
    });

    it('R-SV-09: 画像の公開の URL が無いか URL でないときは、画像つきの投稿を拒否する', async () => {
      for (const publicUrl of ['', 'not a url', 'ftp://r2.example.com']) {
        vi.stubEnv('NEXT_PUBLIC_R2_PUBLIC_URL', publicUrl);
        const result = await createSpot(buildSpotFormData({
          ...VALID_SPOT_DATA,
          imageUrls: ['https://r2.example.com/spots/image1.jpg'],
        }));

        expect(result.success).toBe(false);
        expect(result.error).toBe('画像の URL が正しくありません');
      }
      vi.stubEnv('NEXT_PUBLIC_R2_PUBLIC_URL', 'https://r2.example.com');
      expect(repos.spot.inserted).toHaveLength(0);
    });

    it('R-SV-09: 画像の公開の URL が無くても、画像なしの投稿は受ける', async () => {
      vi.stubEnv('NEXT_PUBLIC_R2_PUBLIC_URL', '');
      const result = await createSpot(buildSpotFormData({ ...VALID_SPOT_DATA, imageUrls: [] }));
      vi.stubEnv('NEXT_PUBLIC_R2_PUBLIC_URL', 'https://r2.example.com');

      expect(result.success).toBe(true);
      expect(repos.spot.inserted).toHaveLength(1);
      expect(repos.spot.inserted[0].images).toEqual([]);
    });

    it('データベースエラーの場合はエラーが返される', async () => {
      repos.spot.failing = true;

      const formData = buildSpotFormData(VALID_SPOT_DATA);
      const result = await createSpot(formData);

      expect(result.success).toBe(false);
    });
  });
});
