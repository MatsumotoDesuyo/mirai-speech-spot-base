/**
 * 既にある画像を本番に替える道具 (db/images。#24・#26 の段 4〜6) の、Node の側
 *
 * 根拠: #24・#26 の計画 (#24 の 7999407205 の 4・5、7999410658 の 8) と PM の頼み (PR-B)。
 *   - SQL の値は形を照らしてから入れる。spot ごとに、履歴の古い URL の替え → 変える前の行 → spots の替え の順。最後に数を照らす
 *   - 回: 試しの回 (画像の数の上限まで) と残りの回。同じ spot を 2 つの回に入れない
 *   - 作り直しの照らし: merge した commit の道具で作り直した出力が、レビューした出力とバイトまで同じ
 *   - R2: 上げる前に読み、同じものがあれば上げない・違うものは上書きしない。消すのは、承認された古い key の並びの hash を渡したときだけ
 * DB に流す SQL そのものの振る舞いは、結合テスト (integration/mysql/imagesSql.test.ts) で留める。R2 は手元の偽物 (このファイルの中の
 * 小さな http の server。道の形の HEAD・PUT・DELETE と Content-MD5 の照らしだけ) で試す。
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmdirSync, unlinkSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it, expect, afterAll } from 'vitest';
import { MAX_IMAGE_INDEX, batchSql, validateItems, verifySql } from '../../../db/images/lib/sql.mjs';
import { compareRuns, groupBySpot, itemsFor, keyListDigest, planBatch, publicBase } from '../../../db/images/lib/batch.mjs';
import { regionsSha } from '../../../tools/existing-images/lib/ledger.mjs';

const BASE = 'https://images.example.com';
const APPLY = path.resolve(__dirname, '../../../db/images/apply.mjs');
const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const old = (s: string) => `${BASE}/spots/1700000000000-${s}.jpg`;
const newKey = (i: number) => `spots/180000000000${i}-1234567${i}-1234-4123-8123-123456789abc.jpg`;

// 一時のフォルダ: 作ったものを覚えて、終わりに 1 つずつ消す (再帰の削除を使わない)。道具が作ったファイルも、フォルダを読んで消す
const dirs: string[] = [];
function tempDir(prefix: string): string {
  const d = mkdtempSync(path.join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}
function put(file: string, data: string | Buffer): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, data);
}
function removeTree(d: string): void {
  if (!existsSync(d)) return;
  for (const e of readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) removeTree(p);
    else unlinkSync(p);
  }
  rmdirSync(d);
}
afterAll(() => {
  for (const d of dirs) {
    try { removeTree(d); } catch { /* 残る */ }
  }
});

describe('#24・#26: 本番に替える道具 (db/images)', () => {
  describe('SQL の値の照らし (validateItems)', () => {
    const ok = [{ spotId: A, oldImages: [old('a')], newImages: [`${BASE}/${newKey(1)}`] }];
    it('形の合う並びは通す', () => {
      expect(() => validateItems(ok)).not.toThrow();
    });
    it('spot の id・URL の形 (逃がしの要る字)・長さの違い・同じ spot や URL の 2 度・上限より多い画像は止める', () => {
      expect(() => validateItems([{ ...ok[0], spotId: "x' OR 1=1 --" }])).toThrow(/id/);
      expect(() => validateItems([{ ...ok[0], oldImages: [`${BASE}/spots/1700000000000-a'b.jpg`] }])).toThrow(/URL/);
      expect(() => validateItems([{ ...ok[0], newImages: [`${BASE}/spots/x\\y.jpg`] }])).toThrow(/URL/);
      expect(() => validateItems([{ ...ok[0], newImages: [] }])).toThrow(/長さ/);
      expect(() => validateItems([ok[0], ok[0]])).toThrow(/2 度/);
      expect(() => validateItems([{ ...ok[0], newImages: [old('a')] }])).toThrow(/2 度/);
      const many = Array.from({ length: MAX_IMAGE_INDEX + 1 }, (_, i) => old(`m${i}`));
      expect(() => validateItems([{ spotId: A, oldImages: many, newImages: many.map((u) => u.replace('1700000000000', '1800000000000')) }])).toThrow(/上限/);
      expect(() => validateItems([])).toThrow();
    });
  });

  describe('SQL の形 (batchSql・verifySql)', () => {
    const items = [
      { spotId: A, oldImages: [old('a1'), old('a2')], newImages: [`${BASE}/${newKey(1)}`, `${BASE}/${newKey(2)}`] },
      { spotId: B, oldImages: [old('b1')], newImages: [`${BASE}/${newKey(3)}`] },
    ];
    it('1 つの transaction。spot ごとに FOR UPDATE → 履歴の古い URL の替え (位置ごと) → 変える前の行 → spots の替え。最後に照らして COMMIT', () => {
      const { sql, spots, images, guardName } = batchSql({ batch: 'trial', items });
      expect([spots, images, guardName]).toEqual([2, 3, 'n24-trial-fwd']);
      const lines = sql.split('\n');
      const idx = (re: RegExp, from = 0) => lines.findIndex((l, i) => i >= from && re.test(l));
      expect(idx(/^START TRANSACTION;$/)).toBeLessThan(idx(/FOR UPDATE/));
      const a = idx(new RegExp(`id = '${A}' FOR UPDATE`));
      const histA = idx(/^UPDATE spot_history SET snapshot = JSON_SET/, a);
      const insA = idx(/^INSERT INTO spot_history/, a);
      const updA = idx(/^UPDATE spots SET images/, a);
      expect(a < histA && histA < insA && insA < updA).toBe(true);
      expect(lines.filter((l) => l.startsWith('UPDATE spot_history')).length).toBe(3 * MAX_IMAGE_INDEX);
      expect(sql).toMatch(/updated_at = CURRENT_TIMESTAMP\(6\)/); // MO の決め H
      expect(sql).not.toMatch(/REPLACE\(|AS CHAR\)/); // 履歴の JSON を字に戻さない (小数の 1 ulp)
      expect(sql).toMatch(/INSERT INTO schema_migrations \(version\) VALUES \(IF\(/);
      expect(sql.trim().split('\n').slice(-2)).toEqual(["DELETE FROM schema_migrations WHERE version = 'n24-trial-fwd';", 'COMMIT;']);
      expect(sql).toMatch(/SET SESSION sql_mode = /);
    });
    it('逆向きは、古い URL と新しい URL を入れ替えた同じ形', () => {
      const fwd = batchSql({ batch: 'trial', items }).sql;
      const rev = batchSql({ batch: 'trial', items, reverse: true });
      expect(rev.guardName).toBe('n24-trial-rev');
      expect(rev.sql).toMatch(new RegExp(`UPDATE spots SET images = CAST\\('\\["${old('a1').replace(/[.*/]/g, '\\$&')}`));
      expect(fwd).toMatch(new RegExp(`UPDATE spots SET images = CAST\\('\\["${BASE.replace(/[.*/]/g, '\\$&')}/${newKey(1).replace(/[.*/]/g, '\\$&')}`));
    });
    it('回の名の形が違えば止める。照らしの SQL は数だけを出す', () => {
      expect(() => batchSql({ batch: "x'; DROP", items })).toThrow();
      const v = verifySql({ batch: 'trial', items });
      for (const k of ['batch_spots', 'batch_images_new', 'old_in_spots', 'old_in_history', 'new_in_history', 'all_images_not_new_form']) expect(v).toContain(`'${k}' AS k`);
      expect(v.trim().endsWith(';')).toBe(true);
    });
  });

  describe('回と作り直しの照らし (batch.mjs)', () => {
    const rows = [
      { n: 1, spotId: A, index: 0, oldUrl: old('a1'), oldKey: 'spots/1700000000000-a1.jpg', ext: 'jpg' },
      { n: 2, spotId: A, index: 1, oldUrl: old('a2'), oldKey: 'spots/1700000000000-a2.jpg', ext: 'jpg' },
      { n: 3, spotId: B, index: 0, oldUrl: old('b1'), oldKey: 'spots/1700000000000-b1.jpg', ext: 'jpg' },
    ];
    it('公開の URL の頭は 1 種類。spot の並びの位置が抜けていれば止める', () => {
      expect(publicBase(rows)).toBe(BASE);
      expect(() => publicBase([...rows, { ...rows[0], n: 9, oldUrl: 'https://other.example.com/spots/1700000000000-z.jpg' }])).toThrow(/1 種類/);
      expect(() => groupBySpot([rows[0], { ...rows[1], index: 2 }])).toThrow(/抜けて/);
    });
    it('試しの回は画像の数の上限まで、残りの回はまだ入っていない全部。同じ spot を 2 度入れない', () => {
      expect(planBatch(rows, [], { maxImages: 2 })).toEqual([A]);
      expect(() => planBatch(rows, [], { maxImages: 1 })).toThrow(/無い/);
      expect(planBatch(rows, [A], { rest: true })).toEqual([B]);
      expect(planBatch(rows, [A, B], { rest: true })).toEqual([]);
    });
    it('新しい URL は、公開の URL の頭 + 記録の新しい key', () => {
      const recs = new Map([[1, { key: newKey(1) }], [2, { key: newKey(2) }], [3, { key: newKey(3) }]]);
      expect(itemsFor(rows, recs, [A])).toEqual([{ spotId: A, oldImages: [old('a1'), old('a2')], newImages: [`${BASE}/${newKey(1)}`, `${BASE}/${newKey(2)}`], ns: [1, 2] }]);
      expect(() => itemsFor(rows, new Map(), [A])).toThrow(/描き直していない/);
    });
    it('作り直しの照らし: 出力の sha256・key・当てた範囲が同じで、版が commit と同じ・差なしのときだけ通る', () => {
      const commit = 'a'.repeat(40);
      const rec = (n: number, extra = {}) => ({ n, sha256: `s${n}`, key: newKey(n), manual: [], version: { commit, dirty: false, code: 'c' }, ...extra });
      const reviewed = new Map(rows.map((r) => [r.n, { n: r.n, sha256: `s${r.n}`, key: newKey(r.n), manual: [] }]));
      const good = new Map(rows.map((r) => [r.n, rec(r.n)]));
      expect(compareRuns({ rows, reviewed, rebuilt: good, commit }).ok).toBe(true);
      const bad = (n: number, extra: object) => new Map([...good, [n, rec(n, extra)]]);
      expect(compareRuns({ rows, reviewed, rebuilt: bad(1, { sha256: 'x' }), commit }).differ).toEqual([1]);
      expect(compareRuns({ rows, reviewed, rebuilt: bad(2, { key: 'k' }), commit }).keyDiff).toEqual([2]);
      expect(compareRuns({ rows, reviewed, rebuilt: bad(3, { manual: [{ x0: 1 }] }), commit }).manualDiff).toEqual([3]);
      expect(compareRuns({ rows, reviewed, rebuilt: bad(1, { version: { commit, dirty: true } }), commit }).versionBad).toEqual([1]);
      expect(compareRuns({ rows, reviewed, rebuilt: bad(1, { version: { commit: 'b'.repeat(40), dirty: false } }), commit }).ok).toBe(false);
      expect(compareRuns({ rows, reviewed, rebuilt: new Map([...good].slice(0, 2)), commit }).missing).toEqual([3]);
      expect(compareRuns({ rows, reviewed, rebuilt: good, commit: 'short' }).ok).toBe(false);
    });
    it('消す key の並びの hash は、並びの順によらない', () => {
      const a = keyListDigest(['spots/b', 'spots/a']);
      const b = keyListDigest(['spots/a', 'spots/b']);
      expect(a).toEqual(b);
      expect(a.count).toBe(2);
      expect(a.text).toBe('spots/a\nspots/b\n');
    });
  });

  describe('R2 に上げる・消す (apply.mjs を、手元の偽物の S3 に向けて走らせる)', () => {
    type Obj = { body: Buffer; etag: string; type: string };
    function fakeS3(): Promise<{ server: Server; url: string; store: Map<string, Obj>; log: string[] }> {
      const store = new Map<string, Obj>();
      const log: string[] = [];
      const server = createServer((req, res) => {
        const key = decodeURIComponent((req.url ?? '').split('?')[0].replace(/^\/bucket\//, ''));
        log.push(`${req.method} ${key}`);
        if (req.method === 'HEAD') {
          const o = store.get(key);
          if (!o) { res.writeHead(404); res.end(); return; }
          res.writeHead(200, { 'Content-Length': o.body.length, ETag: `"${o.etag}"`, 'Content-Type': o.type });
          res.end();
          return;
        }
        if (req.method === 'PUT') {
          const chunks: Buffer[] = [];
          req.on('data', (c) => chunks.push(c));
          req.on('end', () => {
            const body = Buffer.concat(chunks);
            const md5 = createHash('md5').update(body).digest();
            if (req.headers['content-md5'] !== md5.toString('base64')) { res.writeHead(400); res.end('BadDigest'); return; }
            store.set(key, { body, etag: md5.toString('hex'), type: String(req.headers['content-type']) });
            res.writeHead(200, { ETag: `"${md5.toString('hex')}"` });
            res.end();
          });
          return;
        }
        if (req.method === 'DELETE') {
          store.delete(key);
          res.writeHead(204);
          res.end();
          return;
        }
        res.writeHead(405);
        res.end();
      });
      return new Promise((resolve) => server.listen(0, '127.0.0.1', () => {
        const { port } = server.address() as { port: number };
        resolve({ server, url: `http://127.0.0.1:${port}`, store, log });
      }));
    }
    function run(args: string[], env: Record<string, string> = {}): Promise<{ code: number | null; out: string; err: string }> {
      return new Promise((resolve) => {
        const p = spawn(process.execPath, ['--no-warnings', APPLY, ...args], { env: { ...process.env, ...env } });
        let out = '';
        let err = '';
        p.stdout.on('data', (d) => (out += d));
        p.stderr.on('data', (d) => (err += d));
        p.on('close', (code) => resolve({ code, out, err }));
      });
    }
    // 作り直しのフォルダ (rebuilt) と、レビューした出力のフォルダ (reviewed) を作る
    function folders() {
      const commit = 'c'.repeat(40);
      const rows = [
        { n: 1, spotId: A, index: 0, oldUrl: old('a1'), oldKey: 'spots/1700000000000-a1.jpg', ext: 'jpg' },
        { n: 2, spotId: A, index: 1, oldUrl: old('a2'), oldKey: 'spots/1700000000000-a2.jpg', ext: 'jpg' },
        { n: 3, spotId: B, index: 0, oldUrl: old('b1'), oldKey: 'spots/1700000000000-b1.jpg', ext: 'jpg' },
      ];
      const out = (n: number) => Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, n, 0xff, 0xd9]);
      const make = (withVersion: boolean) => {
        const w = tempDir('n24-apply-');
        put(path.join(w, 'manifest.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
        put(path.join(w, 'state', 'fetch.jsonl'), rows.map((r) => JSON.stringify({ n: r.n, size: 100 + r.n, type: 'image/jpeg' })).join('\n') + '\n');
        for (const r of rows) put(path.join(w, 'out', `${r.n}.jpg`), out(r.n));
        put(path.join(w, 'state', 'process.jsonl'), rows.map((r) => JSON.stringify({
          n: r.n, key: newKey(r.n), sha256: createHash('sha256').update(out(r.n)).digest('hex'), size: out(r.n).length,
          faces: [], manual: [], manualSha256: regionsSha([]), ...(withVersion ? { version: { commit, dirty: false, code: 'x' } } : {}),
        })).join('\n') + '\n');
        return w;
      };
      return { commit, reviewed: make(false), work: make(true) };
    }

    it('compare → plan (試しと残り) → sql → upload → keys → delete。消すのは --confirm の hash が合うときだけ', async () => {
      const { commit, reviewed, work } = folders();
      const s3 = await fakeS3();
      try {
        const env = { N24_R2_ENDPOINT: s3.url, N24_R2_ACCESS_KEY_ID: 'test', N24_R2_SECRET_ACCESS_KEY: 'test', N24_R2_BUCKET: 'bucket' };
        for (const k of ['spots/1700000000000-a1.jpg', 'spots/1700000000000-a2.jpg', 'spots/1700000000000-b1.jpg']) {
          s3.store.set(k, { body: Buffer.from('old'), etag: 'x', type: 'image/jpeg' });
        }
        // 照らしの前は、どの命令も門で止まる
        expect((await run(['plan', '--work', work, '--batch', 'trial', '--max-images', '2'])).code).toBe(1);
        const cmp = await run(['compare', '--work', work, '--reviewed', reviewed, '--commit', commit]);
        expect(cmp.code).toBe(0);
        expect(JSON.parse(cmp.out)).toMatchObject({ ok: true, compared: 3, sameBytes: 3, filesSame: 3 });
        expect((await run(['plan', '--work', work, '--batch', 'trial', '--max-images', '2'])).code).toBe(0);
        expect((await run(['plan', '--work', work, '--batch', 'trial', '--max-images', '2'])).code).toBe(1); // 同じ名は 2 度作らない
        expect((await run(['plan', '--work', work, '--batch', 'rest', '--rest'])).code).toBe(0);
        const sqlDir = path.join(work, 'sql');
        const sql = await run(['sql', '--work', work, '--batch', 'trial', '--out-dir', sqlDir]);
        expect(sql.code).toBe(0);
        expect(JSON.parse(sql.out)).toMatchObject({ batch: 'trial', spots: 1, images: 2 });
        expect(readFileSync(path.join(sqlDir, 'trial.forward.sql'), 'utf8')).toContain(`${BASE}/${newKey(1)}`);

        // 鍵が無ければ、名前だけを出して止まる
        const noKey = await run(['upload', '--work', work, '--batch', 'trial'], { N24_R2_ENDPOINT: '', N24_R2_ACCESS_KEY_ID: '', N24_R2_SECRET_ACCESS_KEY: '', N24_R2_BUCKET: '' });
        expect(noKey.code).toBe(1);
        expect(noKey.err).toMatch(/N24_R2_ACCESS_KEY_ID/);

        expect((await run(['upload', '--work', work, '--batch', 'trial'], env)).code).toBe(0);
        expect(s3.store.get(newKey(1))?.type).toBe('image/jpeg');
        expect(s3.store.get(newKey(2))?.body.length).toBe(10);
        expect(s3.store.has(newKey(3))).toBe(false); // 残りの回は、まだ
        const puts = s3.log.filter((l) => l.startsWith('PUT')).length;
        expect((await run(['upload', '--work', work, '--batch', 'trial'], env)).code).toBe(0); // 続きから: 何も上げない
        expect(s3.log.filter((l) => l.startsWith('PUT')).length).toBe(puts);
        // 上げた後に記録を書く前に止まった形 (記録が無いが、置き場に同じものがある): 上げ直さず、already として記録する
        unlinkSync(path.join(work, 'state', 'upload.jsonl'));
        const again = await run(['upload', '--work', work, '--batch', 'trial'], env);
        expect(again.code).toBe(0);
        expect(again.out).toContain('"already":2');
        expect(s3.log.filter((l) => l.startsWith('PUT')).length).toBe(puts);

        // 新しい key に違う中身があれば、上書きしない
        s3.store.set(newKey(3), { body: Buffer.from('other'), etag: 'y', type: 'image/jpeg' });
        expect((await run(['upload', '--work', work, '--batch', 'rest'], env)).code).toBe(3);
        expect(s3.store.get(newKey(3))?.body.toString()).toBe('other');
        s3.store.delete(newKey(3));

        const keys = JSON.parse((await run(['keys', '--work', work, '--batch', 'trial'])).out);
        expect(keys).toMatchObject({ count: 2, bytes: 203 });
        // 上げていない回は消せない
        expect((await run(['delete', '--work', work, '--batch', 'rest', '--confirm', 'x'], env)).code).toBe(1);
        // --confirm が無い・違うときは消さない
        const dry = await run(['delete', '--work', work, '--batch', 'trial'], env);
        expect(JSON.parse(dry.out)).toMatchObject({ dryRun: true, count: 2, sha256: keys.sha256 });
        expect((await run(['delete', '--work', work, '--batch', 'trial', '--confirm', '0'.repeat(64)], env)).code).toBe(3);
        expect(s3.store.has('spots/1700000000000-a1.jpg')).toBe(true);
        // 新しい object が無ければ消さない
        const saved = s3.store.get(newKey(2))!;
        s3.store.delete(newKey(2));
        expect((await run(['delete', '--work', work, '--batch', 'trial', '--confirm', keys.sha256], env)).code).toBe(1);
        expect(s3.store.has('spots/1700000000000-a1.jpg')).toBe(true);
        s3.store.set(newKey(2), saved);
        const del = await run(['delete', '--work', work, '--batch', 'trial', '--confirm', keys.sha256], env);
        expect(del.code).toBe(0);
        expect(s3.store.has('spots/1700000000000-a1.jpg')).toBe(false);
        expect(s3.store.has('spots/1700000000000-a2.jpg')).toBe(false);
        expect(s3.store.has('spots/1700000000000-b1.jpg')).toBe(true); // 残りの回の古い object は残る

        // 照らしの後に出力が変わったら、門で止まる
        put(path.join(work, 'out', '3.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
        expect((await run(['upload', '--work', work, '--batch', 'rest'], env)).code).toBe(1);
      } finally {
        await new Promise((r) => s3.server.close(r));
      }
    });

    it('作り直しの出力がレビューした出力と違えば、compare は終了 3 で、後の命令は門で止まる', async () => {
      const { commit, reviewed, work } = folders();
      put(path.join(reviewed, 'out', '2.jpg'), Buffer.from([0xff, 0xd8, 0x00, 0xff, 0xd9]));
      const recs = readFileSync(path.join(reviewed, 'state', 'process.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
      recs[1].sha256 = createHash('sha256').update(Buffer.from([0xff, 0xd8, 0x00, 0xff, 0xd9])).digest('hex');
      put(path.join(reviewed, 'state', 'process.jsonl'), recs.map((r) => JSON.stringify(r)).join('\n') + '\n');
      const cmp = await run(['compare', '--work', work, '--reviewed', reviewed, '--commit', commit]);
      expect(cmp.code).toBe(3);
      expect(JSON.parse(cmp.out)).toMatchObject({ ok: false, differ: 1 });
      expect((await run(['plan', '--work', work, '--batch', 'trial', '--max-images', '2'])).code).toBe(1);
    });
  });
});
