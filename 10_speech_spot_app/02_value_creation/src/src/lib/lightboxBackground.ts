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

export interface LightboxTap {
  /** クリックの座標 (clientX・clientY) */
  x: number;
  y: number;
  /** 画像の要素 (<img>) の getBoundingClientRect()。拡大と移動の transform を含む。要素が無ければ null */
  imageBox: Rect | null;
  naturalWidth: number;
  naturalHeight: number;
  /** 今の倍率。1 が拡大していない状態 */
  scale: number;
  /** クリックがボタン (✕・前後) の上か。ボタンは自分で処理する */
  onButton: boolean;
}

/**
 * 背景のタップで、拡大表示を閉じるか。
 * - ボタンの上は閉じない。
 * - 拡大中 (倍率が 1 でない) は閉じない (ダブルタップで戻す操作が帯の上に落ちても閉じないように)。
 * - 見えている画像の上 (境を含む) は閉じない。画像が見えていないとき (読み込む前など) は、全面を背景とみなす。
 */
export function isLightboxBackgroundTap(tap: LightboxTap): boolean {
  if (tap.onButton) return false;
  if (tap.scale !== 1) return false;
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
