/**
 * 時刻の形の直し (src/infrastructure/db/timestamps.ts) のテスト (#73)
 * API と画面に返す時刻は、Supabase (Postgres) の時と同じ形 (`YYYY-MM-DDTHH:MM:SS[.小数]+00:00`) にする。
 */
import { describe, it, expect } from 'vitest';
import { toApiTimestamp, toDbDateTime, startOfTodayUtc, TimestampFormatError } from '@/infrastructure/db/timestamps';

describe('toApiTimestamp', () => {
  it('秒の小数は 6 桁まで、末尾の 0 は落とす (Postgres の JSON の時刻の形)', () => {
    expect(toApiTimestamp('2026-04-05 10:20:30.123456')).toBe('2026-04-05T10:20:30.123456+00:00');
    expect(toApiTimestamp('2026-04-05 10:20:30.120000')).toBe('2026-04-05T10:20:30.12+00:00');
    expect(toApiTimestamp('2026-04-05 10:20:30.100000')).toBe('2026-04-05T10:20:30.1+00:00');
  });

  it('小数が 0 だけか無いときは、小数を付けない', () => {
    expect(toApiTimestamp('2026-04-05 10:20:00.000000')).toBe('2026-04-05T10:20:00+00:00');
    expect(toApiTimestamp('2026-04-05 10:20:00')).toBe('2026-04-05T10:20:00+00:00');
  });

  it('JS の Date で読める (UTC として)', () => {
    expect(new Date(toApiTimestamp('2026-04-05 10:20:30.123456')).toISOString()).toBe('2026-04-05T10:20:30.123Z');
  });

  it('DB の DATETIME の形でなければ止める', () => {
    for (const value of ['', '2026-04-05T10:20:30', '2026-04-05 10:20:30+00:00', '2026-04-05 10:20:30.1234567']) {
      expect(() => toApiTimestamp(value)).toThrow(TimestampFormatError);
    }
  });
});

describe('toDbDateTime と startOfTodayUtc', () => {
  it('JS の時刻を、DATETIME(6) と比べられる字にする (UTC)', () => {
    expect(toDbDateTime(new Date('2026-04-05T10:20:30.123Z'))).toBe('2026-04-05 10:20:30.123000');
  });

  it('今日の 0 時は UTC で数える (R-RL-02)', () => {
    expect(toDbDateTime(startOfTodayUtc(new Date('2026-04-05T23:59:59.999Z')))).toBe('2026-04-05 00:00:00.000000');
    expect(toDbDateTime(startOfTodayUtc(new Date('2026-04-06T00:00:00.000Z')))).toBe('2026-04-06 00:00:00.000000');
  });
});
