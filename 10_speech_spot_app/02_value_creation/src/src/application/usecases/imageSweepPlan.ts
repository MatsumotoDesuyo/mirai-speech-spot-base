/**
 * 画像の掃除の規則 (#123。仕様は 01_design/01_behaviors/ImageManagement.md の「置き場から消す」)。純な関数 (置き場にも DB にも触れない)。
 *
 * 規則: 置き場の `spots/` の下の object のうち、どのスポットからも指されていない時間が猶予を超えたものを、消す候補にする。
 * - 今どれかのスポットが指す object は、候補にしない (ほかのスポットが指す画像を消さない)。
 * - 指されていた object (履歴の写しが持つ URL): 最後にその URL を持った写しの時刻と操作で、猶予を決める。
 *   削除 (DELETE) で外れたものは 1 時間、編集 (UPDATE) などで外れたものは 24 時間 (MO の決め M2)。
 * - 指されたことの無い object (上げた後に保存されなかった・画面を通さずに上げた): 上がってから 24 時間。
 * - 時刻は、置き場の最後の書き込み (LastModified) と、最後に指された時刻の新しいほうから数える。
 *
 * 止める照らし (どれかに当たれば、1 本も消さない):
 * - spots の画像の URL に、画像の公開の URL の下に無いもの (key に直せないもの) か、`spots/` の外の key がある
 *   (設定の取り違えで、全部が「指されていない」に見える形を止める)
 * - spots の画像が 0 なのに、置き場に object がある
 * - 指されているのに置き場に無い画像の数が、上限 (missingLimit) を超える (違う置き場・違う DB を読んでいる形)
 * - 候補が 1 回の上限 (IMAGE_SWEEP_MAX_DELETES) を超える
 */
import { ImagePublicUrl } from '@/domain/models/spot/ImagePublicUrl';
import type { StoredImageObject } from '@/domain/repositories/IImageObjectStore';
import { SPOT_OBJECT_PREFIX } from '@/domain/repositories/IImageObjectStore';
import type { ImageReferenceSnapshot } from '@/domain/repositories/IImageReferenceRepository';

const HOUR_MS = 60 * 60 * 1000;

/** 猶予 (MO の決め M2。#123 の 8048295067) */
export const IMAGE_SWEEP_GRACE_MS = {
  /** 削除したスポットの画像: 削除から 1 時間 */
  deleted: 1 * HOUR_MS,
  /** 編集で外した画像: 外してから 24 時間 */
  removed: 24 * HOUR_MS,
  /** どのスポットからも指されたことの無い object: 上がってから 24 時間 */
  neverReferenced: 24 * HOUR_MS,
} as const;

/** 1 回で消す上限 (PM の決め P3)。超えたら 1 本も消さない */
export const IMAGE_SWEEP_MAX_DELETES = 100;

export type SweepCandidateReason = 'deleted' | 'removed' | 'never-referenced';

export interface SweepCandidate {
  key: string;
  reason: SweepCandidateReason;
  /** 消す直前の引き直しで照らす URL (履歴の字と、key から作った字) */
  urls: string[];
}

export type SweepAbortReason =
  'unmappable-reference' | 'outside-prefix-reference' | 'no-references' | 'missing-references' | 'over-limit';

export interface ImageSweepCounts {
  /** 置き場の `spots/` の下の object */
  listed: number;
  /** spots の画像の URL (重なりを除く) */
  referencedUrls: number;
  /** 置き場にあり、今指されている object */
  referencedObjects: number;
  /** 指されているのに置き場に無い画像 (`spots/` の下の key) */
  missingReferenced: number;
  /** 画像の公開の URL の下に無い、spots の画像の URL */
  unmappableReferences: number;
  /** 公開の URL の下だが `spots/` の外の key を指す、spots の画像の URL */
  outsidePrefixReferences: number;
  /** 指されていないが、猶予の内の object */
  withinGrace: number;
  /** 候補 (指されたことが無い・編集などで外れた・削除で外れた) */
  candidatesNeverReferenced: number;
  candidatesRemoved: number;
  candidatesDeleted: number;
}

export interface ImageSweepPlan {
  candidates: SweepCandidate[];
  aborts: SweepAbortReason[];
  counts: ImageSweepCounts;
}

export interface ImageSweepPlanInput {
  objects: readonly StoredImageObject[];
  snapshot: ImageReferenceSnapshot;
  /** 画像の公開の URL (NEXT_PUBLIC_R2_PUBLIC_URL) を読んだもの */
  imagePublicUrl: ImagePublicUrl;
  /** 画像の公開の URL の字のまま (上がる画像の URL は `${この字}/${key}`。getPublicUrl) */
  imagePublicUrlText: string;
  nowMs: number;
  /** 指されているのに無い画像の上限。null なら照らさない (数えるだけの間。PM の決め P3 の案) */
  missingLimit: number | null;
}

export function planImageSweep(input: ImageSweepPlanInput): ImageSweepPlan {
  const { objects, snapshot, imagePublicUrl, imagePublicUrlText, nowMs, missingLimit } = input;
  const listedKeys = new Set(objects.map((o) => o.key));

  // 今の参照: URL を key に直す
  const currentKeys = new Set<string>();
  let unmappableReferences = 0;
  let outsidePrefixReferences = 0;
  const currentUrls = new Set(snapshot.currentUrls);
  for (const url of currentUrls) {
    const key = imagePublicUrl.keyOf(url);
    if (key === null) {
      unmappableReferences++;
    } else if (!key.startsWith(SPOT_OBJECT_PREFIX)) {
      outsidePrefixReferences++;
    } else {
      currentKeys.add(key);
    }
  }

  // 履歴の参照: key ごとに、その key の URL を持った最後の写し (時刻と操作) と、写しの中の URL の字
  const lastReference = new Map<string, { atMs: number; operation: string; urls: Set<string> }>();
  for (const ref of snapshot.historyRefs) {
    const key = imagePublicUrl.keyOf(ref.url);
    if (key === null || !key.startsWith(SPOT_OBJECT_PREFIX)) continue;
    const seen = lastReference.get(key);
    if (!seen) {
      lastReference.set(key, { atMs: ref.createdAtMs, operation: ref.operation, urls: new Set([ref.url]) });
    } else {
      seen.urls.add(ref.url);
      if (ref.createdAtMs > seen.atMs) {
        seen.atMs = ref.createdAtMs;
        seen.operation = ref.operation;
      }
    }
  }

  const candidates: SweepCandidate[] = [];
  let referencedObjects = 0;
  let withinGrace = 0;
  for (const object of objects) {
    if (currentKeys.has(object.key)) {
      referencedObjects++;
      continue;
    }
    const last = lastReference.get(object.key);
    const reason: SweepCandidateReason = !last
      ? 'never-referenced'
      : last.operation === 'DELETE'
        ? 'deleted'
        : 'removed';
    const grace =
      reason === 'deleted'
        ? IMAGE_SWEEP_GRACE_MS.deleted
        : reason === 'removed'
          ? IMAGE_SWEEP_GRACE_MS.removed
          : IMAGE_SWEEP_GRACE_MS.neverReferenced;
    const lastTouchMs = Math.max(object.lastModifiedMs, last?.atMs ?? Number.NEGATIVE_INFINITY);
    if (!(nowMs - lastTouchMs >= grace)) {
      withinGrace++;
      continue;
    }
    const urls = new Set(last?.urls ?? []);
    urls.add(`${imagePublicUrlText}/${object.key}`);
    candidates.push({ key: object.key, reason, urls: [...urls] });
  }
  candidates.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));

  let missingReferenced = 0;
  for (const key of currentKeys) {
    if (!listedKeys.has(key)) missingReferenced++;
  }

  const aborts: SweepAbortReason[] = [];
  if (unmappableReferences > 0) aborts.push('unmappable-reference');
  if (outsidePrefixReferences > 0) aborts.push('outside-prefix-reference');
  if (currentKeys.size === 0 && objects.length > 0) aborts.push('no-references');
  if (missingLimit !== null && missingReferenced > missingLimit) aborts.push('missing-references');
  if (candidates.length > IMAGE_SWEEP_MAX_DELETES) aborts.push('over-limit');

  return {
    candidates,
    aborts,
    counts: {
      listed: objects.length,
      referencedUrls: currentUrls.size,
      referencedObjects,
      missingReferenced,
      unmappableReferences,
      outsidePrefixReferences,
      withinGrace,
      candidatesNeverReferenced: candidates.filter((c) => c.reason === 'never-referenced').length,
      candidatesRemoved: candidates.filter((c) => c.reason === 'removed').length,
      candidatesDeleted: candidates.filter((c) => c.reason === 'deleted').length,
    },
  };
}
