/**
 * 結合テスト: Server Action と route を、本物の MySQL につないで呼ぶ (#73 の受け入れ条件 3)。TEST_DB_* があるときだけ走る (testDb.ts)。
 *
 * 一覧 (/api/spots)・投稿・編集・削除・履歴・API キー (作成・一覧・切り替え)・外部 API (/api/v1/spots) を、
 * リポジトリの取り出し口の本物 (MySQL) で通す。R2 には繋がない (画像の URL は字として渡す)。
 */
import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest';
import { NextRequest } from 'next/server';
import type { RowDataPacket } from 'mysql2/promise';
import { hasTestDb, resetSchema } from './testDb';
import { buildSpotFormData, VALID_SPOT_DATA } from '../../helpers/formDataHelper';
import { initialFormValues } from '@/lib/spotFormClose';
import type { Spot } from '@/types/spot';

vi.stubEnv('PASSCODE', 'test-passcode');
vi.stubEnv('ADMIN_PASSWORD', 'test-admin-password');
vi.stubEnv('API_ADMIN_PASSCODE', 'test-api-admin-passcode');
vi.stubEnv('NEXT_PUBLIC_R2_PUBLIC_URL', 'https://r2.example.com');

const { createSpot, updateSpot, deleteSpot } = await import('@/app/actions/spot');
const { createApiKey, listApiKeys, toggleApiKey } = await import('@/app/actions/api-keys');
const mapRoute = await import('@/app/api/spots/route');
const apiRoute = await import('@/app/api/v1/spots/route');
const { getPool } = await import('@/infrastructure/db/pool');

async function rows<T extends RowDataPacket>(sql: string): Promise<T[]> {
  const [r] = await getPool().query<T[]>(sql);
  return r;
}

describe.skipIf(!hasTestDb)('Server Action と route (結合、MySQL)', () => {
  beforeEach(async () => {
    await resetSchema();
  });

  afterAll(async () => {
    if (hasTestDb) await getPool().end();
  });

  it('投稿 → 地図の一覧 → 編集 → 削除 → もう一度の削除は拒む。履歴は INSERT・UPDATE・DELETE の 3 行', async () => {
    const created = await createSpot(
      buildSpotFormData({
        ...VALID_SPOT_DATA,
        imageUrls: ['https://r2.example.com/spots/1764400000000-a.jpg'],
      }),
    );
    expect(created.success).toBe(true);
    const id = created.data!.id;

    const listed = await (await mapRoute.GET()).json();
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({
      id,
      title: 'テスト演説スポット',
      best_time: [8, 10, 14],
      audience_attributes: ['主婦', '学生', 'ファミリー'],
    });

    const updated = await updateSpot(
      buildSpotFormData({
        ...VALID_SPOT_DATA,
        spotId: id,
        title: '更新後',
        existingImages: ['https://r2.example.com/spots/1764400000000-a.jpg'],
        imageUrls: ['https://r2.example.com/spots/1764400000001-b.jpg'],
      }),
    );
    expect(updated).toEqual({ success: true, data: { id } });
    const afterUpdate = await (await mapRoute.GET()).json();
    expect(afterUpdate[0].title).toBe('更新後');
    expect(afterUpdate[0].images).toHaveLength(2);

    expect(await deleteSpot(id, 'wrong')).toMatchObject({ success: false });
    expect(await deleteSpot(id, 'test-admin-password')).toEqual({ success: true });
    expect(await (await mapRoute.GET()).json()).toEqual([]);
    // もう消した id は、見つからないとして拒む。DB は変わらない (UC-DS-E02。#107)
    expect(await deleteSpot(id, 'test-admin-password')).toEqual({
      success: false,
      error: '指定されたスポットが見つかりません',
    });

    const history = await rows<RowDataPacket>('SELECT operation FROM spot_history ORDER BY created_at, operation');
    expect(history.map((r) => r.operation).sort()).toEqual(['DELETE', 'INSERT', 'UPDATE']);
  });

  it('編集の途中で削除されたスポットの編集は、保存できなかったことを返して拒む。DB は変わらず、想定外の誤りとして出さない (UC-US-E02。#121)', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      // 開いたままの画面は、消されたスポットの画像を今ある画像として送る (行が無いことを、画像の照らしより先に見る。#123 のレビュー 1 回目の推奨 2)
      const image = 'https://r2.example.com/spots/1764400000000-a.jpg';
      const created = await createSpot(buildSpotFormData({ ...VALID_SPOT_DATA, imageUrls: [image] }));
      const id = created.data!.id;
      expect(await deleteSpot(id, 'test-admin-password')).toEqual({ success: true });

      const updated = await updateSpot(
        buildSpotFormData({ ...VALID_SPOT_DATA, spotId: id, title: '更新後', existingImages: [image] }),
      );

      expect(updated).toEqual({ success: false, error: 'このスポットは削除されたため、保存できませんでした' });
      expect(await rows<RowDataPacket>('SELECT id FROM spots')).toHaveLength(0);
      const history = await rows<RowDataPacket>('SELECT operation FROM spot_history');
      expect(history.map((r) => r.operation).sort()).toEqual(['DELETE', 'INSERT']);
      expect(consoleError).not.toHaveBeenCalled();
    } finally {
      consoleError.mockRestore();
    }
  });

  it('ほかの人が画像を外した後に、開いたままの古い画面で保存すると拒む。DB は変わらず、想定外の誤りとして出さない。一覧を読み直して開き直すと保存できる (UC-US-E05。#123)', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const a = 'https://r2.example.com/spots/1764400000000-a.jpg';
      const b = 'https://r2.example.com/spots/1764400000001-b.jpg';
      const created = await createSpot(buildSpotFormData({ ...VALID_SPOT_DATA, imageUrls: [a, b] }));
      const id = created.data!.id;

      // 1 人目が b を外して保存する
      expect(
        await updateSpot(buildSpotFormData({ ...VALID_SPOT_DATA, spotId: id, title: '1 人目', existingImages: [a] })),
      ).toEqual({
        success: true,
        data: { id },
      });
      // 2 人目は、b が外される前に開いた画面のまま保存する
      const stale = await updateSpot(
        buildSpotFormData({ ...VALID_SPOT_DATA, spotId: id, title: '2 人目', existingImages: [a, b] }),
      );

      expect(stale).toEqual({
        success: false,
        error: 'ほかの人がこのスポットの画像を変えたため、保存できませんでした。閉じて、開き直してください。',
      });
      const listed = await (await mapRoute.GET()).json();
      expect(listed[0]).toMatchObject({ title: '1 人目', images: [a] });
      const history = await rows<RowDataPacket>('SELECT operation FROM spot_history');
      expect(history.map((r) => r.operation).sort()).toEqual(['INSERT', 'UPDATE']);
      expect(consoleError).not.toHaveBeenCalled();

      // 文言のとおり閉じて開き直す: 地図の頁は、編集の画面を閉じると一覧を読み直し (MapView.tsx)、詳しい表示と編集の画面は
      // その一覧の行で開く。編集の画面の初めの値 (initialFormValues) の画像を今ある画像として送ると、保存できる (#123 のレビュー 1 回目の必須 1)
      const reopened = initialFormValues(listed.find((s: Spot) => s.id === id));
      expect(reopened.images).toEqual([a]);
      expect(
        await updateSpot(
          buildSpotFormData({ ...VALID_SPOT_DATA, spotId: id, title: '2 人目', existingImages: [...reopened.images] }),
        ),
      ).toEqual({
        success: true,
        data: { id },
      });
      expect((await (await mapRoute.GET()).json())[0]).toMatchObject({ title: '2 人目', images: [a] });
    } finally {
      consoleError.mockRestore();
    }
  });

  it('画像の公開の URL の下に無い画像は、DB に届かずに拒まれる (R-SV-09)', async () => {
    const result = await createSpot(
      buildSpotFormData({ ...VALID_SPOT_DATA, imageUrls: ['https://images.example.org/x.jpg'] }),
    );

    expect(result).toEqual({ success: false, error: '画像の URL が正しくありません' });
    expect(await rows<RowDataPacket>('SELECT id FROM spots')).toHaveLength(0);
    expect(await rows<RowDataPacket>('SELECT id FROM spot_history')).toHaveLength(0);
  });

  it('API キーを作り、一覧で見て、外部 API で使い、切り替える', async () => {
    await createSpot(buildSpotFormData(VALID_SPOT_DATA));
    const created = await createApiKey('外のアプリ', 'test-api-admin-passcode');
    expect(created.success).toBe(true);
    const rawKey = created.data!.api_key;

    const ok = await apiRoute.GET(
      new NextRequest('http://localhost/api/v1/spots', {
        headers: { 'X-API-Key': rawKey, 'X-Forwarded-For': '203.0.113.7, 10.0.0.1' },
      }),
    );
    expect(ok.status).toBe(200);
    const body = await ok.json();
    expect(body.type).toBe('FeatureCollection');
    expect(body.features).toHaveLength(1);
    expect(body.features[0].properties.created_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?\+00:00$/);

    const logs = await rows<RowDataPacket>('SELECT response_status, ip_address FROM api_access_logs');
    expect(logs).toEqual([expect.objectContaining({ response_status: 200, ip_address: '203.0.113.7' })]);

    const listed = await listApiKeys('test-api-admin-passcode');
    expect(listed.data).toHaveLength(1);
    expect(listed.data![0]).toMatchObject({ app_name: '外のアプリ', is_active: true, today_access_count: 1 });

    expect(await toggleApiKey(listed.data![0].id, false, 'test-api-admin-passcode')).toEqual({ success: true });
    const disabled = await apiRoute.GET(
      new NextRequest('http://localhost/api/v1/spots', { headers: { 'X-API-Key': rawKey } }),
    );
    expect(disabled.status).toBe(403);

    const unknown = await apiRoute.GET(
      new NextRequest('http://localhost/api/v1/spots', { headers: { 'X-API-Key': 'mssb_unknown' } }),
    );
    expect(unknown.status).toBe(401);
  });

  it('外部 API: 保存の検査に通らない行は飛ばし、ほかの行を古い順に 200 で返す。地図の一覧は全部の行のまま (UC-GA-02。#76)', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

    const older = await createSpot(buildSpotFormData(VALID_SPOT_DATA));
    await sleep(5);
    // 投稿と編集では入らない値 (前からの行や、選択肢を変えた後の行の形)。DB の CHECK はこれらの値を守らないので、SQL で直に入れる
    const invalid = [
      { id: '00000000-0000-4000-8000-000000000001', bestTime: [10], audience: ['主婦', '前の選択肢'], lat: 35 }, // R-SV-06
      { id: '00000000-0000-4000-8000-000000000002', bestTime: [7, 10], audience: ['学生'], lat: 35 }, // R-SV-05
      { id: '00000000-0000-4000-8000-000000000003', bestTime: [10], audience: ['学生'], lat: 95 }, // R-SV-04
    ];
    for (const spot of invalid) {
      await getPool().query(
        'INSERT INTO spots (id, title, rating, best_time, lat, lng, audience_attributes, car_accessibility) VALUES (?, ?, 5, ?, ?, 139, ?, ?)',
        [spot.id, '前からの行', JSON.stringify(spot.bestTime), spot.lat, JSON.stringify(spot.audience), 'allowed'],
      );
      await sleep(5);
    }
    const newer = await createSpot(buildSpotFormData({ ...VALID_SPOT_DATA, title: '新しい行' }));
    expect(older.success && newer.success).toBe(true);

    const created = await createApiKey('外のアプリ', 'test-api-admin-passcode');
    const response = await apiRoute.GET(
      new NextRequest('http://localhost/api/v1/spots', {
        headers: { 'X-API-Key': created.data!.api_key },
      }),
    );
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.features.map((f: { properties: { id: string } }) => f.properties.id)).toEqual([
      older.data!.id,
      newer.data!.id,
    ]);
    expect(body.metadata.total_count).toBe(2);
    expect(body.features[0].properties).toMatchObject({
      best_time: [8, 10, 14],
      audience_attributes: ['主婦', '学生', 'ファミリー'],
    });

    const logs = await rows<RowDataPacket>('SELECT response_status FROM api_access_logs');
    expect(logs).toEqual([expect.objectContaining({ response_status: 200 })]);

    const lines = consoleError.mock.calls
      .map((call) => call.join(' '))
      .filter((line) => line.includes('api-v1-spots-invalid-rows'));
    expect(lines).toEqual([
      '[GET /api/v1/spots] 保存の検査に通らない行を飛ばした (api-v1-spots-invalid-rows): 3 件 / 全 5 件。' +
        `規則: R-SV-04=1, R-SV-05=1, R-SV-06=1。id: ${invalid.map((spot) => spot.id).join(', ')}`,
    ]);

    // 地図の一覧 (鍵なし) は、今までどおり検査を通さずに全部の行を返す
    expect(await (await mapRoute.GET()).json()).toHaveLength(5);
    consoleError.mockRestore();
  });

  it('1 日の上限 (10 回) を超えると 429 で、超えた分も 429 として記録する', async () => {
    const created = await createApiKey('上限', 'test-api-admin-passcode');
    const headers = { 'X-API-Key': created.data!.api_key };
    for (let i = 0; i < 10; i++) {
      expect((await apiRoute.GET(new NextRequest('http://localhost/api/v1/spots', { headers }))).status).toBe(200);
    }
    expect((await apiRoute.GET(new NextRequest('http://localhost/api/v1/spots', { headers }))).status).toBe(429);
    const counts = await rows<RowDataPacket>(
      'SELECT response_status AS s, COUNT(*) AS n FROM api_access_logs GROUP BY response_status ORDER BY s',
    );
    expect(counts.map((r) => [r.s, Number(r.n)])).toEqual([
      [200, 10],
      [429, 1],
    ]);
  });
});
