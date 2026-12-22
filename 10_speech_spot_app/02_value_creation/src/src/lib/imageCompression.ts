/**
 * 上げる画像の描き直し (R-SV-10。#25)
 * 上げる画像は、どれもブラウザの Canvas で描き直した JPEG だけにする。元のファイルをそのまま返す道は持たない
 * （小さい画像も、heic-convert で変えた後の画像も描き直す）。
 * - メタ情報: 描き直すので、元のファイルのメタ情報（EXIF・XMP・IPTC など。撮影の位置・時刻・機種が入りうる）は上がらない。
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

// HEIC/HEIF判定用MIMEタイプ
const HEIC_MIME_TYPES = ['image/heic', 'image/heif'];
const HEIC_EXTENSIONS = ['.heic', '.heif'];

/**
 * 描いた後・JPEG にする前に呼ぶ口 (#23 のぼかしの差し込み口)。
 * 向きを当てて縮めた後の Canvas の ctx と、その幅・高さを受ける。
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

/**
 * ブラウザが画像を読めなかった (HEIC なら heic-convert に回す印)。
 * 投稿の画面は、ドロップの道でこの文言をそのまま出す (前は 1000 KB 以下ならそのまま上がっていた画像も、ここに来る)
 */
class NativeDecodeError extends Error {
  constructor() {
    super('画像を読み込めませんでした');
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
          reject(new Error('Failed to compress image'));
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
 * 画像を読み、Canvas に描き直して JPEG にする (元のバイトは出力に届かない)
 * @param source 読む画像 (元のファイルか、heic-convert の中間の JPEG)
 * @param original 元のファイル (名前と記録のため)
 */
async function redrawAsJpeg(source: Blob, original: File, beforeEncode?: BeforeEncode): Promise<File> {
  const objectUrl = URL.createObjectURL(source);
  try {
    const img = await loadImage(objectUrl);
    const sourceWidth = img.naturalWidth || img.width;
    const sourceHeight = img.naturalHeight || img.height;
    if (!sourceWidth || !sourceHeight) {
      throw new Error('Image has no size');
    }
    const { width, height } = fitWithin(sourceWidth, sourceHeight);

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Canvas context not available');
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
    const baseName = original.name.replace(/\.[^/.]+$/, '');
    const newFile = new File([blob], `${baseName}.jpg`, {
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
 * @param file 元の画像ファイル
 * @param options.beforeEncode 描いた後・JPEG にする前に呼ぶ口 (#23)
 * @returns 描き直した JPEG のファイル (名前の拡張子は .jpg)
 */
export async function compressImage(file: File, options: CompressImageOptions = {}): Promise<File> {
  const { beforeEncode } = options;
  const needsConversion = isHeicFile(file);

  if (needsConversion) {
    console.log(`Converting HEIC/HEIF to JPEG: ${file.name}`);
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
  const converted = await convertHeicToJpeg(file);
  return redrawAsJpeg(converted, file, beforeEncode);
}

/**
 * 複数の画像ファイルを並列で描き直す
 * @param files 元の画像ファイル配列
 * @returns 描き直した JPEG のファイル配列
 */
export async function compressImages(files: File[], options: CompressImageOptions = {}): Promise<File[]> {
  return Promise.all(files.map((file) => compressImage(file, options)));
}
