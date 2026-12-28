/**
 * リポジトリの取り出し口 (src/infrastructure/repositories/index.ts) と、DB の pool (src/infrastructure/db/pool.ts) のテスト (#73)
 *
 * 振る舞いのテストは、この取り出し口を偽物に差し替えて動くので、取り出し口の本物はここで留める:
 * - import の時には DB の pool を作らない (build と health は DB に触れない)
 * - 4 つの口が、それぞれ正しいリポジトリを返す (画像の参照の読みは #123)
 * - pool は、DB の接続の 5 つの環境変数の値で、最初の 1 回だけ作る (本数 5)
 * - pool.ts のモジュールが 2 つあっても、pool はプロセスに 1 つ (Next の build は Route Handler と Server Action の組で、
 *   モジュールを別々に持つ。組ごとに pool ができると、接続が 10 本まで開く。#77 のレビュー 1 回目の必須 1)
 * - 接続ごとの初めに、照合順序と時刻帯をそろえる問い合わせを流す。失敗したら、その接続を壊す
 */
import { describe, it, expect, vi } from 'vitest';
import { MySqlSpotRepository } from '@/infrastructure/repositories/MySqlSpotRepository';
import { MySqlApiKeyRepository } from '@/infrastructure/repositories/MySqlApiKeyRepository';
import { MySqlApiAccessLogRepository } from '@/infrastructure/repositories/MySqlApiAccessLogRepository';
import { MySqlImageReferenceRepository } from '@/infrastructure/repositories/MySqlImageReferenceRepository';

const { createPool, fakePool, connectionHandlers } = vi.hoisted(() => {
  const connectionHandlers: Array<(c: unknown) => void> = [];
  const fakePool = {
    pool: {
      on: vi.fn((event: string, handler: (c: unknown) => void) => {
        if (event === 'connection') connectionHandlers.push(handler);
      }),
    },
    query: vi.fn(() => Promise.resolve([[], []])),
    execute: vi.fn(() => Promise.resolve([[], []])),
  };
  return { createPool: vi.fn(() => fakePool), fakePool, connectionHandlers };
});

vi.mock('mysql2/promise', () => ({ default: { createPool }, createPool }));

vi.stubEnv('DB_HOST', 'entry-test-db');
vi.stubEnv('DB_PORT', '3306');
vi.stubEnv('DB_USER', 'entry-test-user');
vi.stubEnv('DB_PASSWORD', 'entry-test-password');
vi.stubEnv('DB_NAME', 'entry_test');

const entry = await import('@/infrastructure/repositories');

describe('リポジトリの取り出し口', () => {
  it('import の時には DB の pool を作らない', () => {
    expect(createPool).not.toHaveBeenCalled();
  });

  it('4 つの口が、それぞれのリポジトリを返す', () => {
    expect(entry.getSpotRepository()).toBeInstanceOf(MySqlSpotRepository);
    expect(entry.getApiKeyRepository()).toBeInstanceOf(MySqlApiKeyRepository);
    expect(entry.getApiAccessLogRepository()).toBeInstanceOf(MySqlApiAccessLogRepository);
    expect(entry.getImageReferenceRepository()).toBeInstanceOf(MySqlImageReferenceRepository);
  });

  it('pool は DB の接続の 5 つの値で、最初の 1 回だけ作る (本数 5)', () => {
    entry.getSpotRepository();
    entry.getApiKeyRepository();
    entry.getApiAccessLogRepository();
    entry.getImageReferenceRepository();

    expect(createPool).toHaveBeenCalledTimes(1);
    expect(createPool).toHaveBeenCalledWith(
      expect.objectContaining({
        host: 'entry-test-db',
        port: 3306,
        user: 'entry-test-user',
        password: 'entry-test-password',
        database: 'entry_test',
        connectionLimit: 5,
      }),
    );
  });

  it('接続ごとの初めに、照合順序と時刻帯をそろえる。失敗したら、その接続を壊す', () => {
    expect(connectionHandlers).toHaveLength(1);
    const ok = { query: vi.fn((_sql: string, cb: (e: unknown) => void) => cb(null)), destroy: vi.fn() };
    const ng = { query: vi.fn((_sql: string, cb: (e: unknown) => void) => cb(new Error('x'))), destroy: vi.fn() };

    connectionHandlers[0](ok);
    connectionHandlers[0](ng);

    expect(ok.query).toHaveBeenCalledWith(
      "SET NAMES utf8mb4 COLLATE utf8mb4_0900_bin, time_zone = '+00:00'",
      expect.any(Function),
    );
    expect(ok.destroy).not.toHaveBeenCalled();
    expect(ng.destroy).toHaveBeenCalledTimes(1);
  });

  it('リポジトリは、その pool で spots を読む (列を名指す)', async () => {
    await entry.getSpotRepository().findAllForMap();

    const sql = String((fakePool.query.mock.calls as unknown[][])[0]?.[0]);
    expect(sql).toContain('FROM spots');
    expect(sql).not.toContain('*');
  });

  // モジュールを読み直すので、最後に置く
  it('pool.ts のモジュールが 2 つあっても (Next の build の組ごと)、pool はプロセスに 1 つ', async () => {
    const first = (await import('@/infrastructure/db/pool')).getPool();
    vi.resetModules();
    const another = await import('@/infrastructure/db/pool');

    expect(another.getPool()).toBe(first);
    expect(createPool).toHaveBeenCalledTimes(1);
  });
});
