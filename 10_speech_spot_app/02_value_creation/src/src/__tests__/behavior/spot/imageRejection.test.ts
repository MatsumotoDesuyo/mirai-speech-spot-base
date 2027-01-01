/**
 * 振る舞いテスト: 写真の選び場が、選んだ時に拒んだファイルの知らせの文言 (#155)
 *
 * 仕様根拠:
 *   - Rule: SpotValidation (R-SV-07・R-SV-08)
 *   - ImageManagement の「選んだときに付けられないファイル」
 *   - 文言は MO の決め (#155 の 8281064303)。下の期待値は、決めの字をそのまま書く (実装の定数を使わない)
 *
 * 理由の印は、react-dropzone の ErrorCode の値 (`file-too-large`・`file-invalid-type`)。
 */
import { describe, it, expect } from 'vitest';
import { describeRejections, type RejectedFile } from '@/lib/imageRejection';

const TOO_LARGE = '10MB を超える画像は付けられません';
const INVALID_TYPE = 'この形式の画像は付けられません（使えるのは JPEG・PNG・WebP・HEIC）';
const FALLBACK = '画像の処理に失敗しました';

const rejected = (...codes: string[]): RejectedFile => ({
  // 道具の英語の文言は、画面に出さない
  errors: codes.map((code) => ({ code, message: `english message of ${code}` })),
});
const large = rejected('file-too-large');
const type = rejected('file-invalid-type');
// react-dropzone は、形式、大きさの順に印を並べる
const both = rejected('file-invalid-type', 'file-too-large');

describe('拒まれたファイルの知らせ', () => {
  it('拒まれたファイルが無ければ、何も出さない', () => {
    expect(describeRejections([])).toEqual([]);
  });

  it('大きすぎるファイルは、大きさの文言を出す', () => {
    expect(describeRejections([large])).toEqual([TOO_LARGE]);
  });

  it('使えない形式のファイルは、形式の文言を出す', () => {
    expect(describeRejections([type])).toEqual([INVALID_TYPE]);
  });

  it('同じ理由が何枚あっても 1 行で、枚数を足さない', () => {
    expect(describeRejections([large, large, large])).toEqual([TOO_LARGE]);
    expect(describeRejections([type, type])).toEqual([INVALID_TYPE]);
  });

  it('1 つのファイルが両方に当たるときは、形式の文言だけを出す (印の順によらない)', () => {
    expect(describeRejections([both])).toEqual([INVALID_TYPE]);
    expect(describeRejections([rejected('file-too-large', 'file-invalid-type')])).toEqual([INVALID_TYPE]);
  });

  it('理由の違うファイルを一度に選んだときは、大きさ、形式の順に 1 行ずつ出す (選んだ順によらない)', () => {
    expect(describeRejections([large, type])).toEqual([TOO_LARGE, INVALID_TYPE]);
    expect(describeRejections([type, large])).toEqual([TOO_LARGE, INVALID_TYPE]);
    expect(describeRejections([both, large, type, large])).toEqual([TOO_LARGE, INVALID_TYPE]);
  });

  it('知らない理由の印でも黙らず、前からある文言を出す', () => {
    expect(describeRejections([rejected('some-new-code')])).toEqual([FALLBACK]);
    expect(describeRejections([rejected()])).toEqual([FALLBACK]);
    expect(describeRejections([rejected('some-new-code'), type, large])).toEqual([TOO_LARGE, INVALID_TYPE, FALLBACK]);
  });

  it('知っている印と知らない印が並ぶファイルは、知っている理由だけを言う', () => {
    expect(describeRejections([rejected('file-too-large', 'some-new-code')])).toEqual([TOO_LARGE]);
    expect(describeRejections([rejected('some-new-code', 'file-invalid-type')])).toEqual([INVALID_TYPE]);
  });
});
