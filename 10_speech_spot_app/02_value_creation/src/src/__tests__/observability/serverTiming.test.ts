/**
 * 応答の `Server-Timing` に、Sentry の trace の印 (`sentry-trace`・`baggage`。baggage には DSN の鍵の部分と組織の番号が入る) を
 * 出さないこと (src/lib/observability/serverTiming.ts)。#88 のレビュー 1 回目の必須 1
 *
 * 本物の SDK を、組織の番号の形の host を持つ作り物の DSN で初期化し、手元の HTTP サーバーの、共有のキャッシュに載らない HTML の応答
 * (Next の 404 と同じ `private, no-store`) の header を読む。
 * 対照: 歯止めを入れずに SDK だけを初期化すると、SDK が header を足すこと (この test が、足される形を通っていることの確かめ)。
 */
import { describe, it, expect, afterEach } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import * as Sentry from '@sentry/nextjs';
import { stripSentryServerTiming } from '@/lib/observability/serverTiming';
import { buildSentryOptions } from '@/lib/observability/sentryOptions';

const { startSentry, stopSentry } = await import('@/lib/observability/sentry');

/** 組織の番号の形の host (`o<番号>.…`)。送り先は届かない口 (送らない transport を使う) */
const DSN = 'http://fakekey@o123.localhost:9/1';

const transport = () => ({ send: async () => ({}), flush: async () => true });

type Responder = (res: http.ServerResponse) => void;

/** 1 回だけ答える手元のサーバーに、外から来た trace の header を付けて頼み、応答の header を返す */
async function headersOf(respond: Responder): Promise<Record<string, string>> {
  const server = http.createServer((_req, res) => respond(res));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  try {
    const response = await fetch(`http://127.0.0.1:${port}/no-such-page?q=1`, {
      headers: {
        'sentry-trace': `${'a'.repeat(32)}-${'b'.repeat(16)}-1`,
        baggage: 'sentry-org_id=123,sentry-environment=outside',
      },
    });
    await response.text();
    return Object.fromEntries(response.headers.entries());
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

/** Next の 404 と同じ形: writeHead に header を渡す */
const notFoundWithHeaders: Responder = (res) => {
  res.writeHead(404, {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'private, no-cache, no-store, max-age=0, must-revalidate',
  });
  res.end('<html>not found</html>');
};

/** setHeader で置いて、writeHead を暗に呼ぶ形 (200・500 の動的な頁と同じ) */
const dynamicWithSetHeader: Responder = (res) => {
  res.statusCode = 500;
  res.setHeader('content-type', 'text/html');
  res.setHeader('cache-control', 'no-store');
  res.end('<html>error</html>');
};

/** アプリが自分で Server-Timing を置いた形 (自分の項目は残る) */
const ownServerTiming: Responder = (res) => {
  res.setHeader('content-type', 'text/html');
  res.setHeader('cache-control', 'no-store');
  res.setHeader('server-timing', 'app;dur=12');
  res.end('<html>ok</html>');
};

/** アプリが自分の Server-Timing を writeHead に渡す形 (object)。SDK は、その object の値に trace の印を足す */
const ownServerTimingInWriteHeadObject: Responder = (res) => {
  res.writeHead(404, { 'content-type': 'text/html', 'cache-control': 'no-store', 'server-timing': 'app;dur=3' });
  res.end('<html>x</html>');
};

/** 同じく、配列の形 ([名, 値, 名, 値]) */
const ownServerTimingInWriteHeadArray: Responder = (res) => {
  res.writeHead(404, ['content-type', 'text/html', 'cache-control', 'no-store', 'server-timing', 'app;dur=3']);
  res.end('<html>x</html>');
};

function leaked(headers: Record<string, string>): string[] {
  const text = JSON.stringify(headers);
  return ['sentry-trace', 'baggage', 'fakekey', 'sentry-org_id', 'sentry-public_key', 'outside'].filter((s) =>
    text.includes(s),
  );
}

afterEach(async () => {
  await stopSentry();
  await Sentry.close(1000);
});

describe('stripSentryServerTiming', () => {
  it('sentry-trace と baggage の項目だけを落とし、ほかの項目は残す (desc の中の , で分けない)', () => {
    expect(
      stripSentryServerTiming('sentry-trace;desc="abc-def-1", baggage;desc="sentry-public_key=k,sentry-org_id=1"'),
    ).toBeUndefined();
    expect(stripSentryServerTiming('app;dur=12, sentry-trace;desc="x", baggage;desc="a=1,b=2", db;desc="q, r"')).toBe(
      'app;dur=12, db;desc="q, r"',
    );
    expect(stripSentryServerTiming(['app;dur=1', 'Sentry-Trace;desc="x"'])).toBe('app;dur=1');
    expect(stripSentryServerTiming('baggagex;dur=1')).toBe('baggagex;dur=1');
    expect(stripSentryServerTiming(undefined)).toBeUndefined();
  });
});

describe('応答の Server-Timing (本物の SDK と、手元の HTTP サーバー)', () => {
  it('対照: 歯止めを入れずに SDK を初期化すると、共有のキャッシュに載らない HTML の応答に、SDK が trace の印を足す', async () => {
    Sentry.init(buildSentryOptions({ dsn: DSN, environment: 'dev', release: 'test' }, { transport }));
    const headers = await headersOf(notFoundWithHeaders);
    expect(headers['server-timing']).toContain('sentry-trace');
    expect(headers['server-timing']).toContain('baggage');
  });

  it('startSentry で初期化すると、404・動的な頁のどちらにも、trace の印も DSN の字も出ない', async () => {
    expect(
      await startSentry({
        env: { SENTRY_DSN: DSN, SENTRY_ENVIRONMENT: 'dev' },
        extraOptions: { transport },
        log: () => {},
      }),
    ).toBe(true);

    for (const respond of [notFoundWithHeaders, dynamicWithSetHeader]) {
      const headers = await headersOf(respond);
      expect(headers['server-timing']).toBeUndefined();
      expect(leaked(headers)).toEqual([]);
    }
  });

  it('アプリが自分で置いた Server-Timing の項目は残る', async () => {
    await startSentry({ env: { SENTRY_DSN: DSN }, extraOptions: { transport }, log: () => {} });
    const headers = await headersOf(ownServerTiming);
    expect(headers['server-timing']).toBe('app;dur=12');
    expect(leaked(headers)).toEqual([]);
  });

  it('アプリが自分の Server-Timing を writeHead に渡す形 (object・配列) でも、SDK が足した項目だけが落ちる (#88 のレビュー 2 回目の任意 1)', async () => {
    await startSentry({ env: { SENTRY_DSN: DSN }, extraOptions: { transport }, log: () => {} });
    for (const respond of [ownServerTimingInWriteHeadObject, ownServerTimingInWriteHeadArray]) {
      const headers = await headersOf(respond);
      expect(headers['server-timing']).toBe('app;dur=3');
      expect(leaked(headers)).toEqual([]);
    }
  });

  it('対照: 歯止めが無いと、writeHead に渡した object の Server-Timing に、SDK が trace の印を足す', async () => {
    Sentry.init(buildSentryOptions({ dsn: DSN, environment: 'dev', release: 'test' }, { transport }));
    const headers = await headersOf(ownServerTimingInWriteHeadObject);
    expect(headers['server-timing']).toContain('app;dur=3');
    expect(headers['server-timing']).toContain('sentry-trace');
  });
});
