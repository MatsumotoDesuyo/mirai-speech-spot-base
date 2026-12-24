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

/** 作り物の window。query ごとの答えを持ち、change の購読を数え、知らせを送れる */
function fakeWindow(answers: Record<string, boolean>, { withListeners = true } = {}) {
  const asked: string[] = [];
  const listeners = new Map<string, Set<() => void>>();
  const win: MediaWindow = {
    matchMedia(query: string) {
      asked.push(query);
      const list: ReturnType<NonNullable<MediaWindow['matchMedia']>> = { matches: answers[query] ?? false };
      if (withListeners) {
        list.addEventListener = ((type: string, cb: () => void) => {
          if (!listeners.has(`${query}|${type}`)) listeners.set(`${query}|${type}`, new Set());
          listeners.get(`${query}|${type}`)!.add(cb);
        }) as MediaQueryList['addEventListener'];
        list.removeEventListener = ((type: string, cb: () => void) => {
          listeners.get(`${query}|${type}`)?.delete(cb);
        }) as MediaQueryList['removeEventListener'];
      }
      return list;
    },
  };
  const count = (query: string, type = 'change') => listeners.get(`${query}|${type}`)?.size ?? 0;
  const fire = (query: string) => listeners.get(`${query}|change`)?.forEach((cb) => cb());
  return { win, asked, count, fire };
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

  it('MV-HT-08: 購読は、同じ query の change に 1 つ付け、知らせで呼び返し、外す手で外す', () => {
    const f = fakeWindow({ [MOUSE_PRIMARY_QUERY]: true });
    const onChange = vi.fn();
    const off = subscribeMousePrimary(onChange, f.win);
    expect(f.count(MOUSE_PRIMARY_QUERY)).toBe(1);
    expect(f.asked).toEqual([MOUSE_PRIMARY_QUERY]);

    f.fire(MOUSE_PRIMARY_QUERY);
    f.fire(MOUSE_PRIMARY_QUERY);
    expect(onChange).toHaveBeenCalledTimes(2);

    off();
    expect(f.count(MOUSE_PRIMARY_QUERY)).toBe(0);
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
