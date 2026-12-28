#!/usr/bin/env node
// 既にある画像を、新しく上がる画像と同じに描き直す道具 (#24・#26)。本番には書かない (段 0〜3)。使い方は README.md。
//   node tools/existing-images/run.mjs <命令> --work <作業のフォルダ> [...]
// 命令: list / manifest / fetch / process / check / serve / view / sample / parity / status / selftest
import { randomInt } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchEdge } from './lib/edge.mjs';
import { assertCleanJpeg, metadataSegments } from './lib/jpeg.mjs';
import {
  NEW_KEY_RE,
  appendState,
  buildManifest,
  currentFailures,
  inputFile,
  keyFor,
  loadState,
  manifestPath,
  needsProcess,
  outputFile,
  parseNumbers,
  readJsonl,
  readManifest,
  recordRegionsSha,
  regionsFromBoxes,
  regionsSha,
  sha256,
  writeAtomic,
} from './lib/ledger.mjs';
import { startServer } from './lib/server.mjs';

const TOOL_DIR = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(TOOL_DIR, '..', '..');
const PAGE_DIR = path.join(TOOL_DIR, 'page');
const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
const MAX_INPUT_BYTES = 25 * 1024 * 1024;
// 出力を決めるファイル (この中身の hash を、出力を作ったコードの版として記録に残す)。アプリのフォルダからの道
const CODE_FILES = [
  'src/lib/imageCompression.ts',
  'src/lib/faceBlur/pipeline.ts',
  'src/lib/faceBlur/p7.ts',
  'src/lib/faceBlur/yunet.ts',
  'src/lib/faceBlur/model.ts',
  'tools/existing-images/page/page.mjs',
  'tools/existing-images/lib/server.mjs',
  'public/models/yunet/face_detection_yunet_2026may.onnx',
  'node_modules/onnxruntime-web/package.json',
  'node_modules/onnxruntime-web/dist/ort.wasm.bundle.min.mjs',
  'node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm',
];

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

/**
 * 出力を作ったコードの版。commit (アプリの repo の HEAD)、作業ツリーの差の有無 (src/lib・道具・モデルの道で)、
 * 出力を決めるファイルの中身の hash (code)。git が無いときは commit と dirty を null にする
 */
function codeVersion() {
  let commit = null;
  let dirty = null;
  try {
    const git = (...a) =>
      execFileSync('git', ['-C', APP_ROOT, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    commit = git('rev-parse', 'HEAD');
    dirty = git('status', '--porcelain', '--', 'src/lib', 'tools/existing-images', 'public/models').length > 0;
  } catch {
    // git の外で走らせたとき
  }
  const lines = CODE_FILES.map(
    (f) => `${f}\0${existsSync(path.join(APP_ROOT, f)) ? sha256(readFileSync(path.join(APP_ROOT, f))) : 'missing'}`,
  );
  return { commit, dirty, code: sha256(lines.join('\n')) };
}

function parseArgs(argv) {
  const [cmd, ...rest] = argv;
  const opts = {};
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (!a.startsWith('--')) throw new Error(`引数の形が違う: ${a}`);
    const k = a.slice(2);
    const v = rest[i + 1] && !rest[i + 1].startsWith('--') ? rest[++i] : true;
    opts[k] = v;
  }
  return { cmd, opts };
}

function needWork(opts) {
  if (!opts.work || opts.work === true) throw new Error('--work <作業のフォルダ> が要る');
  const work = path.resolve(opts.work);
  mkdirSync(work, { recursive: true });
  return work;
}

/**
 * 頁の server と Edge を起こし、道具の頁を開く。Edge の使い捨ての profile は、作業のフォルダの edge-profiles/ の下に作る
 * (OS の一時のフォルダに散らさない。後でまとめて消せる)。withImages が false なら台帳を読まない (selftest)
 */
async function openToolPage(work, { withImages = true } = {}) {
  const fetched = withImages ? loadState(work, 'fetch') : new Map();
  const rows = new Map(withImages ? readManifest(work).map((r) => [r.n, r]) : []);
  const server = await startServer({
    appRoot: APP_ROOT,
    pageDir: PAGE_DIR,
    imageFile: (kind, n) => {
      const row = rows.get(n);
      if (!row) return null;
      if (kind === 'in') {
        const f = fetched.get(n);
        return { file: inputFile(work, row), type: f && IMAGE_TYPES.has(f.type) ? f.type : 'application/octet-stream' };
      }
      return { file: outputFile(work, n), type: 'image/jpeg' };
    },
  });
  const profileRoot = path.join(work, 'edge-profiles');
  mkdirSync(profileRoot, { recursive: true });
  const edge = await launchEdge({ profileDir: mkdtempSync(path.join(profileRoot, 'p-')) });
  const page = await edge.newPage();
  await page.navigate(server.origin + '/');
  if (!(await page.waitFor('window.__n24ready === true', 30000))) throw new Error('道具の頁が読めない');
  const info = await page.ev('window.__n24.init()');
  log('edge', edge.version, 'ort', info.ort, 'inputs', info.inputNames.join(','));
  return {
    server,
    edge,
    page,
    info,
    async close() {
      await edge.close();
      await server.close();
    },
  };
}

// --- list: 公開の一覧を 1 回 GET して置く ---
async function cmdList(opts) {
  const work = needWork(opts);
  if (!opts.origin || opts.origin === true) throw new Error('--origin <アプリの origin> が要る');
  const url = new URL('/api/spots', opts.origin).href;
  const res = await fetch(url, { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`一覧の GET が ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  const spots = JSON.parse(buf.toString('utf8'));
  writeAtomic(path.join(work, 'spots.json'), buf);
  const images = spots.reduce((s, x) => s + (Array.isArray(x.images) ? x.images.length : 0), 0);
  log(`一覧: スポット ${spots.length}、画像 ${images}`);
}

// --- manifest: 一覧から台帳を作る (既にあれば、同じかを照らすだけ) ---
function cmdManifest(opts) {
  const work = needWork(opts);
  const spots = JSON.parse(readFileSync(path.join(work, 'spots.json'), 'utf8'));
  const rows = buildManifest(spots);
  const text = rows.map((r) => JSON.stringify(r)).join('\n') + '\n';
  if (existsSync(manifestPath(work))) {
    const now = readFileSync(manifestPath(work), 'utf8');
    if (now !== text)
      throw new Error('台帳が既にあり、一覧から作り直したものと違う (作り直すなら、別の作業のフォルダで)');
    log(`台帳は同じ: ${rows.length} 枚`);
    return;
  }
  writeAtomic(manifestPath(work), text);
  const ext = {};
  for (const r of rows) ext[r.ext] = (ext[r.ext] || 0) + 1;
  log(`台帳: ${rows.length} 枚、スポット ${new Set(rows.map((r) => r.spotId)).size}、拡張子 ${JSON.stringify(ext)}`);
}

// --- fetch (段 1): 元の画像を公開の URL から GET で取る ---
async function cmdFetch(opts) {
  const work = needWork(opts);
  const only = parseNumbers(opts.only);
  const rows = readManifest(work).filter((r) => !only || only.has(r.n));
  const done = loadState(work, 'fetch');
  mkdirSync(path.join(work, 'in'), { recursive: true });
  const todo = rows.filter((r) => {
    const d = done.get(r.n);
    const f = inputFile(work, r);
    return !(d && existsSync(f) && sha256(readFileSync(f)) === d.sha256);
  });
  log(`取る: ${todo.length} 枚 (済み ${rows.length - todo.length})`);
  let ok = 0;
  let failed = 0;
  const conc = Math.max(1, Math.min(8, Number(opts.concurrency) || 4));
  let next = 0;
  async function worker() {
    while (next < todo.length) {
      const r = todo[next++];
      try {
        const res = await fetch(r.oldUrl, { redirect: 'error' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const type = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.length === 0 || buf.length > MAX_INPUT_BYTES) throw new Error(`大きさ ${buf.length}`);
        writeAtomic(inputFile(work, r), buf);
        appendState(work, 'fetch', { n: r.n, sha256: sha256(buf), size: buf.length, type, status: res.status });
        ok++;
      } catch (e) {
        appendState(work, 'fetch-error', { n: r.n, error: String(e.message) });
        failed++;
      }
      if ((ok + failed) % 50 === 0) log(`… ${ok + failed}/${todo.length}`);
    }
  }
  await Promise.all(Array.from({ length: conc }, worker));
  log(`取った ${ok}、失敗 ${failed}`);
  if (failed) process.exitCode = 3;
}

/** 下見の箱 (review/boxes/<n>.json) を、手で足す範囲にする */
function manualRegionsOf(work, n) {
  const f = path.join(work, 'review', 'boxes', `${n}.json`);
  if (!existsSync(f)) return [];
  return regionsFromBoxes(JSON.parse(readFileSync(f, 'utf8')), n);
}

// --- process (段 2・3): 描き直し、ぼかす (下見の箱があれば、それも当てる) ---
async function cmdProcess(opts) {
  const work = needWork(opts);
  const only = parseNumbers(opts.only);
  const rows = readManifest(work).filter((r) => !only || only.has(r.n));
  const fetched = loadState(work, 'fetch');
  const done = loadState(work, 'process');
  const keys = loadState(work, 'keys');
  mkdirSync(path.join(work, 'out'), { recursive: true });
  const todo = [];
  for (const r of rows) {
    const manual = manualRegionsOf(work, r.n);
    const f = outputFile(work, r.n);
    const outputSha = existsSync(f) ? sha256(readFileSync(f)) : null;
    if (needsProcess({ fetched: fetched.has(r.n), record: done.get(r.n), outputSha, regions: manual }))
      todo.push({ r, manual });
  }
  log(`描き直す: ${todo.length} 枚 (取っていない ${rows.filter((r) => !fetched.has(r.n)).length})`);
  if (todo.length === 0) return;
  const version = codeVersion();
  log('code', JSON.stringify(version));
  const tool = await openToolPage(work);
  let ok = 0;
  let failed = 0;
  try {
    for (const { r, manual } of todo) {
      try {
        const res = await tool.page.ev(`window.__n24.process(${r.n}, ${JSON.stringify(manual)})`);
        const buf = assertCleanJpeg(Buffer.from(res.jpeg, 'base64'), res.type);
        const { key, isNew } = keyFor(keys, r.n, Date.now(), res.name);
        if (isNew) {
          appendState(work, 'keys', { n: r.n, key });
          keys.set(r.n, { key });
        }
        writeAtomic(outputFile(work, r.n), buf);
        appendState(work, 'process', {
          n: r.n,
          key,
          sha256: sha256(buf),
          size: buf.length,
          width: res.width,
          height: res.height,
          faces: res.faces,
          manual,
          manualSha256: regionsSha(manual),
          edge: tool.edge.version,
          ort: tool.info.ort,
          version,
        });
        ok++;
      } catch (e) {
        appendState(work, 'process-error', { n: r.n, error: String(e.message).slice(0, 300) });
        failed++;
      }
      if ((ok + failed) % 25 === 0) log(`… ${ok + failed}/${todo.length}`);
    }
  } finally {
    await tool.close();
  }
  log(`描き直した ${ok}、失敗 ${failed}`);
  if (failed) process.exitCode = 3;
}

// --- check: 出力の数え (メタ情報の区画、新しい key の形と重なり、元の key との重なり、下見の箱と出力の食い違い、コードの版) ---
function cmdCheck(opts) {
  const work = needWork(opts);
  const rows = readManifest(work);
  const fetched = loadState(work, 'fetch');
  const done = loadState(work, 'process');
  const r = {
    manifest: rows.length,
    fetched: 0,
    processed: 0,
    outputMissing: 0,
    outputHashMismatch: 0,
    metadata: 0,
    metadataKinds: {},
    keyBadForm: 0,
    keyDuplicate: 0,
    keyEqualsOld: 0,
    withAutoFaces: 0,
    autoFaces: 0,
    withManual: 0,
    manualRegions: 0,
    manualStale: 0,
    manualStaleNs: [],
    boxErrors: 0,
    boxErrorNs: [],
    versions: {},
    withoutVersion: 0,
  };
  const keySeen = new Set();
  const oldKeys = new Set(rows.map((x) => x.oldKey));
  for (const row of rows) {
    if (fetched.has(row.n)) r.fetched++;
    const d = done.get(row.n);
    // 下見の箱: 形が違う・n が違うファイルは数える。今の箱が、出力を作った記録の範囲と違えば (箱を足して process を流していない) 数える
    let regions = null;
    try {
      regions = manualRegionsOf(work, row.n);
    } catch {
      r.boxErrors++;
      r.boxErrorNs.push(row.n);
    }
    if (!d) continue;
    r.processed++;
    if (regions && recordRegionsSha(d) !== regionsSha(regions)) {
      r.manualStale++;
      r.manualStaleNs.push(row.n);
    }
    if (d.version) {
      const v = `${d.version.code.slice(0, 12)}${d.version.commit ? ` ${d.version.commit.slice(0, 7)}${d.version.dirty ? '+dirty' : ''}` : ''}`;
      r.versions[v] = (r.versions[v] || 0) + 1;
    } else {
      r.withoutVersion++;
    }
    const f = outputFile(work, row.n);
    if (!existsSync(f)) {
      r.outputMissing++;
      continue;
    }
    const buf = readFileSync(f);
    if (sha256(buf) !== d.sha256) r.outputHashMismatch++;
    const meta = metadataSegments(buf);
    if (meta.length) {
      r.metadata++;
      for (const m of meta) r.metadataKinds[m] = (r.metadataKinds[m] || 0) + 1;
    }
    if (!NEW_KEY_RE.test(d.key)) r.keyBadForm++;
    if (keySeen.has(d.key)) r.keyDuplicate++;
    keySeen.add(d.key);
    if (oldKeys.has(d.key)) r.keyEqualsOld++;
    if (d.faces.length) {
      r.withAutoFaces++;
      r.autoFaces += d.faces.length;
    }
    if (d.manual.length) {
      r.withManual++;
      r.manualRegions += d.manual.length;
    }
  }
  writeAtomic(path.join(work, 'check.json'), JSON.stringify(r, null, 1));
  console.log(JSON.stringify(r, null, 1));
  const bad =
    r.outputMissing +
    r.outputHashMismatch +
    r.metadata +
    r.keyBadForm +
    r.keyDuplicate +
    r.keyEqualsOld +
    r.manualStale +
    r.boxErrors;
  if (bad || r.processed !== r.manifest) process.exitCode = 3;
}

// --- serve / view: 下見と MO の抜き取りのための絵 (道具の頁で、格子と箱を描く) ---
async function cmdServe(opts) {
  const work = needWork(opts);
  const port = Number(opts.port) || 8924;
  const tool = await openToolPage(work);
  let queue = Promise.resolve();
  const ctl = createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname !== '/view') {
      res.writeHead(404);
      res.end();
      return;
    }
    const src = url.searchParams.get('src') === 'in' ? 'in' : 'out';
    const n = Number(url.searchParams.get('n'));
    const rect = url.searchParams.get('rect') ? url.searchParams.get('rect').split(',').map(Number) : null;
    const outW = Number(url.searchParams.get('outW')) || 0;
    let boxes = [];
    if (url.searchParams.get('boxes') === '1' && src === 'out') {
      const f = path.join(work, 'review', 'boxes', `${n}.json`);
      if (existsSync(f)) {
        const j = JSON.parse(readFileSync(f, 'utf8'));
        const col = (list, color, dashed) =>
          (list ?? []).map((it) => ({ b: Array.isArray(it) ? it : it.b, color, dashed }));
        boxes = [...col(j.faces, '#ff0000'), ...col(j.plates, '#0060ff'), ...col(j.crowds, '#ff8800', true)];
      }
    }
    const run = queue.then(() =>
      tool.page.ev(
        `window.__n24.view(${JSON.stringify(src)}, ${n}, ${JSON.stringify(rect)}, ${outW}, ${JSON.stringify(boxes)})`,
      ),
    );
    queue = run.catch(() => undefined);
    run.then(
      (v) => {
        res.writeHead(200, {
          'Content-Type': 'image/jpeg',
          'X-View': JSON.stringify({ W: v.W, H: v.H, crop: v.crop, scale: v.scale, step: v.step }),
        });
        res.end(Buffer.from(v.jpeg, 'base64'));
      },
      (e) => {
        res.writeHead(500, { 'Content-Type': 'text/plain' });
        res.end(String(e.message));
      },
    );
  });
  await new Promise((resolve) => ctl.listen(port, '127.0.0.1', resolve));
  log(`絵の server: http://127.0.0.1:${port}/view?n=<番号>[&rect=x,y,w,h][&outW=][&boxes=1] (止めるまで動く)`);
  const stop = async () => {
    ctl.close();
    await tool.close();
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

async function cmdView(opts) {
  const port = Number(opts.port) || 8924;
  if (!opts.n || !opts.out) throw new Error('--n <番号> --out <書くファイル> が要る');
  const q = new URLSearchParams({ n: String(opts.n) });
  if (opts.src === 'in') q.set('src', 'in');
  if (opts.rect && opts.rect !== true) q.set('rect', opts.rect);
  if (opts.outW) q.set('outW', String(opts.outW));
  if (opts.boxes) q.set('boxes', '1');
  const res = await fetch(`http://127.0.0.1:${port}/view?${q}`);
  if (!res.ok) throw new Error(`絵を作れない: ${await res.text()}`);
  writeAtomic(path.resolve(opts.out), Buffer.from(await res.arrayBuffer()));
  console.log(res.headers.get('x-view'));
}

// --- sample: MO の抜き取りの頁 (無作為の枚数 + 下見で決めかねた画像)。手元のファイルを開くだけ ---
function cmdSample(opts) {
  const work = needWork(opts);
  const count = Number(opts.count) || 40;
  const done = loadState(work, 'process');
  const ns = [...done.keys()].sort((a, b) => a - b);
  const samplePath = path.join(work, 'review', 'sample.json');
  let sample;
  if (existsSync(samplePath)) {
    sample = JSON.parse(readFileSync(samplePath, 'utf8')).random; // 選び直さない
  } else {
    const pool = [...ns];
    sample = [];
    while (sample.length < Math.min(count, pool.length)) sample.push(pool.splice(randomInt(pool.length), 1)[0]);
    sample.sort((a, b) => a - b);
  }
  const boxDir = path.join(work, 'review', 'boxes');
  const doubts = [];
  if (existsSync(boxDir)) {
    for (const f of readdirSync(boxDir).filter((x) => /^\d+\.json$/.test(x))) {
      const j = JSON.parse(readFileSync(path.join(boxDir, f), 'utf8'));
      if (j.doubt) doubts.push({ n: j.n, note: String(j.note ?? '').slice(0, 200) });
    }
  }
  doubts.sort((a, b) => a.n - b.n);
  writeAtomic(samplePath, JSON.stringify({ random: sample, doubts: doubts.map((d) => d.n) }, null, 1));
  const esc = (s) =>
    String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const card = (n, note) =>
    `<figure id="n${n}"><figcaption>${n} 番${note ? ` — ${esc(note)}` : ''}</figcaption>` +
    `<a href="../out/${n}.jpg" target="_blank"><img src="../out/${n}.jpg" loading="lazy" alt="${n} 番の出力"></a></figure>`;
  const html = `<!doctype html><html lang="ja"><head><meta charset="utf-8"><title>#24 の抜き取り (手元だけ)</title>
<style>body{font-family:sans-serif;margin:16px;background:#222;color:#eee}figure{margin:0 0 28px}img{max-width:100%;height:auto;border:1px solid #555}
figcaption{margin:4px 0;font-size:14px}h2{border-bottom:1px solid #666}</style></head><body>
<h1>既にある画像の抜き取り (#24・#26)</h1>
<p>この頁は作業 PC の上のファイルを開くだけです (外に送りません)。ぼかした後の出力を見て、はっきり分かる顔か読めるナンバーが残っている画像の番号を控えてください。画像を押すと大きく開きます。</p>
<h2>無作為の ${sample.length} 枚</h2>${sample.map((n) => card(n)).join('\n')}
<h2>AI が決めかねた画像 (${doubts.length} 枚)</h2>${doubts.map((d) => card(d.n, d.note)).join('\n') || '<p>なし</p>'}
</body></html>`;
  writeAtomic(path.join(work, 'review', 'index.html'), html);
  log(
    `抜き取りの頁: ${path.join(work, 'review', 'index.html')} (無作為 ${sample.length}、決めかねた ${doubts.length})`,
  );
}

// --- parity: 投稿の画面 (手元の production build の確かめ用の頁) の出力と、道具の出力を比べる ---
async function cmdParity(opts) {
  const work = needWork(opts);
  if (!opts.app || opts.app === true) throw new Error('--app <手元のアプリの origin> が要る');
  const harness = new URL(opts.harness && opts.harness !== true ? opts.harness : '/n24-harness', opts.app).href;
  const ns = [...(parseNumbers(opts.only) ?? [])];
  if (ns.length === 0) throw new Error('--only <番号の並び> が要る');
  const rows = new Map(readManifest(work).map((r) => [r.n, r]));
  const done = loadState(work, 'process');
  const tool = await openToolPage(work);
  const app = await tool.edge.newPage({ width: 390, height: 844 });
  const results = [];
  try {
    for (const n of ns) {
      const row = rows.get(n);
      const d = done.get(n);
      if (!row || !d) throw new Error(`${n} 番は描き直していない`);
      if (d.manual.length) throw new Error(`${n} 番は手で足した範囲がある (比べは自動だけの出力で)`);
      await app.navigate(harness);
      if (!(await app.waitFor('typeof window.__n24h?.openNew === "function"', 30000)))
        throw new Error('確かめ用の頁が開かない');
      await app.ev('window.__n24h.openNew()');
      if (!(await app.waitFor('!!document.querySelector("input[type=file]:not([capture])")', 15000)))
        throw new Error('投稿の画面が開かない');
      const { root } = await tool.edge.send('DOM.getDocument', {}, app.sessionId);
      const { nodeId } = await tool.edge.send(
        'DOM.querySelector',
        { nodeId: root.nodeId, selector: 'input[type=file]:not([capture])' },
        app.sessionId,
      );
      await tool.edge.send(
        'DOM.setFileInputFiles',
        { nodeId, files: [path.resolve(inputFile(work, row))] },
        app.sessionId,
      );
      const attached = await app.waitFor('document.querySelectorAll("img[src^=\\"blob:\\"]").length === 1', 120000);
      if (!attached) {
        const text = await app.ev('document.body.innerText.slice(0, 300)');
        results.push({ n, attached: false, text });
        continue;
      }
      const b64 =
        await app.ev(`(async () => { const img = document.querySelector('img[src^="blob:"]'); const b = await (await fetch(img.src)).blob();
        return await new Promise((ok) => { const r = new FileReader(); r.onload = () => ok(String(r.result).replace(/^data:[^,]*,/, '')); r.readAsDataURL(b); }); })()`);
      const appBuf = Buffer.from(b64, 'base64');
      const cmp = await tool.page.ev(`window.__n24.compare(${n}, ${JSON.stringify(b64)})`);
      const toolBuf = readFileSync(outputFile(work, n));
      results.push({
        n,
        attached: true,
        sameBytes: appBuf.equals(toolBuf),
        appMeta: metadataSegments(appBuf),
        autoFaces: d.faces.length,
        ...cmp,
      });
      log(n, JSON.stringify(results.at(-1)));
    }
  } finally {
    await tool.close();
  }
  const summary = {
    edge: tool.edge.version,
    compared: results.length,
    attached: results.filter((x) => x.attached).length,
    sameBytes: results.filter((x) => x.sameBytes).length,
    samePixels: results.filter((x) => x.sameSize && x.differingPixels === 0).length,
    maxDiff: Math.max(0, ...results.filter((x) => x.sameSize).map((x) => x.maxDiff)),
    withAutoFaces: results.filter((x) => x.autoFaces > 0).length,
    autoFaces: results.reduce((s, x) => s + (x.autoFaces || 0), 0),
  };
  writeAtomic(path.join(work, 'parity.json'), JSON.stringify({ summary, results }, null, 1));
  console.log(JSON.stringify(summary, null, 1));
  if (summary.samePixels !== summary.compared) process.exitCode = 3;
}

// --- status: 段ごとの数。失敗は「今も失敗している枚数」(後で成功したものは数えない) と、記録の行の数の両方 ---
function cmdStatus(opts) {
  const work = needWork(opts);
  const rows = readManifest(work);
  const lines = (s) => readJsonl(path.join(work, 'state', `${s}.jsonl`));
  const fetchFailing = currentFailures(lines('fetch'), lines('fetch-error'));
  const processFailing = currentFailures(lines('process'), lines('process-error'));
  console.log(
    JSON.stringify({
      manifest: rows.length,
      fetched: loadState(work, 'fetch').size,
      fetchFailingNow: fetchFailing.length,
      fetchErrorRecords: lines('fetch-error').length,
      processed: loadState(work, 'process').size,
      processFailingNow: processFailing.length,
      processErrorRecords: lines('process-error').length,
    }),
  );
}

// --- selftest: 頁の側の自己の試し (人の写らない作り物の画像。台帳は読まない)。--work は Edge の profile の置き場だけに使う ---
async function cmdSelftest(opts) {
  const work = needWork(opts);
  const tool = await openToolPage(work, { withImages: false });
  try {
    const r = await tool.page.ev('window.__n24.selftest()');
    const ok =
      r.type === 'image/jpeg' &&
      r.size[0] === 1200 &&
      r.size[1] === 800 &&
      r.decoded[0] === 1200 &&
      r.decoded[1] === 800 &&
      r.insideDiff > 20 &&
      r.outsideDiff < 1;
    console.log(JSON.stringify({ ok, ...r }));
    if (!ok) process.exitCode = 3;
  } finally {
    await tool.close();
  }
}

const COMMANDS = {
  list: cmdList,
  manifest: cmdManifest,
  fetch: cmdFetch,
  process: cmdProcess,
  check: cmdCheck,
  serve: cmdServe,
  view: cmdView,
  sample: cmdSample,
  parity: cmdParity,
  status: cmdStatus,
  selftest: cmdSelftest,
};

const { cmd, opts } = parseArgs(process.argv.slice(2));
if (!COMMANDS[cmd]) {
  console.error(`命令: ${Object.keys(COMMANDS).join(' / ')} (README.md)`);
  process.exit(2);
}
try {
  await COMMANDS[cmd](opts);
} catch (e) {
  console.error('止まった:', e.message);
  process.exit(1);
}
