/**
 * 手でぼかす画面への頼み (R-SV-11。#23 の PR-3)。純な関数 (画面にも Canvas にも頼らない)。
 *
 * - 取り込みの流れ (imageIntake) が、ぼかせなかった画像を 1 枚ずつ頼む。画面 (ManualBlurEditor) は今の頼みを読み、投稿者の答えを返す。
 * - 答えは 3 つ: 示した所にぼかして付ける (apply)、この画像を付けない (skip)、残りを付けない (skipRest)。
 * - 答えは、画像が見えてから MANUAL_ANSWER_GUARD_MS より後に始まった押し (pointerdown・キー) のものだけを受ける。
 *   前の画像の確定の二度押し・押しっぱなし・連打・止まっている間に溜まった触れが、見ていない次の画像の答えにならないため
 *   (PR #127 のレビュー 1 回目の必須 1)。示さずに付ける答え (G2) は、MANUAL_EMPTY_ANSWER_GUARD_MS より後 (同じレビューの 2 回目の推奨 1)。
 * - 投稿の画面が閉じた・新しい中身になったら、待っている頼みを止める (cancelAll。ManualBlurCancelled で reject)。その画像は付けない。
 * - 手でぼかすための beforeEncode (createManualBeforeEncode) は、描き直しの口 (compressImage。#25) の中で頼み、
 *   答えが apply のときだけ、示した所に P7 を当ててから JPEG にさせる。ほかの答え・止めたときは投げて、JPEG にさせない (上げない)。
 */
import type { BeforeEncode } from '@/lib/imageCompression';
import { applyP7, type BlurRegion } from '@/lib/faceBlur/p7';
import { MANUAL_BLUR_POLICY } from './policy';

/** 画像が見えてから、答えを受け始めるまでの間 (ms)。二度押しの 2 回目 (ふつう 0.5 秒より短い) を受けない長さ */
export const MANUAL_ANSWER_GUARD_MS = 600;

/**
 * 示さずに付ける答え (「ぼかさずに付ける」。G2) を受け始めるまでの間 (ms)。G2 は、投稿者がその画像を見て、人が写っていないと選ぶ形なので、
 * ほかの答えより長くする。「ぼかさずに付ける」を続けて押したとき (間 1 秒までの二度押し、100 ms ごとに 1 秒ほどの連打) の後の押しが、
 * ほとんど見ていない次の画像を、ぼかさずに付けないため (PR #127 のレビュー 2 回目の推奨 1)。それより長く押し続けるのは、投稿者の選びとして受ける。
 */
export const MANUAL_EMPTY_ANSWER_GUARD_MS = 1500;

/**
 * 手でぼかす流れが終わった後、投稿の画面を外側の押し・Esc で閉じず、投稿の画面の中の物も押させない間 (ms。覆い)。
 * 手でぼかす画面の答えのボタンの二度押し (1 秒まで)・押しっぱなし・連打の後ろの押しが、消えた手でぼかす画面の後ろに当たって、
 * 投稿の画面を閉じ (書いた中身が消える)、または中の物 (投稿のボタンなど) を押さないため (PR #127 のレビュー 2 回目の必須 1)。
 */
export const MANUAL_SHIELD_AFTER_MS = 1200;

/** その答えを受け始めるまでの間 */
export function answerGuardMs(answer: ManualBlurAnswer): number {
  return answer.kind === 'apply' && answer.regions.length === 0 ? MANUAL_EMPTY_ANSWER_GUARD_MS : MANUAL_ANSWER_GUARD_MS;
}

/** 確定の後、元の大きさでぼかせなかった (memory が足りないなど) ときに、画面に出す文言 */
export const MANUAL_BLUR_FAILED_MESSAGE = 'ぼかせなかったため、画像を付けませんでした';

/** 手でぼかす画面に渡す画像 (描き直した後の画素。画面は読むだけで、書き換えない) */
export interface ManualBlurImage {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

/** 何枚目か (1 から) と、手でぼかす画像の数 */
export interface ManualBlurNumber {
  index: number;
  total: number;
}

export interface ManualBlurRequest extends ManualBlurNumber {
  id: number;
  image: ManualBlurImage;
}

export type ManualBlurAnswer =
  | { kind: 'apply'; regions: readonly BlurRegion[] }
  | { kind: 'skip' }
  | { kind: 'skipRest' };

/** 画面が閉じた・新しい中身になったので、頼みを止めた (画面には出さない) */
export class ManualBlurCancelled extends Error {
  constructor() {
    super('manual blur cancelled');
    this.name = 'ManualBlurCancelled';
  }
}

/** 投稿者が「この画像を付けない」「残りを付けない」を選んだ (rest が true なら残りも)。画面には出さない */
export class ManualBlurSkipped extends Error {
  constructor(readonly rest: boolean) {
    super(rest ? 'manual blur: skip the rest' : 'manual blur: skip this image');
    this.name = 'ManualBlurSkipped';
  }
}

/** 確定の後、元の大きさでぼかせなかった (道具の英語の文言を出さない。PR #127 のレビュー 1 回目の推奨 3) */
export class ManualBlurFailed extends Error {
  constructor(options?: { cause?: unknown }) {
    super(MANUAL_BLUR_FAILED_MESSAGE, options);
    this.name = 'ManualBlurFailed';
  }
}

export interface ManualBlurController {
  /** 頼む (1 度に 1 つ。前の頼みが答えられる前に頼まない) */
  request(image: ManualBlurImage, index: number, total: number): Promise<ManualBlurAnswer>;
  /** 今の頼み (無ければ null)。画面が読む */
  current(): ManualBlurRequest | null;
  /** 今の頼みが替わったら知らせる。返り値で知らせを止める */
  subscribe(listener: () => void): () => void;
  /** 画面が、今の頼みの画像を描き終えた (at は performance.now() の時計)。答えは at + answerGuardMs(答え) から受ける */
  shown(id: number, at: number): void;
  /**
   * 画面からの答え。今の頼みの id に当たり、答えの元の押しが始まった時刻 pressedAt (performance.now() の時計) が、
   * 画像が見えた時刻 + answerGuardMs(答え) 以後のときだけ受ける。受けたら true
   */
  answer(id: number, answer: ManualBlurAnswer, pressedAt: number): boolean;
  /** 待っている頼みを止める (ManualBlurCancelled) */
  cancelAll(): void;
}

export function createManualBlurController(): ManualBlurController {
  let current: ManualBlurRequest | null = null;
  let shownAt: number | null = null;
  let settle: { resolve: (a: ManualBlurAnswer) => void; reject: (e: unknown) => void } | null = null;
  let nextId = 1;
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach((l) => l());

  const finish = () => {
    current = null;
    shownAt = null;
    settle = null;
    notify();
  };

  return {
    request(image, index, total) {
      if (settle) settle.reject(new ManualBlurCancelled()); // 前の頼みが残っていたら止める (順に頼む約束の外)
      return new Promise<ManualBlurAnswer>((resolve, reject) => {
        current = { id: nextId++, image, index, total };
        shownAt = null;
        settle = { resolve, reject };
        notify();
      });
    },
    current: () => current,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    shown(id, at) {
      if (current && current.id === id && shownAt === null) shownAt = at;
    },
    answer(id, answer, pressedAt) {
      if (!current || current.id !== id || !settle) return false;
      // 見えていない画像・見えてすぐの押し・見える前に始まった押しは受けない
      if (shownAt === null || !(pressedAt >= shownAt + answerGuardMs(answer))) return false;
      const { resolve } = settle;
      finish();
      resolve(answer);
      return true;
    },
    cancelAll() {
      if (!settle) return;
      const { reject } = settle;
      finish();
      reject(new ManualBlurCancelled());
    },
  };
}

/**
 * 画面がひと息つく: 確定の後、元の大きさにぼかしを当てる (重く、主の thread を止める) 前に、
 * 手でぼかす画面が消えて「手でぼかしています...」が描かれた frame を 1 つ出させる (PR #127 のレビュー 1 回目の推奨 2)。
 * requestAnimationFrame の後の setTimeout は、その frame を描いた後に走る。tab が隠れて frame が来ないときは 250 ms で進む。
 * requestAnimationFrame が無い所 (node の test) では setTimeout だけ。
 */
const yieldToPaint = () =>
  new Promise<void>((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      resolve();
    };
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => setTimeout(finish, 0));
      setTimeout(finish, 250);
    } else {
      setTimeout(finish, 0);
    }
  });

/**
 * 手でぼかすための beforeEncode。描き直した画素を画面に渡し、投稿者の答えを待つ。
 * - apply: 示した所に P7 を当てて描き戻す (0 か所なら、G2 が許すときだけ、そのまま付ける)。当てる所の失敗は ManualBlurFailed。
 * - skip・skipRest: ManualBlurSkipped を投げる (JPEG にしない)。
 * - 止められた・区切りが変わった: 投げる (JPEG にしない)。
 * numbering は、画面に出す直前に 1 回呼ぶ (何枚目かを決める。画面に出す前に失敗した画像は数えない)。
 * guard は、画面が閉じた・新しい中身になった後なら投げる (取り込みの流れが渡す)。
 */
export function createManualBeforeEncode(
  controller: ManualBlurController,
  numbering: () => ManualBlurNumber,
  guard: () => void,
): BeforeEncode {
  return async (ctx, width, height) => {
    guard();
    let image: ImageData;
    try {
      image = ctx.getImageData(0, 0, width, height);
    } catch (e) {
      throw new ManualBlurFailed({ cause: e });
    }
    const { index, total } = numbering();
    const answer = await controller.request({ data: image.data, width, height }, index, total);
    guard();
    if (answer.kind !== 'apply') throw new ManualBlurSkipped(answer.kind === 'skipRest');
    if (answer.regions.length === 0) {
      if (!MANUAL_BLUR_POLICY.allowEmptyConfirm) throw new ManualBlurSkipped(false);
      return; // 投稿者が「ぼかさずに付ける」を選んだ (G2)
    }
    await yieldToPaint();
    guard();
    try {
      applyP7(image.data, width, height, answer.regions);
      ctx.putImageData(image, 0, 0);
    } catch (e) {
      throw new ManualBlurFailed({ cause: e });
    }
  };
}
