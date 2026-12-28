/**
 * 顔の検出 YuNet の入力と出力の読み方 (R-SV-11。#23)。モデルを走らせる所 (Worker) から分けた純な関数。
 *
 * - 入力: 画素 (RGBA) を BGR の順の面に並べ、値は 0〜255 のまま、縦横を 32 の倍数に詰める (詰めた所は 0)。
 * - 出力: stride 8・16・32 ごとに cls・obj・bbox (と kps。使わない) を持つ。読み方は OpenCV の FaceDetectorYN と同じ:
 *   score = sqrt(clamp(cls) × clamp(obj))、中心 = (列 + dx, 行 + dy) × stride、幅・高さ = exp(lw・lh) × stride。
 * - 値 (計画の 3 の推し。#23 の 7957943363 の測り。PM が認めた 7983002570):
 *   閾値 0.5 (0.45 に下げても 1 つしか増えず誤りが 15 増え、0.6 に上げると 18 減る、その境)、NMS の重なり 0.3。
 *   ぼかしの範囲は、検出の箱を中心のまわりに幅 1.35 倍・高さ 1.25 倍に広げてから P7 を当てる
 *   (検出の箱は「眉から顎」で、髪の生え際・耳までは入らない。目で付けた顔の箱との比の中央値を丸めた値)。
 */
import type { BlurRegion } from './p7';

export const YUNET_PARAMS = {
  scoreThreshold: 0.5,
  nmsIouThreshold: 0.3,
  strides: [8, 16, 32],
  sizeDivisor: 32,
  blurWidthScale: 1.35,
  blurHeightScale: 1.25,
} as const;

/** 見つけた顔の箱 (画素の座標) と score */
export interface FaceBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  score: number;
}

/** モデルの入力 (1 × 3 × height × width の float32。width・height は 32 の倍数に詰めた後) */
export interface YunetInput {
  data: Float32Array;
  width: number;
  height: number;
}

/** モデルの出力 (名前 → 値の並び)。onnxruntime-web の Tensor をそのまま渡せる */
export type YunetOutputs = Readonly<Record<string, { readonly data: ArrayLike<number> }>>;

/** 画素 (RGBA、幅 width、高さ height) から、モデルの入力を作る */
export function toYunetInput(pixels: ArrayLike<number>, width: number, height: number): YunetInput {
  const d = YUNET_PARAMS.sizeDivisor;
  const padW = Math.ceil(width / d) * d;
  const padH = Math.ceil(height / d) * d;
  const plane = padW * padH;
  const data = new Float32Array(3 * plane);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const s = (y * width + x) * 4;
      const t = y * padW + x;
      data[t] = pixels[s + 2]; // B
      data[plane + t] = pixels[s + 1]; // G
      data[2 * plane + t] = pixels[s]; // R
    }
  }
  return { data, width: padW, height: padH };
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

function iou(a: FaceBox, b: FaceBox): number {
  const ix = Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0));
  const iy = Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));
  const inter = ix * iy;
  const union = (a.x1 - a.x0) * (a.y1 - a.y0) + (b.x1 - b.x0) * (b.y1 - b.y0) - inter;
  return union > 0 ? inter / union : 0;
}

/** 重なる箱 (IoU が iouThreshold を超える) は score の高いものだけを残す。score の高い順に返す */
export function nonMaxSuppression(boxes: readonly FaceBox[], iouThreshold: number): FaceBox[] {
  const sorted = [...boxes].sort((a, b) => b.score - a.score);
  const keep: FaceBox[] = [];
  for (const b of sorted) {
    if (!keep.some((k) => iou(k, b) > iouThreshold)) keep.push(b);
  }
  return keep;
}

/**
 * モデルの出力から、score が閾値以上の顔の箱を出す (NMS の後)。座標は入力 (詰めた後) の画素の座標で、元の画素と同じ
 * (詰めたのは右と下だけなので)。出力が欠けていれば誤りを投げる
 */
export function decodeYunet(
  outputs: YunetOutputs,
  inputWidth: number,
  inputHeight: number,
  scoreThreshold: number = YUNET_PARAMS.scoreThreshold,
): FaceBox[] {
  const boxes: FaceBox[] = [];
  for (const st of YUNET_PARAMS.strides) {
    const cls = outputs[`cls_${st}`]?.data;
    const obj = outputs[`obj_${st}`]?.data;
    const bbox = outputs[`bbox_${st}`]?.data;
    const cols = inputWidth / st;
    const rows = inputHeight / st;
    if (
      !cls ||
      !obj ||
      !bbox ||
      cls.length !== cols * rows ||
      obj.length !== cols * rows ||
      bbox.length !== cols * rows * 4
    ) {
      throw new Error(`YuNet の出力 (stride ${st}) の形が合わない`);
    }
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const i = r * cols + c;
        const score = Math.sqrt(clamp01(cls[i]) * clamp01(obj[i]));
        if (!(score >= scoreThreshold)) continue;
        const cx = (c + bbox[i * 4]) * st;
        const cy = (r + bbox[i * 4 + 1]) * st;
        const w = Math.exp(bbox[i * 4 + 2]) * st;
        const h = Math.exp(bbox[i * 4 + 3]) * st;
        boxes.push({ x0: cx - w / 2, y0: cy - h / 2, x1: cx + w / 2, y1: cy + h / 2, score });
      }
    }
  }
  return nonMaxSuppression(boxes, YUNET_PARAMS.nmsIouThreshold);
}

/** 顔の箱を、ぼかしの範囲 (中心のまわりに幅 1.35 倍・高さ 1.25 倍の楕円) にする */
export function faceToBlurRegion(face: FaceBox): BlurRegion {
  const cx = (face.x0 + face.x1) / 2;
  const cy = (face.y0 + face.y1) / 2;
  const w = (face.x1 - face.x0) * YUNET_PARAMS.blurWidthScale;
  const h = (face.y1 - face.y0) * YUNET_PARAMS.blurHeightScale;
  return { x0: cx - w / 2, y0: cy - h / 2, x1: cx + w / 2, y1: cy + h / 2, shape: 'ellipse' };
}
