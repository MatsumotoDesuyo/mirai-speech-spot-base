/**
 * スポットの詳しい表示 (src/components/spot/SpotDetailSheet.tsx) と、地図の寄せ (src/components/map/MapView.tsx) の決め (#44)。
 * 純な部品 (React にも DOM にも頼らない。画面の大きさは引数で受ける)。仕様は 01_design/01_behaviors/MapView.md の「操作」。
 *
 * - マーカーを押したとき・共有 URL (?spot=) で開いたときは、地図をそのスポットへ flyTo で動かし、ピンの先を、
 *   詳しい表示に覆われていない所 (地図の見える所) の中央に置く。
 * - 寄せは mapbox の padding で行う。詳しい表示が覆う辺を padding にすると、padding の内の箱の中央 = 見える所の中央に、
 *   center の点が来る。retainPadding: false で、その回の動きだけに使い、地図に padding を残さない
 *   (残すと、位置の調整の画面 (画面の中央に固定したピン = 地図の中心の点) と現在地ボタンの寄せがずれる)。
 * - offset は使わない。動きを減らす設定 (prefers-reduced-motion) のとき、mapbox は flyTo を jumpTo に替え、
 *   そのとき offset を捨てる (mapbox-gl 3.20.0 の flyTo。jumpTo に渡すのは center・zoom・bearing・pitch・around・
 *   padding・retainPadding だけ)。padding は jumpTo にも渡る。
 * - essential は付けない。動きを減らす設定では、mapbox の既定のとおり、飛ばずに跳ぶ。
 */

/** 詳しい表示 (下からのシート) の高さ。画面の高さに対する vh。シートの高さと、寄せの padding の両方がこの値を使う */
export const DETAIL_SHEET_HEIGHT_VH = 70;

/** マーカーを押したとき・共有 URL で開いたときの縮尺 (#44 の前の動きのまま。MO の選び) */
export const SPOT_FOCUS_ZOOM = 16;

/** 同じく、動く時間 (ミリ秒。#44 の前の動きのまま。MO の選び) */
export const SPOT_FOCUS_DURATION_MS = 1500;

/** 詳しい表示が地図を覆う所 (どの辺を、何 px) */
export interface DetailCover {
  side: 'bottom';
  size: number;
}

/** mapbox の padding (各辺の px) */
export interface MapPadding {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

/** 下からのシートが覆う所。画面の高さ (px) の DETAIL_SHEET_HEIGHT_VH % */
export function detailCover(viewportHeight: number): DetailCover {
  return { side: 'bottom', size: (viewportHeight * DETAIL_SHEET_HEIGHT_VH) / 100 };
}

/**
 * 詳しい表示が覆う所を、地図の padding にする。覆う辺だけに値を置き、ほかの辺は 0。
 * 値は 0 から地図の箱の大きさまでに頭打ちにする (数でない値は 0)。
 */
export function detailPadding(container: { width: number; height: number }, cover: DetailCover): MapPadding {
  const limit = Number.isFinite(container.height) ? Math.max(container.height, 0) : 0;
  const size = Number.isFinite(cover.size) ? Math.min(Math.max(cover.size, 0), limit) : 0;
  return { top: 0, bottom: size, left: 0, right: 0 };
}

/** スポットへ寄せる flyTo の中身。center は mapbox の順 [経度, 緯度] */
export function spotFocusOptions(spot: { lat: number; lng: number }, padding: MapPadding) {
  return {
    center: [spot.lng, spot.lat] as [number, number],
    zoom: SPOT_FOCUS_ZOOM,
    duration: SPOT_FOCUS_DURATION_MS,
    padding,
    retainPadding: false,
  };
}
