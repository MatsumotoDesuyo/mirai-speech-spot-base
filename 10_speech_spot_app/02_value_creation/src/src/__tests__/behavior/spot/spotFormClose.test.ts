/**
 * 振る舞いテスト: 投稿・編集の画面を閉じるときに、書いた中身を守る判定 (#130。#48 の J86)
 *
 * 仕様根拠:
 *   - SpotPosting の「閉じる」(書いた中身があるときは、外の押し・Esc・✕ で閉じる前に問う。中身が無ければすぐ閉じる)
 *   - SpotEditing の「閉じる」(編集は、元の値から変えたときだけ問う)
 *   - R-SV-11 (手でぼかす流れの間と、その後の守りの間は、閉じず、問いも出さない。PR #127)
 *
 * 部品 SpotFormSheet が使う純粋な関数 (src/lib/spotFormClose.ts) を留める。テストの環境は node (DOM は無い)。
 * 部品の配線 (外の押し・Esc・✕ が onOpenChange に来ること、問いの画面の形、Esc の押し続け、問いの間に手でぼかす流れが
 * 始まったら問いを閉じること、投稿・保存の後と「位置を調整」が問わずに閉じること) は、本物のブラウザで確かめた (#130 の PR の本文)。
 */
import { describe, it, expect } from 'vitest';
import {
  decideClose,
  hasUnsavedInput,
  initialFormValues,
  KEEP_EDITING_SHIELD_MS,
  type SpotFormValues,
} from '@/lib/spotFormClose';
import { BACKGROUND_CLOSE_SHIELD_MS } from '@/lib/lightboxBackground';
import { DEFAULT_BEST_TIME, DEFAULT_RATING } from '@/lib/constants';
import type { Spot } from '@/types/spot';

/** 作り物のスポット (編集の初めの値) */
function spot(overrides: Partial<Spot> = {}): Spot {
  return {
    id: 's1',
    title: '作り物の駅前',
    description: '作り物の説明',
    rating: 8,
    best_time: [9, 17],
    lat: 10,
    lng: 20,
    audience_attributes: ['学生', '社会人'],
    car_accessibility: 'brief_stop',
    images: ['https://example.invalid/a.jpg', 'https://example.invalid/b.jpg'],
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

/** 初めの値から、一部だけを替えた今の値 */
function changed(initial: SpotFormValues, overrides: Partial<SpotFormValues>): SpotFormValues {
  return { ...initial, ...overrides };
}

describe('initialFormValues', () => {
  it('SF-CL-01: 新規の初めの値は、空の既定 (題・説明は空、スコアは既定、時間帯・聴衆・画像は無し、選挙カーは未選択、位置の調整は無し)', () => {
    expect(initialFormValues(null)).toEqual({
      title: '',
      description: '',
      rating: DEFAULT_RATING,
      bestTime: DEFAULT_BEST_TIME,
      audienceAttributes: [],
      carAccessibility: '',
      images: [],
      locationOverride: null,
    });
    expect(initialFormValues(undefined)).toEqual(initialFormValues(null));
  });

  it('SF-CL-02: 編集の初めの値は、そのスポットの値 (説明・時間帯・聴衆が無いスポットは、空と既定にそろえる)', () => {
    expect(initialFormValues(spot())).toEqual({
      title: '作り物の駅前',
      description: '作り物の説明',
      rating: 8,
      bestTime: [9, 17],
      audienceAttributes: ['学生', '社会人'],
      carAccessibility: 'brief_stop',
      images: ['https://example.invalid/a.jpg', 'https://example.invalid/b.jpg'],
      locationOverride: null,
    });
    const bare = initialFormValues(spot({ description: null, best_time: null, audience_attributes: null, images: [] }));
    expect(bare.description).toBe('');
    expect(bare.bestTime).toEqual(DEFAULT_BEST_TIME);
    expect(bare.audienceAttributes).toEqual([]);
    expect(bare.images).toEqual([]);
  });
});

describe('hasUnsavedInput', () => {
  const NEW = initialFormValues(null);
  const EDIT = initialFormValues(spot());

  it('SF-CL-03: 新規で何も書いていない (初めの値のまま) なら、中身は無い', () => {
    expect(hasUnsavedInput(initialFormValues(null), NEW, false)).toBe(false);
  });

  it('SF-CL-04: 新規で、題・説明・スコア・時間帯・聴衆・選挙カー・画像・位置の調整の、どれか 1 つでも書けば、中身がある', () => {
    const cases: Partial<SpotFormValues>[] = [
      { title: '駅前' },
      { description: '駐車場あり' },
      { rating: 9 },
      { bestTime: [10] },
      { audienceAttributes: ['主婦'] },
      { carAccessibility: 'allowed' },
      { images: ['blob:http://127.0.0.1/x'] },
      { locationOverride: { lat: 10.5, lng: 20.5 } },
    ];
    for (const c of cases) {
      expect(hasUnsavedInput(changed(NEW, c), NEW, false), JSON.stringify(c)).toBe(true);
    }
  });

  it('SF-CL-05: 題・説明は字のまま比べる (空白だけでも中身がある)', () => {
    expect(hasUnsavedInput(changed(NEW, { title: ' ' }), NEW, false)).toBe(true);
    expect(hasUnsavedInput(changed(NEW, { description: '\n' }), NEW, false)).toBe(true);
  });

  it('SF-CL-06: 画像を処理している間 (選んだ画像が入りかけている) は、ほかが初めの値のままでも、中身がある', () => {
    expect(hasUnsavedInput(initialFormValues(null), NEW, true)).toBe(true);
    expect(hasUnsavedInput(initialFormValues(spot()), EDIT, true)).toBe(true);
  });

  it('SF-CL-07: 編集で、元の値から変えていなければ、中身は無い (元の値に中身があっても問わない)', () => {
    expect(hasUnsavedInput(initialFormValues(spot()), EDIT, false)).toBe(false);
  });

  it('SF-CL-08: 編集で、どれか 1 つでも元の値から変えれば、中身がある', () => {
    const cases: Partial<SpotFormValues>[] = [
      { title: '作り物の駅前 (東口)' },
      { description: '' },
      { rating: 7 },
      { bestTime: [9] },
      { audienceAttributes: ['学生'] },
      { carAccessibility: 'not_allowed' },
      { images: ['https://example.invalid/a.jpg'] },
      { images: ['https://example.invalid/a.jpg', 'https://example.invalid/b.jpg', 'blob:http://127.0.0.1/y'] },
      { locationOverride: { lat: 10.0001, lng: 20 } },
    ];
    for (const c of cases) {
      expect(hasUnsavedInput(changed(EDIT, c), EDIT, false), JSON.stringify(c)).toBe(true);
    }
  });

  it('SF-CL-09: 画像の並べ替えは、中身の違い (並びのまま比べる)', () => {
    expect(
      hasUnsavedInput(
        changed(EDIT, { images: ['https://example.invalid/b.jpg', 'https://example.invalid/a.jpg'] }),
        EDIT,
        false,
      ),
    ).toBe(true);
  });

  it('SF-CL-10: 時間帯と聴衆は、選んだ物の集まりで比べる (押して外して押し直した順の違いは、中身の違いでない)', () => {
    expect(hasUnsavedInput(changed(EDIT, { bestTime: [17, 9] }), EDIT, false)).toBe(false);
    expect(hasUnsavedInput(changed(EDIT, { audienceAttributes: ['社会人', '学生'] }), EDIT, false)).toBe(false);
    // 数が同じでも、物が違えば違い (同じ物を 2 つ持つ形も、違いにする)
    expect(hasUnsavedInput(changed(EDIT, { bestTime: [9, 9] }), EDIT, false)).toBe(true);
    expect(hasUnsavedInput(changed(EDIT, { audienceAttributes: ['学生', '主婦'] }), EDIT, false)).toBe(true);
  });

  it('SF-CL-11: 替えてから元に戻したときは、中身は無い (値で比べる)', () => {
    const back = changed(EDIT, { title: EDIT.title, images: [...EDIT.images], bestTime: [...EDIT.bestTime] });
    expect(hasUnsavedInput(back, EDIT, false)).toBe(false);
    // 位置の調整も、値で比べる (緯度・経度のどちらが違っても違い)
    const adjusted = changed(EDIT, { locationOverride: { lat: 10.5, lng: 20.5 } });
    expect(hasUnsavedInput(changed(adjusted, { locationOverride: { lat: 10.5, lng: 20.5 } }), adjusted, false)).toBe(
      false,
    );
    expect(hasUnsavedInput(changed(adjusted, { locationOverride: { lat: 10.5, lng: 20.6 } }), adjusted, false)).toBe(
      true,
    );
    expect(hasUnsavedInput(changed(adjusted, { locationOverride: { lat: 10.6, lng: 20.5 } }), adjusted, false)).toBe(
      true,
    );
    expect(hasUnsavedInput(changed(adjusted, { locationOverride: null }), adjusted, false)).toBe(true);
  });

  it('SF-CL-12: 共有パスコードは、判定の値に入らない (パスコードだけを打っても、問わない)', () => {
    expect(Object.keys(NEW).sort()).toEqual([
      'audienceAttributes',
      'bestTime',
      'carAccessibility',
      'description',
      'images',
      'locationOverride',
      'rating',
      'title',
    ]);
  });
});

describe('decideClose', () => {
  const base = { open: true, shield: false, submitting: false, unsaved: false };

  it('SF-CL-13: 中身が無ければ、すぐ閉じる。中身があれば、問う', () => {
    expect(decideClose(base)).toBe('close');
    expect(decideClose({ ...base, unsaved: true })).toBe('ask');
  });

  it('SF-CL-14: 手でぼかす流れの間と、その後の守りの間は、中身があっても無くても、閉じず、問いも出さない (PR #127)', () => {
    expect(decideClose({ ...base, shield: true })).toBe('ignore');
    expect(decideClose({ ...base, shield: true, unsaved: true })).toBe('ignore');
  });

  it('SF-CL-15: 投稿・保存を送っている間は、閉じず、問いも出さない (送信は閉じても裏で続くため)', () => {
    expect(decideClose({ ...base, submitting: true })).toBe('ignore');
    expect(decideClose({ ...base, submitting: true, unsaved: true })).toBe('ignore');
  });

  it('SF-CL-16: 開いていない (閉じる途中を含む) ときは、何もしない', () => {
    expect(decideClose({ ...base, open: false })).toBe('ignore');
    expect(decideClose({ ...base, open: false, unsaved: true })).toBe('ignore');
  });
});

describe('KEEP_EDITING_SHIELD_MS', () => {
  it('SF-CL-17: 「続ける」の後の覆いは、ダブルタップとダブルクリック (Windows の既定で 500 ms まで) の 2 回目を覆い、長すぎない (拡大表示を閉じた後の覆いと同じ 500 ms)', () => {
    expect(KEEP_EDITING_SHIELD_MS).toBe(BACKGROUND_CLOSE_SHIELD_MS);
    expect(KEEP_EDITING_SHIELD_MS).toBe(500);
  });
});
