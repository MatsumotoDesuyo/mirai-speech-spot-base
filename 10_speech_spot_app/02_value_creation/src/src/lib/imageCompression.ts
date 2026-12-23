/**
 * 上げる画像の描き直し (R-SV-10。#25)
 * 上げる画像は、どれもブラウザの Canvas で描き直した JPEG だけにする。元のファイルをそのまま返す道は持たない
 * （小さい画像も、heic-convert で変えた後の画像も描き直す）。
 * - メタ情報: 描き直すので、元のファイルのメタ情報（EXIF・XMP・IPTC など。撮影の位置・時刻・機種が入りうる）は上がらない。
 * - 名前: 返すファイルの名前は、元の名前によらない乱数の名前にする（元の名前は撮った日時や機種を持つことがあり、上げ先の key に入るため）。
 * - 向き: ブラウザは画像を読むときに EXIF の向きを当て、drawImage もその向きで描く（CSS の image-orientation の既定 from-image）。
 *   描いた画素が正しい向きになり、向きの印は残らない。自前では回さない（回すと、ブラウザの当てと二重に回る）。
 * - 大きさ: 長辺を 1920px までに縮め（大きくはしない）、品質 0.8 の JPEG にする。透明は白で塗る。
 * - 描いた後・JPEG にする前に、呼ぶ側の処理（#23 のぼかし）を差し込める（options.beforeEncode）。
 * 画像の本体はサーバーを通らずR2に直に上げる（Presigned URL）。サーバーは中身を照らさない。
 */

// 描き直しの設定
const MAX_WIDTH = 1920;
const MAX_HEIGHT = 1920;
const JPEG_QUALITY = 0.8;
// heic-convert の中間の JPEG の品質。中間の後に必ず描き直すので、2 回の圧縮の劣化を抑えるため、道具の既定 (0.92) にする (#25)
const HEIC_INTERMEDIATE_QUALITY = 0.92;
// 透明の下地 (JPEG は透明を持てない)
const BACKGROUND_COLOR = '#ffffff';

// 投稿の画面に出す誤りの文言。投稿の画面のドロップの道は、誤りの文言をそのまま出すので、日本語の決まった文言にする
// (道具の英語の文言を出さない。差し込み口 beforeEncode の誤りは、そのまま投げる)
const DECODE_FAILED_MESSAGE = '画像を読み込めませんでした';
const PROCESS_FAILED_MESSAGE = '画像の処理に失敗しました';

// HEIC/HEIF判定用MIMEタイプ
const HEIC_MIME_TYPES = ['image/heic', 'image/heif'];
const HEIC_EXTENSIONS = ['.heic', '.heif'];

/**
 * 描いた後・JPEG にする前に呼ぶ口 (#23 のぼかしの差し込み口)。
 * 向きを当てて縮めた後の Canvas の ctx と、その幅・高さを受ける。HEIC を heic-convert で変えた道でも呼ぶ。
 * 投げるか reject すると、compressImage も同じ誤りで reject し、画像は JPEG にならない (上げない)。
 */
export type BeforeEncode = (
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
) => void | Promise<void>;

export interface CompressImageOptions {
  beforeEncode?: BeforeEncode;
}

/** ブラウザが画像を読めなかった (HEIC なら heic-convert に回す印) */
class NativeDecodeError extends Error {
  constructor() {
    super(DECODE_FAILED_MESSAGE);
    this.name = 'NativeDecodeError';
  }
}

/**
 * HEIC/HEIFファイルかどうかを判定する
 * MIMEタイプと拡張子の両方で判定（MIMEタイプが空の場合があるため）
 */
function isHeicFile(file: File): boolean {
  if (HEIC_MIME_TYPES.includes(file.type.toLowerCase())) {
    return true;
  }
  const ext = file.name.toLowerCase().match(/\.[^/.]+$/)?.[0] ?? '';
  return HEIC_EXTENSIONS.includes(ext);
}

/**
 * HEIC/HEIFファイルをheic-convertでJPEGに変換する
 * ブラウザがネイティブでHEICをデコードできない場合のフォールバック。出力は描き直す前の中間のもの
 */
async function convertHeicToJpeg(file: File): Promise<Blob> {
  const mod = await import('heic-convert/browser');
  // CJS module.exports 互換: Turbopackではdefaultに入る場合と直接入る場合がある
  const convert = typeof mod.default === 'function' ? mod.default : (mod as unknown as typeof mod.default);
  const inputBuffer = new Uint8Array(await file.arrayBuffer());
  const outputBuffer = await convert({
    buffer: inputBuffer,
    format: 'JPEG',
    quality: HEIC_INTERMEDIATE_QUALITY,
  });
  return new Blob([outputBuffer], { type: 'image/jpeg' });
}

/**
 * 上げる名前 (元の名前によらない乱数。同じ時に何枚作っても重ならない)。
 * 上げ先の key は `spots/<時刻>-<名前>` (src/lib/r2/client.ts) なので、元の名前を使うと、撮った日時や機種が公開の URL に残りうる
 */
function randomJpegName(): string {
  const c = globalThis.crypto;
  if (typeof c.randomUUID === 'function') {
    return `${c.randomUUID()}.jpg`;
  }
  // randomUUID は安全な文脈 (https・localhost) だけにある。無ければ同じ強さの乱数で 32 桁の 16 進にする
  const bytes = c.getRandomValues(new Uint8Array(16));
  return `${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}.jpg`;
}

/** 長辺を MAX までに縮めた大きさ (大きくはしない。整数の px) */
function fitWithin(width: number, height: number): { width: number; height: number } {
  const scale = Math.min(1, MAX_WIDTH / width, MAX_HEIGHT / height);
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

/** object URL の画像を読む。読めなければ NativeDecodeError */
function loadImage(objectUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new NativeDecodeError());
    img.src = objectUrl;
  });
}

function canvasToJpeg(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          reject(new Error(PROCESS_FAILED_MESSAGE));
          return;
        }
        resolve(blob);
      },
      'image/jpeg',
      JPEG_QUALITY,
    );
  });
}

/**
 * 画像を読み、Canvas に描き直して JPEG にする (元のバイトと元の名前は出力に届かない)
 * @param source 読む画像 (元のファイルか、heic-convert の中間の JPEG)
 * @param original 元のファイル (記録のため)
 */
async function redrawAsJpeg(source: Blob, original: File, beforeEncode?: BeforeEncode): Promise<File> {
  const objectUrl = URL.createObjectURL(source);
  try {
    const img = await loadImage(objectUrl);
    const sourceWidth = img.naturalWidth || img.width;
    const sourceHeight = img.naturalHeight || img.height;
    if (!sourceWidth || !sourceHeight) {
      throw new Error(DECODE_FAILED_MESSAGE);
    }
    const { width, height } = fitWithin(sourceWidth, sourceHeight);

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error(PROCESS_FAILED_MESSAGE);
    }

    // 透明を白にしてから描く (向きはブラウザが当てた後の画像)
    ctx.fillStyle = BACKGROUND_COLOR;
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(img, 0, 0, width, height);

    // 差し込み口 (#23)。失敗したら、ここで投げて JPEG にしない
    if (beforeEncode) {
      await beforeEncode(ctx, width, height);
    }

    const blob = await canvasToJpeg(canvas);
    const newFile = new File([blob], randomJpegName(), {
      type: 'image/jpeg',
      lastModified: Date.now(),
    });

    console.log(
      `Image redrawn: ${(original.size / 1024).toFixed(1)}KB → ${(newFile.size / 1024).toFixed(1)}KB ` +
      `(${sourceWidth}x${sourceHeight} → ${width}x${height})`
    );

    return newFile;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

/**
 * 上げる画像を描き直す (R-SV-10)。どの画像も、Canvas で描き直した JPEG を返す
 * HEIC/HEIFの場合:
 *   1. まずブラウザのネイティブデコードを試行（Safari等）
 *   2. 失敗したらheic-convertでソフトウェアデコードし、その出力を描き直す（Chrome等）
 * 誤り: 読めない画像は「画像を読み込めませんでした」、書き出せないときは「画像の処理に失敗しました」で reject する
 * (beforeEncode の誤りは、そのまま)
 * @param file 元の画像ファイル
 * @param options.beforeEncode 描いた後・JPEG にする前に呼ぶ口 (#23)
 * @returns 描き直した JPEG のファイル (名前は元によらない乱数 + .jpg)
 */
export async function compressImage(file: File, options: CompressImageOptions = {}): Promise<File> {
  const { beforeEncode } = options;
  const needsConversion = isHeicFile(file);

  if (needsConversion) {
    console.log('Converting HEIC/HEIF to JPEG');
  }

  // まずブラウザのネイティブデコードを試行
  try {
    return await redrawAsJpeg(file, file, beforeEncode);
  } catch (e) {
    // HEIC/HEIFでネイティブデコード失敗時のみフォールバック (口の失敗などは、そのまま投げる)
    if (!needsConversion || !(e instanceof NativeDecodeError)) {
      throw e;
    }
    console.log('Native HEIC decode failed, falling back to heic-convert');
  }

  // フォールバック: heic-convertでソフトウェアデコード → 描き直し (小さくても描き直す)
  let converted: Blob;
  try {
    converted = await convertHeicToJpeg(file);
  } catch (e) {
    // heic-convert の英語の文言 (HEIF image not found など) を投稿者に見せない
    throw new Error(DECODE_FAILED_MESSAGE, { cause: e });
  }
  return redrawAsJpeg(converted, file, beforeEncode);
}
