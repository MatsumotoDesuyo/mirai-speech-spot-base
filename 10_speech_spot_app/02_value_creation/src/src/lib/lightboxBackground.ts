/**
 * 画像の拡大表示 (src/components/spot/ImageLightbox.tsx) の、背景のタップの判定 (#58)。
 *
 * 画像は next/image の fill と object-contain で、画面いっぱいの箱の中に縦横比を保って収まる。
 * 箱のうち、画像の外 (上下か左右の黒い帯) が背景。仕様は 01_design/01_behaviors/SpotDetail.md の
 * 「画像の全画面表示（Lightbox）」。
 */

export interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * object-contain で箱に収めた画像の、見えている矩形。
 * 画像の元の大きさ (naturalWidth・naturalHeight) か箱の大きさが 0 なら null (画像が見えていない。読み込む前など)。
 */
export function containedImageRect(box: Rect, naturalWidth: number, naturalHeight: number): Rect | null {
  if (!(naturalWidth > 0) || !(naturalHeight > 0) || !(box.width > 0) || !(box.height > 0)) {
    return null;
  }
  const fit = Math.min(box.width / naturalWidth, box.height / naturalHeight);
  const width = naturalWidth * fit;
  const height = naturalHeight * fit;
  return {
    left: box.left + (box.width - width) / 2,
    top: box.top + (box.height - height) / 2,
    width,
    height,
  };
}

/**
 * 背景のタップで閉じた後、タップをどこにも届かせない時間 (ミリ秒)。
 * 1 倍のときに帯の上でダブルタップすると、1 回目のタップで閉じる。2 回目のタップが、下にある詳細のシート
 * (シートの外なら閉じる、中ならカルーセル・外へのリンク・編集など) に届かないようにする (#58 のレビュー 1 回目の推奨 1)。
 * ダブルタップの 2 回のタップの間 (拡大表示は 300 ms で見分ける) と、2 回目に指を付けている間 (150 ms ほど) を覆う。
 */
export const BACKGROUND_CLOSE_SHIELD_MS = 500;

export interface LightboxTap {
  /** クリックの座標 (clientX・clientY) */
  x: number;
  y: number;
  /**
   * タップを始めた時 (touchstart・マウスの pointerdown) の、画像の要素 (<img>) の getBoundingClientRect()。
   * 拡大と移動の transform を含む。要素が無ければ null
   */
  imageBox: Rect | null;
  naturalWidth: number;
  naturalHeight: number;
  /** タップを始めた時の倍率。1 が拡大していない状態 */
  scaleAtStart: number;
  /** クリックの時の倍率 (ダブルタップの 2 回目は、始めた時から click までの間に倍率が替わる) */
  scaleNow: number;
  /** クリックがボタン (✕・前後) の上か。ボタンは自分で処理する */
  onButton: boolean;
}

/**
 * 背景のタップで、拡大表示を閉じるか。
 * - ボタンの上は閉じない。
 * - タップを始めた時かクリックの時のどちらかで拡大中 (倍率が 1 でない) なら、閉じない。
 *   拡大中にダブルタップで 1 倍に戻すと、2 回目のタップの touchstart で倍率が 1 に戻り、その click は 1 倍の矩形で
 *   判定されてしまう。始めた時の倍率で見て、戻す操作が帯の上 (1 倍では帯になる画像の上を含む) に落ちても閉じないようにする
 *   (#58 のレビュー 1 回目の必須 1)。1 倍でダブルタップして拡大する 2 回目も、クリックの時の倍率で閉じない。
 * - 見えている画像 (タップを始めた時の矩形) の上 (境を含む) は閉じない。画像が見えていないとき (読み込む前など) は、
 *   全面を背景とみなす。
 */
export function isLightboxBackgroundTap(tap: LightboxTap): boolean {
  if (tap.onButton) return false;
  if (tap.scaleAtStart !== 1 || tap.scaleNow !== 1) return false;
  const shown = tap.imageBox
    ? containedImageRect(tap.imageBox, tap.naturalWidth, tap.naturalHeight)
    : null;
  if (!shown) return true;
  const onImage =
    tap.x >= shown.left &&
    tap.x <= shown.left + shown.width &&
    tap.y >= shown.top &&
    tap.y <= shown.top + shown.height;
  return !onImage;
}
