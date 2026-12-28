/**
 * Sentry の init の options (src/lib/observability/sentryOptions.ts)。#88
 *
 * 仕様根拠:
 *   - #88 の「頼むこと」2 (サーバーの側だけ、DSN が無ければ無効、Logs を入れない)、4 (送らないもの)、6 (traces と health)
 *   - CICD.md の「Sentryの3つ」
 *
 * 送る前の event と span を絞る関数 (beforeSend・beforeSendSpan) と、traces の率 (tracesSampler) を、欄ごとに作った入力で読む。
 * 本物の SDK を通した確かめは sentryEvent.test.ts。
 */
import { describe, it, expect } from 'vitest';
import type { ErrorEvent, EventHint, NodeOptions } from '@sentry/nextjs';
import {
  buildSentryOptions,
  DATA_COLLECTION,
  EXCLUDED_INTEGRATIONS,
  isAllowedSpanAttribute,
  readSentryConfig,
  sampleTraces,
  sanitizeEvent,
  sanitizeSpan,
  selectIntegrations,
  SENTRY_TRACES_SAMPLE_RATE,
} from '@/lib/observability/sentryOptions';

type StreamedSpan = Parameters<NonNullable<NodeOptions['beforeSendSpan']>>[0];

/** 送ってはいけない字 (どの欄にも出ないことを見る) */
const SECRETS = [
  '203.0.113.7', // 利用者の IP (X-Forwarded-For)
  'session=cookie-secret', // cookie
  'secret-title', // 投稿の題
  'secret-passcode', // 合言葉
  'q=secret-query', // URL の query
  'local-secret-value', // ローカル変数
  'db.internal.example', // DB の誤りの文言の中の接続先
  'app_user', // DB の誤りの文言の中の利用者の名
  'breadcrumb-secret',
  'extra-secret',
  'server-host-name',
  'secret-tag',
];

function worstEvent(): ErrorEvent {
  return {
    type: undefined,
    event_id: 'e'.repeat(32),
    timestamp: 1_800_000_000,
    level: 'error',
    platform: 'node',
    release: 'server-test',
    environment: 'dev',
    server_name: 'server-host-name',
    sdk: { name: 'sentry.javascript.nextjs', version: '11.27.0', integrations: ['Http'] },
    transaction: 'POST /?q=secret-query',
    message: "connect ECONNREFUSED db.internal.example:3306 user 'app_user'",
    tags: { kind: 'spot-create', alert: 'p2', leak: 'secret-tag' },
    fingerprint: ['speech-spots', 'spot-create'],
    user: { ip_address: '203.0.113.7', id: 'user-1' },
    request: {
      url: 'https://speech.example/?q=secret-query',
      method: 'POST',
      headers: { 'x-forwarded-for': '203.0.113.7', cookie: 'session=cookie-secret' },
      cookies: { session: 'cookie-secret' },
      data: { title: 'secret-title', passcode: 'secret-passcode' },
      query_string: 'q=secret-query',
    },
    extra: { anything: 'extra-secret' },
    breadcrumbs: [{ message: 'breadcrumb-secret' }],
    modules: { 'some-module': '1.0.0' },
    contexts: {
      trace: {
        trace_id: 't'.repeat(32),
        span_id: 's'.repeat(16),
        op: 'http.server',
        data: { 'client.address': '203.0.113.7', 'url.full': 'https://speech.example/?q=secret-query' },
      },
      runtime: { name: 'node', version: 'v24.0.0', extra: 'extra-secret' },
      os: { name: 'Linux', kernel_version: 'server-host-name' },
    },
    exception: {
      values: [
        {
          type: 'Error',
          value: "connect ECONNREFUSED db.internal.example:3306 user 'app_user'",
          stacktrace: { frames: [{ filename: 'db.js', function: 'connect', lineno: 1 }] },
        },
        {
          type: 'Error',
          value: 'データベースへの保存に失敗しました',
          mechanism: { type: 'generic', handled: true, data: { secret: 'extra-secret' } },
          stacktrace: {
            frames: [
              {
                filename: '/app/.next/server/chunks/ssr/actions.js',
                function: 'createSpot',
                lineno: 10,
                colno: 5,
                in_app: true,
                context_line: 'throw new Error(...)',
                vars: { title: 'secret-title', local: 'local-secret-value' },
              },
            ],
          },
        },
      ],
    },
  };
}

function hintFor(): EventHint {
  return {
    originalException: Object.assign(new Error('データベースへの保存に失敗しました'), {
      cause: Object.assign(new Error("connect ECONNREFUSED db.internal.example:3306 user 'app_user'"), {
        code: 'ECONNREFUSED',
      }),
    }),
  };
}

describe('readSentryConfig: 起動の時の環境変数 3 つ', () => {
  it('SENTRY_DSN が無い・空・空白だけのときは null (SDK を読み込まない)', () => {
    expect(readSentryConfig({})).toBeNull();
    expect(readSentryConfig({ SENTRY_DSN: '' })).toBeNull();
    expect(readSentryConfig({ SENTRY_DSN: '   ' })).toBeNull();
  });

  it('SENTRY_ENVIRONMENT が無ければ dev、SENTRY_RELEASE が無ければ release なし', () => {
    expect(readSentryConfig({ SENTRY_DSN: 'http://fakekey@127.0.0.1:9/1' })).toEqual({
      dsn: 'http://fakekey@127.0.0.1:9/1',
      environment: 'dev',
      release: undefined,
    });
  });

  it('3 つを読む', () => {
    expect(
      readSentryConfig({
        SENTRY_DSN: 'http://fakekey@127.0.0.1:9/1',
        SENTRY_ENVIRONMENT: 'prod',
        SENTRY_RELEASE: 'server-abc123',
      }),
    ).toEqual({ dsn: 'http://fakekey@127.0.0.1:9/1', environment: 'prod', release: 'server-abc123' });
  });
});

describe('buildSentryOptions: 既定に頼らず書いて落とす (L1・L2)', () => {
  const options = buildSentryOptions({ dsn: 'http://fakekey@127.0.0.1:9/1', environment: 'dev', release: 'r1' });

  it('集める範囲は全部切る (frame の前後のコードの行の数だけを書く)', () => {
    expect(options.dataCollection).toBe(DATA_COLLECTION);
    expect(DATA_COLLECTION).toEqual({
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
      graphQL: { document: false, variables: false },
      genAI: { inputs: false, outputs: false },
      mcp: { inputs: false, outputs: false },
      databaseQueryData: false,
      queues: false,
      stackFrameVariables: false,
      frameContextLines: 5,
    });
  });

  it('breadcrumb・server_name・外への trace の header・debug を切り、外から来た trace は組織の番号が合うときだけ続ける', () => {
    expect(options.maxBreadcrumbs).toBe(0);
    expect(options.beforeBreadcrumb?.({ message: 'x' })).toBeNull();
    expect(options.includeServerName).toBe(false);
    expect(options.tracePropagationTargets).toEqual([]);
    expect(options.strictTraceContinuation).toBe(true);
    expect(options.debug).toBe(false);
    expect(options.spotlight).toBe(false);
  });

  it('node_modules のコードを読み込む時に書き換える仕組み (runtime の channel injection) を入れない', () => {
    expect(options.enableRuntimeChannelInjection).toBe(false);
  });

  it('Sentry の Logs と metrics は送らない', () => {
    expect(options.beforeSendLog?.({ level: 'info', message: 'x' } as never)).toBeNull();
    expect(options.beforeSendMetric?.({ name: 'x' } as never)).toBeNull();
  });

  it('要求の中身・ローカル変数・console・cause の鎖を足す integration を外す', () => {
    const names = [
      'Http',
      'Console',
      'LocalVariablesAsync',
      'RequestData',
      'ProcessSession',
      'Modules',
      'LinkedErrors',
      'ContextLines',
    ];
    const kept = selectIntegrations(names.map((name) => ({ name }))).map((i) => i.name);
    expect(kept).toEqual(['Http', 'ContextLines']);
    expect(EXCLUDED_INTEGRATIONS.has('LocalVariables')).toBe(true);
    expect(options.integrations).toBe(selectIntegrations);
  });

  it('traces は tracesSampler で決め、送る前に event と span を絞る', () => {
    expect(options.tracesSampler).toBe(sampleTraces);
    expect(options.beforeSend).toBe(sanitizeEvent);
    expect(options.beforeSendSpan).toBe(sanitizeSpan);
    expect(options.traceLifecycle).toBe('stream');
  });
});

describe('sanitizeEvent: 送る前の event を許す一覧で作り直す (L3)', () => {
  it('送らないもの (IP・cookie・header・本文・query・ローカル変数・DB の誤りの文言・extra・breadcrumb・server_name) が残らない', () => {
    const sanitized = sanitizeEvent(worstEvent(), hintFor());
    const json = JSON.stringify(sanitized);
    for (const secret of SECRETS) {
      expect(json).not.toContain(secret);
    }
    expect(sanitized).not.toHaveProperty('request');
    expect(sanitized).not.toHaveProperty('user');
    expect(sanitized).not.toHaveProperty('extra');
    expect(sanitized).not.toHaveProperty('breadcrumbs');
    expect(sanitized).not.toHaveProperty('modules');
    expect(sanitized).not.toHaveProperty('server_name');
    expect(sanitized).not.toHaveProperty('message');
  });

  it('例外は投げたもの 1 つだけにし、文言を名前と code の形に置き換える (cause の code は拾う)', () => {
    const sanitized = sanitizeEvent(worstEvent(), hintFor());
    expect(sanitized?.exception?.values).toHaveLength(1);
    const [value] = sanitized!.exception!.values!;
    expect(value.type).toBe('Error');
    expect(value.value).toBe('Error (code: ECONNREFUSED)');
    expect(value.mechanism).toEqual({ type: 'generic', handled: true });
    expect(value.stacktrace?.frames?.[0]).toEqual({
      filename: '/app/.next/server/chunks/ssr/actions.js',
      function: 'createSpot',
      module: undefined,
      lineno: 10,
      colno: 5,
      in_app: true,
      pre_context: undefined,
      context_line: 'throw new Error(...)',
      post_context: undefined,
    });
  });

  it('自分の tag (kind・alert) と fingerprint、trace の番号、runtime の名と版は残す', () => {
    const sanitized = sanitizeEvent(worstEvent(), hintFor());
    expect(sanitized?.tags).toEqual({ kind: 'spot-create', alert: 'p2' });
    expect(sanitized?.fingerprint).toEqual(['speech-spots', 'spot-create']);
    expect(sanitized?.transaction).toBe('POST /');
    expect(sanitized?.contexts).toEqual({
      trace: {
        trace_id: 't'.repeat(32),
        span_id: 's'.repeat(16),
        parent_span_id: undefined,
        op: 'http.server',
        status: undefined,
      },
      runtime: { name: 'node', version: 'v24.0.0' },
    });
    expect(sanitized?.release).toBe('server-test');
    expect(sanitized?.environment).toBe('dev');
  });

  it('名前の形でない誤りの名は Error にする', () => {
    const event = worstEvent();
    event.exception!.values![1].type = 'Error at db.internal.example';
    expect(sanitizeEvent(event, { originalException: new Error('x') })?.exception?.values?.[0].type).toBe('Error');
  });

  it('例外の無い event (message だけ) は送らない', () => {
    const event = worstEvent();
    delete event.exception;
    expect(sanitizeEvent(event, {})).toBeNull();
  });
});

describe('sanitizeSpan: span の attributes を許す一覧に絞る (L4)', () => {
  const span: StreamedSpan = {
    trace_id: 't'.repeat(32),
    span_id: 's'.repeat(16),
    parent_span_id: undefined,
    name: 'GET /api/spots?q=secret-query',
    start_timestamp: 1,
    end_timestamp: 2,
    status: 'ok',
    is_segment: true,
    attributes: {
      'sentry.op': 'http.server',
      'sentry.origin': 'auto.http.nextjs',
      'next.route': '/api/spots',
      'http.request.method': 'GET',
      'http.response.status_code': 200,
      'http.route': '/api/spots',
      'url.path': '/api/spots?q=secret-query',
      'url.full': 'https://speech.example/api/spots?q=secret-query',
      'url.query': 'q=secret-query',
      'client.address': '203.0.113.7',
      'http.request.header.cookie': 'session=cookie-secret',
      'http.request.header.x_forwarded_for': '203.0.113.7',
      'user_agent.original': 'secret-agent',
      'server.address': 'db.internal.example',
      'db.user': 'app_user',
      'db.query.text': 'SELECT * FROM spots WHERE id = ?',
      'db.system.name': 'mysql',
      'sentry.user.ip': '203.0.113.7',
      'sentry.status.message': "connect ECONNREFUSED db.internal.example:3306 user 'app_user'",
      'server.port': 3306,
      'db.namespace': 'secret-db-name',
      'sentry.some.future.field': 'extra-secret',
      'next.some.future.field': 'extra-secret',
    },
    links: [{ context: { traceId: 'x', spanId: 'y' }, attributes: { secret: 'extra-secret' } } as never],
  };

  it('利用者・接続先・要求の中身の attributes と links を落とし、名と path の query を落とす', () => {
    const sanitized = sanitizeSpan(span);
    const json = JSON.stringify(sanitized);
    for (const secret of [...SECRETS, 'secret-agent', 'SELECT', 'ECONNREFUSED', '3306', 'secret-db-name']) {
      expect(json).not.toContain(secret);
    }
    expect(sanitized.name).toBe('GET /api/spots');
    expect(sanitized.attributes).toEqual({
      'sentry.op': 'http.server',
      'sentry.origin': 'auto.http.nextjs',
      'next.route': '/api/spots',
      'http.request.method': 'GET',
      'http.response.status_code': 200,
      'http.route': '/api/spots',
      'url.path': '/api/spots',
      'db.system.name': 'mysql',
    });
    expect(sanitized).not.toHaveProperty('links');
  });

  it('名を一覧で通す。頭が sentry.・next. でも、一覧に無い名 (誤りの文言の sentry.status.message、SDK が後で足す名) は落とす', () => {
    expect(isAllowedSpanAttribute('sentry.release')).toBe(true);
    expect(isAllowedSpanAttribute('next.span_type')).toBe(true);
    expect(isAllowedSpanAttribute('sentry.status.message')).toBe(false);
    expect(isAllowedSpanAttribute('sentry.user.ip')).toBe(false);
    expect(isAllowedSpanAttribute('sentry.some.future.field')).toBe(false);
    expect(isAllowedSpanAttribute('next.request.header.cookie')).toBe(false);
    expect(isAllowedSpanAttribute('http.request.header.cookie')).toBe(false);
    expect(isAllowedSpanAttribute('server.address')).toBe(false);
    expect(isAllowedSpanAttribute('db.namespace')).toBe(false);
  });
});

describe('sampleTraces: traces の率と、health を外すこと (#88 の「頼むこと」6)', () => {
  it('health は名・属性の path・要求の URL のどれで来ても 0 (trace ごと送らない)', () => {
    expect(sampleTraces({ name: 'GET /api/health' })).toBe(0);
    expect(sampleTraces({ name: 'HEAD /api/health' })).toBe(0);
    expect(sampleTraces({ name: 'GET /api/health?x=1' })).toBe(0);
    expect(sampleTraces({ name: 'GET', attributes: { 'url.path': '/api/health' } })).toBe(0);
    expect(sampleTraces({ name: 'GET', attributes: { 'http.target': '/api/health/' } })).toBe(0);
    expect(sampleTraces({ name: 'GET', attributes: { 'next.route': '/api/health' } })).toBe(0);
    expect(sampleTraces({ name: 'GET', normalizedRequest: { url: 'http://localhost:3000/api/health' } })).toBe(0);
  });

  it('ほかの道は SENTRY_TRACES_SAMPLE_RATE (0.1)', () => {
    expect(SENTRY_TRACES_SAMPLE_RATE).toBe(0.1);
    expect(sampleTraces({ name: 'GET /api/spots' })).toBe(0.1);
    expect(sampleTraces({ name: 'POST /', attributes: { 'url.path': '/' } })).toBe(0.1);
    expect(sampleTraces({ name: 'GET /api/healthz' })).toBe(0.1);
    expect(sampleTraces({ name: 'GET', attributes: { 'url.path': '/api/health/extra' } })).toBe(0.1);
  });
});
