/**
 * 振る舞いテスト: GetSpotsApi
 *
 * 仕様根拠:
 *   - UseCase: GetSpotsApi (UC-GA-01, UC-GA-02, UC-GA-E01 ~ UC-GA-E06)
 *   - Rule: Authentication (R-AU-04)
 *   - Rule: RateLimit (R-RL-01, R-RL-02, R-RL-03)
 *   - Rule: SpotValidation (R-SV-04, R-SV-05, R-SV-06。UC-GA-02 で、DB の行を返すかを決める)
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';
import type { SpotListItem } from '@/domain/repositories/ISpotRepository';
import { ApiKeyValue } from '@/domain/models/api-key/ApiKeyValue';
import { repos, resetRepositories } from '../../helpers/inMemoryRepositories';

// --- Mocks ---
// リポジトリの取り出し口を、メモリの上の偽物に差し替える (DB の道具によらない)
vi.mock('@/infrastructure/repositories', async () =>
  (await import('../../helpers/inMemoryRepositories')).repositoriesModuleMock());

const { GET } = await import('@/app/api/v1/spots/route');

/** DB の行 (リポジトリの findAllForMap が返す形。列名のままで、保存の検査は通っていない) */
function row(overrides: Partial<SpotListItem> = {}): SpotListItem {
  return {
    id: 'spot-1',
    title: 'テストスポット1',
    description: 'テスト説明',
    rating: 8,
    best_time: [10, 14],
    lat: 35.6762,
    lng: 139.7447,
    audience_attributes: ['主婦', '学生'],
    car_accessibility: 'allowed',
    images: ['https://r2.example.com/image1.jpg'],
    created_at: '2026-01-01T00:00:00+00:00',
    updated_at: '2026-01-01T00:00:00+00:00',
    ...overrides,
  };
}

// テスト用のスポットデータ (リポジトリが DB から読んで返す形)
function mockRows(): SpotListItem[] {
  return [row()];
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
    repos.spot.mapItems = mockRows();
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

    it('UC-GA-01: スポットは作った日時の古い順に並ぶ', async () => {
      // リポジトリの地図の一覧 (findAllForMap) は、新しい順で返す
      repos.spot.mapItems = [
        row({ id: 'spot-3', created_at: '2026-01-03T00:00:00+00:00' }),
        row({ id: 'spot-2', created_at: '2026-01-02T00:00:00.5+00:00' }),
        row({ id: 'spot-1', created_at: '2026-01-01T00:00:00+00:00' }),
      ];
      const body = await (await GET(createRequest({ 'X-API-Key': VALID_API_KEY }))).json();

      expect(body.features.map((f: { properties: { id: string } }) => f.properties.id)).toEqual([
        'spot-1',
        'spot-2',
        'spot-3',
      ]);
    });

    it('UC-GA-01: 作った日時が同じスポットは id の順に並ぶ。秒の小数の桁が違っても日時の順に並ぶ (レビュー 1 回目の任意 1)', async () => {
      const same = '2026-01-02T03:04:05.5+00:00';
      // リポジトリの地図の一覧は新しい順で、同じ日時の中の順は決まっていない (ここでは id の逆の順に置く)
      repos.spot.mapItems = [
        row({ id: 'f-later', created_at: '2026-01-02T03:04:05.51+00:00' }),
        row({ id: 'e-same', created_at: same }),
        row({ id: 'D-same', created_at: same }),
        row({ id: 'c-same', created_at: same }),
        row({ id: 'b-same', created_at: same }),
        row({ id: 'a-fraction', created_at: '2026-01-02T03:04:05.25+00:00' }),
        row({ id: 'y-small', created_at: '2026-01-02T03:04:05.05+00:00' }),
        row({ id: 'z-whole', created_at: '2026-01-02T03:04:05+00:00' }),
      ];
      const body = await (await GET(createRequest({ 'X-API-Key': VALID_API_KEY }))).json();

      expect(body.features.map((f: { properties: { id: string } }) => f.properties.id)).toEqual([
        'z-whole', // .0
        'y-small', // .05
        'a-fraction', // .25
        'D-same', // .5 (id は字の符号の順。大文字は小文字の前。DB の utf8mb4_0900_bin と同じ)
        'b-same',
        'c-same',
        'e-same',
        'f-later', // .51
      ]);
    });

    it('UC-GA-01: 各スポットの属性は、保存の形 (時間帯は昇順、聴衆属性は定義順、空は null) で返る', async () => {
      repos.spot.mapItems = [
        row({ id: 'spot-2', best_time: [], audience_attributes: [], images: [], created_at: '2026-01-02T00:00:00+00:00' }),
        row({ id: 'spot-1', best_time: [14, 10], audience_attributes: ['ファミリー', '学生', '主婦'] }),
        row({ id: 'spot-0', best_time: null, audience_attributes: null, description: null, created_at: '2025-12-31T00:00:00+00:00' }),
      ];
      const body = await (await GET(createRequest({ 'X-API-Key': VALID_API_KEY }))).json();

      expect(body.features.map((f: { properties: unknown }) => f.properties)).toEqual([
        {
          id: 'spot-0',
          title: 'テストスポット1',
          description: null,
          rating: 8,
          best_time: null,
          audience_attributes: null,
          car_accessibility: 'allowed',
          images: ['https://r2.example.com/image1.jpg'],
          created_at: '2025-12-31T00:00:00+00:00',
          updated_at: '2026-01-01T00:00:00+00:00',
        },
        {
          id: 'spot-1',
          title: 'テストスポット1',
          description: 'テスト説明',
          rating: 8,
          best_time: [10, 14],
          audience_attributes: ['主婦', '学生', 'ファミリー'],
          car_accessibility: 'allowed',
          images: ['https://r2.example.com/image1.jpg'],
          created_at: '2026-01-01T00:00:00+00:00',
          updated_at: '2026-01-01T00:00:00+00:00',
        },
        {
          id: 'spot-2',
          title: 'テストスポット1',
          description: 'テスト説明',
          rating: 8,
          best_time: null,
          audience_attributes: null,
          car_accessibility: 'allowed',
          images: [],
          created_at: '2026-01-02T00:00:00+00:00',
          updated_at: '2026-01-01T00:00:00+00:00',
        },
      ]);
    });
  });

  // ===========================================
  // 保存の検査に通らない行 (UC-GA-02)
  // ===========================================

  describe('保存の検査に通らない行 (UC-GA-02)', () => {
    let consoleError: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
      // 飛ばした行の記録 (stdout の 1 行) を、テストの出力に出さない。中身は observability/unexpectedErrors.test.ts で見る
      consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => {
      consoleError.mockRestore();
    });

    /** 保存の検査 (R-SV-04〜06) に通らない行。DB の CHECK が守らない列の値 */
    function invalidRows(): SpotListItem[] {
      const at = (n: number) => `2026-02-${String(n).padStart(2, '0')}T00:00:00+00:00`;
      return [
        row({ id: 'bad-audience', audience_attributes: ['主婦', '前の選択肢'], created_at: at(1) }), // R-SV-06
        row({ id: 'bad-audience-number', audience_attributes: [1 as unknown as string], created_at: at(2) }), // R-SV-06
        row({ id: 'bad-time-7', best_time: [7, 10], created_at: at(3) }), // R-SV-05
        row({ id: 'bad-time-20', best_time: [20], created_at: at(4) }), // R-SV-05
        row({ id: 'bad-time-fraction', best_time: [8.5], created_at: at(5) }), // R-SV-05
        row({ id: 'bad-time-string', best_time: ['10' as unknown as number], created_at: at(6) }), // R-SV-05
        row({ id: 'bad-time-null', best_time: [null as unknown as number], created_at: at(7) }), // R-SV-05
        row({ id: 'bad-lat', lat: 95, created_at: at(8) }), // R-SV-04
        row({ id: 'bad-lng', lng: -181, created_at: at(9) }), // R-SV-04
      ];
    }

    it('UC-GA-02: 検査に通らない行を返さず、ほかの行を 200 で返す。総件数は返した数', async () => {
      repos.spot.mapItems = [
        row({ id: 'spot-new', created_at: '2026-03-01T00:00:00+00:00' }),
        ...invalidRows().reverse(),
        row({ id: 'spot-old', created_at: '2026-01-01T00:00:00+00:00' }),
      ];
      const response = await GET(createRequest({ 'X-API-Key': VALID_API_KEY }));
      const body = await response.json();

      expect(response.status).toBe(200);
      expect(body.type).toBe('FeatureCollection');
      expect(body.features.map((f: { properties: { id: string } }) => f.properties.id)).toEqual(['spot-old', 'spot-new']);
      expect(body.metadata.total_count).toBe(2);
      expect(JSON.stringify(body)).not.toContain('bad-');
      // 成功の呼び出しとして記録する (1 日の上限の数えに入る)
      expect(repos.accessLog.inserted).toEqual([{ apiKeyId: 'key-id-1', responseStatus: 200, ipAddress: null }]);
    });

    it('UC-GA-02: 全部の行が検査に通らないときは、空の FeatureCollection を 200 で返す', async () => {
      repos.spot.mapItems = invalidRows().reverse();
      const response = await GET(createRequest({ 'X-API-Key': VALID_API_KEY }));
      const body = await response.json();

      expect(response.status).toBe(200);
      expect(body.features).toEqual([]);
      expect(body.metadata.total_count).toBe(0);
    });

    it('UC-GA-02: 検査でない誤り (配列でない時間帯。コードか DB の形の誤り) は、行を飛ばさずに 500', async () => {
      repos.spot.mapItems = [row({ id: 'spot-1' }), row({ id: 'broken', best_time: 5 as unknown as number[] })];
      const response = await GET(createRequest({ 'X-API-Key': VALID_API_KEY }));
      const body = await response.json();

      expect(response.status).toBe(500);
      expect(body).toEqual({ error: { code: 'INTERNAL_ERROR', message: 'An internal error occurred.' } });
      expect(repos.accessLog.inserted).toEqual([]);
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
  // 鍵を照らせない・利用の記録を書けない (UC-GA-E05・UC-GA-E06。#119)
  // ===========================================

  describe('鍵を照らせない・利用の記録を書けない (#119)', () => {
    let consoleError: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
      // 想定外の誤りの記録 (stdout の 1 行) を、テストの出力に出さない。中身は observability/unexpectedErrors.test.ts で見る
      consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => {
      consoleError.mockRestore();
    });

    it('UC-GA-E05: 鍵を照らす DB の誤りは、鍵の誤り (401) にせず 500。一覧を読まず、記録もしない', async () => {
      repos.apiKey.failing = true;

      const response = await GET(createRequest({ 'X-API-Key': VALID_API_KEY }));
      const body = await response.json();

      expect(response.status).toBe(500);
      expect(body).toEqual({ error: { code: 'INTERNAL_ERROR', message: 'An internal error occurred.' } });
      expect(response.headers.get('Cache-Control')).toBe('no-store');
      expect(repos.accessLog.inserted).toEqual([]);
    });

    it('UC-GA-E05: 鍵を照らせないときは、どの鍵でも 500 (無い鍵も 401 にならない)。鍵が無い要求は今のまま 401', async () => {
      repos.apiKey.failing = true;

      expect((await GET(createRequest({ 'X-API-Key': 'non-existent-key' }))).status).toBe(500);
      // 鍵の header が無い要求は、DB に触れずに 401 (UC-GA-E01)
      const missing = await GET(createRequest({}));
      expect(missing.status).toBe(401);
      expect((await missing.json()).error.code).toBe('INVALID_API_KEY');
    });

    it('UC-GA-E06 / R-RL-01: 成功の記録を書けなかったら、200 を返さずに 500。一覧を返さず、記録も残らない', async () => {
      repos.accessLog.failingWrite = true;

      const response = await GET(createRequest({ 'X-API-Key': VALID_API_KEY }));
      const body = await response.json();

      expect(response.status).toBe(500);
      expect(body).toEqual({ error: { code: 'INTERNAL_ERROR', message: 'An internal error occurred.' } });
      expect(body.features).toBeUndefined();
      expect(repos.accessLog.inserted).toEqual([]);
    });

    it('UC-GA-E06 / R-RL-01: 数え直しで上限に達していて、その 429 の記録を書けなかったときも 500 (同じ 1 歩の中)', async () => {
      repos.accessLog.todayCount = 9;
      repos.accessLog.recountedCount = 10;
      repos.accessLog.failingWrite = true;

      const response = await GET(createRequest({ 'X-API-Key': VALID_API_KEY }));

      expect(response.status).toBe(500);
      expect((await response.json()).error.code).toBe('INTERNAL_ERROR');
      expect(repos.accessLog.inserted).toEqual([]);
    });

    it('UC-GA-E06 / UC-GA-E04: 前の確かめで上限を超えた要求は、429 の記録を書けなくても 429 (上限の数えに入らない記録)', async () => {
      repos.accessLog.todayCount = 10;
      repos.accessLog.failingWrite = true;

      const response = await GET(createRequest({ 'X-API-Key': VALID_API_KEY }));
      const body = await response.json();

      expect(response.status).toBe(429);
      expect(body.error.code).toBe('RATE_LIMIT_EXCEEDED');
      expect(body.features).toBeUndefined();
      expect(response.headers.get('Cache-Control')).toBe('no-store');
      expect(repos.accessLog.inserted).toEqual([]);
    });

    it('UC-GA-E06: 前の確かめの 429 の記録で、記録を書けなかった誤り (AccessLogWriteError) でない誤りは、429 にせず 500 (PR #128 のレビュー 1 回目の任意 1)', async () => {
      repos.accessLog.todayCount = 10;
      // 記録の失敗でない誤り (コードの誤りなど)。429 のまま受け止めてよいのは、記録を書けなかった誤りだけ
      repos.accessLog.insert = async () => {
        throw new TypeError('記録の誤りでない誤り');
      };

      const response = await GET(createRequest({ 'X-API-Key': VALID_API_KEY }));

      expect(response.status).toBe(500);
      expect(await response.json()).toEqual({ error: { code: 'INTERNAL_ERROR', message: 'An internal error occurred.' } });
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
