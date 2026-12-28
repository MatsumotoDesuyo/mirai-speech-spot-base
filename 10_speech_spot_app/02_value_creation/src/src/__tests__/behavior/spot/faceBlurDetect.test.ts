/**
 * 振る舞いテスト: 顔の検出 (YuNet の入力と出力の読み方、置いたモデル)
 *
 * 仕様根拠:
 *   - Rule: SpotValidation (R-SV-11)
 *   - ImageManagement の「顔のぼかし」
 *   - 計画の 3 (#23 の 7957943363) の推しの値: 閾値 0.5、検出の箱を幅 1.35 倍・高さ 1.25 倍に広げてから P7
 *
 * 出力の読み方は OpenCV の FaceDetectorYN と同じ (stride 8・16・32、score = sqrt(cls × obj))。
 * 置いたモデルは、onnxruntime-web (Node の WASM。ブラウザと同じ計算の道) で読み込んで走らせる (人の写らない合成の画像で)。
 */
import { createHash } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import * as ort from 'onnxruntime-web';
import {
  YUNET_PARAMS,
  decodeYunet,
  faceToBlurRegion,
  nonMaxSuppression,
  toYunetInput,
  type FaceBox,
  type YunetOutputs,
} from '@/lib/faceBlur/yunet';
import { YUNET_MODEL_PATH, YUNET_MODEL_SHA256 } from '@/lib/faceBlur/model';

const APP_ROOT = path.resolve(__dirname, '../../../..');
const PUBLIC_DIR = path.join(APP_ROOT, 'public');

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
    out[`kps_${st}`] = { data: new Float32Array(n * 10) };
  }
  for (const [st, r, c, cls, obj, bb] of hits) {
    const i = r * (inW / st) + c;
    out[`cls_${st}`].data[i] = cls;
    out[`obj_${st}`].data[i] = obj;
    out[`bbox_${st}`].data.set(bb, i * 4);
  }
  return out;
}

describe('R-SV-11: 顔の検出 (YuNet)', () => {
  describe('値 (計画の 3 の推し。PM が認めた)', () => {
    it('閾値 0.5、NMS の重なり 0.3、ぼかしの範囲は検出の箱を幅 1.35 倍・高さ 1.25 倍に広げる', () => {
      expect(YUNET_PARAMS.scoreThreshold).toBe(0.5);
      expect(YUNET_PARAMS.nmsIouThreshold).toBe(0.3);
      expect(YUNET_PARAMS.blurWidthScale).toBe(1.35);
      expect(YUNET_PARAMS.blurHeightScale).toBe(1.25);
    });
  });

  describe('入力 (画素 → モデルの入力)', () => {
    it('縦横を 32 の倍数に詰め、BGR の順の面に並べ、値は 0〜255 のまま、詰めた所は 0', () => {
      const W = 33,
        H = 20;
      const px = new Uint8ClampedArray(W * H * 4);
      for (let i = 0; i < W * H; i++) {
        px[i * 4] = 10; // R
        px[i * 4 + 1] = 20; // G
        px[i * 4 + 2] = 30; // B
        px[i * 4 + 3] = 255;
      }
      const inp = toYunetInput(px, W, H);
      expect(inp.width).toBe(64);
      expect(inp.height).toBe(32);
      expect(inp.data).toHaveLength(3 * 64 * 32);
      const plane = 64 * 32;
      const at = (c: number, x: number, y: number) => inp.data[c * plane + y * 64 + x];
      expect([at(0, 0, 0), at(1, 0, 0), at(2, 0, 0)]).toEqual([30, 20, 10]); // B, G, R
      expect([at(0, 32, 19), at(1, 32, 19), at(2, 32, 19)]).toEqual([30, 20, 10]);
      expect([at(0, 33, 0), at(2, 0, 20), at(1, 63, 31)]).toEqual([0, 0, 0]); // 詰めた所
    });

    it('32 の倍数の大きさは、そのまま', () => {
      const inp = toYunetInput(new Uint8ClampedArray(64 * 32 * 4), 64, 32);
      expect([inp.width, inp.height]).toEqual([64, 32]);
    });
  });

  describe('出力の読み方', () => {
    it('stride・行・列と、箱のずれ・大きさの対数から、箱と score (sqrt(cls × obj)) を出す', () => {
      // stride 8 の (行 2, 列 3): 中心 ((3 + 0.5) × 8, (2 + 0.25) × 8) = (28, 18)、幅 2 × 8 = 16、高さ 4 × 8 = 32
      const out = makeOutputs(64, 64, [[8, 2, 3, 0.81, 1, [0.5, 0.25, Math.log(2), Math.log(4)]]]);
      const faces = decodeYunet(out, 64, 64);
      expect(faces).toHaveLength(1);
      expect(faces[0].x0).toBeCloseTo(20, 4);
      expect(faces[0].y0).toBeCloseTo(2, 4);
      expect(faces[0].x1).toBeCloseTo(36, 4);
      expect(faces[0].y1).toBeCloseTo(34, 4);
      expect(faces[0].score).toBeCloseTo(0.9, 6);
    });

    it('stride 16・32 の出力も読む', () => {
      const out = makeOutputs(64, 64, [
        [16, 1, 2, 1, 1, [0, 0, 0, 0]],
        [32, 1, 0, 1, 1, [0.5, 0.5, Math.log(3), Math.log(3)]],
      ]);
      const faces = decodeYunet(out, 64, 64).sort((a, b) => a.x0 - b.x0);
      expect(faces).toHaveLength(2);
      // stride 32 の (1, 0): 中心 (16, 48)、96×96
      expect([faces[0].x0, faces[0].y0, faces[0].x1, faces[0].y1].map((v) => Math.round(v) + 0)).toEqual([
        -32, 0, 64, 96,
      ]);
      // stride 16 の (1, 2): 中心 (32, 16)、16×16
      expect([faces[1].x0, faces[1].y0, faces[1].x1, faces[1].y1].map((v) => Math.round(v))).toEqual([24, 8, 40, 24]);
    });

    it('cls と obj は 0〜1 に丸めてから score にする (1 を超える・負の値)', () => {
      const out = makeOutputs(32, 32, [
        [8, 0, 0, 1.7, 1, [0, 0, 0, 0]],
        [8, 3, 3, 1, -0.4, [0, 0, 0, 0]],
      ]);
      const faces = decodeYunet(out, 32, 32);
      expect(faces).toHaveLength(1);
      expect(faces[0].score).toBe(1);
    });

    it('score が閾値 (0.5) 以上のものだけを返す', () => {
      const out = makeOutputs(64, 64, [
        [8, 0, 0, 0.25, 1, [0, 0, 0, 0]], // 0.5 → 残る
        [8, 4, 4, 0.2401, 1, [0, 0, 0, 0]], // 0.49 → 落とす
      ]);
      const faces = decodeYunet(out, 64, 64);
      expect(faces.map((f) => Math.round(f.score * 100))).toEqual([50]);
      expect(decodeYunet(out, 64, 64, 0.45)).toHaveLength(2);
    });

    it('重なる箱 (IoU が 0.3 を超える) は score の高いものだけを残し、離れた箱は残す', () => {
      const out = makeOutputs(64, 64, [
        [8, 2, 2, 0.81, 1, [0, 0, Math.log(2), Math.log(2)]], // 0.9
        [8, 2, 3, 0.64, 1, [-0.5, 0, Math.log(2), Math.log(2)]], // 0.8、ほぼ同じ所
        [8, 6, 6, 0.49, 1, [0, 0, Math.log(2), Math.log(2)]], // 0.7、離れた所
      ]);
      const faces = decodeYunet(out, 64, 64);
      expect(faces.map((f) => Math.round(f.score * 10))).toEqual([9, 7]);
    });

    it('出力が欠けていれば誤りを投げる (違うモデルを読んだとき)', () => {
      const out = makeOutputs(32, 32, []) as Record<string, unknown>;
      delete out.obj_16;
      expect(() => decodeYunet(out as YunetOutputs, 32, 32)).toThrow();
    });

    it('NMS: 並びの順によらず、score の高い順に残す', () => {
      const a: FaceBox = { x0: 0, y0: 0, x1: 10, y1: 10, score: 0.6 };
      const b: FaceBox = { x0: 1, y0: 1, x1: 11, y1: 11, score: 0.9 };
      const c: FaceBox = { x0: 50, y0: 50, x1: 60, y1: 60, score: 0.7 };
      expect(nonMaxSuppression([a, b, c], 0.3)).toEqual([b, c]);
    });
  });

  describe('ぼかしの範囲', () => {
    it('検出の箱を、中心のまわりに幅 1.35 倍・高さ 1.25 倍に広げた楕円にする', () => {
      const r = faceToBlurRegion({ x0: 100, y0: 200, x1: 200, y1: 280, score: 0.9 });
      expect(r.shape).toBe('ellipse');
      expect((r.x0 + r.x1) / 2).toBeCloseTo(150, 6);
      expect((r.y0 + r.y1) / 2).toBeCloseTo(240, 6);
      expect(r.x1 - r.x0).toBeCloseTo(135, 6);
      expect(r.y1 - r.y0).toBeCloseTo(100, 6);
    });
  });

  describe('置いたモデル (自分の origin から配る)', () => {
    const modelFile = path.join(PUBLIC_DIR, YUNET_MODEL_PATH);

    it('読む所は、自分の origin の下の決まったパス (外の取得先を持たない)', () => {
      expect(YUNET_MODEL_PATH).toBe('/models/yunet/face_detection_yunet_2026may.onnx');
      expect(existsSync(modelFile)).toBe(true);
    });

    it('モデルの中身は、出どころ (OpenCV Zoo の commit 48b10fa) の sha256 と同じ', () => {
      expect(YUNET_MODEL_SHA256).toBe('ebafce4e3c118d6554634be5c27ab333b4c047a9a8c3faf1d7cf93101c22f0f0');
      const got = createHash('sha256').update(readFileSync(modelFile)).digest('hex');
      expect(got).toBe(YUNET_MODEL_SHA256);
    });

    it('MIT の LICENSE を同じフォルダに添える', () => {
      const license = readFileSync(path.join(path.dirname(modelFile), 'LICENSE'), 'utf8');
      expect(license).toMatch(/^MIT License/);
      expect(license).toContain('Copyright (c) 2020 Shiqi Yu');
    });

    it('onnxruntime-web で読み込めて、人の写らない画像からは顔を出さない', async () => {
      ort.env.wasm.numThreads = 1;
      ort.env.logLevel = 'error';
      const session = await ort.InferenceSession.create(readFileSync(modelFile));
      expect(session.inputNames).toEqual(['input']);
      const W = 96,
        H = 70; // 詰めて 96×96
      const px = new Uint8ClampedArray(W * H * 4);
      for (let y = 0; y < H; y++)
        for (let x = 0; x < W; x++) {
          const i = (y * W + x) * 4;
          px[i] = 90 + (x % 7);
          px[i + 1] = 120;
          px[i + 2] = 150 + (y % 5);
          px[i + 3] = 255; // なだらかな模様
        }
      const inp = toYunetInput(px, W, H);
      const out = await session.run({ input: new ort.Tensor('float32', inp.data, [1, 3, inp.height, inp.width]) });
      for (const st of [8, 16, 32]) {
        const n = (inp.width / st) * (inp.height / st);
        expect(out[`cls_${st}`].data).toHaveLength(n);
        expect(out[`obj_${st}`].data).toHaveLength(n);
        expect(out[`bbox_${st}`].data).toHaveLength(n * 4);
      }
      expect(decodeYunet(out as unknown as YunetOutputs, inp.width, inp.height)).toEqual([]);
      await session.release();
    }, 30_000); // runtime (wasm) とモデルの読み込みを含む。ほかのテストのファイルと並べて走らせても落ちないよう、既定の 5 秒より長く待つ
  });

  describe('runtime の取得先', () => {
    it('Worker が読む onnxruntime-web の束ね (wasm の道) は、外の CDN を指さず、wasm を自分の隣 (import.meta.url) から読む', () => {
      const dist = path.join(APP_ROOT, 'node_modules/onnxruntime-web/dist/ort.wasm.bundle.min.mjs');
      const src = readFileSync(dist, 'utf8');
      expect(src).not.toMatch(/jsdelivr|unpkg|cdnjs|cdn\./i);
      expect(src).toContain('new URL("ort-wasm-simd-threaded.wasm",import.meta.url)');
    });
  });
});
