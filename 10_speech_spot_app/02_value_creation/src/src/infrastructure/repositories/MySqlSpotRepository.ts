/**
 * spots のリポジトリ (platform の MySQL。#73)。
 *
 * **この file は、削除の前の行を spot_history に残す働き (前は DB の trigger と関数 record_spot_history) を持つ。**
 * `.claude/irreversible-paths` の DB の区画に宣言してある (害の種類 T1。変えるのは MO の承認の形)。
 *
 * 履歴の残し方 (前の trigger と同じ結果にする):
 * - 作る: 行を入れた後に、同じ transaction で、入れた行 (前の NEW) の写しを 'INSERT' として残す。
 * - 変える: 行を SELECT … FOR UPDATE で押さえ、変える前の行 (前の OLD) の写しを 'UPDATE' として残してから変える。
 * - 消す: 同じく、消す前の行 (前の OLD) の写しを 'DELETE' として残してから消す。
 * - どこかで落ちたら ROLLBACK し、spots と履歴の片方だけが残ることは無い。
 * - 前の trigger は、DB への全ての書き込み (手の SQL を含む) で動いた。今は、このリポジトリを通る書き込みだけ。
 *   手で spots を変えるときは、同じ transaction で履歴も書く (DatabaseSchema.md)。
 *
 * updated_at は、列の ON UPDATE CURRENT_TIMESTAMP(6) に加えて、UPDATE 文で明示して進める
 * (ON UPDATE は値の変わらない UPDATE では動かない。前の trigger は毎回進めた)。
 */
import { randomUUID } from 'node:crypto';
import type { Pool, PoolConnection, RowDataPacket } from 'mysql2/promise';
import { Spot } from '../../domain/models/spot/Spot';
import { Rating } from '../../domain/models/spot/Rating';
import { Location } from '../../domain/models/spot/Location';
import { CarAccessibility } from '../../domain/models/spot/CarAccessibility';
import { BestTime } from '../../domain/models/spot/BestTime';
import { AudienceAttributes } from '../../domain/models/spot/AudienceAttributes';
import type { ISpotRepository, SpotListItem } from '../../domain/repositories/ISpotRepository';
import { inTransaction } from '../db/transaction';
import { toApiTimestamp } from '../db/timestamps';

/** 読む列 (列を名指す。表に列を足しても、地図の API に黙って出ない) */
const SPOT_COLUMNS =
  'id, title, description, rating, best_time, lat, lng, audience_attributes, car_accessibility, images, created_at, updated_at';

/** UUID の形 (前の Postgres の uuid の列は、この形でない id を誤りにした) */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface SpotRow extends RowDataPacket {
  id: string;
  title: string;
  description: string | null;
  rating: number;
  best_time: number[] | null;
  lat: number;
  lng: number;
  audience_attributes: string[] | null;
  car_accessibility: SpotListItem['car_accessibility'];
  images: string[];
  created_at: string;
  updated_at: string;
}

/** DB の行を、API と履歴の写しの形 (前の Postgres の行の JSON と同じ形) にする */
function toListItem(row: SpotRow): SpotListItem {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    rating: row.rating,
    best_time: row.best_time,
    lat: row.lat,
    lng: row.lng,
    audience_attributes: row.audience_attributes,
    car_accessibility: row.car_accessibility,
    images: row.images ?? [],
    created_at: toApiTimestamp(row.created_at),
    updated_at: toApiTimestamp(row.updated_at),
  };
}

const jsonOrNull = (value: unknown): string | null => (value === null || value === undefined ? null : JSON.stringify(value));

/** Spot.toInsertRecord() / toUpdateRecord() の、DB に保存する列の形 */
interface SpotRecord {
  title: string;
  description: string | null;
  rating: number;
  lat: number;
  lng: number;
  car_accessibility: string;
  best_time: number[] | null;
  audience_attributes: string[] | null;
  images: string[];
}

export class MySqlSpotRepository implements ISpotRepository {
  constructor(private readonly pool: Pool) {}

  async insert(spot: Spot): Promise<{ id: string }> {
    const id = randomUUID();
    const record = spot.toInsertRecord() as unknown as SpotRecord;
    try {
      await inTransaction(this.pool, async (connection) => {
        await connection.execute(
          `INSERT INTO spots (id, title, description, rating, best_time, lat, lng, audience_attributes, car_accessibility, images)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            id,
            record.title,
            record.description,
            record.rating,
            jsonOrNull(record.best_time),
            record.lat,
            record.lng,
            jsonOrNull(record.audience_attributes),
            record.car_accessibility,
            JSON.stringify(record.images),
          ],
        );
        const inserted = await this.lockRow(connection, id);
        if (!inserted) throw new Error('入れた行が読めない');
        await this.writeHistory(connection, inserted, 'INSERT');
      });
    } catch (err) {
      throw new Error('データベースへの保存に失敗しました', { cause: err });
    }
    return { id };
  }

  async update(spot: Spot): Promise<{ id: string }> {
    const id = spot.id.toLowerCase();
    const record = spot.toUpdateRecord() as unknown as SpotRecord; // updated_at は送らず、DB の時計で進める
    try {
      if (!UUID.test(id)) throw new Error('id の形が違う');
      await inTransaction(this.pool, async (connection) => {
        const before = await this.lockRow(connection, id);
        if (!before) throw new Error('行が無い');
        await this.writeHistory(connection, before, 'UPDATE');
        await connection.execute(
          `UPDATE spots
             SET title = ?, description = ?, rating = ?, best_time = ?, lat = ?, lng = ?,
                 audience_attributes = ?, car_accessibility = ?, images = ?, updated_at = CURRENT_TIMESTAMP(6)
           WHERE id = ?`,
          [
            record.title,
            record.description,
            record.rating,
            jsonOrNull(record.best_time),
            record.lat,
            record.lng,
            jsonOrNull(record.audience_attributes),
            record.car_accessibility,
            JSON.stringify(record.images),
            id,
          ],
        );
      });
    } catch (err) {
      throw new Error('データベースの更新に失敗しました', { cause: err });
    }
    return { id };
  }

  async delete(spotId: string): Promise<boolean> {
    const id = spotId.toLowerCase();
    try {
      if (!UUID.test(id)) throw new Error('id の形が違う');
      return await inTransaction(this.pool, async (connection) => {
        const before = await this.lockRow(connection, id);
        if (!before) return false; // 無い id は、何も変えずに false (呼び手が「見つからない」として拒む。#107)
        await this.writeHistory(connection, before, 'DELETE');
        await connection.execute('DELETE FROM spots WHERE id = ?', [id]);
        return true;
      });
    } catch (err) {
      throw new Error('削除に失敗しました', { cause: err });
    }
  }

  async findAll(): Promise<Spot[]> {
    let rows: SpotRow[];
    try {
      [rows] = await this.pool.query<SpotRow[]>(`SELECT ${SPOT_COLUMNS} FROM spots ORDER BY created_at ASC`);
    } catch (err) {
      throw new Error('Failed to fetch spots data.', { cause: err });
    }
    return rows.map((row) => {
      const item = toListItem(row);
      return Spot.reconstruct({
        id: item.id,
        title: item.title,
        description: item.description,
        rating: Rating.create(item.rating),
        location: Location.create(item.lat, item.lng),
        carAccessibility: CarAccessibility.create(item.car_accessibility),
        bestTime: item.best_time ? BestTime.create(item.best_time) : BestTime.empty(),
        audienceAttributes: item.audience_attributes
          ? AudienceAttributes.create(item.audience_attributes)
          : AudienceAttributes.empty(),
        images: item.images,
        createdAt: item.created_at,
        updatedAt: item.updated_at,
      });
    });
  }

  /** 地図の頁のための一覧 (UC-BM-05)。全列を、created_at の新しい順に、DB の列名のまま返す (保存の検査は通さない) */
  async findAllForMap(): Promise<SpotListItem[]> {
    try {
      const [rows] = await this.pool.query<SpotRow[]>(`SELECT ${SPOT_COLUMNS} FROM spots ORDER BY created_at DESC`);
      return rows.map(toListItem);
    } catch (err) {
      throw new Error('Failed to fetch spots data.', { cause: err });
    }
  }

  /** transaction の中で 1 行を押さえて読む (無ければ null) */
  private async lockRow(connection: PoolConnection, id: string): Promise<SpotListItem | null> {
    const [rows] = await connection.execute<SpotRow[]>(`SELECT ${SPOT_COLUMNS} FROM spots WHERE id = ? FOR UPDATE`, [id]);
    return rows[0] ? toListItem(rows[0]) : null;
  }

  /**
   * 行の写しを spot_history に残す (前の trigger の働き)。
   * MySQL 8.4 は JSON の字を読むとき、17 桁の小数を 1 ulp ずらして保存することがある (#77)。
   * 写しの小数 (lat・lng) は、double のまま JSON_SET で入れ直し、行と同じ値にする。
   */
  private async writeHistory(
    connection: PoolConnection,
    snapshot: SpotListItem,
    operation: 'INSERT' | 'UPDATE' | 'DELETE',
  ): Promise<void> {
    await connection.execute(
      'INSERT INTO spot_history (id, spot_id, snapshot, operation) ' +
        "VALUES (?, ?, JSON_SET(CAST(? AS JSON), '$.lat', CAST(? AS DOUBLE), '$.lng', CAST(? AS DOUBLE)), ?)",
      [randomUUID(), snapshot.id, JSON.stringify(snapshot), snapshot.lat, snapshot.lng, operation],
    );
  }
}
