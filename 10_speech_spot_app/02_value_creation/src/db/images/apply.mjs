#!/usr/bin/env node
// 既にある画像を本番に替える道具 (#24・#26 の段 4〜6 と、その戻す手)。使い方と、本番に書く手 (誰が・どの順で・戻す手) は README.md。
//   node db/images/apply.mjs <命令> --work <作り直しのフォルダ> [...]
// 命令: compare / plan / sql / upload / check-public / diff / keys / delete / restore-old / delete-new / status
// - 読むのは、tools/existing-images の作業のフォルダ (台帳・記録・出力)。merge した commit の道具で作り直したフォルダを使う。
// - 本番に書くのは upload・delete・restore-old・delete-new (R2) だけ。どれも、その前に MO の承認を得る。
//   消す・上げ直すの 3 つは、承認された並びの hash (keys が出す confirm) を --confirm で受けたときだけ動く。
//   DB は、この道具からは書かない (sql が SQL のファイルを作り、platform の人が本番の DB に流す)。
// - 公開の場に出してよいのは数と hash だけ。URL・key・spot の id は、作業のフォルダと、作った SQL のファイルの中だけにある。
//   誤りの字からも、置き場の口・ホストの名・URL を外す。
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  inputFile,
  loadState,
  manifestPath,
  readManifest,
  recordRegionsSha,
  regionsFromBoxes,
  regionsSha,
} from '../../tools/existing-images/lib/ledger.mjs';
import {
  approvalDigest,
  classifySpots,
  compareRuns,
  itemsFor,
  keyDetailDigest,
  planBatch,
  publicBase,
  recordsDigest,
} from './lib/batch.mjs';
import {
  cleanMessage,
  clientFromEnv,
  deleteVerified,
  headObject,
  md5Hex,
  objectMatches,
  putVerified,
} from './lib/r2.mjs';
import { batchSql, verifySql } from './lib/sql.mjs';

const sha256 = (data) => createHash('sha256').update(data).digest('hex');
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const BATCH_RE = /^[A-Za-z0-9-]{1,20}$/;
const SPOT_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function parseArgs(argv) {
  const [cmd, ...rest] = argv;
  const opts = {};
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (!a.startsWith('--')) throw new Error(`引数の形が違う: ${a}`);
    const v = rest[i + 1] && !rest[i + 1].startsWith('--') ? rest[++i] : true;
    opts[a.slice(2)] = v;
  }
  return { cmd, opts };
}

function need(opts, name) {
  if (!opts[name] || opts[name] === true) throw new Error(`--${name} が要る`);
  return opts[name];
}

function writeAtomic(file, data) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(`${file}.part`, data);
  renameSync(`${file}.part`, file);
}

function append(work, stage, record) {
  mkdirSync(path.join(work, 'state'), { recursive: true });
  appendFileSync(
    path.join(work, 'state', `${stage}.jsonl`),
    JSON.stringify({ ...record, at: new Date().toISOString() }) + '\n',
  );
}

const manifestSha = (work) => sha256(readFileSync(manifestPath(work)));

function batchNames(work) {
  const f = path.join(work, 'batches', 'index.txt');
  return existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean) : [];
}

function readBatch(work, name) {
  const f = path.join(work, 'batches', `${name}.json`);
  if (!existsSync(f)) throw new Error(`回 ${name} が無い (先に plan)`);
  return JSON.parse(readFileSync(f, 'utf8'));
}

/**
 * 門: 作り直しの照らし (compare) が通っていて、その後に台帳・記録・出力・下見の箱が変わっていないこと。回の番号だけを見る
 */
function gate(work, ns) {
  const f = path.join(work, 'state', 'compare.json');
  if (!existsSync(f)) throw new Error('作り直しの照らし (compare) がまだ');
  const cmp = JSON.parse(readFileSync(f, 'utf8'));
  if (!cmp.ok) throw new Error('作り直しの照らし (compare) が通っていない');
  if (manifestSha(work) !== cmp.manifestSha256) throw new Error('照らしの後に台帳が変わった (compare をやり直す)');
  const rows = readManifest(work);
  const records = loadState(work, 'process');
  if (
    recordsDigest(
      records,
      rows.map((r) => r.n),
    ) !== cmp.recordsDigest
  )
    throw new Error('照らしの後に記録が変わった (compare をやり直す)');
  for (const n of ns) {
    const rec = records.get(n);
    const out = path.join(work, 'out', `${n}.jpg`);
    if (!existsSync(out) || sha256(readFileSync(out)) !== rec.sha256) throw new Error(`${n} 番の出力が記録と違う`);
    const boxFile = path.join(work, 'review', 'boxes', `${n}.json`);
    const regions = existsSync(boxFile) ? regionsFromBoxes(JSON.parse(readFileSync(boxFile, 'utf8')), n) : [];
    if (regionsSha(regions) !== recordRegionsSha(rec)) throw new Error(`${n} 番の下見の箱が、出力を作った記録と違う`);
  }
  // 古い key と新しい key が重ならない (台帳の古い key を書き換えて新しい object を消す形を止める)
  const newKeys = new Set([...records.values()].map((r) => r.key));
  if (rows.some((r) => newKeys.has(r.oldKey))) throw new Error('古い key と新しい key が重なる');
  return { rows, records, cmp };
}

/** 回の古い key・新しい key の並びと、承認の照合の hash */
function batchKeys(work, batch, records) {
  const rows = readManifest(work).filter((r) => batch.ns.includes(r.n));
  const mSha = manifestSha(work);
  return {
    rows,
    old: approvalDigest({ kind: 'old', keys: rows.map((r) => r.oldKey), manifestSha256: mSha }),
    new: approvalDigest({ kind: 'new', keys: rows.map((r) => records.get(r.n).key), manifestSha256: mSha }),
  };
}

/** 公開の一覧を 1 回 GET して、回の spot を見分ける (値は出さない) */
async function readPublic(work, batch, records, origin) {
  if (!/^https?:\/\/[^/]+\/?$/.test(origin)) throw new Error('--origin はアプリの origin (http(s)://ホスト) の形');
  const res = await fetch(new URL('/api/spots', origin), {
    headers: { Accept: 'application/json' },
    redirect: 'error',
  });
  if (!res.ok) throw new Error(`公開の一覧の GET が ${res.status}`);
  const spots = await res.json();
  const items = itemsFor(readManifest(work), records, batch.spotIds);
  return { ...classifySpots(spots, items), items };
}

/** 口と宛先を作り、どちらを向くかを 1 行出す (値は出さない) */
function openR2() {
  const r2 = clientFromEnv();
  log(`宛先: ${r2.kind}、宛先の印 ${r2.dest}`);
  return r2;
}

// --- compare: merge した commit の道具で作り直したフォルダ (--work) を、レビューした出力のフォルダ (--reviewed) と照らす ---
function cmdCompare(opts) {
  const work = path.resolve(need(opts, 'work'));
  const reviewed = path.resolve(need(opts, 'reviewed'));
  const commit = need(opts, 'commit');
  const rows = readManifest(work);
  if (readFileSync(manifestPath(work), 'utf8') !== readFileSync(manifestPath(reviewed), 'utf8'))
    throw new Error('台帳が違う');
  const rebuilt = loadState(work, 'process');
  const r = compareRuns({ rows, reviewed: loadState(reviewed, 'process'), rebuilt, commit });
  let filesSame = 0;
  for (const row of rows) {
    const a = path.join(reviewed, 'out', `${row.n}.jpg`);
    const b = path.join(work, 'out', `${row.n}.jpg`);
    if (existsSync(a) && existsSync(b) && sha256(readFileSync(a)) === sha256(readFileSync(b))) filesSame++;
  }
  const ok = r.ok && filesSame === rows.length;
  const out = {
    ok,
    commit,
    compared: r.compared,
    sameBytes: r.sameBytes,
    filesSame,
    missing: r.missing.length,
    differ: r.differ.length,
    keyDiff: r.keyDiff.length,
    manualDiff: r.manualDiff.length,
    versionBad: r.versionBad.length,
    recordsDigest: recordsDigest(
      rebuilt,
      rows.map((x) => x.n),
    ),
    manifestSha256: manifestSha(work),
    at: new Date().toISOString(),
  };
  writeAtomic(path.join(work, 'state', 'compare.json'), JSON.stringify(out, null, 1));
  console.log(JSON.stringify(out, null, 1));
  if (!ok) process.exitCode = 3;
}

// --- plan: 回を決める (試しの回: --max-images N、残りの回: --rest、spot を選んだ回: --spots-file <spot の id の並び> [--redo]) ---
function cmdPlan(opts) {
  const work = path.resolve(need(opts, 'work'));
  const name = need(opts, 'batch');
  if (!BATCH_RE.test(name)) throw new Error('回の名の形が違う');
  const rows = readManifest(work);
  const names = batchNames(work);
  if (names.includes(name)) throw new Error(`回 ${name} は既にある`);
  const taken = names.flatMap((n) => readBatch(work, n).spotIds);
  let spotIds;
  if (opts['spots-file']) {
    // 止まった回の一部の spot だけをやり直すとき (diff が書く並び)。ほかの回に入っている spot は --redo のときだけ受ける
    const list = readFileSync(path.resolve(opts['spots-file']), 'utf8')
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    const known = new Set(rows.map((r) => r.spotId));
    for (const id of list) {
      if (!SPOT_ID_RE.test(id) || !known.has(id)) throw new Error('spot の並びに、台帳に無い spot か形の違う行がある');
      if (taken.includes(id) && opts.redo !== true)
        throw new Error('ほかの回に入っている spot がある (やり直すなら --redo)');
    }
    spotIds = [...new Set(list)];
  } else {
    spotIds = planBatch(rows, taken, { maxImages: Number(opts['max-images']) || 0, rest: opts.rest === true });
  }
  if (spotIds.length === 0) throw new Error('回に入る spot が無い (どの spot も、もうほかの回にある)');
  const set = new Set(spotIds);
  const ns = rows
    .filter((r) => set.has(r.spotId))
    .map((r) => r.n)
    .sort((a, b) => a - b);
  gate(work, ns);
  writeAtomic(
    path.join(work, 'batches', `${name}.json`),
    JSON.stringify(
      {
        batch: name,
        spotIds,
        ns,
        spots: spotIds.length,
        images: ns.length,
        redo: opts.redo === true,
        at: new Date().toISOString(),
      },
      null,
      1,
    ),
  );
  writeAtomic(path.join(work, 'batches', 'index.txt'), [...names, name].join('\n') + '\n');
  log(`回 ${name}: spot ${spotIds.length}、画像 ${ns.length}`);
}

// --- sql: 回の SQL (前向き・逆向き・照らし) をファイルに書く。数と hash だけを出す ---
function cmdSql(opts) {
  const work = path.resolve(need(opts, 'work'));
  const name = need(opts, 'batch');
  const outDir = path.resolve(need(opts, 'out-dir'));
  const batch = readBatch(work, name);
  const { rows, records, cmp } = gate(work, batch.ns);
  const items = itemsFor(rows, records, batch.spotIds);
  const header = `作り直しの照らし: commit ${cmp.commit.slice(0, 12)}、${cmp.compared} 枚が同じ。台帳の sha256 の頭 ${cmp.manifestSha256.slice(0, 12)}。作った時刻 ${new Date().toISOString()}`;
  const fwd = batchSql({ batch: name, items, header });
  const rev = batchSql({ batch: name, items, reverse: true, header });
  const ver = verifySql({ batch: name, items });
  const files = { forward: fwd.sql, reverse: rev.sql, verify: ver };
  const out = { batch: name, spots: fwd.spots, images: fwd.images, files: {} };
  for (const [k, text] of Object.entries(files)) {
    const f = path.join(outDir, `${name}.${k}.sql`);
    writeAtomic(f, text);
    out.files[k] = { file: path.basename(f), bytes: Buffer.byteLength(text), sha256: sha256(text) };
  }
  out.expectBefore = {
    batch_spots: fwd.spots,
    batch_images_total: fwd.images,
    batch_images_new: 0,
    batch_images_old: fwd.images,
    old_in_spots: fwd.images,
    new_in_history: 0,
    new_in_history_all: 0,
    old_in_history_all: 'old_in_history と同じ (多ければ PM に返す)',
  };
  out.expectAfter = {
    batch_spots: fwd.spots,
    batch_images_total: fwd.images,
    batch_images_new: fwd.images,
    batch_images_old: 0,
    old_in_spots: 0,
    old_in_history: fwd.images,
    new_in_history: 'old_in_history の流す前の数',
    old_in_history_all: 'old_in_history と同じ (多ければ PM に返す)',
    new_in_history_all: 'new_in_history と同じ',
  };
  writeAtomic(path.join(outDir, `${name}.summary.json`), JSON.stringify(out, null, 1));
  console.log(JSON.stringify(out, null, 1));
}

// --- upload (段 4): 回の出力を、新しい key で R2 に上げる (足すだけ)。毎回、置き場を読む (手元の記録には頼らない) ---
async function cmdUpload(opts) {
  const work = path.resolve(need(opts, 'work'));
  const batch = readBatch(work, need(opts, 'batch'));
  const { records } = gate(work, batch.ns);
  log(`上げる: 回 ${batch.batch} の ${batch.ns.length} 枚 (どれも先に置き場を読む)`);
  if (opts['dry-run']) return;
  const r2 = openR2();
  const count = { uploaded: 0, already: 0, failed: 0 };
  for (const n of batch.ns) {
    const rec = records.get(n);
    try {
      const r = await putVerified(r2, rec.key, readFileSync(path.join(work, 'out', `${n}.jpg`)), 'image/jpeg');
      append(work, 'upload', { n, key: rec.key, result: r.result, md5: r.md5, dest: r2.dest });
      count[r.result]++;
    } catch (e) {
      append(work, 'upload-error', { n, error: cleanMessage(e.message).slice(0, 200), dest: r2.dest });
      count.failed++;
    }
  }
  log(JSON.stringify(count));
  if (count.failed) process.exitCode = 3;
}

// --- check-public: 新しい公開の URL を GET し、200・image/jpeg・中身の sha256 が記録と同じかを数える (段 4 の前。鍵は要らない) ---
async function cmdCheckPublic(opts) {
  const work = path.resolve(need(opts, 'work'));
  const batch = readBatch(work, need(opts, 'batch'));
  const { rows, records } = gate(work, batch.ns);
  const base = publicBase(rows);
  const r = { checked: 0, ok: 0, notOk: 0, wrongStatus: 0, wrongType: 0, wrongHash: 0 };
  for (const n of batch.ns) {
    r.checked++;
    try {
      const res = await fetch(`${base}/${records.get(n).key}`, { redirect: 'error', cache: 'no-store' });
      const body = Buffer.from(await res.arrayBuffer());
      const type = (res.headers.get('content-type') || '').split(';')[0].trim();
      if (res.status !== 200) r.wrongStatus++;
      else if (type !== 'image/jpeg') r.wrongType++;
      else if (sha256(body) !== records.get(n).sha256) r.wrongHash++;
      else {
        r.ok++;
        continue;
      }
    } catch {
      r.wrongStatus++;
    }
    r.notOk++;
  }
  console.log(JSON.stringify({ batch: batch.batch, ...r }));
  if (r.notOk) process.exitCode = 3;
}

// --- diff: 公開の一覧を読み、回の spot を new・old・other・missing に見分ける。spot の id の並びは作業のフォルダにだけ書く ---
async function cmdDiff(opts) {
  const work = path.resolve(need(opts, 'work'));
  const batch = readBatch(work, need(opts, 'batch'));
  const { records } = gate(work, batch.ns);
  const p = await readPublic(work, batch, records, need(opts, 'origin'));
  for (const [k, list] of Object.entries(p.state)) {
    writeAtomic(
      path.join(work, 'batches', `${batch.batch}.diff.${k}.txt`),
      list.join('\n') + (list.length ? '\n' : ''),
    );
  }
  console.log(
    JSON.stringify({
      batch: batch.batch,
      new: p.state.new.length,
      old: p.state.old.length,
      other: p.state.other.length,
      missing: p.state.missing.length,
      oldRefs: p.oldRefs,
      newRefs: p.newRefs,
    }),
  );
}

// --- keys: 回の古い key・新しい key の並びを作業のフォルダに書き、数・大きさの和・承認の照合の hash (confirm) を出す。
//     別に、key ごとの大きさと sha256 の並び (<回>.<old|new>-keys.detail.tsv。NAS の照らしを 1 本ずつにする) も書き、その hash も出す。
//     古い object の値は取り込んだときの記録 (state/fetch.jsonl)、新しい object の値は出力の記録 (state/process.jsonl) を台帳と結んで作る。
//     書く前に、元の画像 (in/) と出力 (out/) のファイルそのものを計って記録と照らし、違えばどのファイルも書かずに止まる
//     (戻す手 restore-old の拠り所の元の画像が壊れていることを、消す承認の前に見つける) ---
function cmdKeys(opts) {
  const work = path.resolve(need(opts, 'work'));
  const batch = readBatch(work, need(opts, 'batch'));
  const { records } = gate(work, batch.ns);
  const k = batchKeys(work, batch, records);
  const fetched = loadState(work, 'fetch');
  const bytes = {
    old: k.rows.reduce((s, r) => s + (fetched.get(r.n)?.size ?? 0), 0),
    new: k.rows.reduce((s, r) => s + (records.get(r.n)?.size ?? 0), 0),
  };
  // ファイルそのものと記録を照らす (大きさと sha256)。数だけを出す
  let inBad = 0;
  let outBad = 0;
  for (const r of k.rows) {
    const f = fetched.get(r.n);
    const inPath = inputFile(work, r);
    const inBuf = existsSync(inPath) ? readFileSync(inPath) : null;
    if (!f || !inBuf || inBuf.length !== f.size || sha256(inBuf) !== f.sha256) inBad++;
    const rec = records.get(r.n);
    const outPath = path.join(work, 'out', `${r.n}.jpg`);
    const outBuf = existsSync(outPath) ? readFileSync(outPath) : null;
    if (!outBuf || outBuf.length !== rec.size || sha256(outBuf) !== rec.sha256) outBad++;
  }
  if (inBad || outBad)
    throw new Error(
      `元の画像か出力のファイルが、記録と違う (元の画像 ${inBad} 枚・出力 ${outBad} 枚)。どのファイルも書かない`,
    );
  // 先に両方の detail を作る (記録の欠けがあれば、どのファイルも書かずに止まる)
  const detail = {
    old: keyDetailDigest(
      k.rows.map((r) => ({ key: r.oldKey, size: fetched.get(r.n)?.size, sha256: fetched.get(r.n)?.sha256 })),
    ),
    new: keyDetailDigest(
      k.rows.map((r) => ({ key: records.get(r.n).key, size: records.get(r.n).size, sha256: records.get(r.n).sha256 })),
    ),
  };
  const out = { batch: batch.batch };
  for (const kind of ['old', 'new']) {
    const d = k[kind];
    const f = path.join(work, 'batches', `${batch.batch}.${kind}-keys.txt`);
    writeAtomic(f, d.text);
    writeAtomic(path.join(work, 'batches', `${batch.batch}.${kind}-keys.detail.tsv`), detail[kind].text);
    out[kind] = {
      count: d.count,
      bytes: bytes[kind],
      keysSha256: d.keysSha256,
      manifestSha256: d.manifestSha256,
      confirm: d.confirm,
      detailSha256: detail[kind].sha256,
    };
  }
  console.log(JSON.stringify(out, null, 1));
}

/** 消す・上げ直すの前の照合。--confirm が承認された hash と違えば、置き場に何も送らずに止まる (dry-run の印を出す) */
function confirmOrStop(opts, d, what) {
  if (opts.confirm !== d.confirm) {
    console.log(
      JSON.stringify({
        dryRun: true,
        what,
        kind: d.kind,
        count: d.count,
        confirm: d.confirm,
        note: '動かすには --confirm <この confirm>',
      }),
    );
    if (opts.confirm) process.exitCode = 3;
    return false;
  }
  return true;
}

// --- delete (段 6): 回の古い object を消す。直前に、公開の一覧と、置き場の新しい object の中身を読む ---
async function cmdDelete(opts) {
  const work = path.resolve(need(opts, 'work'));
  const batch = readBatch(work, need(opts, 'batch'));
  const origin = need(opts, 'origin');
  const { records } = gate(work, batch.ns);
  const k = batchKeys(work, batch, records);
  if (!confirmOrStop(opts, k.old, 'delete')) return;
  // 直前の読み 1: 公開の一覧で、回の spot が全部新しい並びで、古い URL を指す画像が 0
  const p = await readPublic(work, batch, records, origin);
  if (p.oldRefs !== 0 || p.state.new.length !== batch.spotIds.length) {
    throw new Error(
      `公開の一覧が、まだ新しい並びになっていない (古い URL ${p.oldRefs}、新しい並びの spot ${p.state.new.length}/${batch.spotIds.length})。消さない`,
    );
  }
  // 直前の読み 2: 新しい object が全部あり、大きさと md5 が出力と同じ
  const r2 = openR2();
  let newBad = 0;
  for (const n of batch.ns) {
    const buf = readFileSync(path.join(work, 'out', `${n}.jpg`));
    if (!(await objectMatches(r2, records.get(n).key, buf.length, md5Hex(buf)))) newBad++;
  }
  if (newBad) throw new Error(`新しい object が無いか中身が違う (${newBad} 枚)。消さない`);
  const count = { deleted: 0, gone: 0, failed: 0 };
  for (const r of k.rows) {
    try {
      const d = await deleteVerified(r2, r.oldKey);
      append(work, 'delete', { n: r.n, result: d.result, dest: r2.dest });
      count[d.result]++;
    } catch (e) {
      append(work, 'delete-error', { n: r.n, error: cleanMessage(e.message).slice(0, 200), dest: r2.dest });
      count.failed++;
    }
  }
  // 直後の読み: 古い object がどれも読めない
  let stillThere = 0;
  for (const r of k.rows) if ((await headObject(r2, r.oldKey)).exists) stillThere++;
  log(JSON.stringify({ ...count, stillThere }));
  if (count.failed || stillThere) process.exitCode = 3;
}

// --- restore-old (段 6 の戻す手): 消した古い object を、作業のフォルダの元 (in/) から同じ key で上げ直す ---
async function cmdRestoreOld(opts) {
  const work = path.resolve(need(opts, 'work'));
  const batch = readBatch(work, need(opts, 'batch'));
  const { records } = gate(work, batch.ns);
  const k = batchKeys(work, batch, records);
  if (!confirmOrStop(opts, k.old, 'restore-old')) return;
  const fetched = loadState(work, 'fetch');
  const r2 = openR2();
  const count = { uploaded: 0, already: 0, failed: 0 };
  for (const r of k.rows) {
    try {
      const f = fetched.get(r.n);
      const file = path.join(work, 'in', `${r.n}.${['jpg', 'jpeg', 'png'].includes(r.ext) ? r.ext : 'bin'}`);
      const buf = readFileSync(file);
      if (!f || sha256(buf) !== f.sha256) throw new Error('元の画像が、取り込んだときの記録と違う');
      const res = await putVerified(r2, r.oldKey, buf, f.type || 'application/octet-stream');
      append(work, 'restore-old', { n: r.n, result: res.result, dest: r2.dest });
      count[res.result]++;
    } catch (e) {
      append(work, 'restore-old-error', { n: r.n, error: cleanMessage(e.message).slice(0, 200), dest: r2.dest });
      count.failed++;
    }
  }
  log(JSON.stringify(count));
  if (count.failed) process.exitCode = 3;
}

// --- delete-new (段 4 の戻す手・中身が欠けたときの抜ける手): 回の新しい object を消す。公開の一覧に回の spot が全部あり、新しい URL を 1 つも指さないときだけ ---
async function cmdDeleteNew(opts) {
  const work = path.resolve(need(opts, 'work'));
  const batch = readBatch(work, need(opts, 'batch'));
  const origin = need(opts, 'origin');
  const { records } = gate(work, batch.ns);
  const k = batchKeys(work, batch, records);
  if (!confirmOrStop(opts, k.new, 'delete-new')) return;
  const p = await readPublic(work, batch, records, origin);
  // 回の spot が一覧に全部ある (空の一覧・違う origin・欠けた一覧で、「新しい URL を指さない」を通さない)
  if (p.state.missing.length !== 0)
    throw new Error(
      `公開の一覧に、回の spot が全部は無い (無い spot ${p.state.missing.length}/${batch.spotIds.length})。消さない`,
    );
  if (p.newRefs !== 0) throw new Error(`公開の一覧が、回の新しい URL を指している (${p.newRefs})。消さない`);
  const r2 = openR2();
  const count = { deleted: 0, gone: 0, failed: 0 };
  for (const n of batch.ns) {
    try {
      const d = await deleteVerified(r2, records.get(n).key);
      append(work, 'delete-new', { n, result: d.result, dest: r2.dest });
      count[d.result]++;
    } catch (e) {
      append(work, 'delete-new-error', { n, error: cleanMessage(e.message).slice(0, 200), dest: r2.dest });
      count.failed++;
    }
  }
  log(JSON.stringify(count));
  if (count.failed) process.exitCode = 3;
}

function cmdStatus(opts) {
  const work = path.resolve(need(opts, 'work'));
  const up = loadState(work, 'upload');
  const del = loadState(work, 'delete');
  const cmp = existsSync(path.join(work, 'state', 'compare.json'))
    ? JSON.parse(readFileSync(path.join(work, 'state', 'compare.json'), 'utf8'))
    : null;
  const byDest = (m, ns) => {
    const o = {};
    for (const n of ns) {
      const r = m.get(n);
      if (r) o[r.dest ?? '(宛先の印なし)'] = (o[r.dest ?? '(宛先の印なし)'] || 0) + 1;
    }
    return o;
  };
  console.log(
    JSON.stringify(
      {
        compare: cmp ? { ok: cmp.ok, commit: cmp.commit.slice(0, 12), compared: cmp.compared } : null,
        batches: batchNames(work).map((n) => {
          const b = readBatch(work, n);
          return {
            batch: n,
            spots: b.spots,
            images: b.images,
            uploadedByDest: byDest(up, b.ns),
            deletedByDest: byDest(del, b.ns),
          };
        }),
      },
      null,
      1,
    ),
  );
}

const COMMANDS = {
  compare: cmdCompare,
  plan: cmdPlan,
  sql: cmdSql,
  upload: cmdUpload,
  'check-public': cmdCheckPublic,
  diff: cmdDiff,
  keys: cmdKeys,
  delete: cmdDelete,
  'restore-old': cmdRestoreOld,
  'delete-new': cmdDeleteNew,
  status: cmdStatus,
};

const { cmd, opts } = parseArgs(process.argv.slice(2));
if (!COMMANDS[cmd]) {
  console.error(`命令: ${Object.keys(COMMANDS).join(' / ')} (README.md)`);
  process.exit(2);
}
try {
  await COMMANDS[cmd](opts);
} catch (e) {
  console.error('止まった:', cleanMessage(e?.message ?? e));
  process.exit(1);
}
