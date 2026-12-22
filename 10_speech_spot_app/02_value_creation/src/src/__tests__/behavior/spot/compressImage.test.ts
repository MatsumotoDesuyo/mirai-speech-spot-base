/**
 * 振る舞いテスト: compressImage (上げる画像の描き直し)
 *
 * 仕様根拠:
 *   - Rule: SpotValidation (R-SV-08, R-SV-10)
 *   - ImageManagement の「対応フォーマット」「描き直し」
 *
 * 上げる画像は、どれもブラウザの Canvas で描き直した JPEG だけにする (#25)。
 * 元のファイルをそのまま返す道を持たないこと (メタ情報が上がらない)、元の名前を使わないこと、描き直しの順を留める。
 *
 * テストの環境は node (DOM も Canvas も無い)。document と Image を偽物にし、
 * Canvas の toBlob は決まったバイトを返す。heic-convert も偽物にする。
 * ブラウザの Canvas が書き出す JPEG にメタ情報が無いこと、向きが当たることは、ここでは確かめられない
 * (手元の本物のブラウザで確かめる。PR #114 の本文)。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// --- heic-convert の偽物 ---
const mockHeicConvert = vi.fn();
vi.mock('heic-convert/browser', () => ({
  default: (...args: unknown[]) => mockHeicConvert(...args),
}));

import { compressImage } from '@/lib/imageCompression';

// --- 偽物の Canvas と画像 ---

/** Canvas の toBlob が返すバイト (描き直した出力の印) */
const CANVAS_OUTPUT = new Uint8Array([0xff, 0xd8, ...Array.from('CANVAS-OUTPUT', (c) => c.charCodeAt(0)), 0xff, 0xd9]);
/** 元のファイルのメタ情報の印 (出力に届いてはならない) */
const METADATA_MARK = 'SECRET-GPS-MARKER';
/** 投稿の画面に出す決まった文言 */
const DECODE_FAILED = '画像を読み込めませんでした';
const PROCESS_FAILED = '画像の処理に失敗しました';
/** 出力の名前: 乱数の UUID か、32 桁の 16 進 (randomUUID の無い文脈) + .jpg */
const RANDOM_UUID_NAME = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jpg$/;
const RANDOM_HEX_NAME = /^[0-9a-f]{32}\.jpg$/;

type LogEntry = [string, ...unknown[]];
let log: LogEntry[];
/** object URL → Blob */
let urls: Map<string, Blob>;
let revoked: string[];
let urlCount: number;
/** 偽物の画像が読める Blob の大きさ (null なら読めない) */
let decode: (blob: Blob) => { width: number; height: number } | null;
/** toBlob が null を返すか */
let toBlobFails: boolean;
/** getContext が null を返すか */
let contextFails: boolean;

class FakeContext {
  fillStyle = '';
  fillRect(x: number, y: number, w: number, h: number) {
    log.push(['fillRect', this.fillStyle, x, y, w, h]);
  }
  drawImage(img: unknown, x: number, y: number, w: number, h: number) {
    log.push(['drawImage', (img as FakeImage).sourceUrl, x, y, w, h]);
  }
}

class FakeCanvas {
  width = 0;
  height = 0;
  readonly ctx = new FakeContext();
  getContext(type: string) {
    return type === '2d' && !contextFails ? this.ctx : null;
  }
  toBlob(cb: (blob: Blob | null) => void, type?: string, quality?: number) {
    log.push(['toBlob', type, quality, this.width, this.height]);
    setTimeout(() => cb(toBlobFails ? null : new Blob([CANVAS_OUTPUT], { type: type ?? 'image/png' })), 0);
  }
}

class FakeImage {
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  naturalWidth = 0;
  naturalHeight = 0;
  width = 0;
  height = 0;
  sourceUrl = '';
  set src(url: string) {
    this.sourceUrl = url;
    const blob = urls.get(url);
    setTimeout(() => {
      const size = blob ? decode(blob) : null;
      if (!size) {
        log.push(['decodeFailed', blob?.type]);
        this.onerror?.();
        return;
      }
      this.naturalWidth = this.width = size.width;
      this.naturalHeight = this.height = size.height;
      this.onload?.();
    }, 0);
  }
}

/** 元のファイル: 先頭に、メタ情報の区切り (APP1 Exif) の形と印を入れる */
function sourceFile(name: string, type: string, size = 200 * 1024): File {
  const head = new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0x00, 0x20, ...Array.from(`Exif\0\0${METADATA_MARK}`, (c) => c.charCodeAt(0))]);
  const body = new Uint8Array(Math.max(0, size - head.length));
  return new File([head, body], name, { type });
}

/** heic-convert の偽物の出力 (JPEG の形と印) */
function heicConverted(size = 100 * 1024): Uint8Array {
  const converted = new Uint8Array(size);
  converted.set([0xff, 0xd8], 0);
  converted.set(Array.from('HEIC-CONVERTED', (c) => c.charCodeAt(0)), 2);
  return converted;
}

async function bytesOf(blob: Blob): Promise<Uint8Array> {
  return new Uint8Array(await blob.arrayBuffer());
}

function contains(bytes: Uint8Array, text: string): boolean {
  return Buffer.from(bytes).includes(Buffer.from(text, 'latin1'));
}

function entries(kind: string): LogEntry[] {
  return log.filter((e) => e[0] === kind);
}

/** 出力の名前が乱数で、元の名前の字 (拡張子を除いた部分) を含まない */
function expectRandomName(output: File, originalName: string) {
  expect(output.name).toMatch(RANDOM_UUID_NAME);
  const base = originalName.replace(/\.[^/.]+$/, '');
  if (base) expect(output.name).not.toContain(base);
}

beforeEach(() => {
  log = [];
  urls = new Map();
  revoked = [];
  urlCount = 0;
  toBlobFails = false;
  contextFails = false;
  // 既定: HEIC のほかは 800x600 で読める
  decode = (blob) => (blob.type.startsWith('image/hei') ? null : { width: 800, height: 600 });
  mockHeicConvert.mockReset();
  vi.stubGlobal('document', { createElement: (tag: string) => (tag === 'canvas' ? new FakeCanvas() : null) });
  vi.stubGlobal('Image', FakeImage);
  vi.spyOn(URL, 'createObjectURL').mockImplementation((obj: Blob | MediaSource) => {
    const url = `blob:test/${urlCount++}`;
    urls.set(url, obj as Blob);
    return url;
  });
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation((url: string) => {
    revoked.push(url);
  });
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('compressImage: 上げる画像は描き直した JPEG だけ (R-SV-10)', () => {
  describe('そのまま返す道が無い', () => {
    it.each([
      ['photo.jpg', 'image/jpeg'],
      ['photo.png', 'image/png'],
      ['photo.webp', 'image/webp'],
    ])('R-SV-10: 1000 KB 以下の %s も描き直し、元のバイトを返さない', async (name, type) => {
      const input = sourceFile(name, type, 100 * 1024);

      const output = await compressImage(input);

      expect(output).not.toBe(input);
      expect(entries('toBlob')).toEqual([['toBlob', 'image/jpeg', 0.8, 800, 600]]);
      const bytes = await bytesOf(output);
      expect(bytes).toEqual(CANVAS_OUTPUT);
      expect(contains(bytes, METADATA_MARK)).toBe(false);
      expect(output.type).toBe('image/jpeg');
      expectRandomName(output, name);
    });

    it('R-SV-10: 1000 KB を超える JPEG も描き直す', async () => {
      const input = sourceFile('big.jpeg', 'image/jpeg', 1100 * 1024);

      const output = await compressImage(input);

      expect(entries('toBlob')).toHaveLength(1);
      expect(await bytesOf(output)).toEqual(CANVAS_OUTPUT);
      expectRandomName(output, 'big.jpeg');
    });

    it('R-SV-10: カメラの入力から来る形 (GIF など) も、読めれば JPEG に描き直す', async () => {
      const input = sourceFile('anim.gif', 'image/gif', 50 * 1024);

      const output = await compressImage(input);

      expect(entries('toBlob')).toHaveLength(1);
      expect(await bytesOf(output)).toEqual(CANVAS_OUTPUT);
      expect(output.type).toBe('image/jpeg');
      expectRandomName(output, 'anim.gif');
    });

    it('R-SV-08: HEIC をブラウザが読めるときは、heic-convert を使わずに描き直す', async () => {
      decode = () => ({ width: 800, height: 600 });
      const input = sourceFile('IMG_0001.HEIC', 'image/heic');

      const output = await compressImage(input);

      expect(mockHeicConvert).not.toHaveBeenCalled();
      expect(entries('toBlob')).toHaveLength(1);
      expect(await bytesOf(output)).toEqual(CANVAS_OUTPUT);
      expectRandomName(output, 'IMG_0001.HEIC');
    });

    it.each([
      ['小さい', 100 * 1024],
      ['大きい', 1100 * 1024],
    ])('R-SV-08: HEIC をブラウザが読めないときは heic-convert で変え、変えた後が%sときも描き直す', async (_label, convertedSize) => {
      mockHeicConvert.mockResolvedValue(heicConverted(convertedSize));
      // 型が空の HEIC (拡張子で見分ける)。ブラウザは読めず、heic-convert の出力 (JPEG) は読める
      decode = (blob) => (blob.type === 'image/jpeg' ? { width: 800, height: 600 } : null);
      const input = sourceFile('IMG_0002.heic', '');

      const output = await compressImage(input);

      expect(mockHeicConvert).toHaveBeenCalledTimes(1);
      const arg = mockHeicConvert.mock.calls[0][0] as { buffer: Uint8Array; format: string; quality: number };
      expect(arg.format).toBe('JPEG');
      // 中間の JPEG は、後で必ず描き直すので、道具の既定の品質 (0.92) にする
      expect(arg.quality).toBe(0.92);
      expect(entries('toBlob')).toEqual([['toBlob', 'image/jpeg', 0.8, 800, 600]]);
      const bytes = await bytesOf(output);
      expect(bytes).toEqual(CANVAS_OUTPUT);
      expect(contains(bytes, 'HEIC-CONVERTED')).toBe(false);
      expect(contains(bytes, METADATA_MARK)).toBe(false);
      expect(output.type).toBe('image/jpeg');
      expectRandomName(output, 'IMG_0002.heic');
    });

    it('R-SV-08: 拡張子の無い名前でも、型が HEIC ならブラウザが読めないときに heic-convert に回す', async () => {
      mockHeicConvert.mockResolvedValue(heicConverted());
      decode = (blob) => (blob.type === 'image/jpeg' ? { width: 800, height: 600 } : null);

      const output = await compressImage(sourceFile('photo', 'image/heic'));

      expect(mockHeicConvert).toHaveBeenCalledTimes(1);
      expect(await bytesOf(output)).toEqual(CANVAS_OUTPUT);
    });
  });

  describe('名前 (元の名前を使わない)', () => {
    it('R-SV-10: 撮った日時を持つ名前でも、出力の名前に元の名前の字が残らない', async () => {
      const output = await compressImage(sourceFile('IMG_20261222_153012.jpg', 'image/jpeg'));

      expectRandomName(output, 'IMG_20261222_153012.jpg');
      expect(output.name).not.toContain('2026');
      expect(output.name).not.toContain('IMG');
    });

    it('R-SV-10: 同じ名前の画像を同時に描き直しても、出力の名前は重ならない', async () => {
      const outputs = await Promise.all(
        Array.from({ length: 10 }, () => compressImage(sourceFile('photo.jpg', 'image/jpeg'))),
      );

      expect(new Set(outputs.map((o) => o.name)).size).toBe(10);
    });

    it('R-SV-10: randomUUID の無い文脈 (https でない) でも、乱数の名前にする', async () => {
      const real = globalThis.crypto;
      vi.stubGlobal('crypto', { getRandomValues: (a: Uint8Array<ArrayBuffer>) => real.getRandomValues(a) });

      const output = await compressImage(sourceFile('photo.jpg', 'image/jpeg'));

      expect(output.name).toMatch(RANDOM_HEX_NAME);
    });
  });

  describe('描き直しの形', () => {
    it.each([
      [4032, 3024, 1920, 1440],
      [3024, 4032, 1440, 1920],
      [1000, 3000, 640, 1920],
      [1234, 5678, 417, 1920],
      [800, 600, 800, 600],
      [1920, 1920, 1920, 1920],
    ])('R-SV-10: %ix%i の画像は、長辺 1920px までに縮めて %ix%i で描く (大きくはしない)', async (w, h, ew, eh) => {
      decode = () => ({ width: w, height: h });

      await compressImage(sourceFile('photo.jpg', 'image/jpeg'));

      expect(entries('drawImage')[0].slice(2)).toEqual([0, 0, ew, eh]);
      expect(entries('toBlob')).toEqual([['toBlob', 'image/jpeg', 0.8, ew, eh]]);
    });

    it('R-SV-10: 透明の画像のために、描く前に白で下地を塗る', async () => {
      await compressImage(sourceFile('logo.png', 'image/png'));

      const kinds = log.map((e) => e[0]);
      expect(kinds.indexOf('fillRect')).toBeGreaterThanOrEqual(0);
      expect(kinds.indexOf('fillRect')).toBeLessThan(kinds.indexOf('drawImage'));
      expect(entries('fillRect')[0]).toEqual(['fillRect', '#ffffff', 0, 0, 800, 600]);
    });

    it('R-SV-10: 使った object URL を放す', async () => {
      await compressImage(sourceFile('photo.jpg', 'image/jpeg'));

      expect(urlCount).toBe(1);
      expect(revoked).toEqual(['blob:test/0']);
    });
  });

  describe('描いた後・JPEG にする前の口 (beforeEncode。#23 のぼかしの差し込み口)', () => {
    it('R-SV-10: 描いた後・JPEG にする前に、Canvas の ctx と幅・高さを渡して呼び、終わるのを待つ', async () => {
      decode = () => ({ width: 4032, height: 3024 });
      const beforeEncode = vi.fn(async (ctx: CanvasRenderingContext2D, width: number, height: number) => {
        log.push(['beforeEncode', ctx instanceof FakeContext, width, height]);
        await new Promise((r) => setTimeout(r, 5));
        log.push(['beforeEncodeDone']);
      });

      await compressImage(sourceFile('photo.jpg', 'image/jpeg', 100 * 1024), { beforeEncode });

      expect(beforeEncode).toHaveBeenCalledTimes(1);
      expect(log.map((e) => e[0])).toEqual(['fillRect', 'drawImage', 'beforeEncode', 'beforeEncodeDone', 'toBlob']);
      expect(entries('beforeEncode')[0]).toEqual(['beforeEncode', true, 1920, 1440]);
    });

    it('R-SV-10: HEIC を heic-convert で変えた道でも、描いた後・JPEG にする前に口を 1 回呼ぶ', async () => {
      mockHeicConvert.mockResolvedValue(heicConverted());
      decode = (blob) => (blob.type === 'image/jpeg' ? { width: 3024, height: 4032 } : null);
      const beforeEncode = vi.fn(async (ctx: CanvasRenderingContext2D, width: number, height: number) => {
        log.push(['beforeEncode', ctx instanceof FakeContext, width, height]);
      });

      await compressImage(sourceFile('IMG_0005.heic', 'image/heic'), { beforeEncode });

      expect(mockHeicConvert).toHaveBeenCalledTimes(1);
      expect(beforeEncode).toHaveBeenCalledTimes(1);
      expect(log.map((e) => e[0])).toEqual(['decodeFailed', 'fillRect', 'drawImage', 'beforeEncode', 'toBlob']);
      expect(entries('beforeEncode')[0]).toEqual(['beforeEncode', true, 1440, 1920]);
    });

    it('R-SV-10: 口が失敗したら、JPEG にせず (上げず) に誤りを投げる', async () => {
      const failure = new Error('blur failed');
      const beforeEncode = vi.fn(() => {
        throw failure;
      });

      await expect(compressImage(sourceFile('photo.jpg', 'image/jpeg', 100 * 1024), { beforeEncode })).rejects.toBe(failure);
      expect(entries('toBlob')).toHaveLength(0);
    });

    it('R-SV-10: HEIC で口が失敗しても、heic-convert に回して描き直さない (誤りを投げる)', async () => {
      decode = () => ({ width: 800, height: 600 });
      const failure = new Error('blur failed');
      const beforeEncode = vi.fn(async () => {
        throw failure;
      });

      await expect(compressImage(sourceFile('IMG_0003.heic', 'image/heic'), { beforeEncode })).rejects.toBe(failure);
      expect(beforeEncode).toHaveBeenCalledTimes(1);
      expect(mockHeicConvert).not.toHaveBeenCalled();
      expect(entries('toBlob')).toHaveLength(0);
    });

    it('R-SV-10: heic-convert で変えた道で口が失敗したら、JPEG にせずに同じ誤りを投げる', async () => {
      mockHeicConvert.mockResolvedValue(heicConverted());
      decode = (blob) => (blob.type === 'image/jpeg' ? { width: 800, height: 600 } : null);
      const failure = new Error('blur failed');
      const beforeEncode = vi.fn(async () => {
        throw failure;
      });

      await expect(compressImage(sourceFile('IMG_0006.heic', ''), { beforeEncode })).rejects.toBe(failure);
      expect(beforeEncode).toHaveBeenCalledTimes(1);
      expect(entries('toBlob')).toHaveLength(0);
    });
  });

  describe('描けないとき (投稿の画面に出す決まった文言)', () => {
    it('R-SV-10: ブラウザが読めない画像 (HEIC でない) は、「画像を読み込めませんでした」で投げ、heic-convert を使わない', async () => {
      decode = () => null;

      await expect(compressImage(sourceFile('broken.jpg', 'image/jpeg', 100 * 1024))).rejects.toThrow(new RegExp(`^${DECODE_FAILED}$`));
      expect(mockHeicConvert).not.toHaveBeenCalled();
      expect(entries('toBlob')).toHaveLength(0);
    });

    it('R-SV-10: 幅か高さが 0 の画像は、「画像を読み込めませんでした」で投げる', async () => {
      decode = () => ({ width: 0, height: 0 });

      await expect(compressImage(sourceFile('empty.svg', 'image/svg+xml'))).rejects.toThrow(new RegExp(`^${DECODE_FAILED}$`));
      expect(entries('toBlob')).toHaveLength(0);
    });

    it('R-SV-08: heic-convert が失敗したら、元のファイルを返さずに「画像を読み込めませんでした」で投げる', async () => {
      mockHeicConvert.mockRejectedValue(new Error('HEIF image not found'));

      await expect(compressImage(sourceFile('IMG_0007.heic', 'image/heic'))).rejects.toThrow(new RegExp(`^${DECODE_FAILED}$`));
      expect(mockHeicConvert).toHaveBeenCalledTimes(1);
      expect(entries('toBlob')).toHaveLength(0);
    });

    it('R-SV-08: HEIC を heic-convert で変えた後も読めなければ、「画像を読み込めませんでした」で投げる', async () => {
      mockHeicConvert.mockResolvedValue(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]));
      decode = () => null;

      await expect(compressImage(sourceFile('IMG_0004.heif', 'image/heif'))).rejects.toThrow(new RegExp(`^${DECODE_FAILED}$`));
      expect(mockHeicConvert).toHaveBeenCalledTimes(1);
      expect(entries('toBlob')).toHaveLength(0);
    });

    it('R-SV-10: Canvas が JPEG を書き出せなければ、「画像の処理に失敗しました」で投げる', async () => {
      toBlobFails = true;

      await expect(compressImage(sourceFile('photo.jpg', 'image/jpeg', 100 * 1024))).rejects.toThrow(new RegExp(`^${PROCESS_FAILED}$`));
    });

    it('R-SV-10: Canvas の 2d が使えなければ、「画像の処理に失敗しました」で投げる', async () => {
      contextFails = true;

      await expect(compressImage(sourceFile('photo.jpg', 'image/jpeg', 100 * 1024))).rejects.toThrow(new RegExp(`^${PROCESS_FAILED}$`));
      expect(entries('toBlob')).toHaveLength(0);
    });
  });
});
