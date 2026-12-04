/**
 * 振る舞いテスト: health のエンドポイント (GET /api/health)
 *
 * 仕様根拠:
 *   - CICD.md の「コンテナのイメージ」の「health のエンドポイント」(HC-01 ~ HC-02)
 */
import { describe, it, expect, vi } from 'vitest';

// --- Mocks ---
// DB と外部の部品は、使われたら投げる。health はどちらにも触れないので、投げても答えが変わらないはず
const { createPool, createConnection, s3ClientConstructor } = vi.hoisted(() => ({
  createPool: vi.fn(() => {
    throw new Error('health must not create a DB pool');
  }),
  createConnection: vi.fn(() => {
    throw new Error('health must not connect to the DB');
  }),
  s3ClientConstructor: vi.fn(() => {
    throw new Error('health must not create an S3 client');
  }),
}));

vi.mock('mysql2/promise', () => ({
  default: { createPool, createConnection },
  createPool,
  createConnection,
}));

vi.mock('@aws-sdk/client-s3', () => ({
  S3Client: s3ClientConstructor,
  PutObjectCommand: vi.fn(),
}));

// client を作らない外への頼み (fetch) も、届かない網の形にする。待たずに投げる形も、呼ばれた数で HC-02 が落とす
// (PR #65 のレビュー 1 回目の推奨 2)
const fetchSpy = vi.fn(() =>
  Promise.reject(new TypeError('fetch failed: health must not reach outside'))
);
vi.stubGlobal('fetch', fetchSpy);

// 起動の時の設定が 1 つも無くても答える (DB の接続の 5 つ (#72) も無い)
for (const name of [
  'DB_HOST',
  'DB_PORT',
  'DB_USER',
  'DB_PASSWORD',
  'DB_NAME',
  'R2_ACCOUNT_ID',
  'R2_ACCESS_KEY_ID',
  'R2_SECRET_ACCESS_KEY',
  'R2_BUCKET_NAME',
  'PASSCODE',
  'ADMIN_PASSWORD',
  'API_ADMIN_PASSCODE',
]) {
  vi.stubEnv(name, '');
}

const { GET } = await import('@/app/api/health/route');

describe('GET /api/health', () => {
  it('HC-01: 200 と {"status":"ok"} を返し、キャッシュさせない', async () => {
    const response = GET();

    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(await response.json()).toEqual({ status: 'ok' });
  });

  it('HC-02: DB・外部のサービスと起動の時の設定に頼らずに答える', async () => {
    const response = GET();

    expect(response.status).toBe(200);
    expect(createPool).not.toHaveBeenCalled();
    expect(createConnection).not.toHaveBeenCalled();
    expect(s3ClientConstructor).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
