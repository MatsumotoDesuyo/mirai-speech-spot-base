/**
 * 時刻の形の直し (#73)。DB は UTC の DATETIME(6) で持つ (接続ごとに time_zone を +00:00 にそろえる。pool.ts)。
 *
 * API (`/api/v1/spots`・`/api/spots`) と画面に返す時刻は、Supabase (Postgres) の時から同じ形にする:
 * `YYYY-MM-DDTHH:MM:SS[.小数]+00:00` (秒の小数は 6 桁まで、末尾の 0 は落とし、0 だけなら小数を付けない)。
 * Postgres の JSON の時刻の形と同じで、外のアプリが読む `created_at`・`updated_at` の形を変えない。
 */

const DB_DATETIME = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})(?:\.(\d{1,6}))?$/;

export class TimestampFormatError extends Error {
  readonly name = 'TimestampFormatError';
}

/** MySQL の DATETIME の字 (`YYYY-MM-DD HH:MM:SS[.ffffff]`、UTC) を、API の形にする */
export function toApiTimestamp(value: string): string {
  const m = DB_DATETIME.exec(value);
  if (!m) throw new TimestampFormatError('DB の時刻の形が違います');
  const fraction = (m[3] ?? '').replace(/0+$/, '');
  return `${m[1]}T${m[2]}${fraction ? `.${fraction}` : ''}+00:00`;
}

/** JS の時刻 (UTC) を、MySQL の DATETIME(6) と比べられる字にする (`YYYY-MM-DD HH:MM:SS.ffffff`) */
export function toDbDateTime(date: Date): string {
  const iso = date.toISOString(); // YYYY-MM-DDTHH:MM:SS.mmmZ
  return `${iso.slice(0, 10)} ${iso.slice(11, 23)}000`;
}

/** 今日 (UTC) の 0 時。1 日の利用の数え (R-RL-02) の境 */
export function startOfTodayUtc(now: Date = new Date()): Date {
  const start = new Date(now);
  start.setUTCHours(0, 0, 0, 0);
  return start;
}
