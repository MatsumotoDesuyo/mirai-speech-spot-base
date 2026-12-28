/**
 * 振る舞いテスト: 顔のぼかしの手順 (pipeline.ts) と、それを呼ぶ所
 *
 * 仕様根拠:
 *   - Rule: SpotValidation (R-SV-11)
 *   - #24・#26 の計画 (#24 の 7999407205 の 2・3): Worker の手順を純な関数 1 つに出し、Worker と、既にある画像を描き直す道具の
 *     両方がそれを呼ぶ (同じ手順を 2 か所に書かない)。振る舞いは変えない
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { blurFacesInPixels } from '@/lib/faceBlur/pipeline';
import { applyP7 } from '@/lib/faceBlur/p7';
import { decodeYunet, faceToBlurRegion, toYunetInput, type YunetInput, type YunetOutputs } from '@/lib/faceBlur/yunet';

const APP_ROOT = path.resolve(__dirname, '../../../..');

/** 入力 inW×inH の YuNet の出力を作る。hits は [stride, row, col, cls, obj, [dx, dy, lw, lh]] */
function makeOutputs(
  inW: number,
  inH: number,
  hits: [number, number, number, number, number, number[]][],
): YunetOutputs {
  const out: Record<string, { data: Float32Array }> = {};
  for (const st of [8, 16, 32]) {
    const n = (inW / st) * (inH / st);
    out[`cls_${st}`] = { data: new Float32Array(n) };
    out[`obj_${st}`] = { data: new Float32Array(n) };
    out[`bbox_${st}`] = { data: new Float32Array(n * 4) };
  }
  for (const [st, r, c, cls, obj, bb] of hits) {
    const i = r * (inW / st) + c;
    out[`cls_${st}`].data[i] = cls;
    out[`obj_${st}`].data[i] = obj;
    out[`bbox_${st}`].data.set(bb, i * 4);
  }
  return out;
}

/** 細かい模様の画素 (ぼかすと値が変わる) */
function pattern(w: number, h: number): Uint8ClampedArray {
  const px = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      px[i] = (x * 37 + y * 11) % 256;
      px[i + 1] = (x * 5 + y * 53) % 256;
      px[i + 2] = ((x ^ y) * 29) % 256;
      px[i + 3] = 255;
    }
  return px;
}

const W = 100,
  H = 70; // 詰めて 128×96
// stride 8 の (行 5, 列 6) に 1 つ: 中心 (52, 44)、幅・高さ 8 × e^1 ≈ 21.7
const HITS: [number, number, number, number, number, number[]][] = [[8, 5, 6, 0.9, 0.9, [0.5, 0.5, 1, 1]]];

describe('R-SV-11: 顔のぼかしの手順 (pipeline)', () => {
  it('今までの Worker の手順 (入力 → 推論 → 箱 → P7) と、画素も箱も同じになる', async () => {
    const outputs = makeOutputs(128, 96, HITS);
    const run = async () => outputs;

    // 今までの Worker の中の手順を、ここに写して残す (この PR の前の faceBlur.worker.ts の handle)
    const before = pattern(W, H);
    const input = toYunetInput(before, W, H);
    const facesBefore = decodeYunet(await run(), input.width, input.height);
    applyP7(before, W, H, facesBefore.map(faceToBlurRegion));

    const px = pattern(W, H);
    const faces = await blurFacesInPixels(px, W, H, run);

    expect(faces).toEqual(facesBefore);
    expect(faces).toHaveLength(1);
    expect(Buffer.from(px)).toEqual(Buffer.from(before));
    expect(Buffer.from(px)).not.toEqual(Buffer.from(pattern(W, H))); // ぼかした
  });

  it('推論には、toYunetInput と同じ入力 (32 の倍数に詰めた BGR の面) を渡す', async () => {
    const px = pattern(W, H);
    const expected = toYunetInput(pattern(W, H), W, H);
    let got: YunetInput | null = null;
    await blurFacesInPixels(px, W, H, async (input) => {
      got = input;
      return makeOutputs(input.width, input.height, []);
    });
    expect(got).not.toBeNull();
    expect(got!.width).toBe(128);
    expect(got!.height).toBe(96);
    expect(Buffer.from(got!.data.buffer)).toEqual(Buffer.from(expected.data.buffer));
  });

  it('顔が無ければ画素を変えず、空の並びを返す', async () => {
    const px = pattern(W, H);
    const faces = await blurFacesInPixels(px, W, H, async (input) => makeOutputs(input.width, input.height, []));
    expect(faces).toEqual([]);
    expect(Buffer.from(px)).toEqual(Buffer.from(pattern(W, H)));
  });

  it('推論が失敗したら投げ、画素を変えない', async () => {
    const px = pattern(W, H);
    await expect(
      blurFacesInPixels(px, W, H, async () => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(Buffer.from(px)).toEqual(Buffer.from(pattern(W, H)));
  });

  it('出力の形が合わなければ (違うモデル) 投げ、画素を変えない', async () => {
    const px = pattern(W, H);
    await expect(blurFacesInPixels(px, W, H, async () => makeOutputs(64, 64, []))).rejects.toThrow(/形が合わない/);
    expect(Buffer.from(px)).toEqual(Buffer.from(pattern(W, H)));
  });

  describe('呼ぶ所 (同じ手順を 2 か所に書かない)', () => {
    it('Worker は pipeline の関数を呼び、検出・P7 を直に呼ばない', () => {
      const src = readFileSync(path.join(APP_ROOT, 'src/lib/faceBlur/faceBlur.worker.ts'), 'utf8');
      expect(src).toMatch(/from '\.\/pipeline'/);
      expect(src).toMatch(/blurFacesInPixels\(/);
      expect(src).not.toMatch(/\b(applyP7|decodeYunet|toYunetInput|faceToBlurRegion)\b/);
    });

    it('既にある画像を描き直す道具 (#24) の頁も、pipeline の関数と、投稿の画面と同じ描き直し (compressImage) を呼ぶ', () => {
      const src = readFileSync(path.join(APP_ROOT, 'tools/existing-images/page/page.mjs'), 'utf8');
      expect(src).toMatch(/lib\/faceBlur\/pipeline\.js/);
      expect(src).toMatch(/lib\/imageCompression\.js/);
      expect(src).toMatch(/blurFacesInPixels\(/);
      expect(src).toMatch(/compressImage\(/);
      expect(src).not.toMatch(/\b(decodeYunet|toYunetInput|faceToBlurRegion)\b/);
    });
  });
});
