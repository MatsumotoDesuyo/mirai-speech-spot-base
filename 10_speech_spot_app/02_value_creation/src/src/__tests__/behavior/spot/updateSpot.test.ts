/**
 * 振る舞いテスト: UpdateSpot
 *
 * 仕様根拠:
 *   - UseCase: UpdateSpot (UC-US-01 ~ UC-US-03, UC-US-E01 ~ UC-US-E05)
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

// スポットの id は UUID の形 (UpdateSpotUseCase が、リポジトリの前に形を照らす。#98)
const SPOT_ID = '0b7f3c1e-5d2a-4e8b-9c41-6f2d8a3b7e90';
/** 画像の公開の URL の下の頭 */
const IMG = 'https://r2.example.com/spots';
/** UC-US-E05 の文言 (MO の決め。#123 の 8048295067) */
const IMAGES_CHANGED = 'ほかの人がこのスポットの画像を変えたため、保存できませんでした。閉じて、開き直してください。';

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
        spotId: SPOT_ID,
        title: '更新後のタイトル',
        rating: 9,
        existingImages: [],
      });
      const result = await updateSpot(formData);

      expect(result.success).toBe(true);
      expect(result.data?.id).toBe(SPOT_ID);

      expect(repos.spot.updated[0]?.id).toBe(SPOT_ID);
      const updateCall = repos.spot.updated[0]?.record;
      expect(updateCall?.title).toBe('更新後のタイトル');
      expect(updateCall?.rating).toBe(9);
    });

    it('UC-US-01: 更新時にbestTimeが昇順ソートされる', async () => {
      const formData = buildSpotFormData({
        ...VALID_SPOT_DATA,
        spotId: SPOT_ID,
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
        spotId: SPOT_ID,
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
        spotId: SPOT_ID,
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
      repos.spot.rowImages.set(SPOT_ID, ['https://r2.example.com/spots/old-image.jpg']);
      const formData = buildSpotFormData({
        ...VALID_SPOT_DATA,
        spotId: SPOT_ID,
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

    it('UC-US-03: 今ある画像の一部を外し、並べ替え、新しい画像を足せる (画面が送る今ある画像は、今の行の画像の一部)', async () => {
      repos.spot.rowImages.set(SPOT_ID, [`${IMG}/a.jpg`, `${IMG}/b.jpg`, `${IMG}/c.jpg`]);
      const result = await updateSpot(buildSpotFormData({
        ...VALID_SPOT_DATA,
        spotId: SPOT_ID.toUpperCase(), // リポジトリは小文字にして照らす
        existingImages: [`${IMG}/c.jpg`, `${IMG}/a.jpg`],
        imageUrls: [`${IMG}/n.jpg`],
      }));

      expect(result.success).toBe(true);
      expect(repos.spot.updated[0]?.record.images).toEqual([`${IMG}/c.jpg`, `${IMG}/a.jpg`, `${IMG}/n.jpg`]);
    });

    it('UC-US-01: updatedAtが更新される', async () => {
      const formData = buildSpotFormData({
        ...VALID_SPOT_DATA,
        spotId: SPOT_ID,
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
        spotId: SPOT_ID,
        passcode: 'wrong-passcode',
        existingImages: [],
      });
      const result = await updateSpot(formData);

      expect(result.success).toBe(false);
      expect(result.error).toContain('パスコード');
      expect(repos.spot.updated).toHaveLength(0);
    });

    it('スポットIDが未指定の場合はエラーが返される (入力の検査。仕様の UC-US-E02 の「どのスポットにも当たらない id」とは別)', async () => {
      const formData = buildSpotFormData({
        ...VALID_SPOT_DATA,
        existingImages: [],
      });
      // spotIdフィールドを設定しない
      const result = await updateSpot(formData);

      expect(result.success).toBe(false);
      expect(repos.spot.updated).toHaveLength(0);
    });

    it('UC-US-E02: 編集の途中で削除されたスポット (行の無いスポットID) の更新は、保存できなかったことを返して拒否される', async () => {
      repos.spot.missingIds.add(SPOT_ID);
      const result = await updateSpot(buildSpotFormData({
        ...VALID_SPOT_DATA,
        spotId: SPOT_ID.toUpperCase(), // リポジトリは小文字にして照らす
        existingImages: [],
      }));

      expect(result).toEqual({ success: false, error: 'このスポットは削除されたため、保存できませんでした' });
      expect(repos.spot.updated).toHaveLength(0);
    });

    it('UC-US-E02 / R-AU-01: パスコードが不正なら、行の無いスポットIDでもパスコードの文言だけを返す (スポットがあるかを見せない)', async () => {
      repos.spot.missingIds.add(SPOT_ID);
      const result = await updateSpot(buildSpotFormData({
        ...VALID_SPOT_DATA,
        spotId: SPOT_ID,
        passcode: 'wrong-passcode',
        existingImages: [],
      }));

      expect(result).toEqual({ success: false, error: 'パスコードが正しくありません' });
      expect(repos.spot.updated).toHaveLength(0);
    });

    it('UC-US-E05: 画面が今ある画像として送った URL に、今の行に無いものがあれば、何も変えずに拒否される', async () => {
      repos.spot.rowImages.set(SPOT_ID, [`${IMG}/a.jpg`, `${IMG}/new-1.jpg`]);
      for (const existingImages of [
        [`${IMG}/a.jpg`, `${IMG}/b.jpg`], // 画面を開いた後に、ほかの人が b を外した
        [`${IMG}/old-1.jpg`], // 画面を開いた後に、画像の URL が替わった (#24 の段 5 の形)
        [`${IMG}/other-spot.jpg`], // ほかのスポットの画像を混ぜた (細工した呼び出し)
        [`${IMG}/A.jpg`], // 字のまま照らす (大小の違いは別の画像)
      ]) {
        const result = await updateSpot(buildSpotFormData({ ...VALID_SPOT_DATA, spotId: SPOT_ID, existingImages, imageUrls: [] }));

        expect(result).toEqual({ success: false, error: IMAGES_CHANGED });
      }
      expect(repos.spot.updated).toHaveLength(0);
      expect(repos.spot.rowImages.get(SPOT_ID)).toEqual([`${IMG}/a.jpg`, `${IMG}/new-1.jpg`]);
    });

    it('UC-US-E05 / R-AU-01・UC-US-E02: 合言葉が不正ならパスコードの文言、行が無ければ削除の文言が先に返る', async () => {
      const wrongPasscode = await updateSpot(buildSpotFormData({
        ...VALID_SPOT_DATA, spotId: SPOT_ID, passcode: 'wrong-passcode', existingImages: [`${IMG}/b.jpg`],
      }));
      repos.spot.missingIds.add(SPOT_ID);
      const missing = await updateSpot(buildSpotFormData({ ...VALID_SPOT_DATA, spotId: SPOT_ID, existingImages: [`${IMG}/b.jpg`] }));

      expect(wrongPasscode).toEqual({ success: false, error: 'パスコードが正しくありません' });
      expect(missing).toEqual({ success: false, error: 'このスポットは削除されたため、保存できませんでした' });
      expect(repos.spot.updated).toHaveLength(0);
    });

    it('UC-US-E04: スポットIDの形が正しくない場合は、リポジトリに渡さずに拒否される', async () => {
      for (const spotId of [
        'existing-spot-id',
        SPOT_ID.replace(/-/g, ''),
        `x${SPOT_ID}`,
        `${SPOT_ID}x`,
      ]) {
        const result = await updateSpot(buildSpotFormData({
          ...VALID_SPOT_DATA,
          spotId,
          existingImages: [],
        }));

        expect(result).toEqual({ success: false, error: 'スポットIDの形が正しくありません' });
      }
      expect(repos.spot.updated).toHaveLength(0);
    });

    it('UC-US-E04 / R-AU-01: パスコードが不正なら、スポットIDの形が違ってもパスコードの文言が返る (形はパスコードの後に照らす)', async () => {
      const result = await updateSpot(buildSpotFormData({
        ...VALID_SPOT_DATA,
        spotId: 'existing-spot-id',
        passcode: 'wrong-passcode',
        existingImages: [],
      }));

      expect(result).toEqual({ success: false, error: 'パスコードが正しくありません' });
      expect(repos.spot.updated).toHaveLength(0);
    });

    it('R-SV-01: タイトルが空の場合は拒否される', async () => {
      const formData = buildSpotFormData({
        ...VALID_SPOT_DATA,
        spotId: SPOT_ID,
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
        spotId: SPOT_ID,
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
        spotId: SPOT_ID,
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
        spotId: SPOT_ID,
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
        spotId: SPOT_ID,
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
          spotId: SPOT_ID,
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
            spotId: SPOT_ID,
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
        spotId: SPOT_ID,
        existingImages: ['https://r2.example.com/spots/old-image.jpg'],
        imageUrls: [],
      }));
      const withoutImage = await updateSpot(buildSpotFormData({
        ...VALID_SPOT_DATA,
        spotId: SPOT_ID,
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
        spotId: SPOT_ID,
        existingImages: [],
      });
      const result = await updateSpot(formData);

      expect(result.success).toBe(false);
    });
  });
});
