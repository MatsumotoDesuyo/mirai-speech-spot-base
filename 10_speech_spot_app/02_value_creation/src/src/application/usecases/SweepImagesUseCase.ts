/**
 * 画像の掃除 (#123)。毎時、platform のタイマーが口 (POST /api/internal/image-sweep) を叩き、この use case が 1 回流れる。
 *
 * 流れ: 置き場の `spots/` の下を一覧する → DB の参照を 1 つの読みの取引で読む → 規則 (imageSweepPlan.ts) で候補を決める →
 * 消すモード (`delete`) で、止める照らしに当たっていなければ、候補ごとに DB を引き直してから 1 本ずつ消す。
 * 数えるだけのモード (`count`。既定) では、置き場にも DB にも書かない。
 * - DB が先、object が後: 消すのは、DB の読みで指されていない object だけ。消した後に DB を書き換えることは無い。
 * - 消す直前の引き直し: 読んだ後に、どれかのスポットが指したか、その URL を持つ履歴の写しが書かれたら (指されて外れた)、消さない。
 * - 消せなかった object は残り、次の回でやり直す (失敗の数を返す)。
 */
import { createHash } from 'node:crypto';
import { ImagePublicUrl } from '@/domain/models/spot/ImagePublicUrl';
import type { IImageObjectStore } from '@/domain/repositories/IImageObjectStore';
import type { IImageReferenceRepository } from '@/domain/repositories/IImageReferenceRepository';
import { planImageSweep, type ImageSweepCounts, type SweepAbortReason } from './imageSweepPlan';

export type ImageSweepMode = 'count' | 'delete';

/**
 * 消すモードで照らす、指されているのに置き場に無い画像の上限 (PM の決め P3)。
 * 値は、数えるだけの間の数を読んでから、消すモードに切り替える PR (#123 の PR-C) で決める。それまでは 0 (1 つでもあれば消さない)。
 * 数えるだけのモードでは照らさない (数を出すだけ。毎時の失敗で知らせが鳴り続けないように)
 */
export const MISSING_REFERENCE_LIMIT = 0;

export interface ImageSweepResult {
  mode: ImageSweepMode;
  aborts: SweepAbortReason[];
  counts: ImageSweepCounts & {
    /** 候補の数 (止める照らしに当たったときも数える) */
    candidates: number;
    deleted: number;
    /** 消す直前の引き直しで、指されていたので消さなかった */
    skippedRecheck: number;
    /** 消せなかった (次の回でやり直す) */
    failed: number;
  };
  /** 消す直前の引き直しが DB を読めず、そこで止めた */
  recheckFailed: boolean;
  /** 消した key (key の小さい順) */
  deletedKeys: string[];
  /** 消した key の並び (`\n` で結んだ字) の sha256。NAS の照らしに渡す (platform への頼み 4) */
  deletedKeysSha256: string;
}

/** 画像の公開の URL (NEXT_PUBLIC_R2_PUBLIC_URL) が無いか、URL の形でない (#123) */
export class ImageSweepConfigError extends Error {
  readonly name = 'ImageSweepConfigError';
}

export function sha256OfKeys(keys: readonly string[]): string {
  return createHash('sha256').update(keys.join('\n')).digest('hex');
}

export class SweepImagesUseCase {
  constructor(
    private readonly references: IImageReferenceRepository,
    private readonly store: IImageObjectStore,
    /** 画像の公開の URL (NEXT_PUBLIC_R2_PUBLIC_URL) */
    private readonly imagePublicUrl: string | undefined,
    private readonly mode: ImageSweepMode,
    private readonly now: () => number = Date.now,
  ) {}

  async execute(): Promise<ImageSweepResult> {
    const base = ImagePublicUrl.parse(this.imagePublicUrl);
    if (!base || !this.imagePublicUrl) {
      throw new ImageSweepConfigError('画像の公開の URL (NEXT_PUBLIC_R2_PUBLIC_URL) が無いか、URL の形ではない');
    }

    const objects = await this.store.listSpotObjects();
    const snapshot = await this.references.readSnapshot();
    const plan = planImageSweep({
      objects,
      snapshot,
      imagePublicUrl: base,
      imagePublicUrlText: this.imagePublicUrl,
      nowMs: this.now(),
      missingLimit: this.mode === 'delete' ? MISSING_REFERENCE_LIMIT : null,
    });

    const deletedKeys: string[] = [];
    let skippedRecheck = 0;
    let failed = 0;
    let recheckFailed = false;
    if (this.mode === 'delete' && plan.aborts.length === 0) {
      for (const candidate of plan.candidates) {
        let referenced: boolean;
        try {
          referenced = await this.references.isReferencedSince(candidate.urls, snapshot.readAt);
        } catch {
          // 引き直せないときは、そこで止める (消した分は返して、記録に残す)
          recheckFailed = true;
          break;
        }
        if (referenced) {
          skippedRecheck++;
          continue;
        }
        try {
          await this.store.deleteSpotObject(candidate.key);
          deletedKeys.push(candidate.key);
        } catch {
          failed++;
        }
      }
    }

    return {
      mode: this.mode,
      aborts: plan.aborts,
      counts: {
        ...plan.counts,
        candidates: plan.candidates.length,
        deleted: deletedKeys.length,
        skippedRecheck,
        failed,
      },
      recheckFailed,
      deletedKeys,
      deletedKeysSha256: sha256OfKeys(deletedKeys),
    };
  }
}
