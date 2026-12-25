/**
 * リポジトリの取り出し口 (#73)。Server Action と route は、リポジトリをここから受け取る。
 *
 * - DB は platform の MySQL (#73 の PR-C で Supabase から入れ替えた)。接続の pool は src/infrastructure/db/pool.ts。
 * - DB の道具を替えるときは、このファイルの中 (と各リポジトリ) だけを替える。
 *   振る舞いのテストは、このモジュールをメモリの上の偽物に差し替えて動く (TestStrategy.md の「モック戦略」)。
 * - DB の pool は、最初に使うときに作る (import の時には作らない)。build と health は DB に触れない。
 */
import type { ISpotRepository } from '../../domain/repositories/ISpotRepository';
import type { IApiKeyRepository } from '../../domain/repositories/IApiKeyRepository';
import type { IApiAccessLogRepository } from '../../domain/repositories/IApiAccessLogRepository';
import type { IImageReferenceRepository } from '../../domain/repositories/IImageReferenceRepository';
import { getPool } from '../db/pool';
import { MySqlSpotRepository } from './MySqlSpotRepository';
import { MySqlApiKeyRepository } from './MySqlApiKeyRepository';
import { MySqlApiAccessLogRepository } from './MySqlApiAccessLogRepository';
import { MySqlImageReferenceRepository } from './MySqlImageReferenceRepository';

export function getSpotRepository(): ISpotRepository {
  return new MySqlSpotRepository(getPool());
}

export function getApiKeyRepository(): IApiKeyRepository {
  return new MySqlApiKeyRepository(getPool());
}

export function getApiAccessLogRepository(): IApiAccessLogRepository {
  return new MySqlApiAccessLogRepository(getPool());
}

/** 画像の参照の読み (#123 の掃除。読むだけ) */
export function getImageReferenceRepository(): IImageReferenceRepository {
  return new MySqlImageReferenceRepository(getPool());
}
