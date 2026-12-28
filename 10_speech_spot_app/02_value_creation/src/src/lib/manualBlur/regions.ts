/**
 * 手でぼかす画面の、示した所の扱い (R-SV-11。#23 の PR-3)。純な関数 (画面にも Canvas にも頼らない)。
 *
 * - 触れる: 触れた所を中心に、顔の大きさの範囲を置く。大きさは画像の短辺に対する割合 (小 3%・中 6%・大 12%)。
 *   顔は縦長の楕円 (幅 : 高さ = 1 : 1.25)、ナンバーは横長の角丸 (2 : 1。日本のナンバーの形)。
 * - 囲む: 押して引いた矩形を、そのまま範囲にする (人だかりはまとめて 1 つで囲める)。
 * - 座標はすべて画像の画素 (描き直した後の画像。向きを当て、長辺 1920px まで)。
 */
import type { BlurRegion, BlurShape } from '@/lib/faceBlur/p7';

export type TapSize = 'small' | 'medium' | 'large';

/** 触れたときの範囲の大きさ (画像の短辺に対する割合) */
export const TAP_SIZE_RATIO: Readonly<Record<TapSize, number>> = { small: 0.03, medium: 0.06, large: 0.12 };
/** 触れたときの範囲の縦横の比 (高さ / 幅) */
export const TAP_ASPECT: Readonly<Record<BlurShape, number>> = { ellipse: 1.25, roundedRect: 0.5 };
/** 囲んだ矩形の短い辺が、これ (画像の短辺に対する割合) より小さいときは、囲んだとみなさない (触れたと同じに扱う) */
export const MIN_BOX_RATIO = 0.01;
/** 画像の短辺に対する、どの範囲にも許す最小の幅 (px)。小さすぎる範囲は、ぼかしても意味が無い */
export const MIN_REGION_PX = 4;

export interface Size {
  width: number;
  height: number;
}

/** 触れた所 (x, y) を中心にした範囲 */
export function tapRegion(x: number, y: number, image: Size, size: TapSize, shape: BlurShape): BlurRegion {
  const shortSide = Math.min(image.width, image.height);
  const base = Math.max(MIN_REGION_PX, shortSide * TAP_SIZE_RATIO[size]);
  // 顔: 幅 = base、高さ = base × 1.25。ナンバー: 高さ = base、幅 = base × 2 (短い辺を base にそろえる)
  const w = shape === 'ellipse' ? base : base / TAP_ASPECT.roundedRect;
  const h = shape === 'ellipse' ? base * TAP_ASPECT.ellipse : base;
  return { x0: x - w / 2, y0: y - h / 2, x1: x + w / 2, y1: y + h / 2, shape };
}

/** 押した所 (ax, ay) から引いた所 (bx, by) までの矩形の範囲。小さすぎるときは null (触れたと同じに扱う) */
export function dragRegion(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  image: Size,
  shape: BlurShape,
): BlurRegion | null {
  const x0 = Math.min(ax, bx),
    x1 = Math.max(ax, bx);
  const y0 = Math.min(ay, by),
    y1 = Math.max(ay, by);
  const min = Math.max(MIN_REGION_PX, Math.min(image.width, image.height) * MIN_BOX_RATIO);
  if (x1 - x0 < min || y1 - y0 < min) return null;
  return { x0, y0, x1, y1, shape };
}

/** 範囲が画像と重なるか (画像の外だけの範囲は置かない) */
export function overlapsImage(r: BlurRegion, image: Size): boolean {
  return r.x1 > 0 && r.y1 > 0 && r.x0 < image.width && r.y0 < image.height;
}

/** 点 (x, y) を含む範囲のうち、最後に置いたもの (上に見えるもの) の位置。無ければ -1 */
export function hitTest(regions: readonly BlurRegion[], x: number, y: number): number {
  for (let i = regions.length - 1; i >= 0; i--) {
    const r = regions[i];
    if (x >= r.x0 && x <= r.x1 && y >= r.y0 && y <= r.y1) return i;
  }
  return -1;
}

/** 画面の座標 (clientX, clientY) を、表示の矩形 (CSS px) から画像の座標に写す */
export function toImagePoint(
  clientX: number,
  clientY: number,
  rect: { left: number; top: number; width: number; height: number },
  image: Size,
): { x: number; y: number } {
  return {
    x: ((clientX - rect.left) / rect.width) * image.width,
    y: ((clientY - rect.top) / rect.height) * image.height,
  };
}

/** 範囲を k 倍に写す (見本の縮めた写しに当てるため) */
export function scaleRegion(r: BlurRegion, k: number): BlurRegion {
  return { x0: r.x0 * k, y0: r.y0 * k, x1: r.x1 * k, y1: r.y1 * k, shape: r.shape };
}

export interface RegionsState {
  regions: BlurRegion[];
  /** 選んだ範囲の位置 (選んでいなければ null) */
  selected: number | null;
}

export type RegionsAction =
  | { type: 'add'; region: BlurRegion }
  | { type: 'select'; index: number | null }
  | { type: 'deleteSelected' }
  | { type: 'undo' }
  | { type: 'reset' };

export const EMPTY_REGIONS: RegionsState = { regions: [], selected: null };

/** 示した所の並びの変え方 (置く・選ぶ・選んだのを消す・1 つ戻す・初めに戻す) */
export function regionsReducer(state: RegionsState, action: RegionsAction): RegionsState {
  switch (action.type) {
    case 'add':
      return { regions: [...state.regions, action.region], selected: null };
    case 'select':
      return {
        ...state,
        selected:
          action.index !== null && action.index >= 0 && action.index < state.regions.length ? action.index : null,
      };
    case 'deleteSelected':
      if (state.selected === null) return state;
      return { regions: state.regions.filter((_, i) => i !== state.selected), selected: null };
    case 'undo':
      return { regions: state.regions.slice(0, -1), selected: null };
    case 'reset':
      return EMPTY_REGIONS;
  }
}
