/**
 * 顔のぼかしの Worker との約束 (R-SV-11。#23)。画面の側 (faceBlur.ts) と Worker (faceBlur.worker.ts) が使う。
 * 1 つの Worker には、1 度に 1 つの頼みだけを送る (画面の側が順に並べる)。
 */

export type FaceBlurRequest =
  /** モデルを読み込む (読み込み済みなら、すぐ ready を返す) */
  | { type: 'init'; modelUrl: string }
  /** 画素 (RGBA。width × height × 4 バイト) の顔を見つけて P7 でぼかし、ぼかした画素を返す。pixels は Worker に渡す (transfer) */
  | { type: 'blur'; id: number; width: number; height: number; pixels: ArrayBuffer };

export type FaceBlurResponse =
  /** 読み込みの進み (Worker が動き出した・wasm かモデルを受け取っている)。画面の側は、これが一定の時間来なければ止まったとみなす */
  | { type: 'progress' }
  | { type: 'ready' }
  | { type: 'initError'; message: string }
  | { type: 'done'; id: number; pixels: ArrayBuffer; faces: number }
  | { type: 'error'; id: number; message: string };
