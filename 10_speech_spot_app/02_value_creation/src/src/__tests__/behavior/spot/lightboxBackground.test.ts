/**
 * 振る舞いテスト: 画像の拡大表示 (Lightbox) の背景のタップの判定
 *
 * 仕様根拠:
 *   - SpotDetail の「画像の全画面表示（Lightbox）」(✕ボタン、ESCキー、背景のタップで閉じる。#58)
 *
 * 部品 ImageLightbox が、クリックの座標と画像の要素の矩形から、閉じるかを決める純粋な関数を留める。
 * テストの環境は node (DOM は無い)。部品の配線 (クリックがこの関数に届くこと、ESC の行き先、
 * カルーセルの scroll の listener) は、ここでは確かめられない (本物のブラウザで確かめた。#57・#58・#59 の PR の本文)。
 */
import { describe, it, expect } from 'vitest';
import { containedImageRect, isLightboxBackgroundTap, type Rect } from '@/lib/lightboxBackground';

/** 縦長の画面 (390×844) いっぱいの箱 */
const PORTRAIT_SCREEN: Rect = { left: 0, top: 0, width: 390, height: 844 };
/** 横長の画面 (1280×720) いっぱいの箱 */
const LANDSCAPE_SCREEN: Rect = { left: 0, top: 0, width: 1280, height: 720 };

function tap(overrides: Partial<Parameters<typeof isLightboxBackgroundTap>[0]>) {
  return isLightboxBackgroundTap({
    x: 0,
    y: 0,
    imageBox: PORTRAIT_SCREEN,
    naturalWidth: 1600,
    naturalHeight: 1200,
    scale: 1,
    onButton: false,
    ...overrides,
  });
}

describe('containedImageRect', () => {
  it('VD-LB-01: 横長の画像を縦長の箱に収めると、幅いっぱいで上下の真ん中に置かれる', () => {
    // 1600×1200 を 390×844 に: 倍率 390/1600 = 0.24375 → 390×292.5、上の帯は (844 - 292.5) / 2 = 275.75
    expect(containedImageRect(PORTRAIT_SCREEN, 1600, 1200)).toEqual({
      left: 0,
      top: 275.75,
      width: 390,
      height: 292.5,
    });
  });

  it('VD-LB-02: 縦長の画像を横長の箱に収めると、高さいっぱいで左右の真ん中に置かれる。箱の位置もずらす', () => {
    // 600×900 を 1280×720 に: 倍率 720/900 = 0.8 → 480×720、左の帯は (1280 - 480) / 2 = 400
    expect(containedImageRect({ left: 10, top: 20, width: 1280, height: 720 }, 600, 900)).toEqual({
      left: 410,
      top: 20,
      width: 480,
      height: 720,
    });
  });

  it('VD-LB-03: 画像の元の大きさか箱の大きさが 0 なら、見えている矩形は無い', () => {
    expect(containedImageRect(PORTRAIT_SCREEN, 0, 0)).toBeNull();
    expect(containedImageRect(PORTRAIT_SCREEN, 1600, 0)).toBeNull();
    expect(containedImageRect({ left: 0, top: 0, width: 0, height: 0 }, 1600, 1200)).toBeNull();
  });
});

describe('isLightboxBackgroundTap', () => {
  it('VD-LB-04: 縦長の画面の横長の画像で、上下の帯の上は背景 (閉じる)、画像の上は背景でない', () => {
    expect(tap({ x: 195, y: 100 })).toBe(true);
    expect(tap({ x: 195, y: 422 })).toBe(false);
    expect(tap({ x: 195, y: 800 })).toBe(true);
  });

  it('VD-LB-05: 横長の画面の縦長の画像で、左右の帯の上は背景 (閉じる)、画像の上は背景でない', () => {
    const portraitImage = { imageBox: LANDSCAPE_SCREEN, naturalWidth: 600, naturalHeight: 900 };
    expect(tap({ ...portraitImage, x: 100, y: 360 })).toBe(true);
    expect(tap({ ...portraitImage, x: 640, y: 360 })).toBe(false);
    expect(tap({ ...portraitImage, x: 1200, y: 360 })).toBe(true);
  });

  it('VD-LB-06: 画像の境の上は画像の上とみなし、境のすぐ外は背景', () => {
    // 見えている画像は top 275.75 〜 bottom 568.25
    expect(tap({ x: 195, y: 275.75 })).toBe(false);
    expect(tap({ x: 195, y: 568.25 })).toBe(false);
    expect(tap({ x: 195, y: 275.7 })).toBe(true);
    expect(tap({ x: 195, y: 568.3 })).toBe(true);
  });

  it('VD-LB-07: 拡大中 (倍率が 1 でない) は、帯の上でも閉じない', () => {
    expect(tap({ x: 195, y: 100, scale: 2 })).toBe(false);
    expect(tap({ x: 195, y: 100, scale: 1.05 })).toBe(false);
  });

  it('VD-LB-08: ボタン (✕・前後) の上は、帯の上でも閉じない (ボタンが自分で処理する)', () => {
    expect(tap({ x: 370, y: 30, onButton: true })).toBe(false);
  });

  it('VD-LB-09: 画像が見えていないとき (読み込む前・要素が無い) は、全面を背景とみなす', () => {
    expect(tap({ x: 195, y: 422, naturalWidth: 0, naturalHeight: 0 })).toBe(true);
    expect(tap({ x: 195, y: 422, imageBox: null })).toBe(true);
  });

  it('VD-LB-10: 箱と同じ縦横比の画像は帯が無く、箱の中はどこも画像の上', () => {
    const square = { imageBox: { left: 0, top: 0, width: 500, height: 500 }, naturalWidth: 1000, naturalHeight: 1000 };
    expect(tap({ ...square, x: 0, y: 0 })).toBe(false);
    expect(tap({ ...square, x: 250, y: 250 })).toBe(false);
    expect(tap({ ...square, x: 500, y: 500 })).toBe(false);
  });
});
