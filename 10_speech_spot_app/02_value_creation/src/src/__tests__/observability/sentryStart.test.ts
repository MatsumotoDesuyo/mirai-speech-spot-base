/**
 * Sentry の起動と送る手 (src/instrumentation.ts と src/lib/observability/sentry.ts)。#88
 *
 * 仕様根拠:
 *   - #88 の完了の条件 1: SENTRY_DSN が無いとき、SDK を初期化しない (読み込みもしない)
 *   - #88 の J3 (alert=p2 と fingerprint)・J4 (送る数の抑え)・J7 (onRequestError)
 *   - CICD.md の「Sentryの3つ」
 *
 * @sentry/nextjs は偽物にする。偽物の factory が呼ばれたか (= module が読み込まれたか) も見る。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Mock } from 'vitest';
import type { SentryApi } from '@/lib/observability/sentry';

const sdk = vi.hoisted(() => ({
  loaded: false,
  init: undefined as unknown as Mock,
}));

vi.mock('@sentry/nextjs', () => {
  sdk.loaded = true;
  return {
    init: (...args: unknown[]) => sdk.init(...args),
    captureException: vi.fn(),
    captureRequestError: vi.fn(),
    withScope: vi.fn(),
    flush: vi.fn(),
    close: vi.fn(async () => true),
  };
});

const { register, onRequestError } = await import('@/instrumentation');
const sentry = await import('@/lib/observability/sentry');

function fakeApi() {
  const scope = { setTag: vi.fn() };
  const api = {
    init: vi.fn(() => ({})),
    captureException: vi.fn(),
    captureRequestError: vi.fn(),
    withScope: vi.fn((callback: (s: typeof scope) => void) => callback(scope)),
    flush: vi.fn(async () => true),
    close: vi.fn(async () => true),
  };
  return { api, scope, asApi: api as unknown as SentryApi };
}

beforeEach(async () => {
  await sentry.stopSentry();
  sdk.init = vi.fn(() => ({}));
  vi.unstubAllEnvs();
});

afterEach(async () => {
  await sentry.stopSentry();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('instrumentation の register (起動の時)', () => {
  it('SENTRY_DSN が無ければ、@sentry/nextjs を読み込まず、記録に「無効」の 1 行を出す', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.stubEnv('NEXT_RUNTIME', 'nodejs');
    vi.stubEnv('SENTRY_DSN', '');

    await register();

    expect(sdk.loaded).toBe(false);
    expect(sentry.isSentryEnabled()).toBe(false);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0][0]).toContain('[sentry] 無効');
  });

  it('Node の runtime でなければ何もしない', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.stubEnv('NEXT_RUNTIME', 'edge');
    vi.stubEnv('SENTRY_DSN', 'http://fakekey@127.0.0.1:9/1');

    await register();

    expect(sdk.loaded).toBe(false);
    expect(log).not.toHaveBeenCalled();
  });

  it('SENTRY_DSN があれば読み込んで初期化し、記録に DSN を出さない', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.stubEnv('NEXT_RUNTIME', 'nodejs');
    vi.stubEnv('SENTRY_DSN', 'http://fakekey@127.0.0.1:9/1');
    vi.stubEnv('SENTRY_ENVIRONMENT', 'dev');
    vi.stubEnv('SENTRY_RELEASE', 'server-test');

    await register();

    expect(sdk.loaded).toBe(true);
    expect(sdk.init).toHaveBeenCalledTimes(1);
    expect(sdk.init.mock.calls[0][0]).toMatchObject({
      dsn: 'http://fakekey@127.0.0.1:9/1',
      environment: 'dev',
      release: 'server-test',
    });
    expect(sentry.isSentryEnabled()).toBe(true);
    const line = log.mock.calls.map((c) => c.join(' ')).join('\n');
    expect(line).toContain('[sentry] 有効: environment=dev release=server-test');
    expect(line).not.toContain('fakekey');
  });
});

describe('startSentry', () => {
  it('DSN が空白だけなら読み込まない', async () => {
    const load = vi.fn();
    const log = vi.fn();
    expect(await sentry.startSentry({ env: { SENTRY_DSN: '  ' }, load, log })).toBe(false);
    expect(load).not.toHaveBeenCalled();
  });

  it('init が client を返さなければ、無効のまま', async () => {
    const { api, asApi } = fakeApi();
    api.init.mockReturnValue(undefined as never);
    const log = vi.fn();
    expect(
      await sentry.startSentry({ env: { SENTRY_DSN: 'http://fakekey@127.0.0.1:9/1' }, load: async () => asApi, log }),
    ).toBe(false);
    expect(sentry.isSentryEnabled()).toBe(false);
  });

  it('記録に出す environment と release は、決めた字だけにする', async () => {
    const { asApi } = fakeApi();
    const log = vi.fn();
    await sentry.startSentry({
      env: { SENTRY_DSN: 'http://fakekey@127.0.0.1:9/1', SENTRY_ENVIRONMENT: 'prod\nx', SENTRY_RELEASE: 'a b' },
      load: async () => asApi,
      log,
    });
    expect(log).toHaveBeenCalledWith('[sentry] 有効: environment=prod?x release=a?b');
  });
});

describe('reportToSentry (catch の中の想定外の誤り)', () => {
  const T0 = Date.UTC(2026, 11, 19, 10, 0, 0);

  it('初期化していなければ送らない', () => {
    expect(sentry.reportToSentry('spot-create', new Error('x'), { alertP2: true }, T0)).toBe('disabled');
  });

  it('alert=p2 の種類は、tag と固定の fingerprint を付けて送る', async () => {
    const { api, asApi } = fakeApi();
    await sentry.startSentry({
      env: { SENTRY_DSN: 'http://fakekey@127.0.0.1:9/1' },
      load: async () => asApi,
      log: vi.fn(),
    });
    const err = new Error('x');

    expect(sentry.reportToSentry('spot-create', err, { alertP2: true }, T0)).toBe('send');

    expect(api.captureException).toHaveBeenCalledWith(err, {
      level: 'error',
      tags: { kind: 'spot-create', alert: 'p2' },
      fingerprint: ['speech-spots', 'spot-create'],
    });
  });

  it('alert=p2 でない種類は、tag kind だけを付ける (まとめ方は SDK の既定)', async () => {
    const { api, asApi } = fakeApi();
    await sentry.startSentry({
      env: { SENTRY_DSN: 'http://fakekey@127.0.0.1:9/1' },
      load: async () => asApi,
      log: vi.fn(),
    });
    const err = new Error('x');

    sentry.reportToSentry('apikey-list', err, { alertP2: false }, T0);

    expect(api.captureException).toHaveBeenCalledWith(err, { level: 'error', tags: { kind: 'apikey-list' } });
  });

  it('同じ種類を 60 秒の内に続けて送らない', async () => {
    const { api, asApi } = fakeApi();
    await sentry.startSentry({
      env: { SENTRY_DSN: 'http://fakekey@127.0.0.1:9/1' },
      load: async () => asApi,
      log: vi.fn(),
    });

    expect(sentry.reportToSentry('spot-create', new Error('1'), { alertP2: true }, T0)).toBe('send');
    expect(sentry.reportToSentry('spot-create', new Error('2'), { alertP2: true }, T0 + 1000)).toBe('interval');

    expect(api.captureException).toHaveBeenCalledTimes(1);
  });
});

describe('onRequestError (catch の外の誤り)', () => {
  const request = { path: '/', method: 'GET', headers: {} };
  const context = {
    routerKind: 'App Router',
    routePath: '/',
    routeType: 'render',
    revalidateReason: undefined,
  } as const;

  it('初期化していなければ何もしない', async () => {
    vi.stubEnv('NEXT_RUNTIME', 'nodejs');
    await expect(onRequestError(new Error('x'), request, context)).resolves.toBeUndefined();
  });

  it('初期化していれば tag kind=request-error を付けて送る (alert=p2 は付けない)', async () => {
    vi.stubEnv('NEXT_RUNTIME', 'nodejs');
    const { api, scope, asApi } = fakeApi();
    await sentry.startSentry({
      env: { SENTRY_DSN: 'http://fakekey@127.0.0.1:9/1' },
      load: async () => asApi,
      log: vi.fn(),
    });
    const err = new Error('x');

    await onRequestError(err, request, context);

    expect(scope.setTag).toHaveBeenCalledWith('kind', 'request-error');
    expect(scope.setTag).not.toHaveBeenCalledWith('alert', expect.anything());
    expect(api.captureRequestError).toHaveBeenCalledWith(err, request, context);
  });

  it('外の者が起こせるので、60 秒に 1 件まで (外の者の側の枠で数える)', async () => {
    vi.stubEnv('NEXT_RUNTIME', 'nodejs');
    const { api, asApi } = fakeApi();
    await sentry.startSentry({
      env: { SENTRY_DSN: 'http://fakekey@127.0.0.1:9/1' },
      load: async () => asApi,
      log: vi.fn(),
    });

    for (let i = 0; i < 5; i += 1) await onRequestError(new Error(`x${i}`), request, context);

    expect(api.captureRequestError).toHaveBeenCalledTimes(1);
    // 本物の想定外の誤りの枠と間隔は減っていない
    expect(sentry.reportToSentry('spot-create', new Error('db'), { alertP2: true })).toBe('send');
  });
});

describe('makeBeforeSend (SDK が自分で捕まえた誤りも、送る数の抑えを通す。#88 のレビュー 1 回目の推奨 1)', () => {
  const T0 = Date.UTC(2026, 11, 19, 10, 0, 0);
  const event = (tags?: Record<string, string>) =>
    ({ type: undefined, tags, exception: { values: [{ type: 'Error', value: 'x' }] } }) as Parameters<
      ReturnType<typeof sentry.makeBeforeSend>
    >[0];

  it('tag kind の無い event は auto-captured として、外の者の側の枠で数える (間隔と 1 日 10 件)', async () => {
    const { createReportLimiterState } = await import('@/lib/observability/reportLimiter');
    const limiter = createReportLimiterState();
    let now = T0;
    const beforeSend = sentry.makeBeforeSend(limiter, () => now);

    const first = beforeSend(event(), { originalException: new Error('x') });
    expect(first?.tags).toEqual({ kind: 'auto-captured' });
    expect(beforeSend(event(), { originalException: new Error('x') })).toBeNull(); // 間隔の内

    let sent = 1;
    for (let i = 1; i <= 30; i += 1) {
      now = T0 + i * 61_000;
      if (beforeSend(event(), { originalException: new Error('x') })) sent += 1;
    }
    expect(sent).toBe(10);
    expect(limiter.sentToday).toEqual({ main: 0, external: 10 });
  });

  it('tag kind のある event (送る手が抑えを通して送ったもの) は、数えずに絞って通す', async () => {
    const { createReportLimiterState } = await import('@/lib/observability/reportLimiter');
    const limiter = createReportLimiterState();
    const beforeSend = sentry.makeBeforeSend(limiter, () => T0);
    for (let i = 0; i < 3; i += 1) {
      expect(
        beforeSend(event({ kind: 'spot-create', alert: 'p2' }), { originalException: new Error('x') })?.tags,
      ).toEqual({
        kind: 'spot-create',
        alert: 'p2',
      });
    }
    expect(limiter.sentToday).toEqual({ main: 0, external: 0 });
  });
});
