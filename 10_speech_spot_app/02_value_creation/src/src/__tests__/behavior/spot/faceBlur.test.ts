/**
 * 振る舞いテスト: 顔のぼかし (画面の側の手。読み込み・順・時間切れ・ぼかせなかったとき)
 *
 * 仕様根拠:
 *   - Rule: SpotValidation (R-SV-11)
 *   - ImageManagement の「顔のぼかし」
 *   - MO の決め (#23 の 7956969300・7983002570): ぼかせなかったときは、その画像を付けない (G)。
 *     投稿の画面を開いたときに裏で読み込む (H)。
 *
 * Worker は偽物 (頼みを記録し、決めた答えを返す)。顔を見つける・ぼかすの中身は faceBlurDetect / faceBlurP7 のテスト。
 * Canvas の ctx も偽物 (getImageData の画素と、putImageData に渡った画素を記録する)。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  createFaceBlurrer,
  FaceBlurError,
  FACE_BLUR_FAILED_MESSAGE,
  FACE_BLUR_LOAD_ATTEMPTS,
  FACE_BLUR_TIMEOUT_MS,
  FACE_BLUR_LOAD_STALL_MS,
  FACE_BLUR_LOAD_LIMIT_MS,
  type FaceBlurWorker,
} from '@/lib/faceBlur/faceBlur';
import { withFetchProgress } from '@/lib/faceBlur/fetchProgress';
import type { FaceBlurRequest, FaceBlurResponse } from '@/lib/faceBlur/protocol';

type Reply = FaceBlurResponse | 'hang' | 'crash';
type Behavior = (req: FaceBlurRequest) => Reply;

class FakeWorker implements FaceBlurWorker {
  onmessage: ((event: { data: FaceBlurResponse }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  posted: FaceBlurRequest[] = [];
  transfers: (Transferable[] | undefined)[] = [];
  terminated = 0;
  constructor(private behave: Behavior) {}
  postMessage(message: FaceBlurRequest, transfer?: Transferable[]) {
    this.posted.push(message);
    this.transfers.push(transfer);
    const reply = this.behave(message);
    if (reply === 'hang') return;
    queueMicrotask(() => {
      if (reply === 'crash') this.onerror?.(new Error('worker crashed'));
      else this.onmessage?.({ data: reply });
    });
  }
  terminate() {
    this.terminated++;
  }
}

/** 読み込みは ready、ぼかしは画素の値を 255 - v にして返す (どの画素が戻ったかを見るため) */
const ok: Behavior = (req) => {
  if (req.type === 'init') return { type: 'ready' };
  const px = new Uint8ClampedArray(req.pixels);
  for (let i = 0; i < px.length; i++) px[i] = 255 - px[i];
  return { type: 'done', id: req.id, pixels: px.buffer, faces: 1 };
};

class FakeCtx {
  puts: Uint8ClampedArray[] = [];
  reads = 0;
  constructor(
    private w: number,
    private h: number,
    private fill = 10,
  ) {}
  getImageData(x: number, y: number, w: number, h: number) {
    this.reads++;
    expect([x, y, w, h]).toEqual([0, 0, this.w, this.h]);
    return { data: new Uint8ClampedArray(w * h * 4).fill(this.fill), width: w, height: h };
  }
  createImageData(w: number, h: number) {
    return { data: new Uint8ClampedArray(w * h * 4), width: w, height: h };
  }
  putImageData(img: { data: Uint8ClampedArray }, x: number, y: number) {
    expect([x, y]).toEqual([0, 0]);
    this.puts.push(img.data.slice());
  }
}
const asCtx = (c: FakeCtx) => c as unknown as CanvasRenderingContext2D;

let workers: FakeWorker[];
let behaviors: Behavior[];
function setup(...b: Behavior[]) {
  behaviors = b;
  workers = [];
  return createFaceBlurrer({
    createWorker: () => {
      const w = new FakeWorker(behaviors[Math.min(workers.length, behaviors.length - 1)]);
      workers.push(w);
      return w;
    },
    modelUrl: () => 'http://localhost/models/yunet/face_detection_yunet_2026may.onnx',
  });
}

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('R-SV-11: 顔のぼかし (画面の側の手)', () => {
  describe('値', () => {
    it('1 枚のぼかしは 60 秒まで待ち、読み込みは (誤りのときだけ) 1 回だけ読み直す (2 回まで)', () => {
      expect(FACE_BLUR_TIMEOUT_MS).toBe(60_000);
      expect(FACE_BLUR_LOAD_ATTEMPTS).toBe(2);
    });

    it('読み込みは、受け取りの進みが 30 秒無いとき、または全体で 10 分を超えたときに、読み込めないとみなす', () => {
      expect(FACE_BLUR_LOAD_STALL_MS).toBe(30_000);
      expect(FACE_BLUR_LOAD_LIMIT_MS).toBe(600_000);
    });

    it('ぼかせなかったときの誤りは、投稿の画面に出す決まった文言', () => {
      const e = new FaceBlurError();
      expect(e.message).toBe('顔をぼかせなかったため、画像を付けませんでした');
      expect(e.message).toBe(FACE_BLUR_FAILED_MESSAGE);
      expect(e.name).toBe('FaceBlurError');
    });
  });

  describe('ぼかせたとき', () => {
    it('Canvas の画素を Worker に渡し (transfer)、Worker がぼかした画素を Canvas に描き戻す', async () => {
      const blurrer = setup(ok);
      const ctx = new FakeCtx(4, 3, 10);
      await blurrer.beforeEncode(asCtx(ctx), 4, 3);

      expect(workers).toHaveLength(1);
      const [init, blur] = workers[0].posted;
      expect(init).toEqual({
        type: 'init',
        modelUrl: 'http://localhost/models/yunet/face_detection_yunet_2026may.onnx',
      });
      expect(blur.type).toBe('blur');
      if (blur.type !== 'blur') return;
      expect([blur.width, blur.height]).toEqual([4, 3]);
      expect(workers[0].transfers[1]).toEqual([blur.pixels]); // 写さずに渡す
      expect(ctx.puts).toHaveLength(1);
      expect(Array.from(ctx.puts[0])).toEqual(new Array(4 * 3 * 4).fill(245)); // Worker が返した画素
    });

    it('2 枚目からは、読み込んだ Worker を使い回す', async () => {
      const blurrer = setup(ok);
      await blurrer.beforeEncode(asCtx(new FakeCtx(2, 2)), 2, 2);
      await blurrer.beforeEncode(asCtx(new FakeCtx(3, 2)), 3, 2);
      expect(workers).toHaveLength(1);
      expect(workers[0].posted.map((m) => m.type)).toEqual(['init', 'blur', 'blur']);
    });

    it('同時に頼まれても 1 枚ずつ順に行う (2 枚目の画素を読むのは、1 枚目が終わった後)', async () => {
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      const slowFirst: Behavior = (req) => {
        if (req.type === 'init') return { type: 'ready' };
        if (req.id === 1) {
          void gate.then(() => workers[0].onmessage?.({ data: { type: 'done', id: 1, pixels: req.pixels, faces: 0 } }));
          return 'hang';
        }
        return ok(req);
      };
      const blurrer = setup(slowFirst);
      const a = new FakeCtx(2, 2),
        b = new FakeCtx(2, 2);
      const pa = blurrer.beforeEncode(asCtx(a), 2, 2);
      const pb = blurrer.beforeEncode(asCtx(b), 2, 2);
      await new Promise((r) => setTimeout(r, 0));
      expect(a.reads).toBe(1);
      expect(b.reads).toBe(0);
      release();
      await pa;
      await pb;
      expect(b.reads).toBe(1);
      expect(workers[0].posted.map((m) => m.type)).toEqual(['init', 'blur', 'blur']);
    });
  });

  describe('ぼかせなかったとき (その画像を付けない)', () => {
    const initError: Behavior = (req) =>
      req.type === 'init' ? { type: 'initError', message: 'failed to fetch' } : ok(req);

    it('読み込みに 1 回失敗しても、1 回だけ読み直して、ぼかす', async () => {
      const blurrer = setup(initError, ok);
      const ctx = new FakeCtx(2, 2);
      await blurrer.beforeEncode(asCtx(ctx), 2, 2);
      expect(workers).toHaveLength(2);
      expect(workers[0].terminated).toBe(1); // 失敗した Worker は捨てる
      expect(ctx.puts).toHaveLength(1);
    });

    it('読み込みに 2 回失敗したら FaceBlurError (Canvas は描き戻さない)。次の画像では、また読み込みを試す', async () => {
      const blurrer = setup(initError);
      const ctx = new FakeCtx(2, 2);
      const err = await blurrer.beforeEncode(asCtx(ctx), 2, 2)?.catch((e: unknown) => e);
      expect(err).toBeInstanceOf(FaceBlurError);
      expect((err as Error).message).toBe(FACE_BLUR_FAILED_MESSAGE);
      expect(workers).toHaveLength(2);
      expect(workers.every((w) => w.terminated === 1)).toBe(true);
      expect(ctx.reads).toBe(0);
      expect(ctx.puts).toHaveLength(0);

      behaviors = [ok];
      await blurrer.beforeEncode(asCtx(ctx), 2, 2);
      expect(workers).toHaveLength(3);
      expect(ctx.puts).toHaveLength(1);
    });

    it('Worker が読み込みの途中で落ちても、読み直す', async () => {
      const blurrer = setup(() => 'crash', ok);
      await blurrer.beforeEncode(asCtx(new FakeCtx(2, 2)), 2, 2);
      expect(workers).toHaveLength(2);
    });

    /** 読み込みに答えず、test が進み (progress) と ready を送る Worker */
    const manualInit: Behavior = (req) => (req.type === 'init' ? 'hang' : ok(req));
    const send = (w: FakeWorker, data: FaceBlurResponse) => w.onmessage?.({ data });

    it('遅いだけの回線: 進み (progress) がある間は、何分でも待ち、取りかけを捨てない', async () => {
      vi.useFakeTimers();
      const blurrer = setup(manualInit);
      const ctx = new FakeCtx(2, 2);
      const p = blurrer.beforeEncode(asCtx(ctx), 2, 2);
      for (let t = 0; t < 5 * 60_000; t += 20_000) {
        await vi.advanceTimersByTimeAsync(20_000); // 30 秒より短い間あきで進みが来る
        send(workers[0], { type: 'progress' });
      }
      expect(workers).toHaveLength(1); // 5 分たっても取り直さない
      expect(workers[0].terminated).toBe(0); // 捨てない
      expect(ctx.reads).toBe(0);
      send(workers[0], { type: 'ready' }); // 取り終えた
      await vi.advanceTimersByTimeAsync(0);
      await p;
      expect(ctx.puts).toHaveLength(1);
    });

    it('止まった取得: 進みが 30 秒無ければ、その Worker を捨てて読み直し、それも止まれば FaceBlurError (描き戻さない)', async () => {
      vi.useFakeTimers();
      const blurrer = setup(manualInit);
      const ctx = new FakeCtx(2, 2);
      const p = blurrer.beforeEncode(asCtx(ctx), 2, 2)?.catch((e: unknown) => e);
      await vi.advanceTimersByTimeAsync(10_000);
      send(workers[0], { type: 'progress' }); // 少しは進んだ後に、黙る
      await vi.advanceTimersByTimeAsync(FACE_BLUR_LOAD_STALL_MS - 1);
      expect(workers[0].terminated).toBe(0); // 進みの後 30 秒まではまだ待つ
      await vi.advanceTimersByTimeAsync(1);
      expect(workers[0].terminated).toBe(1); // 30 秒、進みが無い
      expect(workers).toHaveLength(2); // 読み直す
      await vi.advanceTimersByTimeAsync(FACE_BLUR_LOAD_STALL_MS);
      expect(await p).toBeInstanceOf(FaceBlurError);
      expect(workers[1].terminated).toBe(1);
      expect(ctx.reads).toBe(0);
      expect(ctx.puts).toHaveLength(0);
    });

    it('全体の上限: 進みがあっても、読み込みの全体 (読み直しを含む) が 10 分を超えたら FaceBlurError', async () => {
      vi.useFakeTimers();
      const blurrer = setup(manualInit);
      const p = blurrer.whenReady().catch((e: unknown) => e);
      for (let t = 0; t < FACE_BLUR_LOAD_LIMIT_MS - 10_000; t += 10_000) {
        await vi.advanceTimersByTimeAsync(10_000);
        send(workers[workers.length - 1], { type: 'progress' });
      }
      expect(workers).toHaveLength(1);
      expect(workers[0].terminated).toBe(0);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(await p).toBeInstanceOf(FaceBlurError);
      expect(workers[0].terminated).toBe(1);
      expect(workers).toHaveLength(1); // 上限を過ぎたら読み直さない
    });

    it('進みの知らせは、ぼかしの答えには数えない', async () => {
      const progressFirst: Behavior = (req) => {
        if (req.type === 'init') return { type: 'ready' };
        queueMicrotask(() => send(workers[0], { type: 'progress' }));
        return ok(req);
      };
      const blurrer = setup(progressFirst);
      const ctx = new FakeCtx(2, 2);
      await blurrer.beforeEncode(asCtx(ctx), 2, 2);
      expect(ctx.puts).toHaveLength(1);
    });

    it('whenReady は読み込み終わるまで待ち、読み込めなければ (読み直し 1 回の後) FaceBlurError', async () => {
      const good = setup(ok);
      await expect(good.whenReady()).resolves.toBeUndefined();
      expect(workers).toHaveLength(1);
      await good.beforeEncode(asCtx(new FakeCtx(2, 2)), 2, 2);
      expect(workers).toHaveLength(1); // 読み込んだ Worker を使う

      const bad = setup((req) => (req.type === 'init' ? { type: 'initError', message: 'offline' } : ok(req)));
      const err = await bad.whenReady().catch((e: unknown) => e);
      expect(err).toBeInstanceOf(FaceBlurError);
      expect(workers).toHaveLength(2);
    });

    it('1 枚のぼかしは、進みの知らせが無くても 60 秒より前には切らない (進みの待ちは読み込みだけに当てる)', async () => {
      vi.useFakeTimers();
      const slowBlur: Behavior = (req) => (req.type === 'init' ? { type: 'ready' } : 'hang');
      const blurrer = setup(slowBlur);
      const ctx = new FakeCtx(2, 2);
      const p = blurrer.beforeEncode(asCtx(ctx), 2, 2);
      await vi.advanceTimersByTimeAsync(FACE_BLUR_TIMEOUT_MS - 1); // 59.999 秒 (進みの待ちの 30 秒は越える)
      expect(workers[0].terminated).toBe(0);
      const blur = workers[0].posted.find((m) => m.type === 'blur');
      if (!blur || blur.type !== 'blur') throw new Error('blur request not posted');
      workers[0].onmessage?.({ data: { type: 'done', id: blur.id, pixels: blur.pixels, faces: 0 } });
      await vi.advanceTimersByTimeAsync(0);
      await p;
      expect(ctx.puts).toHaveLength(1);
    });

    it('1 枚のぼかしが 60 秒を超えたら FaceBlurError。その Worker は捨て、次の画像は新しく読み込む', async () => {
      vi.useFakeTimers();
      const hangBlur: Behavior = (req) => (req.type === 'init' ? { type: 'ready' } : 'hang');
      const blurrer = setup(hangBlur, ok);
      const ctx = new FakeCtx(2, 2);
      const p = blurrer.beforeEncode(asCtx(ctx), 2, 2)?.catch((e: unknown) => e);
      await vi.advanceTimersByTimeAsync(FACE_BLUR_TIMEOUT_MS);
      expect(await p).toBeInstanceOf(FaceBlurError);
      expect(workers[0].terminated).toBe(1);
      expect(ctx.puts).toHaveLength(0);

      vi.useRealTimers();
      await blurrer.beforeEncode(asCtx(ctx), 2, 2);
      expect(workers).toHaveLength(2);
      expect(ctx.puts).toHaveLength(1);
    });

    it('Worker が誤りを返したら FaceBlurError (その Worker は捨てる)', async () => {
      const blurError: Behavior = (req) =>
        req.type === 'init' ? { type: 'ready' } : { type: 'error', id: req.id, message: 'run failed' };
      const blurrer = setup(blurError);
      const ctx = new FakeCtx(2, 2);
      expect(await blurrer.beforeEncode(asCtx(ctx), 2, 2)?.catch((e: unknown) => e)).toBeInstanceOf(FaceBlurError);
      expect(workers[0].terminated).toBe(1);
      expect(ctx.puts).toHaveLength(0);
    });

    it('ぼかしの途中で Worker が落ちたら FaceBlurError', async () => {
      const crashBlur: Behavior = (req) => (req.type === 'init' ? { type: 'ready' } : 'crash');
      const blurrer = setup(crashBlur);
      expect(await blurrer.beforeEncode(asCtx(new FakeCtx(2, 2)), 2, 2)?.catch((e: unknown) => e)).toBeInstanceOf(
        FaceBlurError,
      );
    });

    it('Worker が返した画素の大きさが合わなければ FaceBlurError (描き戻さない)', async () => {
      const wrongSize: Behavior = (req) =>
        req.type === 'init' ? { type: 'ready' } : { type: 'done', id: req.id, pixels: new ArrayBuffer(4), faces: 0 };
      const blurrer = setup(wrongSize);
      const ctx = new FakeCtx(2, 2);
      expect(await blurrer.beforeEncode(asCtx(ctx), 2, 2)?.catch((e: unknown) => e)).toBeInstanceOf(FaceBlurError);
      expect(ctx.puts).toHaveLength(0);
    });

    it('1 枚がぼかせなくても、次の画像は順に続ける', async () => {
      let n = 0;
      const failFirstBlur: Behavior = (req) =>
        req.type === 'init' ? { type: 'ready' } : n++ === 0 ? { type: 'error', id: req.id, message: 'x' } : ok(req);
      const blurrer = setup(failFirstBlur);
      const a = new FakeCtx(2, 2),
        b = new FakeCtx(2, 2);
      const [ra, rb] = await Promise.allSettled([
        blurrer.beforeEncode(asCtx(a), 2, 2),
        blurrer.beforeEncode(asCtx(b), 2, 2),
      ]);
      expect(ra.status).toBe('rejected');
      expect(rb.status).toBe('fulfilled');
      expect(b.puts).toHaveLength(1);
    });
  });

  describe('裏での読み込みと、手放し', () => {
    it('preload は Worker を作って読み込み、ぼかすときはその Worker を使う', async () => {
      const blurrer = setup(ok);
      blurrer.preload();
      await new Promise((r) => setTimeout(r, 0));
      expect(workers).toHaveLength(1);
      expect(workers[0].posted.map((m) => m.type)).toEqual(['init']);
      await blurrer.beforeEncode(asCtx(new FakeCtx(2, 2)), 2, 2);
      expect(workers).toHaveLength(1);
    });

    it('preload の失敗は投げない (ぼかすときに、もう一度読み込む)', async () => {
      const blurrer = setup((req) => (req.type === 'init' ? { type: 'initError', message: 'offline' } : ok(req)));
      expect(() => blurrer.preload()).not.toThrow();
      await new Promise((r) => setTimeout(r, 0));
      await new Promise((r) => setTimeout(r, 0));
      expect(workers).toHaveLength(2);
      behaviors = [ok];
      await blurrer.beforeEncode(asCtx(new FakeCtx(2, 2)), 2, 2);
      expect(workers).toHaveLength(3);
    });

    it('preload の失敗は console に警告するが、画面を閉じて止めたとき (release) は警告しない', async () => {
      const warn = vi.mocked(console.warn);
      const failing = setup((req) => (req.type === 'init' ? { type: 'initError', message: 'offline' } : ok(req)));
      failing.preload();
      for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
      expect(warn).toHaveBeenCalledTimes(1);

      warn.mockClear();
      const hanging = setup(() => 'hang');
      hanging.preload();
      await new Promise((r) => setTimeout(r, 0));
      hanging.release();
      for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
      expect(warn).not.toHaveBeenCalled();
    });

    it('release は Worker を捨て、待っている頼みは FaceBlurError になる。次は新しく読み込む', async () => {
      const hangBlur: Behavior = (req) => (req.type === 'init' ? { type: 'ready' } : 'hang');
      const blurrer = setup(hangBlur, ok);
      const p = blurrer.beforeEncode(asCtx(new FakeCtx(2, 2)), 2, 2)?.catch((e: unknown) => e);
      await new Promise((r) => setTimeout(r, 0));
      blurrer.release();
      expect(await p).toBeInstanceOf(FaceBlurError);
      expect(workers[0].terminated).toBe(1);
      await blurrer.beforeEncode(asCtx(new FakeCtx(2, 2)), 2, 2);
      expect(workers).toHaveLength(2);
    });

    it('読み込みの途中の release も、その Worker を捨てる', async () => {
      const blurrer = setup(() => 'hang');
      blurrer.preload();
      await new Promise((r) => setTimeout(r, 0));
      blurrer.release();
      expect(workers[0].terminated).toBe(1);
    });
  });
  describe('読み込みの進みを知らせる fetch (Worker の中で使う)', () => {
    function streamResponse(
      chunks: Uint8Array[],
      init: ResponseInit = { status: 200, headers: { 'content-type': 'application/wasm' } },
    ) {
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          chunks.forEach((x) => c.enqueue(x));
          c.close();
        },
      });
      return new Response(body, init);
    }

    it('受け取った分だけ知らせ、本体・状態・header はそのまま渡す', async () => {
      const seen: number[] = [];
      const f = withFetchProgress(
        async () => streamResponse([new Uint8Array([1, 2, 3]), new Uint8Array([4, 5])]),
        (n) => seen.push(n),
      );
      const res = await f('http://localhost/x.wasm');
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toBe('application/wasm');
      expect(Array.from(new Uint8Array(await res.arrayBuffer()))).toEqual([1, 2, 3, 4, 5]);
      expect(seen).toEqual([0, 3, 2]); // header が届いた・3 バイト・2 バイト
    });

    it('本体の無い応答と、2xx の外の応答は、そのまま返す (header が届いたことは知らせる)', async () => {
      const seen: number[] = [];
      const notFound = new Response('nf', { status: 404 });
      const f = withFetchProgress(
        async () => notFound,
        (n) => seen.push(n),
      );
      expect(await f('http://localhost/x')).toBe(notFound);
      expect(seen).toEqual([0]);
    });

    it('取得の誤りは、そのまま投げる', async () => {
      const f = withFetchProgress(
        async () => {
          throw new TypeError('network');
        },
        () => {},
      );
      await expect(f('http://localhost/x')).rejects.toThrow('network');
    });
  });
});
