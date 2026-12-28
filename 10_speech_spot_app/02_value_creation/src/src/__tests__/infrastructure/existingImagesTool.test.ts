/**
 * 既にある画像を描き直す道具 (tools/existing-images。#24・#26) の、Node の側の純な部品
 *
 * 根拠: #24・#26 の計画 (#24 の 7999407205 の 3・4)
 *   - 台帳: 公開の一覧から 1 枚に 1 行。key の形を照らす (見込みの外の key は止める)
 *   - 新しい key: spots/<時刻>-<乱数の名>.jpg (新しく上がる画像と同じ形)
 *   - メタ情報: 出力の JPEG に、EXIF・XMP・IPTC・注記の区画が無いことを、描き直しと別の手で数える
 *   - 下見の箱: 顔は楕円、ナンバーと人だかりは角丸で P7 を当てる
 *   - 続きから流す: 描き直すかの判定 (出力と記録と今の箱)、key を 1 回だけ決める、記録は番号ごとに最後の行 (PR #133 のレビュー 1 回目の推奨 2)
 *   - check: 今の箱が、出力を作った記録の範囲と違えば落ちる (箱を足して process を流していない。推奨 1)
 *   - 頁の server: 配る道を照らす (推奨 2)
 * 頁の側 (Edge の中) は、ここでは試せない。`run.mjs selftest` (Edge で作り物の画像を描き直す) と、投稿の画面との比べで確かめる (PR の本文)
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it, expect, afterAll } from 'vitest';
import {
  NEW_KEY_RE,
  buildManifest,
  currentFailures,
  keyFor,
  loadState,
  needsProcess,
  newKeyOf,
  parseNumbers,
  recordRegionsSha,
  regionsFromBoxes,
  regionsSha,
  sha256,
} from '../../../tools/existing-images/lib/ledger.mjs';
import { assertCleanJpeg, jpegSegments, metadataSegments } from '../../../tools/existing-images/lib/jpeg.mjs';
import { startServer } from '../../../tools/existing-images/lib/server.mjs';

const BASE = 'https://images.example.com';
const RUN = path.resolve(__dirname, '../../../tools/existing-images/run.mjs');

// 一時のフォルダ: 作ったファイルとフォルダを覚えておき、終わりに 1 つずつ消す (再帰の削除を使わない)
const made: { files: string[]; dirs: string[] } = { files: [], dirs: [] };
function tempDir(prefix: string): string {
  const d = mkdtempSync(path.join(tmpdir(), prefix));
  made.dirs.push(d);
  return d;
}
function put(file: string, data: string | Buffer): void {
  const parts: string[] = [];
  for (let d = path.dirname(file); !made.dirs.includes(d) && d !== path.dirname(d); d = path.dirname(d))
    parts.unshift(d);
  for (const d of parts) {
    mkdirSync(d, { recursive: true });
    if (!made.dirs.includes(d)) made.dirs.push(d);
  }
  writeFileSync(file, data);
  if (!made.files.includes(file)) made.files.push(file);
}
afterAll(() => {
  for (const f of made.files) {
    try {
      unlinkSync(f);
    } catch {
      /* 既に無い */
    }
  }
  for (const d of [...made.dirs].sort((a, b) => b.length - a.length)) {
    try {
      rmdirSync(d);
    } catch {
      /* 道具が作った中身が残る (state など) */
    }
  }
});

/** 区画を並べた JPEG の頭 (SOI + 区画 + SOS の頭) */
function jpeg(...segs: [number, string][]): Buffer {
  const parts: Buffer[] = [Buffer.from([0xff, 0xd8])];
  for (const [marker, payload] of [...segs, [0xda, '\x00\x01\x01\x00\x00\x3f\x00'] as [number, string]]) {
    const p = Buffer.from(payload, 'latin1');
    const head = Buffer.alloc(4);
    head[0] = 0xff;
    head[1] = marker;
    head.writeUInt16BE(p.length + 2, 2);
    parts.push(head, p);
  }
  return Buffer.concat(parts);
}

describe('#24・#26: 既にある画像を描き直す道具', () => {
  describe('台帳 (buildManifest)', () => {
    it('spot の id の順、spot の中は画像の並びの順に、1 枚に 1 行。key と拡張子 (小文字) を取る', () => {
      const rows = buildManifest([
        { id: 'b', images: [`${BASE}/spots/1700000000001-IMG_1.JPG`, `${BASE}/spots/1700000000002-a.png`] },
        { id: 'a', images: [`${BASE}/spots/1700000000003-x_y.jpeg`] },
        { id: 'c', images: [] },
      ]);
      expect(rows).toEqual([
        {
          n: 1,
          spotId: 'a',
          index: 0,
          oldUrl: `${BASE}/spots/1700000000003-x_y.jpeg`,
          oldKey: 'spots/1700000000003-x_y.jpeg',
          ext: 'jpeg',
        },
        {
          n: 2,
          spotId: 'b',
          index: 0,
          oldUrl: `${BASE}/spots/1700000000001-IMG_1.JPG`,
          oldKey: 'spots/1700000000001-IMG_1.JPG',
          ext: 'jpg',
        },
        {
          n: 3,
          spotId: 'b',
          index: 1,
          oldUrl: `${BASE}/spots/1700000000002-a.png`,
          oldKey: 'spots/1700000000002-a.png',
          ext: 'png',
        },
      ]);
    });

    it('見込みの外の key (時刻の無いもの・英数字と . _ - のほかの字) は止める', () => {
      expect(() => buildManifest([{ id: 'a', images: [`${BASE}/spots/a.jpg`] }])).toThrow(/key の形/);
      expect(() => buildManifest([{ id: 'a', images: [`${BASE}/spots/1700000000001-a b.jpg`] }])).toThrow(/key の形/);
      expect(() => buildManifest([{ id: 'a', images: [`${BASE}/other/1700000000001-a.jpg`] }])).toThrow(/key の形/);
    });

    it('同じ URL が 2 度あれば止める (2 つの spot が同じ object を指す形は、見込みの外)', () => {
      const u = `${BASE}/spots/1700000000001-a.jpg`;
      expect(() =>
        buildManifest([
          { id: 'a', images: [u] },
          { id: 'b', images: [u] },
        ]),
      ).toThrow(/2 度/);
    });

    it('一覧の形が違えば止める', () => {
      expect(() => buildManifest({} as unknown as [])).toThrow();
      expect(() => buildManifest([{ id: 1, images: [] }] as unknown as [])).toThrow(/形/);
      expect(() => buildManifest([{ id: 'a', images: [1] }] as unknown as [])).toThrow(/字/);
    });
  });

  describe('新しい key', () => {
    it('spots/<13 桁の時刻>-<UUID か 32 桁の 16 進>.jpg (compressImage が付ける名と同じ形)', () => {
      expect(newKeyOf(1798043003500, '12345678-1234-4123-8123-123456789abc.jpg')).toBe(
        'spots/1798043003500-12345678-1234-4123-8123-123456789abc.jpg',
      );
      expect(newKeyOf(1798043003500, '0123456789abcdef0123456789abcdef.jpg')).toMatch(NEW_KEY_RE);
      expect(() => newKeyOf(1798043003500, 'IMG_0001.jpg')).toThrow();
      expect(() => newKeyOf(1798043003500, '12345678-1234-4123-8123-123456789abc.png')).toThrow();
      expect(NEW_KEY_RE.test('spots/1700000000001-IMG_1.jpg')).toBe(false);
    });
  });

  describe('メタ情報の区画 (metadataSegments)', () => {
    it('JFIF の APP0 と、sRGB の ICC の APP2 だけなら、無いとみなす (Chromium の Canvas の JPEG の形)', () => {
      const b = jpeg(
        [0xe0, 'JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00'],
        [0xe2, 'ICC_PROFILE\x00\x01\x01'],
        [0xdb, '\x00'.repeat(65)],
      );
      expect(metadataSegments(b)).toEqual([]);
      expect(jpegSegments(b).map((s) => s.name)).toEqual(['APP0', 'APP2', '0xdb', '0xda']);
    });

    it('EXIF・XMP (APP1)、IPTC (APP13)、注記 (COM)、ほかの APP、JFIF でない APP0、ICC でない APP2 を出す', () => {
      expect(metadataSegments(jpeg([0xe1, 'Exif\x00\x00II*\x00']))).toEqual(['APP1:Exif..']);
      expect(metadataSegments(jpeg([0xe1, 'http://ns.adobe.com/xap/1.0/\x00']))).toHaveLength(1);
      expect(metadataSegments(jpeg([0xed, 'Photoshop 3.0\x00']))).toEqual(['APP13:Photos']);
      expect(metadataSegments(jpeg([0xfe, 'hello']))).toEqual(['COM:hello']);
      expect(metadataSegments(jpeg([0xeb, 'JP\x00\x00']))).toHaveLength(1);
      expect(metadataSegments(jpeg([0xe0, 'JFXX\x00\x10']))).toHaveLength(1);
      expect(metadataSegments(jpeg([0xe2, 'MPF\x00II*\x00']))).toHaveLength(1);
    });

    it('SOS より後 (画素) は読まない。JPEG でなければ止める', () => {
      const b = Buffer.concat([
        jpeg([0xe0, 'JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00']),
        Buffer.from([0xff, 0xe1, 0x00, 0x04, 0x00, 0x00]),
      ]);
      expect(metadataSegments(b)).toEqual([]);
      expect(() => metadataSegments(Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'))).toThrow(/JPEG でない/);
    });
  });

  describe('下見の箱 → 手で足す範囲 (regionsFromBoxes)', () => {
    it('顔は楕円、ナンバーと人だかりは角丸。箱は [x0, y0, x1, y1]', () => {
      expect(
        regionsFromBoxes(
          { faces: [{ b: [1, 2, 30, 40], kind: 'real' }], plates: [{ b: [5, 6, 7, 8] }], crowds: [[10, 10, 20, 12]] },
          1,
        ),
      ).toEqual([
        { x0: 1, y0: 2, x1: 30, y1: 40, shape: 'ellipse' },
        { x0: 5, y0: 6, x1: 7, y1: 8, shape: 'roundedRect' },
        { x0: 10, y0: 10, x1: 20, y1: 12, shape: 'roundedRect' },
      ]);
      expect(regionsFromBoxes({ doubt: true, note: 'x' }, 2)).toEqual([]);
    });

    it('形の違う箱 (向きが逆・数でない・4 つでない) は止める', () => {
      expect(() => regionsFromBoxes({ faces: [{ b: [30, 2, 1, 40] }] }, 3)).toThrow(/3 番/);
      expect(() => regionsFromBoxes({ plates: [{ b: [1, 2, 'x', 4] }] }, 4)).toThrow();
      expect(() => regionsFromBoxes({ crowds: [[1, 2, 3]] }, 5)).toThrow();
    });
  });

  describe('番号の並び (parseNumbers)', () => {
    it('"1,5,9-12" を読む。無ければ null、形が違えば止める', () => {
      expect([...parseNumbers('1,5,9-12')!]).toEqual([1, 5, 9, 10, 11, 12]);
      expect(parseNumbers(undefined)).toBeNull();
      expect(() => parseNumbers('a')).toThrow();
    });
  });

  describe('下見の箱のファイルの番号', () => {
    it('中の n がファイルの番号と違えば止める (別の画像の箱を当てない)', () => {
      expect(() => regionsFromBoxes({ n: 7, faces: [{ b: [1, 2, 3, 4] }] }, 8)).toThrow(/8 番/);
      expect(regionsFromBoxes({ n: 8, faces: [{ b: [1, 2, 3, 4] }] }, 8)).toHaveLength(1);
    });
  });

  describe('続きから流す (needsProcess・keyFor・loadState)', () => {
    const regions = [{ x0: 1, y0: 2, x1: 30, y1: 40, shape: 'ellipse' }];
    const record = { n: 1, sha256: 'aa', manual: [], manualSha256: regionsSha([]) };

    it('出力が記録と同じで、今の箱が記録の範囲と同じなら飛ばす', () => {
      expect(needsProcess({ fetched: true, record, outputSha: 'aa', regions: [] })).toBe(false);
    });

    it('箱が変われば描き直す (足した・直した・外した)', () => {
      expect(needsProcess({ fetched: true, record, outputSha: 'aa', regions })).toBe(true);
      const withBox = { ...record, manual: regions, manualSha256: regionsSha(regions) };
      expect(needsProcess({ fetched: true, record: withBox, outputSha: 'aa', regions: [] })).toBe(true);
      const moved = [{ ...regions[0], x1: 31 }];
      expect(needsProcess({ fetched: true, record: withBox, outputSha: 'aa', regions: moved })).toBe(true);
    });

    it('記録が無い・出力が無い・出力が記録と違えば描き直す。取っていなければ描き直さない', () => {
      expect(needsProcess({ fetched: true, record: undefined, outputSha: 'aa', regions: [] })).toBe(true);
      expect(needsProcess({ fetched: true, record, outputSha: null, regions: [] })).toBe(true);
      expect(needsProcess({ fetched: true, record, outputSha: 'bb', regions: [] })).toBe(true);
      expect(needsProcess({ fetched: false, record: undefined, outputSha: null, regions })).toBe(false);
    });

    it('前の版の記録 (manualSha256 が無い) は、manual から照らす', () => {
      const old = { n: 1, sha256: 'aa', manual: regions };
      expect(recordRegionsSha(old)).toBe(regionsSha(regions));
      expect(needsProcess({ fetched: true, record: old, outputSha: 'aa', regions })).toBe(false);
    });

    it('key は 1 回だけ決める: 記録にあれば、それを返す (時刻と名が変わっても替えない)', () => {
      const keys = new Map([[1, { key: 'spots/1700000000000-12345678-1234-4123-8123-123456789abc.jpg' }]]);
      expect(keyFor(keys, 1, 1800000000000, 'aaaaaaaa-1234-4123-8123-123456789abc.jpg')).toEqual({
        key: 'spots/1700000000000-12345678-1234-4123-8123-123456789abc.jpg',
        isNew: false,
      });
      expect(keyFor(keys, 2, 1800000000000, 'aaaaaaaa-1234-4123-8123-123456789abc.jpg')).toEqual({
        key: 'spots/1800000000000-aaaaaaaa-1234-4123-8123-123456789abc.jpg',
        isNew: true,
      });
      expect(() => keyFor(keys, 3, 1800000000000, 'IMG_0001.jpg')).toThrow();
    });

    it('記録は番号ごとに最後の行を採る (描き直し直した後の記録)', () => {
      const work = tempDir('n24-state-');
      put(
        path.join(work, 'state', 'process.jsonl'),
        `${JSON.stringify({ n: 1, sha256: 'first' })}\n${JSON.stringify({ n: 2, sha256: 'x' })}\n${JSON.stringify({ n: 1, sha256: 'last' })}\n`,
      );
      const m = loadState(work, 'process');
      expect(m.get(1).sha256).toBe('last');
      expect(m.size).toBe(2);
    });

    it('今も失敗している番号: 後で成功したものは数えず、成功の後にまた失敗したものは数える', () => {
      const ok = [
        { n: 1, at: '2026-12-24T00:00:02Z' },
        { n: 2, at: '2026-12-24T00:00:02Z' },
      ];
      const err = [
        { n: 1, at: '2026-12-24T00:00:01Z' },
        { n: 2, at: '2026-12-24T00:00:03Z' },
        { n: 3, at: '2026-12-24T00:00:01Z' },
      ];
      expect(currentFailures(ok, err)).toEqual([2, 3]);
    });
  });

  describe('出力の門 (assertCleanJpeg)', () => {
    const ok = jpeg([0xe0, 'JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00'], [0xe2, 'ICC_PROFILE\x00\x01\x01']);
    it('JFIF と ICC だけの JPEG は通す', () => {
      expect(assertCleanJpeg(ok, 'image/jpeg')).toBe(ok);
    });
    it('メタ情報の区画があるか、JPEG でない型なら投げる (その画像は出力を置かない)', () => {
      expect(() => assertCleanJpeg(jpeg([0xe1, 'Exif\x00\x00II*\x00']), 'image/jpeg')).toThrow(/メタ情報/);
      expect(() => assertCleanJpeg(ok, 'image/png')).toThrow(/型/);
    });
  });

  describe('check: 下見の箱と出力の食い違い (run.mjs を走らせる)', () => {
    const out = jpeg([0xe0, 'JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00']);
    const keys = [
      'spots/1800000000001-12345678-1234-4123-8123-123456789ab1.jpg',
      'spots/1800000000002-12345678-1234-4123-8123-123456789ab2.jpg',
    ];
    function setUp(): string {
      const work = tempDir('n24-check-');
      const rows = [1, 2].map((n) => ({
        n,
        spotId: 's',
        index: n - 1,
        oldUrl: `${BASE}/spots/170000000000${n}-a${n}.jpg`,
        oldKey: `spots/170000000000${n}-a${n}.jpg`,
        ext: 'jpg',
      }));
      put(path.join(work, 'manifest.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
      put(
        path.join(work, 'state', 'fetch.jsonl'),
        rows
          .map((r) => JSON.stringify({ n: r.n, sha256: 'x', size: 1, type: 'image/jpeg', at: '2026-12-24T00:00:00Z' }))
          .join('\n') + '\n',
      );
      put(path.join(work, 'out', '1.jpg'), out);
      put(path.join(work, 'out', '2.jpg'), out);
      put(
        path.join(work, 'state', 'process.jsonl'),
        rows
          .map((r) =>
            JSON.stringify({
              n: r.n,
              key: keys[r.n - 1],
              sha256: sha256(out),
              size: out.length,
              width: 1,
              height: 1,
              faces: [],
              manual: [],
              manualSha256: regionsSha([]),
              at: '2026-12-24T00:00:01Z',
            }),
          )
          .join('\n') + '\n',
      );
      made.files.push(path.join(work, 'check.json'));
      return work;
    }
    const check = (work: string) => {
      const r = spawnSync(process.execPath, ['--no-warnings', RUN, 'check', '--work', work], { encoding: 'utf8' });
      return { status: r.status, out: JSON.parse(r.stdout) };
    };

    it('箱が無く、出力と記録が合えば通る (終了 0)', () => {
      const r = check(setUp());
      expect(r.status).toBe(0);
      expect(r.out.manualStale).toBe(0);
      expect(r.out.withoutVersion).toBe(2);
    });

    it('箱を足して process を流していなければ落ちる (終了 3)。その箱で作った記録があれば通る', () => {
      const work = setUp();
      const box = { n: 1, faces: [{ b: [0, 0, 1, 1], kind: 'real' }] };
      put(path.join(work, 'review', 'boxes', '1.json'), JSON.stringify(box));
      const stale = check(work);
      expect(stale.status).toBe(3);
      expect(stale.out.manualStale).toBe(1);
      expect(stale.out.manualStaleNs).toEqual([1]);
      // process を流した後と同じ形の記録を足す (同じ出力でも、記録の範囲が今の箱と合えば通る)
      const regions = regionsFromBoxes(box, 1);
      put(
        path.join(work, 'state', 'process.jsonl'),
        [1, 2]
          .map((n) =>
            JSON.stringify({
              n,
              key: keys[n - 1],
              sha256: sha256(out),
              size: out.length,
              width: 1,
              height: 1,
              faces: [],
              manual: n === 1 ? regions : [],
              manualSha256: regionsSha(n === 1 ? regions : []),
              at: '2026-12-24T00:00:02Z',
            }),
          )
          .join('\n') + '\n',
      );
      const fresh = check(work);
      expect(fresh.status).toBe(0);
      expect(fresh.out.manualStale).toBe(0);
    });

    it('箱のファイルの n が番号と違えば落ちる', () => {
      const work = setUp();
      put(path.join(work, 'review', 'boxes', '2.json'), JSON.stringify({ n: 1, faces: [] }));
      const r = check(work);
      expect(r.status).toBe(3);
      expect(r.out.boxErrorNs).toEqual([2]);
    });

    it('出力にメタ情報の区画があれば落ちる (process の門を通らずに置かれた出力)', () => {
      const work = setUp();
      const bad = jpeg([0xe0, 'JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00'], [0xe1, 'Exif\x00\x00II*\x00']);
      put(path.join(work, 'out', '1.jpg'), bad);
      put(
        path.join(work, 'state', 'process.jsonl'),
        [1, 2]
          .map((n) =>
            JSON.stringify({
              n,
              key: keys[n - 1],
              sha256: sha256(n === 1 ? bad : out),
              size: 1,
              width: 1,
              height: 1,
              faces: [],
              manual: [],
              manualSha256: regionsSha([]),
              at: '2026-12-24T00:00:02Z',
            }),
          )
          .join('\n') + '\n',
      );
      const r = check(work);
      expect(r.status).toBe(3);
      expect(r.out.metadata).toBe(1);
    });

    it('出力が記録と違えば落ちる', () => {
      const work = setUp();
      put(path.join(work, 'out', '2.jpg'), jpeg([0xe0, 'JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x01']));
      const r = check(work);
      expect(r.status).toBe(3);
      expect(r.out.outputHashMismatch).toBe(1);
    });
  });

  describe('頁の server (配る道の照らし)', () => {
    async function withServer(fn: (origin: string) => Promise<void>) {
      const app = tempDir('n24-srv-');
      put(
        path.join(app, 'src', 'lib', 'a.ts'),
        'export const x: number = 1;\nexport function f(s: string): string { return s; }\n',
      );
      put(path.join(app, 'src', 'lib', 'sub', 'b.ts'), 'import type { T } from "./t";\nexport const y = 2;\n');
      put(path.join(app, 'src', 'lib', 'a%20b.ts'), 'export const secret = 1;\n');
      put(path.join(app, 'page', 'index.html'), '<!doctype html><p>page</p>');
      put(path.join(app, 'page', 'page.mjs'), 'export {};\n');
      put(path.join(app, 'page', 'x%20y.mjs'), 'export {};\n');
      put(path.join(app, 'node_modules', 'onnxruntime-web', 'dist', 'ort.test.mjs'), 'export {};\n');
      put(path.join(app, 'node_modules', 'onnxruntime-web', 'dist', 'ort-x.wasm'), Buffer.from([0, 97, 115, 109]));
      put(path.join(app, 'node_modules', 'onnxruntime-web', 'dist', 'other.mjs'), 'export {};\n');
      put(path.join(app, 'public', 'models', 'yunet', 'm.onnx'), Buffer.from([1, 2, 3]));
      put(path.join(app, 'in1.jpg'), out1);
      put(path.join(app, 'package.json'), '{}');
      const server = await startServer({
        appRoot: app,
        pageDir: path.join(app, 'page'),
        imageFile: (kind: string, n: number) =>
          kind === 'in' && n === 1 ? { file: path.join(app, 'in1.jpg'), type: 'image/jpeg' } : null,
      });
      try {
        await fn(server.origin);
      } finally {
        await server.close();
      }
    }
    const out1 = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
    const get = async (origin: string, p: string, init?: RequestInit) => {
      const r = await fetch(origin + p, init);
      return { status: r.status, type: r.headers.get('content-type'), text: await r.text() };
    };

    it('頁・アプリの TS (型を取り除く)・ort の dist・モデル・画像を配る', async () => {
      await withServer(async (o) => {
        expect((await get(o, '/')).status).toBe(200);
        expect((await get(o, '/page/page.mjs')).status).toBe(200);
        for (const p of ['/app/lib/a.js', '/app/lib/a']) {
          const r = await get(o, p);
          expect(r.status).toBe(200);
          expect(r.type).toMatch(/javascript/);
          expect(r.text).toMatch(/export const x/);
          expect(r.text).not.toMatch(/: number|: string/);
        }
        const b = await get(o, '/app/lib/sub/b.js');
        expect(b.status).toBe(200);
        expect(b.text).not.toMatch(/import type/);
        expect((await get(o, '/ort/ort.test.mjs')).status).toBe(200);
        expect((await get(o, '/ort/ort-x.wasm')).type).toBe('application/wasm');
        expect((await get(o, '/models/yunet/m.onnx')).status).toBe(200);
        const img = await get(o, '/in/1');
        expect(img.status).toBe(200);
        expect(img.type).toBe('image/jpeg');
      });
    });

    it('英数字と . _ - のほかの字の名は、ファイルがあっても配らない', async () => {
      await withServer(async (o) => {
        expect((await get(o, '/app/lib/a%20b.js')).status).toBe(404);
        expect((await get(o, '/page/x%20y.mjs')).status).toBe(404);
      });
    });

    it('上の階層・決まった道の外・ort でない名・無い画像は 404、GET でない頼みは 405', async () => {
      await withServer(async (o) => {
        for (const p of [
          '/app/lib/../../package.json',
          '/app/lib/%2e%2e/%2e%2e/package',
          '/page/..%5c..%5cpackage.json',
          '/package.json',
          '/ort/other.mjs',
          '/in/2',
          '/out/1',
          '/app/other/a',
        ]) {
          expect((await get(o, p)).status, p).toBe(404);
        }
        expect((await get(o, '/', { method: 'POST' })).status).toBe(405);
      });
    });
  });
});
