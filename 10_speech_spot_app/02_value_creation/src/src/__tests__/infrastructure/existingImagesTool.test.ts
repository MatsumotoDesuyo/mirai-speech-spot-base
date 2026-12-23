/**
 * 既にある画像を描き直す道具 (tools/existing-images。#24・#26) の、Node の側の純な部品
 *
 * 根拠: #24・#26 の計画 (#24 の 7999407205 の 3・4)
 *   - 台帳: 公開の一覧から 1 枚に 1 行。key の形を照らす (見込みの外の key は止める)
 *   - 新しい key: spots/<時刻>-<乱数の名>.jpg (新しく上がる画像と同じ形)
 *   - メタ情報: 出力の JPEG に、EXIF・XMP・IPTC・注記の区画が無いことを、描き直しと別の手で数える
 *   - 下見の箱: 顔は楕円、ナンバーと人だかりは角丸で P7 を当てる
 */
import { describe, it, expect } from 'vitest';
import {
  NEW_KEY_RE,
  buildManifest,
  newKeyOf,
  parseNumbers,
  regionsFromBoxes,
} from '../../../tools/existing-images/lib/ledger.mjs';
import { jpegSegments, metadataSegments } from '../../../tools/existing-images/lib/jpeg.mjs';

const BASE = 'https://images.example.com';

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
        { n: 1, spotId: 'a', index: 0, oldUrl: `${BASE}/spots/1700000000003-x_y.jpeg`, oldKey: 'spots/1700000000003-x_y.jpeg', ext: 'jpeg' },
        { n: 2, spotId: 'b', index: 0, oldUrl: `${BASE}/spots/1700000000001-IMG_1.JPG`, oldKey: 'spots/1700000000001-IMG_1.JPG', ext: 'jpg' },
        { n: 3, spotId: 'b', index: 1, oldUrl: `${BASE}/spots/1700000000002-a.png`, oldKey: 'spots/1700000000002-a.png', ext: 'png' },
      ]);
    });

    it('見込みの外の key (時刻の無いもの・英数字と . _ - のほかの字) は止める', () => {
      expect(() => buildManifest([{ id: 'a', images: [`${BASE}/spots/a.jpg`] }])).toThrow(/key の形/);
      expect(() => buildManifest([{ id: 'a', images: [`${BASE}/spots/1700000000001-a b.jpg`] }])).toThrow(/key の形/);
      expect(() => buildManifest([{ id: 'a', images: [`${BASE}/other/1700000000001-a.jpg`] }])).toThrow(/key の形/);
    });

    it('同じ URL が 2 度あれば止める (2 つの spot が同じ object を指す形は、見込みの外)', () => {
      const u = `${BASE}/spots/1700000000001-a.jpg`;
      expect(() => buildManifest([{ id: 'a', images: [u] }, { id: 'b', images: [u] }])).toThrow(/2 度/);
    });

    it('一覧の形が違えば止める', () => {
      expect(() => buildManifest({} as unknown as [])).toThrow();
      expect(() => buildManifest([{ id: 1, images: [] }] as unknown as [])).toThrow(/形/);
      expect(() => buildManifest([{ id: 'a', images: [1] }] as unknown as [])).toThrow(/字/);
    });
  });

  describe('新しい key', () => {
    it('spots/<13 桁の時刻>-<UUID か 32 桁の 16 進>.jpg (compressImage が付ける名と同じ形)', () => {
      expect(newKeyOf(1798043003500, '1ad6816a-52c7-45e0-959a-eb4aa98bfafd.jpg')).toBe('spots/1798043003500-1ad6816a-52c7-45e0-959a-eb4aa98bfafd.jpg');
      expect(newKeyOf(1798043003500, '0123456789abcdef0123456789abcdef.jpg')).toMatch(NEW_KEY_RE);
      expect(() => newKeyOf(1798043003500, 'IMG_0001.jpg')).toThrow();
      expect(() => newKeyOf(1798043003500, '1ad6816a-52c7-45e0-959a-eb4aa98bfafd.png')).toThrow();
      expect(NEW_KEY_RE.test('spots/1700000000001-IMG_1.jpg')).toBe(false);
    });
  });

  describe('メタ情報の区画 (metadataSegments)', () => {
    it('JFIF の APP0 と、sRGB の ICC の APP2 だけなら、無いとみなす (Chromium の Canvas の JPEG の形)', () => {
      const b = jpeg([0xe0, 'JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00'], [0xe2, 'ICC_PROFILE\x00\x01\x01'], [0xdb, '\x00'.repeat(65)]);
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
      const b = Buffer.concat([jpeg([0xe0, 'JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00']), Buffer.from([0xff, 0xe1, 0x00, 0x04, 0x00, 0x00])]);
      expect(metadataSegments(b)).toEqual([]);
      expect(() => metadataSegments(Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'))).toThrow(/JPEG でない/);
    });
  });

  describe('下見の箱 → 手で足す範囲 (regionsFromBoxes)', () => {
    it('顔は楕円、ナンバーと人だかりは角丸。箱は [x0, y0, x1, y1]', () => {
      expect(regionsFromBoxes({ faces: [{ b: [1, 2, 30, 40], kind: 'real' }], plates: [{ b: [5, 6, 7, 8] }], crowds: [[10, 10, 20, 12]] }, 1)).toEqual([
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
});
