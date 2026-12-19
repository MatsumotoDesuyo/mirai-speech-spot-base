/**
 * 応答の `Server-Timing` の header から、Sentry の trace の印 (`sentry-trace`・`baggage`) を落とす (#88 のレビュー 1 回目の必須 1)。
 *
 * なぜ: @sentry/nextjs 11.27.0 のサーバーの init は、いつも `addServerTimingTraceHeader` (@sentry/node) を呼ぶ。
 * これは、共有のキャッシュに載らない HTML の応答 (例: 404 の頁。`Cache-Control: private, no-store`) の writeHead で、
 * `Server-Timing` に `sentry-trace` と `baggage` を足す。baggage には DSN の鍵の部分・組織の番号・release が入るので、
 * DSN を秘密と決めたこのアプリでは、どの応答にも出さない。init にこれを切る option は無い (11.27.0 の source を読んだ)。
 *
 * 形: http.ServerResponse の prototype の writeHead を 1 回だけ包み、header を書く直前に、`Server-Timing` の項目のうち
 * `sentry-trace`・`baggage` で始まるものを落とす (ほかの項目は残す。空になれば header ごと外す)。
 * SDK は要求ごとに `response.writeHead` を包み直し、自分の包みの中で header を足してから、元の writeHead (= この prototype の包み)
 * を呼ぶ。だから、足された後に、この包みが落とす。
 * Sentry を初期化したときだけ入れる (DSN が無ければ入れない)。
 */
import type { OutgoingHttpHeader, OutgoingHttpHeaders, ServerResponse } from 'node:http';

/** 落とす項目の名 (Server-Timing の metric の名) */
const SENTRY_TIMING_ENTRY = /^\s*(?:sentry-trace|baggage)\s*(?:;|$)/i;

/**
 * `Server-Timing` の値から、Sentry の trace の項目を落とす。残りが無ければ undefined。
 * 値は「項目, 項目」の形 (各項目は `name;desc="…"`)。desc の字は `"` で囲まれ、`,` を含みうるので、引用の外の `,` でだけ分ける。
 */
export function stripSentryServerTiming(value: OutgoingHttpHeader | undefined): string | undefined {
  if (value === undefined) return undefined;
  const text = Array.isArray(value) ? value.join(', ') : String(value);
  const entries: string[] = [];
  let current = '';
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '"' && text[i - 1] !== '\\') quoted = !quoted;
    if (ch === ',' && !quoted) {
      entries.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  entries.push(current);
  const kept = entries.map((e) => e.trim()).filter((e) => e !== '' && !SENTRY_TIMING_ENTRY.test(e));
  return kept.length > 0 ? kept.join(', ') : undefined;
}

const SERVER_TIMING = 'server-timing';

/** writeHead に渡された header (object か、[名, 値, 名, 値] の配列) の中の Server-Timing を直す */
function stripFromHeadersArgument(headers: unknown): void {
  if (Array.isArray(headers)) {
    for (let i = 0; i + 1 < headers.length; i += 2) {
      if (typeof headers[i] === 'string' && headers[i].toLowerCase() === SERVER_TIMING) {
        headers[i + 1] = stripSentryServerTiming(headers[i + 1]) ?? '';
      }
    }
    return;
  }
  if (headers && typeof headers === 'object') {
    const record = headers as OutgoingHttpHeaders;
    for (const key of Object.keys(record)) {
      if (key.toLowerCase() !== SERVER_TIMING) continue;
      const stripped = stripSentryServerTiming(record[key]);
      if (stripped === undefined) delete record[key];
      else record[key] = stripped;
    }
  }
}

/** setHeader で置かれた Server-Timing を直す */
function stripFromResponse(response: ServerResponse): void {
  if (response.headersSent || !response.hasHeader(SERVER_TIMING)) return;
  const stripped = stripSentryServerTiming(response.getHeader(SERVER_TIMING) as OutgoingHttpHeader);
  if (stripped === undefined) response.removeHeader(SERVER_TIMING);
  else response.setHeader(SERVER_TIMING, stripped);
}

const GUARD = Symbol.for('mirai-speech-spot.serverTimingGuard');

type WriteHead = ServerResponse['writeHead'];
type GuardedPrototype = ServerResponse & { [GUARD]?: WriteHead };

/**
 * prototype の writeHead を包む (2 回目からは何もしない)。外す手を返す (test の対照のため)。
 */
export function installServerTimingGuard(prototype: ServerResponse): () => void {
  const proto = prototype as GuardedPrototype;
  if (proto[GUARD]) return () => {};
  const original = proto.writeHead;
  const guarded = function writeHead(this: ServerResponse, ...args: unknown[]) {
    try {
      stripFromResponse(this);
      if (args.length > 1) stripFromHeadersArgument(args[args.length - 1]);
    } catch {
      // header を直せなくても、応答は止めない
    }
    return (original as (...a: unknown[]) => ServerResponse).apply(this, args);
  } as WriteHead;
  proto.writeHead = guarded;
  proto[GUARD] = original;
  return () => {
    if (proto.writeHead === guarded) proto.writeHead = original;
    delete proto[GUARD];
  };
}
