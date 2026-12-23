// 回の分け方・台帳から SQL の値を作る・作り直しの照らし・消す key の並び (#24・#26 の段 4〜6)。純な関数。
import { createHash } from 'node:crypto';

const sha256 = (s) => createHash('sha256').update(s).digest('hex');

/** 公開の URL の頭 (…/spots/ の前まで)。台帳の全部の行で 1 種類であること */
export function publicBase(rows) {
  const bases = new Set(rows.map((r) => {
    const i = r.oldUrl.indexOf('/spots/');
    if (i <= 0) throw new Error('古い URL の形が違う');
    return r.oldUrl.slice(0, i);
  }));
  if (bases.size !== 1) throw new Error('公開の URL の頭が 1 種類でない');
  return [...bases][0];
}

/** spot ごとに台帳の行をまとめる (並びの位置の順)。位置が 0 から抜けなく並ぶこと */
export function groupBySpot(rows) {
  const m = new Map();
  for (const r of rows) {
    if (!m.has(r.spotId)) m.set(r.spotId, []);
    m.get(r.spotId).push(r);
  }
  for (const [id, list] of m) {
    list.sort((a, b) => a.index - b.index);
    list.forEach((r, i) => {
      if (r.index !== i) throw new Error(`spot の画像の並びの位置が抜けている (${list[0].n} 番の spot)`);
    });
    m.set(id, list);
  }
  return m;
}

/**
 * 回を決める。maxImages を渡すと、まだどの回にも入っていない spot を台帳の順に、画像の数の和が maxImages を超えない所まで採る (試しの回)。
 * rest を立てると、まだどの回にも入っていない spot を全部採る (残りの回)。返すのは spot の id の並び
 * @param {{n: number, spotId: string, index: number}[]} rows
 * @param {string[]} takenSpotIds
 * @param {{maxImages?: number, rest?: boolean}} opts
 */
export function planBatch(rows, takenSpotIds, { maxImages = 0, rest = false }) {
  const groups = groupBySpot(rows);
  const taken = new Set(takenSpotIds);
  const ids = [...groups.keys()].filter((id) => !taken.has(id)).sort((a, b) => groups.get(a)[0].n - groups.get(b)[0].n);
  if (rest) return ids;
  if (!(maxImages > 0)) throw new Error('maxImages か rest が要る');
  const out = [];
  let sum = 0;
  for (const id of ids) {
    const k = groups.get(id).length;
    if (sum + k > maxImages) break;
    out.push(id);
    sum += k;
  }
  if (out.length === 0) throw new Error('回に入る spot が無い');
  return out;
}

/** 回の SQL の値 (spot ごとの古い並びと新しい並び)。新しい URL は、公開の URL の頭 + 記録の新しい key */
export function itemsFor(rows, records, spotIds) {
  const base = publicBase(rows);
  const groups = groupBySpot(rows);
  return spotIds.map((id) => {
    const list = groups.get(id);
    if (!list) throw new Error('台帳に無い spot');
    return {
      spotId: id,
      oldImages: list.map((r) => r.oldUrl),
      newImages: list.map((r) => {
        const rec = records.get(r.n);
        if (!rec?.key) throw new Error(`${r.n} 番は描き直していない`);
        return `${base}/${rec.key}`;
      }),
      ns: list.map((r) => r.n),
    };
  });
}

/**
 * 作り直しの照らし: merge した commit の道具で作り直した記録 (rebuilt) が、レビューした出力の記録 (reviewed) と、
 * 番号ごとに出力の sha256・key・当てた範囲が同じで、版が commit と同じ・作業ツリーの差なしであること
 */
export function compareRuns({ rows, reviewed, rebuilt, commit }) {
  const r = { compared: 0, sameBytes: 0, missing: [], differ: [], keyDiff: [], manualDiff: [], versionBad: [] };
  for (const row of rows) {
    const a = reviewed.get(row.n);
    const b = rebuilt.get(row.n);
    if (!a || !b) { r.missing.push(row.n); continue; }
    r.compared++;
    if (a.sha256 === b.sha256) r.sameBytes++; else r.differ.push(row.n);
    if (a.key !== b.key) r.keyDiff.push(row.n);
    if (JSON.stringify(a.manual ?? []) !== JSON.stringify(b.manual ?? [])) r.manualDiff.push(row.n);
    if (!b.version || b.version.commit !== commit || b.version.dirty !== false) r.versionBad.push(row.n);
  }
  const ok = r.compared === rows.length && r.sameBytes === rows.length && !r.missing.length && !r.differ.length &&
    !r.keyDiff.length && !r.manualDiff.length && !r.versionBad.length && /^[0-9a-f]{40}$/.test(commit);
  return { ok, ...r };
}

/** 回の記録の hash (照らしの後に記録が変わっていないことを見る) */
export function recordsDigest(records, ns) {
  return sha256(ns.map((n) => `${n}:${records.get(n)?.sha256}:${records.get(n)?.key}`).join('\n'));
}

/** 消す古い key の並び (小さい順に並べた字) と、その sha256 (承認の照合に使う。key は公開の場に書かない) */
export function keyListDigest(keys) {
  const sorted = [...keys].sort();
  return { count: sorted.length, sha256: sha256(sorted.join('\n') + '\n'), text: sorted.join('\n') + '\n' };
}
