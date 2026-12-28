// 台帳 (#24・#26)。作業のフォルダの manifest.jsonl (1 枚に 1 行) と、段ごとの記録 state/<段>.jsonl (足すだけ)。
// どの段も、済んだ行を記録で知って飛ばすので、途中で止まっても同じ命令で続きから流せる。
// 台帳と記録は作業 PC の上にだけ置く (spot の id と画像の対応を含むので、公開の場に出さない)。
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export const sha256 = (data) => createHash('sha256').update(data).digest('hex');

/** 公開の URL の key の形 (今ある画像の key は、英数字と . _ - だけ。ImagePublicUrl.ts の注) */
export const OLD_KEY_RE = /^spots\/\d{13}-[A-Za-z0-9._-]+$/;
/** 新しい key の形 (新しく上がる画像と同じ: spots/<時刻>-<乱数の名>.jpg。乱数の名は compressImage が付ける) */
export const NEW_KEY_RE =
  /^spots\/\d{13}-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{32})\.jpg$/;

/** 公開の一覧 (/api/spots の応答) から、1 枚に 1 行の台帳を作る。並びは spot の id の順、spot の中は画像の並びの順 */
export function buildManifest(spots) {
  if (!Array.isArray(spots)) throw new Error('一覧が配列でない');
  const rows = [];
  const sorted = [...spots].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const seen = new Set();
  for (const s of sorted) {
    if (typeof s.id !== 'string' || !Array.isArray(s.images)) throw new Error('一覧の行の形が違う');
    s.images.forEach((url, index) => {
      if (typeof url !== 'string') throw new Error('画像の URL が字でない');
      const i = url.indexOf('/spots/');
      const key = i >= 0 ? url.slice(i + 1) : '';
      if (!OLD_KEY_RE.test(key)) throw new Error(`key の形が見込みと違う (${rows.length + 1} 枚目)`);
      if (seen.has(url)) throw new Error(`同じ URL が 2 度ある (${rows.length + 1} 枚目)`);
      seen.add(url);
      const ext = key.slice(key.lastIndexOf('.') + 1).toLowerCase();
      rows.push({ n: rows.length + 1, spotId: s.id, index, oldUrl: url, oldKey: key, ext });
    });
  }
  return rows;
}

export function manifestPath(work) {
  return path.join(work, 'manifest.jsonl');
}

export function readJsonl(file) {
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l));
}

/** 字の全体を一時のファイルに書いてから名を替える (途中で止まっても、半端なファイルを残さない) */
export function writeAtomic(file, data) {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.part`;
  writeFileSync(tmp, data);
  renameSync(tmp, file);
}

export function readManifest(work) {
  const rows = readJsonl(manifestPath(work));
  if (rows.length === 0) throw new Error('台帳が無い (先に manifest)');
  return rows;
}

/** 段の記録を 1 行足す */
export function appendState(work, stage, record) {
  const dir = path.join(work, 'state');
  mkdirSync(dir, { recursive: true });
  appendFileSync(path.join(dir, `${stage}.jsonl`), JSON.stringify({ ...record, at: new Date().toISOString() }) + '\n');
}

/** 段の記録を、n ごとの最後の行にまとめて返す */
export function loadState(work, stage) {
  const map = new Map();
  for (const r of readJsonl(path.join(work, 'state', `${stage}.jsonl`))) map.set(r.n, r);
  return map;
}

/** 元の画像のファイル (取り込んだ中身は信頼しないデータ。in/ の下に、番号と拡張子だけの名で置く) */
export function inputFile(work, row) {
  const ext = ['jpg', 'jpeg', 'png'].includes(row.ext) ? row.ext : 'bin';
  return path.join(work, 'in', `${row.n}.${ext}`);
}

export function outputFile(work, n) {
  return path.join(work, 'out', `${n}.jpg`);
}

/** 新しい key (1 回だけ決め、記録に残して使い回す) */
export function newKeyOf(ms, name) {
  const key = `spots/${ms}-${name}`;
  if (!NEW_KEY_RE.test(key)) throw new Error('新しい key の形が見込みと違う');
  return key;
}

/**
 * 下見の箱 (review/boxes/<n>.json の中身) を、手で足す範囲 (applyP7 の BlurRegion) にする。
 * 顔は楕円、ナンバーと人だかりは角丸 (PR-3 の手でぼかすモードと同じ形)。箱の形が違うか、中の n がファイルの番号と違えば投げる
 */
export function regionsFromBoxes(j, n) {
  if (j.n !== undefined && j.n !== n) throw new Error(`下見の箱のファイルの n が番号と違う (${n} 番)`);
  const out = [];
  const add = (list, shape) => {
    for (const it of list ?? []) {
      const b = Array.isArray(it) ? it : it?.b;
      if (!Array.isArray(b) || b.length !== 4 || !b.every(Number.isFinite) || b[2] <= b[0] || b[3] <= b[1]) {
        throw new Error(`下見の箱の形が違う (${n} 番)`);
      }
      out.push({ x0: b[0], y0: b[1], x1: b[2], y1: b[3], shape });
    }
  };
  add(j.faces, 'ellipse');
  add(j.plates, 'roundedRect');
  add(j.crowds, 'roundedRect');
  return out;
}

/** 当てる範囲の並びの hash (記録の範囲と今の箱を照らす) */
export function regionsSha(regions) {
  return sha256(JSON.stringify(regions));
}

/** 記録が、どの範囲で作った出力か (前の版の記録には manualSha256 が無いので、manual から作る) */
export function recordRegionsSha(record) {
  return record.manualSha256 ?? regionsSha(record.manual ?? []);
}

/**
 * その画像を描き直すか (process の飛ばし方)。取っていなければ描き直さない。
 * 記録が無い・出力が無い・出力の sha256 が記録と違う・今の箱が記録の範囲と違う、のどれかなら描き直す
 */
export function needsProcess({ fetched, record, outputSha, regions }) {
  if (!fetched) return false;
  if (!record || !outputSha || outputSha !== record.sha256) return true;
  return recordRegionsSha(record) !== regionsSha(regions);
}

/**
 * 新しい key (1 回だけ決め、記録に残して使い回す)。記録に key があれば、それを返す (描き直し直しても替えない)。
 * 無ければ、時刻と compressImage が付けた名から作り、isNew を立てる (呼ぶ側が記録に足す)
 */
export function keyFor(keys, n, now, name) {
  const have = keys.get(n)?.key;
  if (have) return { key: have, isNew: false };
  return { key: newKeyOf(now, name), isNew: true };
}

/**
 * 今も失敗している番号 (成功の記録より後に失敗の記録があるもの、または成功の記録が無いもの)。
 * 記録の行の at (ISO の字) で前後を比べる
 */
export function currentFailures(successRows, errorRows) {
  const lastOk = new Map();
  for (const r of successRows) if (!lastOk.has(r.n) || lastOk.get(r.n) < r.at) lastOk.set(r.n, r.at);
  const failing = new Set();
  for (const e of errorRows) {
    const ok = lastOk.get(e.n);
    if (ok === undefined || ok < e.at) failing.add(e.n);
  }
  return [...failing].sort((a, b) => a - b);
}

/** 番号の並びを読む ("1,5,9-12") */
export function parseNumbers(text) {
  if (!text) return null;
  const out = new Set();
  for (const part of String(text).split(',')) {
    const m = part.trim().match(/^(\d+)(?:-(\d+))?$/);
    if (!m) throw new Error(`番号の形が違う: ${part}`);
    const a = Number(m[1]);
    const b = m[2] ? Number(m[2]) : a;
    for (let i = Math.min(a, b); i <= Math.max(a, b); i++) out.add(i);
  }
  return out;
}
