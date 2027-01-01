/**
 * 写真の選び場 (react-dropzone) が、選んだ時に拒んだファイルの知らせの文言 (#155)。React に頼らない形にして、テストで留める。
 *
 * - 受けるのは、拒まれたファイルごとの理由の印。道具の英語の文言は使わない (投稿者に見せない)。
 * - 返すのは、画面に 1 行ずつ出す文言。同じ理由が何枚あっても 1 行で、大きさ、形式の順。枚数とファイルの名は出さない。
 * - 1 つのファイルが大きさと形式の両方に当たるときは、形式だけを言う (小さくしても付けられないため)。
 * - 文言は MO が決めた字のまま (#155 の 8281064303)。大きさと形式の絞りは SpotFormSheet.tsx の useDropzone にある。
 *   絞りを変えるときは、この文言も合わせる。
 */

export const IMAGE_TOO_LARGE_MESSAGE = '10MB を超える画像は付けられません';
export const IMAGE_INVALID_TYPE_MESSAGE = 'この形式の画像は付けられません（使えるのは JPEG・PNG・WebP・HEIC）';
/**
 * 知らない理由の印のときの文言 (画像の処理の失敗で、前から画面に出す文言と同じ字)。
 * 今の useDropzone の設定 (下限・枚数の上限・自前の検査が無い) では起きない。道具が理由を増やしたときに、黙って付かない形に戻さないため
 */
export const IMAGE_REJECTED_FALLBACK_MESSAGE = '画像の処理に失敗しました';

// react-dropzone の ErrorCode の値
const FILE_TOO_LARGE = 'file-too-large';
const FILE_INVALID_TYPE = 'file-invalid-type';

/** 拒まれたファイル 1 つ (react-dropzone の FileRejection のうち、読む所だけ) */
export interface RejectedFile {
  errors: readonly { code: string }[];
}

const MESSAGES_IN_ORDER = [IMAGE_TOO_LARGE_MESSAGE, IMAGE_INVALID_TYPE_MESSAGE, IMAGE_REJECTED_FALLBACK_MESSAGE];

function messageOf({ errors }: RejectedFile): string {
  const has = (code: string) => errors.some((e) => e.code === code);
  if (has(FILE_INVALID_TYPE)) return IMAGE_INVALID_TYPE_MESSAGE;
  if (has(FILE_TOO_LARGE)) return IMAGE_TOO_LARGE_MESSAGE;
  return IMAGE_REJECTED_FALLBACK_MESSAGE;
}

/** 拒まれたファイルの知らせ (画面に出す行)。拒まれたファイルが無ければ空 */
export function describeRejections(rejections: readonly RejectedFile[]): string[] {
  const found = new Set(rejections.map(messageOf));
  return MESSAGES_IN_ORDER.filter((message) => found.has(message));
}
