/**
 * 手でぼかす画面の、指・マウスの扱い (R-SV-11。#23 の PR-3)。純な関数 (画面にも Canvas にも頼らない)。
 *
 * - 1 本の指 (初めに置いた指の pointerId) だけを見る。ほかの指が触れたら、その引きをやめ、すべての指が離れるまで何もしない
 *   (つまんで広げても、所を置かない。PR #127 のレビュー 1 回目の推奨 4)。
 * - 押した所から、横と縦の両方に BOX_MIN_CSS_PX 以上引いて離したら「囲む」(押した所から離した所までの矩形)。
 *   そうでなければ「触れる」(押した所)。少し動いた触れが、小さな矩形にならないため (同じレビューの任意 1)。
 * - x・y は画像の画素の座標、cx・cy は画面の CSS px の座標。
 */

/** 囲んだとみなす、横と縦それぞれの最小の引きの長さ (CSS px) */
export const BOX_MIN_CSS_PX = 12;

export interface GesturePoint {
  /** pointerId */
  id: number;
  x: number;
  y: number;
  cx: number;
  cy: number;
}

export interface GestureDrag {
  id: number;
  /** 押した所 (画像の画素) と、今の所 */
  ax: number;
  ay: number;
  bx: number;
  by: number;
  /** 押した所 (CSS px) */
  sx: number;
  sy: number;
}

export interface GestureState {
  /** 今触れている指 (pointerId) */
  down: readonly number[];
  /** 見ている 1 本の指の引き (無ければ null) */
  drag: GestureDrag | null;
  /** 2 本以上が触れた後で、すべての指が離れるまで何もしない */
  multi: boolean;
}

export type GestureResult =
  { kind: 'tap'; x: number; y: number } | { kind: 'box'; ax: number; ay: number; bx: number; by: number } | null;

export const GESTURE_IDLE: GestureState = { down: [], drag: null, multi: false };

export function gestureDown(s: GestureState, p: GesturePoint): GestureState {
  const down = s.down.includes(p.id) ? s.down : [...s.down, p.id];
  if (down.length > 1 || s.multi) return { down, drag: null, multi: true };
  return { down, drag: { id: p.id, ax: p.x, ay: p.y, bx: p.x, by: p.y, sx: p.cx, sy: p.cy }, multi: false };
}

export function gestureMove(s: GestureState, p: GesturePoint): GestureState {
  if (!s.drag || s.drag.id !== p.id) return s;
  return { ...s, drag: { ...s.drag, bx: p.x, by: p.y } };
}

export function gestureUp(s: GestureState, p: GesturePoint): { state: GestureState; result: GestureResult } {
  const down = s.down.filter((id) => id !== p.id);
  if (s.multi) return { state: { down, drag: null, multi: down.length > 0 }, result: null };
  if (!s.drag || s.drag.id !== p.id) return { state: { ...s, down }, result: null };
  const d = s.drag;
  const boxed = Math.abs(p.cx - d.sx) >= BOX_MIN_CSS_PX && Math.abs(p.cy - d.sy) >= BOX_MIN_CSS_PX;
  const result: GestureResult = boxed
    ? { kind: 'box', ax: d.ax, ay: d.ay, bx: p.x, by: p.y }
    : { kind: 'tap', x: d.ax, y: d.ay };
  return { state: { down, drag: null, multi: false }, result };
}

/** 指が取り消された (pointercancel)・捕まえが外れた: その指の引きをやめる */
export function gestureCancel(s: GestureState, id: number): GestureState {
  const down = s.down.filter((x) => x !== id);
  return { down, drag: s.drag && s.drag.id === id ? null : s.drag, multi: s.multi && down.length > 0 };
}
