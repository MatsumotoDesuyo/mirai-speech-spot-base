/**
 * 画像の参照の読み (#123 の掃除)。spots の今の画像と、spot_history の写しの画像を読むだけで、DB には書かない。
 * spots と spot_history を書くのは MySqlSpotRepository (履歴を残す働き。`.claude/irreversible-paths` の DB の区画) で、このファイルは触れない。
 */
import type { Pool, RowDataPacket } from 'mysql2/promise';
import {
  ImageReferenceReadError,
  type HistoryImageReference,
  type IImageReferenceRepository,
  type ImageReferenceSnapshot,
} from '../../domain/repositories/IImageReferenceRepository';

const OPERATIONS = new Set(['INSERT', 'UPDATE', 'DELETE']);

/** MySQL の DATETIME(6) の字 (UTC。pool は dateStrings) を ms にする */
function toMs(value: string): number {
  const ms = Date.parse(`${value.replace(' ', 'T')}Z`);
  if (Number.isNaN(ms)) throw new ImageReferenceReadError('履歴の時刻の形が違う');
  return ms;
}

export class MySqlImageReferenceRepository implements IImageReferenceRepository {
  constructor(private readonly pool: Pool) {}

  async readSnapshot(): Promise<ImageReferenceSnapshot> {
    let connection;
    try {
      connection = await this.pool.getConnection();
    } catch (err) {
      throw new ImageReferenceReadError('画像の参照を読めなかった', { cause: err });
    }
    try {
      // 1 つの読みの取引で、spots と履歴を同じ時点の写しで読む (隔離の水準によらず、取引の初めの一致した写し)
      await connection.query('START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY');
      const [[clock]] = await connection.query<RowDataPacket[]>('SELECT UTC_TIMESTAMP(6) AS readAt');
      const [current] = await connection.query<RowDataPacket[]>(
        "SELECT j.url FROM spots, JSON_TABLE(spots.images, '$[*]' COLUMNS (url TEXT PATH '$')) AS j",
      );
      const [history] = await connection.query<RowDataPacket[]>(
        'SELECT j.url, h.created_at, h.operation FROM spot_history AS h, ' +
          "JSON_TABLE(h.snapshot, '$.images[*]' COLUMNS (url TEXT PATH '$')) AS j",
      );
      await connection.query('COMMIT');
      const historyRefs: HistoryImageReference[] = history.map((row) => {
        if (!OPERATIONS.has(row.operation)) throw new ImageReferenceReadError('履歴の操作の値が違う');
        return { url: String(row.url), createdAtMs: toMs(String(row.created_at)), operation: row.operation };
      });
      return {
        readAt: String(clock.readAt),
        currentUrls: current.map((row) => String(row.url)),
        historyRefs,
      };
    } catch (err) {
      try {
        await connection.query('ROLLBACK');
      } catch {
        // 取り消しの失敗は、元の誤りを隠さない
      }
      if (err instanceof ImageReferenceReadError) throw err;
      throw new ImageReferenceReadError('画像の参照を読めなかった', { cause: err });
    } finally {
      connection.release();
    }
  }

  async isReferencedSince(urls: readonly string[], since: string): Promise<boolean> {
    if (urls.length === 0) return false;
    const contains = urls.map(() => 'JSON_CONTAINS(images, JSON_QUOTE(?))').join(' OR ');
    const containsInHistory = urls
      .map(() => "JSON_CONTAINS(JSON_EXTRACT(snapshot, '$.images'), JSON_QUOTE(?))")
      .join(' OR ');
    try {
      const [[row]] = await this.pool.query<RowDataPacket[]>(
        `SELECT (EXISTS (SELECT 1 FROM spots WHERE ${contains})` +
          ` OR EXISTS (SELECT 1 FROM spot_history WHERE created_at >= ? AND (${containsInHistory}))) AS hit`,
        [...urls, since, ...urls],
      );
      return Number(row.hit) === 1;
    } catch (err) {
      throw new ImageReferenceReadError('画像の参照を引き直せなかった', { cause: err });
    }
  }
}
