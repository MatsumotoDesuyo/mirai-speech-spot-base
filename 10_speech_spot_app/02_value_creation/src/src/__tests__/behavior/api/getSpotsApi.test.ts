/**
 * 振る舞いテスト: GetSpotsApi
 *
 * 仕様根拠:
 *   - UseCase: GetSpotsApi (UC-GA-01, UC-GA-E01 ~ UC-GA-E04)
 *   - Rule: Authentication (R-AU-04)
 *   - Rule: RateLimit (R-RL-01, R-RL-02, R-RL-03)
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { Spot } from '@/domain/models/spot/Spot';
import { Rating } from '@/domain/models/spot/Rating';
import { Location } from '@/domain/models/spot/Location';
import { CarAccessibility } from '@/domain/models/spot/CarAccessibility';
import { BestTime } from '@/domain/models/spot/BestTime';
import { AudienceAttributes } from '@/domain/models/spot/AudienceAttributes';
import { ApiKeyValue } from '@/domain/models/api-key/ApiKeyValue';
import { repos, resetRepositories } from '../../helpers/inMemoryRepositories';

// --- Mocks ---
// リポジトリの取り出し口を、メモリの上の偽物に差し替える (DB の道具によらない)
vi.mock('@/infrastructure/repositories', async () =>
  (await import('../../helpers/inMemoryRepositories')).repositoriesModuleMock());

const { GET } = await import('@/app/api/v1/spots/route');

// テスト用のスポットデータ (リポジトリが DB から読んで返す形)
function mockSpots(): Spot[] {
  return [
    Spot.reconstruct({
      id: 'spot-1',
      title: 'テストスポット1',
      description: 'テスト説明',
      rating: Rating.create(8),
      location: Location.create(35.6762, 139.7447),
      carAccessibility: CarAccessibility.create('allowed'),
      bestTime: BestTime.create([10, 14]),
      audienceAttributes: AudienceAttributes.create(['主婦', '学生']),
      images: ['https://r2.example.com/image1.jpg'],
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    }),
  ];
}

const VALID_API_KEY = 'valid-api-key';

function createRequest(headers: Record<string, string> = {}): NextRequest {
  const req = new NextRequest('http://localhost:3000/api/v1/spots', {
    method: 'GET',
    headers,
  });
  return req;
}

describe('GetSpotsApi', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetRepositories();
    repos.apiKey.keysByHash.set(ApiKeyValue.hashOf(VALID_API_KEY), {
      id: 'key-id-1',
      appName: 'Test App',
      isActive: true,
    });
    repos.accessLog.todayCount = 0;
    repos.accessLog.recountedCount = null;
    repos.spot.spots = mockSpots();
  });

  // ===========================================
  // 正常系
  // ===========================================

  describe('正常系', () => {
    it('UC-GA-01: 有効なAPIキーでGeoJSON形式のスポットデータが返却される', async () => {
      const request = createRequest({ 'X-API-Key': VALID_API_KEY });
      const response = await GET(request);
      const body = await response.json();

      expect(response.status).toBe(200);
      expect(body.type).toBe('FeatureCollection');
      expect(body.features).toHaveLength(1);
      expect(body.features[0].type).toBe('Feature');
      expect(body.features[0].geometry.type).toBe('Point');
      // GeoJSON座標は [lng, lat] 順
      expect(body.features[0].geometry.coordinates).toEqual([139.7447, 35.6762]);
      expect(body.features[0].properties.id).toBe('spot-1');
      expect(body.features[0].properties.title).toBe('テストスポット1');
    });

    it('UC-GA-01: メタデータが含まれる', async () => {
      const request = createRequest({ 'X-API-Key': VALID_API_KEY });
      const response = await GET(request);
      const body = await response.json();

      expect(body.metadata).toBeDefined();
      expect(body.metadata.attribution).toBeDefined();
      expect(body.metadata.license).toBe('AGPL-3.0');
      // この repo の直下の LICENSE を指す (#97)。値は route から import せず、期待の字をここに書く
      expect(body.metadata.license_url).toBe(
        'https://github.com/MatsumotoDesuyo/mirai-speech-spot-base/blob/main/LICENSE',
      );
      expect(body.metadata.generated_at).toBeDefined();
      expect(body.metadata.total_count).toBe(1);
    });

    it('UC-GA-01: Cache-Control: no-store ヘッダーが付与される', async () => {
      const request = createRequest({ 'X-API-Key': VALID_API_KEY });
      const response = await GET(request);

      expect(response.headers.get('Cache-Control')).toBe('no-store');
    });
  });

  // ===========================================
  // 異常系
  // ===========================================

  describe('異常系', () => {
    it('UC-GA-E01 / R-AU-04: APIキーが未指定の場合は401が返却される', async () => {
      const request = createRequest({});
      const response = await GET(request);
      const body = await response.json();

      expect(response.status).toBe(401);
      expect(body.error.code).toBe('INVALID_API_KEY');
    });

    it('UC-GA-E02 / R-AU-04: 存在しないAPIキーの場合は401が返却される', async () => {
      const request = createRequest({ 'X-API-Key': 'non-existent-key' });
      const response = await GET(request);
      const body = await response.json();

      expect(response.status).toBe(401);
      expect(body.error.code).toBe('INVALID_API_KEY');
    });

    it('UC-GA-E03: APIキーが無効化されている場合は403が返却される', async () => {
      repos.apiKey.keysByHash.set(ApiKeyValue.hashOf(VALID_API_KEY), {
        id: 'key-id-1',
        appName: 'Test App',
        isActive: false, // 無効化
      });

      const request = createRequest({ 'X-API-Key': VALID_API_KEY });
      const response = await GET(request);
      const body = await response.json();

      expect(response.status).toBe(403);
      expect(body.error.code).toBe('API_KEY_DISABLED');
    });

    it('UC-GA-E04 / R-RL-01: 日次リクエスト上限（10回）を超過した場合は429が返却される', async () => {
      repos.accessLog.todayCount = 10;

      const request = createRequest({ 'X-API-Key': VALID_API_KEY });
      const response = await GET(request);
      const body = await response.json();

      expect(response.status).toBe(429);
      expect(body.error.code).toBe('RATE_LIMIT_EXCEEDED');
    });

    it('R-RL-01: レート制限超過時もアクセスログにステータス429として記録される', async () => {
      repos.accessLog.todayCount = 10;

      const request = createRequest({ 'X-API-Key': VALID_API_KEY });
      await GET(request);

      expect(repos.accessLog.inserted).toHaveLength(1);
      expect(repos.accessLog.inserted[0]).toMatchObject({
        apiKeyId: 'key-id-1',
        responseStatus: 429,
      });
    });

    it('R-RL-01: 前の確かめの後に、同時に届いたほかの要求が上限に達していたら、数え直しで429になり、429として記録する (#78)', async () => {
      repos.accessLog.todayCount = 9; // 前の確かめでは上限の内
      repos.accessLog.recountedCount = 10; // 数え直した時には、ほかの要求が 10 回目を記録していた

      const response = await GET(createRequest({ 'X-API-Key': VALID_API_KEY, 'X-Forwarded-For': '203.0.113.7' }));
      const body = await response.json();

      expect(response.status).toBe(429);
      expect(body.error.code).toBe('RATE_LIMIT_EXCEEDED');
      expect(body.features).toBeUndefined(); // 一覧は返さない
      expect(response.headers.get('Cache-Control')).toBe('no-store');
      expect(repos.accessLog.inserted).toEqual([
        { apiKeyId: 'key-id-1', responseStatus: 429, ipAddress: '203.0.113.7' },
      ]);
    });

    it('R-RL-01: 数え直しても上限の内なら200で、200として1回だけ記録する (#78)', async () => {
      repos.accessLog.todayCount = 8;
      repos.accessLog.recountedCount = 9;

      const response = await GET(createRequest({ 'X-API-Key': VALID_API_KEY }));

      expect(response.status).toBe(200);
      expect(repos.accessLog.inserted).toEqual([{ apiKeyId: 'key-id-1', responseStatus: 200, ipAddress: null }]);
    });

    it('R-RL-01: 一覧の読みが失敗したら500で、成功（200）を記録しない（500は数えない）', async () => {
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
      try {
        repos.spot.failing = true;

        const response = await GET(createRequest({ 'X-API-Key': VALID_API_KEY }));
        const body = await response.json();

        expect(response.status).toBe(500);
        expect(body.error.code).toBe('INTERNAL_ERROR');
        expect(repos.accessLog.inserted).toEqual([]);
      } finally {
        consoleError.mockRestore();
      }
    });

    it('R-RL-01: 数え直しがDBの失敗で落ちたら500 (#78)', async () => {
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
      try {
        repos.accessLog.failingRecount = true;

        const response = await GET(createRequest({ 'X-API-Key': VALID_API_KEY }));
        const body = await response.json();

        expect(response.status).toBe(500);
        expect(body.error).toEqual({ code: 'INTERNAL_ERROR', message: 'An internal error occurred.' });
        expect(repos.accessLog.inserted).toEqual([]);
      } finally {
        consoleError.mockRestore();
      }
    });
  });

  // ===========================================
  // 利用者の IP の記録 (R-RL-03)
  // ===========================================

  describe('利用者の IP の記録', () => {
    it('R-RL-03: X-Forwarded-For の先頭の値だけを、前後の空白を除いて記録する', async () => {
      const request = createRequest({
        'X-API-Key': VALID_API_KEY,
        'X-Forwarded-For': ' 203.0.113.7 , 198.51.100.2, 10.0.0.1',
      });
      const response = await GET(request);

      expect(response.status).toBe(200);
      expect(repos.accessLog.inserted).toEqual([
        { apiKeyId: 'key-id-1', responseStatus: 200, ipAddress: '203.0.113.7' },
      ]);
    });

    it('R-RL-03: X-Forwarded-For が空なら「IP なし」(null) として記録する', async () => {
      for (const value of ['', '   ', ' , 203.0.113.7']) {
        resetRepositories();
        repos.apiKey.keysByHash.set(ApiKeyValue.hashOf(VALID_API_KEY), { id: 'key-id-1', appName: 'Test App', isActive: true });

        await GET(createRequest({ 'X-API-Key': VALID_API_KEY, 'X-Forwarded-For': value }));

        expect(repos.accessLog.inserted).toEqual([
          { apiKeyId: 'key-id-1', responseStatus: 200, ipAddress: null },
        ]);
      }
    });

    it('R-RL-03: X-Forwarded-For が無いときは「IP なし」(null)。X-Real-IP・Forwarded・True-Client-IP は読まない', async () => {
      const request = createRequest({
        'X-API-Key': VALID_API_KEY,
        'X-Real-IP': '192.0.2.10',
        Forwarded: 'for=192.0.2.11',
        'True-Client-IP': '192.0.2.12',
      });
      await GET(request);

      expect(repos.accessLog.inserted).toEqual([
        { apiKeyId: 'key-id-1', responseStatus: 200, ipAddress: null },
      ]);
    });

    it('R-RL-03: X-Forwarded-For とほかの header が両方あるときも、X-Forwarded-For の先頭だけを記録する', async () => {
      const request = createRequest({
        'X-API-Key': VALID_API_KEY,
        'X-Forwarded-For': '203.0.113.7',
        'X-Real-IP': '192.0.2.10',
        Forwarded: 'for=192.0.2.11',
        'True-Client-IP': '192.0.2.12',
      });
      await GET(request);

      expect(repos.accessLog.inserted).toEqual([
        { apiKeyId: 'key-id-1', responseStatus: 200, ipAddress: '203.0.113.7' },
      ]);
    });
  });
});
