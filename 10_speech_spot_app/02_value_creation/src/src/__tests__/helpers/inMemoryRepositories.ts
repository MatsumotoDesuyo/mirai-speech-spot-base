/**
 * メモリの上の偽のリポジトリ (#73)
 *
 * 振る舞いのテストは、リポジトリの取り出し口 (`@/infrastructure/repositories`) をこれに差し替える。
 * DB の道具 (Supabase・MySQL) によらず、Server Action と route が「何を保存しようとしたか」「何を返したか」を見る。
 *
 * 使い方 (テストのファイルの先頭):
 *   vi.mock('@/infrastructure/repositories', async () =>
 *     (await import('../../helpers/inMemoryRepositories')).repositoriesModuleMock());
 *   beforeEach(() => { resetRepositories(); });
 *   // 見るもの: repos.spot.inserted など
 *
 * 失敗の文言は、本物のリポジトリ (src/infrastructure/repositories/) が投げる文言と同じにしている。
 */
import type { Spot } from '@/domain/models/spot/Spot';
import type { ISpotRepository, SpotListItem, SpotUpdateResult } from '@/domain/repositories/ISpotRepository';
import { ApiKeyLookupError } from '@/domain/repositories/IApiKeyRepository';
import type { IApiKeyRepository, ApiKeyWithUsage } from '@/domain/repositories/IApiKeyRepository';
import { AccessLogWriteError } from '@/domain/repositories/IApiAccessLogRepository';
import type { DailyLimitOutcome, IApiAccessLogRepository } from '@/domain/repositories/IApiAccessLogRepository';
import { ImageReferenceReadError } from '@/domain/repositories/IImageReferenceRepository';
import type {
  IImageReferenceRepository,
  ImageReferenceSnapshot,
  ImageReferencesSince,
} from '@/domain/repositories/IImageReferenceRepository';

export class InMemorySpotRepository implements ISpotRepository {
  /** insert に渡された Spot の、DB に保存する形 (`Spot.toInsertRecord()`) */
  readonly inserted: Record<string, unknown>[] = [];
  /** update で変えた Spot の id と、DB に保存する形 (`Spot.toUpdateRecord()`)。行の無い id と、画像が変わっていた保存は積まない */
  readonly updated: { id: string; record: Record<string, unknown> }[] = [];
  /** delete で消した id (行の無い id は積まない) */
  readonly deleted: string[] = [];
  /**
   * 行の無い id (本物と同じく、小文字にして照らす)。何も変えずに、delete は false (#107)、update は null を返す
   * (編集の途中で消された形。#121)
   */
  readonly missingIds = new Set<string>();
  /**
   * 行の今の画像 (小文字の id ごと)。登録の無い id の行は、画像なし。
   * update は本物と同じく、画面が「今ある画像」として送った URL がここに全部あるときだけ変え、変えた後の画像に替える。
   * 無いものがあれば、何も変えずに 'images-changed' を返す (開いたままの画面。#123)
   */
  readonly rowImages = new Map<string, string[]>();
  /** findAllForMap が返すもの */
  mapItems: SpotListItem[] = [];
  /** insert が返す id */
  nextId = 'new-spot-id';
  /** true なら、どの操作も DB の失敗として投げる */
  failing = false;

  async insert(spot: Spot): Promise<{ id: string }> {
    if (this.failing) throw new Error('データベースへの保存に失敗しました');
    this.inserted.push(spot.toInsertRecord());
    return { id: this.nextId };
  }

  async update(spot: Spot, keptImages: readonly string[]): Promise<SpotUpdateResult> {
    if (this.failing) throw new Error('データベースの更新に失敗しました');
    const id = spot.id.toLowerCase();
    if (this.missingIds.has(id)) return null;
    const current = this.rowImages.get(id) ?? [];
    if (!keptImages.every((url) => current.includes(url))) return 'images-changed';
    const record = spot.toUpdateRecord();
    this.updated.push({ id: spot.id, record });
    this.rowImages.set(id, [...(record.images as string[])]);
    return { id: spot.id };
  }

  async delete(spotId: string): Promise<boolean> {
    if (this.failing) throw new Error('削除に失敗しました');
    if (this.missingIds.has(spotId.toLowerCase())) return false;
    this.deleted.push(spotId);
    return true;
  }

  async findAllForMap(): Promise<SpotListItem[]> {
    if (this.failing) throw new Error('Failed to fetch spots data.');
    return this.mapItems;
  }
}

export class InMemoryApiKeyRepository implements IApiKeyRepository {
  /** insert に渡されたもの */
  readonly inserted: { appName: string; keyHash: string; keyPrefix: string }[] = [];
  /** updateActiveStatus に渡されたもの */
  readonly statusUpdates: { keyId: string; isActive: boolean }[] = [];
  /** findByHash が引くもの (hash ごと) */
  readonly keysByHash = new Map<string, { id: string; appName: string; isActive: boolean }>();
  /** findAllWithTodayUsage が返すもの */
  keysWithUsage: ApiKeyWithUsage[] = [];
  /** true なら、どの操作も DB の失敗として投げる (findByHash は本物と同じく ApiKeyLookupError。null にしない。#119) */
  failing = false;

  async insert(data: { appName: string; keyHash: string; keyPrefix: string }): Promise<void> {
    if (this.failing) throw new Error('APIキーの作成に失敗しました');
    this.inserted.push(data);
  }

  async findByHash(keyHash: string): Promise<{ id: string; appName: string; isActive: boolean } | null> {
    if (this.failing) throw new ApiKeyLookupError('An internal error occurred.');
    return this.keysByHash.get(keyHash) ?? null;
  }

  async findAllWithTodayUsage(): Promise<ApiKeyWithUsage[]> {
    if (this.failing) throw new Error('APIキー一覧の取得に失敗しました');
    return this.keysWithUsage;
  }

  async updateActiveStatus(keyId: string, isActive: boolean): Promise<void> {
    if (this.failing) throw new Error('APIキーの更新に失敗しました');
    this.statusUpdates.push({ keyId, isActive });
  }
}

export class InMemoryApiAccessLogRepository implements IApiAccessLogRepository {
  /** 書いた記録 (insert と recordWithinDailyLimit が書いたもの) */
  readonly inserted: { apiKeyId: string; responseStatus: number; ipAddress: string | null }[] = [];
  /** countTodaySuccessful が返す数 */
  todayCount = 0;
  /** recordWithinDailyLimit が数え直したときの数。null なら todayCount (前の確かめの後に、ほかの要求が上限に達した形を作る。#78) */
  recountedCount: number | null = null;
  /** true なら、数えるときに DB の失敗として投げる (前の確かめと数え直しの両方) */
  failing = false;
  /** true なら、数え直すときだけ DB の失敗として投げる */
  failingRecount = false;
  /**
   * true なら、記録を書けない (#119)。本物と同じく、insert も recordWithinDailyLimit も何も残さずに AccessLogWriteError を投げる
   * (数え直しの取引は取り消される)
   */
  failingWrite = false;

  async countTodaySuccessful(): Promise<number> {
    if (this.failing) throw new Error('An internal error occurred.');
    return this.todayCount;
  }

  async insert(data: { apiKeyId: string; responseStatus: number; ipAddress: string | null }): Promise<void> {
    if (this.failingWrite) throw new AccessLogWriteError('利用の記録を書けなかった');
    this.inserted.push(data);
  }

  async recordWithinDailyLimit(data: {
    apiKeyId: string;
    ipAddress: string | null;
    limit: number;
  }): Promise<DailyLimitOutcome> {
    if (this.failing || this.failingRecount) throw new Error('An internal error occurred.');
    const outcome: DailyLimitOutcome =
      (this.recountedCount ?? this.todayCount) < data.limit ? 'success' : 'rate_limited';
    if (this.failingWrite) throw new AccessLogWriteError('利用の記録を書けなかった');
    this.inserted.push({
      apiKeyId: data.apiKeyId,
      responseStatus: outcome === 'success' ? 200 : 429,
      ipAddress: data.ipAddress,
    });
    return outcome;
  }
}

/** 画像の参照の読みの偽物 (#123 の掃除) */
export class InMemoryImageReferenceRepository implements IImageReferenceRepository {
  /** readSnapshot が返すもの */
  snapshot: ImageReferenceSnapshot = { readAt: '2026-12-25 00:00:00.000000', currentUrls: [], historyRefs: [] };
  /**
   * readReferencesSince が今の画像と写しに足す URL (消す直前の引き直しの間に、ほかの人が指した・指して外した形)。
   * 今の画像は、readSnapshot の今の画像 (snapshot.currentUrls) にこれを足したもの
   */
  readonly addedCurrentUrls: string[] = [];
  readonly addedHistoryUrls: string[] = [];
  /** readReferencesSince に渡された since */
  readonly rechecks: string[] = [];
  /** true なら、readSnapshot が本物と同じく ImageReferenceReadError を投げる */
  failing = false;
  /** true なら、readReferencesSince が ImageReferenceReadError を投げる */
  failingRecheck = false;

  async readSnapshot(): Promise<ImageReferenceSnapshot> {
    if (this.failing) throw new ImageReferenceReadError('画像の参照を読めなかった');
    return this.snapshot;
  }

  async readReferencesSince(since: string): Promise<ImageReferencesSince> {
    this.rechecks.push(since);
    if (this.failingRecheck) throw new ImageReferenceReadError('画像の参照を引き直せなかった');
    return {
      currentUrls: [...this.snapshot.currentUrls, ...this.addedCurrentUrls],
      historyUrls: [...this.addedHistoryUrls],
    };
  }
}

/** 今のテストが使う偽物。resetRepositories() で、テストごとに新しくする */
export const repos = {
  spot: new InMemorySpotRepository(),
  apiKey: new InMemoryApiKeyRepository(),
  accessLog: new InMemoryApiAccessLogRepository(),
  imageReference: new InMemoryImageReferenceRepository(),
};

export function resetRepositories(): void {
  repos.spot = new InMemorySpotRepository();
  repos.apiKey = new InMemoryApiKeyRepository();
  repos.accessLog = new InMemoryApiAccessLogRepository();
  repos.imageReference = new InMemoryImageReferenceRepository();
}

/** `vi.mock('@/infrastructure/repositories', ...)` の factory が返すもの。呼ばれるたびに今の偽物を渡す */
export function repositoriesModuleMock() {
  return {
    getSpotRepository: () => repos.spot,
    getApiKeyRepository: () => repos.apiKey,
    getApiAccessLogRepository: () => repos.accessLog,
    getImageReferenceRepository: () => repos.imageReference,
  };
}
