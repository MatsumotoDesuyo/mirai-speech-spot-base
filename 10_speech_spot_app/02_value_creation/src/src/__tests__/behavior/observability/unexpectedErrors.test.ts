/**
 * 振る舞いテスト: catch の中の想定外の誤り (#88)
 *
 * 仕様根拠:
 *   - #88 の「頼むこと」3: Server Actions と API の route は、想定外の誤りだけを Sentry に送る (認証・入力・回数の制限は送らない)
 *   - #88 の J3: 書き込みの道と地図の一覧の読みは alert=p2 を付けて送る
 *   - #88 の J6: 内部の文言がそのまま画面に出る 4 つの形 (画像の上げ先の発行の SDK の誤り・DbConfigError・JSON.parse の
 *     SyntaxError・エンジンの誤り) だけを決まった文言に替え、今ある決まった文言 (例: 「削除に失敗しました」) は残す
 *   - #88 の「この機会に確かめてほしいこと」: 内部の誤りの文言を利用者の画面に出さない
 *   - #76: 外部 API で保存の検査に通らない行を飛ばしたとき、stdout に 1 行 (数・規則・id) と、Sentry に種類だけを送る。行の値は出さない
 *   - #119: 外部 API の鍵を照らせない誤りは外の枠で送り、利用の記録を書けない誤りは main で送る (前の確かめの 429 の記録は 429 のまま)
 *
 * 送る手 (reportToSentry) は偽物にして、呼ばれ方を見る。送る前の event の中身は observability/sentryEvent.test.ts。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';
import type { SpotListItem } from '@/domain/repositories/ISpotRepository';
import { ApiKeyValue } from '@/domain/models/api-key/ApiKeyValue';
import { DbConfigError } from '@/infrastructure/db/pool';
import { ApiKeyLookupError } from '@/domain/repositories/IApiKeyRepository';
import { AccessLogWriteError } from '@/domain/repositories/IApiAccessLogRepository';
import { repos, resetRepositories } from '../../helpers/inMemoryRepositories';
import { buildSpotFormData, VALID_SPOT_DATA } from '../../helpers/formDataHelper';

// --- Mocks ---
const reportToSentry = vi.fn<(...args: unknown[]) => string>(() => 'disabled');
vi.mock('@/lib/observability/sentry', () => ({
  reportToSentry: (...args: unknown[]) => reportToSentry(...args),
}));

vi.mock('@/infrastructure/repositories', async () =>
  (await import('../../helpers/inMemoryRepositories')).repositoriesModuleMock(),
);

const mockGetSignedUrl = vi.fn();
vi.mock('@aws-sdk/s3-request-presigner', () => ({
  getSignedUrl: (...args: unknown[]) => mockGetSignedUrl(...args),
}));
vi.mock('@aws-sdk/client-s3', () => ({
  S3Client: class MockS3Client {},
  PutObjectCommand: class MockPutObjectCommand {
    constructor(public readonly input: unknown) {}
  },
}));

vi.stubEnv('PASSCODE', 'test-passcode');
vi.stubEnv('ADMIN_PASSWORD', 'test-admin-password');
vi.stubEnv('API_ADMIN_PASSCODE', 'test-api-admin-passcode');
vi.stubEnv('NEXT_PUBLIC_R2_PUBLIC_URL', 'https://r2.example.com');

const { createSpot, updateSpot, deleteSpot, getUploadUrls } = await import('@/app/actions/spot');
const { createApiKey, listApiKeys, toggleApiKey } = await import('@/app/actions/api-keys');
const { GET: getMapSpots } = await import('@/app/api/spots/route');
const { GET: getSpotsApi } = await import('@/app/api/v1/spots/route');
const { BrokenInputError, INVALID_STORED_SPOTS_SENT_DAY_KEY } = await import('@/lib/observability/unexpectedError');

const FIXED = '予期せぬエラーが発生しました';
const SPOT_ID = '0b7f3c1e-5d2a-4e8b-9c41-6f2d8a3b7e90';
const API_KEY = 'valid-api-key';

let consoleError: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.clearAllMocks();
  resetRepositories();
  consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  consoleError.mockRestore();
});

/** 送る手が 1 回、この種類と誤りで呼ばれ、stdout に名前と code の 1 行が出た */
function expectReported(kind: string, err: unknown, alertP2: boolean, where: string) {
  expect(reportToSentry).toHaveBeenCalledTimes(1);
  expect(reportToSentry).toHaveBeenCalledWith(kind, err, { alertP2 });
  expect(consoleError).toHaveBeenCalledTimes(1);
  const line = consoleError.mock.calls[0].join(' ');
  expect(line).toContain(`[${where}] 想定外の誤り (${kind}): `);
}

function updateForm() {
  return buildSpotFormData({ ...VALID_SPOT_DATA, spotId: SPOT_ID });
}

describe('想定外の誤りを、種類を付けて送る (alert=p2 は書き込みの道と地図の一覧の読みだけ)', () => {
  it('createSpot: DB の失敗は spot-create (alert=p2)。決まった文言は今のまま返す', async () => {
    const err = new Error('データベースへの保存に失敗しました');
    repos.spot.insert = async () => {
      throw err;
    };
    const result = await createSpot(buildSpotFormData(VALID_SPOT_DATA));
    expect(result).toEqual({ success: false, error: 'データベースへの保存に失敗しました' });
    expectReported('spot-create', err, true, 'action createSpot');
  });

  it('updateSpot: DB の失敗は spot-update (alert=p2)。決まった文言は今のまま返す', async () => {
    const err = new Error('データベースの更新に失敗しました');
    repos.spot.update = async () => {
      throw err;
    };
    const result = await updateSpot(updateForm());
    expect(result).toEqual({ success: false, error: 'データベースの更新に失敗しました' });
    expectReported('spot-update', err, true, 'action updateSpot');
  });

  it('deleteSpot: DB の失敗は spot-delete (alert=p2)。決まった文言は今のまま返す', async () => {
    const err = new Error('削除に失敗しました');
    repos.spot.delete = async () => {
      throw err;
    };
    const result = await deleteSpot(SPOT_ID, 'test-admin-password');
    expect(result).toEqual({ success: false, error: '削除に失敗しました' });
    expectReported('spot-delete', err, true, 'action deleteSpot');
  });

  it('getUploadUrls: 署名の SDK の誤りは upload-urls (alert=p2)', async () => {
    const err = new Error('signing failed');
    mockGetSignedUrl.mockRejectedValue(err);
    await getUploadUrls('test-passcode', [{ fileName: 'a.jpg', mimeType: 'image/jpeg' }]);
    expectReported('upload-urls', err, true, 'action getUploadUrls');
  });

  it('GET /api/spots: DB の失敗は spots-list (alert=p2)', async () => {
    const err = new Error('Failed to fetch spots data.');
    repos.spot.findAllForMap = async () => {
      throw err;
    };
    const response = await getMapSpots();
    expect(response.status).toBe(500);
    expectReported('spots-list', err, true, 'GET /api/spots');
  });

  it('GET /api/v1/spots: DB の失敗は api-v1-spots (alert=p2 なし)。応答は 500 と決まった文言', async () => {
    repos.apiKey.keysByHash.set(ApiKeyValue.hashOf(API_KEY), { id: 'key-id-1', appName: 'Test App', isActive: true });
    const err = new Error('Failed to fetch spots data.');
    repos.spot.findAllForMap = async () => {
      throw err;
    };
    const response = await getSpotsApi(
      new NextRequest('http://localhost:3000/api/v1/spots', { headers: { 'X-API-Key': API_KEY } }),
    );
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      error: { code: 'INTERNAL_ERROR', message: 'An internal error occurred.' },
    });
    expectReported('api-v1-spots', err, false, 'GET /api/v1/spots');
  });

  it('GET /api/v1/spots: 鍵を照らせない (ApiKeyLookupError) は 500。api-v1-spots を、数えの名 api-v1-spots:key-lookup と外の枠で送る (alert=p2 なし。#119)', async () => {
    // 鍵を確かめる前に起きるので、DB が落ちている間は、鍵を持たない誰でも起こせる。本物の想定外の誤りの枠 (main) を減らさない
    const err = new ApiKeyLookupError('An internal error occurred.', {
      cause: Object.assign(new Error('connect ECONNREFUSED 10.0.0.5:3306'), { code: 'ECONNREFUSED' }),
    });
    repos.apiKey.findByHash = async () => {
      throw err;
    };
    const response = await getSpotsApi(
      new NextRequest('http://localhost:3000/api/v1/spots', { headers: { 'X-API-Key': 'any-key' } }),
    );
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      error: { code: 'INTERNAL_ERROR', message: 'An internal error occurred.' },
    });
    expect(reportToSentry).toHaveBeenCalledTimes(1);
    expect(reportToSentry).toHaveBeenCalledWith('api-v1-spots', err, {
      alertP2: false,
      limitKey: 'api-v1-spots:key-lookup',
      pool: 'external',
    });
    expect(consoleError).toHaveBeenCalledTimes(1);
    expect(consoleError.mock.calls[0].join(' ')).toBe(
      '[GET /api/v1/spots] 想定外の誤り (api-v1-spots): ApiKeyLookupError (code: ECONNREFUSED)',
    );
  });

  it('GET /api/v1/spots: 成功の記録を書けない (AccessLogWriteError) は 500。api-v1-spots (main、alert=p2 なし) で送る (#119)', async () => {
    repos.apiKey.keysByHash.set(ApiKeyValue.hashOf(API_KEY), { id: 'key-id-1', appName: 'Test App', isActive: true });
    repos.accessLog.failingWrite = true;
    const response = await getSpotsApi(
      new NextRequest('http://localhost:3000/api/v1/spots', { headers: { 'X-API-Key': API_KEY } }),
    );
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      error: { code: 'INTERNAL_ERROR', message: 'An internal error occurred.' },
    });
    expectReported('api-v1-spots', expect.any(AccessLogWriteError), false, 'GET /api/v1/spots');
    expect(consoleError.mock.calls[0].join(' ')).toContain('AccessLogWriteError (code: なし)');
  });

  it('GET /api/v1/spots: 前の確かめで上限を超えた要求の 429 の記録を書けないときは、429 を返し、記録の失敗を api-v1-spots (main) で送る (#119)', async () => {
    repos.apiKey.keysByHash.set(ApiKeyValue.hashOf(API_KEY), { id: 'key-id-1', appName: 'Test App', isActive: true });
    repos.accessLog.todayCount = 10;
    repos.accessLog.failingWrite = true;
    const response = await getSpotsApi(
      new NextRequest('http://localhost:3000/api/v1/spots', { headers: { 'X-API-Key': API_KEY } }),
    );
    expect(response.status).toBe(429);
    expect((await response.json()).error.code).toBe('RATE_LIMIT_EXCEEDED');
    expectReported('api-v1-spots', expect.any(AccessLogWriteError), false, 'GET /api/v1/spots');
  });

  it('createApiKey・listApiKeys・toggleApiKey: DB の失敗は apikey-* (alert=p2 なし)。決まった文言は今のまま返す', async () => {
    repos.apiKey.failing = true;

    expect(await createApiKey('App', 'test-api-admin-passcode')).toEqual({
      success: false,
      error: 'APIキーの作成に失敗しました',
    });
    expect(reportToSentry).toHaveBeenLastCalledWith('apikey-create', expect.any(Error), { alertP2: false });

    expect(await listApiKeys('test-api-admin-passcode')).toEqual({
      success: false,
      error: 'APIキー一覧の取得に失敗しました',
    });
    expect(reportToSentry).toHaveBeenLastCalledWith('apikey-list', expect.any(Error), { alertP2: false });

    expect(await toggleApiKey(SPOT_ID, false, 'test-api-admin-passcode')).toEqual({
      success: false,
      error: 'APIキーの更新に失敗しました',
    });
    expect(reportToSentry).toHaveBeenLastCalledWith('apikey-toggle', expect.any(Error), { alertP2: false });

    expect(reportToSentry).toHaveBeenCalledTimes(3);
  });

  it('stdout の行には、誤りの名前と code だけを出す (文言の中の値は出さない)', async () => {
    repos.spot.insert = async () => {
      throw new Error('データベースへの保存に失敗しました', {
        cause: Object.assign(new Error('connect ECONNREFUSED 10.0.0.5:3306'), { code: 'ECONNREFUSED' }),
      });
    };
    await createSpot(buildSpotFormData(VALID_SPOT_DATA));
    const line = consoleError.mock.calls[0].join(' ');
    expect(line).toBe('[action createSpot] 想定外の誤り (spot-create): Error (code: ECONNREFUSED)');
  });

  it('送る数の抑えで送らなかったときは、stdout の行にそう書く', async () => {
    reportToSentry.mockReturnValueOnce('interval');
    repos.spot.insert = async () => {
      throw new Error('データベースへの保存に失敗しました');
    };
    await createSpot(buildSpotFormData(VALID_SPOT_DATA));
    expect(consoleError.mock.calls[0].join(' ')).toContain('(Sentry へは送らない: 同じ種類の間隔の内)');
  });
});

describe('想定した誤り (認証・入力・回数の制限) は送らない', () => {
  it('合言葉の誤り・入力の検査の誤り・画像の誤り・id の形・行の無い id の削除と編集・開いた後に画像が変わった編集・API の鍵', async () => {
    const missingId = '7c2e9a4d-1f3b-4c5e-8d6a-2b9f0e1c3d47';
    repos.spot.missingIds.add(missingId);
    await createSpot(buildSpotFormData({ ...VALID_SPOT_DATA, passcode: 'wrong' }));
    await createSpot(buildSpotFormData({ ...VALID_SPOT_DATA, rating: 99 }));
    await createSpot(buildSpotFormData({ ...VALID_SPOT_DATA, title: '' }));
    await createSpot(buildSpotFormData({ ...VALID_SPOT_DATA, imageUrls: ['https://other.example.com/a.jpg'] }));
    await updateSpot(buildSpotFormData({ ...VALID_SPOT_DATA, rating: 0, spotId: SPOT_ID }));
    await deleteSpot(SPOT_ID, 'wrong');
    await deleteSpot('not-a-uuid', 'test-admin-password');
    expect(await deleteSpot(missingId, 'test-admin-password')).toEqual({
      success: false,
      error: '指定されたスポットが見つかりません',
    });
    // 編集の途中で消されたスポット (#121)
    expect(await updateSpot(buildSpotFormData({ ...VALID_SPOT_DATA, spotId: missingId }))).toEqual({
      success: false,
      error: 'このスポットは削除されたため、保存できませんでした',
    });
    // 画面を開いた後に画像が変わったスポットの、開いたままの画面からの保存 (#123)
    expect(
      await updateSpot(
        buildSpotFormData({
          ...VALID_SPOT_DATA,
          spotId: SPOT_ID,
          existingImages: ['https://r2.example.com/spots/removed.jpg'],
        }),
      ),
    ).toEqual({
      success: false,
      error: 'ほかの人がこのスポットの画像を変えたため、保存できませんでした。閉じて、開き直してください。',
    });
    await getUploadUrls('wrong', [{ fileName: 'a.jpg', mimeType: 'image/jpeg' }]);
    await createApiKey('  ', 'test-api-admin-passcode');
    await createApiKey('App', 'wrong');
    await listApiKeys('wrong');
    await toggleApiKey(SPOT_ID, true, 'wrong');
    await getSpotsApi(new NextRequest('http://localhost:3000/api/v1/spots'));
    await getSpotsApi(new NextRequest('http://localhost:3000/api/v1/spots', { headers: { 'X-API-Key': 'unknown' } }));
    // 回数の制限 (前の確かめと数え直しの 429。記録は書けた)
    repos.apiKey.keysByHash.set(ApiKeyValue.hashOf(API_KEY), { id: 'key-id-1', appName: 'Test App', isActive: true });
    repos.accessLog.todayCount = 10;
    expect(
      (await getSpotsApi(new NextRequest('http://localhost:3000/api/v1/spots', { headers: { 'X-API-Key': API_KEY } })))
        .status,
    ).toBe(429);
    repos.accessLog.todayCount = 9;
    repos.accessLog.recountedCount = 10;
    expect(
      (await getSpotsApi(new NextRequest('http://localhost:3000/api/v1/spots', { headers: { 'X-API-Key': API_KEY } })))
        .status,
    ).toBe(429);

    expect(reportToSentry).not.toHaveBeenCalled();
    expect(consoleError).not.toHaveBeenCalled();
  });

  it('引数の形が違う呼び出し (Server Action は誰でも、どの値でも呼べる) は、合言葉を照らす前に入力の誤りにし、送らない', async () => {
    const INVALID = { success: false, error: '入力の形が正しくありません' };
    const call = <T>(fn: (...args: never[]) => Promise<T>, ...args: unknown[]) => fn(...(args as never[]));

    expect(await call(createSpot, 'not-form-data')).toEqual(INVALID);
    expect(await call(createSpot, { passcode: 'x' })).toEqual(INVALID);
    expect(await call(createSpot, null)).toEqual(INVALID);
    expect(await call(updateSpot, 'not-form-data')).toEqual(INVALID);
    expect(await call(updateSpot, 42)).toEqual(INVALID);
    expect(await call(deleteSpot, { id: SPOT_ID }, 'test-admin-password')).toEqual(INVALID);
    expect(await call(deleteSpot, SPOT_ID, 123)).toEqual(INVALID);
    expect(await call(getUploadUrls, 'wrong', 'not-a-list')).toEqual(INVALID);
    expect(await call(getUploadUrls, 'wrong', [{ fileName: 1, mimeType: 'image/jpeg' }])).toEqual(INVALID);
    expect(await call(getUploadUrls, 'wrong', [null])).toEqual(INVALID);
    expect(await call(getUploadUrls, ['x'], [])).toEqual(INVALID);
    expect(await call(createApiKey, { name: 'App' }, 'wrong')).toEqual(INVALID);
    expect(await call(listApiKeys, 123)).toEqual(INVALID);
    expect(await call(toggleApiKey, SPOT_ID, 'true', 'wrong')).toEqual(INVALID);

    expect(reportToSentry).not.toHaveBeenCalled();
    expect(consoleError).not.toHaveBeenCalled();
  });

  it('合言葉を知る者の送りでも、FormData の形の違い (配列でない bestTime・audienceAttributes、ファイルの値) は入力の誤りにし、送らない', async () => {
    const INVALID = { success: false, error: '入力の形が正しくありません' };
    const forms: FormData[] = [];
    for (const [field, value] of [
      ['bestTime', 'null'],
      ['bestTime', '"8"'],
      ['audienceAttributes', 'null'],
      ['audienceAttributes', '{"a":1}'],
    ]) {
      const form = buildSpotFormData(VALID_SPOT_DATA);
      form.set(field, value);
      forms.push(form);
    }
    const withFile = buildSpotFormData(VALID_SPOT_DATA);
    withFile.set('title', new Blob(['x']), 'title.txt');
    forms.push(withFile);

    for (const form of forms) {
      expect(await createSpot(form)).toEqual(INVALID);
      form.set('spotId', SPOT_ID);
      expect(await updateSpot(form)).toEqual(INVALID);
    }
    expect(repos.spot.inserted).toHaveLength(0);
    expect(reportToSentry).not.toHaveBeenCalled();
    expect(consoleError).not.toHaveBeenCalled();
  });

  it('編集の UUID の形でない spotId は、リポジトリより前に入力の誤りにし、送らない (#98)', async () => {
    // 偽物のリポジトリを、本物 (MySqlSpotRepository) と同じく、UUID の形でない id なら包んだ誤りを投げる形にする。
    // 偽物のままでは id の形を見ないので、照らしが無くても送られず、この test が落ちない
    repos.spot.update = async (spot) => {
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(spot.id)) {
        throw new Error('データベースの更新に失敗しました', { cause: new Error('id の形が違う') });
      }
      return { id: spot.id };
    };

    expect(await updateSpot(buildSpotFormData({ ...VALID_SPOT_DATA, spotId: 'not-a-uuid' }))).toEqual({
      success: false,
      error: 'スポットIDの形が正しくありません',
    });
    expect(await updateSpot(updateForm())).toEqual({ success: true, data: { id: SPOT_ID } });
    expect(reportToSentry).not.toHaveBeenCalled();
    expect(consoleError).not.toHaveBeenCalled();
  });
});

describe('内部の文言がそのまま画面に出る 4 つの形は、決まった文言に替える (#88 の J6)', () => {
  it('画像の上げ先の発行の SDK の誤り: 文言を出さない', async () => {
    class CredentialsProviderError extends Error {
      readonly name = 'CredentialsProviderError';
    }
    mockGetSignedUrl.mockRejectedValue(new CredentialsProviderError('could not load credentials for internal.example'));
    const result = await getUploadUrls('test-passcode', [{ fileName: 'a.jpg', mimeType: 'image/jpeg' }]);
    expect(result).toEqual({ success: false, error: FIXED });
  });

  it('DB の接続の環境変数が無い (DbConfigError): 変数の名を出さない', async () => {
    repos.spot.insert = async () => {
      throw new DbConfigError('DB の接続の環境変数がありません: DB_HOST, DB_PASSWORD');
    };
    const result = await createSpot(buildSpotFormData(VALID_SPOT_DATA));
    expect(result).toEqual({ success: false, error: FIXED });
    expect(reportToSentry).toHaveBeenCalledWith('spot-create', expect.any(DbConfigError), { alertP2: true });
  });

  it('受けた JSON の字が壊れている (JSON.parse の SyntaxError): 送った字を出さない。Sentry には送るが alert=p2 は付けず、種類と別の数えの名と、外の者が起こせる側の枠で数える', async () => {
    const formData = buildSpotFormData(VALID_SPOT_DATA);
    formData.set('bestTime', '{not json "secret-input"');
    const result = await createSpot(formData);
    expect(result).toEqual({ success: false, error: FIXED });
    expect(reportToSentry).toHaveBeenCalledTimes(1);
    const [, sent] = reportToSentry.mock.calls[0];
    expect(sent).toBeInstanceOf(BrokenInputError);
    expect((sent as Error & { cause?: unknown }).cause).toBeInstanceOf(SyntaxError);
    expect(reportToSentry).toHaveBeenCalledWith('spot-create', expect.any(BrokenInputError), {
      alertP2: false,
      limitKey: 'spot-create:input',
      pool: 'external',
    });

    const updateFormData = updateForm();
    updateFormData.set('imageUrls', '[broken');
    expect(await updateSpot(updateFormData)).toEqual({ success: false, error: FIXED });
    expect(reportToSentry).toHaveBeenLastCalledWith('spot-update', expect.any(BrokenInputError), {
      alertP2: false,
      limitKey: 'spot-update:input',
      pool: 'external',
    });
  });

  it('入力でない所の SyntaxError は、入力の誤りに数えない (alert=p2 の種類のまま送る。文言は決まった文言)', async () => {
    const err = new SyntaxError('Unexpected token in stored JSON');
    repos.spot.insert = async () => {
      throw err;
    };
    expect(await createSpot(buildSpotFormData(VALID_SPOT_DATA))).toEqual({ success: false, error: FIXED });
    expect(reportToSentry).toHaveBeenCalledWith('spot-create', err, { alertP2: true });
  });

  it('エンジンの誤り (TypeError など): 文言を出さない', async () => {
    repos.spot.delete = async () => {
      throw new TypeError("Cannot read properties of undefined (reading 'internalField')");
    };
    const result = await deleteSpot(SPOT_ID, 'test-admin-password');
    expect(result).toEqual({ success: false, error: FIXED });

    repos.apiKey.findAllWithTodayUsage = async () => {
      throw new RangeError('Invalid time value');
    };
    expect(await listApiKeys('test-api-admin-passcode')).toEqual({ success: false, error: FIXED });
  });

  it('Error でない値が投げられたとき', async () => {
    repos.spot.update = async () => {
      throw 'raw string';
    };
    expect(await updateSpot(updateForm())).toEqual({ success: false, error: FIXED });
  });
});

describe('外部 API で保存の検査に通らない行を飛ばしたとき (#76)', () => {
  const KIND = 'api-v1-spots-invalid-rows';
  /** 作り物の id (UUID の形)。i 番目 */
  const uuid = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
  /** i 日目の作った日時 (外部 API は古い順に返す) */
  const day = (i: number) => new Date(Date.UTC(2026, 0, 1 + i)).toISOString().replace('.000Z', '+00:00');

  function apiRow(overrides: Partial<SpotListItem>): SpotListItem {
    return {
      id: uuid(0),
      title: '題',
      description: null,
      rating: 5,
      best_time: [10],
      lat: 35,
      lng: 139,
      audience_attributes: ['学生'],
      car_accessibility: 'allowed',
      images: [],
      created_at: day(0),
      updated_at: day(0),
      ...overrides,
    };
  }

  /** findAllForMap と同じく、新しい順に置く */
  function setRows(rows: SpotListItem[]) {
    repos.spot.mapItems = [...rows].sort((a, b) => b.created_at.localeCompare(a.created_at));
  }

  function callApi() {
    repos.apiKey.keysByHash.set(ApiKeyValue.hashOf(API_KEY), { id: 'key-id-1', appName: 'Test App', isActive: true });
    return getSpotsApi(new NextRequest('http://localhost:3000/api/v1/spots', { headers: { 'X-API-Key': API_KEY } }));
  }

  beforeEach(() => {
    // この種類を Sentry に送った日 (プロセスに 1 つ) を、テストごとに空にする
    delete (globalThis as Record<string, unknown>)[INVALID_STORED_SPOTS_SENT_DAY_KEY];
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('stdout に 1 行 (数・規則ごとの数・id) を出し、Sentry に種類を送る (alert=p2 なし・外の枠)。行の値と誤りの文言は出さない', async () => {
    const TITLE = '題の字の目印';
    const DESCRIPTION = '説明の字の目印';
    const AUDIENCE = '前の選択肢の目印';
    setRows([
      apiRow({ id: uuid(0), created_at: day(0) }),
      apiRow({ id: uuid(1), created_at: day(1), title: TITLE, best_time: [20] }), // R-SV-05
      apiRow({ id: uuid(2), created_at: day(2), description: DESCRIPTION, audience_attributes: [AUDIENCE] }), // R-SV-06
      apiRow({ id: uuid(3), created_at: day(3), lat: 95.123, best_time: [7] }), // R-SV-04 と R-SV-05
    ]);

    const response = await callApi();
    expect(response.status).toBe(200);
    expect((await response.json()).features).toHaveLength(1);

    expect(reportToSentry).toHaveBeenCalledTimes(1);
    expect(reportToSentry).toHaveBeenCalledWith(KIND, expect.any(Error), { alertP2: false, pool: 'external' });
    const sent = reportToSentry.mock.calls[0][1] as Error;
    expect(sent.name).toBe('InvalidStoredSpotError');
    expect(sent.cause).toBeUndefined();

    expect(consoleError).toHaveBeenCalledTimes(1);
    const line = consoleError.mock.calls[0].join(' ');
    expect(line).toBe(
      `[GET /api/v1/spots] 保存の検査に通らない行を飛ばした (${KIND}): 3 件 / 全 4 件。` +
        `規則: R-SV-04=1, R-SV-05=2, R-SV-06=1。id: ${uuid(1)}, ${uuid(2)}, ${uuid(3)}`,
    );
    for (const value of [TITLE, DESCRIPTION, AUDIENCE, '95.123', '不正な聴衆属性', 'おすすめ時間帯は', '緯度は']) {
      expect(line).not.toContain(value);
      expect(sent.message).not.toContain(value);
    }
  });

  it('id は UUID の形のものだけを 20 件まで出し、残りは数だけを出す', async () => {
    const bad = Array.from({ length: 22 }, (_, i) =>
      apiRow({ id: uuid(i + 1), created_at: day(i + 1), best_time: [7] }),
    );
    setRows([
      apiRow({ id: 'not-a-uuid-id', created_at: day(0), best_time: [7] }),
      ...bad,
      apiRow({ id: uuid(99), created_at: day(99) }),
    ]);

    expect((await callApi()).status).toBe(200);
    const line = consoleError.mock.calls[0].join(' ');
    expect(line).toContain('23 件 / 全 24 件。規則: R-SV-05=23。id: ');
    for (let i = 1; i <= 20; i++) expect(line).toContain(uuid(i));
    expect(line).not.toContain(uuid(21));
    expect(line).not.toContain(uuid(22));
    expect(line).not.toContain('not-a-uuid-id');
    expect(line).toMatch(/ ほか 3 件$/);
  });

  it('送る数の抑えで送らなかったときは、stdout の行にそう書く', async () => {
    reportToSentry.mockReturnValueOnce('interval');
    setRows([apiRow({ id: uuid(1), best_time: [7] })]);

    expect((await callApi()).status).toBe(200);
    expect(consoleError.mock.calls[0].join(' ')).toMatch(/id: \S+ \(Sentry へは送らない: 同じ種類の間隔の内\)$/);
  });

  it('Sentry に送るのは UTC の 1 日に 1 件まで。同じ日の 2 回目からは送らず、stdout の行にそう書く。日が変わるとまた送る (レビュー 1 回目の推奨 1)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    reportToSentry.mockReturnValue('send');
    setRows([apiRow({ id: uuid(1), best_time: [7] })]);

    vi.setSystemTime(new Date('2026-12-23T00:00:00Z'));
    expect((await callApi()).status).toBe(200);
    vi.setSystemTime(new Date('2026-12-23T23:59:59Z')); // 同じ UTC の日 (60 秒の間隔の外)
    expect((await callApi()).status).toBe(200);
    vi.setSystemTime(new Date('2026-12-24T00:00:00Z')); // 次の UTC の日
    expect((await callApi()).status).toBe(200);

    expect(reportToSentry).toHaveBeenCalledTimes(2);
    expect(reportToSentry).toHaveBeenNthCalledWith(1, KIND, expect.any(Error), { alertP2: false, pool: 'external' });
    expect(reportToSentry).toHaveBeenNthCalledWith(2, KIND, expect.any(Error), { alertP2: false, pool: 'external' });
    const lines = consoleError.mock.calls.map((call: unknown[]) => call.join(' '));
    expect(lines).toHaveLength(3); // stdout の 1 行は毎回出す
    expect(lines[0]).toMatch(/id: \S+$/);
    expect(lines[1]).toMatch(/id: \S+ \(Sentry へは送らない: この種類は 1 日 1 件\)$/);
    expect(lines[2]).toMatch(/id: \S+$/);
  });

  it('Sentry に送れなかった日 (送る数の抑えの内) は、同じ日にまた送る', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    reportToSentry.mockReturnValueOnce('interval').mockReturnValue('send');
    setRows([apiRow({ id: uuid(1), best_time: [7] })]);

    vi.setSystemTime(new Date('2026-12-23T00:00:00Z'));
    await callApi();
    vi.setSystemTime(new Date('2026-12-23T00:01:01Z'));
    await callApi();
    vi.setSystemTime(new Date('2026-12-23T00:02:02Z'));
    await callApi();

    expect(reportToSentry).toHaveBeenCalledTimes(2);
    const lines = consoleError.mock.calls.map((call: unknown[]) => call.join(' '));
    expect(lines[0]).toMatch(/\(Sentry へは送らない: 同じ種類の間隔の内\)$/);
    expect(lines[1]).toMatch(/id: \S+$/);
    expect(lines[2]).toMatch(/\(Sentry へは送らない: この種類は 1 日 1 件\)$/);
  });

  it('飛ばす行が無いときは、送らず、出さない', async () => {
    setRows([apiRow({ id: uuid(1), created_at: day(1) }), apiRow({ id: uuid(2), created_at: day(2) })]);

    expect((await callApi()).status).toBe(200);
    expect(reportToSentry).not.toHaveBeenCalled();
    expect(consoleError).not.toHaveBeenCalled();
  });

  it('検査でない誤り (配列でない時間帯) は、行を飛ばさずに api-v1-spots として送り、500', async () => {
    setRows([
      apiRow({ id: uuid(1), created_at: day(1) }),
      apiRow({ id: uuid(2), created_at: day(2), best_time: 5 as unknown as number[] }),
    ]);

    const response = await callApi();
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      error: { code: 'INTERNAL_ERROR', message: 'An internal error occurred.' },
    });
    expectReported('api-v1-spots', expect.any(TypeError), false, 'GET /api/v1/spots');
  });
});
