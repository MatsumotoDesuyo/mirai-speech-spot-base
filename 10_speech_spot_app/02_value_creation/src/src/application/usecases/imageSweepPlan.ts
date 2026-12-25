/**
 * 画像の掃除の規則 (#123。仕様は 01_design/01_behaviors/ImageManagement.md の「置き場から消す」)。純な関数 (置き場にも DB にも触れない)。
 *
 * 規則: 置き場の `spots/` の下の object のうち、どのスポットからも指されていない時間が猶予を超えたものを、消す候補にする。
 * - 今どれかのスポットが指す object は、候補にしない (ほかのスポットが指す画像を含む)。指されているかは key で照らし、
 *   大小の字だけ違う key も指されているとみなす (安全な側)。
 * - 指されていた object (履歴の写しが持つ URL): key とスポットの組ごとに、その組の一番新しい写しの「時刻 + その操作の猶予」を出し、
 *   スポットをまたいでは一番遅いものまで待つ (作るの写しが一番新しい組は、作った時刻から編集の猶予)。
 *   削除 (DELETE) で外れたものは 1 時間、編集 (UPDATE) などで外れたものは 24 時間 (MO の決め M2)。置き場の最後の書き込み
 *   (LastModified) からも、同じ猶予を待つ。
 * - 指されたことの無い object (上げた後に保存されなかった・画面を通さずに上げた): 上がってから 24 時間。
 *
 * 止める照らし (どれかに当たれば、1 本も消さない):
 * - spots の画像の URL に、画像の公開の URL の下に無いもの (key に直せないもの) がある
 * - spots の画像の URL に、公開の URL + `/` の後ろが決まった形の key (`spots/` + 英数字・`.`・`_`・`-`) でないものがある
 *   (`?`・`#`・末尾の `/`・空白・`%` の逃がし・`//`・`./`・`../`・`spots/` の外の頭など。上限によらず止める。
 *   字のままでは照らせない形で指される object を消さないため。#123 のレビュー 1 回目の必須 1)
 * - spots の画像が 0 なのに、置き場に object がある
 * - 指されているのに置き場に無い画像の数が、上限 (missingLimit) を超える (違う置き場・違う DB を読んでいる形)
 * - 候補が 1 回の上限 (IMAGE_SWEEP_MAX_DELETES) を超える
 */
import { ImagePublicUrl } from '@/domain/models/spot/ImagePublicUrl';
import type { StoredImageObject } from '@/domain/repositories/IImageObjectStore';
import { isCanonicalSpotKey } from '@/domain/repositories/IImageObjectStore';
import type { ImageReferenceSnapshot, ImageReferencesSince } from '@/domain/repositories/IImageReferenceRepository';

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
}

export type SweepAbortReason =
  'unmappable-reference' | 'noncanonical-reference' | 'no-references' | 'missing-references' | 'over-limit';

export interface ImageSweepCounts {
  /** 置き場の `spots/` の下の object */
  listed: number;
  /** spots の画像の URL (重なりを除く) */
  referencedUrls: number;
  /** 置き場にあり、今指されている object */
  referencedObjects: number;
  /** 指されているのに置き場に無い画像 (決まった形の key) */
  missingReferenced: number;
  /** 画像の公開の URL の下に無い、spots の画像の URL */
  unmappableReferences: number;
  /** 公開の URL の下だが、後ろが決まった形の key でない、spots の画像の URL */
  noncanonicalReferences: number;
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
  nowMs: number;
  /** 指されているのに無い画像の上限。null なら照らさない (数えるだけの間。PM の決め P3 の案) */
  missingLimit: number | null;
}

export type ReferenceKey = { kind: 'key'; key: string } | { kind: 'noncanonical' } | { kind: 'unmappable' };

/** spots の画像の URL を、置き場の key に直す (字のまま。決まった形でなければ noncanonical) */
export function referenceKeyOf(url: string, base: ImagePublicUrl): ReferenceKey {
  const key = base.keyOf(url);
  if (key === null) return { kind: 'unmappable' };
  return isCanonicalSpotKey(key) ? { kind: 'key', key } : { kind: 'noncanonical' };
}

/**
 * 履歴の写しの URL を、ゆるく key に直す (猶予を決めるためだけ。長い猶予に倒すため、指していた object をなるべく拾う)。
 * `?`・`#` の後ろを落とし、前後の空白を落とし、`%` の逃がしを戻し、空の段・`.`・`..` の段を畳み、末尾の `/` を落とす。
 * 決まった形にならなければ null
 */
export function lenientHistoryKeyOf(url: string, base: ImagePublicUrl): string | null {
  const tail = base.keyOf(url);
  if (tail === null) return null;
  let path = tail.split(/[?#]/, 1)[0].trim();
  try {
    path = decodeURIComponent(path).trim();
  } catch {
    // 逃がしの壊れた字は、そのままで照らす
  }
  const segments: string[] = [];
  for (const segment of path.split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') segments.pop();
    else segments.push(segment);
  }
  const key = segments.join('/');
  return isCanonicalSpotKey(key) ? key : null;
}

function graceOf(reason: SweepCandidateReason): number {
  return reason === 'deleted'
    ? IMAGE_SWEEP_GRACE_MS.deleted
    : reason === 'removed'
      ? IMAGE_SWEEP_GRACE_MS.removed
      : IMAGE_SWEEP_GRACE_MS.neverReferenced;
}

export function planImageSweep(input: ImageSweepPlanInput): ImageSweepPlan {
  const { objects, snapshot, imagePublicUrl, nowMs, missingLimit } = input;
  const listedKeys = new Set(objects.map((o) => o.key));

  // 今の参照: URL を key に直す。指されているかは、大小の字を除いて照らす
  const currentKeys = new Set<string>();
  const currentKeysLower = new Set<string>();
  let unmappableReferences = 0;
  let noncanonicalReferences = 0;
  const currentUrls = new Set(snapshot.currentUrls);
  for (const url of currentUrls) {
    const ref = referenceKeyOf(url, imagePublicUrl);
    if (ref.kind === 'unmappable') unmappableReferences++;
    else if (ref.kind === 'noncanonical') noncanonicalReferences++;
    else {
      currentKeys.add(ref.key);
      currentKeysLower.add(ref.key.toLowerCase());
    }
  }

  // 履歴の参照: key (大小の字を除く) とスポットの組ごとに、その組の一番新しい写し (その key を持つもの) で期限を出し、
  // スポットをまたいでは一番遅い期限を取る (#123 の PR-B のレビュー 2 回目の必須 1)。
  // 変える (UPDATE)・消す (DELETE) の写しは変える前の行、作る (INSERT) の写しは作った行なので、組の一番新しい写しは、
  // そのスポットがその key を持っていた最後の操作 (外した編集か削除。後の編集の写しは、その key を持たない):
  // - DELETE なら削除の時刻 + 1 時間、UPDATE なら外した時刻 + 24 時間。外さない編集 (題だけ) の後の削除も、削除から 1 時間
  // - INSERT (履歴を書かずに手で外した形) なら、作った時刻 + 24 時間
  // - 組の中で時刻が同じ写しは、長い期限に倒す。スポットをまたいで締めの時刻が同じなら、長い猶予の種類 (removed) を残す
  const latestOfPair = new Map<
    string,
    { lower: string; createdAtMs: number; atMs: number; reason: SweepCandidateReason }
  >();
  for (const ref of snapshot.historyRefs) {
    const key = lenientHistoryKeyOf(ref.url, imagePublicUrl);
    if (key === null) continue;
    const lower = key.toLowerCase();
    const reason: SweepCandidateReason = ref.operation === 'DELETE' ? 'deleted' : 'removed';
    const atMs = ref.createdAtMs + graceOf(reason);
    const pair = JSON.stringify([lower, ref.spotId]);
    const seen = latestOfPair.get(pair);
    if (!seen || ref.createdAtMs > seen.createdAtMs || (ref.createdAtMs === seen.createdAtMs && atMs > seen.atMs)) {
      latestOfPair.set(pair, { lower, createdAtMs: ref.createdAtMs, atMs, reason });
    }
  }
  const historyDeadline = new Map<string, { atMs: number; reason: SweepCandidateReason }>();
  for (const { lower, atMs, reason } of latestOfPair.values()) {
    const seen = historyDeadline.get(lower);
    if (!seen || atMs > seen.atMs || (atMs === seen.atMs && reason === 'removed')) {
      historyDeadline.set(lower, { atMs, reason });
    }
  }

  const candidates: SweepCandidate[] = [];
  let referencedObjects = 0;
  let withinGrace = 0;
  for (const object of objects) {
    const lower = object.key.toLowerCase();
    if (currentKeysLower.has(lower)) {
      referencedObjects++;
      continue;
    }
    const history = historyDeadline.get(lower);
    const reason: SweepCandidateReason = history ? history.reason : 'never-referenced';
    const deadlineMs = Math.max(object.lastModifiedMs + graceOf(reason), history?.atMs ?? Number.NEGATIVE_INFINITY);
    if (!(nowMs >= deadlineMs)) {
      withinGrace++;
      continue;
    }
    candidates.push({ key: object.key, reason });
  }
  candidates.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));

  let missingReferenced = 0;
  for (const key of currentKeys) {
    if (!listedKeys.has(key)) missingReferenced++;
  }

  const aborts: SweepAbortReason[] = [];
  if (unmappableReferences > 0) aborts.push('unmappable-reference');
  if (noncanonicalReferences > 0) aborts.push('noncanonical-reference');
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
      noncanonicalReferences,
      withinGrace,
      candidatesNeverReferenced: candidates.filter((c) => c.reason === 'never-referenced').length,
      candidatesRemoved: candidates.filter((c) => c.reason === 'removed').length,
      candidatesDeleted: candidates.filter((c) => c.reason === 'deleted').length,
    },
  };
}

export type RecheckVerdict = 'free' | 'referenced' | 'stop';

/**
 * 消す直前の引き直し (IS-06): 読み直した参照で、候補の key が指されていないかを、key で照らす。
 * - 今の画像に、key に直せない・決まった形でない URL があれば stop (読んだ後に入った形。そこで消すのをやめる)
 * - 今の画像が、大小の字を除いて同じ key を指していれば referenced
 * - 読んだ後に書いた写しが、ゆるく直して同じ key を持っていれば referenced (指されて外れた。猶予の内)
 */
export function recheckCandidate(key: string, references: ImageReferencesSince, base: ImagePublicUrl): RecheckVerdict {
  const lower = key.toLowerCase();
  let referenced = false;
  for (const url of references.currentUrls) {
    const ref = referenceKeyOf(url, base);
    if (ref.kind !== 'key') return 'stop';
    if (ref.key.toLowerCase() === lower) referenced = true;
  }
  if (referenced) return 'referenced';
  for (const url of references.historyUrls) {
    if (lenientHistoryKeyOf(url, base)?.toLowerCase() === lower) return 'referenced';
  }
  return 'free';
}
