/**
 * Sentry に送る数の抑え (src/lib/observability/reportLimiter.ts)。#88 の J4
 *
 * 同じ種類は 60 秒に 1 件まで、全体で 1 日 (UTC) に 50 件まで。
 */
import { describe, it, expect } from 'vitest';
import {
  createReportLimiterState,
  REPORT_DAILY_LIMIT,
  REPORT_INTERVAL_MS,
  takeReportSlot,
} from '@/lib/observability/reportLimiter';

const T0 = Date.UTC(2026, 11, 19, 10, 0, 0);

describe('takeReportSlot', () => {
  it('値は 60 秒と 50 件', () => {
    expect(REPORT_INTERVAL_MS).toBe(60_000);
    expect(REPORT_DAILY_LIMIT).toBe(50);
  });

  it('同じ種類の 2 件目は、60 秒の間隔の内なら送らず、60 秒後なら送る', () => {
    const state = createReportLimiterState();
    expect(takeReportSlot(state, 'spot-create', T0)).toBe('send');
    expect(takeReportSlot(state, 'spot-create', T0 + REPORT_INTERVAL_MS - 1)).toBe('interval');
    expect(takeReportSlot(state, 'spot-create', T0 + REPORT_INTERVAL_MS)).toBe('send');
  });

  it('違う種類は、間隔に関わらず送る', () => {
    const state = createReportLimiterState();
    expect(takeReportSlot(state, 'spot-create', T0)).toBe('send');
    expect(takeReportSlot(state, 'spots-list', T0 + 1)).toBe('send');
  });

  it('1 日の上限を超えた分は送らず、UTC の日が変われば数え直す', () => {
    const state = createReportLimiterState();
    for (let i = 0; i < REPORT_DAILY_LIMIT; i += 1) {
      expect(takeReportSlot(state, `kind-${i}`, T0 + i)).toBe('send');
    }
    expect(takeReportSlot(state, 'kind-over', T0 + 100)).toBe('daily-limit');
    const nextDay = Date.UTC(2026, 11, 20, 0, 0, 0);
    expect(takeReportSlot(state, 'kind-over', nextDay)).toBe('send');
  });

  it('送らなかった分は数えない (間隔の内の 2 件目は、1 日の数にも最後の時刻にも入らない)', () => {
    const state = createReportLimiterState();
    takeReportSlot(state, 'spot-create', T0);
    takeReportSlot(state, 'spot-create', T0 + 1000);
    expect(state.sentToday).toBe(1);
    expect(state.lastSentAt.get('spot-create')).toBe(T0);
  });

  it('key ごとの 1 日の上限を渡したら、その key はそれを超えず、ほかの key は全体の上限まで送れる', () => {
    const state = createReportLimiterState();
    for (let i = 0; i < 5; i += 1) {
      expect(takeReportSlot(state, 'spot-create:input', T0 + i * REPORT_INTERVAL_MS, 5)).toBe('send');
    }
    expect(takeReportSlot(state, 'spot-create:input', T0 + 5 * REPORT_INTERVAL_MS, 5)).toBe('daily-limit');
    // 同じ種類の、入力の誤りでない分は別に数える (間隔も、1 日の上限も)
    expect(takeReportSlot(state, 'spot-create', T0 + 1)).toBe('send');
    expect(state.sentToday).toBe(6);
    // UTC の日が変われば、key ごとの数も数え直す
    expect(takeReportSlot(state, 'spot-create:input', Date.UTC(2026, 11, 20, 0, 0, 0), 5)).toBe('send');
  });
});
