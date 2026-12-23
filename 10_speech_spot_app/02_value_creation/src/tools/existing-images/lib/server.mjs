// 道具の頁を 127.0.0.1 で配る (#24・#26)。外からは届かない。
// - /                     : 頁 (page/index.html)
// - /page/<名>            : 頁の JS (page/ の下)
// - /app/<道>(.js)        : アプリの TS (src/lib の下だけ) を、Node の組み込みの型の取り除きで ES module にして配る
//                           (投稿の画面と同じ関数を、そのまま頁で呼ぶため。束ねる道具を使わない)
// - /ort/<名>             : onnxruntime-web の dist (アプリの node_modules。版はアプリの lock のとおり)
// - /models/yunet/<名>    : モデル (アプリの public/ の下。アプリと同じ道)
// - /in/<n>・/out/<n>     : 取り込んだ元の画像と、描き直した出力 (作業のフォルダ。中身は信頼しないデータとして、バイトのまま返すだけ)
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import path from 'node:path';

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.wasm': 'application/wasm',
  '.onnx': 'application/octet-stream',
};

/** 道の段を照らす (.. や空の段、英数字と . _ - のほかの字を通さない) */
function safeSegments(rel) {
  const segs = rel.split('/');
  if (segs.some((s) => !s || s === '.' || s === '..' || !/^[A-Za-z0-9._-]+$/.test(s))) return null;
  return segs;
}

/**
 * 頁の server を起こす。
 * @param {object} o
 * @param {string} o.appRoot アプリのフォルダ (package.json のある所)
 * @param {string} o.pageDir 頁のフォルダ
 * @param {(kind: 'in'|'out', n: number) => {file: string, type: string} | null} o.imageFile 画像の在処
 */
export async function startServer({ appRoot, pageDir, imageFile }) {
  const libRoot = path.join(appRoot, 'src', 'lib');
  const ortRoot = path.join(appRoot, 'node_modules', 'onnxruntime-web', 'dist');
  const modelRoot = path.join(appRoot, 'public', 'models', 'yunet');
  const stripped = new Map();

  const server = createServer(async (req, res) => {
    const send = (code, type, body) => {
      res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' });
      res.end(body);
    };
    try {
      const url = new URL(req.url, 'http://127.0.0.1');
      const p = url.pathname;
      if (req.method !== 'GET') return send(405, 'text/plain', 'method');
      if (p === '/') return send(200, TYPES['.html'], await readFile(path.join(pageDir, 'index.html')));
      let m;
      if ((m = p.match(/^\/page\/(.+)$/))) {
        const segs = safeSegments(m[1]);
        if (!segs) return send(404, 'text/plain', 'no');
        const f = path.join(pageDir, ...segs);
        if (!existsSync(f)) return send(404, 'text/plain', 'no');
        return send(200, TYPES[path.extname(f)] || 'application/octet-stream', await readFile(f));
      }
      if ((m = p.match(/^\/app\/lib\/(.+?)(\.js)?$/))) {
        const segs = safeSegments(m[1]);
        if (!segs) return send(404, 'text/plain', 'no');
        const f = path.join(libRoot, ...segs) + '.ts';
        if (!existsSync(f)) return send(404, 'text/plain', 'no');
        if (!stripped.has(f)) stripped.set(f, stripTypeScriptTypes(await readFile(f, 'utf8'), { mode: 'strip' }));
        return send(200, TYPES['.js'], stripped.get(f));
      }
      if ((m = p.match(/^\/ort\/(ort[A-Za-z0-9._-]*\.(mjs|wasm))$/))) {
        const f = path.join(ortRoot, m[1]);
        if (!existsSync(f)) return send(404, 'text/plain', 'no');
        return send(200, TYPES[path.extname(f)], await readFile(f));
      }
      if ((m = p.match(/^\/models\/yunet\/([A-Za-z0-9._-]+\.onnx)$/))) {
        const f = path.join(modelRoot, m[1]);
        if (!existsSync(f)) return send(404, 'text/plain', 'no');
        return send(200, TYPES['.onnx'], await readFile(f));
      }
      if ((m = p.match(/^\/(in|out)\/(\d+)$/))) {
        const found = imageFile(m[1], Number(m[2]));
        if (!found || !existsSync(found.file)) return send(404, 'text/plain', 'no');
        return send(200, found.type, await readFile(found.file));
      }
      return send(404, 'text/plain', 'no');
    } catch (e) {
      return send(500, 'text/plain', String(e && e.message));
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    origin: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}
