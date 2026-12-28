/**
 * 送る前の event (#88 の完了の条件 2)
 *
 * 本物の @sentry/nextjs を、記録するだけの transport (網に出ない) で初期化し、作り物の想定外の誤りで本物の Server Action を呼ぶ
 * (#76: 外部 API の route で、保存の検査に通らない行を飛ばしたときも)。
 * transport が受けた envelope (= Sentry に送る直前の形) を読み、#88 の「頼むこと」4 の送らないものが無いことを見る。
 *
 * 文脈は最悪に作る: 要求 (X-Forwarded-For・cookie・user-agent・query・本文)、利用者の IP、extra、ほかの tag、context、breadcrumb を
 * scope に置き、Server Action に題・説明・合言葉・画像の名を渡し、誤りの cause の文言に接続先と利用者の名を入れ、
 * 投げる関数のローカル変数に秘密の字を置く。
 *
 * 秘密の字は、走る時に作る (コードに字のまま書かない)。stack の frame の前後のコードの行 (frameContextLines) は送るので、
 * コードに字のまま書くと、その行として event に載ってしまい、値が漏れたのかコードの行なのか見分けられないため。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import * as Sentry from '@sentry/nextjs';
import { NextRequest } from 'next/server';
import { ApiKeyValue } from '@/domain/models/api-key/ApiKeyValue';
import type { SpotListItem } from '@/domain/repositories/ISpotRepository';
import { repos, resetRepositories } from '../helpers/inMemoryRepositories';
import { buildSpotFormData, VALID_SPOT_DATA } from '../helpers/formDataHelper';

vi.mock('@/infrastructure/repositories', async () =>
  (await import('../helpers/inMemoryRepositories')).repositoriesModuleMock(),
);

/** 走る時に作る秘密の字 (名の後に、毎回違う 12 字) */
function secret(label: string): string {
  return `${label}${randomUUID().replace(/-/g, '').slice(0, 12)}`;
}

const S = {
  ip: `198.51.100.${1 + (randomUUID().charCodeAt(0) % 200)}`, // 利用者の IP
  cookie: secret('ck'), // cookie の値
  userAgent: secret('ua'), // user-agent
  query: secret('qs'), // URL の query
  body: secret('bd'), // 要求の本文
  title: secret('tt'), // 投稿の題 (Server Action の引数)
  description: secret('ds'), // 投稿の説明
  passcode: secret('pc'), // 合言葉
  imageName: secret('im'), // 画像の名
  local: secret('lv'), // ローカル変数
  dbHost: `${secret('host')}.internal.example`, // DB の誤りの文言の中の接続先
  dbUser: secret('dbuser'), // DB の誤りの文言の中の利用者の名
  userId: secret('uid'),
  extra: secret('ex'),
  tag: secret('tg'),
  breadcrumb: secret('br'),
};

vi.stubEnv('PASSCODE', S.passcode);
vi.stubEnv('NEXT_PUBLIC_R2_PUBLIC_URL', 'https://r2.example.com');

const { createSpot } = await import('@/app/actions/spot');
const { GET: getSpotsApi } = await import('@/app/api/v1/spots/route');
const { INVALID_STORED_SPOTS_SENT_DAY_KEY } = await import('@/lib/observability/unexpectedError');
const { startSentry, stopSentry, reportRequestError } = await import('@/lib/observability/sentry');

type Envelope = Parameters<ReturnType<NonNullable<Sentry.NodeOptions['transport']>>['send']>[0];

let envelopes: Envelope[] = [];

/** envelope の中身 (item) のうち、type の合うもの */
function sentItems(type: string): unknown[] {
  return envelopes.flatMap((envelope) =>
    (envelope[1] as [{ type: string }, unknown][])
      .filter(([header]) => header.type === type)
      .map(([, payload]) => payload),
  );
}

beforeEach(async () => {
  resetRepositories();
  envelopes = [];
  await startSentry({
    env: { SENTRY_DSN: 'http://fakekey@127.0.0.1:9/1', SENTRY_ENVIRONMENT: 'dev', SENTRY_RELEASE: 'server-test' },
    extraOptions: {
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

  // 最悪の文脈
  const isolation = Sentry.getIsolationScope();
  isolation.setSDKProcessingMetadata({
    normalizedRequest: {
      url: `https://speech.example/?q=${S.query}`,
      method: 'POST',
      headers: { 'x-forwarded-for': S.ip, cookie: `session=${S.cookie}`, 'user-agent': S.userAgent },
      cookies: { session: S.cookie },
      query_string: `q=${S.query}`,
      data: S.body,
    },
    ipAddress: S.ip,
  });
  isolation.setUser({ id: S.userId, ip_address: S.ip });
  isolation.setExtra('payload', S.extra);
  isolation.setTag('leak', S.tag);
  isolation.setContext('custom', { value: S.extra });
  Sentry.addBreadcrumb({ message: S.breadcrumb });
});

afterEach(async () => {
  await stopSentry();
  vi.restoreAllMocks();
});

function secretSpotForm() {
  return buildSpotFormData({
    ...VALID_SPOT_DATA,
    passcode: S.passcode,
    title: S.title,
    description: S.description,
    imageUrls: [`https://r2.example.com/spots/${S.imageName}.jpg`],
  });
}

describe('送る前の event (本物の SDK と、記録するだけの transport)', () => {
  it('想定外の誤りで event が 1 つ送られ、送らないものが 1 つも無い', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    repos.spot.insert = async () => {
      const localValue = S.local;
      throw new Error('データベースへの保存に失敗しました', {
        cause: Object.assign(new Error(`connect ECONNREFUSED ${S.dbHost}:3306 user '${S.dbUser}' ${localValue}`), {
          code: 'ECONNREFUSED',
        }),
      });
    };

    const result = await createSpot(secretSpotForm());
    await Sentry.flush(2000);

    // 利用者には、リポジトリが包んだ決まった文言を今のまま返す (#88 の J6)
    expect(result).toEqual({ success: false, error: 'データベースへの保存に失敗しました' });

    const events = sentItems('event');
    expect(events).toHaveLength(1);
    // envelope の中身 (item)。envelope の頭には、送り先の Sentry に向けた DSN と trace の頭が入る (送り先が持つ値)
    const json = JSON.stringify(envelopes.map((envelope) => envelope[1]));
    for (const [name, value] of Object.entries(S)) {
      expect(json, name).not.toContain(value);
    }
    expect(json).not.toContain('fakekey');

    const event = events[0] as Sentry.ErrorEvent;
    expect(event.tags).toEqual({ kind: 'spot-create', alert: 'p2' });
    expect(event.fingerprint).toEqual(['speech-spots', 'spot-create']);
    expect(event.environment).toBe('dev');
    expect(event.release).toBe('server-test');
    expect(event.exception?.values).toHaveLength(1);
    expect(event.exception?.values?.[0]).toMatchObject({ type: 'Error', value: 'Error (code: ECONNREFUSED)' });
    expect(event).not.toHaveProperty('request');
    expect(event).not.toHaveProperty('user');
    expect(event).not.toHaveProperty('extra');
    expect(event).not.toHaveProperty('breadcrumbs');
    expect(event).not.toHaveProperty('server_name');
    expect(event.exception?.values?.[0].stacktrace?.frames?.every((frame) => !('vars' in frame))).toBe(true);
  });

  it('受けた JSON が壊れているとき (SyntaxError) は、送るが alert=p2 と固定の fingerprint を付けない。送った字も載らない', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const formData = secretSpotForm();
    formData.set('bestTime', `{${S.body}`);

    const result = await createSpot(formData);
    await Sentry.flush(2000);

    expect(result).toEqual({ success: false, error: '予期せぬエラーが発生しました' });
    const events = sentItems('event') as Sentry.ErrorEvent[];
    expect(events).toHaveLength(1);
    expect(events[0].tags).toEqual({ kind: 'spot-create' });
    expect(events[0].fingerprint).toBeUndefined();
    expect(events[0].exception?.values?.[0]).toMatchObject({
      type: 'BrokenInputError',
      value: 'BrokenInputError (code: なし)',
    });
    const json = JSON.stringify(envelopes.map((envelope) => envelope[1]));
    for (const [name, value] of Object.entries(S)) {
      expect(json, name).not.toContain(value);
    }
  });

  it('外部 API で保存の検査に通らない行を飛ばしたときは、種類を付けて 1 件送り、行の値と id と鍵は載らない (#76)', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    // この種類を送った日 (UTC の 1 日に 1 件まで) を空にする
    delete (globalThis as Record<string, unknown>)[INVALID_STORED_SPOTS_SENT_DAY_KEY];
    const apiKey = secret('ak');
    repos.apiKey.keysByHash.set(ApiKeyValue.hashOf(apiKey), { id: 'key-id-1', appName: 'App', isActive: true });
    const audience = secret('au'); // 今の選択肢に無い聴衆の属性 (R-SV-06)
    const bad: SpotListItem = {
      id: randomUUID(),
      title: S.title,
      description: S.description,
      rating: 5,
      best_time: [7], // R-SV-05
      lat: 35,
      lng: 139,
      audience_attributes: [audience],
      car_accessibility: 'allowed',
      images: [`https://r2.example.com/spots/${S.imageName}.jpg`],
      created_at: '2026-01-02T00:00:00+00:00',
      updated_at: '2026-01-02T00:00:00+00:00',
    };
    const good: SpotListItem = {
      ...bad,
      id: randomUUID(),
      best_time: [10],
      audience_attributes: ['学生'],
      created_at: '2026-01-01T00:00:00+00:00',
    };
    repos.spot.mapItems = [bad, good];

    const response = await getSpotsApi(
      new NextRequest(`https://speech.example/api/v1/spots?q=${S.query}`, {
        headers: {
          'X-API-Key': apiKey,
          'x-forwarded-for': S.ip,
          cookie: `session=${S.cookie}`,
          'user-agent': S.userAgent,
        },
      }),
    );
    await Sentry.flush(2000);

    expect(response.status).toBe(200);
    const events = sentItems('event') as Sentry.ErrorEvent[];
    expect(events).toHaveLength(1);
    expect(events[0].tags).toEqual({ kind: 'api-v1-spots-invalid-rows' });
    expect(events[0].fingerprint).toBeUndefined();
    expect(events[0].exception?.values).toHaveLength(1);
    expect(events[0].exception?.values?.[0]).toMatchObject({
      type: 'InvalidStoredSpotError',
      value: 'InvalidStoredSpotError (code: なし)',
    });
    const json = JSON.stringify(envelopes.map((envelope) => envelope[1]));
    for (const [name, value] of Object.entries({ ...S, apiKey, audience, badId: bad.id, goodId: good.id })) {
      expect(json, name).not.toContain(value);
    }
  });

  it('想定した誤り (合言葉の誤り・入力の誤り・引数の形) では、何も送らない', async () => {
    const wrongPasscode = await createSpot(buildSpotFormData({ ...VALID_SPOT_DATA, passcode: 'wrong' }));
    const invalidRating = await createSpot(buildSpotFormData({ ...VALID_SPOT_DATA, passcode: S.passcode, rating: 99 }));
    const notFormData = await createSpot(S.title as unknown as FormData);
    await Sentry.flush(2000);

    expect(wrongPasscode.success).toBe(false);
    expect(invalidRating.success).toBe(false);
    expect(notFormData).toEqual({ success: false, error: '入力の形が正しくありません' });
    expect(envelopes).toHaveLength(0);
  });

  it('外の者が何を続けても、本物の想定外の誤りは alert=p2 で届く (#88 のレビュー 1 回目の必須 2)', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    // 基準の時刻は固定する。流す時刻に頼ると、23 時台 (UTC) に流したとき外の者の 1 時間が 0 時 (UTC) をまたぎ、
    // 1 日の上限が数え直されて落ちた (#141)。10:30 にするのは、1 時間の間に時の境 (11:00) を含め、日の境を含まないため
    const T0 = Date.UTC(2026, 11, 19, 10, 30, 0);
    let offset = 0;
    vi.spyOn(Date, 'now').mockImplementation(() => T0 + offset);
    const request = { path: '/', method: 'POST', headers: {} };
    const context = {
      routerKind: 'App Router',
      routePath: '/',
      routeType: 'action',
      revalidateReason: undefined,
    } as const;

    // 合言葉を知らない外の者が、1 分おきに、起こせるものを全部起こし続ける (60 回 = 1 時間)
    for (let i = 0; i < 60; i += 1) {
      offset = i * 61_000;
      const broken = buildSpotFormData({ ...VALID_SPOT_DATA, passcode: 'wrong' });
      broken.set('imageUrls', `[${i}`);
      await createSpot(broken); // 壊れた JSON (合言葉を照らす前)
      await createSpot(`${i}` as unknown as FormData); // 引数の形の違い
      Sentry.captureException(new Error(`unhandled ${i}`)); // SDK が自分で捕まえた誤りの代わり
      reportRequestError(new SyntaxError(`broken action body ${i}`), request, context); // catch の外の誤り
    }
    await Sentry.flush(2000);
    const flood = sentItems('event') as Sentry.ErrorEvent[];
    expect(flood.length).toBeLessThanOrEqual(10);
    expect(flood.every((e) => e.tags?.alert === undefined && e.fingerprint === undefined)).toBe(true);

    // その後に起きた本物の想定外の誤り (DB に届かない)
    offset = 60 * 61_000;
    repos.spot.insert = async () => {
      throw Object.assign(new Error('データベースへの保存に失敗しました'), { code: 'ECONNREFUSED' });
    };
    await createSpot(secretSpotForm());
    await Sentry.flush(2000);

    const real = (sentItems('event') as Sentry.ErrorEvent[]).filter((e) => e.tags?.alert === 'p2');
    expect(real).toHaveLength(1);
    expect(real[0].tags).toEqual({ kind: 'spot-create', alert: 'p2' });
    expect(real[0].fingerprint).toEqual(['speech-spots', 'spot-create']);
  });
});
