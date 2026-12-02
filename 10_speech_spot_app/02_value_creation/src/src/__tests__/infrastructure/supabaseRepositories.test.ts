/**
 * Supabase のリポジトリのテスト (#73)
 *
 * 振る舞いのテストは、リポジトリの取り出し口を偽物に差し替えて動く。ここでは、取り出し口の後ろの本物
 * (Supabase のリポジトリ) が、前と同じ問い合わせを投げ、行とドメインのモデルを前と同じに写すことを留める。
 * 前は振る舞いのテストが Supabase のクエリビルダーのモックで見ていたもの。
 * DB を MySQL に替えるとき (#73 の PR-C) に、Supabase のリポジトリと一緒に消す。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  createMockSupabaseClient,
  mockSupabaseResponse,
  getMockClient,
  setFromImplementation,
  type MockQueryBuilder,
} from '../helpers/supabaseMock';
import { SupabaseSpotRepository } from '@/infrastructure/repositories/SupabaseSpotRepository';
import { SupabaseApiKeyRepository } from '@/infrastructure/repositories/SupabaseApiKeyRepository';
import { SupabaseApiAccessLogRepository } from '@/infrastructure/repositories/SupabaseApiAccessLogRepository';
import { Spot } from '@/domain/models/spot/Spot';

const ROW = {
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
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-02T00:00:00Z',
};

function newSpot(): Spot {
  return Spot.create({
    title: 'テスト演説スポット',
    description: 'テストの説明',
    rating: 7,
    lat: 35.6762,
    lng: 139.7447,
    carAccessibility: 'allowed',
    bestTime: [10, 14, 8],
    audienceAttributes: ['ファミリー', '主婦'],
    imageUrls: ['https://r2.example.com/spots/a.jpg'],
  });
}

const client = () => getMockClient() as unknown as SupabaseClient;

describe('Supabase のリポジトリ', () => {
  let qb: MockQueryBuilder;

  beforeEach(() => {
    vi.clearAllMocks();
    qb = createMockSupabaseClient().queryBuilder;
  });

  describe('SupabaseSpotRepository', () => {
    it('insert: spots に Spot.toInsertRecord() を入れ、id を返す', async () => {
      mockSupabaseResponse({ data: { id: 'new-id' } });
      const spot = newSpot();

      const result = await new SupabaseSpotRepository(client()).insert(spot);

      expect(result).toEqual({ id: 'new-id' });
      expect(qb.insert).toHaveBeenCalledWith(spot.toInsertRecord());
      expect(qb.select).toHaveBeenCalledWith('id');
      expect(qb.single).toHaveBeenCalled();
    });

    it('insert: DB の失敗は「データベースへの保存に失敗しました」', async () => {
      mockSupabaseResponse({ error: { message: 'DB error' } });

      await expect(new SupabaseSpotRepository(client()).insert(newSpot())).rejects.toThrow('データベースへの保存に失敗しました');
    });

    it('update: id で絞って Spot.toUpdateRecord() を入れる', async () => {
      mockSupabaseResponse({ data: { id: 'spot-1' } });
      const spot = Spot.forUpdate('spot-1', {
        title: '更新', description: null, rating: 5, lat: 35, lng: 139, carAccessibility: 'brief_stop',
        bestTime: [], audienceAttributes: [], images: [],
      });

      const result = await new SupabaseSpotRepository(client()).update(spot);

      expect(result).toEqual({ id: 'spot-1' });
      expect(qb.update).toHaveBeenCalledWith(spot.toUpdateRecord());
      expect(qb.eq).toHaveBeenCalledWith('id', 'spot-1');
      expect(qb.single).toHaveBeenCalled();
    });

    it('update: DB の失敗 (行が無いときを含む) は「データベースの更新に失敗しました」', async () => {
      mockSupabaseResponse({ error: { message: 'no rows', code: 'PGRST116' } });
      const spot = Spot.forUpdate('missing', {
        title: '更新', description: null, rating: 5, lat: 35, lng: 139, carAccessibility: 'allowed',
        bestTime: [], audienceAttributes: [], images: [],
      });

      await expect(new SupabaseSpotRepository(client()).update(spot)).rejects.toThrow('データベースの更新に失敗しました');
    });

    it('delete: id で絞って消す。DB の失敗は「削除に失敗しました」', async () => {
      mockSupabaseResponse({ data: null, error: null });
      await new SupabaseSpotRepository(client()).delete('spot-1');
      expect(qb.delete).toHaveBeenCalled();
      expect(qb.eq).toHaveBeenCalledWith('id', 'spot-1');

      mockSupabaseResponse({ error: { message: 'DB error' } });
      await expect(new SupabaseSpotRepository(client()).delete('spot-1')).rejects.toThrow('削除に失敗しました');
    });

    it('findAll: created_at の古い順に読み、行をドメインのモデルに写す', async () => {
      const order = vi.fn().mockResolvedValue({ data: [ROW], error: null });
      const select = vi.fn().mockReturnValue({ order });
      setFromImplementation((table: string) => (table === 'spots' ? { select } : qb));

      const [spot] = await new SupabaseSpotRepository(client()).findAll();

      expect(select).toHaveBeenCalledWith('*');
      expect(order).toHaveBeenCalledWith('created_at', { ascending: true });
      expect(spot.id).toBe('spot-1');
      expect(spot.location.lat).toBe(35.6762);
      expect(spot.location.lng).toBe(139.7447);
      expect(spot.rating.value).toBe(8);
      expect(spot.bestTime.toNullable()).toEqual([10, 14]);
      expect(spot.audienceAttributes.toNullable()).toEqual(['主婦', '学生']);
      expect(spot.carAccessibility.value).toBe('allowed');
      expect(spot.images).toEqual(['https://r2.example.com/image1.jpg']);
      expect(spot.createdAt).toBe('2026-01-01T00:00:00Z');
      expect(spot.updatedAt).toBe('2026-01-02T00:00:00Z');
    });

    it('findAll: NULL の配列は空に写す。DB の失敗は投げる', async () => {
      const nullRow = { ...ROW, best_time: null, audience_attributes: null, images: null };
      setFromImplementation(() => ({ select: () => ({ order: () => Promise.resolve({ data: [nullRow], error: null }) }) }));
      const [spot] = await new SupabaseSpotRepository(client()).findAll();
      expect(spot.bestTime.toNullable()).toBeNull();
      expect(spot.audienceAttributes.toNullable()).toBeNull();
      expect(spot.images).toEqual([]);

      setFromImplementation(() => ({ select: () => ({ order: () => Promise.resolve({ data: null, error: { message: 'x' } }) }) }));
      await expect(new SupabaseSpotRepository(client()).findAll()).rejects.toThrow('Failed to fetch spots data.');
    });

    it('findAllForMap: ブラウザが前に投げていたのと同じ問い合わせ (全列、created_at の新しい順) で、行をそのまま返す', async () => {
      const rows = [ROW, { ...ROW, id: 'spot-0', audience_attributes: ['今は無い属性'] }];
      const order = vi.fn().mockResolvedValue({ data: rows, error: null });
      const select = vi.fn().mockReturnValue({ order });
      const from = vi.fn((table: string) => (table === 'spots' ? { select } : qb));
      setFromImplementation(from);

      const result = await new SupabaseSpotRepository(client()).findAllForMap();

      expect(from).toHaveBeenCalledWith('spots');
      expect(select).toHaveBeenCalledWith('*');
      expect(order).toHaveBeenCalledWith('created_at', { ascending: false });
      expect(result).toEqual(rows);
    });

    it('findAllForMap: 行が無いときは空、DB の失敗は投げる', async () => {
      setFromImplementation(() => ({ select: () => ({ order: () => Promise.resolve({ data: null, error: null }) }) }));
      expect(await new SupabaseSpotRepository(client()).findAllForMap()).toEqual([]);

      const dbError = { message: 'x', code: 'PGRST301' };
      setFromImplementation(() => ({ select: () => ({ order: () => Promise.resolve({ data: null, error: dbError }) }) }));
      const failed = await new SupabaseSpotRepository(client()).findAllForMap().catch((e: unknown) => e);
      expect(failed).toBeInstanceOf(Error);
      expect((failed as Error).message).toBe('Failed to fetch spots data.');
      // 元の誤りを cause に残す (GET /api/spots が code だけを記録に出す)
      expect((failed as Error & { cause?: unknown }).cause).toBe(dbError);
    });
  });

  describe('SupabaseApiKeyRepository', () => {
    it('insert: api_keys に列の名前で入れる。DB の失敗は「APIキーの作成に失敗しました」', async () => {
      mockSupabaseResponse({ data: null, error: null });
      await new SupabaseApiKeyRepository(client()).insert({ appName: 'App', keyHash: 'h'.repeat(64), keyPrefix: 'mssb_12345678' });
      expect(qb.insert).toHaveBeenCalledWith({ app_name: 'App', api_key_hash: 'h'.repeat(64), api_key_prefix: 'mssb_12345678' });

      mockSupabaseResponse({ error: { message: 'DB error' } });
      await expect(
        new SupabaseApiKeyRepository(client()).insert({ appName: 'App', keyHash: 'h', keyPrefix: 'p' }),
      ).rejects.toThrow('APIキーの作成に失敗しました');
    });

    it('findByHash: hash で 1 行を引いて写す。無いか失敗なら null', async () => {
      mockSupabaseResponse({ data: { id: 'k1', app_name: 'App', is_active: true } });
      expect(await new SupabaseApiKeyRepository(client()).findByHash('abc')).toEqual({ id: 'k1', appName: 'App', isActive: true });
      expect(qb.select).toHaveBeenCalledWith('id, app_name, is_active');
      expect(qb.eq).toHaveBeenCalledWith('api_key_hash', 'abc');

      mockSupabaseResponse({ data: null, error: { message: 'no rows' } });
      expect(await new SupabaseApiKeyRepository(client()).findByHash('abc')).toBeNull();
    });

    it('findAllWithTodayUsage: 新しい順の鍵に、今日 (UTC) の成功の数を足す', async () => {
      const keyOrder = vi.fn().mockResolvedValue({
        data: [{ id: 'key-1', app_name: 'App 1', api_key_hash: 'hash1', api_key_prefix: 'mssb_12345678', is_active: true, created_at: 'c', updated_at: 'u' }],
        error: null,
      });
      const statusEq = vi.fn().mockResolvedValue({ count: 3, error: null });
      const gte = vi.fn().mockReturnValue({ eq: statusEq });
      const keyEq = vi.fn().mockReturnValue({ gte });
      const logSelect = vi.fn().mockReturnValue({ eq: keyEq });
      setFromImplementation((table: string) =>
        table === 'api_keys' ? { select: () => ({ order: keyOrder }) } : { select: logSelect });

      const result = await new SupabaseApiKeyRepository(client()).findAllWithTodayUsage();

      expect(keyOrder).toHaveBeenCalledWith('created_at', { ascending: false });
      expect(logSelect).toHaveBeenCalledWith('*', { count: 'exact', head: true });
      expect(keyEq).toHaveBeenCalledWith('api_key_id', 'key-1');
      expect(gte.mock.calls[0][0]).toBe('accessed_at');
      expect(gte.mock.calls[0][1]).toMatch(/^\d{4}-\d{2}-\d{2}T00:00:00\.000Z$/);
      expect(statusEq).toHaveBeenCalledWith('response_status', 200);
      expect(result).toEqual([
        { id: 'key-1', appName: 'App 1', keyHash: 'hash1', keyPrefix: 'mssb_12345678', isActive: true, createdAt: 'c', updatedAt: 'u', todayAccessCount: 3 },
      ]);
    });

    it('updateActiveStatus: id で絞って is_active だけを替える。DB の失敗は「APIキーの更新に失敗しました」', async () => {
      mockSupabaseResponse({ data: null, error: null });
      await new SupabaseApiKeyRepository(client()).updateActiveStatus('key-id', false);
      expect(qb.update).toHaveBeenCalledWith({ is_active: false });
      expect(qb.eq).toHaveBeenCalledWith('id', 'key-id');

      mockSupabaseResponse({ error: { message: 'DB error' } });
      await expect(new SupabaseApiKeyRepository(client()).updateActiveStatus('key-id', true)).rejects.toThrow('APIキーの更新に失敗しました');
    });
  });

  describe('SupabaseApiAccessLogRepository', () => {
    it('countTodaySuccessful: 鍵ごとに、今日 (UTC) の 200 の数を数える', async () => {
      const statusEq = vi.fn().mockResolvedValue({ count: 7, error: null });
      const gte = vi.fn().mockReturnValue({ eq: statusEq });
      const keyEq = vi.fn().mockReturnValue({ gte });
      const select = vi.fn().mockReturnValue({ eq: keyEq });
      setFromImplementation(() => ({ select }));

      expect(await new SupabaseApiAccessLogRepository(client()).countTodaySuccessful('key-1')).toBe(7);
      expect(select).toHaveBeenCalledWith('*', { count: 'exact', head: true });
      expect(keyEq).toHaveBeenCalledWith('api_key_id', 'key-1');
      expect(gte.mock.calls[0][1]).toMatch(/^\d{4}-\d{2}-\d{2}T00:00:00\.000Z$/);
      expect(statusEq).toHaveBeenCalledWith('response_status', 200);
    });

    it('insert: 列の名前で記録する', async () => {
      mockSupabaseResponse({ data: null, error: null });
      await new SupabaseApiAccessLogRepository(client()).insert({ apiKeyId: 'key-1', responseStatus: 429, ipAddress: null });
      expect(qb.insert).toHaveBeenCalledWith({ api_key_id: 'key-1', response_status: 429, ip_address: null });
    });
  });
});
