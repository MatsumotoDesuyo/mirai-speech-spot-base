/**
 * リポジトリの取り出し口 (src/infrastructure/repositories/index.ts) のテスト (#73)
 *
 * 振る舞いのテストは、この取り出し口を偽物に差し替えて動くので、取り出し口の本物はここで留める:
 * - import の時には DB の client を作らない (build と health は DB に触れない)
 * - 3 つの口が、それぞれ正しいリポジトリを返す
 * - client は、決めた 2 つの環境変数の値で、最初の 1 回だけ作る
 * DB を MySQL に替えるとき (#73 の PR-C) は、同じ 3 つを MySQL の pool で留め直す。
 */
import { describe, it, expect, vi } from 'vitest';
import { SupabaseSpotRepository } from '@/infrastructure/repositories/SupabaseSpotRepository';
import { SupabaseApiKeyRepository } from '@/infrastructure/repositories/SupabaseApiKeyRepository';
import { SupabaseApiAccessLogRepository } from '@/infrastructure/repositories/SupabaseApiAccessLogRepository';

const { createClient, fakeClient } = vi.hoisted(() => {
  const order = vi.fn(() => Promise.resolve({ data: [], error: null }));
  const select = vi.fn(() => ({ order }));
  const fakeClient = { from: vi.fn(() => ({ select })) };
  return { createClient: vi.fn(() => fakeClient), fakeClient };
});

vi.mock('@supabase/supabase-js', () => ({ createClient }));

vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://entry-test.supabase.example');
vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'entry-test-anon-key');

const entry = await import('@/infrastructure/repositories');

describe('リポジトリの取り出し口', () => {
  it('import の時には DB の client を作らない', () => {
    expect(createClient).not.toHaveBeenCalled();
  });

  it('3 つの口が、それぞれのリポジトリを返す', () => {
    expect(entry.getSpotRepository()).toBeInstanceOf(SupabaseSpotRepository);
    expect(entry.getApiKeyRepository()).toBeInstanceOf(SupabaseApiKeyRepository);
    expect(entry.getApiAccessLogRepository()).toBeInstanceOf(SupabaseApiAccessLogRepository);
  });

  it('client は NEXT_PUBLIC_SUPABASE_URL と NEXT_PUBLIC_SUPABASE_ANON_KEY の値で、最初の 1 回だけ作る', () => {
    entry.getSpotRepository();
    entry.getApiKeyRepository();
    entry.getApiAccessLogRepository();

    expect(createClient).toHaveBeenCalledTimes(1);
    expect(createClient).toHaveBeenCalledWith('https://entry-test.supabase.example', 'entry-test-anon-key');
  });

  it('リポジトリは、その client で spots を読む', async () => {
    await entry.getSpotRepository().findAllForMap();

    expect(fakeClient.from).toHaveBeenCalledWith('spots');
  });
});
