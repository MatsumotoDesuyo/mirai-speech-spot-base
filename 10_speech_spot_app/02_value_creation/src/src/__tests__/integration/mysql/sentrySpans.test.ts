/**
 * 結合テスト: 問い合わせの誤りの span (#88 のレビュー 2 回目の必須 1)。TEST_DB_* があるときだけ走る (testDb.ts)。
 *
 * MySQL の問い合わせの誤りの文言は値を含む (重なった鍵の値など。投稿の字でありうる)。SDK は、mysql2 が自分で出す診断の channel から
 * DB の span を作り、誤りで終わると文言を `sentry.status.message` に置く。送る前の span に、その文言・値・接続先・DB の名・SQL の字が
 * 無いことを、本物の SDK と記録するだけの transport (traces の率は 1) で読む。
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import * as Sentry from '@sentry/nextjs';
import { hasTestDb, resetSchema } from './testDb';
import { getApiKeyRepository } from '@/infrastructure/repositories';
import { isAllowedSpanAttribute } from '@/lib/observability/sentryOptions';

const { startSentry, stopSentry } = await import('@/lib/observability/sentry');

type Envelope = Parameters<ReturnType<NonNullable<Sentry.NodeOptions['transport']>>['send']>[0];

interface SentSpan {
  name: string;
  status: string;
  attributes: Record<string, unknown>;
}

describe.skipIf(!hasTestDb)('問い合わせの誤りの span (結合)', () => {
  const envelopes: Envelope[] = [];

  beforeAll(async () => {
    await resetSchema();
    await startSentry({
      env: { SENTRY_DSN: 'http://fakekey@127.0.0.1:9/1', SENTRY_ENVIRONMENT: 'dev' },
      extraOptions: {
        tracesSampler: () => 1,
        transport: () => ({
          send: async (envelope: Envelope) => {
            envelopes.push(envelope);
            return {};
          },
          flush: async () => true,
        }),
      },
      log: () => {},
    });
  });

  afterAll(async () => {
    await stopSentry();
  });

  it('重なった鍵の値を含む誤りの文言・値・接続先・DB の名・SQL の字が、span に無い', async () => {
    // 走る時に作る字 (コードに字のまま書かない)。api_key_hash は 64 字
    const secretHash = `${randomUUID()}${randomUUID()}`.replace(/-/g, '');
    const appName = `app${randomUUID().slice(0, 8)}`;
    const repository = getApiKeyRepository();

    let failure: unknown;
    await Sentry.startSpan({ name: 'POST /admin/api-keys', op: 'http.server' }, async () => {
      await repository.insert({ appName, keyHash: secretHash, keyPrefix: 'p1' });
      try {
        await repository.insert({ appName, keyHash: secretHash, keyPrefix: 'p2' });
      } catch (err) {
        failure = err;
      }
    });
    await Sentry.flush(2000);

    // 前提: MySQL の文言が値を含んでいた
    const cause = (failure as { cause?: { code?: string; message?: string } }).cause;
    expect(cause?.code).toBe('ER_DUP_ENTRY');
    expect(cause?.message).toContain(secretHash);

    const spans = envelopes.flatMap((envelope) =>
      (envelope[1] as [{ type: string }, { items?: SentSpan[] }][])
        .filter(([header]) => header.type === 'span')
        .flatMap(([, payload]) => payload.items ?? []),
    );
    // 送る形の attributes は { value, type } の組
    const dbSpans = spans.filter((s) => (s.attributes['sentry.op'] as { value?: unknown } | undefined)?.value === 'db');
    expect(dbSpans.length).toBeGreaterThan(0);
    expect(dbSpans.some((s) => s.status === 'error')).toBe(true);

    const json = JSON.stringify(spans);
    for (const leak of [
      secretHash,
      appName,
      'Duplicate entry',
      'ER_DUP_ENTRY',
      process.env.TEST_DB_NAME!,
      process.env.TEST_DB_USER!,
      `:${process.env.TEST_DB_PORT}`,
      'status.message',
      'server.address',
      'db.namespace',
      'db.query.text',
      'VALUES',
    ]) {
      expect(json, leak).not.toContain(leak);
    }
    // DB の span の欄は、許す一覧の名だけ。名は操作と表の名 (stream の形)
    for (const span of dbSpans) {
      expect(span.name).toMatch(/^(?:mysql2\.(?:pool\.)?connect|[A-Z]+(?: [a-z_]+)?)$/);
      for (const key of Object.keys(span.attributes)) {
        expect(isAllowedSpanAttribute(key), key).toBe(true);
      }
    }
  });
});
