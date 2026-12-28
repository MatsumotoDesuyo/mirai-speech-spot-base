// 回の分け方・台帳から SQL の値を作る・作り直しの照らし・消す key の並び (#24・#26 の段 4〜6)。純な関数。
import { createHash } from 'node:crypto';

const sha256 = (s) => createHash('sha256').update(s).digest('hex');

/** 公開の URL の頭 (…/spots/ の前まで)。台帳の全部の行で 1 種類であること */
export function publicBase(rows) {
  const bases = new Set(
    rows.map((r) => {
      const i = r.oldUrl.indexOf('/spots/');
      if (i <= 0) throw new Error('古い URL の形が違う');
      return r.oldUrl.slice(0, i);
    }),
  );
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
    if (!a || !b) {
      r.missing.push(row.n);
      continue;
    }
    r.compared++;
    if (a.sha256 === b.sha256) r.sameBytes++;
    else r.differ.push(row.n);
    if (a.key !== b.key) r.keyDiff.push(row.n);
    if (JSON.stringify(a.manual ?? []) !== JSON.stringify(b.manual ?? [])) r.manualDiff.push(row.n);
    if (!b.version || b.version.commit !== commit || b.version.dirty !== false) r.versionBad.push(row.n);
  }
  const ok =
    r.compared === rows.length &&
    r.sameBytes === rows.length &&
    !r.missing.length &&
    !r.differ.length &&
    !r.keyDiff.length &&
    !r.manualDiff.length &&
    !r.versionBad.length &&
    /^[0-9a-f]{40}$/.test(commit);
  return { ok, ...r };
}

/** 回の記録の hash (照らしの後に記録が変わっていないことを見る) */
export function recordsDigest(records, ns) {
  return sha256(ns.map((n) => `${n}:${records.get(n)?.sha256}:${records.get(n)?.key}`).join('\n'));
}

/** key の並び (小さい順に並べた字) と、その sha256 (key は公開の場に書かない) */
export function keyListDigest(keys) {
  const sorted = [...keys].sort();
  return { count: sorted.length, sha256: sha256(sorted.join('\n') + '\n'), text: sorted.join('\n') + '\n' };
}

/**
 * key ごとの大きさと sha256 の並び (key の小さい順。1 行に `key<TAB>大きさ<TAB>sha256`) と、その sha256。
 * NAS の照らしを 1 本ずつにするためのもの。承認の hash (keyListDigest・approvalDigest) とは別 (承認の意味を変えない)。
 * 記録の無い枚・形の違う値があれば投げる (欠けた並びを書かない)
 * @param {{key: string, size: number, sha256: string}[]} entries
 */
export function keyDetailDigest(entries) {
  for (const e of entries) {
    if (typeof e.key !== 'string' || !/^[^\t\r\n]+$/.test(e.key)) throw new Error('key の形が違う');
    if (!Number.isInteger(e.size) || e.size < 0) throw new Error('大きさの記録が無いか、形が違う');
    if (typeof e.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(e.sha256))
      throw new Error('sha256 の記録が無いか、形が違う');
  }
  const sorted = [...entries].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const text = sorted.map((e) => `${e.key}\t${e.size}\t${e.sha256}`).join('\n') + '\n';
  return { count: sorted.length, sha256: sha256(text), text };
}

/**
 * 承認の照合に使う hash: 並びの種類 (old・new)、key の並びの sha256、台帳の sha256 をまとめたもの。
 * 消す・上げ直すの命令は、承認されたこの値を --confirm で受けたときだけ動く (並びか台帳が変われば値が変わる)
 */
export function approvalDigest({ kind, keys, manifestSha256 }) {
  if (kind !== 'old' && kind !== 'new') throw new Error('並びの種類が違う');
  const list = keyListDigest(keys);
  return {
    kind,
    count: list.count,
    keysSha256: list.sha256,
    manifestSha256,
    confirm: sha256(`${kind}\n${list.sha256}\n${manifestSha256}\n`),
    text: list.text,
  };
}

/**
 * 公開の一覧 (/api/spots の応答) を、回の spot ごとに見分ける。new: 並びが新しい並びと同じ、old: 古い並びと同じ、other: どちらでもない、
 * missing: 一覧に無い。あわせて、一覧の全部の spot の画像のうち、回の古い URL・新しい URL を指す数を数える
 */
export function classifySpots(publicSpots, items) {
  if (!Array.isArray(publicSpots)) throw new Error('一覧が配列でない');
  const byId = new Map(publicSpots.map((s) => [s.id, s]));
  const olds = new Set(items.flatMap((i) => i.oldImages));
  const news = new Set(items.flatMap((i) => i.newImages));
  const state = { new: [], old: [], other: [], missing: [] };
  for (const it of items) {
    const s = byId.get(it.spotId);
    if (!s) {
      state.missing.push(it.spotId);
      continue;
    }
    const imgs = JSON.stringify(s.images ?? []);
    if (imgs === JSON.stringify(it.newImages)) state.new.push(it.spotId);
    else if (imgs === JSON.stringify(it.oldImages)) state.old.push(it.spotId);
    else state.other.push(it.spotId);
  }
  let oldRefs = 0;
  let newRefs = 0;
  for (const s of publicSpots) {
    for (const u of s.images ?? []) {
      if (olds.has(u)) oldRefs++;
      if (news.has(u)) newRefs++;
    }
  }
  return { state, oldRefs, newRefs };
}
