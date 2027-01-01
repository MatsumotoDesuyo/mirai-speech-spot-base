/**
 * 振る舞いテスト: スポットの詳しい表示の、共有のリンクのコピーの流れ (#154)
 *
 * 仕様根拠:
 *   - SpotDetail の「共有」
 *   - #154 の受け入れ条件: コピーできなかったときに「コピーしました！」と出ない。気づけて、リンクを手に入れられる。
 *     コピーできたときの見た目と動きは変わらない
 *   - PR #157 のレビュー 1 回目の任意 2〜4: 遅れて届いた断りが、後の押しのコピーと結果を替えない。入力欄の選びを見る。シートを動かさない
 *
 * 流れ (src/lib/spotShare.ts) は React に頼らない。クリップボードと頁の要素は偽物にし、画面の状態は、流れが渡した作り直しを
 * 画面と同じ形で重ねたものを見る。部品の配線 (押す所が流れを呼ぶこと、状態が画面に出ること、シートの焦点の閉じ込めの中で
 * 2 つ目の手が働くこと、リンクの選び方) は、テストの環境が node で DOM が無いので、本物のブラウザで確かめた (#154 の PR の本文)。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  COPIED_MARK_MS,
  COPY_FAILED_MESSAGE,
  copyBySelection,
  IDLE_SHARE,
  shareSpot,
  shownShare,
  type ShareView,
  type SpotShareDeps,
} from '@/lib/spotShare';

/** 今の回 (スポットが替わるか閉じるたびに 1 つ進む) */
const VISIT = 3;
const URL_1 = 'https://example.test/?spot=made-up-spot-1';
const denied = () => new DOMException('made-up', 'NotAllowedError');

describe('共有のリンクのコピーの流れ', () => {
  let writeText: ReturnType<typeof vi.fn<SpotShareDeps['writeText']>>;
  let bySelection: ReturnType<typeof vi.fn<SpotShareDeps['copyBySelection']>>;
  let deps: SpotShareDeps;
  /** 画面の状態の移り (最後が今) */
  let views: ShareView[];
  const view = () => views[views.length - 1];
  const kinds = () => views.map((v) => v.kind);
  const press = () => shareSpot(VISIT, URL_1, deps);
  /** 答えが来ないまま待つ押し。settle で答えを届ける */
  const pressAndWait = (ok: boolean) => {
    let settle = () => {};
    writeText.mockImplementationOnce(
      () => new Promise((resolve, reject) => (settle = ok ? resolve : () => reject(denied()))),
    );
    const done = press();
    return async () => {
      settle();
      await done;
    };
  };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    views = [IDLE_SHARE];
    writeText = vi.fn<SpotShareDeps['writeText']>().mockResolvedValue(undefined);
    bySelection = vi.fn<SpotShareDeps['copyBySelection']>().mockReturnValue(true);
    deps = {
      writeText,
      copyBySelection: bySelection,
      latestPress: { current: 0 },
      update: (next) => views.push(next(view())),
    };
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe('コピーできたとき (前と同じ動き)', () => {
    it('1 つ目の手が通れば、印を出し、2 秒で消す。2 つ目の手は使わない', async () => {
      await press();
      expect(writeText).toHaveBeenCalledWith(URL_1);
      expect(bySelection).not.toHaveBeenCalled();
      expect(view()).toEqual({ visit: VISIT, kind: 'copied' });
      vi.advanceTimersByTime(COPIED_MARK_MS - 1);
      expect(view().kind).toBe('copied');
      vi.advanceTimersByTime(1);
      expect(view()).toEqual({ visit: VISIT, kind: 'idle' });
      expect(COPIED_MARK_MS).toBe(2000);
    });

    it('1 つ目の手が断られても、2 つ目の手が true を返せば、同じ字をコピーして印を出す', async () => {
      writeText.mockRejectedValue(denied());
      await press();
      expect(bySelection).toHaveBeenCalledWith(URL_1);
      expect(view().kind).toBe('copied');
      expect(console.error).not.toHaveBeenCalled();
      vi.advanceTimersByTime(COPIED_MARK_MS);
      expect(view().kind).toBe('idle');
    });
  });

  describe('コピーできなかったとき', () => {
    const firstFailures: [string, () => Promise<void>][] = [
      ['後から断る', () => Promise.reject(denied())],
      [
        'クリップボードが無い (その場で投げる)',
        () => (undefined as unknown as Clipboard).writeText(URL_1), // navigator.clipboard が無いときと同じ TypeError
      ],
    ];
    const secondFailures: [string, () => boolean][] = [
      ['false を返す', () => false],
      [
        '投げる',
        () => {
          throw new Error('made-up');
        },
      ],
    ];
    for (const [first, failFirst] of firstFailures) {
      for (const [second, failSecond] of secondFailures) {
        it(`1 つ目が${first}・2 つ目が${second}: 印を一度も出さず、知らせと、コピーしようとしたリンクを出す`, async () => {
          writeText.mockImplementation(failFirst);
          bySelection.mockImplementation(failSecond);
          await expect(press()).resolves.toBeUndefined();
          expect(bySelection.mock.calls).toEqual([[URL_1]]);
          expect(view()).toEqual({ visit: VISIT, kind: 'failed', url: URL_1, attempt: 1 });
          expect(kinds()).not.toContain('copied');
          expect(console.error).toHaveBeenCalledTimes(1);
        });
      }
    }

    const failBoth = () => {
      writeText.mockRejectedValue(denied());
      bySelection.mockReturnValue(false);
    };

    it('知らせは、時間では消えない', async () => {
      failBoth();
      await press();
      vi.advanceTimersByTime(60 * 60 * 1000);
      expect(view().kind).toBe('failed');
    });

    it('続けて失敗したら、読み上げ直せるように回数が進む', async () => {
      failBoth();
      await press();
      await press();
      expect(view()).toEqual({ visit: VISIT, kind: 'failed', url: URL_1, attempt: 2 });
    });

    it('押し直して成功したら、知らせが消えて印が出る', async () => {
      failBoth();
      await press();
      writeText.mockResolvedValue(undefined);
      await press();
      expect(view()).toEqual({ visit: VISIT, kind: 'copied' });
    });

    it('印の 2 秒の内に押し直して失敗したら、印はすぐ消え、前の時計は知らせを消さない', async () => {
      await press();
      vi.advanceTimersByTime(1000);
      failBoth();
      await press();
      expect(view().kind).toBe('failed');
      vi.advanceTimersByTime(COPIED_MARK_MS);
      expect(view().kind).toBe('failed');
    });

    it('文言は MO が決めた字のまま', () => {
      expect(COPY_FAILED_MESSAGE).toBe('コピーできませんでした。下のリンクを選んでコピーしてください');
    });
  });

  describe('答えを待つ間に押し直したとき', () => {
    it('後の押しが成功した後に、先の押しが断られても、2 つ目の手でクリップボードを書き替えない', async () => {
      const settle = pressAndWait(false);
      await shareSpot(VISIT + 1, 'https://example.test/?spot=2', deps);
      const shown = view();
      expect(shown).toEqual({ visit: VISIT + 1, kind: 'copied' });
      await settle();
      expect(bySelection).not.toHaveBeenCalled();
      expect(view()).toBe(shown);
    });

    it('後の押しが成功した後に、先の押しが断られても、失敗の知らせに替えない', async () => {
      bySelection.mockReturnValue(false);
      const settle = pressAndWait(false);
      await press();
      await settle();
      expect(view()).toEqual({ visit: VISIT, kind: 'copied' });
      expect(kinds()).not.toContain('failed');
      expect(console.error).not.toHaveBeenCalled();
    });

    it('後の押しが失敗した後に、先の押しの答えが届いても、知らせは後の押しのまま', async () => {
      for (const ok of [true, false]) {
        const settle = pressAndWait(ok);
        writeText.mockRejectedValueOnce(denied());
        bySelection.mockReturnValue(false);
        await press();
        const shown = view();
        expect(shown.kind).toBe('failed');
        await settle();
        expect(view()).toBe(shown);
      }
    });

    it('先の押しの答えが先に届いても、後の押しの結果を出す', async () => {
      const first = pressAndWait(false);
      const second = pressAndWait(true);
      await first();
      expect(views).toEqual([IDLE_SHARE]);
      await second();
      expect(view()).toEqual({ visit: VISIT, kind: 'copied' });
    });
  });

  describe('別のスポットに替わったか、閉じられたとき (回が進む)', () => {
    for (const ok of [true, false]) {
      it(`前の回の${ok ? '印' : '知らせとリンク'}は出さず、今の回のものは出す`, async () => {
        if (!ok) {
          writeText.mockRejectedValue(denied());
          bySelection.mockReturnValue(false);
        }
        await press();
        expect(shownShare(view(), VISIT)).toEqual(view());
        expect(shownShare(view(), VISIT + 1)).toBe(IDLE_SHARE);
        // 同じスポットに戻しても、回は進んでいるので出ない
        expect(shownShare(view(), VISIT + 2)).toBe(IDLE_SHARE);
      });

      it(`待つ間に回が進んだら、後から届いた${ok ? '成功' : '断り'}は画面に出さず、2 つ目の手にも移らない`, async () => {
        const settle = pressAndWait(ok);
        deps.latestPress.current += 1; // 回が進んだときに、画面がすること
        await settle();
        vi.advanceTimersByTime(COPIED_MARK_MS);
        expect(bySelection).not.toHaveBeenCalled();
        expect(views).toEqual([IDLE_SHARE]);
      });
    }

    it('前の回の時計は、次の回の印を消さない', async () => {
      await press();
      const marked: ShareView = { visit: VISIT + 1, kind: 'copied' };
      views.push(marked);
      vi.advanceTimersByTime(COPIED_MARK_MS);
      expect(view()).toBe(marked);
    });

    it('前の回で失敗していても、今の回の失敗は 1 回目から数える', async () => {
      views.push({ visit: VISIT - 1, kind: 'failed', url: 'https://example.test/?spot=2', attempt: 4 });
      writeText.mockRejectedValue(denied());
      bySelection.mockReturnValue(false);
      await press();
      expect(view()).toEqual({ visit: VISIT, kind: 'failed', url: URL_1, attempt: 1 });
    });
  });
});

describe('2 つ目の手 (入力欄を選んで execCommand)', () => {
  interface FakeElement {
    value: string;
    readOnly?: boolean;
    selectionStart: number;
    selectionEnd: number;
    focus: (options?: FocusOptions) => void;
    select: () => void;
    setSelectionRange: (start: number, end: number) => void;
    remove: () => void;
  }
  /** 起きたことの順 */
  let log: string[];
  let children: FakeElement[];
  let button: { focus: (options?: FocusOptions) => void };
  /** focus に渡された値 */
  let focusOptions: (FocusOptions | undefined)[];
  let doc: {
    activeElement: unknown;
    createElement: (tag: string) => FakeElement;
    execCommand: (cmd: string) => boolean;
  };
  /** execCommand を呼んだ時に選ばれていた字 */
  let copiedText: string | null;
  let exec: () => boolean;
  /** 焦点を閉じ込めるシートの外に置いたときの形: 欄に来た焦点が、ボタンに引き戻される */
  let trapped: boolean;
  /** 欄の選びの形。'all' はふつうの形、'range-only' は select() が効かず setSelectionRange だけ効く形、数は、その字までしか選べない形 */
  let selecting: 'all' | 'range-only' | number;
  const copy = (text: string) =>
    copyBySelection(text, {
      ownerDocument: doc,
      appendChild: (el: FakeElement) => children.push(el),
    } as unknown as HTMLElement);

  beforeEach(() => {
    log = [];
    children = [];
    copiedText = null;
    trapped = false;
    selecting = 'all';
    focusOptions = [];
    exec = () => true;
    button = {
      focus: (options) => {
        focusOptions.push(options);
        log.push('ボタンに焦点');
        doc.activeElement = button;
      },
    };
    doc = {
      activeElement: button,
      createElement: (tag) => {
        expect(tag).toBe('textarea');
        const el: FakeElement = {
          value: '',
          selectionStart: 0,
          selectionEnd: 0,
          focus: (options) => {
            focusOptions.push(options);
            log.push('欄に焦点');
            doc.activeElement = trapped ? button : el;
          },
          select: () => {
            if (selecting !== 'range-only') el.setSelectionRange(0, el.value.length);
          },
          setSelectionRange: (start, end) => {
            el.selectionStart = start;
            el.selectionEnd = typeof selecting === 'number' ? Math.min(end, selecting) : end;
          },
          remove: () => {
            log.push('欄を外す');
            children = children.filter((c) => c !== el);
          },
        };
        return el;
      },
      execCommand: (cmd) => {
        log.push(cmd);
        const el = children.find((c) => c === doc.activeElement);
        copiedText = el ? el.value.slice(el.selectionStart, el.selectionEnd) : null;
        return exec();
      },
    };
  });

  it('渡された所に欄を置き、渡された字を選んでコピーする。焦点を戻してから欄を外す', () => {
    expect(copy(URL_1)).toBe(true);
    expect(copiedText).toBe(URL_1);
    expect(log).toEqual(['欄に焦点', 'copy', 'ボタンに焦点', '欄を外す']);
    expect(children).toEqual([]);
    expect(doc.activeElement).toBe(button);
  });

  it('execCommand が false を返したら、false を返す', () => {
    exec = () => false;
    expect(copy(URL_1)).toBe(false);
    expect(children).toEqual([]);
  });

  it('execCommand が投げても、焦点を戻し、欄を頁に残さない', () => {
    exec = () => {
      throw new Error('made-up');
    };
    expect(() => copy(URL_1)).toThrow('made-up');
    expect(children).toEqual([]);
    expect(doc.activeElement).toBe(button);
  });

  it('欄に焦点が来なければ、ほかの字をコピーしないように execCommand を呼ばず、false を返す', () => {
    trapped = true;
    expect(copy(URL_1)).toBe(false);
    expect(log).not.toContain('copy');
    expect(children).toEqual([]);
  });

  for (const [what, upTo] of [
    ['どこも選ばれていなければ', 0],
    ['字の途中までしか選ばれていなければ', URL_1.length - 1],
  ] as const) {
    it(`欄に焦点があっても、${what}、execCommand を呼ばず、false を返す`, () => {
      selecting = upTo;
      expect(copy(URL_1)).toBe(false);
      expect(log).toEqual(['欄に焦点', 'ボタンに焦点', '欄を外す']);
      expect(children).toEqual([]);
    });
  }

  it('select() が効かないブラウザでも、範囲を渡して全部を選ぶ', () => {
    selecting = 'range-only';
    expect(copy(URL_1)).toBe(true);
    expect(copiedText).toBe(URL_1);
  });

  it('焦点を移すときも戻すときも、シートを動かさない (preventScroll)', () => {
    copy(URL_1);
    expect(focusOptions).toEqual([{ preventScroll: true }, { preventScroll: true }]);
  });

  it('欄は読むだけにする (スマートフォンの文字盤を出さない)', () => {
    exec = () => children[0].readOnly === true;
    expect(copy(URL_1)).toBe(true);
  });
});
