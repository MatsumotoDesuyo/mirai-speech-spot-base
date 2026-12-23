/**
 * 上げる画像の顔を、ブラウザの中で見つけてぼかす (R-SV-11。#23)。画面の側の手。
 *
 * - 描き直しの差し込み口 (compressImage の beforeEncode。#25) に差し込む。口が受けるのは、向きを当てて長辺 1920px に縮めた後の Canvas。
 * - 顔を見つける (YuNet) とぼかす (P7) は Worker の中で行う (画面を固めない)。runtime (onnxruntime-web の wasm) とモデルは、
 *   自分の origin から読む (外の取得先を持たない)。
 * - 1 枚ずつ順に行う (memory の山を抑える。長辺 1920px の 1 回の推論で百数十 MB を使うため。#23 の計画の 3)。
 * - ぼかせなかったとき (MO の決め G: #23 の 7956969300。手でぼかすモードは後の PR):
 *   - モデル・runtime が読めない (取得の誤り・Worker が落ちる): 1 回だけ読み直す。だめなら FaceBlurError (その画像は付けない)。
 *     読み込み (wasm とモデルの取得と session を作るまで) は時間で切らない。遅い回線でも、取り終えるまで待つ
 *     (時間で切ると、取りかけを捨てて取り直すので、遅い回線では何度やっても付けられなくなる。PR #116 のレビュー 1 回目の推奨 1)。
 *   - 1 枚のぼかし (読み込んだ後の推論とぼかし) が 60 秒を超える・Worker が落ちる・誤りを返す:
 *     FaceBlurError (その Worker は捨て、次の画像は新しく読む)。
 *   FaceBlurError は compressImage からそのまま投げられ、画像は JPEG にならない (上げない)。
 * - 見落とし・誤ってぼかすことは受け入れる (MO の決め: 確かめの画面は作らない。#23 の 7954669294)。
 */
import type { BeforeEncode } from '@/lib/imageCompression';
import type { FaceBlurRequest, FaceBlurResponse } from './protocol';

/** 投稿の画面に出す文言 */
export const FACE_BLUR_FAILED_MESSAGE = '顔をぼかせなかったため、画像を付けませんでした';
/** 1 枚のぼかし (読み込んだ後の推論とぼかし) を待つ長さ。読み込みは時間で切らない */
export const FACE_BLUR_TIMEOUT_MS = 60_000;
/** モデル・runtime の読み込みを試す回数 (1 回目 + 読み直し 1 回) */
export const FACE_BLUR_LOAD_ATTEMPTS = 2;

export class FaceBlurError extends Error {
  constructor(options?: { cause?: unknown }) {
    super(FACE_BLUR_FAILED_MESSAGE, options);
    this.name = 'FaceBlurError';
  }
}

/** Worker の要るところだけ (テストでは偽物を渡す) */
export interface FaceBlurWorker {
  postMessage(message: FaceBlurRequest, transfer?: Transferable[]): void;
  terminate(): void;
  onmessage: ((event: { data: FaceBlurResponse }) => void) | null;
  onerror: ((event: unknown) => void) | null;
}

export interface FaceBlurrer {
  /** compressImage の beforeEncode に渡す口 */
  beforeEncode: BeforeEncode;
  /** 投稿の画面を開いたときに、裏で読み込みを始める (誤りは、ぼかすときにもう一度試すので、ここでは投げない) */
  preload(): void;
  /** 読み込み終わるまで待つ (読み込めなければ FaceBlurError。読み直しは 1 回) */
  whenReady(): Promise<void>;
  /** 投稿の画面を閉じたときに、Worker を捨てて memory を返す (待っている頼みは FaceBlurError になる) */
  release(): void;
}

export interface FaceBlurrerOptions {
  createWorker: () => FaceBlurWorker;
  /** モデルの URL (自分の origin の下) */
  modelUrl: () => string;
  timeoutMs?: number;
  loadAttempts?: number;
}

class TimeoutError extends Error {
  constructor() {
    super('face blur worker timed out');
    this.name = 'TimeoutError';
  }
}

export function createFaceBlurrer(options: FaceBlurrerOptions): FaceBlurrer {
  const timeoutMs = options.timeoutMs ?? FACE_BLUR_TIMEOUT_MS;
  const loadAttempts = options.loadAttempts ?? FACE_BLUR_LOAD_ATTEMPTS;
  /** 読み込み済みの Worker (読み込み中なら、その約束) */
  let ready: Promise<FaceBlurWorker> | null = null;
  let current: FaceBlurWorker | null = null;
  /** 読み込み中の Worker (release で止めるため) */
  const loading = new Set<FaceBlurWorker>();
  /** 捨てた Worker (2 度捨てない・捨てた Worker に頼まない) */
  const dropped = new WeakSet<FaceBlurWorker>();
  /** release のたびに増える。release の前に始めた読み込みの Worker は使わない */
  let generation = 0;
  /** 待っている頼みを、Worker を捨てたときに止める手 */
  const aborts = new Map<FaceBlurWorker, Set<(e: unknown) => void>>();
  let queue: Promise<unknown> = Promise.resolve();
  let nextId = 1;

  function drop(worker: FaceBlurWorker, reason: unknown): void {
    if (dropped.has(worker)) return;
    dropped.add(worker);
    loading.delete(worker);
    worker.onmessage = null;
    worker.onerror = null;
    worker.terminate();
    const pending = aborts.get(worker);
    aborts.delete(worker);
    pending?.forEach((abort) => abort(reason));
    if (current === worker) {
      current = null;
      ready = null;
    }
  }

  /** 1 つの頼みを送り、答えを 1 つ待つ。時間切れ (limitMs が null なら切らない)・Worker の誤り・捨てられたときは reject */
  function call(worker: FaceBlurWorker, request: FaceBlurRequest, transfer: Transferable[], limitMs: number | null): Promise<FaceBlurResponse> {
    return new Promise((resolve, reject) => {
      const set = aborts.get(worker) ?? new Set();
      aborts.set(worker, set);
      const finish = () => {
        clearTimeout(timer);
        set.delete(abort);
        worker.onmessage = null;
        worker.onerror = null;
      };
      const abort = (e: unknown) => {
        finish();
        reject(e);
      };
      const timer = limitMs === null ? undefined : setTimeout(() => abort(new TimeoutError()), limitMs);
      set.add(abort);
      worker.onmessage = (event) => {
        const res = event.data;
        if (request.type === 'blur' && 'id' in res && res.id !== request.id) return;
        finish();
        resolve(res);
      };
      worker.onerror = (event) => abort(event);
      worker.postMessage(request, transfer);
    });
  }

  async function loadOnce(gen: number): Promise<FaceBlurWorker> {
    const worker = options.createWorker();
    loading.add(worker);
    try {
      // 読み込みは時間で切らない (取り終えるまで待つ)
      const res = await call(worker, { type: 'init', modelUrl: options.modelUrl() }, [], null);
      if (res.type !== 'ready') {
        throw new Error(res.type === 'initError' ? res.message : `unexpected ${res.type}`);
      }
    } catch (e) {
      drop(worker, e);
      throw e;
    }
    loading.delete(worker);
    if (gen !== generation) {
      drop(worker, new Error('released'));
      throw new Error('released');
    }
    current = worker;
    return worker;
  }

  function ensureReady(): Promise<FaceBlurWorker> {
    if (!ready) {
      const gen = generation;
      const attempt = (async () => {
        let last: unknown;
        for (let i = 0; i < loadAttempts; i++) {
          try {
            return await loadOnce(gen);
          } catch (e) {
            last = e;
            if (gen !== generation) break;
          }
        }
        throw last;
      })();
      ready = attempt;
      // 読めなかったら、次にぼかすときにもう一度読む
      attempt.catch(() => {
        if (ready === attempt) ready = null;
      });
    }
    return ready;
  }

  async function blurNow(ctx: CanvasRenderingContext2D, width: number, height: number): Promise<void> {
    let worker: FaceBlurWorker;
    try {
      worker = await ensureReady();
    } catch (e) {
      throw new FaceBlurError({ cause: e });
    }
    if (dropped.has(worker)) {
      throw new FaceBlurError({ cause: new Error('released') });
    }
    const image = ctx.getImageData(0, 0, width, height);
    const buffer = image.data.buffer as ArrayBuffer;
    let res: FaceBlurResponse;
    try {
      res = await call(worker, { type: 'blur', id: nextId++, width, height, pixels: buffer }, [buffer], timeoutMs);
    } catch (e) {
      drop(worker, e);
      throw new FaceBlurError({ cause: e });
    }
    if (res.type !== 'done' || res.pixels.byteLength !== width * height * 4) {
      const cause = res.type === 'error' ? new Error(res.message) : new Error(`unexpected ${res.type}`);
      drop(worker, cause);
      throw new FaceBlurError({ cause });
    }
    const out = ctx.createImageData(width, height);
    out.data.set(new Uint8ClampedArray(res.pixels));
    ctx.putImageData(out, 0, 0);
  }

  const beforeEncode: BeforeEncode = (ctx, width, height) => {
    const run = queue.then(() => blurNow(ctx, width, height));
    queue = run.catch(() => undefined);
    return run;
  };

  return {
    beforeEncode,
    async whenReady() {
      try {
        await ensureReady();
      } catch (e) {
        throw new FaceBlurError({ cause: e });
      }
    },
    preload() {
      ensureReady().catch((e) => {
        console.warn('Face blur preload failed (will retry when blurring):', e instanceof Error ? e.message : e);
      });
    },
    release() {
      generation++;
      const worker = current;
      ready = null;
      current = null;
      if (worker) drop(worker, new Error('released'));
      for (const w of [...loading]) drop(w, new Error('released'));
    },
  };
}
