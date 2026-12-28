/**
 * 投稿の画面 (SpotFormSheet) が画像を受け取る流れの組み立て (R-SV-10・R-SV-11。#23)。
 * 部品 (描き直し・顔のぼかしの道具・手でぼかす画面への頼み) を、受け取る流れ (imageIntake) につなぐ。
 * 投稿の画面から外に出し、node の test で、本物のつなぎを留める (PR #127 のレビュー 1 回目の任意 4。#48 の J81)。
 *
 * - 自動: 描き直しの口 (beforeEncode) で、道具に頼む直前に guard を呼ぶ (画面が閉じた・新しい中身になった後は、道具に頼まない)。
 * - 自動でぼかせなかった画像 (FaceBlurError) だけを、手でぼかす画面に回す。「やめる」で入るかは policy (G1)。
 * - 手でぼかす画面で付けないと選んだ (ManualBlurSkipped)・頼みが止められた (ManualBlurCancelled) ときは、文言を出さない。
 */
import type { CompressImageOptions } from '@/lib/imageCompression';
import { FaceBlurError, type FaceBlurrer } from '@/lib/faceBlur/faceBlur';
import { createImageIntake, type ImageIntake } from '@/lib/imageIntake';
import {
  createManualBeforeEncode,
  ManualBlurCancelled,
  ManualBlurSkipped,
  type ManualBlurController,
} from '@/lib/manualBlur/controller';
import { MANUAL_BLUR_POLICY } from '@/lib/manualBlur/policy';

export interface SpotImageIntakeParts {
  /** 描き直し (compressImage) */
  compress: (file: File, options: CompressImageOptions) => Promise<File>;
  /** 顔のぼかしの道具 */
  faceBlur: FaceBlurrer;
  /** 手でぼかす画面への頼み */
  manualBlur: ManualBlurController;
  /** 手でぼかす画面に入る条件 (既定は MANUAL_BLUR_POLICY。test が替える) */
  policy?: { enterOnLoadCancel: boolean };
}

export function createSpotImageIntake({
  compress,
  faceBlur,
  manualBlur,
  policy = MANUAL_BLUR_POLICY,
}: SpotImageIntakeParts): ImageIntake {
  return createImageIntake({
    processFile: (file, guard) =>
      compress(file, {
        beforeEncode: (ctx, width, height) => {
          guard();
          return faceBlur.beforeEncode(ctx, width, height);
        },
      }),
    preload: () => faceBlur.preload(),
    whenReady: () => faceBlur.whenReady(),
    release: () => faceBlur.release(),
    processManually: (file, guard, numbering) =>
      compress(file, { beforeEncode: createManualBeforeEncode(manualBlur, numbering, guard) }),
    isBlurFailure: (e) => e instanceof FaceBlurError,
    isManualSkip: (e) =>
      e instanceof ManualBlurSkipped ? { rest: e.rest } : e instanceof ManualBlurCancelled ? { rest: true } : null,
    cancelManual: () => manualBlur.cancelAll(),
    manualOnLoadCancel: policy.enterOnLoadCancel,
  });
}
