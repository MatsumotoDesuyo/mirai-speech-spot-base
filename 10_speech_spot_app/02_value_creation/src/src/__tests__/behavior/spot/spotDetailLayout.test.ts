/**
 * 振る舞いテスト: マーカーを押したとき・共有 URL で開いたときに、地図を、詳しい表示で隠れない所の中央へ寄せる (#44)
 *
 * 仕様根拠:
 *   - MapView の「操作」(ピンを押す・共有 URL で開くと、そのスポットへ縮尺 16 で約 1.5 秒の flyTo で動き、
 *     ピンの先が、詳しい表示に覆われていない所の中央に来る。動きを減らす設定では跳ぶ)
 *   - SpotDetail の「表示形式」(下からのシートは画面の 70% の高さ)
 *
 * 部品 MapView と SpotDetailSheet が使う純粋な関数と値 (src/lib/spotDetailLayout.ts) を留める。テストの環境は node (DOM は無い)。
 * 部品の配線 (押した時・共有 URL で開いた時に、ピンの先が見える所の中央に来ること、動きを減らす設定で跳ぶこと、
 * 位置の調整の画面がずれないこと) は、本物のブラウザで確かめた (#44 の PR の本文)。
 */
import { describe, it, expect } from 'vitest';
import {
  DETAIL_SHEET_HEIGHT_VH,
  SPOT_FOCUS_DURATION_MS,
  SPOT_FOCUS_ZOOM,
  detailCover,
  detailPadding,
  spotFocusOptions,
} from '@/lib/spotDetailLayout';

describe('MV-FC: 地図を、詳しい表示で隠れない所の中央へ寄せる (#44)', () => {
  it('MV-FC-01: 下からのシートの高さは画面の 70%。寄せの縮尺と時間は #44 の前の動きのまま (縮尺 16、1.5 秒)', () => {
    expect(DETAIL_SHEET_HEIGHT_VH).toBe(70);
    expect(SPOT_FOCUS_ZOOM).toBe(16);
    expect(SPOT_FOCUS_DURATION_MS).toBe(1500);
  });

  it('MV-FC-02: 下からのシートは、画面の高さの 70% を下の辺で覆う', () => {
    expect(detailCover(844)).toEqual({ side: 'bottom', size: 590.8 });
    expect(detailCover(800)).toEqual({ side: 'bottom', size: 560 });
    expect(detailCover(0)).toEqual({ side: 'bottom', size: 0 });
  });

  it('MV-FC-03: 覆う所を、下の辺だけの padding にする (ほかの辺は 0)', () => {
    expect(detailPadding({ width: 390, height: 844 }, detailCover(844))).toEqual({ top: 0, bottom: 590.8, left: 0, right: 0 });
    expect(detailPadding({ width: 1280, height: 800 }, detailCover(800))).toEqual({ top: 0, bottom: 560, left: 0, right: 0 });
  });

  it('MV-FC-04: padding の値は 0 から地図の箱の高さまでに頭打ちにする (数でない値は 0)', () => {
    // 覆う所が箱より大きい (地図の箱が画面より低いとき)
    expect(detailPadding({ width: 390, height: 300 }, { side: 'bottom', size: 590.8 }).bottom).toBe(300);
    // ちょうど箱の高さ
    expect(detailPadding({ width: 390, height: 300 }, { side: 'bottom', size: 300 }).bottom).toBe(300);
    // 負
    expect(detailPadding({ width: 390, height: 844 }, { side: 'bottom', size: -10 }).bottom).toBe(0);
    // 数でない値
    expect(detailPadding({ width: 390, height: 844 }, { side: 'bottom', size: Number.NaN }).bottom).toBe(0);
    expect(detailPadding({ width: 390, height: 844 }, { side: 'bottom', size: Number.POSITIVE_INFINITY }).bottom).toBe(0);
    expect(detailPadding({ width: 390, height: Number.NaN }, { side: 'bottom', size: 100 }).bottom).toBe(0);
    expect(detailPadding({ width: 390, height: -5 }, { side: 'bottom', size: 100 }).bottom).toBe(0);
  });

  it('MV-FC-05: flyTo の中身: center は [経度, 緯度] の順、縮尺 16、1.5 秒、padding はその回だけ (retainPadding: false)', () => {
    const padding = { top: 0, bottom: 590.8, left: 0, right: 0 };
    const o = spotFocusOptions({ lat: 35.6, lng: 139.7 }, padding);
    expect(o).toEqual({ center: [139.7, 35.6], zoom: 16, duration: 1500, padding, retainPadding: false });
  });

  it('MV-FC-06: offset と essential は渡さない (動きを減らす設定で jumpTo になると offset は捨てられ、essential は設定を無視させるため)', () => {
    const o = spotFocusOptions({ lat: 35.6, lng: 139.7 }, { top: 0, bottom: 100, left: 0, right: 0 });
    expect(Object.keys(o).sort()).toEqual(['center', 'duration', 'padding', 'retainPadding', 'zoom']);
    expect('offset' in o).toBe(false);
    expect('essential' in o).toBe(false);
  });
});
