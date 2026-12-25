/**
 * 振る舞いテスト: 画像の掃除の規則 (planImageSweep・recheckCandidate。#123)
 *
 * 仕様根拠:
 *   - ImageManagement.md の「置き場から消す」(IS-01〜IS-06)
 *   - MO の決め M1〜M3 (#123 の 8048295067): 1〜4 の場面とも後でまとめて消す。猶予は削除 1 時間・編集で外した画像 24 時間・
 *     指されたことの無い object 24 時間。履歴の URL は字のまま残し、画像は消す
 *   - #123 の PR-B のレビュー 1 回目の必須 1 (8069944501): 決まった形でない URL で指される object を、上限によらず消さない
 *   - #123 の PR-B のレビュー 2 回目の必須 1 (8071439338): 猶予は、key とスポットの組ごとに、その組の一番新しい写しで決め、
 *     スポットをまたいでは一番遅いものを取る (外さない編集の後の削除も、削除から 1 時間)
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
  recheckCandidate,
  type ImageSweepPlanInput,
} from '@/application/usecases/imageSweepPlan';

const BASE = 'https://r2.example.com';
const HOUR = 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 25, 12, 0, 0);
const url = (key: string) => `${BASE}/${key}`;
const obj = (key: string, ageMs: number): StoredImageObject => ({ key, lastModifiedMs: NOW - ageMs });
/** 履歴の写しの中の画像の 1 つ (spotId を渡さなければ、どれも同じスポットの写し) */
const hist = (
  key: string,
  agoMs: number,
  operation: HistoryImageReference['operation'],
  spotId = 'spot-1',
): HistoryImageReference => ({
  url: url(key),
  spotId,
  createdAtMs: NOW - agoMs,
  operation,
});
const base = ImagePublicUrl.parse(BASE)!;

function plan(
  objects: StoredImageObject[],
  snapshot: Partial<ImageReferenceSnapshot>,
  extra: Partial<Omit<ImageSweepPlanInput, 'objects' | 'snapshot'>> = {},
) {
  return planImageSweep({
    objects,
    snapshot: { readAt: '2026-12-25 12:00:00.000000', currentUrls: [], historyRefs: [], ...snapshot },
    imagePublicUrl: base,
    nowMs: NOW,
    missingLimit: null,
    ...extra,
  });
}

/** どの場面でも、今指されている画像を 1 つ置く (DB の画像が 0 の照らしに当たらないように) */
const LIVE = 'spots/1766600000000-live.jpg';
/** 古い名の形の key (#25 の前の上げ方。名前の英数字と . - のほかの字は _ になっている) */
const K = 'spots/1712345678901-PXL_20241005_093012345.NIGHT.jpg';
const CASE_VARIANT = url(K.replace('PXL', 'pxl'));

/** レビュー 1 回目の必須 1 の 10 通りの形 (どれも保存の検査 R-SV-09 を通る)。K を、字のままでない URL で指す */
const VARIANTS = [
  `${url(K)}?v=1`,
  `${url(K)}#x`,
  `${url(K)}/`,
  `${url(K)} `,
  url(K.replace('PXL_', 'PXL%5F')),
  url(K.replace('.NIGHT', '%2ENIGHT')),
  CASE_VARIANT,
  url(K.replace('spots/', 'spots//')),
  url(K.replace('spots/', 'spots/./')),
  url(K.replace('spots/', 'spots/x/../')),
];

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

    it('字のままでない 10 通りの形で指される object は、上限が 0・5・1000・照らさないのどれでも、候補にならないか止まる (必須 1)', () => {
      for (const variant of VARIANTS) {
        for (const missingLimit of [0, 5, 1000, null]) {
          const result = plan(
            [obj(LIVE, 100 * HOUR), obj(K, 100 * HOUR)],
            { currentUrls: [url(LIVE), variant] },
            { missingLimit },
          );
          const kIsCandidate = result.candidates.some((c) => c.key === K);
          const stopped = result.aborts.includes('noncanonical-reference');

          // 大小の字だけ違う形は、決まった形の key なので止めず、K を指されているとみなす。ほかの 9 通りは決まった形でないので止める
          const expected =
            variant === CASE_VARIANT ? { kIsCandidate: false, stopped: false } : { kIsCandidate, stopped: true };
          expect({ variant, missingLimit, kIsCandidate, stopped }).toEqual({ variant, missingLimit, ...expected });
        }
      }
    });

    it('大小の字だけ違う key は、どちらも指されているとみなす (安全な側)', () => {
      const result = plan([obj(LIVE, 100 * HOUR), obj('spots/a.jpg', 100 * HOUR), obj('spots/A.jpg', 100 * HOUR)], {
        currentUrls: [url(LIVE), url('spots/a.jpg')],
      });

      expect(result.candidates).toEqual([]);
      expect(result.counts.referencedObjects).toBe(3);
    });
  });

  describe('IS-02〜IS-04: 指されていない object の猶予', () => {
    it('IS-02: 削除で外れた画像は、写し (DELETE) から 1 時間で候補になる (場面 1)', () => {
      const key = 'spots/1766500000000-deleted.jpg';
      const at = (ago: number) =>
        plan([obj(LIVE, 99 * HOUR), obj(key, 99 * HOUR)], {
          currentUrls: [url(LIVE)],
          historyRefs: [hist(key, 90 * HOUR, 'INSERT'), hist(key, ago, 'DELETE')],
        });

      expect(IMAGE_SWEEP_GRACE_MS.deleted).toBe(1 * HOUR);
      expect(at(IMAGE_SWEEP_GRACE_MS.deleted - 1).candidates).toEqual([]);
      expect(at(IMAGE_SWEEP_GRACE_MS.deleted - 1).counts.withinGrace).toBe(1);
      const after = at(IMAGE_SWEEP_GRACE_MS.deleted);
      expect(after.candidates).toEqual([{ key, reason: 'deleted' }]);
      expect(after.counts).toMatchObject({ candidatesDeleted: 1, candidatesRemoved: 0, candidatesNeverReferenced: 0 });
    });

    it('IS-02: 作って 2 時間のスポットを削除しても、削除から 1 時間で候補になる (作るの写しは、外れた時刻ではない)', () => {
      const key = 'spots/1766500000000-young.jpg';
      const result = plan([obj(LIVE, 99 * HOUR), obj(key, 2 * HOUR)], {
        currentUrls: [url(LIVE)],
        historyRefs: [hist(key, 2 * HOUR, 'INSERT'), hist(key, IMAGE_SWEEP_GRACE_MS.deleted, 'DELETE')],
      });

      expect(result.candidates).toEqual([{ key, reason: 'deleted' }]);
    });

    it('IS-03: 編集で外した画像は、写し (UPDATE) から 24 時間で候補になる (場面 2)', () => {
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
      expect(at(24 * HOUR).candidates).toEqual([{ key, reason: 'removed' }]);
    });

    it('IS-03: 写しが INSERT だけ (履歴を書かずに手で外した形) も、編集で外したものと同じ 24 時間', () => {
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
      expect(old.candidates).toEqual([{ key, reason: 'never-referenced' }]);
    });

    it('置き場の最後の書き込みからも猶予を待つ (外れた後に書き直された object は、書き直しから数える)', () => {
      const key = 'spots/1766500000000-rewritten.jpg';
      const result = plan([obj(LIVE, 99 * HOUR), obj(key, 30 * 60 * 1000)], {
        currentUrls: [url(LIVE)],
        historyRefs: [hist(key, 50 * HOUR, 'DELETE')],
      });

      expect(result.candidates).toEqual([]);
      expect(result.counts.withinGrace).toBe(1);
    });

    it('スポットをまたいでは一番遅い期限まで待つ: 片方のスポットで編集で外した 2 時間後に、もう片方のスポットの削除から 61 分でも消さない (任意 1)', () => {
      const shared = 'spots/1766500000000-shared.jpg';
      const at = (removedAgo: number) =>
        plan([obj(LIVE, 99 * HOUR), obj(shared, 99 * HOUR)], {
          currentUrls: [url(LIVE)],
          historyRefs: [
            hist(shared, 90 * HOUR, 'INSERT', 'spot-a'),
            hist(shared, 90 * HOUR, 'INSERT', 'spot-b'),
            hist(shared, removedAgo, 'UPDATE', 'spot-a'), // spot-a で外した
            hist(shared, 61 * 60 * 1000, 'DELETE', 'spot-b'), // spot-b を消した (外した後)
          ],
        });

      expect(at(3 * HOUR + 1000).candidates).toEqual([]); // 編集で外した時刻から 24 時間まで待つ (削除の 1 時間に縮まない)
      expect(at(3 * HOUR + 1000).counts.withinGrace).toBe(1);
      expect(at(24 * HOUR - 1).candidates).toEqual([]);
      expect(at(24 * HOUR).candidates).toEqual([{ key: shared, reason: 'removed' }]);
    });

    it('同じスポットで、外さない編集 (題だけ) の後に削除したら、削除から 1 時間で候補になる (レビュー 2 回目の必須 1)', () => {
      const key = 'spots/1766500000000-edited-then-deleted.jpg';
      // 作る → 題だけ変える (変える前の行の写しも画像を持つ) → 削除
      const at = (editedAgo: number, deletedAgo: number) =>
        plan([obj(LIVE, 99 * HOUR), obj(key, 99 * HOUR)], {
          currentUrls: [url(LIVE)],
          historyRefs: [
            hist(key, 90 * HOUR, 'INSERT'),
            hist(key, editedAgo, 'UPDATE'),
            hist(key, deletedAgo, 'DELETE'),
          ],
        });

      // レビューで試した組 (編集 71 分前・削除 61 分前、編集 23 時間前・削除 22 時間前)
      expect(at(71 * 60 * 1000, 61 * 60 * 1000).candidates).toEqual([{ key, reason: 'deleted' }]);
      expect(at(23 * HOUR, 22 * HOUR).candidates).toEqual([{ key, reason: 'deleted' }]);
      // 削除から 1 時間の内は、まだ消さない
      expect(at(2 * HOUR, IMAGE_SWEEP_GRACE_MS.deleted - 1).candidates).toEqual([]);
      expect(at(2 * HOUR, IMAGE_SWEEP_GRACE_MS.deleted).candidates).toEqual([{ key, reason: 'deleted' }]);
    });

    it('作る → 題だけ変える → 画像を外す → 題だけ変える: 外してから 24 時間 (後の編集の写しはその画像を持たないので、延びも縮みもしない)', () => {
      const key = 'spots/1766500000000-removed-then-edited.jpg';
      const other = 'spots/1766500000001-other.jpg';
      // 後の題だけの変更の写し (変える前の行) は、外した後の行なので key を持たず、other だけを持つ
      const at = (removedAgo: number) =>
        plan([obj(LIVE, 99 * HOUR), obj(key, 99 * HOUR)], {
          currentUrls: [url(LIVE), url(other)],
          historyRefs: [
            hist(key, 90 * HOUR, 'INSERT'),
            hist(other, 90 * HOUR, 'INSERT'),
            hist(key, 50 * HOUR, 'UPDATE'), // 題だけ変える
            hist(other, 50 * HOUR, 'UPDATE'),
            hist(key, removedAgo, 'UPDATE'), // key を外す
            hist(other, removedAgo, 'UPDATE'),
            hist(other, 1 * HOUR, 'UPDATE'), // 題だけ変える (key を持たない)
          ],
        });

      expect(at(24 * HOUR - 1).candidates).toEqual([]);
      expect(at(24 * HOUR).candidates).toEqual([{ key, reason: 'removed' }]);
    });

    it('組の一番新しい写しは、時刻で決める (読む順によらない)', () => {
      const key = 'spots/1766500000000-order.jpg';
      const refs = [hist(key, 90 * HOUR, 'INSERT'), hist(key, 3 * HOUR, 'UPDATE'), hist(key, 61 * 60 * 1000, 'DELETE')];
      for (const historyRefs of [refs, [...refs].reverse(), [refs[2], refs[0], refs[1]]]) {
        const result = plan([obj(LIVE, 99 * HOUR), obj(key, 99 * HOUR)], { currentUrls: [url(LIVE)], historyRefs });
        expect(result.candidates).toEqual([{ key, reason: 'deleted' }]);
      }
    });

    it('時刻が同じ写しが 2 つあれば、長い猶予 (編集) で決める。読む順によらない (任意 1)', () => {
      const key = 'spots/1766500000000-tie.jpg';
      for (const historyRefs of [
        [hist(key, 2 * HOUR, 'DELETE'), hist(key, 2 * HOUR, 'UPDATE')],
        [hist(key, 2 * HOUR, 'UPDATE'), hist(key, 2 * HOUR, 'DELETE')],
      ]) {
        const result = plan([obj(LIVE, 99 * HOUR), obj(key, 99 * HOUR)], { currentUrls: [url(LIVE)], historyRefs });
        expect(result.candidates).toEqual([]);
      }
    });

    it('履歴の写しの URL は、ゆるく key に直して猶予に数える (決まった形でない形で指していた object も、外れた時刻から待つ)', () => {
      for (const variant of VARIANTS) {
        const result = plan([obj(LIVE, 99 * HOUR), obj(K, 99 * HOUR)], {
          currentUrls: [url(LIVE)],
          historyRefs: [{ url: variant, spotId: 'spot-1', createdAtMs: NOW - 2 * HOUR, operation: 'UPDATE' }],
        });
        expect({ variant, candidates: result.candidates }).toEqual({ variant, candidates: [] });
      }
    });

    it('時刻が読めない object (数でない) は、猶予の内として扱い、候補にしない', () => {
      const key = 'spots/1766500000000-nan.jpg';
      const result = plan([obj(LIVE, 99 * HOUR), { key, lastModifiedMs: Number.NaN }], { currentUrls: [url(LIVE)] });

      expect(result.candidates).toEqual([]);
    });

    it('候補は key の小さい順', () => {
      const result = plan([obj(LIVE, 99 * HOUR), obj('spots/b.jpg', 99 * HOUR), obj('spots/a.jpg', 99 * HOUR)], {
        currentUrls: [url(LIVE)],
      });

      expect(result.candidates.map((c) => c.key)).toEqual(['spots/a.jpg', 'spots/b.jpg']);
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

    it('公開の URL の下でも、後ろが決まった形の key でなければ止める (違う頭・二重の /・名前の外の字・段の重なり)', () => {
      for (const other of [
        `${BASE}/other/x.jpg`,
        `${BASE}//spots/x.jpg`,
        `${BASE}/spots/a b.jpg`,
        `${BASE}/spots/sub/x.jpg`,
        `${BASE}/spots/a%20b.jpg`,
      ]) {
        const result = plan([obj(LIVE, 99 * HOUR)], { currentUrls: [url(LIVE), other] });

        expect({ other, aborts: result.aborts }).toEqual({ other, aborts: ['noncanonical-reference'] });
        expect(result.counts.noncanonicalReferences).toBe(1);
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
          {
            url: 'https://old.example.org/spots/x.jpg',
            spotId: 'spot-1',
            createdAtMs: NOW - HOUR,
            operation: 'UPDATE',
          },
          { url: `${BASE}/other/x.jpg`, spotId: 'spot-1', createdAtMs: NOW - HOUR, operation: 'UPDATE' },
        ],
      });

      expect(result.aborts).toEqual([]);
      expect(result.candidates.map((c) => c.reason)).toEqual(['never-referenced']);
    });
  });
});

describe('IS-06: 消す直前の引き直し (recheckCandidate)', () => {
  it('今の画像も、読んだ後の写しも、その key を持たなければ free', () => {
    expect(recheckCandidate(K, { currentUrls: [url(LIVE)], historyUrls: [url('spots/other.jpg')] }, base)).toBe('free');
  });

  it('今の画像が、大小の字を除いて同じ key を指せば referenced', () => {
    expect(recheckCandidate(K, { currentUrls: [url(LIVE), url(K)], historyUrls: [] }, base)).toBe('referenced');
    expect(recheckCandidate(K, { currentUrls: [CASE_VARIANT], historyUrls: [] }, base)).toBe('referenced');
  });

  it('読んだ後の写しが、ゆるく直して同じ key を持てば referenced (指されて外れた。10 通りの形でも)', () => {
    for (const variant of VARIANTS) {
      const verdict = recheckCandidate(K, { currentUrls: [url(LIVE)], historyUrls: [variant] }, base);
      expect({ variant, verdict }).toEqual({ variant, verdict: 'referenced' });
    }
  });

  it('今の画像に、決まった形でない URL か公開の URL の下に無い URL があれば stop (読んだ後に入った形。そこで消すのをやめる)', () => {
    for (const variant of VARIANTS.filter((v) => v !== CASE_VARIANT)) {
      const verdict = recheckCandidate(K, { currentUrls: [url(LIVE), variant], historyUrls: [] }, base);
      expect({ variant, verdict }).toEqual({ variant, verdict: 'stop' });
    }
    expect(
      recheckCandidate(K, { currentUrls: ['https://images.example.org/spots/x.jpg'], historyUrls: [] }, base),
    ).toBe('stop');
  });
});
