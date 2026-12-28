// headless の Edge を、使い捨ての profile で起こし、CDP (Chrome DevTools Protocol) で動かす (#24・#26)。
// 名前の解決は 127.0.0.1 だけに絞る (頁が外へ取りに行けない)。Node の組み込み (fetch・WebSocket) だけを使う。
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const DEFAULT_EDGE = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Edge の実行ファイル (環境変数 EDGE_PATH が先) */
export function edgePath() {
  const p = process.env.EDGE_PATH || DEFAULT_EDGE.find((x) => existsSync(x));
  if (!p || !existsSync(p)) throw new Error('Edge が見つからない (EDGE_PATH で渡す)');
  return p;
}

/**
 * Edge を起こす。返すもの: send (CDP の命令)、on (知らせを受ける)、version、close。
 * profileDir を渡さなければ、OS の一時のフォルダに新しく作る (使い捨て)。
 */
export async function launchEdge({ port = 9300 + Math.floor(Math.random() * 500), profileDir } = {}) {
  const profile = profileDir || mkdtempSync(path.join(tmpdir(), 'n24-edge-'));
  const child = spawn(
    edgePath(),
    [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--disable-sync',
      '--disable-background-networking',
      '--disable-component-update',
      '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1',
      `--user-data-dir=${profile}`,
      `--remote-debugging-port=${port}`,
      'about:blank',
    ],
    { stdio: 'ignore' },
  );

  let ws;
  let version;
  for (let i = 0; i < 100 && !ws; i++) {
    try {
      version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
      ws = new WebSocket(version.webSocketDebuggerUrl);
    } catch {
      await sleep(200);
    }
  }
  if (!ws) {
    child.kill();
    throw new Error('Edge の CDP につながらない');
  }
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });

  let nextId = 0;
  const pending = new Map();
  const handlers = new Set();
  ws.addEventListener('message', (ev) => {
    const m = JSON.parse(typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString('utf8'));
    if (m.id && pending.has(m.id)) {
      const { resolve, reject } = pending.get(m.id);
      pending.delete(m.id);
      if (m.error) reject(new Error(`${m.error.message} (${m.error.code})`));
      else resolve(m.result);
    } else {
      for (const h of handlers) h(m);
    }
  });
  const send = (method, params = {}, sessionId) =>
    new Promise((resolve, reject) => {
      const id = ++nextId;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params, sessionId }));
    });
  const on = (h) => {
    handlers.add(h);
    return () => handlers.delete(h);
  };

  /** 新しい tab を開いて session を返す。ev は頁の中で式を評価し、値を返す (Promise は待つ) */
  async function newPage({ width = 1280, height = 900 } = {}) {
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    await send('Page.enable', {}, sessionId);
    await send('Runtime.enable', {}, sessionId);
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false }, sessionId);
    const ev = async (expression) => {
      const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId);
      if (r.exceptionDetails) {
        throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
      }
      return r.result.value;
    };
    const waitFor = async (expression, ms = 20000) => {
      const end = Date.now() + ms;
      while (Date.now() < end) {
        if (await ev(expression).catch(() => false)) return true;
        await sleep(200);
      }
      return false;
    };
    const navigate = async (url) => {
      await send('Page.navigate', { url }, sessionId);
    };
    return { sessionId, targetId, ev, waitFor, navigate };
  }

  async function close() {
    try {
      await send('Browser.close');
    } catch {
      // 既に閉じた
    }
    try {
      ws.close();
    } catch {
      // 既に閉じた
    }
    await sleep(300);
    if (child.exitCode === null) child.kill();
  }

  return { send, on, newPage, close, version: version.Browser, profile };
}
