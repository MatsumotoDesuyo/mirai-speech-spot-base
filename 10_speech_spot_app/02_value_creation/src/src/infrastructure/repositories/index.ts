/**
 * リポジトリの取り出し口 (#73)。Server Action と route は、リポジトリをここから受け取る。
 *
 * - DB の道具を替えるときは、このファイルの中 (と各リポジトリ) だけを替える。
 *   振る舞いのテストは、このモジュールをメモリの上の偽物に差し替えて動く (TestStrategy.md の「モック戦略」)。
 * - DB の client は、最初に使うときに作る (import の時には作らない)。build と health は DB に触れない。
 */
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { ISpotRepository } from '../../domain/repositories/ISpotRepository';
import type { IApiKeyRepository } from '../../domain/repositories/IApiKeyRepository';
import type { IApiAccessLogRepository } from '../../domain/repositories/IApiAccessLogRepository';
import { SupabaseSpotRepository } from './SupabaseSpotRepository';
import { SupabaseApiKeyRepository } from './SupabaseApiKeyRepository';
import { SupabaseApiAccessLogRepository } from './SupabaseApiAccessLogRepository';

let client: SupabaseClient | null = null;

// サーバーの側の client (ブラウザには配らない)。設定は前と同じ 2 つの値
function supabase(): SupabaseClient {
  if (!client) {
    client = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
    );
  }
  return client;
}

export function getSpotRepository(): ISpotRepository {
  return new SupabaseSpotRepository(supabase());
}

export function getApiKeyRepository(): IApiKeyRepository {
  return new SupabaseApiKeyRepository(supabase());
}

export function getApiAccessLogRepository(): IApiAccessLogRepository {
  return new SupabaseApiAccessLogRepository(supabase());
}
