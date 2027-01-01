/**
 * 振る舞いテスト: 地図の頁の、スポットの一覧の読み込みの流れ (#153)
 *
 * 仕様根拠:
 *   - BrowseMap の UC-BM-E01 (一覧を読めなかったら知らせ、もう一度読める)
 *   - MapView の「スポットの一覧を読めなかったとき」(Issue #153 の MO の決めと、計画の承認)
 *
 * 流れ (src/lib/spotListLoader.ts) は React に頼らない。一覧の読み込みは、答えを test が好きな順に返せる偽物にし、
 * 画面に出る一覧と知らせは、流れが渡したものを頁と同じ形で重ねて見る。
 * 頁の配線 (知らせの置き場、どの操作がどの読み込みを呼ぶか、地図の寄せ) は、本物のブラウザで確かめた (#153 の PR の本文)。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createSpotListLoader,
  INITIAL_SPOT_LIST_NOTICE,
  SPOT_LIST_FAILED_MESSAGE,
  SPOT_LIST_RETRY_LABEL,
  type SpotListAnswer,
  type SpotListLoader,
  type SpotListNotice,
} from '@/lib/spotListLoader';
import type { Spot } from '@/types/spot';

const spot = (id: string): Spot => ({
  id,
  title: `作り物のスポット ${id}`,
  description: null,
  rating: 5,
  best_time: null,
  lat: 0,
  lng: 0,
  audience_attributes: null,
  car_accessibility: 'allowed',
  images: [],
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
});

const A = spot('a');
const B = spot('b');

/** 始まった読み込み (始めた順)。test が答えを返す */
let reads: { ok: (spots: Spot[]) => Promise<void>; ng: () => Promise<void> }[];
/** 画面に出た一覧の移り (最後が今) */
let lists: Spot[][];
/** 知らせの移り (最後が今) */
let notices: SpotListNotice[];
let openShared: ReturnType<typeof vi.fn<(spot: Spot) => void>>;
let loader: SpotListLoader;

const shown = () => lists[lists.length - 1].map((s) => s.id);
const notice = () => notices[notices.length - 1];

/** 答えを待っている流れを、止まる所まで進める */
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** 頁を開き、最初の読み込みで A が出た所から始める (読み込みは reads[0]) */
async function openWithA() {
  loader.start(null, openShared);
  await reads[0].ok([A]);
  expect(shown()).toEqual(['a']);
}

describe('スポットの一覧の読み込みの流れ', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    reads = [];
    lists = [[]];
    notices = [INITIAL_SPOT_LIST_NOTICE];
    openShared = vi.fn<(spot: Spot) => void>();
    loader = createSpotListLoader({
      fetchList: () =>
        new Promise<SpotListAnswer>((resolve) => {
          const answer = (value: SpotListAnswer) => {
            resolve(value);
            return settle();
          };
          reads.push({
            ok: (spots) => answer({ data: spots, error: null }),
            ng: () => answer({ data: null, error: { status: 500 } }),
          });
        }),
      setSpots: (spots) => lists.push(spots),
      updateNotice: (patch) => notices.push({ ...notice(), ...patch }),
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('文言とボタンは、MO の決めの字のまま', () => {
    expect(SPOT_LIST_FAILED_MESSAGE).toBe('スポットを読み込めませんでした');
    expect(SPOT_LIST_RETRY_LABEL).toBe('もう一度読み込む');
  });

  describe('頁を開いた時', () => {
    it('読めたら一覧を出し、知らせは一度も出さない', async () => {
      await openWithA();
      expect(notices.some((n) => n.failed || n.retrying)).toBe(false);
      expect(openShared).not.toHaveBeenCalled();
    });

    it('スポットが 1 つも無いのは、失敗ではない (知らせを出さない)', async () => {
      loader.start(null, openShared);
      await reads[0].ok([]);
      expect(lists).toHaveLength(2);
      expect(shown()).toEqual([]);
      expect(notice().failed).toBe(false);
    });

    it('読めなかったら知らせを出し、console にも出す', async () => {
      loader.start(null, openShared);
      expect(notice().failed).toBe(false);
      await reads[0].ng();
      expect(notice()).toMatchObject({ failed: true, retrying: false });
      expect(lists).toHaveLength(1);
      expect(console.error).toHaveBeenCalledTimes(1);
    });

    it('答えが届く前に頁を離れたら、読めても読めなくても何も変えない', async () => {
      const leave = loader.start('a', openShared);
      leave();
      await reads[0].ok([A]);
      expect(lists).toHaveLength(1);
      expect(openShared).not.toHaveBeenCalled();

      const leaveAgain = loader.start('a', openShared);
      leaveAgain();
      await reads[1].ng();
      expect(notice().failed).toBe(false);
    });

    it('離れてすぐ開き直したら (開発の StrictMode も同じ)、後の読み込みの答えだけで動き、スポットを開くのも 1 回', async () => {
      loader.start('a', openShared)();
      loader.start('a', openShared);
      await reads[0].ok([A]);
      expect(lists).toHaveLength(1);
      await reads[1].ok([A, B]);
      expect(shown()).toEqual(['a', 'b']);
      expect(openShared.mock.calls).toEqual([[A]]);
    });
  });

  describe('「もう一度読み込む」', () => {
    beforeEach(async () => {
      loader.start(null, openShared);
      await reads[0].ng();
    });

    it('待つ間は知らせを出したまま、ボタンを待ちの形にし、読めたら一覧を出して知らせを消す', async () => {
      const done = loader.retry(openShared);
      expect(notice()).toMatchObject({ failed: true, retrying: true });
      await reads[1].ok([A]);
      await done;
      expect(shown()).toEqual(['a']);
      expect(notice()).toMatchObject({ failed: false, retrying: false });
    });

    it('また読めなかったら、ボタンを戻し、字を出し直す (読み上げにもう一度届ける)', async () => {
      const before = notice().announcement;
      const done = loader.retry(openShared);
      expect(notice().announcement).toBe(before);
      await reads[1].ng();
      await done;
      expect(notice()).toEqual({ failed: true, retrying: false, announcement: before + 1 });
    });

    it('知らせが出ている間に、ほかの読み直しが失敗しても、字は出し直さない (二重に読み上げない)', async () => {
      const before = notice().announcement;
      void loader.refresh();
      await reads[1].ng();
      expect(notice()).toEqual({ failed: true, retrying: false, announcement: before });
    });

    it('答えが返らないまま、後の読み直しで知らせが消えたら、次に出た知らせのボタンは押せる。遅れた前の答えは、次の押しの待ちを終わらせない', async () => {
      void loader.retry(openShared); // reads[1]。返らない
      void loader.refresh({ quiet: true });
      await reads[2].ok([A]);
      expect(notice()).toMatchObject({ failed: false, retrying: false });
      void loader.refresh();
      await reads[3].ng();
      expect(notice()).toMatchObject({ failed: true, retrying: false });

      void loader.retry(openShared);
      expect(reads).toHaveLength(5);
      const waiting = notice();
      expect(waiting).toMatchObject({ failed: true, retrying: true });
      await reads[1].ng();
      expect(notice()).toEqual(waiting);
      await reads[4].ok([A, B]);
      expect(notice()).toMatchObject({ failed: false, retrying: false });
      expect(shown()).toEqual(['a', 'b']);
    });

    it('待つ間に連打しても、読み込みは 1 つ。答えが届いた後は、また押せる', async () => {
      const presses = [loader.retry(openShared), loader.retry(openShared), loader.retry(openShared)];
      expect(reads).toHaveLength(2);
      await reads[1].ng();
      await Promise.all(presses);
      void loader.retry(openShared);
      expect(reads).toHaveLength(3);
      await reads[2].ok([A]);
      expect(notice()).toMatchObject({ failed: false, retrying: false });
    });
  });

  describe('読み直し (投稿・編集の後、投稿・編集の画面を閉じた後)', () => {
    beforeEach(openWithA);

    it('読めたら、一覧を替える', async () => {
      void loader.refresh();
      await reads[1].ok([A, B]);
      expect(shown()).toEqual(['a', 'b']);
      expect(notice().failed).toBe(false);
    });

    it('読めなかったら知らせを出し、前の一覧は消さない', async () => {
      void loader.refresh();
      await reads[1].ng();
      expect(notice().failed).toBe(true);
      expect(lists).toHaveLength(2);
      expect(shown()).toEqual(['a']);
    });
  });

  describe('静かな読み込み (詳しい表示を閉じた後、「編集する」を押した時)', () => {
    beforeEach(openWithA);

    it('詳しい表示を閉じた後の失敗では、新しく知らせない。前の一覧も残る。console には出す', async () => {
      void loader.refresh({ quiet: true });
      await reads[1].ng();
      expect(notice().failed).toBe(false);
      expect(shown()).toEqual(['a']);
      expect(console.error).toHaveBeenCalledTimes(1);
    });

    it('もう出ている知らせは、失敗では消さず、読めたら消す', async () => {
      void loader.refresh();
      await reads[1].ng();
      void loader.refresh({ quiet: true });
      await reads[2].ng();
      expect(notice()).toMatchObject({ failed: true });
      void loader.refresh({ quiet: true });
      await reads[3].ok([A, B]);
      expect(notice().failed).toBe(false);
      expect(shown()).toEqual(['a', 'b']);
    });

    it('失敗は無かったものとして扱う: 先に始めた読み込みの失敗が後から届いたら、それは知らせる', async () => {
      void loader.refresh();
      void loader.refresh({ quiet: true });
      await reads[2].ng();
      await reads[1].ng();
      expect(notice().failed).toBe(true);
    });

    it('押して待つ間に始めた静かな読み込みが失敗しても、押した分が読めたら知らせが消える', async () => {
      void loader.refresh();
      await reads[1].ng();
      void loader.retry(openShared);
      void loader.refresh({ quiet: true });
      await reads[3].ng();
      expect(notice()).toMatchObject({ failed: true, retrying: true });
      await reads[2].ok([A, B]);
      expect(notice()).toMatchObject({ failed: false, retrying: false });
      expect(shown()).toEqual(['a', 'b']);
    });

    it('「編集する」で読めた一覧も、替えて、知らせを消す', async () => {
      void loader.refresh();
      await reads[1].ng();
      const applyList = loader.beginQuiet();
      applyList([A, B]);
      expect(shown()).toEqual(['a', 'b']);
      expect(notice().failed).toBe(false);
    });
  });

  describe('読み込みが重なったとき', () => {
    beforeEach(openWithA);

    it('先に始めた答えが先に届いたら、どちらも順に出す', async () => {
      void loader.refresh();
      void loader.refresh();
      await reads[1].ok([B]);
      expect(shown()).toEqual(['b']);
      await reads[2].ok([A, B]);
      expect(shown()).toEqual(['a', 'b']);
    });

    it('後に始めたものが先に読めていたら、先に始めた古い一覧は捨てる', async () => {
      void loader.refresh();
      void loader.refresh();
      await reads[2].ok([A, B]);
      await reads[1].ok([A]);
      expect(shown()).toEqual(['a', 'b']);
      expect(notice().failed).toBe(false);
    });

    it('後に始めたものが先に読めていたら、先に始めたものの失敗は知らせない', async () => {
      void loader.refresh();
      void loader.refresh();
      await reads[2].ok([A, B]);
      await reads[1].ng();
      expect(notice().failed).toBe(false);
      expect(shown()).toEqual(['a', 'b']);
    });

    it('後に始めたものが先に失敗していたら、先に始めた一覧は出すが、知らせは残す', async () => {
      void loader.refresh();
      void loader.refresh();
      await reads[2].ng();
      await reads[1].ok([B]);
      expect(shown()).toEqual(['b']);
      expect(notice().failed).toBe(true);
    });

    it('後に始めたものが先に失敗していたら、先に始めたものの失敗で、もう一度は知らせない', async () => {
      void loader.refresh();
      void loader.refresh();
      await reads[2].ng();
      const before = notices.length;
      await reads[1].ng();
      expect(notices).toHaveLength(before);
      expect(notice().failed).toBe(true);
    });

    it('「編集する」の古い一覧も、後に始めたものが読めていたら捨てる。逆も同じ', async () => {
      const applyOld = loader.beginQuiet();
      void loader.refresh();
      await reads[1].ok([A, B]);
      applyOld([A]);
      expect(shown()).toEqual(['a', 'b']);

      void loader.refresh();
      const applyNew = loader.beginQuiet();
      applyNew([B]);
      await reads[2].ok([A]);
      expect(shown()).toEqual(['b']);
    });

    it('「編集する」の番号は、始めた時のもの: 答えを先に当てても、後に始めた読み直しの一覧は捨てない', async () => {
      const applyOld = loader.beginQuiet();
      void loader.refresh();
      applyOld([A]);
      await reads[1].ok([A, B]);
      expect(shown()).toEqual(['a', 'b']);
    });

    it('「もう一度読み込む」を待つ間に、後の読み直しが読めたら知らせを消し、遅れた失敗では出し直さない', async () => {
      void loader.refresh();
      await reads[1].ng();
      const done = loader.retry(openShared);
      void loader.refresh();
      await reads[3].ok([A, B]);
      expect(notice()).toMatchObject({ failed: false, retrying: false });
      await reads[2].ng();
      await done;
      expect(notice()).toMatchObject({ failed: false, retrying: false });
      expect(shown()).toEqual(['a', 'b']);
    });
  });

  describe('共有のリンク (?spot=) のスポット', () => {
    it('最初の読み込みで読めたら開く。その後の読み直しでは、もう開かない', async () => {
      loader.start('b', openShared);
      await reads[0].ok([A, B]);
      expect(openShared.mock.calls).toEqual([[B]]);
      void loader.refresh();
      await reads[1].ng();
      void loader.retry(openShared);
      await reads[2].ok([A, B]);
      expect(openShared).toHaveBeenCalledTimes(1);
    });

    it('最初の読み込みが失敗したら、「もう一度読み込む」で読めた時に開く。1 回だけ', async () => {
      loader.start('b', openShared);
      await reads[0].ng();
      void loader.retry(openShared);
      await reads[1].ng();
      expect(openShared).not.toHaveBeenCalled();
      void loader.retry(openShared);
      await reads[2].ok([A, B]);
      expect(openShared.mock.calls).toEqual([[B]]);

      void loader.refresh();
      await reads[3].ng();
      void loader.retry(openShared);
      await reads[4].ok([A, B]);
      expect(openShared).toHaveBeenCalledTimes(1);
    });

    it('一覧に無いスポットなら、何も開かない', async () => {
      loader.start('gone', openShared);
      await reads[0].ng();
      void loader.retry(openShared);
      await reads[1].ok([A, B]);
      expect(openShared).not.toHaveBeenCalled();
      expect(notice().failed).toBe(false);
    });

    it('押す前に新規登録を開いていたら、一覧だけを替えて、開かない', async () => {
      loader.start('b', openShared);
      await reads[0].ng();
      loader.dropShared();
      void loader.retry(openShared);
      await reads[1].ok([A, B]);
      expect(shown()).toEqual(['a', 'b']);
      expect(openShared).not.toHaveBeenCalled();
    });

    it('押した後の待ちの間に新規登録を開いても、開かない', async () => {
      loader.start('b', openShared);
      await reads[0].ng();
      void loader.retry(openShared);
      loader.dropShared();
      await reads[1].ok([A, B]);
      expect(shown()).toEqual(['a', 'b']);
      expect(openShared).not.toHaveBeenCalled();
    });

    it('最初の読み込みが読めたときは、待つ間に新規登録を開いていても開く (#153 の前からの動きのまま)', async () => {
      loader.start('b', openShared);
      loader.dropShared();
      await reads[0].ok([A, B]);
      expect(openShared.mock.calls).toEqual([[B]]);
    });
  });
});
