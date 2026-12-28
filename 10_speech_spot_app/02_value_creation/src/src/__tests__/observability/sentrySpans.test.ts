/**
 * 送る前の span (#88 のレビュー 2 回目の必須 1)
 *
 * 本物の SDK を、記録するだけの transport で初期化し (traces の率は test の中で 1)、mysql2 を閉じた口 (127.0.0.1 の 1 番) に繋がせる。
 * mysql2 が自分で出す診断の channel から SDK が作る DB の span (`mysql2.pool.connect`・`mysql2.connect`) は、誤りで終わると
 * 誤りの文言 (「connect ECONNREFUSED <番地>:<口>」) を `sentry.status.message` に置く。送る前の span に、その文言・番地・口・
 * DB の利用者の名と DB の名が無いことを、transport が受けた envelope で読む。DB には繋がない (閉じた口)。
 *
 * 問い合わせの誤り (MySQL の文言が値を含む) の span は、DB が要るので MySQL の結合テスト (integration/mysql/sentrySpans.test.ts) で読む。
 */
import { describe, it, expect, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import mysql from 'mysql2/promise';
import * as Sentry from '@sentry/nextjs';

const { startSentry, stopSentry } = await import('@/lib/observability/sentry');

type Envelope = Parameters<ReturnType<NonNullable<Sentry.NodeOptions['transport']>>['send']>[0];

interface SentSpan {
  name: string;
  status: string;
  attributes: Record<string, unknown>;
}

/** envelope の中の span (stream の形: item の type は span で、中身は { items: [...] }) */
function sentSpans(envelopes: Envelope[]): SentSpan[] {
  return envelopes.flatMap((envelope) =>
    (envelope[1] as [{ type: string }, { items?: SentSpan[] }][])
      .filter(([header]) => header.type === 'span')
      .flatMap(([, payload]) => payload.items ?? []),
  );
}

afterEach(async () => {
  await stopSentry();
});

describe('送る前の span (本物の SDK と、閉じた口への mysql2)', () => {
  it('DB に届かないときの span に、誤りの文言・接続先の番地と口・DB の利用者の名と DB の名が無い', async () => {
    const envelopes: Envelope[] = [];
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
    // 走る時に作る字 (コードに字のまま書かない)
    const dbUser = `u${randomUUID().replace(/-/g, '').slice(0, 10)}`;
    const dbName = `d${randomUUID().replace(/-/g, '').slice(0, 10)}`;
    const pool = mysql.createPool({
      host: '127.0.0.1',
      port: 1,
      user: dbUser,
      password: 'x',
      database: dbName,
      connectionLimit: 1,
    });

    let failure: unknown;
    await Sentry.startSpan({ name: 'GET /api/spots', op: 'http.server' }, async () => {
      try {
        await pool.query('SELECT 1');
      } catch (err) {
        failure = err;
      }
    });
    await pool.end();
    await Sentry.flush(2000);

    // 前提: 本当に DB に届かず、SDK が DB の span を作った
    expect((failure as { code?: string }).code).toBe('ECONNREFUSED');
    const spans = sentSpans(envelopes);
    const dbSpans = spans.filter((s) => s.name.startsWith('mysql2.'));
    expect(dbSpans.length).toBeGreaterThan(0);
    expect(dbSpans.some((s) => s.status === 'error')).toBe(true);

    const json = JSON.stringify(spans);
    for (const leak of [
      'ECONNREFUSED',
      '127.0.0.1',
      dbUser,
      dbName,
      'status.message',
      'server.address',
      'server.port',
      'db.namespace',
    ]) {
      expect(json, leak).not.toContain(leak);
    }
    for (const span of dbSpans) {
      expect(Object.keys(span.attributes).sort()).toEqual(
        expect.arrayContaining(['db.system.name', 'sentry.op', 'sentry.origin']),
      );
    }
  });
});
