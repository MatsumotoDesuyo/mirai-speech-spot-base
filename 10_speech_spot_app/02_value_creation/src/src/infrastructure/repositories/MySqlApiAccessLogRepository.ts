/** api_access_logs のリポジトリ (platform の MySQL。#73) */
import { randomUUID } from 'node:crypto';
import type { Pool, PoolConnection, RowDataPacket } from 'mysql2/promise';
import type { DailyLimitOutcome, IApiAccessLogRepository } from '../../domain/repositories/IApiAccessLogRepository';
import { describeError } from '../../lib/describeError';
import { startOfTodayUtc, toDbDateTime } from '../db/timestamps';
import { inTransaction } from '../db/transaction';

interface CountRow extends RowDataPacket {
  count: number;
}

/** R-RL-01・R-RL-02: 鍵ごとに、今日 (UTC の 0 時から) の成功 (200) の数 */
const COUNT_TODAY_SUCCESSFUL =
  'SELECT COUNT(*) AS count FROM api_access_logs WHERE api_key_id = ? AND accessed_at >= ? AND response_status = 200';

type LogRecord = { apiKeyId: string; responseStatus: number; ipAddress: string | null };

/** 記録を 1 行書く。前と同じく、記録の失敗で API の応答を変えない。理由はサーバーの記録にだけ残す (文言は出さない) */
async function insertLog(db: Pool | PoolConnection, data: LogRecord): Promise<void> {
  try {
    await db.execute('INSERT INTO api_access_logs (id, api_key_id, response_status, ip_address) VALUES (?, ?, ?, ?)', [
      randomUUID(),
      data.apiKeyId,
      data.responseStatus,
      data.ipAddress,
    ]);
  } catch (err) {
    console.error(`[api_access_logs] 利用の記録を書けなかった: ${describeError(err)}`);
  }
}

export class MySqlApiAccessLogRepository implements IApiAccessLogRepository {
  constructor(private readonly pool: Pool) {}

  /** R-RL-01・R-RL-02: 鍵ごとに、今日 (UTC の 0 時から) の成功 (200) の数 */
  async countTodaySuccessful(apiKeyId: string): Promise<number> {
    try {
      const [rows] = await this.pool.execute<CountRow[]>(COUNT_TODAY_SUCCESSFUL, [apiKeyId, toDbDateTime(startOfTodayUtc())]);
      return Number(rows[0]?.count ?? 0);
    } catch (err) {
      throw new Error('An internal error occurred.', { cause: err });
    }
  }

  async insert(data: LogRecord): Promise<void> {
    await insertLog(this.pool, data);
  }

  /**
   * R-RL-01・R-RL-02: 鍵の行を押さえて今日の成功を数え直し、上限の内なら 200 を、外なら 429 を記録する (#78)。
   *
   * - 同じ鍵の要求は、鍵の行の錠 (`FOR UPDATE`) で 1 本ずつに並ぶ。錠は COMMIT・ROLLBACK で外れる。
   *   DB の行の錠なので、プロセスをまたいで効く (deploy の入れ替えの間、コンテナが 2 つ並ぶときも)。
   * - transaction の最初の文を `FOR UPDATE` にする。REPEATABLE READ (MySQL 8.4 の既定) では、錠を取らない読み (下の数え) は、
   *   transaction の最初の錠を取らない読みの時の snapshot を読む。錠の前に錠を取らない読みを置くと、前に錠を持っていた者の
   *   記録が見えず、上限を超える (#78 の変異 M3)。READ COMMITTED では読みごとに新しい snapshot で、どちらでも正しい。
   * - api_access_logs を錠を取って読む文は無い (数えは錠を取らない読み)。INSERT の FK の照らしの S の錠は、自分が X を持つ鍵の行にかかる。
   *   錠を持ったまま、ほかの者の錠を待つことが無いので、輪にならない (#78 の計画)。
   * - 錠・数え・COMMIT の失敗は投げる (500)。記録の INSERT の失敗は、前と同じく応答を変えない (insertLog)。
   */
  async recordWithinDailyLimit(data: { apiKeyId: string; ipAddress: string | null; limit: number }): Promise<DailyLimitOutcome> {
    try {
      return await inTransaction(this.pool, async (connection) => {
        const [keys] = await connection.execute<RowDataPacket[]>('SELECT id FROM api_keys WHERE id = ? FOR UPDATE', [data.apiKeyId]);
        if (keys.length === 0) throw new Error('鍵の行が無い');
        const [rows] = await connection.execute<CountRow[]>(COUNT_TODAY_SUCCESSFUL, [
          data.apiKeyId,
          toDbDateTime(startOfTodayUtc()),
        ]);
        const outcome: DailyLimitOutcome = Number(rows[0]?.count ?? 0) < data.limit ? 'success' : 'rate_limited';
        await insertLog(connection, {
          apiKeyId: data.apiKeyId,
          responseStatus: outcome === 'success' ? 200 : 429,
          ipAddress: data.ipAddress,
        });
        return outcome;
      });
    } catch (err) {
      throw new Error('An internal error occurred.', { cause: err });
    }
  }
}
