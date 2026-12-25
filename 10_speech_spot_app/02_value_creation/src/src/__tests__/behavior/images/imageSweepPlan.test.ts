/**
 * 振る舞いテスト: 画像の掃除の規則 (planImageSweep。#123)
 *
 * 仕様根拠:
 *   - ImageManagement.md の「置き場から消す」(IS-01〜IS-05)
 *   - MO の決め M1〜M3 (#123 の 8048295067): 1〜4 の場面とも後でまとめて消す。猶予は削除 1 時間・編集で外した画像 24 時間・
 *     指されたことの無い object 24 時間。履歴の URL は字のまま残し、画像は消す
 *
 * 純な関数 (置き場にも DB にも触れない)。置き場の一覧・DB の参照・今の時刻を作って渡す。
 */
import { describe, it, expect } from 'vitest';
import { ImagePublicUrl } from '@/domain/models/spot/ImagePublicUrl';
import type { StoredImageObject } from '@/domain/repositories/IImageObjectStore';
import type { HistoryImageReference, ImageReferenceSnapshot } from '@/domain/repositories/IImageReferenceRepository';
import {
  IMAGE_SWEEP_GRACE_MS,
  IMAGE_SWEEP_MAX_DELETES,
  planImageSweep,
  type ImageSweepPlanInput,
} from '@/application/usecases/imageSweepPlan';

const BASE = 'https://r2.example.com';
const HOUR = 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 25, 12, 0, 0);
const url = (key: string) => `${BASE}/${key}`;
const obj = (key: string, ageMs: number): StoredImageObject => ({ key, lastModifiedMs: NOW - ageMs });
const hist = (key: string, agoMs: number, operation: HistoryImageReference['operation']): HistoryImageReference => ({
  url: url(key),
  createdAtMs: NOW - agoMs,
  operation,
});

function plan(
  objects: StoredImageObject[],
  snapshot: Partial<ImageReferenceSnapshot>,
  extra: Partial<Omit<ImageSweepPlanInput, 'objects' | 'snapshot'>> = {},
) {
  return planImageSweep({
    objects,
    snapshot: { readAt: '2026-12-25 12:00:00.000000', currentUrls: [], historyRefs: [], ...snapshot },
    imagePublicUrl: ImagePublicUrl.parse(BASE)!,
    imagePublicUrlText: BASE,
    nowMs: NOW,
    missingLimit: null,
    ...extra,
  });
}

/** どの場面でも、今指されている画像を 1 つ置く (DB の画像が 0 の照らしに当たらないように) */
const LIVE = 'spots/1766600000000-live.jpg';

describe('画像の掃除の規則 (planImageSweep)', () => {
  describe('IS-01: 今どれかのスポットが指す object は消さない', () => {
    it('指されている object は、古くても、履歴で外れた記録があっても候補にしない (ほかのスポットが指す画像を含む)', () => {
      const shared = 'spots/1766500000000-shared.jpg';
      const result = plan([obj(LIVE, 100 * HOUR), obj(shared, 100 * HOUR)], {
        currentUrls: [url(LIVE), url(shared), url(shared)], // 2 つのスポットが同じ画像を指す
        historyRefs: [hist(shared, 50 * HOUR, 'DELETE')], // 1 つのスポットは削除で外したが、ほかのスポットが指す
      });

      expect(result.candidates).toEqual([]);
      expect(result.aborts).toEqual([]);
      expect(result.counts).toMatchObject({ listed: 2, referencedUrls: 2, referencedObjects: 2, withinGrace: 0 });
    });
  });

  describe('IS-02〜IS-04: 指されていない object の猶予', () => {
    it('IS-02: 削除で外れた画像は、最後の写し (DELETE) から 1 時間で候補になる (場面 1)', () => {
      const key = 'spots/1766500000000-deleted.jpg';
      const just = plan([obj(LIVE, 99 * HOUR), obj(key, 99 * HOUR)], {
        currentUrls: [url(LIVE)],
        historyRefs: [hist(key, 90 * HOUR, 'INSERT'), hist(key, IMAGE_SWEEP_GRACE_MS.deleted - 1, 'DELETE')],
      });
      const after = plan([obj(LIVE, 99 * HOUR), obj(key, 99 * HOUR)], {
        currentUrls: [url(LIVE)],
        historyRefs: [hist(key, 90 * HOUR, 'INSERT'), hist(key, IMAGE_SWEEP_GRACE_MS.deleted, 'DELETE')],
      });

      expect(IMAGE_SWEEP_GRACE_MS.deleted).toBe(1 * HOUR);
      expect(just.candidates).toEqual([]);
      expect(just.counts.withinGrace).toBe(1);
      expect(after.candidates).toEqual([{ key, reason: 'deleted', urls: [url(key)] }]);
      expect(after.counts).toMatchObject({ candidatesDeleted: 1, candidatesRemoved: 0, candidatesNeverReferenced: 0 });
    });

    it('IS-03: 編集で外した画像は、最後の写し (UPDATE) から 24 時間で候補になる (場面 2)', () => {
      const key = 'spots/1766500000000-removed.jpg';
      const objects = [obj(LIVE, 99 * HOUR), obj(key, 99 * HOUR)];
      const at = (ago: number) =>
        plan(objects, {
          currentUrls: [url(LIVE)],
          historyRefs: [hist(key, 98 * HOUR, 'INSERT'), hist(key, ago, 'UPDATE')],
        });

      expect(IMAGE_SWEEP_GRACE_MS.removed).toBe(24 * HOUR);
      expect(at(24 * HOUR - 1).candidates).toEqual([]);
      expect(at(2 * HOUR).candidates).toEqual([]); // 削除の猶予 (1 時間) では消さない
      expect(at(24 * HOUR).candidates).toEqual([{ key, reason: 'removed', urls: [url(key)] }]);
    });

    it('IS-03: 最後の写しが INSERT (履歴を書かずに手で外した形) も、編集で外したものと同じ 24 時間', () => {
      const key = 'spots/1766500000000-manual.jpg';
      const objects = [obj(LIVE, 99 * HOUR), obj(key, 99 * HOUR)];
      const at = (ago: number) => plan(objects, { currentUrls: [url(LIVE)], historyRefs: [hist(key, ago, 'INSERT')] });

      expect(at(23 * HOUR).candidates).toEqual([]);
      expect(at(24 * HOUR).candidates.map((c) => c.reason)).toEqual(['removed']);
    });

    it('IS-04: 指されたことの無い object は、上がってから 24 時間で候補になる (場面 3・4・画面を通さずに上げた形)', () => {
      const key = 'spots/1766500000000-orphan.jpg';
      const young = plan([obj(LIVE, 99 * HOUR), obj(key, IMAGE_SWEEP_GRACE_MS.neverReferenced - 1)], {
        currentUrls: [url(LIVE)],
      });
      const old = plan([obj(LIVE, 99 * HOUR), obj(key, IMAGE_SWEEP_GRACE_MS.neverReferenced)], {
        currentUrls: [url(LIVE)],
      });

      expect(IMAGE_SWEEP_GRACE_MS.neverReferenced).toBe(24 * HOUR);
      expect(young.candidates).toEqual([]);
      expect(young.counts.withinGrace).toBe(1);
      expect(old.candidates).toEqual([{ key, reason: 'never-referenced', urls: [url(key)] }]);
    });

    it('時刻は、置き場の最後の書き込みと最後の写しの新しいほうから数える (外れた後に書き直された object は、書き直しから数える)', () => {
      const key = 'spots/1766500000000-rewritten.jpg';
      const result = plan([obj(LIVE, 99 * HOUR), obj(key, 30 * 60 * 1000)], {
        currentUrls: [url(LIVE)],
        historyRefs: [hist(key, 50 * HOUR, 'DELETE')],
      });

      expect(result.candidates).toEqual([]);
      expect(result.counts.withinGrace).toBe(1);
    });

    it('同じ key の写しが複数あれば、いちばん新しい写しの時刻と操作で決める (削除の後に編集で戻して外したなど)', () => {
      const key = 'spots/1766500000000-multi.jpg';
      const result = plan([obj(LIVE, 99 * HOUR), obj(key, 99 * HOUR)], {
        currentUrls: [url(LIVE)],
        historyRefs: [hist(key, 3 * HOUR, 'UPDATE'), hist(key, 90 * HOUR, 'DELETE'), hist(key, 20 * HOUR, 'INSERT')],
      });

      expect(result.candidates).toEqual([]); // 最後は 3 時間前の UPDATE (猶予 24 時間の内)
      expect(result.counts.withinGrace).toBe(1);
    });

    it('時刻が読めない object (数でない) は、猶予の内として扱い、候補にしない', () => {
      const key = 'spots/1766500000000-nan.jpg';
      const result = plan([obj(LIVE, 99 * HOUR), { key, lastModifiedMs: Number.NaN }], { currentUrls: [url(LIVE)] });

      expect(result.candidates).toEqual([]);
    });

    it('候補は key の小さい順。引き直しで照らす URL は、履歴の字と key から作った字の両方', () => {
      const result = plan([obj(LIVE, 99 * HOUR), obj('spots/b.jpg', 99 * HOUR), obj('spots/a.jpg', 99 * HOUR)], {
        currentUrls: [url(LIVE)],
        historyRefs: [{ url: `${BASE}/spots/b.jpg`, createdAtMs: NOW - 50 * HOUR, operation: 'UPDATE' }],
      });

      expect(result.candidates.map((c) => c.key)).toEqual(['spots/a.jpg', 'spots/b.jpg']);
      expect(result.candidates[1].urls).toEqual([url('spots/b.jpg')]);
    });

    it('画像の公開の URL の字に末尾の / があっても、key から作る URL は getPublicUrl と同じ字 (`${字}/${key}`)', () => {
      const result = plan(
        [obj(LIVE, 99 * HOUR), obj('spots/x.jpg', 99 * HOUR)],
        { currentUrls: [url(LIVE)] },
        {
          imagePublicUrl: ImagePublicUrl.parse(`${BASE}/`)!,
          imagePublicUrlText: `${BASE}/`,
        },
      );

      expect(result.candidates[0].urls).toEqual([`${BASE}//spots/x.jpg`]);
    });
  });

  describe('IS-05: 止める照らし', () => {
    it('spots の画像の URL に、画像の公開の URL の下に無いものがあれば止める (key に直せない)', () => {
      const result = plan([obj(LIVE, 99 * HOUR), obj('spots/orphan.jpg', 99 * HOUR)], {
        currentUrls: [url(LIVE), 'https://images.example.org/spots/x.jpg'],
      });

      expect(result.aborts).toEqual(['unmappable-reference']);
      expect(result.counts.unmappableReferences).toBe(1);
    });

    it('公開の URL の下でも、spots/ の外の key を指していれば止める (違う頭・二重の / など)', () => {
      for (const other of [`${BASE}/other/x.jpg`, `${BASE}//spots/x.jpg`]) {
        const result = plan([obj(LIVE, 99 * HOUR)], { currentUrls: [url(LIVE), other] });

        expect(result.aborts).toEqual(['outside-prefix-reference']);
        expect(result.counts.outsidePrefixReferences).toBe(1);
      }
    });

    it('spots の画像が 0 なのに置き場に object があれば止める (空の DB・違う DB を読んでいる形)', () => {
      const result = plan([obj('spots/a.jpg', 99 * HOUR)], { currentUrls: [] });
      const empty = plan([], { currentUrls: [] });

      expect(result.aborts).toEqual(['no-references']);
      expect(result.candidates).toHaveLength(1); // 候補は数えるが、止める
      expect(empty.aborts).toEqual([]);
    });

    it('指されているのに置き場に無い画像の数が上限を超えたら止める。上限が null (数えるだけ) なら数えるだけ', () => {
      const objects = [obj(LIVE, 99 * HOUR)];
      const snapshot = { currentUrls: [url(LIVE), url('spots/gone-1.jpg'), url('spots/gone-2.jpg')] };

      expect(plan(objects, snapshot, { missingLimit: null }).aborts).toEqual([]);
      expect(plan(objects, snapshot, { missingLimit: 2 }).aborts).toEqual([]);
      expect(plan(objects, snapshot, { missingLimit: 1 }).aborts).toEqual(['missing-references']);
      expect(plan(objects, snapshot, { missingLimit: null }).counts.missingReferenced).toBe(2);
    });

    it(`候補が 1 回の上限 (${IMAGE_SWEEP_MAX_DELETES} 本) を超えたら止める。ちょうどなら止めない`, () => {
      const orphans = (n: number) =>
        Array.from({ length: n }, (_, i) => obj(`spots/o-${String(i).padStart(4, '0')}.jpg`, 99 * HOUR));
      const at = plan([obj(LIVE, 99 * HOUR), ...orphans(IMAGE_SWEEP_MAX_DELETES)], { currentUrls: [url(LIVE)] });
      const over = plan([obj(LIVE, 99 * HOUR), ...orphans(IMAGE_SWEEP_MAX_DELETES + 1)], { currentUrls: [url(LIVE)] });

      expect(IMAGE_SWEEP_MAX_DELETES).toBe(100);
      expect(at.aborts).toEqual([]);
      expect(over.aborts).toEqual(['over-limit']);
      expect(over.counts.candidatesNeverReferenced).toBe(IMAGE_SWEEP_MAX_DELETES + 1);
    });

    it('履歴の URL が公開の URL の下に無いか spots/ の外なら、その写しは数えない (止めない)', () => {
      const result = plan([obj(LIVE, 99 * HOUR), obj('spots/x.jpg', 99 * HOUR)], {
        currentUrls: [url(LIVE)],
        historyRefs: [
          { url: 'https://old.example.org/spots/x.jpg', createdAtMs: NOW - HOUR, operation: 'UPDATE' },
          { url: `${BASE}/other/x.jpg`, createdAtMs: NOW - HOUR, operation: 'UPDATE' },
        ],
      });

      expect(result.aborts).toEqual([]);
      expect(result.candidates.map((c) => c.reason)).toEqual(['never-referenced']);
    });
  });
});
