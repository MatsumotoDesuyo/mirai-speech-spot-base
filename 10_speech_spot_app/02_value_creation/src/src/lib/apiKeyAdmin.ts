/**
 * API キーの管理の画面 (src/app/admin/api-keys/page.tsx) の、認証・発行・有効と無効の切り替え・コピーの流れ (#10)。
 * React に頼らない形にして、テストで留める。仕様は 01_design/01_behaviors/ExternalApi.md の「APIキー管理」。
 *
 * - 状態は画面が持つ。流れは、変える所だけを update で渡す (流れは中に状態を持たないので、描くたびに作ってよい)。
 * - Server Action は、想定した誤りを返り値 (success: false) で返す。返り値が届かずに投げられる誤り (通信が切れた・応答が 500 など) と、
 *   クリップボードに書けない誤りも、ここで受けて画面に出し、待ちの印を戻す。どの流れも投げないので、画面は void で呼べる。
 * - 発行・切り替えの後の一覧の読み直しの失敗は、発行・切り替えそのものの失敗と読み分けられるよう、別の文言にする
 *   (できたのに失敗と読んで続けて発行を押すと、1 度しか見えないキーが消えるため。PR #152 のレビュー 1 回目の推奨 1)。
 */
import type { ApiKeyWithUsage, ApiResponse } from '@/types/spot';

/** 画面の状態 (合言葉の欄は、流れが変えないので画面が別に持つ) */
export interface ApiKeyAdminView {
  isAuthenticated: boolean;
  /** 発行の欄のアプリ名 */
  appName: string;
  isCreating: boolean;
  /** 発行したばかりのキー (この時しか見られない) */
  newApiKey: string | null;
  /** 新しいキーをコピーできた印 */
  copied: boolean;
  keys: ApiKeyWithUsage[];
  isLoading: boolean;
  error: string | null;
}

export const INITIAL_API_KEY_ADMIN_VIEW: ApiKeyAdminView = {
  isAuthenticated: false,
  appName: '',
  isCreating: false,
  newApiKey: null,
  copied: false,
  keys: [],
  isLoading: false,
  error: null,
};

export interface ApiKeyAdminDeps {
  createApiKey: (appName: string, passcode: string) => Promise<ApiResponse<{ api_key: string; prefix: string }>>;
  listApiKeys: (passcode: string) => Promise<ApiResponse<ApiKeyWithUsage[]>>;
  toggleApiKey: (keyId: string, isActive: boolean, passcode: string) => Promise<ApiResponse>;
  /** クリップボードに書く (書けなければ reject か、その場で投げる) */
  writeText: (text: string) => Promise<void>;
  /** 切り替える前の問い */
  confirm: (message: string) => boolean;
  /** 画面の状態の、変える所だけを渡す */
  update: (patch: Partial<ApiKeyAdminView>) => void;
}

export interface ApiKeyAdmin {
  login(passcode: string): Promise<void>;
  create(appName: string, passcode: string): Promise<void>;
  toggle(keyId: string, currentActive: boolean, passcode: string): Promise<void>;
  copy(text: string): Promise<void>;
}

/** 投げられた誤りのときの文言。同じ画面がサーバーの想定外の誤りのときに出すものと、削除の画面 (/admin) と同じ */
export const UNEXPECTED_ERROR_MESSAGE = '予期せぬエラーが発生しました';
/** 発行・切り替えの後の、一覧の読み直しに失敗したときの文言 */
export const LIST_FAILED_MESSAGE = 'キー一覧の取得に失敗しました';
/** コピーできた印を出しておく時間 (ミリ秒) */
export const COPIED_MARK_MS = 2000;

export function createApiKeyAdmin(deps: ApiKeyAdminDeps): ApiKeyAdmin {
  const { update } = deps;

  const showThrown = (err: unknown, message: string) => {
    console.error('API key admin error:', err);
    update({ error: message });
  };

  /** 発行・切り替えの後の、一覧の読み直し。失敗しても、前の一覧と発行したばかりのキーは残す */
  const reload = async (passcode: string) => {
    update({ isLoading: true });
    try {
      const result = await deps.listApiKeys(passcode);
      if (result.success && result.data) {
        update({ keys: result.data });
      } else {
        update({ error: result.error || LIST_FAILED_MESSAGE });
      }
    } catch (err) {
      showThrown(err, LIST_FAILED_MESSAGE);
    } finally {
      update({ isLoading: false });
    }
  };

  return {
    async login(passcode) {
      update({ error: null });
      try {
        const result = await deps.listApiKeys(passcode);
        if (result.success) {
          // 知らせも消す: 二度押しの 1 回目が切れて 2 回目が通ると、1 回目の知らせが中の画面に残る (PR #152 のレビュー 1 回目の任意 1)
          update({ isAuthenticated: true, keys: result.data || [], error: null });
        } else {
          update({ error: result.error || '認証に失敗しました' });
        }
      } catch (err) {
        showThrown(err, UNEXPECTED_ERROR_MESSAGE);
      }
    },

    async create(appName, passcode) {
      update({ error: null, isCreating: true, newApiKey: null });
      try {
        const result = await deps.createApiKey(appName, passcode);
        if (result.success && result.data) {
          update({ newApiKey: result.data.api_key, appName: '' });
          await reload(passcode);
        } else {
          update({ error: result.error || 'APIキーの作成に失敗しました' });
        }
      } catch (err) {
        showThrown(err, UNEXPECTED_ERROR_MESSAGE);
      } finally {
        update({ isCreating: false });
      }
    },

    async toggle(keyId, currentActive, passcode) {
      const action = currentActive ? '無効化' : '有効化';
      if (!deps.confirm(`このAPIキーを${action}しますか？`)) return;

      update({ error: null });
      try {
        const result = await deps.toggleApiKey(keyId, !currentActive, passcode);
        if (result.success) {
          await reload(passcode);
        } else {
          update({ error: result.error || '更新に失敗しました' });
        }
      } catch (err) {
        showThrown(err, UNEXPECTED_ERROR_MESSAGE);
      }
    },

    async copy(text) {
      update({ error: null });
      try {
        await deps.writeText(text);
        update({ copied: true });
        setTimeout(() => update({ copied: false }), COPIED_MARK_MS);
      } catch (err) {
        showThrown(err, UNEXPECTED_ERROR_MESSAGE);
      }
    },
  };
}
