/**
 * 振る舞いテスト: API キーの管理の画面 (/admin/api-keys) の、認証・発行・切り替え・コピーの流れ (#10)
 *
 * 仕様根拠:
 *   - ExternalApi の「APIキー管理」(特に「失敗の知らせ」)
 *   - PR #152 のレビュー 1 回目の推奨 1: 発行・切り替えはできて、一覧の読み直しだけが失敗したときは、
 *     発行したキーを残し、発行・切り替えの失敗と読み分けられる文言を出す
 *
 * 流れ (src/lib/apiKeyAdmin.ts) は React に頼らない。Server Action・クリップボード・問いは偽物にし、画面の状態は、
 * 流れが渡した変わる所を頁と同じ形で重ねたものを見る。状態の移りも全部残し、途中で出てはいけない印を見られるようにする。
 * 頁の配線 (押す所が流れを呼ぶこと、状態が画面に出ること) は、本物のブラウザで確かめた (PR #152 の本文)。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  COPIED_MARK_MS,
  createApiKeyAdmin,
  INITIAL_API_KEY_ADMIN_VIEW,
  LIST_FAILED_MESSAGE,
  UNEXPECTED_ERROR_MESSAGE,
  type ApiKeyAdmin,
  type ApiKeyAdminDeps,
  type ApiKeyAdminView,
} from '@/lib/apiKeyAdmin';
import type { ApiKeyWithUsage } from '@/types/spot';

const PASSCODE = 'made-up-passcode';
const NEW_KEY = 'mssb_made-up-key-for-test';
/** 通信が切れたときに、Server Action の呼び出しが投げる誤り */
const offline = () => new TypeError('Failed to fetch');

const row = (overrides: Partial<ApiKeyWithUsage> = {}): ApiKeyWithUsage => ({
  id: 'k1',
  app_name: '作り物のアプリ',
  api_key_hash: 'made-up-hash',
  api_key_prefix: 'mssb_madeup00',
  is_active: true,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
  today_access_count: 0,
  ...overrides,
});

let createApiKey: ReturnType<typeof vi.fn<ApiKeyAdminDeps['createApiKey']>>;
let listApiKeys: ReturnType<typeof vi.fn<ApiKeyAdminDeps['listApiKeys']>>;
let toggleApiKey: ReturnType<typeof vi.fn<ApiKeyAdminDeps['toggleApiKey']>>;
let writeText: ReturnType<typeof vi.fn<ApiKeyAdminDeps['writeText']>>;
let confirm: ReturnType<typeof vi.fn<ApiKeyAdminDeps['confirm']>>;
let admin: ApiKeyAdmin;
/** 画面の状態の移り (最後が今) */
let views: ApiKeyAdminView[];
const view = () => views[views.length - 1];

/** 認証を済ませ、キーが 1 つ並んだ画面から始める */
function startLoggedIn() {
  views = [{ ...INITIAL_API_KEY_ADMIN_VIEW, isAuthenticated: true, keys: [row()], appName: '新しいアプリ' }];
}

describe('API キーの管理の画面の流れ', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    createApiKey = vi.fn<ApiKeyAdminDeps['createApiKey']>();
    listApiKeys = vi.fn<ApiKeyAdminDeps['listApiKeys']>();
    toggleApiKey = vi.fn<ApiKeyAdminDeps['toggleApiKey']>();
    writeText = vi.fn<ApiKeyAdminDeps['writeText']>();
    confirm = vi.fn<ApiKeyAdminDeps['confirm']>(() => true);
    views = [INITIAL_API_KEY_ADMIN_VIEW];
    admin = createApiKeyAdmin({
      createApiKey,
      listApiKeys,
      toggleApiKey,
      writeText,
      confirm,
      update: (patch) => views.push({ ...view(), ...patch }),
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe('認証', () => {
    it('通れば、中に入って一覧を出す', async () => {
      listApiKeys.mockResolvedValueOnce({ success: true, data: [row()] });
      await admin.login(PASSCODE);
      expect(listApiKeys).toHaveBeenCalledWith(PASSCODE);
      expect(view()).toMatchObject({ isAuthenticated: true, keys: [row()], error: null });
    });

    it('誤りが返ってきたら (合言葉の違いなど)、その文言を出し、中に入らない', async () => {
      listApiKeys.mockResolvedValueOnce({ success: false, error: '返ってきた文言' });
      await admin.login(PASSCODE);
      expect(view()).toMatchObject({ isAuthenticated: false, error: '返ってきた文言' });
    });

    it('通信が切れたら、知らせを出し、中に入らない', async () => {
      listApiKeys.mockRejectedValueOnce(offline());
      await admin.login(PASSCODE);
      expect(view()).toMatchObject({ isAuthenticated: false, error: UNEXPECTED_ERROR_MESSAGE });
    });

    it('二度押しの 1 回目が切れて 2 回目が通ったら、1 回目の知らせを中の画面に残さない', async () => {
      const first = Promise.withResolvers<never>();
      const second = Promise.withResolvers<{ success: true; data: ApiKeyWithUsage[] }>();
      listApiKeys.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
      const presses = [admin.login(PASSCODE), admin.login(PASSCODE)];
      first.reject(offline());
      await presses[0];
      expect(view().error).toBe(UNEXPECTED_ERROR_MESSAGE);
      second.resolve({ success: true, data: [row()] });
      await presses[1];
      expect(view()).toMatchObject({ isAuthenticated: true, error: null });
    });
  });

  describe('発行', () => {
    beforeEach(startLoggedIn);

    it('できたら、新しいキーを見せ、アプリ名の欄を空にし、一覧を読み直す。その間はボタンを押せない', async () => {
      createApiKey.mockResolvedValueOnce({ success: true, data: { api_key: NEW_KEY, prefix: 'mssb_made' } });
      listApiKeys.mockResolvedValueOnce({ success: true, data: [row(), row({ id: 'k2' })] });
      const done = admin.create('新しいアプリ', PASSCODE);
      expect(view().isCreating).toBe(true);
      await done;
      expect(createApiKey).toHaveBeenCalledWith('新しいアプリ', PASSCODE);
      expect(view()).toMatchObject({
        newApiKey: NEW_KEY,
        appName: '',
        isCreating: false,
        isLoading: false,
        error: null,
      });
      expect(view().keys).toHaveLength(2);
    });

    it('誤りが返ってきたら、その文言を出し、ボタンを戻す。アプリ名は残す', async () => {
      createApiKey.mockResolvedValueOnce({ success: false, error: '返ってきた文言' });
      await admin.create('新しいアプリ', PASSCODE);
      expect(view()).toMatchObject({ error: '返ってきた文言', isCreating: false, appName: '新しいアプリ' });
      expect(listApiKeys).not.toHaveBeenCalled();
    });

    it('発行の通信が切れたら、知らせを出し、ボタンを戻す。アプリ名は残す', async () => {
      createApiKey.mockRejectedValueOnce(offline());
      await admin.create('新しいアプリ', PASSCODE);
      expect(view()).toMatchObject({
        error: UNEXPECTED_ERROR_MESSAGE,
        newApiKey: null,
        isCreating: false,
        appName: '新しいアプリ',
      });
    });

    it('できて、一覧の読み直しだけ通信が切れたら、発行したキーと前の一覧を残し、一覧の失敗だと知らせ、ボタンを戻す', async () => {
      createApiKey.mockResolvedValueOnce({ success: true, data: { api_key: NEW_KEY, prefix: 'mssb_made' } });
      listApiKeys.mockRejectedValueOnce(offline());
      await admin.create('新しいアプリ', PASSCODE);
      expect(view()).toMatchObject({
        newApiKey: NEW_KEY,
        keys: [row()],
        error: LIST_FAILED_MESSAGE,
        isLoading: false,
        isCreating: false,
      });
    });

    it('できて、一覧の読み直しが誤りを返したら、その文言を出し、発行したキーと前の一覧を残す。答えを待つ間はボタンを押せない', async () => {
      createApiKey.mockResolvedValueOnce({ success: true, data: { api_key: NEW_KEY, prefix: 'mssb_made' } });
      const list = Promise.withResolvers<{ success: false; error: string }>();
      listApiKeys.mockReturnValueOnce(list.promise);
      const done = admin.create('新しいアプリ', PASSCODE);
      await vi.advanceTimersByTimeAsync(0); // 発行の答えを受けて、読み直しの答えを待つ所まで進める
      expect(listApiKeys).toHaveBeenCalledWith(PASSCODE);
      expect(view()).toMatchObject({ newApiKey: NEW_KEY, isCreating: true, isLoading: true, error: null });
      list.resolve({ success: false, error: '返ってきた文言' });
      await done;
      expect(view()).toMatchObject({
        newApiKey: NEW_KEY,
        keys: [row()],
        error: '返ってきた文言',
        isLoading: false,
        isCreating: false,
      });
    });

    it('押したら、前の知らせと、前に発行したキーの枠を消す (次の発行に失敗したときに、前のキーと取り違えない)', async () => {
      views = [{ ...view(), newApiKey: NEW_KEY, error: LIST_FAILED_MESSAGE }];
      createApiKey.mockRejectedValueOnce(offline());
      const done = admin.create('別のアプリ', PASSCODE);
      expect(view()).toMatchObject({ newApiKey: null, error: null });
      await done;
      expect(view()).toMatchObject({ newApiKey: null, error: UNEXPECTED_ERROR_MESSAGE });
    });
  });

  describe('有効・無効の切り替え', () => {
    beforeEach(startLoggedIn);

    it('問いに「はい」なら、前の知らせを消し、逆の向きに切り替え、一覧を読み直す', async () => {
      views = [{ ...view(), error: '前の知らせ' }];
      toggleApiKey.mockResolvedValueOnce({ success: true });
      listApiKeys.mockResolvedValueOnce({ success: true, data: [row({ is_active: false })] });
      await admin.toggle('k1', true, PASSCODE);
      expect(confirm).toHaveBeenCalledWith('このAPIキーを無効化しますか？');
      expect(toggleApiKey).toHaveBeenCalledWith('k1', false, PASSCODE);
      expect(view()).toMatchObject({ keys: [row({ is_active: false })], isLoading: false, error: null });
    });

    it('問いに「いいえ」なら、何もしない', async () => {
      confirm.mockReturnValueOnce(false);
      await admin.toggle('k1', false, PASSCODE);
      expect(confirm).toHaveBeenCalledWith('このAPIキーを有効化しますか？');
      expect(toggleApiKey).not.toHaveBeenCalled();
      expect(views).toHaveLength(1);
    });

    it('誤りが返ってきたら、その文言を出す', async () => {
      toggleApiKey.mockResolvedValueOnce({ success: false, error: '返ってきた文言' });
      await admin.toggle('k1', true, PASSCODE);
      expect(view()).toMatchObject({ error: '返ってきた文言', keys: [row()] });
    });

    it('切り替えの通信が切れたら、知らせを出し、一覧は残す', async () => {
      toggleApiKey.mockRejectedValueOnce(offline());
      await admin.toggle('k1', true, PASSCODE);
      expect(view()).toMatchObject({ error: UNEXPECTED_ERROR_MESSAGE, keys: [row()], isLoading: false });
    });

    it('できて、一覧の読み直しだけ通信が切れたら、前の一覧を残し、一覧の失敗だと知らせる', async () => {
      toggleApiKey.mockResolvedValueOnce({ success: true });
      listApiKeys.mockRejectedValueOnce(offline());
      await admin.toggle('k1', true, PASSCODE);
      expect(view()).toMatchObject({ error: LIST_FAILED_MESSAGE, keys: [row()], isLoading: false });
    });

    it('できて、一覧の読み直しが誤りを返したら、答えを待ってからその文言を出し、前に発行したキーと前の一覧を残す', async () => {
      views = [{ ...view(), newApiKey: NEW_KEY }];
      toggleApiKey.mockResolvedValueOnce({ success: true });
      const list = Promise.withResolvers<{ success: false; error: string }>();
      listApiKeys.mockReturnValueOnce(list.promise);
      let finished = false;
      const done = admin.toggle('k1', true, PASSCODE).then(() => {
        finished = true;
      });
      await vi.advanceTimersByTimeAsync(0); // 切り替えの答えを受けて、読み直しの答えを待つ所まで進める
      expect(listApiKeys).toHaveBeenCalledWith(PASSCODE);
      expect(view()).toMatchObject({ isLoading: true, error: null });
      expect(finished).toBe(false);
      list.resolve({ success: false, error: '返ってきた文言' });
      await done;
      expect(view()).toMatchObject({
        newApiKey: NEW_KEY,
        keys: [row()],
        error: '返ってきた文言',
        isLoading: false,
      });
    });
  });

  describe('新しいキーのコピー', () => {
    beforeEach(() => {
      views = [{ ...INITIAL_API_KEY_ADMIN_VIEW, isAuthenticated: true, newApiKey: NEW_KEY, error: '前の知らせ' }];
    });

    it('書けたら、できた印をしばらく出し、前の知らせを消す', async () => {
      writeText.mockResolvedValueOnce(undefined);
      await admin.copy(NEW_KEY);
      expect(writeText).toHaveBeenCalledWith(NEW_KEY);
      expect(view()).toMatchObject({ copied: true, error: null });
      vi.advanceTimersByTime(COPIED_MARK_MS - 1);
      expect(view().copied).toBe(true);
      vi.advanceTimersByTime(1);
      expect(view().copied).toBe(false);
    });

    it.each([
      ['書くのを断られた', () => Promise.reject(new Error('NotAllowedError'))],
      [
        'クリップボードの無い頁',
        () => {
          throw new TypeError("Cannot read properties of undefined (reading 'writeText')");
        },
      ],
    ])('%s: 知らせを出し、できた印は一度も出さない。キーは見せたまま', async (_, fail) => {
      writeText.mockImplementationOnce(fail);
      await admin.copy(NEW_KEY);
      vi.runAllTimers();
      expect(view()).toMatchObject({ error: UNEXPECTED_ERROR_MESSAGE, newApiKey: NEW_KEY });
      expect(views.some((v) => v.copied)).toBe(false);
    });
  });
});
