export interface ApiKeyRecord {
  id: string;
  appName: string;
  keyHash: string;
  keyPrefix: string;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ApiKeyWithUsage extends ApiKeyRecord {
  todayAccessCount: number;
}

/**
 * 鍵を照らせなかった (DB の誤りなど)。鍵が無いこと (findByHash の null) とは別のもの (#119)。
 * 外部 API は、鍵の誤り (401) にせず、想定外の誤り (500) にする。元の誤りは cause に置く (文言は外に出さない)。
 */
export class ApiKeyLookupError extends Error {
  readonly name = 'ApiKeyLookupError';
}

export interface IApiKeyRepository {
  insert(data: { appName: string; keyHash: string; keyPrefix: string }): Promise<void>;
  /** 鍵の hash で引く。行が無ければ null。照らせなかったときは ApiKeyLookupError を投げる (null にしない。#119) */
  findByHash(keyHash: string): Promise<{ id: string; appName: string; isActive: boolean } | null>;
  findAllWithTodayUsage(): Promise<ApiKeyWithUsage[]>;
  updateActiveStatus(keyId: string, isActive: boolean): Promise<void>;
}
