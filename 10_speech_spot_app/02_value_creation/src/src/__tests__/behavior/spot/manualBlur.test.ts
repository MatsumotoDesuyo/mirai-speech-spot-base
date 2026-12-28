/**
 * 振る舞いテスト: 手でぼかす画面の中身 (示した所の扱い・頼みと答え・手でぼかすための beforeEncode)
 *
 * 仕様根拠:
 *   - Rule: SpotValidation (R-SV-11)
 *   - ImageManagement の「顔のぼかし」の「手でぼかす」
 *   - MO の決め: G (改め) (#23 の 7957050299)、G1 は入らない・G2 はよい (#23 の 7989732726)
 *
 * 画面の部品 (ManualBlurEditor.tsx) は node の環境のテストに入らない。
 * 画面の手は、本物のブラウザ (headless の Edge) で確かめる (PR の本文)。
 */
import { describe, it, expect } from 'vitest';
import {
  EMPTY_REGIONS,
  TAP_SIZE_RATIO,
  dragRegion,
  hitTest,
  overlapsImage,
  regionsReducer,
  scaleRegion,
  tapRegion,
  toImagePoint,
} from '@/lib/manualBlur/regions';
import {
  createManualBeforeEncode,
  createManualBlurController,
  MANUAL_ANSWER_GUARD_MS,
  MANUAL_BLUR_FAILED_MESSAGE,
  MANUAL_EMPTY_ANSWER_GUARD_MS,
  answerGuardMs,
  ManualBlurCancelled,
  ManualBlurFailed,
  ManualBlurSkipped,
  type ManualBlurAnswer,
} from '@/lib/manualBlur/controller';
import {
  BOX_MIN_CSS_PX,
  GESTURE_IDLE,
  gestureCancel,
  gestureDown,
  gestureMove,
  gestureUp,
  type GestureState,
} from '@/lib/manualBlur/gesture';
import { MANUAL_BLUR_POLICY } from '@/lib/manualBlur/policy';
import { p7MaskAlpha, type BlurRegion } from '@/lib/faceBlur/p7';

const IMG = { width: 1920, height: 1440 };

describe('R-SV-11: 手でぼかす画面', () => {
  describe('MO の答え (ここ 1 か所に置く)', () => {
    it('G1: 読み込みを待つ間の「やめる」では入らない。G2: 示した所が 0 でも確定できる', () => {
      expect(MANUAL_BLUR_POLICY.enterOnLoadCancel).toBe(false);
      expect(MANUAL_BLUR_POLICY.allowEmptyConfirm).toBe(true);
    });
  });

  describe('示した所の扱い', () => {
    it('触れた所を中心に、顔は縦長の楕円 (幅 = 短辺 × 割合、高さ = 幅 × 1.25) を置く。大きさは 3%・6%・12%', () => {
      expect(TAP_SIZE_RATIO).toEqual({ small: 0.03, medium: 0.06, large: 0.12 });
      const r = tapRegion(500, 400, IMG, 'medium', 'ellipse');
      expect(r.shape).toBe('ellipse');
      expect(r.x1 - r.x0).toBeCloseTo(1440 * 0.06, 6);
      expect(r.y1 - r.y0).toBeCloseTo(1440 * 0.06 * 1.25, 6);
      expect((r.x0 + r.x1) / 2).toBeCloseTo(500, 6);
      expect((r.y0 + r.y1) / 2).toBeCloseTo(400, 6);
      expect(tapRegion(0, 0, IMG, 'small', 'ellipse').x1 * 2).toBeCloseTo(1440 * 0.03, 6);
      expect(tapRegion(0, 0, IMG, 'large', 'ellipse').x1 * 2).toBeCloseTo(1440 * 0.12, 6);
    });

    it('ナンバーは横長の角丸 (高さ = 短辺 × 割合、幅 = 高さ × 2)', () => {
      const r = tapRegion(100, 100, IMG, 'medium', 'roundedRect');
      expect(r.shape).toBe('roundedRect');
      expect(r.y1 - r.y0).toBeCloseTo(1440 * 0.06, 6);
      expect(r.x1 - r.x0).toBeCloseTo(1440 * 0.06 * 2, 6);
    });

    it('なぞって囲んだ矩形は、引いた向きによらず同じ範囲。小さすぎる囲みは null (触れたと同じに扱う)', () => {
      const a = dragRegion(300, 200, 900, 500, IMG, 'ellipse');
      const b = dragRegion(900, 500, 300, 200, IMG, 'ellipse');
      expect(a).toEqual({ x0: 300, y0: 200, x1: 900, y1: 500, shape: 'ellipse' });
      expect(b).toEqual(a);
      expect(dragRegion(100, 100, 110, 300, IMG, 'ellipse')).toBeNull(); // 幅 10px < 短辺の 1% (14.4px)
      expect(dragRegion(100, 100, 120, 120, IMG, 'roundedRect')).toEqual({
        x0: 100,
        y0: 100,
        x1: 120,
        y1: 120,
        shape: 'roundedRect',
      });
    });

    it('画像の外だけの範囲は置かない (端にかかる範囲は置く)', () => {
      expect(overlapsImage({ x0: -50, y0: -50, x1: -1, y1: -1, shape: 'ellipse' }, IMG)).toBe(false);
      expect(overlapsImage({ x0: 1920, y0: 0, x1: 2000, y1: 10, shape: 'ellipse' }, IMG)).toBe(false);
      expect(overlapsImage({ x0: -50, y0: -50, x1: 10, y1: 10, shape: 'ellipse' }, IMG)).toBe(true);
    });

    it('触れた所に範囲があれば、最後に置いたもの (上のもの) を選ぶ', () => {
      const regions: BlurRegion[] = [
        { x0: 0, y0: 0, x1: 100, y1: 100, shape: 'ellipse' },
        { x0: 50, y0: 50, x1: 150, y1: 150, shape: 'ellipse' },
      ];
      expect(hitTest(regions, 75, 75)).toBe(1);
      expect(hitTest(regions, 10, 10)).toBe(0);
      expect(hitTest(regions, 300, 300)).toBe(-1);
    });

    it('画面の座標を、表示の大きさによらず画像の座標に写す。見本の倍率に写す', () => {
      const rect = { left: 10, top: 20, width: 480, height: 360 };
      expect(toImagePoint(10 + 240, 20 + 90, rect, IMG)).toEqual({ x: 960, y: 360 });
      expect(scaleRegion({ x0: 100, y0: 200, x1: 300, y1: 400, shape: 'roundedRect' }, 0.5)).toEqual({
        x0: 50,
        y0: 100,
        x1: 150,
        y1: 200,
        shape: 'roundedRect',
      });
    });

    it('置く・選ぶ・選んだのを消す・1 つ戻す・初めに戻す', () => {
      const r1: BlurRegion = { x0: 0, y0: 0, x1: 10, y1: 10, shape: 'ellipse' };
      const r2: BlurRegion = { x0: 20, y0: 20, x1: 30, y1: 30, shape: 'roundedRect' };
      let s = regionsReducer(EMPTY_REGIONS, { type: 'add', region: r1 });
      s = regionsReducer(s, { type: 'add', region: r2 });
      expect(s.regions).toEqual([r1, r2]);
      s = regionsReducer(s, { type: 'select', index: 0 });
      expect(s.selected).toBe(0);
      expect(regionsReducer(s, { type: 'select', index: 5 }).selected).toBeNull();
      s = regionsReducer(s, { type: 'deleteSelected' });
      expect(s).toEqual({ regions: [r2], selected: null });
      expect(regionsReducer(s, { type: 'deleteSelected' })).toBe(s); // 選んでいなければ何もしない
      s = regionsReducer(s, { type: 'undo' });
      expect(s.regions).toEqual([]);
      expect(regionsReducer(regionsReducer(EMPTY_REGIONS, { type: 'add', region: r1 }), { type: 'reset' })).toEqual(
        EMPTY_REGIONS,
      );
    });
  });

  describe('頼みと答え (controller)', () => {
    const image = { data: new Uint8ClampedArray(4 * 4 * 4), width: 4, height: 4 };

    it('頼むと、画面が今の頼みを読めて、答えで約束が終わる。知らせが届く', async () => {
      const c = createManualBlurController();
      let notified = 0;
      const off = c.subscribe(() => notified++);
      const p = c.request(image, 1, 2);
      const req = c.current();
      expect(req).toMatchObject({ index: 1, total: 2, image });
      c.shown(req!.id, 1000);
      expect(c.answer(req!.id, { kind: 'skip' }, 1000 + MANUAL_ANSWER_GUARD_MS)).toBe(true);
      expect(await p).toEqual({ kind: 'skip' });
      expect(c.current()).toBeNull();
      expect(notified).toBe(2); // 頼んだ・答えた
      off();
    });

    it('今の頼みに当たらない答えは受けない', async () => {
      const c = createManualBlurController();
      const p = c.request(image, 1, 1);
      const id = c.current()!.id;
      c.shown(id + 1, 0); // 別の頼みの「見えた」は数えない
      expect(c.answer(id, { kind: 'skip' }, 1e9)).toBe(false);
      c.shown(id, 0);
      expect(c.answer(id + 1, { kind: 'skip' }, 1e9)).toBe(false);
      expect(c.current()).not.toBeNull();
      expect(c.answer(id, { kind: 'apply', regions: [] }, 1e9)).toBe(true);
      expect(await p).toEqual({ kind: 'apply', regions: [] });
      expect(c.answer(id, { kind: 'skip' }, 1e9)).toBe(false); // 答えた後の同じ id (同じ時の二度押し) は受けない
    });

    it('必須 1: 画像が見える前・見えてすぐ・見える前に始まった押しの答えは受けない (前の画像の二度押し・押しっぱなし・連打)', async () => {
      const c = createManualBlurController();
      const p = c.request(image, 1, 2);
      const id = c.current()!.id;
      expect(c.answer(id, { kind: 'apply', regions: [] }, 5000)).toBe(false); // まだ描かれていない
      c.shown(id, 1000);
      c.shown(id, 4000); // 2 度目の知らせで、見えた時刻を後ろにずらさない
      const marked: ManualBlurAnswer = { kind: 'apply', regions: [{ x0: 0, y0: 0, x1: 2, y1: 2, shape: 'ellipse' }] };
      for (const a of [marked, { kind: 'skip' } as const]) {
        expect(c.answer(id, a, 900)).toBe(false); // 見える前に始まった押し (押しっぱなし)
        expect(c.answer(id, a, 1000)).toBe(false); // 見えたときの押し
        expect(c.answer(id, a, 1000 + MANUAL_ANSWER_GUARD_MS - 1)).toBe(false); // 二度押しの 2 回目・連打
        expect(c.answer(id, a, Number.NaN)).toBe(false);
        expect(c.answer(id, a, -Infinity)).toBe(false); // この画面のボタンで始まっていない押し
      }
      expect(c.current()).not.toBeNull();
      expect(c.answer(id, { kind: 'skip' }, 1000 + MANUAL_ANSWER_GUARD_MS)).toBe(true);
      expect(await p).toEqual({ kind: 'skip' });
      expect(MANUAL_ANSWER_GUARD_MS).toBeGreaterThanOrEqual(500);
    });

    it('必須 1: 1 枚目を確定した押しの続き (二度押し) は、2 枚目の答えにならない', async () => {
      const c = createManualBlurController();
      const first = c.request(image, 1, 2);
      const a = c.current()!.id;
      c.shown(a, 0);
      expect(c.answer(a, { kind: 'apply', regions: [] }, MANUAL_EMPTY_ANSWER_GUARD_MS)).toBe(true);
      await first;
      const second = c.request(image, 2, 2);
      const b = c.current()!.id;
      const t = MANUAL_EMPTY_ANSWER_GUARD_MS;
      c.shown(b, t + 80); // 次の画像は、確定の 80 ms 後に描かれた
      for (const at of [t + 50, t + 90, t + 150, t + 300, t + 600]) {
        // 二度押し (150〜600 ms の間)・押しっぱなし・連打
        expect(c.answer(b, { kind: 'skip' }, at)).toBe(false);
        expect(c.answer(a, { kind: 'apply', regions: [] }, at + 1000)).toBe(false); // 古い id
      }
      expect(c.current()?.id).toBe(b);
      c.cancelAll();
      await expect(second).rejects.toBeInstanceOf(ManualBlurCancelled);
    });

    it('2 回目の推奨 1: 示さずに付ける答え (「ぼかさずに付ける」) は、見えてから 1.5 秒より後の押しだけを受ける。ほかの答えは 0.6 秒のまま', async () => {
      expect(MANUAL_EMPTY_ANSWER_GUARD_MS).toBe(1500);
      const empty: ManualBlurAnswer = { kind: 'apply', regions: [] };
      const marked: ManualBlurAnswer = { kind: 'apply', regions: [{ x0: 0, y0: 0, x1: 2, y1: 2, shape: 'ellipse' }] };
      expect(answerGuardMs(empty)).toBe(MANUAL_EMPTY_ANSWER_GUARD_MS);
      expect([answerGuardMs(marked), answerGuardMs({ kind: 'skip' }), answerGuardMs({ kind: 'skipRest' })]).toEqual([
        600, 600, 600,
      ]);
      const c = createManualBlurController();
      const p = c.request(image, 1, 1);
      const id = c.current()!.id;
      c.shown(id, 0);
      for (const at of [600, 700, 1000, 1499]) expect(c.answer(id, empty, at)).toBe(false);
      expect(c.answer(id, empty, 1500)).toBe(true);
      expect(await p).toEqual(empty);
      const q = c.request(image, 1, 1);
      c.shown(c.current()!.id, 0);
      expect(c.answer(c.current()!.id, marked, 600)).toBe(true);
      expect(await q).toEqual(marked);
    });

    it('2 回目の推奨 1: 1 枚目を「ぼかさずに付ける」で付けた押しの続き (1 秒までの二度押し・1 秒ほどの連打) は、2 枚目を付けない', async () => {
      const c = createManualBlurController();
      const empty: ManualBlurAnswer = { kind: 'apply', regions: [] };
      const first = c.request(image, 1, 3);
      c.shown(c.current()!.id, 0);
      const t0 = 2000; // 1 枚目を見てから押した
      expect(c.answer(c.current()!.id, empty, t0)).toBe(true);
      await first;
      const second = c.request(image, 2, 3);
      const b = c.current()!.id;
      c.shown(b, t0 + 120); // 2 枚目は 120 ms 後に描かれた
      const presses = [t0 + 700, t0 + 1000, ...Array.from({ length: 10 }, (_, i) => t0 + 100 * (i + 1))];
      for (const at of presses) expect(c.answer(b, empty, at)).toBe(false);
      expect(c.current()?.id).toBe(b);
      c.cancelAll();
      await expect(second).rejects.toBeInstanceOf(ManualBlurCancelled);
    });

    it('止めると (画面が閉じた・新しい中身)、待っている頼みは ManualBlurCancelled になる', async () => {
      const c = createManualBlurController();
      const p = c.request(image, 1, 1).catch((e: unknown) => e);
      c.cancelAll();
      expect(await p).toBeInstanceOf(ManualBlurCancelled);
      expect(c.current()).toBeNull();
      expect(() => c.cancelAll()).not.toThrow(); // 待っていなければ何もしない
    });
  });

  describe('手でぼかすための beforeEncode (確定した所だけを、元の大きさでぼかす)', () => {
    const W = 64,
      H = 48;
    /** 1px ごとの白黒の市松 (ぼけると平均に寄る) */
    function checkerCtx() {
      const data = new Uint8ClampedArray(W * H * 4);
      for (let y = 0; y < H; y++)
        for (let x = 0; x < W; x++) {
          const v = (x + y) % 2 ? 255 : 0;
          const i = (y * W + x) * 4;
          data[i] = data[i + 1] = data[i + 2] = v;
          data[i + 3] = 255;
        }
      const puts: Uint8ClampedArray[] = [];
      const ctx = {
        getImageData: () => ({ data, width: W, height: H }),
        putImageData: (img: { data: Uint8ClampedArray }) => puts.push(img.data.slice()),
      } as unknown as CanvasRenderingContext2D;
      return { ctx, data, original: data.slice(), puts };
    }

    async function run(answer: ManualBlurAnswer | 'cancel', guardAfter = false) {
      const c = createManualBlurController();
      const t = checkerCtx();
      let closed = false;
      const guard = () => {
        if (closed) throw new Error('closed');
      };
      const p = createManualBeforeEncode(c, () => ({ index: 1, total: 1 }), guard)(t.ctx, W, H);
      const done = Promise.resolve(p).then(
        () => null,
        (e: unknown) => e,
      );
      await Promise.resolve();
      if (guardAfter) closed = true;
      if (answer === 'cancel') c.cancelAll();
      else {
        const id = c.current()!.id;
        c.shown(id, 0);
        expect(c.answer(id, answer, answerGuardMs(answer))).toBe(true);
      }
      return { error: await done, ...t };
    }

    it('確定した所だけに P7 を当てて描き戻す (範囲の外の画素は変えない)', async () => {
      const region: BlurRegion = { x0: 16, y0: 12, x1: 48, y1: 36, shape: 'ellipse' };
      const { error, puts, original } = await run({ kind: 'apply', regions: [region] });
      expect(error).toBeNull();
      expect(puts).toHaveLength(1);
      const out = puts[0];
      let changedInside = 0;
      for (let y = 0; y < H; y++)
        for (let x = 0; x < W; x++) {
          const i = (y * W + x) * 4;
          const same = out[i] === original[i];
          if (p7MaskAlpha(x + 0.5, y + 0.5, region) === 0) expect(same).toBe(true);
          else if (!same) changedInside++;
        }
      expect(changedInside).toBeGreaterThan(300);
    });

    it('示した所が 0 で確定したら (G2)、画素を変えずに付ける', async () => {
      const { error, puts } = await run({ kind: 'apply', regions: [] });
      expect(error).toBeNull();
      expect(puts).toHaveLength(0);
    });

    it('「この画像を付けない」「残りを付けない」は ManualBlurSkipped を投げる (JPEG にしない)', async () => {
      const skip = await run({ kind: 'skip' });
      expect(skip.error).toBeInstanceOf(ManualBlurSkipped);
      expect((skip.error as ManualBlurSkipped).rest).toBe(false);
      expect(skip.puts).toHaveLength(0);
      const rest = await run({ kind: 'skipRest' });
      expect((rest.error as ManualBlurSkipped).rest).toBe(true);
    });

    it('止められたら (画面が閉じた) 投げる。答えた後に画面が閉じていても、ぼかさずに投げる (JPEG にしない)', async () => {
      const cancelled = await run('cancel');
      expect(cancelled.error).toBeInstanceOf(ManualBlurCancelled);
      const closed = await run({ kind: 'apply', regions: [{ x0: 0, y0: 0, x1: 10, y1: 10, shape: 'ellipse' }] }, true);
      expect(closed.error).toBeInstanceOf(Error);
      expect(closed.puts).toHaveLength(0);
      // 0 か所の確定 (G2) でも、答えた後に画面が閉じていたら投げる (付けない)
      const closedEmpty = await run({ kind: 'apply', regions: [] }, true);
      expect(closedEmpty.error).toBeInstanceOf(Error);
      expect(closedEmpty.error).not.toBeInstanceOf(ManualBlurSkipped);
    });

    it('頼む前に画面が閉じていたら、頼まずに投げる', async () => {
      const c = createManualBlurController();
      const t = checkerCtx();
      const err = await Promise.resolve(
        createManualBeforeEncode(
          c,
          () => ({ index: 1, total: 1 }),
          () => {
            throw new Error('closed');
          },
        )(t.ctx, W, H),
      ).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(Error);
      expect(c.current()).toBeNull();
    });

    it('推奨 3: 元の大きさでぼかせない・描き戻せない・画素を読めないときは、決まった日本語の文言で投げる (付けない)', async () => {
      const region: BlurRegion = { x0: 16, y0: 12, x1: 48, y1: 36, shape: 'ellipse' };
      for (const broken of ['put', 'get'] as const) {
        const c = createManualBlurController();
        const t = checkerCtx();
        const ctx = {
          getImageData:
            broken === 'get'
              ? () => {
                  throw new RangeError('Array buffer allocation failed');
                }
              : t.ctx.getImageData,
          putImageData: () => {
            throw new Error('injected failure');
          },
        } as unknown as CanvasRenderingContext2D;
        const done = Promise.resolve(
          createManualBeforeEncode(
            c,
            () => ({ index: 1, total: 1 }),
            () => {},
          )(ctx, W, H),
        ).then(
          () => null,
          (e: unknown) => e,
        );
        await Promise.resolve();
        if (broken === 'put') {
          const id = c.current()!.id;
          c.shown(id, 0);
          c.answer(id, { kind: 'apply', regions: [region] }, MANUAL_ANSWER_GUARD_MS);
        } else {
          expect(c.current()).toBeNull(); // 読めなければ、画面に出さない
        }
        const err = await done;
        expect(err).toBeInstanceOf(ManualBlurFailed);
        expect((err as Error).message).toBe(MANUAL_BLUR_FAILED_MESSAGE);
      }
    });
  });

  describe('指・マウスの扱い (gesture)', () => {
    const pt = (id: number, cx: number, cy: number) => ({ id, x: cx * 5, y: cy * 5, cx, cy });

    it('押して離すと触れる (押した所)。少し動いても (どちらかの向きが 12 CSS px より短ければ) 触れる (任意 1)', () => {
      // 9 px 動いた触れ (レビュー 1 回目の任意 1 の形) も、斜めに 11 px も触れる
      expect(BOX_MIN_CSS_PX).toBe(12);
      for (const [dx, dy] of [
        [0, 0],
        [9, 0],
        [9, 9],
        [11, -11],
        [3, 30],
        [BOX_MIN_CSS_PX - 1, 80],
      ]) {
        let s: GestureState = gestureDown(GESTURE_IDLE, pt(1, 100, 100));
        s = gestureMove(s, pt(1, 100 + dx, 100 + dy));
        const r = gestureUp(s, pt(1, 100 + dx, 100 + dy));
        expect(r.result).toEqual({ kind: 'tap', x: 500, y: 500 });
        expect(r.state).toEqual(GESTURE_IDLE);
      }
    });

    it('横と縦の両方に 12 CSS px 以上引いて離すと囲む (押した所から離した所まで)', () => {
      let s = gestureDown(GESTURE_IDLE, pt(1, 100, 100));
      s = gestureMove(s, pt(1, 120, 130));
      expect(s.drag).toMatchObject({ ax: 500, ay: 500, bx: 600, by: 650 });
      const r = gestureUp(s, pt(1, 100 - BOX_MIN_CSS_PX, 100 + BOX_MIN_CSS_PX));
      expect(r.result).toEqual({
        kind: 'box',
        ax: 500,
        ay: 500,
        bx: (100 - BOX_MIN_CSS_PX) * 5,
        by: (100 + BOX_MIN_CSS_PX) * 5,
      });
    });

    it('推奨 4: 指 2 本 (つまんで広げる・1 本を置いたままもう 1 本で触れる) では、何も置かない。すべて離れた後は、また 1 本で置ける', () => {
      // 2 本を置いて広げ、離す
      let s = gestureDown(GESTURE_IDLE, pt(1, 100, 100));
      s = gestureDown(s, pt(2, 140, 140));
      expect(s.drag).toBeNull();
      s = gestureMove(s, pt(1, 50, 50));
      s = gestureMove(s, pt(2, 200, 200));
      let up = gestureUp(s, pt(1, 50, 50));
      expect(up.result).toBeNull();
      up = gestureUp(up.state, pt(2, 200, 200));
      expect(up.result).toBeNull();
      expect(up.state).toEqual(GESTURE_IDLE);
      // 1 本を置いたまま、もう 1 本で触れて離し、初めの 1 本も離す
      s = gestureDown(GESTURE_IDLE, pt(3, 100, 100));
      s = gestureDown(s, pt(4, 160, 100));
      up = gestureUp(s, pt(4, 160, 100));
      expect(up.result).toBeNull();
      s = gestureDown(up.state, pt(5, 170, 100)); // 初めの指を置いたまま、また別の指
      expect(s.drag).toBeNull();
      up = gestureUp(s, pt(5, 170, 100));
      up = gestureUp(up.state, pt(3, 100, 100));
      expect(up.result).toBeNull();
      expect(up.state).toEqual(GESTURE_IDLE);
      // その後の 1 本の触れは置ける
      s = gestureDown(up.state, pt(6, 10, 10));
      expect(gestureUp(s, pt(6, 10, 10)).result).toEqual({ kind: 'tap', x: 50, y: 50 });
    });

    it('見ていない指の動き・離しは、引きを変えない。取り消された指の引きはやめる', () => {
      let s = gestureDown(GESTURE_IDLE, pt(1, 100, 100));
      expect(gestureMove(s, pt(9, 300, 300))).toBe(s);
      const other = gestureUp(s, pt(9, 300, 300));
      expect(other.result).toBeNull();
      expect(other.state.drag).toEqual(s.drag);
      s = gestureCancel(s, 1);
      expect(s).toEqual(GESTURE_IDLE);
      expect(gestureUp(s, pt(1, 100, 100)).result).toBeNull();
      // 2 本の後に 1 本が取り消され、残りが離れたら、元に戻る
      s = gestureDown(gestureDown(GESTURE_IDLE, pt(1, 0, 0)), pt(2, 10, 10));
      s = gestureCancel(s, 1);
      expect(s.multi).toBe(true);
      const last = gestureUp(s, pt(2, 10, 10));
      expect(last.result).toBeNull();
      expect(last.state).toEqual(GESTURE_IDLE);
    });
  });
});
