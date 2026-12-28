/**
 * 振る舞いテスト: 投稿の画面が画像を受け取る流れ (1 枚ずつ、中身の区切り、閉じたとき)
 *
 * 仕様根拠:
 *   - Rule: SpotValidation (R-SV-11)
 *   - ImageManagement の「顔のぼかし」
 *   - PR #116 のレビュー 1 回目の必須 1: 処理の途中で画面が閉じたとき
 *     (a) 位置の調整の往復では画像を落とさない、(b) 閉じた後は残りを処理せず、次に開いた画面に入れない、
 *     (c) 閉じた後に Worker を作り直さない。
 *
 * 流れ (src/lib/imageIntake.ts) は React に頼らない。ぼかしの道具は本物の createFaceBlurrer に偽物の Worker を渡したものを使い、
 * 1 枚の処理 (描き直し) は、門 (gate) を開けるまで待つ偽物にする。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  createImageIntake,
  formatFailures,
  IntakeClosedError,
  INTAKE_CANCELLED_MESSAGE,
  type IntakePhase,
} from '@/lib/imageIntake';
import { createFaceBlurrer, FACE_BLUR_FAILED_MESSAGE, type FaceBlurWorker } from '@/lib/faceBlur/faceBlur';
import type { FaceBlurRequest, FaceBlurResponse } from '@/lib/faceBlur/protocol';

class FakeWorker implements FaceBlurWorker {
  onmessage: ((event: { data: FaceBlurResponse }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  terminated = 0;
  posted: FaceBlurRequest[] = [];
  constructor(private initReply: 'ready' | 'initError' | 'hang') {}
  postMessage(m: FaceBlurRequest) {
    this.posted.push(m);
    if (m.type === 'init') {
      if (this.initReply === 'hang') return;
      const r: FaceBlurResponse =
        this.initReply === 'ready' ? { type: 'ready' } : { type: 'initError', message: 'offline' };
      queueMicrotask(() => this.onmessage?.({ data: r }));
      return;
    }
    queueMicrotask(() => this.onmessage?.({ data: { type: 'done', id: m.id, pixels: m.pixels, faces: 0 } }));
  }
  terminate() {
    this.terminated++;
  }
}

const fakeCtx = {
  getImageData: (_x: number, _y: number, w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
  createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
  putImageData: () => {},
} as unknown as CanvasRenderingContext2D;

const file = (name: string) => new File([new Uint8Array([1, 2, 3])], name, { type: 'image/jpeg' });
const tick = () => new Promise((r) => setTimeout(r, 0));

let workers: FakeWorker[];
let initReply: 'ready' | 'initError' | 'hang';
/** 1 枚の処理の門: 開けるまで、その画像の描き直しは止まっている */
let gates: (() => void)[];
let processed: string[];

function setup() {
  workers = [];
  gates = [];
  processed = [];
  const blurrer = createFaceBlurrer({
    createWorker: () => {
      const w = new FakeWorker(initReply);
      workers.push(w);
      return w;
    },
    modelUrl: () => 'http://localhost/models/yunet/face_detection_yunet_2026may.onnx',
  });
  const intake = createImageIntake({
    // 投稿の画面と同じ形: 描き直し (門で待つ) → guard → ぼかしの道具
    processFile: async (f, guard) => {
      await new Promise<void>((r) => gates.push(r));
      guard();
      await blurrer.beforeEncode(fakeCtx, 2, 2);
      processed.push(f.name);
      return new File([f], `out-${f.name}`);
    },
    preload: () => blurrer.preload(),
    whenReady: () => blurrer.whenReady(),
    release: () => blurrer.release(),
  });
  return { intake, blurrer };
}

/** 門が n 個たまるまで待ってから、最後の門を開ける */
async function openGate(n: number) {
  for (let i = 0; i < 50 && gates.length < n; i++) await tick();
  expect(gates.length).toBe(n);
  gates[n - 1]();
  await tick();
}

beforeEach(() => {
  initReply = 'ready';
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('R-SV-11: 画像を受け取る流れ (投稿の画面)', () => {
  it('1 枚ずつ順に処理し、読み込み中・何枚目かを知らせ、処理した画像を返す', async () => {
    const { intake } = setup();
    intake.open();
    const phases: IntakePhase[] = [];
    const p = intake.add([file('a'), file('b'), file('c')], (ph) => phases.push(ph));
    for (let i = 0; i < 10; i++) await tick();
    expect(gates).toHaveLength(1); // 2 枚目は、1 枚目が終わるまで始まらない
    await openGate(1);
    await openGate(2);
    await openGate(3);
    const r = await p;
    expect(r?.added.map((f) => f.name)).toEqual(['out-a', 'out-b', 'out-c']);
    expect(r?.failures).toEqual([]);
    expect(phases).toEqual([
      { kind: 'loading' },
      { kind: 'processing', current: 1, total: 3 },
      { kind: 'processing', current: 2, total: 3 },
      { kind: 'processing', current: 3, total: 3 },
    ]);
    expect(workers).toHaveLength(1);
  });

  it('(a) 位置の調整の往復 (区切りを変えない) では、処理を続け、画像を落とさない', async () => {
    const { intake } = setup();
    intake.open();
    const p = intake.add([file('a'), file('b'), file('c')], () => {});
    await openGate(1);
    // 位置の調整: 画面は一時的に閉じるが、close も newSession も呼ばない。戻ったら open
    intake.open();
    await openGate(2);
    await openGate(3);
    const r = await p;
    expect(r?.added).toHaveLength(3);
    expect(r?.failures).toEqual([]);
    expect(workers).toHaveLength(1);
    expect(workers[0].terminated).toBe(0);
  });

  it('(b) 処理の途中で閉じたら、残りを処理せず、結果を捨てる (次に開いた画面に入れない)', async () => {
    const { intake } = setup();
    intake.open();
    const p = intake.add([file('a'), file('b'), file('c')], () => {});
    await openGate(1); // a は済んだ
    await tick();
    expect(gates).toHaveLength(2); // b を描き直している
    intake.close(); // 閉じた
    intake.newSession(); // 別のスポットの編集の画面を開いた
    intake.open();
    gates[1](); // b の描き直しが終わっても
    expect(await p).toBeNull(); // 結果は捨てる
    await tick();
    expect(gates).toHaveLength(2); // c は始めない
    expect(processed).toEqual(['a']);
  });

  it('(b) 新しい中身の画面の流れは、前の流れと混ざらない', async () => {
    const { intake } = setup();
    intake.open();
    const old = intake.add([file('old1'), file('old2')], () => {});
    await openGate(1);
    intake.close();
    intake.newSession();
    intake.open();
    const fresh = intake.add([file('new1')], () => {});
    gates[1](); // 前の流れの old2 の門
    await openGate(3); // 新しい流れの new1
    expect(await old).toBeNull();
    expect((await fresh)?.added.map((f) => f.name)).toEqual(['out-new1']);
  });

  it('(c) 処理の途中で閉じたら Worker を捨て、閉じた後は Worker を作り直さない', async () => {
    const { intake } = setup();
    intake.open();
    const p = intake.add([file('a'), file('b'), file('c')], () => {});
    await openGate(1);
    await tick();
    expect(workers).toHaveLength(1);
    intake.close();
    expect(workers[0].terminated).toBe(1);
    gates[1](); // b の描き直しが終わり、ぼかしの道具に頼む所に来る
    expect(await p).toBeNull();
    for (let i = 0; i < 5; i++) await tick();
    expect(workers).toHaveLength(1); // 作り直していない
  });

  describe('ぼかしの後・処理の終わる前に閉じたとき (その画像の処理は成功で終わる)', () => {
    /** guard の後に、もう 1 つ門 (JPEG にする所) を持つ 1 枚の処理 */
    function twoGateIntake() {
      const before: (() => void)[] = [];
      const after: (() => void)[] = [];
      const started: string[] = [];
      const intake = createImageIntake({
        processFile: async (f, guard) => {
          started.push(f.name);
          await new Promise<void>((r) => before.push(r));
          guard();
          await new Promise<void>((r) => after.push(r));
          return f;
        },
        preload: () => {},
        whenReady: async () => {},
        release: () => {},
      });
      return { intake, before, after, started };
    }
    const until = async (cond: () => boolean) => {
      for (let i = 0; i < 50 && !cond(); i++) await tick();
      expect(cond()).toBe(true);
    };

    it('(b) 途中の画像で閉じたら、その画像が成功で終わっても、次の画像を始めず、結果を捨てる', async () => {
      const { intake, before, after, started } = twoGateIntake();
      const p = intake.add([file('a'), file('b')], () => {});
      await until(() => before.length === 1);
      before[0]();
      await until(() => after.length === 1);
      intake.close(); // a はぼかし済みで、JPEG にしている所
      after[0](); // a は成功で終わる
      expect(await p).toBeNull();
      expect(started).toEqual(['a']); // b は始めない
    });

    it('(b) 最後の画像で閉じたら、その画像が成功で終わっても、結果を捨てる', async () => {
      const { intake, before, after } = twoGateIntake();
      const p = intake.add([file('a')], () => {});
      await until(() => before.length === 1);
      before[0]();
      await until(() => after.length === 1);
      intake.close();
      after[0]();
      expect(await p).toBeNull();
    });

    it('(b) 画面が新しい中身になっただけ (閉じずに newSession) でも、前の流れの結果を捨てる。道具は手放さない', async () => {
      const released: number[] = [];
      const before: (() => void)[] = [];
      const intake = createImageIntake({
        processFile: async (f) => {
          await new Promise<void>((r) => before.push(r));
          return f;
        },
        preload: () => {},
        whenReady: async () => {},
        release: () => released.push(1),
      });
      const p = intake.add([file('a'), file('b')], () => {});
      await until(() => before.length === 1);
      intake.newSession();
      before[0]();
      expect(await p).toBeNull();
      expect(before).toHaveLength(1);
      expect(released).toEqual([]);
    });
  });

  it('(c) 道具に頼む直前の guard は、閉じた後は投げる (IntakeClosedError)', async () => {
    let captured: (() => void) | null = null;
    const intake = createImageIntake({
      processFile: async (f, guard) => {
        captured = guard;
        return f;
      },
      preload: () => {},
      whenReady: async () => {},
      release: () => {},
    });
    await intake.add([file('a')], () => {});
    expect(() => captured!()).not.toThrow();
    intake.close();
    expect(() => captured!()).toThrow(IntakeClosedError);
  });

  it('読み込みの途中で閉じたら、結果を捨て、画像を処理しない', async () => {
    initReply = 'hang';
    const { intake } = setup();
    intake.open();
    const p = intake.add([file('a')], () => {});
    await tick();
    intake.close();
    expect(await p).toBeNull();
    expect(gates).toHaveLength(0);
    expect(workers.every((w) => w.terminated === 1)).toBe(true);
  });

  it('道具を読み込めなければ (読み直し 1 回の後)、どの画像も処理せず、枚数とともに失敗を返す', async () => {
    initReply = 'initError';
    const { intake } = setup();
    const r = await intake.add([file('a'), file('b')], () => {});
    expect(r).toEqual({ added: [], failures: [{ message: FACE_BLUR_FAILED_MESSAGE, count: 2 }] });
    expect(gates).toHaveLength(0);
    expect(workers).toHaveLength(2);
  });

  it('処理できなかった画像だけを付けず、ほかの画像は付ける', async () => {
    const intake = createImageIntake({
      processFile: async (f) => {
        if (f.name.startsWith('bad')) throw new Error('画像を読み込めませんでした');
        return f;
      },
      preload: () => {},
      whenReady: async () => {},
      release: () => {},
    });
    const r = await intake.add([file('bad1'), file('ok'), file('bad2')], () => {});
    expect(r?.added.map((f) => f.name)).toEqual(['ok']);
    expect(r?.failures).toEqual([{ message: '画像を読み込めませんでした', count: 2 }]);
  });

  describe('読み込みを待つのをやめる (cancel)', () => {
    it('読み込みを待っている組をやめると、画像を処理せず、やめた文言を枚数とともに返す。読み込みは裏で続ける', async () => {
      initReply = 'hang';
      const { intake } = setup();
      const p = intake.add([file('a'), file('b')], () => {});
      await tick();
      intake.cancel();
      expect(await p).toEqual({ added: [], failures: [{ message: INTAKE_CANCELLED_MESSAGE, count: 2 }] });
      expect(INTAKE_CANCELLED_MESSAGE).toBe('準備を待つのをやめたため、画像を付けませんでした');
      expect(gates).toHaveLength(0);
      expect(workers).toHaveLength(1);
      expect(workers[0].terminated).toBe(0); // 読み込みは捨てない
    });

    it('やめた後に読み込みが終われば、次に選んだ画像は、その読み込みを使って処理する', async () => {
      initReply = 'hang';
      const { intake } = setup();
      const first = intake.add([file('a')], () => {});
      await tick();
      intake.cancel();
      await first;
      workers[0].onmessage?.({ data: { type: 'ready' } }); // 裏の読み込みが終わった
      const second = intake.add([file('b')], () => {});
      await openGate(1);
      expect((await second)?.added.map((f) => f.name)).toEqual(['out-b']);
      expect(workers).toHaveLength(1);
    });

    it('やめた後に読み込みが失敗しても、拾われない誤りにならない', async () => {
      let rejectReady!: (e: unknown) => void;
      const intake = createImageIntake({
        processFile: async (f) => f,
        preload: () => {},
        whenReady: () => new Promise<void>((_, reject) => (rejectReady = reject)),
        release: () => {},
      });
      const unhandled: unknown[] = [];
      const onUnhandled = (e: unknown) => unhandled.push(e);
      process.on('unhandledRejection', onUnhandled);
      const p = intake.add([file('a')], () => {});
      await tick();
      intake.cancel();
      await p;
      rejectReady(new Error('offline'));
      await tick();
      await tick();
      process.off('unhandledRejection', onUnhandled);
      expect(unhandled).toEqual([]);
    });

    it('処理に入った組には効かない (やめる手は、読み込みを待つ間だけ)', async () => {
      const { intake } = setup();
      const p = intake.add([file('a'), file('b')], () => {});
      await openGate(1);
      intake.cancel();
      await openGate(2);
      expect((await p)?.added).toHaveLength(2);
    });
  });

  describe('失敗の文言', () => {
    it('1 枚を選んで 1 枚が失敗したときは、文言だけ', () => {
      expect(formatFailures([{ message: 'X', count: 1 }], 1)).toBe('X');
    });
    it('2 枚以上を選んだときは、文言ごとに枚数を付けて並べる (原因が混ざっても 1 つ目だけにしない)', () => {
      expect(formatFailures([{ message: 'X', count: 1 }], 3)).toBe('X（1 枚）');
      expect(
        formatFailures(
          [
            { message: 'X', count: 2 },
            { message: 'Y', count: 1 },
          ],
          3,
        ),
      ).toBe('X（2 枚）／Y（1 枚）');
    });
  });
});
