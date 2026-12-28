/**
 * 振る舞いテスト: 地図の頁の下の案内の帯の文を、端末の主の入力で出し分ける (#27)
 *
 * 仕様根拠:
 *   - MapView の「操作」(帯は、主の入力がマウスのような端末では「右クリックで新規登録」、それ以外では「長押しで新規登録」。
 *     入力が替われば追う。分からないときはスマホの文)
 *   - MapView の「デバイス方針」(モバイルファースト)
 *
 * 部品 MapView が使う純粋な関数 (src/lib/createSpotHint.ts) を留める。テストの環境は node (DOM は無い)。
 * 部品の配線 (帯に出ること、初めの描画で字が 1 通りだけ出ること、入力が替わったときに文が替わること) は、
 * 本物のブラウザで確かめた (#27 の PR の本文)。
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  CREATE_SPOT_HINT,
  MOUSE_PRIMARY_QUERY,
  createSpotHint,
  readMousePrimary,
  serverMousePrimary,
  subscribeMousePrimary,
  type MediaWindow,
} from '@/lib/createSpotHint';

/** 作り物の答え (MediaQueryList) の記録。答えごとに、自分の change の購読を持つ */
interface FakeList {
  query: string;
  listeners: Set<() => void>;
}

/**
 * 作り物の window。query ごとの答えを持ち、change の購読を数え、知らせを送れる。
 * ブラウザと同じく、matchMedia を呼ぶたびに別の答えを返す。購読は答えごとに持つので、
 * 付けたのと別の答えから外しても外れない (#27 の PR のレビュー 1 回目の任意 1)。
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
  /** その query の答えのどれかに付いている change の購読の数 */
  const count = (query: string) => lists.filter((l) => l.query === query).reduce((n, l) => n + l.listeners.size, 0);
  /** その query の答えのすべてに change を知らせる */
  const fire = (query: string) =>
    lists.filter((l) => l.query === query).forEach((l) => [...l.listeners].forEach((cb) => cb()));
  return { win, asked, lists, count, fire };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('MV-HT: 地図の案内の帯の文 (#27)', () => {
  it('MV-HT-01: 文は MO の選び (案 A) の字のまま。スマホの文は #27 の前からの字', () => {
    expect(CREATE_SPOT_HINT.mouse).toBe('📍 右下のボタンで現在地へ移動 ／ 右クリックで新規登録');
    expect(CREATE_SPOT_HINT.touch).toBe('📍 右下のボタンで現在地へ移動 ／ 長押しで新規登録');
  });

  it('MV-HT-02: 主の入力がマウスのような端末なら右クリック、それ以外なら長押しの文', () => {
    expect(createSpotHint(true)).toBe(CREATE_SPOT_HINT.mouse);
    expect(createSpotHint(false)).toBe(CREATE_SPOT_HINT.touch);
  });

  it('MV-HT-03: 問う media query は、主の入力が細かく、上に浮かせられるか (hover と pointer の両方)', () => {
    expect(MOUSE_PRIMARY_QUERY).toBe('(hover: hover) and (pointer: fine)');
  });

  it('MV-HT-04: 今の値は、その query の答えのとおり (ほかの query は問わない)', () => {
    const mouse = fakeWindow({ [MOUSE_PRIMARY_QUERY]: true });
    expect(readMousePrimary(mouse.win)).toBe(true);
    expect(mouse.asked).toEqual([MOUSE_PRIMARY_QUERY]);

    const touch = fakeWindow({ [MOUSE_PRIMARY_QUERY]: false, '(any-pointer: fine)': true, '(pointer: coarse)': false });
    expect(readMousePrimary(touch.win)).toBe(false);
    expect(touch.asked).toEqual([MOUSE_PRIMARY_QUERY]);
  });

  it('MV-HT-05: matchMedia が無いとき (サーバー、古い環境) の今の値はスマホの側', () => {
    expect(readMousePrimary(undefined)).toBe(false);
    expect(readMousePrimary({})).toBe(false);
  });

  it('MV-HT-06: 引数を省くと、ブラウザの window を読む (window が無ければスマホの側)', () => {
    expect(readMousePrimary()).toBe(false);
    const mouse = fakeWindow({ [MOUSE_PRIMARY_QUERY]: true });
    vi.stubGlobal('window', mouse.win);
    expect(readMousePrimary()).toBe(true);
  });

  it('MV-HT-07: matchMedia は window から呼ぶ (外して呼ぶとブラウザが断る)', () => {
    const win = {
      matchMedia(this: unknown, query: string) {
        if (this !== win) throw new TypeError('Illegal invocation');
        return { matches: query === MOUSE_PRIMARY_QUERY };
      },
    };
    expect(readMousePrimary(win)).toBe(true);
    expect(() => subscribeMousePrimary(() => {}, win)).not.toThrow();
  });

  it('MV-HT-08: 購読は、同じ query の change に 1 つ付け、知らせで呼び返し、外す手で、付けたのと同じ答えから外す', () => {
    const f = fakeWindow({ [MOUSE_PRIMARY_QUERY]: true });
    const onChange = vi.fn();
    const off = subscribeMousePrimary(onChange, f.win);
    expect(f.count(MOUSE_PRIMARY_QUERY)).toBe(1);
    expect(f.asked).toEqual([MOUSE_PRIMARY_QUERY]);
    expect(f.lists[0].listeners.size).toBe(1);

    f.fire(MOUSE_PRIMARY_QUERY);
    f.fire(MOUSE_PRIMARY_QUERY);
    expect(onChange).toHaveBeenCalledTimes(2);

    off();
    // ブラウザでは、matchMedia を呼ぶたびに別の答えが返り、付けたのと同じ答えから外さないと外れない
    expect(f.lists[0].listeners.size).toBe(0);
    expect(f.count(MOUSE_PRIMARY_QUERY)).toBe(0);
    expect(f.asked).toEqual([MOUSE_PRIMARY_QUERY]);
    f.fire(MOUSE_PRIMARY_QUERY);
    expect(onChange).toHaveBeenCalledTimes(2);
  });

  it('MV-HT-09: 引数を省くと、ブラウザの window を購読する', () => {
    const f = fakeWindow({ [MOUSE_PRIMARY_QUERY]: false });
    vi.stubGlobal('window', f.win);
    const onChange = vi.fn();
    const off = subscribeMousePrimary(onChange);
    expect(f.count(MOUSE_PRIMARY_QUERY)).toBe(1);
    off();
    expect(f.count(MOUSE_PRIMARY_QUERY)).toBe(0);
  });

  it('MV-HT-10: matchMedia か change の購読が無い環境では何もしない (頁を落とさず、外す手も呼べる)', () => {
    expect(() => subscribeMousePrimary(() => {})()).not.toThrow();
    expect(() => subscribeMousePrimary(() => {}, undefined)()).not.toThrow();
    expect(() => subscribeMousePrimary(() => {}, {})()).not.toThrow();
    const old = fakeWindow({ [MOUSE_PRIMARY_QUERY]: true }, { withListeners: false });
    expect(() => subscribeMousePrimary(() => {}, old.win)()).not.toThrow();
    // 購読できなくても、今の値は読める
    expect(readMousePrimary(old.win)).toBe(true);
  });

  it('MV-HT-11: サーバーの描画 (と hydration) の値はスマホの側', () => {
    expect(serverMousePrimary()).toBe(false);
    expect(createSpotHint(serverMousePrimary())).toBe(CREATE_SPOT_HINT.touch);
  });
});
