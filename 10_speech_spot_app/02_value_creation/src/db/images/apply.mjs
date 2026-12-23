#!/usr/bin/env node
// 既にある画像を本番に替える道具 (#24・#26 の段 4〜6)。使い方と、本番に書く手 (誰が・どの順で・戻す手) は README.md。
//   node db/images/apply.mjs <命令> --work <作り直しのフォルダ> [...]
// 命令: compare / plan / sql / upload / keys / delete / status
// - 読むのは、tools/existing-images の作業のフォルダ (台帳・記録・出力)。merge した commit の道具で作り直したフォルダを使う。
// - 本番に書くのは upload (R2 に新しい object を足す) と delete (R2 の古い object を消す) だけ。どちらも、その前に MO の承認を得る。
//   DB は、この道具からは書かない (sql が SQL のファイルを作り、platform の人が本番の DB に流す)。
// - 公開の場に出してよいのは数と hash だけ。URL・key・spot の id は、作業のフォルダと、作った SQL のファイルの中だけにある。
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync, appendFileSync } from 'node:fs';
import path from 'node:path';
import { loadState, readManifest, recordRegionsSha, regionsFromBoxes, regionsSha } from '../../tools/existing-images/lib/ledger.mjs';
import { compareRuns, itemsFor, keyListDigest, planBatch, recordsDigest } from './lib/batch.mjs';
import { clientFromEnv, deleteOne, headObject, uploadOne } from './lib/r2.mjs';
import { batchSql, verifySql } from './lib/sql.mjs';

const sha256 = (data) => createHash('sha256').update(data).digest('hex');
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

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
  appendFileSync(path.join(work, 'state', `${stage}.jsonl`), JSON.stringify({ ...record, at: new Date().toISOString() }) + '\n');
}

function readBatch(work, name) {
  const f = path.join(work, 'batches', `${name}.json`);
  if (!existsSync(f)) throw new Error(`回 ${name} が無い (先に plan)`);
  return JSON.parse(readFileSync(f, 'utf8'));
}

/**
 * 門: 作り直しの照らし (compare) が通っていて、その後に記録・出力・下見の箱が変わっていないこと。回の番号だけを見る
 */
function gate(work, ns) {
  const f = path.join(work, 'state', 'compare.json');
  if (!existsSync(f)) throw new Error('作り直しの照らし (compare) がまだ');
  const cmp = JSON.parse(readFileSync(f, 'utf8'));
  if (!cmp.ok) throw new Error('作り直しの照らし (compare) が通っていない');
  const rows = readManifest(work);
  const records = loadState(work, 'process');
  if (recordsDigest(records, rows.map((r) => r.n)) !== cmp.recordsDigest) throw new Error('照らしの後に記録が変わった (compare をやり直す)');
  for (const n of ns) {
    const rec = records.get(n);
    const out = path.join(work, 'out', `${n}.jpg`);
    if (!existsSync(out) || sha256(readFileSync(out)) !== rec.sha256) throw new Error(`${n} 番の出力が記録と違う`);
    const boxFile = path.join(work, 'review', 'boxes', `${n}.json`);
    const regions = existsSync(boxFile) ? regionsFromBoxes(JSON.parse(readFileSync(boxFile, 'utf8')), n) : [];
    if (regionsSha(regions) !== recordRegionsSha(rec)) throw new Error(`${n} 番の下見の箱が、出力を作った記録と違う`);
  }
  return { rows, records, cmp };
}

// --- compare: merge した commit の道具で作り直したフォルダ (--work) を、レビューした出力のフォルダ (--reviewed) と照らす ---
function cmdCompare(opts) {
  const work = path.resolve(need(opts, 'work'));
  const reviewed = path.resolve(need(opts, 'reviewed'));
  const commit = need(opts, 'commit');
  const rows = readManifest(work);
  const rowsReviewed = readManifest(reviewed);
  if (JSON.stringify(rows) !== JSON.stringify(rowsReviewed)) throw new Error('台帳が違う');
  const rebuilt = loadState(work, 'process');
  const r = compareRuns({ rows, reviewed: loadState(reviewed, 'process'), rebuilt, commit });
  // 出力のファイルそのものも照らす (記録だけでなく)
  let filesSame = 0;
  for (const row of rows) {
    const a = path.join(reviewed, 'out', `${row.n}.jpg`);
    const b = path.join(work, 'out', `${row.n}.jpg`);
    if (existsSync(a) && existsSync(b) && sha256(readFileSync(a)) === sha256(readFileSync(b))) filesSame++;
  }
  const ok = r.ok && filesSame === rows.length;
  const out = {
    ok, commit, compared: r.compared, sameBytes: r.sameBytes, filesSame, missing: r.missing.length, differ: r.differ.length,
    keyDiff: r.keyDiff.length, manualDiff: r.manualDiff.length, versionBad: r.versionBad.length,
    recordsDigest: recordsDigest(rebuilt, rows.map((x) => x.n)), at: new Date().toISOString(),
  };
  writeAtomic(path.join(work, 'state', 'compare.json'), JSON.stringify(out, null, 1));
  console.log(JSON.stringify(out, null, 1));
  if (!ok) process.exitCode = 3;
}

// --- plan: 回を決める (試しの回: --max-images N、残りの回: --rest) ---
function cmdPlan(opts) {
  const work = path.resolve(need(opts, 'work'));
  const name = need(opts, 'batch');
  if (!/^[A-Za-z0-9-]{1,20}$/.test(name)) throw new Error('回の名の形が違う');
  const rows = readManifest(work);
  const indexFile = path.join(work, 'batches', 'index.txt');
  const names = existsSync(indexFile) ? readFileSync(indexFile, 'utf8').split('\n').filter(Boolean) : [];
  if (names.includes(name)) throw new Error(`回 ${name} は既にある`);
  const taken = names.flatMap((n) => readBatch(work, n).spotIds);
  const spotIds = planBatch(rows, taken, { maxImages: Number(opts['max-images']) || 0, rest: opts.rest === true });
  if (spotIds.length === 0) throw new Error('回に入る spot が無い (どの spot も、もうほかの回にある)');
  const set = new Set(spotIds);
  const ns = rows.filter((r) => set.has(r.spotId)).map((r) => r.n).sort((a, b) => a - b);
  gate(work, ns);
  writeAtomic(path.join(work, 'batches', `${name}.json`), JSON.stringify({ batch: name, spotIds, ns, spots: spotIds.length, images: ns.length, at: new Date().toISOString() }, null, 1));
  writeAtomic(indexFile, [...names, name].join('\n') + '\n');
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
  const header = `作り直しの照らし: commit ${cmp.commit.slice(0, 12)}、${cmp.compared} 枚が同じ。作った時刻 ${new Date().toISOString()}`;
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
  // 照らしの SQL の見込みの数 (流す前と、前向きを流した後)
  out.expectBefore = { batch_spots: fwd.spots, batch_images_total: fwd.images, batch_images_new: 0, batch_images_old: fwd.images, old_in_spots: fwd.images, new_in_history: 0 };
  out.expectAfter = { batch_spots: fwd.spots, batch_images_total: fwd.images, batch_images_new: fwd.images, batch_images_old: 0, old_in_spots: 0, old_in_history: fwd.images, new_in_history: 'old_in_history の流す前の数' };
  writeAtomic(path.join(outDir, `${name}.summary.json`), JSON.stringify(out, null, 1));
  console.log(JSON.stringify(out, null, 1));
}

// --- upload (段 4): 回の出力を、新しい key で R2 に上げる (足すだけ。続きから流せる) ---
async function cmdUpload(opts) {
  const work = path.resolve(need(opts, 'work'));
  const batch = readBatch(work, need(opts, 'batch'));
  const { records } = gate(work, batch.ns);
  const done = loadState(work, 'upload');
  const todo = batch.ns.filter((n) => done.get(n)?.key !== records.get(n).key);
  log(`上げる: ${todo.length} 枚 (回 ${batch.batch} の ${batch.ns.length} 枚のうち、済み ${batch.ns.length - todo.length})`);
  if (opts['dry-run']) return;
  const r2 = clientFromEnv();
  const count = { uploaded: 0, already: 0, failed: 0 };
  for (const n of todo) {
    const rec = records.get(n);
    try {
      const r = await uploadOne(r2, rec.key, readFileSync(path.join(work, 'out', `${n}.jpg`)));
      append(work, 'upload', { n, key: rec.key, result: r.result, md5: r.md5 });
      count[r.result]++;
    } catch (e) {
      append(work, 'upload-error', { n, error: String(e.message).slice(0, 200) });
      count.failed++;
    }
  }
  log(JSON.stringify(count));
  if (count.failed) process.exitCode = 3;
}

/** 回の古い key の並び (小さい順) と hash。key は作業のフォルダの中にだけ書く */
function oldKeys(work, batch) {
  const rows = readManifest(work).filter((r) => batch.ns.includes(r.n));
  const fetched = loadState(work, 'fetch');
  return { digest: keyListDigest(rows.map((r) => r.oldKey)), bytes: rows.reduce((s, r) => s + (fetched.get(r.n)?.size ?? 0), 0), rows };
}

// --- keys: 回の古い key の並びを作業のフォルダに書き、数・大きさの和・hash を出す (NAS の写しの照らしと、消す承認に使う) ---
function cmdKeys(opts) {
  const work = path.resolve(need(opts, 'work'));
  const batch = readBatch(work, need(opts, 'batch'));
  const { digest, bytes } = oldKeys(work, batch);
  const f = path.join(work, 'batches', `${batch.batch}.old-keys.txt`);
  writeAtomic(f, digest.text);
  console.log(JSON.stringify({ batch: batch.batch, count: digest.count, bytes, sha256: digest.sha256, file: path.relative(work, f) }));
}

// --- delete (段 6): 回の古い object を消す。--confirm に、承認された古い key の並びの hash を渡したときだけ消す ---
async function cmdDelete(opts) {
  const work = path.resolve(need(opts, 'work'));
  const batch = readBatch(work, need(opts, 'batch'));
  const { records } = gate(work, batch.ns);
  const uploaded = loadState(work, 'upload');
  const notUp = batch.ns.filter((n) => uploaded.get(n)?.key !== records.get(n).key);
  if (notUp.length) throw new Error(`新しい object を上げていない画像がある (${notUp.length} 枚)`);
  const { digest, rows } = oldKeys(work, batch);
  if (opts.confirm !== digest.sha256) {
    console.log(JSON.stringify({ dryRun: true, batch: batch.batch, count: digest.count, sha256: digest.sha256, note: '消すには --confirm <この sha256>' }));
    if (opts.confirm) process.exitCode = 3;
    return;
  }
  const r2 = clientFromEnv();
  // 直前の読み: 新しい object が全部あり、記録の大きさと同じ
  let newMissing = 0;
  for (const n of batch.ns) {
    const h = await headObject(r2, records.get(n).key);
    if (!h.exists || h.size !== records.get(n).size) newMissing++;
  }
  if (newMissing) throw new Error(`新しい object が無いか大きさが違う (${newMissing} 枚)。消さない`);
  const count = { deleted: 0, gone: 0, failed: 0 };
  for (const r of rows) {
    try {
      const d = await deleteOne(r2, r.oldKey);
      append(work, 'delete', { n: r.n, result: d.result });
      count[d.result]++;
    } catch (e) {
      append(work, 'delete-error', { n: r.n, error: String(e.message).slice(0, 200) });
      count.failed++;
    }
  }
  // 直後の読み: 古い object がどれも読めない
  let stillThere = 0;
  for (const r of rows) if ((await headObject(r2, r.oldKey)).exists) stillThere++;
  log(JSON.stringify({ ...count, stillThere }));
  if (count.failed || stillThere) process.exitCode = 3;
}

function cmdStatus(opts) {
  const work = path.resolve(need(opts, 'work'));
  const indexFile = path.join(work, 'batches', 'index.txt');
  const names = existsSync(indexFile) ? readFileSync(indexFile, 'utf8').split('\n').filter(Boolean) : [];
  const up = loadState(work, 'upload');
  const del = loadState(work, 'delete');
  const cmp = existsSync(path.join(work, 'state', 'compare.json')) ? JSON.parse(readFileSync(path.join(work, 'state', 'compare.json'), 'utf8')) : null;
  console.log(JSON.stringify({
    compare: cmp ? { ok: cmp.ok, commit: cmp.commit.slice(0, 12), compared: cmp.compared } : null,
    batches: names.map((n) => {
      const b = readBatch(work, n);
      return { batch: n, spots: b.spots, images: b.images, uploaded: b.ns.filter((x) => up.has(x)).length, deleted: b.ns.filter((x) => del.has(x)).length };
    }),
  }, null, 1));
}

const COMMANDS = { compare: cmdCompare, plan: cmdPlan, sql: cmdSql, upload: cmdUpload, keys: cmdKeys, delete: cmdDelete, status: cmdStatus };

const { cmd, opts } = parseArgs(process.argv.slice(2));
if (!COMMANDS[cmd]) {
  console.error(`命令: ${Object.keys(COMMANDS).join(' / ')} (README.md)`);
  process.exit(2);
}
try {
  await COMMANDS[cmd](opts);
} catch (e) {
  console.error('止まった:', e.message);
  process.exit(1);
}
