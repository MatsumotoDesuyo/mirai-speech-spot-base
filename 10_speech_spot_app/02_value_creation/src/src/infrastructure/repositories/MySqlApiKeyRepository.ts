/** api_keys のリポジトリ (platform の MySQL。#73) */
import { randomUUID } from 'node:crypto';
import type { Pool, RowDataPacket } from 'mysql2/promise';
import { ApiKeyLookupError } from '../../domain/repositories/IApiKeyRepository';
import type { IApiKeyRepository, ApiKeyWithUsage } from '../../domain/repositories/IApiKeyRepository';
import { startOfTodayUtc, toApiTimestamp, toDbDateTime } from '../db/timestamps';

/** UUID の形 (前の Postgres の uuid の列は、この形でない id を誤りにした) */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface KeyRow extends RowDataPacket {
  id: string;
  app_name: string;
  is_active: number;
}

interface KeyWithUsageRow extends KeyRow {
  api_key_hash: string;
  api_key_prefix: string;
  created_at: string;
  updated_at: string;
  today_access_count: number;
}

export class MySqlApiKeyRepository implements IApiKeyRepository {
  constructor(private readonly pool: Pool) {}

  async insert(data: { appName: string; keyHash: string; keyPrefix: string }): Promise<void> {
    try {
      await this.pool.execute('INSERT INTO api_keys (id, app_name, api_key_hash, api_key_prefix) VALUES (?, ?, ?, ?)', [
        randomUUID(),
        data.appName,
        data.keyHash,
        data.keyPrefix,
      ]);
    } catch (err) {
      throw new Error('APIキーの作成に失敗しました', { cause: err });
    }
  }

  async findByHash(keyHash: string): Promise<{ id: string; appName: string; isActive: boolean } | null> {
    try {
      const [rows] = await this.pool.execute<KeyRow[]>(
        'SELECT id, app_name, is_active FROM api_keys WHERE api_key_hash = ?',
        [keyHash],
      );
      const row = rows[0];
      return row ? { id: row.id, appName: row.app_name, isActive: row.is_active === 1 } : null;
    } catch (err) {
      // 照らせなかったことを、鍵が無いこと (null) にしない。外部 API は 401 にせず 500 にする (#119。前は null で 401 だった)
      throw new ApiKeyLookupError('An internal error occurred.', { cause: err });
    }
  }

  async findAllWithTodayUsage(): Promise<ApiKeyWithUsage[]> {
    let rows: KeyWithUsageRow[];
    try {
      [rows] = await this.pool.execute<KeyWithUsageRow[]>(
        `SELECT k.id, k.app_name, k.api_key_hash, k.api_key_prefix, k.is_active, k.created_at, k.updated_at,
                (SELECT COUNT(*) FROM api_access_logs l
                  WHERE l.api_key_id = k.id AND l.accessed_at >= ? AND l.response_status = 200) AS today_access_count
           FROM api_keys k
          ORDER BY k.created_at DESC`,
        [toDbDateTime(startOfTodayUtc())],
      );
    } catch (err) {
      throw new Error('APIキー一覧の取得に失敗しました', { cause: err });
    }
    return rows.map((row) => ({
      id: row.id,
      appName: row.app_name,
      keyHash: row.api_key_hash,
      keyPrefix: row.api_key_prefix,
      isActive: row.is_active === 1,
      createdAt: toApiTimestamp(row.created_at),
      updatedAt: toApiTimestamp(row.updated_at),
      todayAccessCount: Number(row.today_access_count),
    }));
  }

  async updateActiveStatus(keyId: string, isActive: boolean): Promise<void> {
    try {
      if (!UUID.test(keyId)) throw new Error('id の形が違う');
      // updated_at は列の ON UPDATE に加えて明示して進める (値の変わらない切り替えでも、前の trigger と同じく進める)
      await this.pool.execute('UPDATE api_keys SET is_active = ?, updated_at = CURRENT_TIMESTAMP(6) WHERE id = ?', [
        isActive,
        keyId.toLowerCase(),
      ]);
    } catch (err) {
      throw new Error('APIキーの更新に失敗しました', { cause: err });
    }
  }
}
