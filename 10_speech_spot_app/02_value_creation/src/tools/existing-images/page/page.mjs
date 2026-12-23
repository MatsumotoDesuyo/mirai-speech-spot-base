// 道具の頁 (#24・#26)。投稿の画面と同じ関数で、既にある画像を描き直す。Node の道具 (run.mjs) が CDP で window.__n24 を呼ぶ。
// - 描き直し: アプリの compressImage (向きの当て、長辺 1920px まで、白の下地、品質 0.8 の JPEG、元によらない乱数の名)。
// - ぼかし: アプリの blurFacesInPixels (Worker と同じ関数。YuNet、閾値 0.5、箱を広げて P7)。runtime は onnxruntime-web の wasm の道、1 thread
//   (アプリの faceBlur.worker.ts と同じ読み方と同じ設定)。モデルはアプリの public/ の下と同じ道から読む。
// - 手で足す範囲 (AI の下見で付けた箱): 自動のぼかしの後に、同じ applyP7 で当てる (PR-3 の手でぼかすモードと同じ関数と形)。
//   元の画像から描き直し直す (出力の JPEG にぼかしを重ねない)。
import * as ort from '/ort/ort.wasm.bundle.min.mjs';
import { compressImage } from '/app/lib/imageCompression.js';
import { blurFacesInPixels } from '/app/lib/faceBlur/pipeline.js';
import { applyP7 } from '/app/lib/faceBlur/p7.js';
import { YUNET_MODEL_PATH } from '/app/lib/faceBlur/model.js';

// faceBlur.worker.ts と同じ設定
ort.env.wasm.numThreads = 1;
ort.env.logLevel = 'error';

let session = null;
async function ensureSession() {
  if (!session) {
    session = await ort.InferenceSession.create(new URL(YUNET_MODEL_PATH, location.href).href, { executionProviders: ['wasm'] });
  }
  return session;
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ''));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

function base64ToBlob(b64, type) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type });
}

function loadImage(blob) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => resolve({ img, release: () => URL.revokeObjectURL(url) });
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('画像を読めない'));
    };
    img.src = url;
  });
}

async function pixelsOf(blob) {
  const { img, release } = await loadImage(blob);
  try {
    const w = img.naturalWidth;
    const h = img.naturalHeight;
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d');
    ctx.drawImage(img, 0, 0);
    return { w, h, data: ctx.getImageData(0, 0, w, h).data };
  } finally {
    release();
  }
}

window.__n24 = {
  /** runtime とモデルを読む。版と入力の名を返す */
  async init() {
    const s = await ensureSession();
    return { ort: ort.env.versions?.web ?? null, inputNames: s.inputNames, userAgent: navigator.userAgent };
  },

  /**
   * n 番の元の画像を描き直す。manualRegions は描き直した後の座標の範囲 ({x0, y0, x1, y1, shape})。
   * 返すもの: JPEG (base64)、大きさ、自動で見つけた顔の箱、compressImage が付けた名
   */
  async process(n, manualRegions = []) {
    const s = await ensureSession();
    const res = await fetch(`/in/${n}`);
    if (!res.ok) throw new Error(`元の画像が無い (${res.status})`);
    const blob = await res.blob();
    const file = new File([blob], `in-${n}`, { type: blob.type });
    let faces = [];
    let size = null;
    const out = await compressImage(file, {
      // faceBlur.ts の beforeEncode と同じ形: 画素を取り、ぼかし、新しい ImageData で戻す
      beforeEncode: async (ctx, width, height) => {
        const image = ctx.getImageData(0, 0, width, height);
        const pixels = new Uint8ClampedArray(image.data.buffer);
        faces = await blurFacesInPixels(pixels, width, height, async (input) =>
          s.run({ [s.inputNames[0]]: new ort.Tensor('float32', input.data, [1, 3, input.height, input.width]) }),
        );
        if (manualRegions.length > 0) applyP7(pixels, width, height, manualRegions);
        const put = ctx.createImageData(width, height);
        put.data.set(pixels);
        ctx.putImageData(put, 0, 0);
        size = { width, height };
      },
    });
    return {
      jpeg: await blobToBase64(out),
      type: out.type,
      name: out.name,
      width: size.width,
      height: size.height,
      faces: faces.map((f) => ({ b: [f.x0, f.y0, f.x1, f.y1].map((v) => Math.round(v * 10) / 10), score: Math.round(f.score * 1000) / 1000 })),
    };
  },

  /**
   * 見るための絵 (下見と MO の抜き取り)。src は 'out' か 'in'、rect は [x, y, w, h] (画像の座標) か null。
   * 座標の格子 (画像の座標の字つき) と、箱 ({b, color, dashed}) を描いて、JPEG (base64) を返す
   */
  async view(src, n, rect = null, outW = 0, boxes = []) {
    const res = await fetch(`/${src}/${n}`);
    if (!res.ok) throw new Error(`画像が無い (${res.status})`);
    const { img, release } = await loadImage(await res.blob());
    try {
      const W = img.naturalWidth;
      const H = img.naturalHeight;
      let [x, y, w, h] = rect ?? [0, 0, W, H];
      x = Math.max(0, Math.min(W - 1, Math.round(x)));
      y = Math.max(0, Math.min(H - 1, Math.round(y)));
      w = Math.max(1, Math.min(W - x, Math.round(w)));
      h = Math.max(1, Math.min(H - y, Math.round(h)));
      const ow = outW > 0 ? outW : w > 1400 ? 1400 : Math.min(1400, w * Math.max(1, Math.floor(1000 / w)));
      const sc = ow / w;
      const oh = Math.round(h * sc);
      const c = document.createElement('canvas');
      c.width = ow;
      c.height = oh;
      const ctx = c.getContext('2d');
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, x, y, w, h, 0, 0, ow, oh);
      const step = w >= 900 ? 100 : w >= 300 ? 50 : 20;
      ctx.font = '12px Arial';
      ctx.lineWidth = 1;
      for (let gx = Math.ceil(x / step) * step; gx < x + w; gx += step) {
        const px = (gx - x) * sc;
        ctx.globalAlpha = 0.5;
        ctx.strokeStyle = gx % (step * 2) ? '#00ffff' : '#ff00ff';
        ctx.beginPath(); ctx.moveTo(px + 0.5, 0); ctx.lineTo(px + 0.5, oh); ctx.stroke();
        ctx.globalAlpha = 1;
        ctx.fillStyle = '#ffff00'; ctx.strokeStyle = '#000'; ctx.strokeText(String(gx), px + 2, 12); ctx.fillText(String(gx), px + 2, 12);
      }
      for (let gy = Math.ceil(y / step) * step; gy < y + h; gy += step) {
        const py = (gy - y) * sc;
        ctx.globalAlpha = 0.5;
        ctx.strokeStyle = gy % (step * 2) ? '#00ffff' : '#ff00ff';
        ctx.beginPath(); ctx.moveTo(0, py + 0.5); ctx.lineTo(ow, py + 0.5); ctx.stroke();
        ctx.globalAlpha = 1;
        ctx.fillStyle = '#ffff00'; ctx.strokeStyle = '#000'; ctx.strokeText(String(gy), 2, py - 2); ctx.fillText(String(gy), 2, py - 2);
      }
      for (const bx of boxes) {
        const [x0, y0, x1, y1] = bx.b;
        ctx.setLineDash(bx.dashed ? [5, 4] : []);
        ctx.strokeStyle = bx.color || '#ff0000';
        ctx.lineWidth = 2;
        ctx.strokeRect((x0 - x) * sc, (y0 - y) * sc, (x1 - x0) * sc, (y1 - y0) * sc);
      }
      ctx.setLineDash([]);
      const blob = await new Promise((resolve) => c.toBlob(resolve, 'image/jpeg', 0.88));
      return { jpeg: await blobToBase64(blob), W, H, crop: [x, y, w, h], scale: Math.round(sc * 1000) / 1000, step };
    } finally {
      release();
    }
  },

  /** 2 つの JPEG (n 番の出力と、base64 で渡したもの) の画素を比べる */
  async compare(n, otherBase64) {
    const res = await fetch(`/out/${n}`);
    if (!res.ok) throw new Error(`出力が無い (${res.status})`);
    const a = await pixelsOf(await res.blob());
    const b = await pixelsOf(base64ToBlob(otherBase64, 'image/jpeg'));
    if (a.w !== b.w || a.h !== b.h) return { sameSize: false, a: [a.w, a.h], b: [b.w, b.h] };
    let differing = 0;
    let maxDiff = 0;
    for (let i = 0; i < a.data.length; i += 4) {
      let d = 0;
      for (let k = 0; k < 3; k++) d = Math.max(d, Math.abs(a.data[i + k] - b.data[i + k]));
      if (d > 0) differing++;
      if (d > maxDiff) maxDiff = d;
    }
    return { sameSize: true, width: a.w, height: a.h, differingPixels: differing, maxDiff };
  },
};
window.__n24ready = true;
