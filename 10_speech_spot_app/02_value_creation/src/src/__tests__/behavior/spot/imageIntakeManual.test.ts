/**
 * 振る舞いテスト: 自動でぼかせなかった画像を、手でぼかす画面に回す流れ。自動のぼかしは、画面の操作では飛ばせない
 *
 * 仕様根拠:
 *   - Rule: SpotValidation (R-SV-11)
 *   - ImageManagement の「顔のぼかし」の「手でぼかす」
 *   - MO の決め: G (改め) (#23 の 7957050299)、G1 は入らない・G2 はよい (#23 の 7989732726)
 *
 * 投稿の画面 (SpotFormSheet.tsx) と同じ組み立てにする: 流れ (imageIntake) に、本物のぼかしの道具 (createFaceBlurrer に
 * 偽物の Worker を渡したもの)、本物の頼み (createManualBlurController)、本物の手でぼかすための beforeEncode を渡す。
 * 描き直し (compressImage) だけを偽物にする (node には Canvas が無い)。手でぼかす画面の答えは、テストが返す。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createImageIntake, INTAKE_CANCELLED_MESSAGE, type IntakePhase } from '@/lib/imageIntake';
import { createFaceBlurrer, FaceBlurError, FACE_BLUR_FAILED_MESSAGE, type FaceBlurWorker } from '@/lib/faceBlur/faceBlur';
import type { FaceBlurRequest, FaceBlurResponse } from '@/lib/faceBlur/protocol';
import {
  createManualBeforeEncode,
  createManualBlurController,
  ManualBlurSkipped,
  type ManualBlurAnswer,
  type ManualBlurController,
  type ManualBlurRequest,
} from '@/lib/manualBlur/controller';
import { MANUAL_BLUR_POLICY } from '@/lib/manualBlur/policy';

type InitReply = 'ready' | 'initError' | 'hang';

class FakeWorker implements FaceBlurWorker {
  onmessage: ((event: { data: FaceBlurResponse }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  constructor(
    private initReply: InitReply,
    private blurReply: () => 'done' | 'error',
    private log: string[],
  ) {}
  postMessage(m: FaceBlurRequest) {
    if (m.type === 'init') {
      if (this.initReply === 'hang') return;
      const r: FaceBlurResponse = this.initReply === 'ready' ? { type: 'ready' } : { type: 'initError', message: 'offline' };
      queueMicrotask(() => this.onmessage?.({ data: r }));
      return;
    }
    this.log.push('blur');
    const r: FaceBlurResponse =
      this.blurReply() === 'done' ? { type: 'done', id: m.id, pixels: m.pixels, faces: 0 } : { type: 'error', id: m.id, message: 'oom' };
    queueMicrotask(() => this.onmessage?.({ data: r }));
  }
  terminate() {}
}

const W = 8, H = 6;
function makeCtx() {
  const data = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < data.length; i++) data[i] = (i * 37) % 256;
  return {
    getImageData: () => ({ data: data.slice(), width: W, height: H }),
    createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
    putImageData: () => {},
  } as unknown as CanvasRenderingContext2D;
}

const file = (name: string) => new File([new Uint8Array([1, 2, 3])], name, { type: 'image/jpeg' });
const tick = () => new Promise((r) => setTimeout(r, 0));
const DECODE_FAILED = '画像を読み込めませんでした';
const ENCODE_FAILED = '画像の処理に失敗しました';

interface Setup {
  initReply?: InitReply;
  /** n 回目 (0 から) の自動のぼかしの頼みに、Worker が誤りを返すか */
  failBlurAt?: number[];
  manualOnLoadCancel?: boolean;
  /** 自動の描き直しの門 (開けるまで、その画像の描き直しは止まっている) */
  gated?: boolean;
}

function setup(opts: Setup = {}) {
  const log: string[] = [];
  let blurCount = 0;
  const gates: (() => void)[] = [];
  const blurrer = createFaceBlurrer({
    createWorker: () =>
      new FakeWorker(opts.initReply ?? 'ready', () => ((opts.failBlurAt ?? []).includes(blurCount++) ? 'error' : 'done'), log),
    modelUrl: () => 'http://localhost/models/yunet/face_detection_yunet_2026may.onnx',
  });
  const controller: ManualBlurController = createManualBlurController();
  const requests: ManualBlurRequest[] = [];
  controller.subscribe(() => {
    const r = controller.current();
    if (r) requests.push(r);
  });
  // 投稿の画面 (SpotFormSheet.tsx) と同じ組み立て。描き直しだけ偽物 (bad- で始まる名は、読めない画像。
  // enc- で始まる名は、ぼかした後の書き出しに失敗する画像 (自動のぼかしの失敗ではない))
  const intake = createImageIntake({
    processFile: async (f, guard) => {
      if (opts.gated) await new Promise<void>((r) => gates.push(r));
      if (f.name.startsWith('bad-')) throw new Error(DECODE_FAILED);
      guard();
      await blurrer.beforeEncode(makeCtx(), W, H);
      if (f.name.startsWith('enc-')) throw new Error(ENCODE_FAILED);
      log.push(`auto:${f.name}`);
      return new File([f], `auto-${f.name}`);
    },
    preload: () => blurrer.preload(),
    whenReady: () => blurrer.whenReady(),
    release: () => blurrer.release(),
    processManually: async (f, guard, index, total) => {
      if (f.name.startsWith('bad-')) throw new Error(DECODE_FAILED);
      await createManualBeforeEncode(controller, index, total, guard)(makeCtx(), W, H);
      log.push(`manual:${f.name}`);
      return new File([f], `manual-${f.name}`);
    },
    isBlurFailure: (e) => e instanceof FaceBlurError,
    isManualSkip: (e) => (e instanceof ManualBlurSkipped ? { rest: e.rest } : null),
    cancelManual: () => controller.cancelAll(),
    manualOnLoadCancel: opts.manualOnLoadCancel ?? MANUAL_BLUR_POLICY.enterOnLoadCancel,
  });

  /** 手でぼかす画面への頼みが出るまで待つ */
  async function nextRequest(): Promise<ManualBlurRequest> {
    for (let i = 0; i < 200 && !controller.current(); i++) await tick();
    const r = controller.current();
    expect(r).not.toBeNull();
    return r!;
  }
  /** 画面の答え */
  async function answer(a: ManualBlurAnswer) {
    const r = await nextRequest();
    controller.answer(r.id, a);
    return r;
  }
  async function waitGate(n: number) {
    for (let i = 0; i < 200 && gates.length < n; i++) await tick();
    expect(gates.length).toBe(n);
  }
  return { intake, controller, requests, log, gates, nextRequest, answer, waitGate };
}

const REGION = { x0: 1, y0: 1, x1: 6, y1: 5, shape: 'ellipse' as const };

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('R-SV-11: 自動でぼかせなかった画像は、手でぼかす画面に回す (#23 の PR-3)', () => {
  it('ぼかしの道具を読み込めないときは、選んだ画像をすべて、選んだ順に 1 枚ずつ手でぼかす画面に回す', async () => {
    const t = setup({ initReply: 'initError' });
    t.intake.open();
    const phases: IntakePhase[] = [];
    const p = t.intake.add([file('a'), file('b')], (ph) => phases.push(ph));
    const r1 = await t.answer({ kind: 'apply', regions: [REGION] });
    expect([r1.index, r1.total]).toEqual([1, 2]);
    const r2 = await t.answer({ kind: 'apply', regions: [] }); // G2: 示した所が 0 で「ぼかさずに付ける」
    expect([r2.index, r2.total]).toEqual([2, 2]);
    const r = await p;
    expect(r?.added.map((f) => f.name)).toEqual(['manual-a', 'manual-b']);
    expect(r?.failures).toEqual([]);
    expect(phases).toEqual([
      { kind: 'loading' },
      { kind: 'manual', current: 1, total: 2 },
      { kind: 'manual', current: 2, total: 2 },
    ]);
    expect(t.log.filter((x) => x === 'blur')).toEqual([]); // 道具が無いので、自動のぼかしには頼んでいない
  });

  it('1 枚の自動のぼかしに失敗した画像だけを、自動の組の後に回す (付ける順は、自動でぼかせた画像が先)', async () => {
    const t = setup({ failBlurAt: [1] });
    t.intake.open();
    const phases: IntakePhase[] = [];
    const p = t.intake.add([file('a'), file('b'), file('c')], (ph) => phases.push(ph));
    const req = await t.answer({ kind: 'apply', regions: [REGION] });
    expect([req.index, req.total]).toEqual([1, 1]);
    const r = await p;
    expect(r?.added.map((f) => f.name)).toEqual(['auto-a', 'auto-c', 'manual-b']);
    expect(r?.failures).toEqual([]);
    expect(phases.slice(1)).toEqual([
      { kind: 'processing', current: 1, total: 3 },
      { kind: 'processing', current: 2, total: 3 },
      { kind: 'processing', current: 3, total: 3 },
      { kind: 'manual', current: 1, total: 1 },
    ]);
  });

  it('読めない画像は、手でぼかす画面に回さない (前と同じく、その画像だけ付けず、文言を出す)', async () => {
    const t = setup({ initReply: 'initError' });
    t.intake.open();
    const p = t.intake.add([file('bad-x'), file('a')], () => {});
    await t.answer({ kind: 'apply', regions: [] });
    const r = await p;
    // 道具が読めない組では、どれも手でぼかす道に入るが、読めない画像は手でぼかす画面に出す前に失敗する
    expect(r?.added.map((f) => f.name)).toEqual(['manual-a']);
    expect(r?.failures).toEqual([{ message: DECODE_FAILED, count: 1 }]);
    expect(t.requests.map((q) => q.index)).toEqual([2]);

    const t2 = setup();
    t2.intake.open();
    const r2 = await t2.intake.add([file('bad-y'), file('b')], () => {});
    expect(r2?.added.map((f) => f.name)).toEqual(['auto-b']);
    expect(r2?.failures).toEqual([{ message: DECODE_FAILED, count: 1 }]);
    expect(t2.requests).toEqual([]); // 自動の組で読めない画像は、手でぼかす画面に回さない

    // ぼかした後の書き出しの失敗も、自動のぼかしの失敗ではないので回さない (手でぼかす画面は、読めた画像なら出てしまう)
    const t3 = setup();
    t3.intake.open();
    const phases: IntakePhase[] = [];
    const r3 = await t3.intake.add([file('enc-z'), file('c')], (ph) => phases.push(ph));
    expect(r3?.added.map((f) => f.name)).toEqual(['auto-c']);
    expect(r3?.failures).toEqual([{ message: ENCODE_FAILED, count: 1 }]);
    expect(t3.requests).toEqual([]);
    expect(phases.some((ph) => ph.kind === 'manual')).toBe(false);
  });

  it('「この画像を付けない」はその画像だけ付けず、文言を出さない。「残りを付けない」は残りを頼まない', async () => {
    const t = setup({ initReply: 'initError' });
    t.intake.open();
    const p = t.intake.add([file('a'), file('b'), file('c'), file('d')], () => {});
    await t.answer({ kind: 'skip' });
    await t.answer({ kind: 'apply', regions: [REGION] });
    await t.answer({ kind: 'skipRest' });
    const r = await p;
    expect(r?.added.map((f) => f.name)).toEqual(['manual-b']);
    expect(r?.failures).toEqual([]);
    expect(t.requests.map((q) => q.index)).toEqual([1, 2, 3]); // 4 枚目は頼まない
  });

  it('手でぼかす間に画面を閉じたら、頼みを止め、何も付けず (null)、残りを頼まない。新しい中身になったときも同じ', async () => {
    for (const end of ['close', 'newSession'] as const) {
      const t = setup({ initReply: 'initError' });
      t.intake.open();
      const p = t.intake.add([file('a'), file('b')], () => {});
      await t.nextRequest();
      t.intake[end]();
      expect(t.controller.current()).toBeNull();
      expect(await p).toBeNull();
      await tick();
      expect(t.requests).toHaveLength(1);
      expect(t.log.filter((x) => x.startsWith('manual:'))).toEqual([]);
    }
  });
});

describe('R-SV-11: 自動のぼかしは、画面の操作では飛ばせない (#23 の PR-3)', () => {
  it('自動でぼかせた画像は、手でぼかす画面に出さない (投稿者が自動のぼかしを外して付けることはできない)', async () => {
    const t = setup();
    t.intake.open();
    const phases: IntakePhase[] = [];
    const r = await t.intake.add([file('a'), file('b')], (ph) => phases.push(ph));
    expect(r?.added.map((f) => f.name)).toEqual(['auto-a', 'auto-b']);
    expect(t.log).toEqual(['blur', 'auto:a', 'blur', 'auto:b']);
    expect(t.requests).toEqual([]);
    expect(phases.some((ph) => ph.kind === 'manual')).toBe(false);
  });

  it('読み込みを待つ間の「やめる」では、手でぼかす画面に入らない (G1)。どの画像も付けない', async () => {
    const t = setup({ initReply: 'hang' });
    t.intake.open();
    const p = t.intake.add([file('a'), file('b')], () => {});
    await tick();
    t.intake.cancel();
    const r = await p;
    expect(r?.added).toEqual([]);
    expect(r?.failures).toEqual([{ message: INTAKE_CANCELLED_MESSAGE, count: 2 }]);
    await tick();
    expect(t.requests).toEqual([]);
    expect(t.controller.current()).toBeNull();
  });

  it('(G1 の替え口) policy を「入る」に替えたときだけ、「やめる」で手でぼかす画面に入る', async () => {
    const t = setup({ initReply: 'hang', manualOnLoadCancel: true });
    t.intake.open();
    const p = t.intake.add([file('a')], () => {});
    await tick();
    t.intake.cancel();
    await t.answer({ kind: 'skip' });
    expect(await p).toEqual({ added: [], failures: [] });
    expect(t.requests).toHaveLength(1);
  });

  it('自動の処理に入った後の「やめる」は効かない (自動のぼかしを経ずに付くことも、手でぼかす画面に入ることもない)', async () => {
    const t = setup({ gated: true });
    t.intake.open();
    const p = t.intake.add([file('a')], () => {});
    await t.waitGate(1);
    t.intake.cancel();
    t.gates[0]();
    const r = await p;
    expect(r?.added.map((f) => f.name)).toEqual(['auto-a']);
    expect(t.log).toEqual(['blur', 'auto:a']); // 自動のぼかしを経て付く
    expect(t.requests).toEqual([]);
  });

  it('自動の処理の途中で画面を閉じても、ぼかしていない画像は付かず、手でぼかす画面にも入らない', async () => {
    const t = setup({ gated: true });
    t.intake.open();
    const p = t.intake.add([file('a'), file('b')], () => {});
    await t.waitGate(1);
    t.intake.close();
    t.gates[0]();
    expect(await p).toBeNull();
    await tick();
    expect(t.log).toEqual([]);
    expect(t.requests).toEqual([]);
  });

  it('自動のぼかしに失敗した画像は、手でぼかす画面で投稿者が選ばない限り付かない (付けないを選べば、失敗の文言も出さない)', async () => {
    const t = setup({ failBlurAt: [0] });
    t.intake.open();
    const p = t.intake.add([file('a')], () => {});
    await t.answer({ kind: 'skip' });
    const r = await p;
    expect(r).toEqual({ added: [], failures: [] });
    expect(JSON.stringify(r)).not.toContain(FACE_BLUR_FAILED_MESSAGE);
  });
});
