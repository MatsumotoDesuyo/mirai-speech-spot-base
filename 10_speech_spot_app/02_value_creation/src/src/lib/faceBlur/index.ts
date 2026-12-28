/**
 * 上げる画像の顔のぼかし (R-SV-11。#23) の、投稿の画面が使う口。
 * Worker は、使うとき (preload か、最初のぼかし) に作る (読み込んだだけでは何も読まない。サーバーの描画でも安全)。
 */
import { createFaceBlurrer, type FaceBlurWorker } from './faceBlur';
import { YUNET_MODEL_PATH } from './model';

export const faceBlur = createFaceBlurrer({
  // new URL(..., import.meta.url) の形のまま new Worker に渡す (束ねる道具が Worker の入口を見つける形)
  createWorker: () =>
    new Worker(new URL('./faceBlur.worker.ts', import.meta.url), {
      type: 'module',
      name: 'face-blur',
    }) as unknown as FaceBlurWorker,
  modelUrl: () => new URL(YUNET_MODEL_PATH, window.location.href).href,
});

export { FaceBlurError, FACE_BLUR_FAILED_MESSAGE } from './faceBlur';
