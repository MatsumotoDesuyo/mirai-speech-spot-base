/**
 * 振る舞いテスト: ApiKey Management
 *
 * 仕様根拠:
 *   - Rule: Authentication (R-AU-05)
 *   - Model: ApiKey (キー生成ルール、不変条件)
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { repos, resetRepositories } from '../../helpers/inMemoryRepositories';

// --- Mocks ---
// リポジトリの取り出し口を、メモリの上の偽物に差し替える (DB の道具によらない)
vi.mock('@/infrastructure/repositories', async () =>
  (await import('../../helpers/inMemoryRepositories')).repositoriesModuleMock());

vi.stubEnv('API_ADMIN_PASSCODE', 'test-api-admin-passcode');

const { createApiKey, listApiKeys, toggleApiKey } = await import('@/app/actions/api-keys');

describe('ApiKey Management', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetRepositories();
  });

  // ===========================================
  // createApiKey
  // ===========================================

  describe('createApiKey', () => {
    it('R-AU-05: 正しいパスコードでAPIキーが作成される', async () => {
      const result = await createApiKey('Test App', 'test-api-admin-passcode');

      expect(result.success).toBe(true);
      expect(result.data?.api_key).toBeDefined();
      expect(result.data?.prefix).toBeDefined();
      expect(repos.apiKey.inserted).toHaveLength(1);
      expect(repos.apiKey.inserted[0].appName).toBe('Test App');
    });

    it('APIキーはmssb_プレフィックスを持つ', async () => {
      const result = await createApiKey('Test App', 'test-api-admin-passcode');

      expect(result.data?.api_key).toMatch(/^mssb_/);
    });

    it('APIキーは mssb_ + 64文字のhexで構成される', async () => {
      const result = await createApiKey('Test App', 'test-api-admin-passcode');

      // mssb_ (5文字) + 64文字hex = 69文字
      expect(result.data?.api_key).toHaveLength(69);
      expect(result.data?.api_key).toMatch(/^mssb_[0-9a-f]{64}$/);
    });

    it('prefixはキーの先頭13文字である', async () => {
      const result = await createApiKey('Test App', 'test-api-admin-passcode');

      expect(result.data?.prefix).toHaveLength(13);
      expect(result.data?.api_key?.startsWith(result.data?.prefix ?? '')).toBe(true);
      expect(repos.apiKey.inserted[0].keyPrefix).toBe(result.data?.prefix);
    });

    it('keyHashはSHA-256で保存される', async () => {
      await createApiKey('Test App', 'test-api-admin-passcode');

      const insertCall = repos.apiKey.inserted[0];
      // SHA-256 hex は 64文字
      expect(insertCall.keyHash).toHaveLength(64);
      expect(insertCall.keyHash).toMatch(/^[0-9a-f]{64}$/);
    });

    it('R-AU-05: パスコードが不正な場合は拒否される', async () => {
      const result = await createApiKey('Test App', 'wrong-passcode');

      expect(result.success).toBe(false);
      expect(result.error).toContain('パスコード');
      expect(repos.apiKey.inserted).toHaveLength(0);
    });

    it('アプリ名が空の場合は拒否される', async () => {
      const result = await createApiKey('', 'test-api-admin-passcode');

      expect(result.success).toBe(false);
      expect(repos.apiKey.inserted).toHaveLength(0);
    });

    it('アプリ名が空白のみの場合は拒否される', async () => {
      const result = await createApiKey('   ', 'test-api-admin-passcode');

      expect(result.success).toBe(false);
      expect(repos.apiKey.inserted).toHaveLength(0);
    });
  });

  // ===========================================
  // listApiKeys
  // ===========================================

  describe('listApiKeys', () => {
    it('R-AU-05: 正しいパスコードでAPIキー一覧が取得できる', async () => {
      repos.apiKey.keysWithUsage = [
        {
          id: 'key-1',
          appName: 'App 1',
          keyHash: 'hash1',
          keyPrefix: 'mssb_12345678',
          isActive: true,
          createdAt: '2026-01-01T00:00:00Z',
          updatedAt: '2026-01-01T00:00:00Z',
          todayAccessCount: 3,
        },
      ];

      const result = await listApiKeys('test-api-admin-passcode');

      expect(result.success).toBe(true);
      expect(result.data).toHaveLength(1);
      expect(result.data?.[0].app_name).toBe('App 1');
      expect(result.data?.[0].today_access_count).toBe(3);
    });

    it('R-AU-05: パスコードが不正な場合は拒否される', async () => {
      const result = await listApiKeys('wrong-passcode');

      expect(result.success).toBe(false);
      expect(result.error).toContain('パスコード');
    });
  });

  // ===========================================
  // toggleApiKey
  // ===========================================

  describe('toggleApiKey', () => {
    it('R-AU-05: 正しいパスコードでAPIキーを無効化できる', async () => {
      const result = await toggleApiKey('key-id', false, 'test-api-admin-passcode');

      expect(result.success).toBe(true);
      expect(repos.apiKey.statusUpdates).toEqual([{ keyId: 'key-id', isActive: false }]);
    });

    it('R-AU-05: 正しいパスコードでAPIキーを有効化できる', async () => {
      const result = await toggleApiKey('key-id', true, 'test-api-admin-passcode');

      expect(result.success).toBe(true);
      expect(repos.apiKey.statusUpdates).toEqual([{ keyId: 'key-id', isActive: true }]);
    });

    it('R-AU-05: パスコードが不正な場合は拒否される', async () => {
      const result = await toggleApiKey('key-id', false, 'wrong-passcode');

      expect(result.success).toBe(false);
      expect(result.error).toContain('パスコード');
      expect(repos.apiKey.statusUpdates).toHaveLength(0);
    });

    it('データベースエラーの場合はエラーが返される', async () => {
      repos.apiKey.failing = true;

      const result = await toggleApiKey('key-id', false, 'test-api-admin-passcode');

      expect(result.success).toBe(false);
    });
  });
});
