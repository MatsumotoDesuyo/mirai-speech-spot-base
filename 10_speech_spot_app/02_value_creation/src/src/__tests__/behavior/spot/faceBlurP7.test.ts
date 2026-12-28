/**
 * 振る舞いテスト: P7 のぼかし (顔をぼかす範囲の塗り方)
 *
 * 仕様根拠:
 *   - Rule: SpotValidation (R-SV-11)
 *   - ImageManagement の「顔のぼかし」
 *   - MO の決め (#23 の 7955210309): P7 = 楕円の強いぼかし、縁をなじませる。
 *     σ = 範囲の短辺 × 0.22 (2px 以上)、範囲を 1.15 倍 (角丸は 1.12 倍) に広げ、中心から 88% までを完全にぼかす。
 *
 * P7 はモデルに頼らない純な関数 (後で手でぼかすモードでも使う。#23 の G)。画素は ImageData と同じ RGBA の並び。
 */
import { describe, it, expect } from 'vitest';
import {
  applyP7,
  gaussBoxSizes,
  gaussianBlurRgba,
  p7MaskAlpha,
  p7Sigma,
  P7_PARAMS,
  type BlurRegion,
} from '@/lib/faceBlur/p7';
import { applyP7Reference, gaussianBlurRgbaReference } from '../../helpers/p7Reference';

/** w×h の RGBA。色は fn(x, y) → [r, g, b]、alpha は 200 (変わらないことを見るため 255 にしない) */
function makeImage(w: number, h: number, fn: (x: number, y: number) => [number, number, number]): Uint8ClampedArray {
  const px = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const [r, g, b] = fn(x, y);
      const i = (y * w + x) * 4;
      px[i] = r;
      px[i + 1] = g;
      px[i + 2] = b;
      px[i + 3] = 200;
    }
  }
  return px;
}

/** 1px ごとの白黒の市松 (細かい模様。ぼかすと平均の 127.5 に寄る) */
const checker = (x: number, y: number): [number, number, number] => ((x + y) % 2 === 0 ? [0, 0, 0] : [255, 255, 255]);
/** 乱れの決まった模様 (同じ入力で同じ出力を見るため) */
const noise = (x: number, y: number): [number, number, number] => [
  (x * 37 + y * 11) % 256,
  (x * 5 + y * 71) % 256,
  (x * 13 + y * 29) % 256,
];

const face = (x0: number, y0: number, x1: number, y1: number): BlurRegion => ({ x0, y0, x1, y1, shape: 'ellipse' });

describe('R-SV-11: P7 のぼかし (モデルに頼らない純な関数)', () => {
  describe('値 (MO の決め)', () => {
    it('σ は範囲の短辺 × 0.22、ただし 2px 以上', () => {
      expect(P7_PARAMS.sigmaPerShortSide).toBe(0.22);
      expect(p7Sigma(face(0, 0, 200, 100))).toBeCloseTo(22, 6);
      expect(p7Sigma(face(0, 0, 50, 300))).toBeCloseTo(11, 6);
      expect(p7Sigma(face(0, 0, 5, 5))).toBe(2);
    });

    it('顔は 1.15 倍の楕円、角丸は 1.12 倍の超楕円 (p = 8)、中心から 88% までを完全にぼかす', () => {
      expect(P7_PARAMS.ellipse).toEqual({ exponent: 2, grow: 1.15 });
      expect(P7_PARAMS.roundedRect).toEqual({ exponent: 8, grow: 1.12 });
      expect(P7_PARAMS.core).toBe(0.88);
    });
  });

  describe('範囲の形 (なじませ)', () => {
    // 100×100 の箱、中心 (50, 50)。広げた楕円の半径は 57.5
    const r = face(0, 0, 100, 100);
    const at = (d: number) => p7MaskAlpha(50 + d * 57.5, 50, r); // 中心から横に、広げた半径の d 倍の所

    it('中心から 88% までは 1 (完全にぼかす)、広げた縁 (100%) から外は 0、その間はなめらかに下がる', () => {
      expect(at(0)).toBe(1);
      expect(at(0.5)).toBe(1);
      expect(at(0.88)).toBe(1);
      expect(at(0.94)).toBeCloseTo(0.5, 6); // smoothstep の真ん中
      expect(at(1)).toBe(0);
      expect(at(1.2)).toBe(0);
      const band = [0.89, 0.9, 0.92, 0.95, 0.97, 0.99].map(at);
      for (let i = 1; i < band.length; i++) expect(band[i]).toBeLessThan(band[i - 1]);
      for (const a of band) {
        expect(a).toBeGreaterThan(0);
        expect(a).toBeLessThan(1);
      }
    });

    it('顔 (楕円) は箱の角をぼかさないが、角丸は箱の角の近くまでぼかす', () => {
      const corner = { x: 97, y: 97 }; // 箱の角の近く
      expect(p7MaskAlpha(corner.x, corner.y, face(0, 0, 100, 100))).toBe(0);
      expect(p7MaskAlpha(corner.x, corner.y, { x0: 0, y0: 0, x1: 100, y1: 100, shape: 'roundedRect' })).toBeGreaterThan(
        0,
      );
    });
  });

  describe('ぼかしの強さ (σ の大きいときは、ガウスを 3 回の箱ぼかしで近づける)', () => {
    it('箱ぼかしに替えるのは σ が 10 以上のとき (小さい σ は箱の幅の丸めの誤りが大きいので、ガウスの重みで直に畳む)', () => {
      expect(P7_PARAMS.boxBlurMinSigma).toBe(10);
    });

    it.each([10, 11, 22, 66, 150])('σ = %s の 3 つの箱の幅は、分散の和が σ² の 5% の内', (sigma) => {
      const sizes = gaussBoxSizes(sigma);
      expect(sizes).toHaveLength(3);
      for (const w of sizes) expect(w % 2).toBe(1); // 中心のある奇数の幅
      const variance = sizes.reduce((s, w) => s + (w * w - 1) / 12, 0);
      expect(Math.abs(variance - sigma * sigma) / (sigma * sigma)).toBeLessThan(0.05);
    });

    it.each([2, 6, 9.9, 10, 11, 22])(
      '1 点の明かりは、縦横とも σ = %s の広がりのぼけになる (2 次の積率で σ の 5% の内。色の 3 つとも)',
      (sigma) => {
        // 8 bit の画素では、σ の大きいぼけの頂が 0 に丸まるので、ぼかしの芯 (小数の RGBA) で見る
        const N = Math.ceil(sigma * 12) | 1;
        const c = (N - 1) / 2;
        const buf = new Float32Array(N * N * 4);
        for (let k = 0; k < 3; k++) buf[(c * N + c) * 4 + k] = 1;
        buf[(c * N + c) * 4 + 3] = 0.5;
        gaussianBlurRgba(buf, N, N, sigma);
        for (let k = 0; k < 3; k++) {
          let sum = 0,
            mx = 0,
            my = 0;
          for (let y = 0; y < N; y++)
            for (let x = 0; x < N; x++) {
              const v = buf[(y * N + x) * 4 + k];
              sum += v;
              mx += v * (x - c) ** 2;
              my += v * (y - c) ** 2;
            }
          expect(sum).toBeCloseTo(1, 4); // 明るさの総量は保つ
          expect(Math.abs(Math.sqrt(mx / sum) - sigma) / sigma).toBeLessThan(0.05);
          expect(Math.abs(Math.sqrt(my / sum) - sigma) / sigma).toBeLessThan(0.05);
        }
        expect(buf[(c * N + c) * 4 + 3]).toBe(0.5); // alpha はぼかさない
      },
    );
  });

  describe('画素への当て方', () => {
    it('範囲の芯の細かい模様は消える (市松が平均の色に寄る)', () => {
      const W = 120,
        H = 120;
      const px = makeImage(W, H, checker);
      applyP7(px, W, H, [face(20, 20, 100, 100)]);
      for (const [x, y] of [
        [60, 60],
        [50, 60],
        [60, 70],
        [45, 45],
      ]) {
        const i = (y * W + x) * 4;
        for (let c = 0; c < 3; c++) expect(Math.abs(px[i + c] - 127.5)).toBeLessThan(6);
      }
    });

    it('縁の帯の画素は、元の色とぼけた色の間になる (なじませ)', () => {
      const W = 160,
        H = 160;
      const before = makeImage(W, H, checker);
      const px = before.slice();
      const r = face(30, 30, 130, 130); // 中心 (80, 80)、広げた半径 57.5
      applyP7(px, W, H, [r]);
      // 中心から横に、広げた半径の 0.94 倍の所 (割合 0.5 の辺り)
      const x = Math.floor(80 + 0.94 * 57.5),
        y = 80;
      const a = p7MaskAlpha(x + 0.5, y + 0.5, r);
      expect(a).toBeGreaterThan(0.3);
      expect(a).toBeLessThan(0.7);
      const i = (y * W + x) * 4;
      const orig = before[i];
      expect(Math.abs(px[i] - orig)).toBeGreaterThan(20); // 元のままではない
      expect(Math.abs(px[i] - 127.5)).toBeGreaterThan(20); // ぼけ切ってもいない
    });

    it('広げた範囲の外の画素は、1 つも変わらない', () => {
      const W = 160,
        H = 120;
      const before = makeImage(W, H, noise);
      const px = before.slice();
      const r = face(40, 30, 100, 90);
      applyP7(px, W, H, [r]);
      let changedInside = 0;
      for (let y = 0; y < H; y++)
        for (let x = 0; x < W; x++) {
          const i = (y * W + x) * 4;
          const same = px[i] === before[i] && px[i + 1] === before[i + 1] && px[i + 2] === before[i + 2];
          if (p7MaskAlpha(x + 0.5, y + 0.5, r) === 0) expect(same).toBe(true);
          else if (!same) changedInside++;
        }
      expect(changedInside).toBeGreaterThan(1000); // 中はぼけた
    });

    it('alpha (透明) の値は変えない', () => {
      const W = 80,
        H = 80;
      const px = makeImage(W, H, noise);
      applyP7(px, W, H, [face(10, 10, 70, 70)]);
      for (let i = 3; i < px.length; i += 4) expect(px[i]).toBe(200);
    });

    it('画像の端にかかる範囲も、画像の中だけを塗る (誤りを投げない)', () => {
      const W = 64,
        H = 48;
      const px = makeImage(W, H, checker);
      expect(() => applyP7(px, W, H, [face(-30, -20, 30, 25), face(40, 30, 90, 80)])).not.toThrow();
      expect(px.length).toBe(W * H * 4);
      const corner = 0; // (0, 0) は 1 つめの範囲の芯の中
      expect(Math.abs(px[corner] - 127.5)).toBeLessThan(40);
    });

    it('左の端・上の端をまたぐ範囲は、前の行の右の端や、画像の外 (前の並び) に書かない', () => {
      const W = 60,
        H = 50;
      const before = makeImage(W, H, noise);
      const px = before.slice();
      const r = face(-25, 10, 15, 40); // 左の端をまたぐ (広げた範囲は x < 0 まで)
      const top = face(20, -20, 50, 10); // 上の端をまたぐ
      applyP7(px, W, H, [r, top]);
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          const inside = p7MaskAlpha(x + 0.5, y + 0.5, r) > 0 || p7MaskAlpha(x + 0.5, y + 0.5, top) > 0;
          if (inside) continue;
          const i = (y * W + x) * 4;
          expect([px[i], px[i + 1], px[i + 2]]).toEqual([before[i], before[i + 1], before[i + 2]]);
        }
      }
    });

    it('大きさの無い範囲・数でない範囲・画像の外の範囲は、何もしない', () => {
      const W = 50,
        H = 40;
      const before = makeImage(W, H, noise);
      const px = before.slice();
      applyP7(px, W, H, [
        face(10, 10, 10, 30),
        face(Number.NaN, 0, 20, 20),
        face(200, 200, 260, 260),
        { x0: 5, y0: 5, x1: 3, y1: 30, shape: 'ellipse' },
      ]);
      expect(px).toEqual(before);
    });

    it('範囲が無ければ、何も変えない', () => {
      const before = makeImage(30, 30, noise);
      const px = before.slice();
      applyP7(px, 30, 30, []);
      expect(px).toEqual(before);
    });

    it('同じ入力からは、同じ出力になる', () => {
      const a = makeImage(100, 90, noise);
      const b = a.slice();
      const regions = [face(10, 10, 60, 70), { x0: 50, y0: 40, x1: 95, y1: 70, shape: 'roundedRect' as const }];
      applyP7(a, 100, 90, regions);
      applyP7(b, 100, 90, regions);
      expect(a).toEqual(b);
    });
  });
  describe('速くした実装 (#23 の PR-3) は、前の実装と 1 画素も違わない', () => {
    /** 決まった乱れ (同じ種から同じ並び) */
    function rng(seed: number) {
      let x = seed >>> 0;
      return () => {
        x = (x * 1664525 + 1013904223) >>> 0;
        return x / 4294967296;
      };
    }
    function randomImage(w: number, h: number, seed: number): Uint8ClampedArray {
      const r = rng(seed);
      const px = new Uint8ClampedArray(w * h * 4);
      for (let i = 0; i < px.length; i++) px[i] = Math.floor(r() * 256);
      return px;
    }
    const cases: [string, number, number, BlurRegion[]][] = [
      ['小さい顔 (σ = 2、重みで畳む道)', 97, 83, [face(40, 30, 52, 44)]],
      ['中くらいの顔 (σ < 10)', 160, 120, [face(50, 30, 90, 75)]],
      ['大きい顔 (σ ≥ 10、箱ぼかしの道)', 320, 240, [face(60, 40, 220, 200)]],
      ['画像の全体 (σ が大きい)', 320, 240, [face(0, 0, 320, 240)]],
      ['左・上・右・下の端をまたぐ', 200, 150, [face(-30, -20, 40, 50), face(170, 110, 240, 190)]],
      [
        '重なる範囲と角丸',
        240,
        180,
        [face(30, 30, 130, 130), { x0: 90, y0: 60, x1: 200, y1: 110, shape: 'roundedRect' }],
      ],
      [
        '縦長・横長の画像',
        61,
        300,
        [face(5, 100, 55, 160), { x0: -10, y0: 250, x1: 70, y1: 330, shape: 'roundedRect' }],
      ],
      ['手で囲む大きな範囲を 2 つ', 480, 360, [face(10, 20, 470, 200), face(100, 150, 400, 350)]],
    ];
    it.each(cases)(
      'applyP7: %s',
      (_name, w, h, regions) => {
        const a = randomImage(w, h, w * 31 + h);
        const b = a.slice();
        applyP7(a, w, h, regions);
        applyP7Reference(b, w, h, regions);
        let firstDiff = -1;
        for (let i = 0; i < a.length && firstDiff < 0; i++) if (a[i] !== b[i]) firstDiff = i;
        expect(firstDiff).toBe(-1);
      },
      60_000,
    ); // 前の実装は大きな範囲で遅い (速くする理由)

    it.each([0.6, 2, 6.5, 9.99, 10, 23.7, 80])('gaussianBlurRgba (小数の値): σ = %s で、すべての値が同じ', (sigma) => {
      const w = 73,
        h = 59;
      const r = rng(Math.round(sigma * 100));
      const a = new Float32Array(w * h * 4);
      for (let i = 0; i < a.length; i++) a[i] = r() * 255;
      const b = a.slice();
      gaussianBlurRgba(a, w, h, sigma);
      gaussianBlurRgbaReference(b, w, h, sigma);
      for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) throw new Error(`index ${i}: ${a[i]} !== ${b[i]}`);
    });
  });
});
