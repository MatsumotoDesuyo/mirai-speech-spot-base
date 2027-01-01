/**
 * 振る舞いテスト: スポットの詳しい表示の、共有のリンクのコピーの流れ (#154)
 *
 * 仕様根拠:
 *   - SpotDetail の「共有」
 *   - #154 の受け入れ条件: コピーできなかったときに「コピーしました！」と出ない。気づけて、リンクを手に入れられる。
 *     コピーできたときの見た目と動きは変わらない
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

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    views = [IDLE_SHARE];
    writeText = vi.fn<SpotShareDeps['writeText']>().mockResolvedValue(undefined);
    bySelection = vi.fn<SpotShareDeps['copyBySelection']>().mockReturnValue(true);
    deps = { writeText, copyBySelection: bySelection, update: (next) => views.push(next(view())) };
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

      it(`待つ間に回が進んだ後に届いた${ok ? '成功' : '失敗'}は、画面に出さず、次の回の知らせも消さない`, async () => {
        let settle = () => {};
        writeText.mockImplementation(
          () => new Promise((resolve, reject) => (settle = ok ? resolve : () => reject(denied()))),
        );
        bySelection.mockReturnValue(false);
        const pending = press();
        const next: ShareView = { visit: VISIT + 1, kind: 'failed', url: 'https://example.test/?spot=2', attempt: 1 };
        views.push(next);
        settle();
        await pending;
        vi.advanceTimersByTime(COPIED_MARK_MS);
        expect(view()).toBe(next);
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
  type FakeElement = { value?: string; readOnly?: boolean; focus: () => void; select: () => void; remove: () => void };
  /** 起きたことの順 */
  let log: string[];
  let children: FakeElement[];
  let button: { focus: () => void };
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
    exec = () => true;
    let selected: FakeElement | null = null;
    button = {
      focus: () => {
        log.push('ボタンに焦点');
        doc.activeElement = button;
      },
    };
    doc = {
      activeElement: button,
      createElement: (tag) => {
        expect(tag).toBe('textarea');
        const el: FakeElement = {
          focus: () => {
            log.push('欄に焦点');
            doc.activeElement = trapped ? button : el;
          },
          select: () => {
            selected = el;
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
        copiedText = doc.activeElement === selected ? (selected?.value ?? null) : null;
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

  it('欄は読むだけにする (スマートフォンの文字盤を出さない)', () => {
    exec = () => children[0].readOnly === true;
    expect(copy(URL_1)).toBe(true);
  });
});
