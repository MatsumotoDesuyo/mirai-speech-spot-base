/**
 * 手でぼかす画面への頼み (R-SV-11。#23 の PR-3)。純な関数 (画面にも Canvas にも頼らない)。
 *
 * - 取り込みの流れ (imageIntake) が、ぼかせなかった画像を 1 枚ずつ頼む。画面 (ManualBlurEditor) は今の頼みを読み、投稿者の答えを返す。
 * - 答えは 3 つ: 示した所にぼかして付ける (apply)、この画像を付けない (skip)、残りを付けない (skipRest)。
 * - 投稿の画面が閉じた・新しい中身になったら、待っている頼みを止める (cancelAll。ManualBlurCancelled で reject)。その画像は付けない。
 * - 手でぼかすための beforeEncode (createManualBeforeEncode) は、描き直しの口 (compressImage。#25) の中で頼み、
 *   答えが apply のときだけ、示した所に P7 を当ててから JPEG にさせる。ほかの答え・止めたときは投げて、JPEG にさせない (上げない)。
 */
import type { BeforeEncode } from '@/lib/imageCompression';
import { applyP7, type BlurRegion } from '@/lib/faceBlur/p7';
import { MANUAL_BLUR_POLICY } from './policy';

/** 手でぼかす画面に渡す画像 (描き直した後の画素。画面は読むだけで、書き換えない) */
export interface ManualBlurImage {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

export interface ManualBlurRequest {
  id: number;
  image: ManualBlurImage;
  /** 何枚目か (1 から) と、手でぼかす画像の数 */
  index: number;
  total: number;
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

export interface ManualBlurController {
  /** 頼む (1 度に 1 つ。前の頼みが答えられる前に頼まない) */
  request(image: ManualBlurImage, index: number, total: number): Promise<ManualBlurAnswer>;
  /** 今の頼み (無ければ null)。画面が読む */
  current(): ManualBlurRequest | null;
  /** 今の頼みが替わったら知らせる。返り値で知らせを止める */
  subscribe(listener: () => void): () => void;
  /** 画面からの答え (今の頼みの id に当たるときだけ受ける) */
  answer(id: number, answer: ManualBlurAnswer): void;
  /** 待っている頼みを止める (ManualBlurCancelled) */
  cancelAll(): void;
}

export function createManualBlurController(): ManualBlurController {
  let current: ManualBlurRequest | null = null;
  let settle: { resolve: (a: ManualBlurAnswer) => void; reject: (e: unknown) => void } | null = null;
  let nextId = 1;
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach((l) => l());

  const finish = () => {
    current = null;
    settle = null;
    notify();
  };

  return {
    request(image, index, total) {
      if (settle) settle.reject(new ManualBlurCancelled()); // 前の頼みが残っていたら止める (順に頼む約束の外)
      return new Promise<ManualBlurAnswer>((resolve, reject) => {
        current = { id: nextId++, image, index, total };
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
    answer(id, answer) {
      if (!current || current.id !== id || !settle) return;
      const { resolve } = settle;
      finish();
      resolve(answer);
    },
    cancelAll() {
      if (!settle) return;
      const { reject } = settle;
      finish();
      reject(new ManualBlurCancelled());
    },
  };
}

/** 画面がひと息つく (確定の後、ぼかしを当てる前に「ぼかしています...」を描かせる) */
const yieldToPaint = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/**
 * 手でぼかすための beforeEncode。描き直した画素を画面に渡し、投稿者の答えを待つ。
 * - apply: 示した所に P7 を当てて描き戻す (0 か所なら、G2 が許すときだけ、そのまま付ける)。
 * - skip・skipRest: ManualBlurSkipped を投げる (JPEG にしない)。
 * - 止められた・区切りが変わった: 投げる (JPEG にしない)。
 * guard は、画面が閉じた・新しい中身になった後なら投げる (取り込みの流れが渡す)。
 */
export function createManualBeforeEncode(controller: ManualBlurController, index: number, total: number, guard: () => void): BeforeEncode {
  return async (ctx, width, height) => {
    guard();
    const image = ctx.getImageData(0, 0, width, height);
    const answer = await controller.request({ data: image.data, width, height }, index, total);
    guard();
    if (answer.kind !== 'apply') throw new ManualBlurSkipped(answer.kind === 'skipRest');
    if (answer.regions.length === 0) {
      if (!MANUAL_BLUR_POLICY.allowEmptyConfirm) throw new ManualBlurSkipped(false);
      return; // 投稿者が「ぼかさずに付ける」を選んだ (G2)
    }
    await yieldToPaint();
    guard();
    applyP7(image.data, width, height, answer.regions);
    ctx.putImageData(image, 0, 0);
  };
}
