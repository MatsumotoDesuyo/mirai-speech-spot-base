/** api_access_logs のリポジトリ (platform の MySQL。#73) */
import { randomUUID } from 'node:crypto';
import type { Pool, RowDataPacket } from 'mysql2/promise';
import type { IApiAccessLogRepository } from '../../domain/repositories/IApiAccessLogRepository';
import { describeError } from '../../lib/describeError';
import { startOfTodayUtc, toDbDateTime } from '../db/timestamps';

interface CountRow extends RowDataPacket {
  count: number;
}

export class MySqlApiAccessLogRepository implements IApiAccessLogRepository {
  constructor(private readonly pool: Pool) {}

  /** R-RL-01・R-RL-02: 鍵ごとに、今日 (UTC の 0 時から) の成功 (200) の数 */
  async countTodaySuccessful(apiKeyId: string): Promise<number> {
    try {
      const [rows] = await this.pool.execute<CountRow[]>(
        'SELECT COUNT(*) AS count FROM api_access_logs WHERE api_key_id = ? AND accessed_at >= ? AND response_status = 200',
        [apiKeyId, toDbDateTime(startOfTodayUtc())],
      );
      return Number(rows[0]?.count ?? 0);
    } catch (err) {
      throw new Error('An internal error occurred.', { cause: err });
    }
  }

  async insert(data: { apiKeyId: string; responseStatus: number; ipAddress: string | null }): Promise<void> {
    try {
      await this.pool.execute(
        'INSERT INTO api_access_logs (id, api_key_id, response_status, ip_address) VALUES (?, ?, ?, ?)',
        [randomUUID(), data.apiKeyId, data.responseStatus, data.ipAddress],
      );
    } catch (err) {
      // 前と同じく、記録の失敗で API の応答を変えない。理由はサーバーの記録にだけ残す (文言は出さない)
      console.error(`[api_access_logs] 利用の記録を書けなかった: ${describeError(err)}`);
    }
  }
}
