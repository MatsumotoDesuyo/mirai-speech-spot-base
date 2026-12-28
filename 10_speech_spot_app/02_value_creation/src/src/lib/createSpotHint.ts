/**
 * 地図の頁の下の案内の帯 (src/components/map/MapView.tsx) の文を、端末の主の入力で出し分ける (#27)。
 * 純な部品 (React に頼らない。window は引数で受けられる)。仕様は 01_design/01_behaviors/MapView.md の「操作」。
 *
 * - 新規登録は、地図の上の右クリック (<Map onContextMenu>) と、touch の長押し (onTouchStart の timer) で開く。
 *   マウスの左の長押しでは開かない。だから帯は、主の入力がマウスのような端末では「右クリック」、それ以外では「長押し」を案内する。
 * - 見分けは media query の MOUSE_PRIMARY_QUERY だけ (主の入力が、指す先が細かく、上に浮かせられるか)。
 *   タッチもマウスもある端末も、主の入力で決める (#27 の計画の判断 2 の 2a)。画面の幅と user agent には頼らない。
 * - 入力が替わったら (マウスをつなぐ・外す、タブレットのモードの切り替え)、ブラウザが change で知らせるので、文も追う。
 * - 分からないとき (サーバーの描画、matchMedia の無い環境) はスマホの文 (MapView.md の「デバイス方針: モバイルファースト」)。
 */

/** 主の入力がマウスのような端末か (真なら PC の文) */
export const MOUSE_PRIMARY_QUERY = '(hover: hover) and (pointer: fine)';

/** 帯の文 (MO の選び「案 A」。#27) */
export const CREATE_SPOT_HINT = {
  /** 主の入力がマウスのような端末 (PC) */
  mouse: '📍 右下のボタンで現在地へ移動 ／ 右クリックで新規登録',
  /** それ以外 (スマホ・タブレット)。#27 の前からの字のまま */
  touch: '📍 右下のボタンで現在地へ移動 ／ 長押しで新規登録',
} as const;

/** 帯の文を選ぶ */
export function createSpotHint(isMousePrimary: boolean): string {
  return isMousePrimary ? CREATE_SPOT_HINT.mouse : CREATE_SPOT_HINT.touch;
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
 * 今、主の入力がマウスのような端末か (useSyncExternalStore の今の値)。
 * matchMedia が無ければ偽 (スマホの文)。matchMedia は win から呼ぶ (外して呼ぶと、ブラウザが Illegal invocation で断る)。
 */
export function readMousePrimary(win: MediaWindow | undefined = currentWindow()): boolean {
  if (typeof win?.matchMedia !== 'function') return false;
  return win.matchMedia(MOUSE_PRIMARY_QUERY).matches;
}

/**
 * 主の入力の変わり目を購読する (useSyncExternalStore の購読)。外す手を返す。
 * matchMedia か、その答えの addEventListener が無い環境では何もしない (初めの値は readMousePrimary で出る。地図の頁を落とさない)。
 */
export function subscribeMousePrimary(
  onChange: () => void,
  win: MediaWindow | undefined = currentWindow(),
): () => void {
  if (typeof win?.matchMedia !== 'function') return () => {};
  const list = win.matchMedia(MOUSE_PRIMARY_QUERY);
  if (typeof list.addEventListener !== 'function' || typeof list.removeEventListener !== 'function') return () => {};
  list.addEventListener('change', onChange);
  return () => list.removeEventListener?.('change', onChange);
}

/** サーバーの描画 (と hydration) での値 (useSyncExternalStore のサーバーの値)。偽 = スマホの文 */
export function serverMousePrimary(): boolean {
  return false;
}
