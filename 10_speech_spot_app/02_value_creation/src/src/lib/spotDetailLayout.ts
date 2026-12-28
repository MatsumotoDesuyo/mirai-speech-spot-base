/**
 * スポットの詳しい表示 (src/components/spot/SpotDetailSheet.tsx) と、地図の寄せ (src/components/map/MapView.tsx) の決め (#44・#43)。
 * 純な部品 (React にも DOM にも頼らない。画面の大きさと window は引数で受ける)。仕様は 01_design/01_behaviors/MapView.md の「操作」と
 * SpotDetail.md の「表示形式」。
 *
 * - 詳しい表示の形は、画面の幅で決める (#43。MO の選び): 幅が 768px 以上なら左の横の帯 (幅 400px)、それより狭ければ下からのシート
 *   (画面の高さの 70%)。主の入力 (#27 の帯の文の見分け) では決めない。帯が要るかは横の場所があるかで決まるため
 *   (狭い窓の PC で帯が地図をほぼ覆い、横にしたスマホで 70% のシートが地図をほぼ隠すのを避ける)。
 *   幅が替われば追う。分からないとき (サーバーの描画、matchMedia の無い環境) は下からのシート (MapView.md の「モバイルファースト」)。
 * - マーカーを押したとき・共有 URL (?spot=) で開いたときは、地図をそのスポットへ flyTo で動かし、ピンの先を、
 *   詳しい表示に覆われていない所 (地図の見える所) の中央に置く。
 * - 寄せは mapbox の padding で行う。詳しい表示が覆う辺 (帯なら左、シートなら下) を padding にすると、padding の内の箱の中央 =
 *   見える所の中央に、center の点が来る。retainPadding: false で、その回の動きだけに使い、地図に padding を残さない
 *   (残すと、位置の調整の画面 (画面の中央に固定したピン = 地図の中心の点) と現在地ボタンの寄せがずれる)。
 * - offset は使わない。動きを減らす設定 (prefers-reduced-motion) のとき、mapbox は flyTo を jumpTo に替え、
 *   そのとき offset を捨てる (mapbox-gl 3.20.0 の flyTo。jumpTo に渡すのは center・zoom・bearing・pitch・around・
 *   padding・retainPadding だけ)。padding は jumpTo にも渡る。
 * - essential は付けない。動きを減らす設定では、mapbox の既定のとおり、飛ばずに跳ぶ。
 * - 幅の境を越えて形が替わったときの寄せ直しは jumpTo で行う (spotRecenterOptions)。easeTo の duration: 0 は、
 *   react-map-gl の controlled の形では地図が動かない (#44 の PR の本文の「元のコードの読み」の 3)。
 */

/** 詳しい表示 (下からのシート) の高さ。画面の高さに対する vh。シートの高さと、寄せの padding の両方がこの値を使う */
export const DETAIL_SHEET_HEIGHT_VH = 70;

/** 左の横の帯にする幅の条件 (#43。MO の選び: 768px 以上) */
export const SIDEBAR_QUERY = '(min-width: 768px)';

/** 左の横の帯の幅 (px。#43。MO の選び)。帯の幅と、寄せの padding の両方がこの値を使う */
export const DETAIL_SIDEBAR_WIDTH_PX = 400;

/** マーカーを押したとき・共有 URL で開いたときの縮尺 (#44 の前の動きのまま。MO の選び) */
export const SPOT_FOCUS_ZOOM = 16;

/** 同じく、動く時間 (ミリ秒。#44 の前の動きのまま。MO の選び) */
export const SPOT_FOCUS_DURATION_MS = 1500;

/** 詳しい表示が地図を覆う所 (どの辺を、何 px) */
export interface DetailCover {
  side: 'bottom' | 'left';
  size: number;
}

/** mapbox の padding (各辺の px) */
export interface MapPadding {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

/** matchMedia を持つもの (ブラウザの window。テストでは作り物) */
export interface MediaWindow {
  matchMedia?: (
    query: string,
  ) => Pick<MediaQueryList, 'matches'> & Partial<Pick<MediaQueryList, 'addEventListener' | 'removeEventListener'>>;
}

function currentWindow(): MediaWindow | undefined {
  return typeof window === 'undefined' ? undefined : window;
}

/**
 * 今、左の横の帯にする幅か (useSyncExternalStore の今の値)。
 * matchMedia が無ければ偽 (下からのシート)。matchMedia は win から呼ぶ (外して呼ぶと、ブラウザが Illegal invocation で断る)。
 */
export function readSidebarLayout(win: MediaWindow | undefined = currentWindow()): boolean {
  if (typeof win?.matchMedia !== 'function') return false;
  return win.matchMedia(SIDEBAR_QUERY).matches;
}

/**
 * 幅の変わり目を購読する (useSyncExternalStore の購読)。外す手を返す。
 * matchMedia か、その答えの addEventListener が無い環境では何もしない (初めの値は readSidebarLayout で出る)。
 */
export function subscribeSidebarLayout(
  onChange: () => void,
  win: MediaWindow | undefined = currentWindow(),
): () => void {
  if (typeof win?.matchMedia !== 'function') return () => {};
  const list = win.matchMedia(SIDEBAR_QUERY);
  if (typeof list.addEventListener !== 'function' || typeof list.removeEventListener !== 'function') return () => {};
  list.addEventListener('change', onChange);
  return () => list.removeEventListener?.('change', onChange);
}

/** サーバーの描画 (と hydration) での値。偽 = 下からのシート */
export function serverSidebarLayout(): boolean {
  return false;
}

/** 詳しい表示が覆う所。帯なら左の辺を帯の幅だけ、シートなら下の辺を画面の高さ (px) の DETAIL_SHEET_HEIGHT_VH % */
export function detailCover(isSidebar: boolean, viewportHeight: number): DetailCover {
  if (isSidebar) return { side: 'left', size: DETAIL_SIDEBAR_WIDTH_PX };
  return { side: 'bottom', size: (viewportHeight * DETAIL_SHEET_HEIGHT_VH) / 100 };
}

/**
 * 詳しい表示が覆う所を、地図の padding にする。覆う辺だけに値を置き、ほかの辺は 0。
 * 値は 0 から地図の箱の大きさ (左なら幅、下なら高さ) までに頭打ちにする (数でない値は 0)。
 */
export function detailPadding(container: { width: number; height: number }, cover: DetailCover): MapPadding {
  const box = cover.side === 'left' ? container.width : container.height;
  const limit = Number.isFinite(box) ? Math.max(box, 0) : 0;
  const size = Number.isFinite(cover.size) ? Math.min(Math.max(cover.size, 0), limit) : 0;
  if (cover.side === 'left') return { top: 0, bottom: 0, left: size, right: 0 };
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

/** 幅の境を越えて形が替わったときに、開いているスポットへ寄せ直す jumpTo の中身 (縮尺は替えない) */
export function spotRecenterOptions(spot: { lat: number; lng: number }, padding: MapPadding) {
  return {
    center: [spot.lng, spot.lat] as [number, number],
    padding,
    retainPadding: false,
  };
}
