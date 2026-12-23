/**
 * 投稿・編集の画面 (src/components/spot/SpotFormSheet.tsx) を閉じるときに、書いた中身を守る判定 (#130。#48 の J86)。
 * 純な関数 (画面にも DOM にも頼らない)。仕様は 01_design/01_behaviors/SpotPosting.md の「閉じる」。
 *
 * - 外の押し・Esc・✕ は、どれも投稿の画面の onOpenChange(false) に来る。そこで decideClose が、何もしない・問う・すぐ閉じる、に分ける。
 * - 書いた中身があるかは、今の値を、開いた時の初めの値 (initialFormValues) と比べて見る。新規も編集も同じ関数
 *   (新規は空の既定と比べるので「1 つでも書けば」、編集はそのスポットの値と比べるので「元の値から変わったときだけ」になる)。
 * - 共有パスコードは数えない (スポットの中身ではなく、開くたびに打ち直すもの。#130 の計画の P1)。
 * - 投稿・保存の後と「位置を調整」は、親が open を替える道で、onOpenChange を通らないので、ここに来ない (問わない)。
 */
import { DEFAULT_BEST_TIME, DEFAULT_RATING, type CarAccessibility } from '@/lib/constants';
import type { Spot } from '@/types/spot';

/** 投稿・編集の画面の、閉じると消える値 (共有パスコードは入れない) */
export interface SpotFormValues {
  title: string;
  description: string;
  rating: number;
  bestTime: readonly number[];
  audienceAttributes: readonly string[];
  carAccessibility: CarAccessibility | '';
  /** 画像の並び (保存済みの画像は URL、新しい画像はプレビューの URL。並べ替えも違いになる) */
  images: readonly string[];
  /** 「位置を調整」で決めた位置 (調整していなければ null) */
  locationOverride: { lat: number; lng: number } | null;
}

/** 開いた時の初めの値。新規 (editSpot が無い) は空の既定、編集はそのスポットの値。画面の初期化と判定の両方が使う */
export function initialFormValues(editSpot: Spot | null | undefined): SpotFormValues {
  if (!editSpot) {
    return {
      title: '',
      description: '',
      rating: DEFAULT_RATING,
      bestTime: DEFAULT_BEST_TIME,
      audienceAttributes: [],
      carAccessibility: '',
      images: [],
      locationOverride: null,
    };
  }
  return {
    title: editSpot.title,
    description: editSpot.description || '',
    rating: editSpot.rating,
    bestTime: editSpot.best_time || DEFAULT_BEST_TIME,
    audienceAttributes: editSpot.audience_attributes || [],
    carAccessibility: editSpot.car_accessibility,
    images: [...editSpot.images],
    locationOverride: null,
  };
}

/** 2 つの並びが、同じ物を同じ数だけ持つか (順は見ない。時間帯・聴衆は、押して外して押し直すと順が替わるため) */
function sameSet<T>(a: readonly T[], b: readonly T[]): boolean {
  if (a.length !== b.length) return false;
  const rest = [...b];
  for (const x of a) {
    const i = rest.indexOf(x);
    if (i < 0) return false;
    rest.splice(i, 1);
  }
  return true;
}

/** 2 つの並びが、同じ物を同じ順で持つか (画像は並べ替えも違いにする) */
function sameOrder<T>(a: readonly T[], b: readonly T[]): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

/**
 * 閉じると消える中身があるか。今の値が初めの値と 1 つでも違うか、画像を処理している間 (選んだ画像が入りかけている) なら true。
 * 題・説明は字のまま比べる (空白だけでも違いにする)。
 */
export function hasUnsavedInput(current: SpotFormValues, initial: SpotFormValues, processingImages: boolean): boolean {
  if (processingImages) return true;
  if (current.title !== initial.title) return true;
  if (current.description !== initial.description) return true;
  if (current.rating !== initial.rating) return true;
  if (!sameSet(current.bestTime, initial.bestTime)) return true;
  if (!sameSet(current.audienceAttributes, initial.audienceAttributes)) return true;
  if (current.carAccessibility !== initial.carAccessibility) return true;
  if (!sameOrder(current.images, initial.images)) return true;
  if (current.locationOverride !== initial.locationOverride) {
    if (!current.locationOverride || !initial.locationOverride) return true;
    if (current.locationOverride.lat !== initial.locationOverride.lat) return true;
    if (current.locationOverride.lng !== initial.locationOverride.lng) return true;
  }
  return false;
}

/**
 * 問いの「続ける」を押した後、押しを投稿の画面に届かせない時間 (ミリ秒。透明な覆い)。
 * 「続ける」を二度押すと、問いが消えた後の 2 回目の押しが、その下にある投稿の画面の物 (時間帯・聴衆の選び、スコア、
 * 写真の選び場など) に当たり、選びを替えるか、ファイルの選びを開く (#130 の headless の測り。touch で、2 回目が 200 ms 以後なら
 * 時間帯の選びが替わった)。画像の拡大表示を閉じた直後の覆い (BACKGROUND_CLOSE_SHIELD_MS。#58) と同じ長さにする
 * (タッチのダブルタップの 2 回目は 300 ms ほどの内、マウスのダブルクリックは Windows の既定で 500 ms まで)。
 */
export const KEEP_EDITING_SHIELD_MS = 500;

/** 閉じる頼み (外の押し・Esc・✕) を受けたときの分け */
export type CloseDecision = 'ignore' | 'ask' | 'close';

export interface CloseState {
  /** 投稿の画面が開いているか */
  open: boolean;
  /** 手でぼかす流れの間と、その後の守りの間 (PR #127。外の押し・Esc で閉じない) */
  shield: boolean;
  /** 投稿・保存を送っている間 (送信は閉じても裏で続くので、閉じない。#130 の計画の M2) */
  submitting: boolean;
  /** 閉じると消える中身があるか (hasUnsavedInput) */
  unsaved: boolean;
}

/**
 * 閉じる頼みを、何もしない (ignore)・問う (ask)・すぐ閉じる (close) に分ける。
 * 開いていない・守りの間・送信の間は、何もしない (問いも出さない)。それ以外は、中身があれば問い、無ければすぐ閉じる。
 */
export function decideClose({ open, shield, submitting, unsaved }: CloseState): CloseDecision {
  if (!open || shield || submitting) return 'ignore';
  return unsaved ? 'ask' : 'close';
}
