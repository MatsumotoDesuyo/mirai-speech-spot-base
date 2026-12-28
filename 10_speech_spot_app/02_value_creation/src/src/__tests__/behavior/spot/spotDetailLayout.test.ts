/**
 * 振る舞いテスト: 詳しい表示の形 (画面の幅で、左の横の帯か下からのシートか。#43) と、マーカーを押したとき・共有 URL で
 * 開いたときに、地図を、詳しい表示で隠れない所の中央へ寄せる (#44)
 *
 * 仕様根拠:
 *   - MapView の「操作」(ピンを押す・共有 URL で開くと、そのスポットへ縮尺 16 で約 1.5 秒の flyTo で動き、
 *     ピンの先が、詳しい表示に覆われていない所の中央に来る。動きを減らす設定では跳ぶ。幅の境を越えたら寄せ直す)
 *   - SpotDetail の「表示形式」(画面の幅が 768px 以上なら幅 400px の左の帯、それより狭ければ画面の 70% の高さの下からのシート。
 *     分からないときは下からのシート)
 *
 * 部品 MapView と SpotDetailSheet が使う純粋な関数と値 (src/lib/spotDetailLayout.ts) を留める。テストの環境は node (DOM は無い)。
 * 部品の配線 (押した時・共有 URL で開いた時に、ピンの先が見える所の中央に来ること、動きを減らす設定で跳ぶこと、
 * 位置の調整の画面がずれないこと、帯の振る舞い、幅の境を越えた時の寄せ直し) は、本物のブラウザで確かめた (#44・#43 の PR の本文)。
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  DETAIL_SHEET_HEIGHT_VH,
  DETAIL_SIDEBAR_WIDTH_PX,
  SIDEBAR_QUERY,
  SPOT_FOCUS_DURATION_MS,
  SPOT_FOCUS_ZOOM,
  detailCover,
  detailPadding,
  readSidebarLayout,
  serverSidebarLayout,
  spotFocusOptions,
  spotRecenterOptions,
  subscribeSidebarLayout,
  type MediaWindow,
} from '@/lib/spotDetailLayout';

/** 作り物の答え (MediaQueryList) の記録。答えごとに、自分の change の購読を持つ */
interface FakeList {
  query: string;
  listeners: Set<() => void>;
}

/**
 * 作り物の window。query ごとの答えを持ち、change の購読を数え、知らせを送れる。
 * ブラウザと同じく、matchMedia を呼ぶたびに別の答えを返す (createSpotHint.test.ts の MV-HT と同じ形)。
 */
function fakeWindow(answers: Record<string, boolean>, { withListeners = true } = {}) {
  const asked: string[] = [];
  const lists: FakeList[] = [];
  const win: MediaWindow = {
    matchMedia(query: string) {
      asked.push(query);
      const rec: FakeList = { query, listeners: new Set() };
      lists.push(rec);
      const list: ReturnType<NonNullable<MediaWindow['matchMedia']>> = { matches: answers[query] ?? false };
      if (withListeners) {
        list.addEventListener = ((type: string, cb: () => void) => {
          if (type === 'change') rec.listeners.add(cb);
        }) as MediaQueryList['addEventListener'];
        list.removeEventListener = ((type: string, cb: () => void) => {
          if (type === 'change') rec.listeners.delete(cb);
        }) as MediaQueryList['removeEventListener'];
      }
      return list;
    },
  };
  const count = (query: string) => lists.filter((l) => l.query === query).reduce((n, l) => n + l.listeners.size, 0);
  const fire = (query: string) =>
    lists.filter((l) => l.query === query).forEach((l) => [...l.listeners].forEach((cb) => cb()));
  return { win, asked, lists, count, fire };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('MV-FC: 地図を、詳しい表示で隠れない所の中央へ寄せる (#44・#43)', () => {
  it('MV-FC-01: 下からのシートの高さは画面の 70%。寄せの縮尺と時間は #44 の前の動きのまま (縮尺 16、1.5 秒)', () => {
    expect(DETAIL_SHEET_HEIGHT_VH).toBe(70);
    expect(SPOT_FOCUS_ZOOM).toBe(16);
    expect(SPOT_FOCUS_DURATION_MS).toBe(1500);
  });

  it('MV-FC-02: 下からのシートは、画面の高さの 70% を下の辺で覆う', () => {
    expect(detailCover(false, 844)).toEqual({ side: 'bottom', size: 590.8 });
    expect(detailCover(false, 800)).toEqual({ side: 'bottom', size: 560 });
    expect(detailCover(false, 0)).toEqual({ side: 'bottom', size: 0 });
  });

  it('MV-FC-03: 覆う所を、覆う辺だけの padding にする (ほかの辺は 0)', () => {
    expect(detailPadding({ width: 390, height: 844 }, detailCover(false, 844))).toEqual({
      top: 0,
      bottom: 590.8,
      left: 0,
      right: 0,
    });
    expect(detailPadding({ width: 1280, height: 800 }, detailCover(false, 800))).toEqual({
      top: 0,
      bottom: 560,
      left: 0,
      right: 0,
    });
    expect(detailPadding({ width: 1280, height: 800 }, detailCover(true, 800))).toEqual({
      top: 0,
      bottom: 0,
      left: 400,
      right: 0,
    });
  });

  it('MV-FC-04: padding の値は 0 から地図の箱の大きさまでに頭打ちにする (下は高さ、左は幅。数でない値は 0)', () => {
    // 覆う所が箱より大きい (地図の箱が画面より低い・狭いとき)
    expect(detailPadding({ width: 390, height: 300 }, { side: 'bottom', size: 590.8 }).bottom).toBe(300);
    expect(detailPadding({ width: 300, height: 800 }, { side: 'left', size: 400 }).left).toBe(300);
    // 左は幅で、下は高さで頭打ち (取り違えない)
    expect(detailPadding({ width: 1280, height: 300 }, { side: 'left', size: 400 }).left).toBe(400);
    expect(detailPadding({ width: 300, height: 844 }, { side: 'bottom', size: 590.8 }).bottom).toBe(590.8);
    // ちょうど箱の大きさ
    expect(detailPadding({ width: 390, height: 300 }, { side: 'bottom', size: 300 }).bottom).toBe(300);
    // 負
    expect(detailPadding({ width: 390, height: 844 }, { side: 'bottom', size: -10 }).bottom).toBe(0);
    expect(detailPadding({ width: 1280, height: 800 }, { side: 'left', size: -10 }).left).toBe(0);
    // 数でない値
    expect(detailPadding({ width: 390, height: 844 }, { side: 'bottom', size: Number.NaN }).bottom).toBe(0);
    expect(detailPadding({ width: 390, height: 844 }, { side: 'bottom', size: Number.POSITIVE_INFINITY }).bottom).toBe(
      0,
    );
    expect(detailPadding({ width: 390, height: Number.NaN }, { side: 'bottom', size: 100 }).bottom).toBe(0);
    expect(detailPadding({ width: 390, height: -5 }, { side: 'bottom', size: 100 }).bottom).toBe(0);
    expect(detailPadding({ width: Number.NaN, height: 800 }, { side: 'left', size: 400 }).left).toBe(0);
  });

  it('MV-FC-05: flyTo の中身: center は [経度, 緯度] の順、縮尺 16、1.5 秒、padding はその回だけ (retainPadding: false)', () => {
    const padding = { top: 0, bottom: 590.8, left: 0, right: 0 };
    const o = spotFocusOptions({ lat: 35.6, lng: 139.7 }, padding);
    expect(o).toEqual({ center: [139.7, 35.6], zoom: 16, duration: 1500, padding, retainPadding: false });
  });

  it('MV-FC-06: offset と essential は渡さない (動きを減らす設定で jumpTo になると offset は捨てられ、essential は設定を無視させるため)', () => {
    const o = spotFocusOptions({ lat: 35.6, lng: 139.7 }, { top: 0, bottom: 100, left: 0, right: 0 });
    expect(Object.keys(o).sort()).toEqual(['center', 'duration', 'padding', 'retainPadding', 'zoom']);
    expect('offset' in o).toBe(false);
    expect('essential' in o).toBe(false);
  });

  it('MV-FC-07: 左の帯にする幅の条件は 768px 以上 (MO の選び)。帯の幅は 400px (MO の選び)', () => {
    expect(SIDEBAR_QUERY).toBe('(min-width: 768px)');
    expect(DETAIL_SIDEBAR_WIDTH_PX).toBe(400);
  });

  it('MV-FC-08: 左の帯は、左の辺を帯の幅だけ覆う (画面の高さによらない)', () => {
    expect(detailCover(true, 800)).toEqual({ side: 'left', size: 400 });
    expect(detailCover(true, 390)).toEqual({ side: 'left', size: 400 });
  });

  it('MV-FC-09: 幅の境を越えた時の寄せ直しの中身: center は [経度, 緯度]、padding はその回だけ。縮尺・時間・offset・essential は渡さない', () => {
    const padding = { top: 0, bottom: 0, left: 400, right: 0 };
    const o = spotRecenterOptions({ lat: 35.6, lng: 139.7 }, padding);
    expect(o).toEqual({ center: [139.7, 35.6], padding, retainPadding: false });
    expect(Object.keys(o).sort()).toEqual(['center', 'padding', 'retainPadding']);
  });

  it('MV-FC-10: 今の形は、幅の query の答えのとおり (ほかの query は問わない)', () => {
    const wide = fakeWindow({ [SIDEBAR_QUERY]: true });
    expect(readSidebarLayout(wide.win)).toBe(true);
    expect(wide.asked).toEqual([SIDEBAR_QUERY]);

    const narrow = fakeWindow({ [SIDEBAR_QUERY]: false, '(hover: hover) and (pointer: fine)': true });
    expect(readSidebarLayout(narrow.win)).toBe(false);
    expect(narrow.asked).toEqual([SIDEBAR_QUERY]);
  });

  it('MV-FC-11: matchMedia が無いとき (サーバー、古い環境) と、サーバーの描画の値は、下からのシート', () => {
    expect(readSidebarLayout(undefined)).toBe(false);
    expect(readSidebarLayout({})).toBe(false);
    expect(serverSidebarLayout()).toBe(false);
  });

  it('MV-FC-12: 引数を省くと、ブラウザの window を読み・購読する (window が無ければ下からのシート)', () => {
    expect(readSidebarLayout()).toBe(false);
    const f = fakeWindow({ [SIDEBAR_QUERY]: true });
    vi.stubGlobal('window', f.win);
    expect(readSidebarLayout()).toBe(true);
    const off = subscribeSidebarLayout(() => {});
    expect(f.count(SIDEBAR_QUERY)).toBe(1);
    off();
    expect(f.count(SIDEBAR_QUERY)).toBe(0);
  });

  it('MV-FC-13: matchMedia は window から呼ぶ (外して呼ぶとブラウザが断る)', () => {
    const win = {
      matchMedia(this: unknown, query: string) {
        if (this !== win) throw new TypeError('Illegal invocation');
        return { matches: query === SIDEBAR_QUERY };
      },
    };
    expect(readSidebarLayout(win)).toBe(true);
    expect(() => subscribeSidebarLayout(() => {}, win)).not.toThrow();
  });

  it('MV-FC-14: 購読は、同じ query の change に 1 つ付け、知らせで呼び返し、外す手で、付けたのと同じ答えから外す', () => {
    const f = fakeWindow({ [SIDEBAR_QUERY]: true });
    const onChange = vi.fn();
    const off = subscribeSidebarLayout(onChange, f.win);
    expect(f.asked).toEqual([SIDEBAR_QUERY]);
    expect(f.lists[0].listeners.size).toBe(1);

    f.fire(SIDEBAR_QUERY);
    f.fire(SIDEBAR_QUERY);
    expect(onChange).toHaveBeenCalledTimes(2);

    off();
    expect(f.lists[0].listeners.size).toBe(0);
    expect(f.asked).toEqual([SIDEBAR_QUERY]);
    f.fire(SIDEBAR_QUERY);
    expect(onChange).toHaveBeenCalledTimes(2);
  });

  it('MV-FC-15: matchMedia か change の購読が無い環境では何もしない (頁を落とさず、外す手も呼べる)', () => {
    expect(() => subscribeSidebarLayout(() => {}, undefined)()).not.toThrow();
    expect(() => subscribeSidebarLayout(() => {}, {})()).not.toThrow();
    const old = fakeWindow({ [SIDEBAR_QUERY]: true }, { withListeners: false });
    expect(() => subscribeSidebarLayout(() => {}, old.win)()).not.toThrow();
    // 購読できなくても、今の値は読める
    expect(readSidebarLayout(old.win)).toBe(true);
  });
});
