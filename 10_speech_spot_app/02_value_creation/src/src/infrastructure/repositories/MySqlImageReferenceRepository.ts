/**
 * 画像の参照の読み (#123 の掃除)。spots の今の画像と、spot_history の写しの画像を読むだけで、DB には書かない。
 * spots と spot_history を書くのは MySqlSpotRepository (履歴を残す働き。`.claude/irreversible-paths` の DB の区画) で、このファイルは触れない。
 *
 * 読みの取引 (#123 のレビュー 1 回目の推奨 1):
 * - 次の取引の隔離の水準を REPEATABLE READ に決めてから `START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY` で始め、
 *   今の画像と履歴を、同じ時点の一致した写しで読む (サーバーの既定が READ COMMITTED でも)。
 * - 読む順は 今の画像 → 履歴。一致した写しでなくても (間に書かれても)、間に足された画像は消す直前の引き直しが拾い、
 *   間に外された画像は「指されている」に残る (消さない側に倒れる)。
 * - readAt は取引の前に読む。readAt と写しの始めの間に書かれた写しは、引き直し (readAt 以後の写し) が拾う。
 */
import type { Pool, PoolConnection, RowDataPacket } from 'mysql2/promise';
import {
  ImageReferenceReadError,
  type HistoryImageReference,
  type IImageReferenceRepository,
  type ImageReferenceSnapshot,
  type ImageReferencesSince,
} from '../../domain/repositories/IImageReferenceRepository';

const OPERATIONS = new Set(['INSERT', 'UPDATE', 'DELETE']);

const CURRENT_URLS_SQL = "SELECT j.url FROM spots, JSON_TABLE(spots.images, '$[*]' COLUMNS (url TEXT PATH '$')) AS j";
const HISTORY_SQL =
  'SELECT j.url, h.spot_id, h.created_at, h.operation FROM spot_history AS h, ' +
  "JSON_TABLE(h.snapshot, '$.images[*]' COLUMNS (url TEXT PATH '$')) AS j";

/** MySQL の DATETIME(6) の字 (UTC。pool は dateStrings) を ms にする */
function toMs(value: string): number {
  const ms = Date.parse(`${value.replace(' ', 'T')}Z`);
  if (Number.isNaN(ms)) throw new ImageReferenceReadError('履歴の時刻の形が違う');
  return ms;
}

export class MySqlImageReferenceRepository implements IImageReferenceRepository {
  constructor(private readonly pool: Pool) {}

  /** 1 つの読みの取引 (REPEATABLE READ の一致した写し) で fn を流す。読めなければ ImageReferenceReadError */
  private async inReadSnapshot<T>(message: string, fn: (connection: PoolConnection) => Promise<T>): Promise<T> {
    let connection: PoolConnection;
    try {
      connection = await this.pool.getConnection();
    } catch (err) {
      throw new ImageReferenceReadError(message, { cause: err });
    }
    try {
      await connection.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
      await connection.query('START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY');
      const result = await fn(connection);
      await connection.query('COMMIT');
      return result;
    } catch (err) {
      try {
        await connection.query('ROLLBACK');
      } catch {
        // 取り消しの失敗は、元の誤りを隠さない
      }
      if (err instanceof ImageReferenceReadError) throw err;
      throw new ImageReferenceReadError(message, { cause: err });
    } finally {
      connection.release();
    }
  }

  async readSnapshot(): Promise<ImageReferenceSnapshot> {
    let readAt: string;
    try {
      const [[clock]] = await this.pool.query<RowDataPacket[]>('SELECT UTC_TIMESTAMP(6) AS readAt');
      readAt = String(clock.readAt);
    } catch (err) {
      throw new ImageReferenceReadError('画像の参照を読めなかった', { cause: err });
    }
    return this.inReadSnapshot('画像の参照を読めなかった', async (connection) => {
      const [current] = await connection.query<RowDataPacket[]>(CURRENT_URLS_SQL);
      const [history] = await connection.query<RowDataPacket[]>(HISTORY_SQL);
      const historyRefs: HistoryImageReference[] = history.map((row) => {
        if (!OPERATIONS.has(row.operation)) throw new ImageReferenceReadError('履歴の操作の値が違う');
        return {
          url: String(row.url),
          spotId: String(row.spot_id),
          createdAtMs: toMs(String(row.created_at)),
          operation: row.operation,
        };
      });
      return { readAt, currentUrls: current.map((row) => String(row.url)), historyRefs };
    });
  }

  async readReferencesSince(since: string): Promise<ImageReferencesSince> {
    return this.inReadSnapshot('画像の参照を引き直せなかった', async (connection) => {
      const [current] = await connection.query<RowDataPacket[]>(CURRENT_URLS_SQL);
      const [history] = await connection.query<RowDataPacket[]>(`${HISTORY_SQL} WHERE h.created_at >= ?`, [since]);
      return { currentUrls: current.map((row) => String(row.url)), historyUrls: history.map((row) => String(row.url)) };
    });
  }
}
