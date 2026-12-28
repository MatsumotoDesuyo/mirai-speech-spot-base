/**
 * P7 のぼかし (R-SV-11。#23)。モデルに頼らない純な関数 (後で手でぼかすモードでも使う。#23 の G)。
 *
 * MO の決め (#23 の 7955210309): 楕円の強いぼかしで、縁をなじませる。見本 (P7) と同じ値:
 * - σ = 範囲の短辺 × 0.22 (2px 以上)
 * - 範囲を 1.15 倍 (角丸は 1.12 倍) に広げ、中心から 88% までは完全にぼかし、外側は smoothstep でなじませる
 * - 顔は楕円 (指数 2)、角丸は超楕円 (指数 8)
 * - ぼかしの元は、広げた範囲の外側 3σ まで含めて取る (縁の色が混ざるため)。複数の範囲は順に当てる
 * ガウスは、σ が 10 以上なら 3 回の箱ぼかしで近づける (σ が大きくても 1 画素あたりの手間が一定)。
 * σ が小さいときは箱の幅の丸めの誤りが大きいので、ガウスの重みで直に畳む。
 * 画素は ImageData と同じ RGBA の並び。alpha は変えない。Canvas の filter は使わない (Safari は設定の旗の後ろにしか無い)。
 */

export type BlurShape = 'ellipse' | 'roundedRect';

/** ぼかす範囲 (画素の座標。x1・y1 は端を含まない)。形は顔なら楕円 */
export interface BlurRegion {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  shape: BlurShape;
}

export const P7_PARAMS = {
  sigmaPerShortSide: 0.22,
  minSigma: 2,
  core: 0.88,
  ellipse: { exponent: 2, grow: 1.15 },
  roundedRect: { exponent: 8, grow: 1.12 },
  /** この σ 以上は 3 回の箱ぼかし、未満はガウスの重みで直に畳む */
  boxBlurMinSigma: 10,
  /** ぼかしの元に含める外側の幅 (σ の倍) */
  padSigmas: 3,
} as const;

function isUsable(r: BlurRegion): boolean {
  return [r.x0, r.y0, r.x1, r.y1].every(Number.isFinite) && r.x1 > r.x0 && r.y1 > r.y0;
}

/** その範囲の σ (短辺 × 0.22、2px 以上) */
export function p7Sigma(r: BlurRegion): number {
  const shortSide = Math.min(r.x1 - r.x0, r.y1 - r.y0);
  return Math.max(P7_PARAMS.minSigma, shortSide * P7_PARAMS.sigmaPerShortSide);
}

function shapeOf(r: BlurRegion) {
  return r.shape === 'roundedRect' ? P7_PARAMS.roundedRect : P7_PARAMS.ellipse;
}

/**
 * 点 (px, py) をぼかす割合 (0〜1)。範囲を広げた楕円 (超楕円) の中心からの距離 d で決まる:
 * d <= 0.88 は 1、d >= 1 は 0、その間は smoothstep で下がる。画素 (x, y) を見るときは、その中心 (x + 0.5, y + 0.5) を渡す
 */
export function p7MaskAlpha(px: number, py: number, r: BlurRegion): number {
  const { exponent, grow } = shapeOf(r);
  const cx = (r.x0 + r.x1) / 2;
  const cy = (r.y0 + r.y1) / 2;
  const rx = ((r.x1 - r.x0) / 2) * grow;
  const ry = ((r.y1 - r.y0) / 2) * grow;
  const nx = Math.abs((px - cx) / rx);
  const ny = Math.abs((py - cy) / ry);
  const d = Math.pow(Math.pow(nx, exponent) + Math.pow(ny, exponent), 1 / exponent);
  const t = Math.min(1, Math.max(0, (d - P7_PARAMS.core) / (1 - P7_PARAMS.core)));
  return 1 - t * t * (3 - 2 * t);
}

/** ガウス σ を 3 回の箱ぼかしで近づけるときの、3 つの箱の幅 (奇数)。Kovesi の方法 */
export function gaussBoxSizes(sigma: number): number[] {
  const n = 3;
  const wIdeal = Math.sqrt((12 * sigma * sigma) / n + 1);
  let wl = Math.floor(wIdeal);
  if (wl % 2 === 0) wl--;
  const wu = wl + 2;
  const m = Math.round((12 * sigma * sigma - n * wl * wl - 4 * n * wl - 3 * n) / (-4 * wl - 4));
  return Array.from({ length: n }, (_, i) => (i < m ? wl : wu));
}

// ぼかしの回り方 (#23 の PR-3 で速くした。手でぼかす大きな範囲のため)。
// 前の実装 (1 本の並びごとに、端を延ばす添字の丸めを 1 つずつ関数で呼んでいた) と、足す順と式は同じにしてあり、
// 出力は 1 画素も変わらない (テスト src/__tests__/behavior/spot/faceBlurP7.test.ts が、前の実装の写しと突き合わせる)。
// - 端の外は端の値を延ばす (添字を 0〜len-1 に丸める)。
// - 縦の向きは、行ごとに進み、列ごとの足しの値を並べて持つ (飛び飛びの読みをしない)。列ごとの足す順は前と同じ。

const clampIndex = (i: number, len: number) => (i < 0 ? 0 : i > len - 1 ? len - 1 : i);

/** 横の箱ぼかし (半径 r。色の 3 つ)。行ごと・色ごとに、前の boxLine と同じ順で足す */
function boxHorizontal(src: Float32Array, dst: Float32Array, width: number, height: number, r: number): void {
  const inv = 1 / (2 * r + 1);
  for (let y = 0; y < height; y++) {
    for (let c = 0; c < 3; c++) {
      const base = y * width * 4 + c;
      let acc = 0;
      for (let i = -r - 1; i < r; i++) acc += src[base + clampIndex(i, width) * 4];
      for (let x = 0; x < width; x++) {
        acc += src[base + clampIndex(x + r, width) * 4] - src[base + clampIndex(x - r - 1, width) * 4];
        dst[base + x * 4] = acc * inv;
      }
    }
  }
}

/** 縦の箱ぼかし (半径 r。色の 3 つ)。行ごとに進み、列ごと・色ごとの足しの値を acc (幅 × 3) に持つ */
function boxVertical(
  src: Float32Array,
  dst: Float32Array,
  width: number,
  height: number,
  r: number,
  acc: Float64Array,
): void {
  const inv = 1 / (2 * r + 1);
  const rowStride = width * 4;
  acc.fill(0);
  for (let i = -r - 1; i < r; i++) {
    const row = clampIndex(i, height) * rowStride;
    for (let x = 0; x < width; x++) {
      const s = row + x * 4,
        a = x * 3;
      acc[a] += src[s];
      acc[a + 1] += src[s + 1];
      acc[a + 2] += src[s + 2];
    }
  }
  for (let y = 0; y < height; y++) {
    const ra = clampIndex(y + r, height) * rowStride;
    const rb = clampIndex(y - r - 1, height) * rowStride;
    const out = y * rowStride;
    for (let x = 0; x < width; x++) {
      const k = x * 4,
        a = x * 3;
      acc[a] += src[ra + k] - src[rb + k];
      dst[out + k] = acc[a] * inv;
      acc[a + 1] += src[ra + k + 1] - src[rb + k + 1];
      dst[out + k + 1] = acc[a + 1] * inv;
      acc[a + 2] += src[ra + k + 2] - src[rb + k + 2];
      dst[out + k + 2] = acc[a + 2] * inv;
    }
  }
}

/** 横のガウスの重みの畳み込み (色の 3 つ)。前の kernelLine と同じ順で足す */
function kernelHorizontal(
  src: Float32Array,
  dst: Float32Array,
  width: number,
  height: number,
  kernel: Float32Array,
): void {
  const r = (kernel.length - 1) / 2;
  for (let y = 0; y < height; y++) {
    for (let c = 0; c < 3; c++) {
      const base = y * width * 4 + c;
      for (let x = 0; x < width; x++) {
        let acc = 0;
        for (let k = -r; k <= r; k++) acc += kernel[k + r] * src[base + clampIndex(x + k, width) * 4];
        dst[base + x * 4] = acc;
      }
    }
  }
}

/** 縦のガウスの重みの畳み込み (色の 3 つ)。行ごとに、重みの順 (k の小さい方から) で、列ごとの足しの値を acc に持つ */
function kernelVertical(
  src: Float32Array,
  dst: Float32Array,
  width: number,
  height: number,
  kernel: Float32Array,
  acc: Float64Array,
): void {
  const r = (kernel.length - 1) / 2;
  const rowStride = width * 4;
  for (let y = 0; y < height; y++) {
    acc.fill(0);
    for (let k = -r; k <= r; k++) {
      const w = kernel[k + r];
      const row = clampIndex(y + k, height) * rowStride;
      for (let x = 0; x < width; x++) {
        const s = row + x * 4,
          a = x * 3;
        acc[a] += w * src[s];
        acc[a + 1] += w * src[s + 1];
        acc[a + 2] += w * src[s + 2];
      }
    }
    const out = y * rowStride;
    for (let x = 0; x < width; x++) {
      const k = out + x * 4,
        a = x * 3;
      dst[k] = acc[a];
      dst[k + 1] = acc[a + 1];
      dst[k + 2] = acc[a + 2];
    }
  }
}

function gaussKernel(sigma: number): Float32Array {
  const r = Math.max(1, Math.ceil(3 * sigma));
  const k = new Float32Array(2 * r + 1);
  let sum = 0;
  for (let i = -r; i <= r; i++) {
    k[i + r] = Math.exp(-(i * i) / (2 * sigma * sigma));
    sum += k[i + r];
  }
  for (let i = 0; i < k.length; i++) k[i] /= sum;
  return k;
}

/**
 * 小数の RGBA の並び (幅 width、高さ height) の色の 3 つを、ガウス σ でぼかす (その場で書き換える。alpha はそのまま)。
 * 端の外は端の値を延ばす
 */
export function gaussianBlurRgba(buf: Float32Array, width: number, height: number, sigma: number): void {
  const tmp = new Float32Array(buf.length);
  const acc = new Float64Array(width * 3);
  if (sigma >= P7_PARAMS.boxBlurMinSigma) {
    for (const size of gaussBoxSizes(sigma)) {
      const r = (size - 1) / 2;
      boxHorizontal(buf, tmp, width, height, r);
      boxVertical(tmp, buf, width, height, r, acc);
    }
  } else {
    const kernel = gaussKernel(sigma);
    kernelHorizontal(buf, tmp, width, height, kernel);
    kernelVertical(tmp, buf, width, height, kernel, acc);
  }
}

/**
 * 画素 (RGBA、幅 width、高さ height) の上の各範囲に P7 を当てる (その場で書き換える)。
 * 大きさの無い範囲・数でない範囲・画像の外の範囲は飛ばす。画像の端にかかる範囲は、画像の中だけを塗る
 */
export function applyP7(
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
  regions: readonly BlurRegion[],
): void {
  for (const r of regions) {
    if (!isUsable(r)) continue;
    const { grow } = shapeOf(r);
    const sigma = p7Sigma(r);
    const cx = (r.x0 + r.x1) / 2;
    const cy = (r.y0 + r.y1) / 2;
    const rx = ((r.x1 - r.x0) / 2) * grow;
    const ry = ((r.y1 - r.y0) / 2) * grow;
    // 塗る所 (広げた範囲の外接の箱)
    const ex0 = Math.max(0, Math.floor(cx - rx));
    const ey0 = Math.max(0, Math.floor(cy - ry));
    const ex1 = Math.min(width, Math.ceil(cx + rx));
    const ey1 = Math.min(height, Math.ceil(cy + ry));
    if (ex1 <= ex0 || ey1 <= ey0) continue;
    // ぼかしの元 (外側 3σ まで)
    const pad = Math.ceil(P7_PARAMS.padSigmas * sigma) + 2;
    const px0 = Math.max(0, ex0 - pad);
    const py0 = Math.max(0, ey0 - pad);
    const px1 = Math.min(width, ex1 + pad);
    const py1 = Math.min(height, ey1 + pad);
    const pw = px1 - px0;
    const ph = py1 - py0;
    const patch = new Float32Array(pw * ph * 4);
    for (let y = 0; y < ph; y++) {
      for (let x = 0; x < pw; x++) {
        const s = ((py0 + y) * width + px0 + x) * 4;
        const d = (y * pw + x) * 4;
        patch[d] = pixels[s];
        patch[d + 1] = pixels[s + 1];
        patch[d + 2] = pixels[s + 2];
      }
    }
    gaussianBlurRgba(patch, pw, ph, sigma);
    for (let y = ey0; y < ey1; y++) {
      for (let x = ex0; x < ex1; x++) {
        const a = p7MaskAlpha(x + 0.5, y + 0.5, r);
        if (a <= 0) continue;
        const i = (y * width + x) * 4;
        const j = ((y - py0) * pw + (x - px0)) * 4;
        for (let c = 0; c < 3; c++) pixels[i + c] = a * patch[j + c] + (1 - a) * pixels[i + c];
      }
    }
  }
}
