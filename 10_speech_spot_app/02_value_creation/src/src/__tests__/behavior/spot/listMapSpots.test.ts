/**
 * 振る舞いテスト: 地図のスポットの一覧 (GET /api/spots)
 *
 * 仕様根拠:
 *   - UseCase: BrowseMap (UC-BM-05)
 *
 * 地図の頁 (MapView) は DB を直に読まず、この API から一覧を受ける (#73)。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { SpotListItem } from '@/domain/repositories/ISpotRepository';
import { repos, resetRepositories } from '../../helpers/inMemoryRepositories';

// --- Mocks ---
// リポジトリの取り出し口を、メモリの上の偽物に差し替える (DB の道具によらない)
vi.mock('@/infrastructure/repositories', async () =>
  (await import('../../helpers/inMemoryRepositories')).repositoriesModuleMock());

const { GET, dynamic } = await import('@/app/api/spots/route');

// リポジトリが返す行 (DB の列名と値のまま。保存のときの検査に通らない値も、そのまま返す)
const ITEMS: SpotListItem[] = [
  {
    id: 'spot-new',
    title: '新しいスポット',
    description: null,
    rating: 8,
    best_time: [8, 10],
    lat: 35.6812,
    lng: 139.7671,
    audience_attributes: ['主婦'],
    car_accessibility: 'allowed',
    images: ['https://r2.example.com/spots/a.jpg'],
    created_at: '2026-04-02T00:00:00.123456+00:00',
    updated_at: '2026-04-02T00:00:00.123456+00:00',
  },
  {
    id: 'spot-old',
    title: '古いスポット',
    description: '説明',
    rating: 3,
    best_time: null,
    lat: 35.69,
    lng: 139.7,
    audience_attributes: ['今は無い属性'],
    car_accessibility: 'not_allowed',
    images: [],
    created_at: '2026-04-01T00:00:00+00:00',
    updated_at: '2026-04-01T09:00:00+00:00',
  },
];

describe('ListMapSpots (GET /api/spots)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetRepositories();
  });

  it('UC-BM-05: スポットの一覧を、リポジトリが返した行と並びのまま返す', async () => {
    repos.spot.mapItems = ITEMS;

    const response = await GET();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(ITEMS);
  });

  it('UC-BM-05: キャッシュさせず、build の時に固めない', async () => {
    repos.spot.mapItems = ITEMS;

    const response = await GET();

    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(dynamic).toBe('force-dynamic');
  });

  it('UC-BM-05: スポットが無いときは空の配列を返す', async () => {
    const response = await GET();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual([]);
  });

  it('UC-BM-05: DB から読めないときは 500 を返し、中身を出さない', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    repos.spot.failing = true;

    const response = await GET();

    expect(response.status).toBe(500);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(await response.json()).toEqual({
      error: { code: 'INTERNAL_ERROR', message: 'An internal error occurred.' },
    });
    consoleError.mockRestore();
  });

  it('UC-BM-05: 読めなかった理由は、誤りの種類と code だけをサーバーの記録に 1 行残す (文言は出さない)', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    repos.spot.findAllForMap = async () => {
      throw new Error('Failed to fetch spots data.', {
        cause: { code: 'PGRST301', message: 'connect to db.internal.example:5432 failed (key=secret-value)' },
      });
    };

    const response = await GET();

    expect(response.status).toBe(500);
    expect(consoleError).toHaveBeenCalledTimes(1);
    const logged = consoleError.mock.calls[0].join(' ');
    expect(logged).toContain('/api/spots');
    expect(logged).toContain('PGRST301');
    expect(logged).not.toContain('db.internal.example');
    expect(logged).not.toContain('secret-value');
    consoleError.mockRestore();
  });

  it('UC-BM-05: code が無いか、決めた形でない誤りでも、文言を出さずに 1 行残す', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    repos.spot.findAllForMap = async () => {
      throw Object.assign(new Error('connect ECONNREFUSED 10.0.0.5:3306'), { code: 'bad code with spaces 10.0.0.5' });
    };

    await GET();

    expect(consoleError).toHaveBeenCalledTimes(1);
    const logged = consoleError.mock.calls[0].join(' ');
    expect(logged).toContain('code: なし');
    expect(logged).not.toContain('10.0.0.5');
    consoleError.mockRestore();
  });

  it('UC-BM-05: host の形の code と、決めた形でない誤りの名前は出さない (名前は Error、code は なし)', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    repos.spot.findAllForMap = async () => {
      throw Object.assign(new Error('x'), { name: 'Error at db.internal.example', code: 'db.internal.example' });
    };

    await GET();

    expect(consoleError).toHaveBeenCalledTimes(1);
    const logged = consoleError.mock.calls[0].join(' ');
    expect(logged).toContain('Error (code: なし)');
    expect(logged).not.toContain('db.internal.example');
    consoleError.mockRestore();
  });
});
