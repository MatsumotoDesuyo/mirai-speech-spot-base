/**
 * 地図の頁 (src/components/map/MapView.tsx) の、スポットの一覧の読み込みの流れ (#153)。
 * React に頼らない形にして、テストで留める。仕様は 01_design/01_behaviors/MapView.md の「スポットの一覧を読めなかったとき」。
 *
 * - 一覧を読めなかったら知らせ (failed) を出し、「もう一度読み込む」(retry) で読み直せる。前の一覧は消さない。
 * - 読み込みには、始めた順の番号を付ける。重なって、先に始めたものの答えが後から届いても、新しい一覧と知らせを上書きしない。
 *   一覧と知らせは別々に比べる: 後に始めたものが先に失敗していたら、先に始めたものの一覧は (今のより新しければ) 出すが、知らせは残す
 *   (投稿の前に始めた答えで知らせを消すと、投稿が出ていないのに読めたように見えるため)。
 * - 静かな読み込み (詳しい表示を閉じた後と、「編集する」を押した時) の失敗は、無かったものとして扱う: 新しく知らせず、
 *   もう出ている知らせも消さない。読めたときは、ほかと同じに一覧を替えて知らせを消す。
 * - 共有のリンク (?spot=) で開いた頁の最初の読み込みが失敗したら、「もう一度読み込む」で読めた時に、そのスポットを開く (1 回だけ)。
 *   その前に新規登録を開いていたら、開かない (dropShared。URL の ?spot= もその時に消える)。最初の読み込みが読めたときは、いつも開く。
 */
import type { Spot } from '@/types/spot';

/** 一覧の読み込みの答え。読めなければ error が入る (投げない) */
export interface SpotListAnswer {
  data: Spot[] | null;
  error: unknown;
}

/** 読めなかったことの知らせの状態 */
export interface SpotListNotice {
  /** 知らせを出すか */
  failed: boolean;
  /**
   * 字を出し直すための番号。「もう一度読み込む」の答えが届いても知らせが残るときだけ増やし、読み上げにもう一度届ける。
   * 出ている間のほかの読み直しの失敗では増やさない (画面を閉じて知らせがまた出た直後に失敗すると、二重に読まれるため)
   */
  announcement: number;
  /** 「もう一度読み込む」の答えを待っている間 */
  retrying: boolean;
}

export const INITIAL_SPOT_LIST_NOTICE: SpotListNotice = { failed: false, announcement: 0, retrying: false };

/** 知らせの文言とボタン (MO の決め。#153) */
export const SPOT_LIST_FAILED_MESSAGE = 'スポットを読み込めませんでした';
export const SPOT_LIST_RETRY_LABEL = 'もう一度読み込む';

export interface SpotListLoaderDeps {
  /** 一覧を読む。失敗は投げずに error で返す約束 (投げると、「もう一度読み込む」が押せないまま止まる) */
  fetchList: () => Promise<SpotListAnswer>;
  setSpots: (spots: Spot[]) => void;
  /** 知らせの状態の、変える所だけを渡す */
  updateNotice: (patch: Partial<SpotListNotice>) => void;
}

/** 共有のリンクのスポットを開いて、地図を寄せる手 */
export type OpenSharedSpot = (spot: Spot) => void;

export interface SpotListLoader {
  /** 頁を開いた時の最初の読み込み。返す手を呼ぶと (頁を離れた時)、まだ届いていない答えを捨てる */
  start(sharedSpotId: string | null | undefined, openShared: OpenSharedSpot): () => void;
  /**
   * 「もう一度読み込む」。答えを待つ間の押しは受けない。
   * 読めなかったことは中で受けて知らせるので、呼ぶ所は void で待たない (openShared の誤りは、start と同じく受けていない)
   */
  retry(openShared: OpenSharedSpot): Promise<void>;
  /** 投稿・編集の後、投稿・編集の画面を閉じた後、詳しい表示を閉じた後 (quiet) の読み直し */
  refresh(options?: { quiet?: boolean }): Promise<void>;
  /** 呼ぶ側が自分で読む静かな読み込み (「編集する」) を始める。返す手に、読めた一覧を渡す (読めなければ呼ばない) */
  beginQuiet(): (spots: Spot[]) => void;
  /** 新規登録を開いた: 「もう一度読み込む」で、共有のリンクのスポットを開かない */
  dropShared(): void;
}

export function createSpotListLoader(deps: SpotListLoaderDeps): SpotListLoader {
  const { fetchList, setSpots, updateNotice } = deps;
  /** 始めた読み込みの数 (= 一番新しい番号) */
  let started = 0;
  /** 今出ている一覧の番号 */
  let listFrom = 0;
  /** 今の知らせ (出すか消すか) を決めた読み込みの番号 */
  let noticeFrom = 0;
  let announcement = 0;
  /** 答えを待っている「もう一度読み込む」の押し (待っていなければ null) */
  let waitingPress: object | null = null;
  /** 頁を開いている間の印。離れると替わり、前の印で始めた読み込みの答えは捨てる */
  let visit = 0;
  /** 「もう一度読み込む」で開く、共有のリンクのスポットの id */
  let sharedSpotId: string | null = null;

  const succeed = (id: number, spots: Spot[]) => {
    if (id > listFrom) {
      listFrom = id;
      setSpots(spots);
    }
    if (id > noticeFrom) {
      noticeFrom = id;
      // 知らせを消したら、押しの待ちも終わりにする。答えが返らないままでも、次に出る知らせのボタンを押せるように
      waitingPress = null;
      updateNotice({ failed: false, retrying: false });
    }
  };

  const fail = (id: number) => {
    if (id < noticeFrom) return;
    noticeFrom = id;
    updateNotice({ failed: true });
  };

  /** 1 回読んで、一覧と知らせに当てる。読めて、頁をまだ開いていれば true */
  const read = async (quiet: boolean): Promise<{ ok: true; spots: Spot[] } | { ok: false }> => {
    started += 1;
    const id = started;
    const startedVisit = visit;
    const { data, error } = await fetchList();
    if (error) console.error('Error fetching spots:', JSON.stringify(error, null, 2));
    if (visit !== startedVisit) return { ok: false };
    if (error) {
      if (!quiet) fail(id);
      return { ok: false };
    }
    const spots = data || [];
    succeed(id, spots);
    return { ok: true, spots };
  };

  const openIfListed = (spotId: string | null, spots: Spot[], openShared: OpenSharedSpot) => {
    const target = spotId ? spots.find((s) => s.id === spotId) : undefined;
    if (target) openShared(target);
  };

  return {
    start(initialSpotId, openShared) {
      const spotId = initialSpotId || null;
      sharedSpotId = spotId;
      visit += 1;
      const firstRead = async () => {
        const result = await read(false);
        if (!result.ok) return;
        sharedSpotId = null;
        openIfListed(spotId, result.spots, openShared);
      };
      // 待つ所 (fetchList) は投げない。開いて地図を寄せる所 (openShared) の誤りは、受けていない (ブラウザの console に出るだけ。#10)
      void firstRead();
      return () => {
        visit += 1;
      };
    },

    async retry(openShared) {
      if (waitingPress) return;
      const press = {};
      waitingPress = press;
      updateNotice({ retrying: true });
      const result = await read(false);
      // まだこの押しを待っていれば、知らせは残っている (消えていれば、succeed が待ちを終わりにしている)
      if (waitingPress === press) {
        waitingPress = null;
        announcement += 1;
        updateNotice({ retrying: false, announcement });
      }
      if (!result.ok) return;
      const spotId = sharedSpotId;
      sharedSpotId = null;
      openIfListed(spotId, result.spots, openShared);
    },

    async refresh({ quiet = false } = {}) {
      await read(quiet);
    },

    beginQuiet() {
      started += 1;
      const id = started;
      return (spots) => succeed(id, spots);
    },

    dropShared() {
      sharedSpotId = null;
    },
  };
}
