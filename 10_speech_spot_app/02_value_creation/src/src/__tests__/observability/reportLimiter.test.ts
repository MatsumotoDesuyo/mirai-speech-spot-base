/**
 * Sentry に送る数の抑え (src/lib/observability/reportLimiter.ts)。#88 の J4 と、レビュー 1 回目の必須 2
 *
 * 同じ数えの名は 60 秒に 1 件まで。1 日 (UTC) の上限は 2 つの枠で別々に数える:
 * 本物の想定外の誤り (main) は 50 件まで、外の者が起こせる誤り (external) は 10 件まで。
 */
import { describe, it, expect } from 'vitest';
import {
  createReportLimiterState,
  EXTERNAL_REPORT_DAILY_LIMIT,
  REPORT_DAILY_LIMIT,
  REPORT_INTERVAL_MS,
  takeReportSlot,
} from '@/lib/observability/reportLimiter';

const T0 = Date.UTC(2026, 11, 19, 10, 0, 0);
const NEXT_DAY = Date.UTC(2026, 11, 20, 0, 0, 0);

describe('takeReportSlot', () => {
  it('値は 60 秒と、main 50 件・external 10 件', () => {
    expect(REPORT_INTERVAL_MS).toBe(60_000);
    expect(REPORT_DAILY_LIMIT).toBe(50);
    expect(EXTERNAL_REPORT_DAILY_LIMIT).toBe(10);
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

  it('main の 1 日の上限を超えた分は送らず、UTC の日が変われば数え直す', () => {
    const state = createReportLimiterState();
    for (let i = 0; i < REPORT_DAILY_LIMIT; i += 1) {
      expect(takeReportSlot(state, `kind-${i}`, T0 + i)).toBe('send');
    }
    expect(takeReportSlot(state, 'kind-over', T0 + 100)).toBe('daily-limit');
    expect(takeReportSlot(state, 'kind-over', NEXT_DAY)).toBe('send');
  });

  it('送らなかった分は数えない (間隔の内の 2 件目は、1 日の数にも最後の時刻にも入らない)', () => {
    const state = createReportLimiterState();
    takeReportSlot(state, 'spot-create', T0);
    takeReportSlot(state, 'spot-create', T0 + 1000);
    expect(state.sentToday).toEqual({ main: 1, external: 0 });
    expect(state.lastSentAt.get('spot-create')).toBe(T0);
  });

  it('external の枠を使い切っても、main の枠は減らず、本物の想定外の誤りは送れる', () => {
    const state = createReportLimiterState();
    // 外の者が起こせる誤りを、間隔を空けて送り続ける
    for (let i = 0; i < 100; i += 1) {
      takeReportSlot(state, 'spot-create:input', T0 + i * REPORT_INTERVAL_MS, 'external');
      takeReportSlot(state, 'request-error', T0 + i * REPORT_INTERVAL_MS, 'external');
      takeReportSlot(state, 'auto-captured', T0 + i * REPORT_INTERVAL_MS, 'external');
    }
    expect(state.sentToday).toEqual({ main: 0, external: EXTERNAL_REPORT_DAILY_LIMIT });
    expect(takeReportSlot(state, 'request-error', T0 + 200 * REPORT_INTERVAL_MS, 'external')).toBe('daily-limit');
    // main の枠は満ちたまま (同じ種類の名でも、入力の数えの名とは間隔も別)
    for (let i = 0; i < REPORT_DAILY_LIMIT; i += 1) {
      expect(takeReportSlot(state, i === 0 ? 'spot-create' : `kind-${i}`, T0 + i)).toBe('send');
    }
    // UTC の日が変われば、external も数え直す
    expect(takeReportSlot(state, 'request-error', NEXT_DAY, 'external')).toBe('send');
  });
});
