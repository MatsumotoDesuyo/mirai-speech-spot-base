// JPEG の区画を読む (#26 のメタ情報の数え)。描き直しと別の手で、出力にメタ情報の区画が無いことを見る。
// 読むのは、頭 (SOI) から画素の始まり (SOS) までの区画の印と長さだけ。

const NAMES = { 0xe0: 'APP0', 0xe1: 'APP1', 0xe2: 'APP2', 0xed: 'APP13', 0xee: 'APP14', 0xfe: 'COM' };

/** 区画の並び (印の名と長さ)。JPEG でなければ投げる */
export function jpegSegments(buf) {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) throw new Error('JPEG でない (SOI が無い)');
  const segs = [];
  let i = 2;
  while (i + 4 <= buf.length) {
    if (buf[i] !== 0xff) throw new Error('区画の印が無い');
    const marker = buf[i + 1];
    if (marker === 0xff) {
      i += 1; // 詰め物
      continue;
    }
    if (marker === 0xd9) break; // EOI
    const len = buf.readUInt16BE(i + 2);
    const name =
      NAMES[marker] ?? (marker >= 0xe0 && marker <= 0xef ? `APP${marker - 0xe0}` : `0x${marker.toString(16)}`);
    const head = buf
      .subarray(i + 4, Math.min(i + 4 + 14, i + 2 + len))
      .toString('latin1')
      .replace(/[^\x20-\x7e]/g, '.');
    segs.push({ marker, name, length: len, head });
    if (marker === 0xda) break; // SOS: ここから画素
    i += 2 + len;
  }
  return segs;
}

/** 許す区画: JFIF の APP0 と、色の表し方 (ICC の profile) の APP2。どちらも撮影の位置・時刻・機種を持たない */
function allowed(s) {
  if (s.marker === 0xe0) return s.head.startsWith('JFIF');
  if (s.marker === 0xe2) return s.head.startsWith('ICC_PROFILE');
  return !((s.marker >= 0xe1 && s.marker <= 0xef) || s.marker === 0xfe);
}

/**
 * メタ情報の区画 (EXIF・XMP の APP1、IPTC の APP13、注記の COM、ほかの APP)。
 * 返すのは、許さない区画の名の並び (空なら、メタ情報の区画は無い)。
 * Chromium の Canvas の JPEG は、JFIF の APP0 と sRGB の ICC の APP2 を付ける (新しく上がる画像も同じ。#24 の道具の試しで見た)
 */
export function metadataSegments(buf) {
  return jpegSegments(buf)
    .filter((s) => !allowed(s))
    .map((s) => `${s.name}:${s.head.slice(0, 6)}`);
}

/**
 * 出力の門 (process が出力を置く前に呼ぶ)。JPEG でない型か、メタ情報の区画があれば投げる (その画像は失敗になり、出力を置かない)
 */
export function assertCleanJpeg(buf, type) {
  if (type !== 'image/jpeg') throw new Error(`出力の型 ${type}`);
  const meta = metadataSegments(buf);
  if (meta.length) throw new Error(`出力にメタ情報の区画: ${meta.join(',')}`);
  return buf;
}
