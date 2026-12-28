/**
 * 既にある画像を本番に替える道具 (db/images。#24・#26 の段 4〜6 と戻す手) の、Node の側
 *
 * 根拠: #24・#26 の計画 (#24 の 7999407205 の 4・5、7999410658 の 8)、PM の頼み (PR-B)、PR #134 のレビュー 1 回目 (8007148106)。
 *   - SQL の値は形を照らしてから入れる。spot ごとに、履歴の古い URL の替え → 変える前の行 → spots の替え の順。
 *     最後に数を照らし、COMMIT か ROLLBACK かをサーバーの側で選ぶ。行の鍵は行を返さない形で取る
 *   - 回: 試しの回 (画像の数の上限まで)・残りの回・spot を選んだ回 (止まった回のやり直し)
 *   - 作り直しの照らし: merge した commit の道具で作り直した出力が、レビューした出力とバイトまで同じ。台帳も門に入れる
 *   - R2: 毎回置き場を読む (手元の記録に頼らない)、同じものは上げない・違うものは上書きしない、上げた後に読み直す。
 *     消す・上げ直すは、承認された hash (並びの種類・key の並び・台帳) を渡したときだけ。消す前に公開の一覧と新しい object の中身を読む
 *   - 誤りの字・記録・status に、置き場の口・ホストの名と、鍵の ID・秘密・アカウントの ID・bucket の名を出さない。鍵が足りない・形が違えば
 *     名だけを出して、何も送らずに止まる (my-server#1101 の 8026934210 の R11、PR #137 のレビュー 1 回目。本物に似た形の作り物の値で試す)
 *   - keys は、key の並びとは別に、key ごとの大きさと sha256 の並び (detail) も書く (同じく R5)。承認の hash は key だけの並びのまま。
 *     書く前に、元の画像と出力のファイルそのものを記録と照らす
 * DB に流す SQL そのものの振る舞いは、結合テスト (integration/mysql/imagesSql.test.ts) で留める。R2 と公開の口は手元の偽物
 * (このファイルの中の小さな http の server。道の形の S3 の HEAD・PUT・DELETE と Content-MD5、公開の GET、公開の一覧) で試す。
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it, expect, afterAll } from 'vitest';
import { MAX_IMAGE_INDEX, batchSql, validateItems, verifySql } from '../../../db/images/lib/sql.mjs';
import {
  approvalDigest,
  classifySpots,
  compareRuns,
  groupBySpot,
  itemsFor,
  keyDetailDigest,
  keyListDigest,
  planBatch,
  publicBase,
} from '../../../db/images/lib/batch.mjs';
import { cleanMessage, clientFromEnv } from '../../../db/images/lib/r2.mjs';
import { regionsSha } from '../../../tools/existing-images/lib/ledger.mjs';

const BASE = 'https://images.example.com';
const APPLY = path.resolve(__dirname, '../../../db/images/apply.mjs');
const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const old = (s: string) => `${BASE}/spots/1700000000000-${s}.jpg`;
const newKey = (i: number) => `spots/180000000000${i}-1234567${i}-1234-4123-8123-123456789abc.jpg`;
const sha256 = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');
const md5 = (b: Buffer) => createHash('md5').update(b).digest('hex');
// 本物に似た形の作り物の値 (R2 のアカウントの ID と鍵の ID は 32 桁、秘密は 64 桁の 16 進)。どれも作り物で、どこにも通じない
const ACCT = '3f9c2a7e1b5d4c8a9e0f6b2d7c4a1e8f';
const KEYID = 'a7c3e9f1b5d2486c9e0a1f7b3d5c8e2a';
const SECRET = '6e2b9d4f8a1c7e3b5d0f9a2c4e6b8d1f3a5c7e9b0d2f4a6c8e1b3d5f7a9c0e2b';
const BUCKET = 'n24-test-bucket-7f3a';
const VALUES = [ACCT, KEYID, SECRET, BUCKET];

// 一時のフォルダ: 終わりに、ファイルを 1 つずつ・フォルダを 1 つずつ消す (再帰の削除の命令を使わない)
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
    try {
      removeTree(d);
    } catch {
      /* 残る */
    }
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
      expect(() =>
        validateItems([
          { spotId: A, oldImages: many, newImages: many.map((u) => u.replace('1700000000000', '1800000000000')) },
        ]),
      ).toThrow(/上限/);
      expect(() => validateItems([])).toThrow();
    });
  });

  describe('SQL の形 (batchSql・verifySql)', () => {
    const items = [
      { spotId: A, oldImages: [old('a1'), old('a2')], newImages: [`${BASE}/${newKey(1)}`, `${BASE}/${newKey(2)}`] },
      { spotId: B, oldImages: [old('b1')], newImages: [`${BASE}/${newKey(3)}`] },
    ];
    it('1 つの transaction。spot ごとに FOR UPDATE INTO (行を返さない) → 履歴の古い URL の替え (位置ごと) → 変える前の行 → spots の替え', () => {
      const { sql, spots, images, guardName } = batchSql({ batch: 'trial', items });
      expect([spots, images, guardName]).toEqual([2, 3, 'n24-trial-fwd']);
      const lines = sql.split('\n');
      const idx = (re: RegExp, from = 0) => lines.findIndex((l, i) => i >= from && re.test(l));
      expect(idx(/^START TRANSACTION;$/)).toBeLessThan(idx(/FOR UPDATE/));
      const a = idx(new RegExp(`id = '${A}' FOR UPDATE INTO @n24_lock;$`));
      expect(a).toBeGreaterThan(0);
      const histA = idx(/^UPDATE spot_history SET snapshot = JSON_SET/, a);
      const insA = idx(/^INSERT INTO spot_history/, a);
      const updA = idx(/^UPDATE spots SET images/, a);
      expect(a < histA && histA < insA && insA < updA).toBe(true);
      expect(lines.filter((l) => l.startsWith('UPDATE spot_history')).length).toBe(3 * MAX_IMAGE_INDEX);
      // 履歴の替えは、その spot の行だけ・この流しの接続の中だけ
      for (const l of lines.filter((x) => x.startsWith('UPDATE spot_history')))
        expect(l).toMatch(/WHERE spot_id = '[0-9a-f-]{36}' AND @n24_run = 1 AND JSON_EXTRACT/);
      for (const l of lines.filter((x) => /^UPDATE spots|^ {2}FROM spots WHERE/.test(x)))
        expect(l).toMatch(/AND @n24_run = 1;$/);
      expect(lines.filter((l) => /^SELECT .* FOR UPDATE/.test(l)).every((l) => / INTO @n24_lock;$/.test(l))).toBe(true);
      expect(sql).toMatch(/updated_at = CURRENT_TIMESTAMP\(6\)/); // MO の決め H
      expect(sql).not.toMatch(/REPLACE\(|AS CHAR\)/); // 履歴の JSON を字に戻さない (小数の 1 ulp)
      expect(sql).toMatch(/SET SESSION sql_mode = /);
    });
    it('最後は照らしの結果で COMMIT か ROLLBACK かをサーバーの側で選び、合わなければ無い表を読んで止まる (条件なしの COMMIT は無い)', () => {
      const { sql, guardTable } = batchSql({ batch: 'trial', items });
      expect(sql).not.toMatch(/^COMMIT;$/m);
      expect(sql).not.toMatch(/schema_migrations/);
      const tail = sql
        .trim()
        .split('\n')
        .filter((l) => !l.startsWith('--'))
        .slice(-10);
      expect(tail[0]).toBe("SET @n24_end = IF(@n24_ok = 1, 'COMMIT', 'ROLLBACK');");
      // 確定の後に条件なしの ROLLBACK (PREPARE が通らなかったときに、次の autocommit = 1 を確定にしない)
      expect(tail.slice(1, 6)).toEqual([
        'PREPARE n24_end FROM @n24_end;',
        'EXECUTE n24_end;',
        'DEALLOCATE PREPARE n24_end;',
        'ROLLBACK;',
        'SET SESSION autocommit = 1;',
      ]);
      expect(tail[6]).toBe(`SET @n24_fail = IF(@n24_ok = 1, 'DO 0', 'SELECT 1 FROM ${guardTable}');`);
      // 印 (@n24_run) は、字の読み・時刻・自動の確定を止める設定と同じ 1 つの文で立てる (印だけが立つ接続を作らない)
      const marker = sql.split('\n').filter((l) => l.includes('@n24_run = 1,'));
      expect(marker).toHaveLength(1);
      expect(marker[0]).toMatch(
        /^SET SESSION sql_mode = '[A-Z_,]+', time_zone = '\+00:00', collation_connection = 'utf8mb4_0900_bin', autocommit = 0, @n24_run = 1, @n24_spots = 0, @n24_hist = 0, @n24_lock = NULL, @n24_ok = 0;$/,
      );
      expect(sql.split('\n').filter((l) => /sql_mode|time_zone/.test(l))).toEqual(marker); // 設定は印の文の中だけ
      const cond = sql.slice(sql.indexOf('SET @n24_ok = IF('), sql.indexOf('1, 0);'));
      for (const part of ['@n24_run = 1', '@n24_spots = 2', '@n24_hist = 2', `WHERE j.url IN ('${old('a1')}'`])
        expect(cond).toContain(part);
      // spots の全部の行のうち古い URL が 0、回の spot の履歴の古い URL の数が画像の数
      expect(cond).toMatch(/AS j WHERE j\.url IN \([^)]*\)\) = 0/);
      expect(cond).toMatch(/spot_history\.spot_id IN \([^)]*\) AND j\.url IN \([^)]*\)\) = 3/);
    });
    it('逆向きは、古い URL と新しい URL を入れ替えた同じ形', () => {
      const rev = batchSql({ batch: 'trial', items, reverse: true });
      expect(rev.guardName).toBe('n24-trial-rev');
      expect(rev.sql).toContain(`UPDATE spots SET images = CAST('${JSON.stringify(items[0].oldImages)}' AS JSON)`);
      expect(batchSql({ batch: 'trial', items }).sql).toContain(
        `UPDATE spots SET images = CAST('${JSON.stringify(items[0].newImages)}' AS JSON)`,
      );
    });
    it('回の名の形が違えば止める。照らしの SQL は数だけを出し、履歴の全部の行の数も出す', () => {
      expect(() => batchSql({ batch: "x'; DROP", items })).toThrow();
      const v = verifySql({ batch: 'trial', items });
      for (const k of [
        'batch_spots',
        'batch_images_new',
        'old_in_spots',
        'old_in_history',
        'new_in_history',
        'old_in_history_all',
        'new_in_history_all',
        'all_images_not_new_form',
      ])
        expect(v).toContain(`'${k}' AS k`);
      expect(v.trim().endsWith(';')).toBe(true);
    });
  });

  describe('回・照らし・承認の hash (batch.mjs)', () => {
    const rows = [
      { n: 1, spotId: A, index: 0, oldUrl: old('a1'), oldKey: 'spots/1700000000000-a1.jpg', ext: 'jpg' },
      { n: 2, spotId: A, index: 1, oldUrl: old('a2'), oldKey: 'spots/1700000000000-a2.jpg', ext: 'jpg' },
      { n: 3, spotId: B, index: 0, oldUrl: old('b1'), oldKey: 'spots/1700000000000-b1.jpg', ext: 'jpg' },
    ];
    it('公開の URL の頭は 1 種類。spot の並びの位置が抜けていれば止める', () => {
      expect(publicBase(rows)).toBe(BASE);
      expect(() =>
        publicBase([...rows, { ...rows[0], n: 9, oldUrl: 'https://other.example.com/spots/1700000000000-z.jpg' }]),
      ).toThrow(/1 種類/);
      expect(() => groupBySpot([rows[0], { ...rows[1], index: 2 }])).toThrow(/抜けて/);
    });
    it('試しの回は画像の数の上限まで、残りの回はまだ入っていない全部', () => {
      expect(planBatch(rows, [], { maxImages: 2 })).toEqual([A]);
      expect(() => planBatch(rows, [], { maxImages: 1 })).toThrow(/無い/);
      expect(planBatch(rows, [A], { rest: true })).toEqual([B]);
      expect(planBatch(rows, [A, B], { rest: true })).toEqual([]);
    });
    it('新しい URL は、公開の URL の頭 + 記録の新しい key', () => {
      const recs = new Map([
        [1, { key: newKey(1) }],
        [2, { key: newKey(2) }],
        [3, { key: newKey(3) }],
      ]);
      expect(itemsFor(rows, recs, [A])).toEqual([
        {
          spotId: A,
          oldImages: [old('a1'), old('a2')],
          newImages: [`${BASE}/${newKey(1)}`, `${BASE}/${newKey(2)}`],
          ns: [1, 2],
        },
      ]);
      expect(() => itemsFor(rows, new Map(), [A])).toThrow(/描き直していない/);
    });
    it('作り直しの照らし: 出力の sha256・key・当てた範囲が同じで、版が commit と同じ・差なしのときだけ通る', () => {
      const commit = 'a'.repeat(40);
      const rec = (n: number, extra = {}) => ({
        n,
        sha256: `s${n}`,
        key: newKey(n),
        manual: [],
        version: { commit, dirty: false, code: 'c' },
        ...extra,
      });
      const reviewed = new Map(rows.map((r) => [r.n, { n: r.n, sha256: `s${r.n}`, key: newKey(r.n), manual: [] }]));
      const good = new Map(rows.map((r) => [r.n, rec(r.n)]));
      expect(compareRuns({ rows, reviewed, rebuilt: good, commit }).ok).toBe(true);
      const bad = (n: number, extra: object) => new Map([...good, [n, rec(n, extra)]]);
      expect(compareRuns({ rows, reviewed, rebuilt: bad(1, { sha256: 'x' }), commit }).differ).toEqual([1]);
      expect(compareRuns({ rows, reviewed, rebuilt: bad(2, { key: 'k' }), commit }).keyDiff).toEqual([2]);
      expect(compareRuns({ rows, reviewed, rebuilt: bad(3, { manual: [{ x0: 1 }] }), commit }).manualDiff).toEqual([3]);
      expect(
        compareRuns({ rows, reviewed, rebuilt: bad(1, { version: { commit, dirty: true } }), commit }).versionBad,
      ).toEqual([1]);
      expect(
        compareRuns({ rows, reviewed, rebuilt: bad(1, { version: { commit: 'b'.repeat(40), dirty: false } }), commit })
          .ok,
      ).toBe(false);
      expect(compareRuns({ rows, reviewed, rebuilt: new Map([...good].slice(0, 2)), commit }).missing).toEqual([3]);
      expect(compareRuns({ rows, reviewed, rebuilt: good, commit: 'short' }).ok).toBe(false);
    });
    it('承認の hash は、並びの種類・key の並び・台帳のどれが変わっても変わる (並びの順にはよらない)', () => {
      const a = approvalDigest({ kind: 'old', keys: ['spots/b', 'spots/a'], manifestSha256: 'm' });
      expect(approvalDigest({ kind: 'old', keys: ['spots/a', 'spots/b'], manifestSha256: 'm' }).confirm).toBe(
        a.confirm,
      );
      expect(approvalDigest({ kind: 'new', keys: ['spots/a', 'spots/b'], manifestSha256: 'm' }).confirm).not.toBe(
        a.confirm,
      );
      expect(approvalDigest({ kind: 'old', keys: ['spots/a'], manifestSha256: 'm' }).confirm).not.toBe(a.confirm);
      expect(approvalDigest({ kind: 'old', keys: ['spots/a', 'spots/b'], manifestSha256: 'm2' }).confirm).not.toBe(
        a.confirm,
      );
      expect(keyListDigest(['spots/b', 'spots/a']).text).toBe('spots/a\nspots/b\n');
      expect(() => approvalDigest({ kind: 'x', keys: [], manifestSha256: 'm' })).toThrow();
    });
    it('key ごとの並び (detail): key の小さい順で 3 列。大きさか sha256 の記録が無い・形が違う値と、形の違う key は止める', () => {
      const good = { key: 'spots/b', size: 3, sha256: 'a'.repeat(64) };
      const d = keyDetailDigest([good, { key: 'spots/a', size: 0, sha256: 'b'.repeat(64) }]);
      expect(d.text).toBe(`spots/a\t0\t${'b'.repeat(64)}\nspots/b\t3\t${'a'.repeat(64)}\n`);
      expect(d.sha256).toBe(sha256(d.text));
      const bad = [
        { ...good, sha256: undefined },
        { ...good, sha256: 'A'.repeat(64) },
        { ...good, sha256: 'a'.repeat(63) },
        { ...good, sha256: 'g'.repeat(64) },
        { ...good, size: undefined },
        { ...good, size: -1 },
        { ...good, size: 1.5 },
        { ...good, key: 'spots/a\tb' },
        { ...good, key: '' },
      ];
      for (const e of bad) expect(() => keyDetailDigest([e as never])).toThrow();
    });
    it('公開の一覧の見分け: new・old・other・missing と、古い URL・新しい URL を指す数 (回の外の spot も数える)', () => {
      const items = [
        { spotId: A, oldImages: [old('a1')], newImages: [`${BASE}/${newKey(1)}`] },
        { spotId: B, oldImages: [old('b1')], newImages: [`${BASE}/${newKey(3)}`] },
      ];
      const r = classifySpots(
        [
          { id: A, images: [`${BASE}/${newKey(1)}`] },
          { id: B, images: [old('b1'), old('x')] },
          { id: 'c', images: [old('a1')] },
        ],
        items,
      );
      expect(r.state).toEqual({ new: [A], old: [], other: [B], missing: [] });
      expect([r.oldRefs, r.newRefs]).toEqual([2, 1]);
      expect(classifySpots([], items).state.missing).toEqual([A, B]);
    });
    it('誤りの字から、置き場の口・バケット・ホストの名・URL を外す', () => {
      const env = {
        N24_R2_ENDPOINT: 'http://secret-host.invalid:9',
        N24_R2_BUCKET: 'secret-bucket',
        N24_R2_ACCOUNT_ID: '',
      };
      const m = cleanMessage(
        'getaddrinfo ENOTFOUND secret-host.invalid at http://secret-host.invalid:9/secret-bucket/x and abc.example.com',
        env,
      );
      expect(m).not.toMatch(/secret|example\.com/);
      // 末尾を決め打ちにしない (ホストの名の形で外す)。パスの中のファイルの名は残す
      const m2 = cleanMessage(
        "getaddrinfo ENOTFOUND other-host.xyz; connect a.b.c.example:9; open 'C:\\w\\state\\compare.json'",
        { N24_R2_ENDPOINT: '', N24_R2_BUCKET: '', N24_R2_ACCOUNT_ID: '' },
      );
      expect(m2).not.toMatch(/other-host|xyz|a\.b\.c/);
      expect(m2).toContain('compare.json');
    });
    it('誤りの字から、鍵の秘密・鍵の ID・アカウントの ID・bucket の値も外す (本番の口の形の文言で)', () => {
      const env = {
        N24_R2_ACCOUNT_ID: ACCT,
        N24_R2_ACCESS_KEY_ID: KEYID,
        N24_R2_SECRET_ACCESS_KEY: SECRET,
        N24_R2_BUCKET: BUCKET,
        N24_R2_ENDPOINT: '',
      };
      const raw =
        `PUT https://${ACCT}.r2.cloudflarestorage.com/${BUCKET}/spots/x.jpg: Authorization: AWS4-HMAC-SHA256 Credential=${KEYID}/20261224/auto/s3/aws4_request; ` +
        `account ${ACCT}; host ${ACCT}.r2.cloudflarestorage.com; path /${BUCKET}/spots/x.jpg; key ${KEYID}; secret ${SECRET}`;
      const m = cleanMessage(raw, env);
      for (const v of VALUES) expect(m).not.toContain(v);
      expect(m).toContain('Credential=<…>/'); // 外したことが分かる形で残る
      // 環境変数の値に余計な字が付いていても (道具は形の照らしで止めるが、外す手そのものも)、前後を落とした形と大文字・小文字の違う形を外す
      const odd = {
        N24_R2_ACCOUNT_ID: `${ACCT} `,
        N24_R2_ACCESS_KEY_ID: ` ${KEYID.toUpperCase()}\r\n`,
        N24_R2_SECRET_ACCESS_KEY: `"${SECRET}"`,
        N24_R2_BUCKET: `${BUCKET}\n`,
        N24_R2_ENDPOINT: '',
      };
      const raw2 = `key=${KEYID};"${BUCKET}";'${SECRET.toUpperCase()}';acct ${ACCT.toUpperCase()};path=/${BUCKET}%0A/x;(${KEYID})`;
      const m3 = cleanMessage(raw2, odd).toLowerCase();
      for (const v of VALUES) expect(m3).not.toContain(v.toLowerCase());
    });
    it('本番の口の形 (アカウントの ID) でも、向き先の行と宛先の印に値を出さない。鍵が足りない・口が 2 つの誤りの字そのものも名だけ', () => {
      const full = {
        N24_R2_ACCOUNT_ID: ACCT,
        N24_R2_ACCESS_KEY_ID: KEYID,
        N24_R2_SECRET_ACCESS_KEY: SECRET,
        N24_R2_BUCKET: BUCKET,
        N24_R2_ENDPOINT: '',
      };
      const r2 = clientFromEnv(full);
      expect(r2.kind).toBe('本番の R2 (N24_R2_ACCOUNT_ID の口)');
      // 宛先の印: sha256 の頭 8 字 (platform の線)。口の種類・口・bucket から作り、どれかが違えば変わる
      expect(r2.dest).toMatch(/^[0-9a-f]{8}$/);
      expect(r2.dest).toBe(sha256(`r2\nhttps://${ACCT}.r2.cloudflarestorage.com\n${BUCKET}`).slice(0, 8));
      expect(clientFromEnv({ ...full, N24_R2_BUCKET: `${BUCKET}x` }).dest).not.toBe(r2.dest);
      expect(clientFromEnv({ ...full, N24_R2_ACCOUNT_ID: '', N24_R2_ENDPOINT: 'http://127.0.0.1:9' }).dest).toBe(
        sha256(`local\nhttp://127.0.0.1:9\n${BUCKET}`).slice(0, 8),
      );
      for (const v of VALUES) expect(`${r2.kind} ${r2.dest}`).not.toContain(v);
      // 誤りの字は、一番上で cleanMessage を通る前から名だけ (外す手に頼らない)
      const thrown = (env: Record<string, string>) => {
        try {
          clientFromEnv(env);
        } catch (e) {
          return String((e as Error).message);
        }
        throw new Error('止まらなかった');
      };
      const missing = thrown({ ...full, N24_R2_SECRET_ACCESS_KEY: '' });
      expect(missing).toContain('N24_R2_SECRET_ACCESS_KEY');
      const both = thrown({ ...full, N24_R2_ENDPOINT: 'http://127.0.0.1:9' });
      expect(both).toMatch(/両方/);
      for (const m of [missing, both]) for (const v of VALUES) expect(m).not.toContain(v);
    });
    it('鍵の環境変数の形が違えば (前後の空白・改行・引用符・大文字・桁の違い)、その名だけを出して止まる', () => {
      const full = {
        N24_R2_ACCOUNT_ID: ACCT,
        N24_R2_ACCESS_KEY_ID: KEYID,
        N24_R2_SECRET_ACCESS_KEY: SECRET,
        N24_R2_BUCKET: BUCKET,
        N24_R2_ENDPOINT: '',
      };
      const names = [
        'N24_R2_ACCOUNT_ID',
        'N24_R2_ACCESS_KEY_ID',
        'N24_R2_SECRET_ACCESS_KEY',
        'N24_R2_BUCKET',
        'N24_R2_ENDPOINT',
      ];
      const cases: [string, string][] = [
        ['N24_R2_BUCKET', `${BUCKET} `],
        ['N24_R2_BUCKET', `${BUCKET}\n`],
        ['N24_R2_BUCKET', ` ${BUCKET}`],
        ['N24_R2_BUCKET', `"${BUCKET}"`],
        ['N24_R2_BUCKET', BUCKET.toUpperCase()],
        ['N24_R2_BUCKET', `${BUCKET}-`],
        ['N24_R2_ACCESS_KEY_ID', KEYID.toUpperCase()],
        ['N24_R2_ACCESS_KEY_ID', ` ${KEYID}`],
        ['N24_R2_ACCESS_KEY_ID', `${KEYID} `],
        ['N24_R2_ACCESS_KEY_ID', `${KEYID}\r\n`],
        ['N24_R2_ACCESS_KEY_ID', `'${KEYID}'`],
        ['N24_R2_ACCESS_KEY_ID', KEYID.slice(1)],
        ['N24_R2_SECRET_ACCESS_KEY', `${SECRET}\n`],
        ['N24_R2_SECRET_ACCESS_KEY', `"${SECRET}"`],
        ['N24_R2_SECRET_ACCESS_KEY', SECRET.toUpperCase()],
        ['N24_R2_SECRET_ACCESS_KEY', `${SECRET}a`],
        ['N24_R2_ACCOUNT_ID', `${ACCT} `],
        ['N24_R2_ACCOUNT_ID', ACCT.toUpperCase()],
      ];
      for (const [name, value] of cases) {
        let msg = '';
        try {
          clientFromEnv({ ...full, [name]: value });
        } catch (e) {
          msg = String((e as Error).message);
        }
        expect(msg, `${name} ${JSON.stringify(value).length}`).toMatch(/形が違う/);
        expect(names.filter((n) => msg.includes(n))).toEqual([name]);
        for (const v of VALUES) expect(msg.toLowerCase()).not.toContain(v.toLowerCase());
      }
      // 手元の口の形も見る
      let local = '';
      try {
        clientFromEnv({ ...full, N24_R2_ACCOUNT_ID: '', N24_R2_ENDPOINT: 'http://127.0.0.1:9 ' });
      } catch (e) {
        local = String((e as Error).message);
      }
      expect(names.filter((n) => local.includes(n))).toEqual(['N24_R2_ENDPOINT']);
    });
  });

  describe('R2 と公開の口 (apply.mjs を、手元の偽物に向けて走らせる)', () => {
    type Obj = { body: Buffer; etag: string; type: string };
    type Fake = {
      server: Server;
      url: string;
      store: Map<string, Obj>;
      log: string[];
      publicSpots: { id: string; images: string[] }[];
      corruptPut: Set<string>;
      undeletable: Set<string>;
      reappear: Set<string>;
      echoPut: string | null;
      echoDelete: string | null;
      publicRaw: string | null;
    };
    // 1 つの server で、道の形の S3 (/<bucket>/<key>)、公開の GET (/spots/…)、公開の一覧 (/api/spots) を受ける
    function fake(): Promise<Fake> {
      const f = {
        store: new Map<string, Obj>(),
        log: [] as string[],
        publicSpots: [] as { id: string; images: string[] }[],
        corruptPut: new Set<string>(),
        undeletable: new Set<string>(),
        reappear: new Set<string>(),
        echoPut: null as string | null,
        echoDelete: null as string | null,
        publicRaw: null as string | null,
      };
      // echoPut・echoDelete: PUT・DELETE を断り、誤りの文言に、この字と要求の頭 (Authorization)・host・道をそのまま返す (知りうる値を返す置き場の形)
      // publicRaw: 公開の一覧が、この字を JSON でない本文として返す
      const denied = (req: { headers: Record<string, string | string[] | undefined> }, p: string, echo: string) =>
        `<?xml version="1.0" encoding="UTF-8"?><Error><Code>AccessDenied</Code><Message>${echo}; authorization=${req.headers.authorization}; host=${req.headers.host}; path=${p}</Message></Error>`;
      // reappear: 消した直後の 1 回の HEAD だけ無いと答え、その後はまた有る (消した後に別の手が置き直した形)
      const ghosts = new Map<string, { obj: Obj; heads: number }>();
      const server = createServer((req, res) => {
        const p = decodeURIComponent((req.url ?? '').split('?')[0]);
        if (p === '/api/spots' && f.publicRaw !== null) {
          res.writeHead(200, { 'Content-Type': 'text/plain' });
          res.end(f.publicRaw);
          return;
        }
        if (p === '/api/spots') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(f.publicSpots));
          return;
        }
        if (p.startsWith('/spots/') && req.method === 'GET') {
          const o = f.store.get(`bucket/${p.slice(1)}`);
          if (!o) {
            res.writeHead(404);
            res.end();
            return;
          }
          res.writeHead(200, { 'Content-Type': o.type });
          res.end(o.body);
          return;
        }
        const key = p.slice(1); // <bucket>/<key>
        f.log.push(`${req.method} ${key}`);
        if (req.method === 'HEAD') {
          const g = ghosts.get(key);
          if (g && g.heads > 0) {
            g.heads--;
            res.writeHead(404);
            res.end();
            return;
          }
          if (g) {
            f.store.set(key, g.obj);
            ghosts.delete(key);
          }
          const o = f.store.get(key);
          if (!o) {
            res.writeHead(404);
            res.end();
            return;
          }
          res.writeHead(200, { 'Content-Length': o.body.length, ETag: `"${o.etag}"`, 'Content-Type': o.type });
          res.end();
          return;
        }
        if (req.method === 'PUT') {
          const chunks: Buffer[] = [];
          req.on('data', (c) => chunks.push(c));
          req.on('end', () => {
            if (f.echoPut !== null) {
              res.writeHead(403, { 'Content-Type': 'application/xml' });
              res.end(denied(req, p, f.echoPut));
              return;
            }
            const body = Buffer.concat(chunks);
            const d = createHash('md5').update(body).digest();
            if (req.headers['content-md5'] !== d.toString('base64')) {
              res.writeHead(400);
              res.end('BadDigest');
              return;
            }
            const etag = f.corruptPut.has(key) ? 'broken' : d.toString('hex');
            f.store.set(key, { body, etag, type: String(req.headers['content-type']) });
            res.writeHead(200, { ETag: `"${d.toString('hex')}"` });
            res.end();
          });
          return;
        }
        if (req.method === 'DELETE') {
          if (f.echoDelete !== null) {
            res.writeHead(403, { 'Content-Type': 'application/xml' });
            res.end(denied(req, p, f.echoDelete));
            return;
          }
          if (f.reappear.has(key) && f.store.has(key)) ghosts.set(key, { obj: f.store.get(key)!, heads: 1 });
          if (!f.undeletable.has(key)) f.store.delete(key);
          res.writeHead(204);
          res.end();
          return;
        }
        res.writeHead(405);
        res.end();
      });
      return new Promise((resolve) =>
        server.listen(0, '127.0.0.1', () => {
          const { port } = server.address() as { port: number };
          resolve(Object.assign(f, { server, url: `http://127.0.0.1:${port}` }));
        }),
      );
    }
    function run(
      args: string[],
      env: Record<string, string> = {},
    ): Promise<{ code: number | null; out: string; err: string }> {
      return new Promise((resolve) => {
        const p = spawn(process.execPath, ['--no-warnings', APPLY, ...args], {
          env: { ...process.env, N24_R2_ACCOUNT_ID: '', N24_R2_ENDPOINT: '', ...env },
        });
        let out = '';
        let err = '';
        p.stdout.on('data', (d) => (out += d));
        p.stderr.on('data', (d) => (err += d));
        p.on('close', (code) => resolve({ code, out, err }));
      });
    }
    const json = (s: string) => JSON.parse(s.slice(s.indexOf('{')));
    // 作り直しのフォルダ (work) と、レビューした出力のフォルダ (reviewed)。古い URL の頭は偽物の server
    function folders(base: string) {
      const commit = 'c'.repeat(40);
      const ou = (s: string) => `${base}/spots/1700000000000-${s}.jpg`;
      const rows = [
        { n: 1, spotId: A, index: 0, oldUrl: ou('a1'), oldKey: 'spots/1700000000000-a1.jpg', ext: 'jpg' },
        { n: 2, spotId: A, index: 1, oldUrl: ou('a2'), oldKey: 'spots/1700000000000-a2.jpg', ext: 'jpg' },
        { n: 3, spotId: B, index: 0, oldUrl: ou('b1'), oldKey: 'spots/1700000000000-b1.jpg', ext: 'jpg' },
      ];
      const out = (n: number) => Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, n, 0xff, 0xd9]);
      const inp = (n: number) => Buffer.from(`original-${n}`);
      const typeOf = (n: number) => (n === 2 ? 'image/png' : 'image/jpeg'); // 取り込んだときの型 (2 番は png として記録)
      const make = (withVersion: boolean, keyOf = (n: number) => newKey(n)) => {
        const w = tempDir('n24-apply-');
        put(path.join(w, 'manifest.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
        put(
          path.join(w, 'state', 'fetch.jsonl'),
          rows
            .map((r) => JSON.stringify({ n: r.n, size: inp(r.n).length, sha256: sha256(inp(r.n)), type: typeOf(r.n) }))
            .join('\n') + '\n',
        );
        for (const r of rows) {
          put(path.join(w, 'out', `${r.n}.jpg`), out(r.n));
          put(path.join(w, 'in', `${r.n}.jpg`), inp(r.n));
        }
        put(
          path.join(w, 'state', 'process.jsonl'),
          rows
            .map((r) =>
              JSON.stringify({
                n: r.n,
                key: keyOf(r.n),
                sha256: sha256(out(r.n)),
                size: out(r.n).length,
                faces: [],
                manual: [],
                manualSha256: regionsSha([]),
                ...(withVersion ? { version: { commit, dirty: false, code: 'x' } } : {}),
              }),
            )
            .join('\n') + '\n',
        );
        return w;
      };
      return {
        commit,
        rows,
        out,
        inp,
        typeOf,
        ou,
        nu: (n: number) => `${base}/${newKey(n)}`,
        reviewed: make(false),
        work: make(true),
        make,
      };
    }
    const envFor = (f: Fake, extra: Record<string, string> = {}) => ({
      N24_R2_ENDPOINT: f.url,
      N24_R2_ACCESS_KEY_ID: KEYID,
      N24_R2_SECRET_ACCESS_KEY: SECRET,
      N24_R2_BUCKET: 'bucket',
      ...extra,
    });
    const seedOld = (f: Fake, x: ReturnType<typeof folders>) => {
      for (const r of x.rows)
        f.store.set(`bucket/${r.oldKey}`, { body: x.inp(r.n), etag: md5(x.inp(r.n)), type: x.typeOf(r.n) });
      f.publicSpots = [
        { id: A, images: [x.ou('a1'), x.ou('a2')] },
        { id: B, images: [x.ou('b1')] },
      ];
    };

    it('照らし → 回 → SQL → 上げる (毎回置き場を読む) → 公開の URL の照らし → 見分け → 消す (公開の一覧と新しい object の中身を読んでから) → 戻す手', async () => {
      const f = await fake();
      try {
        const x = folders(f.url);
        seedOld(f, x);
        const env = envFor(f);
        expect((await run(['plan', '--work', x.work, '--batch', 'trial', '--max-images', '2'])).code).toBe(1); // 照らしの前は門で止まる
        const cmp = await run(['compare', '--work', x.work, '--reviewed', x.reviewed, '--commit', x.commit]);
        expect(cmp.code).toBe(0);
        expect(json(cmp.out)).toMatchObject({ ok: true, compared: 3, sameBytes: 3, filesSame: 3 });
        expect((await run(['plan', '--work', x.work, '--batch', 'trial', '--max-images', '2'])).code).toBe(0);
        expect((await run(['plan', '--work', x.work, '--batch', 'trial', '--max-images', '2'])).code).toBe(1);
        expect((await run(['plan', '--work', x.work, '--batch', 'rest', '--rest'])).code).toBe(0);
        const sqlDir = path.join(x.work, 'sql');
        const sql = await run(['sql', '--work', x.work, '--batch', 'trial', '--out-dir', sqlDir]);
        expect(json(sql.out)).toMatchObject({ batch: 'trial', spots: 1, images: 2 });

        const up = await run(['upload', '--work', x.work, '--batch', 'trial'], env);
        expect(up.code).toBe(0);
        expect(up.out).toMatch(/宛先: 手元の口/);
        expect(up.out).not.toContain(f.url);
        expect(f.store.get(`bucket/${newKey(1)}`)?.type).toBe('image/jpeg');
        const puts = () => f.log.filter((l) => l.startsWith('PUT')).length;
        const p1 = puts();
        // 2 度目: 置き場を読んで、同じものなので上げない。手元の記録を消しても同じ
        expect((await run(['upload', '--work', x.work, '--batch', 'trial'], env)).out).toContain('"already":2');
        unlinkSync(path.join(x.work, 'state', 'upload.jsonl'));
        expect((await run(['upload', '--work', x.work, '--batch', 'trial'], env)).out).toContain('"already":2');
        expect(puts()).toBe(p1);
        // 別の宛先 (バケット) では、手元の記録があっても続きとみなさず、上げる
        expect(
          (await run(['upload', '--work', x.work, '--batch', 'trial'], envFor(f, { N24_R2_BUCKET: 'other' }))).out,
        ).toContain('"uploaded":2');
        expect(f.store.has(`other/${newKey(1)}`)).toBe(true);
        // 口が 2 つあれば止まる
        const two = await run(
          ['upload', '--work', x.work, '--batch', 'trial'],
          envFor(f, { N24_R2_ACCOUNT_ID: 'acc' }),
        );
        expect(two.code).toBe(1);
        expect(two.err).toMatch(/両方/);

        // 公開の URL: 200・image/jpeg・中身の sha256 が記録と同じ
        expect(json((await run(['check-public', '--work', x.work, '--batch', 'trial'])).out)).toMatchObject({
          checked: 2,
          ok: 2,
          notOk: 0,
        });
        const saved = f.store.get(`bucket/${newKey(2)}`)!;
        f.store.set(`bucket/${newKey(2)}`, { ...saved, body: Buffer.from([0xff, 0xd8, 0, 0, 0, 0, 0, 0, 0xff, 0xd9]) });
        const cp = await run(['check-public', '--work', x.work, '--batch', 'trial']);
        expect(cp.code).toBe(3);
        expect(json(cp.out)).toMatchObject({ wrongHash: 1 });
        // 中身が同じでも、型が image/jpeg でなければ数えない
        f.store.set(`bucket/${newKey(2)}`, { ...saved, type: 'image/png' });
        const ct = await run(['check-public', '--work', x.work, '--batch', 'trial']);
        expect(ct.code).toBe(3);
        expect(json(ct.out)).toMatchObject({ ok: 1, wrongType: 1 });
        f.store.set(`bucket/${newKey(2)}`, saved);

        // 見分け: DB を替える前は old
        expect(json((await run(['diff', '--work', x.work, '--batch', 'trial', '--origin', f.url])).out)).toMatchObject({
          new: 0,
          old: 1,
          other: 0,
          oldRefs: 2,
          newRefs: 0,
        });

        const keys = json((await run(['keys', '--work', x.work, '--batch', 'trial'])).out);
        expect(keys.old).toMatchObject({ count: 2 });
        const del = (confirm?: string) =>
          run(
            [
              'delete',
              '--work',
              x.work,
              '--batch',
              'trial',
              '--origin',
              f.url,
              ...(confirm ? ['--confirm', confirm] : []),
            ],
            env,
          );
        // --confirm が無い・違うときは、置き場にも公開の口にも何も送らない
        const before = f.log.length;
        expect(json((await del()).out)).toMatchObject({ dryRun: true, count: 2, confirm: keys.old.confirm });
        expect((await del('0'.repeat(64))).code).toBe(3);
        expect((await del(keys.new.confirm)).code).toBe(3); // 新しい並びの hash では消さない
        expect(f.log.length).toBe(before);
        // 公開の一覧が、まだ古い並び (DB を替えていない) なら消さない
        expect((await del(keys.old.confirm)).code).toBe(1);
        expect(f.store.has('bucket/spots/1700000000000-a1.jpg')).toBe(true);
        // 公開の一覧が空 (違う origin・欠けた一覧) なら、古い URL を指す画像が 0 でも消さない (回の spot が全部新しい並び、を見る)
        f.publicSpots = [];
        expect((await del(keys.old.confirm)).code).toBe(1);
        expect(f.store.has('bucket/spots/1700000000000-a1.jpg')).toBe(true);
        // DB を替えた後の形
        f.publicSpots = [
          { id: A, images: [x.nu(1), x.nu(2)] },
          { id: B, images: [x.ou('b1')] },
        ];
        expect(json((await run(['diff', '--work', x.work, '--batch', 'trial', '--origin', f.url])).out)).toMatchObject({
          new: 1,
          old: 0,
          oldRefs: 0,
          newRefs: 2,
        });
        // 回の外の spot が古い URL を指していても消さない
        f.publicSpots.push({ id: 'c', images: [x.ou('a2')] });
        expect((await del(keys.old.confirm)).code).toBe(1);
        f.publicSpots.pop();
        // 新しい object が、同じ大きさで違う中身なら消さない
        f.store.set(`bucket/${newKey(1)}`, { ...f.store.get(`bucket/${newKey(1)}`)!, etag: 'different' });
        expect((await del(keys.old.confirm)).code).toBe(1);
        f.store.set(`bucket/${newKey(1)}`, { body: x.out(1), etag: md5(x.out(1)), type: 'image/jpeg' });
        expect(f.store.has('bucket/spots/1700000000000-a1.jpg')).toBe(true);
        // 消しても残る object があれば、終了 3 で残りの数を出す
        f.undeletable.add('bucket/spots/1700000000000-a2.jpg');
        const d1 = await del(keys.old.confirm);
        expect(d1.code).toBe(3);
        expect(d1.out).toContain('"stillThere":1');
        f.undeletable.clear();
        // 消した直後の読みでは無くても、最後の読みで有れば (置き直された)、失敗 0 でも終了 3
        f.reappear.add('bucket/spots/1700000000000-a2.jpg');
        const dr = await del(keys.old.confirm);
        expect(dr.code).toBe(3);
        expect(dr.out).toContain('"failed":0,"stillThere":1');
        f.reappear.clear();
        const d2 = await del(keys.old.confirm);
        expect(d2.code).toBe(0);
        expect(f.store.has('bucket/spots/1700000000000-a1.jpg')).toBe(false);
        expect(f.store.has('bucket/spots/1700000000000-a2.jpg')).toBe(false);
        expect(f.store.has('bucket/spots/1700000000000-b1.jpg')).toBe(true); // 残りの回の古い object は残る

        // 戻す手: 古い object を元から同じ key で上げ直す (承認の hash のときだけ)
        expect(
          (await run(['restore-old', '--work', x.work, '--batch', 'trial', '--confirm', keys.new.confirm], env)).code,
        ).toBe(3);
        // 元が、取り込んだときの記録と違えば、その枚は上げない (失敗に数える)
        put(path.join(x.work, 'in', '1.jpg'), Buffer.from('tampered'));
        const ro = await run(['restore-old', '--work', x.work, '--batch', 'trial', '--confirm', keys.old.confirm], env);
        expect(ro.code).toBe(3);
        expect(ro.out).toContain('"uploaded":1');
        expect(ro.out).toContain('"failed":1');
        expect(f.store.has('bucket/spots/1700000000000-a1.jpg')).toBe(false);
        expect(f.store.get('bucket/spots/1700000000000-a2.jpg')?.type).toBe('image/png'); // 取り込んだときの型で戻す
        put(path.join(x.work, 'in', '1.jpg'), x.inp(1));
        expect(
          (await run(['restore-old', '--work', x.work, '--batch', 'trial', '--confirm', keys.old.confirm], env)).out,
        ).toContain('"uploaded":1,"already":1');
        expect(f.store.get('bucket/spots/1700000000000-a1.jpg')?.body.toString()).toBe('original-1');
        expect(
          (await run(['restore-old', '--work', x.work, '--batch', 'trial', '--confirm', keys.old.confirm], env)).out,
        ).toContain('"already":2');

        // 戻す手: 新しい object を消す。公開の一覧が新しい URL を指している間は消さない
        expect(
          (
            await run(
              ['delete-new', '--work', x.work, '--batch', 'trial', '--origin', f.url, '--confirm', keys.new.confirm],
              env,
            )
          ).code,
        ).toBe(1);
        f.publicSpots = [
          { id: A, images: [x.ou('a1'), x.ou('a2')] },
          { id: B, images: [x.ou('b1')] },
        ]; // 逆向きの SQL の後の形
        expect(
          (
            await run(
              ['delete-new', '--work', x.work, '--batch', 'trial', '--origin', f.url, '--confirm', keys.old.confirm],
              env,
            )
          ).code,
        ).toBe(3);
        // 消しても読めるものがあれば、失敗に数えて終了 3
        f.undeletable.add(`bucket/${newKey(1)}`);
        const dnStuck = await run(
          ['delete-new', '--work', x.work, '--batch', 'trial', '--origin', f.url, '--confirm', keys.new.confirm],
          env,
        );
        expect(dnStuck.code).toBe(3);
        expect(dnStuck.out).toContain('"failed":1');
        f.undeletable.clear();
        const dn = await run(
          ['delete-new', '--work', x.work, '--batch', 'trial', '--origin', f.url, '--confirm', keys.new.confirm],
          env,
        );
        expect(dn.code).toBe(0);
        expect(f.store.has(`bucket/${newKey(1)}`)).toBe(false);

        // 照らしの後に出力が変わったら、門で止まる
        put(path.join(x.work, 'out', '3.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
        expect((await run(['upload', '--work', x.work, '--batch', 'rest'], env)).code).toBe(1);
      } finally {
        await new Promise((r) => f.server.close(r));
      }
    }, 120_000); // 子の process を 40 回ほど起こす (1 本で 13 秒ほど。手元で全部の test を並べて流すと 30 秒を超えた)

    it('新しい object を消す前に、回の spot が公開の一覧に全部あることを見る (空の一覧・一部の一覧では消さない)', async () => {
      const f = await fake();
      try {
        const x = folders(f.url);
        seedOld(f, x);
        const env = envFor(f);
        expect((await run(['compare', '--work', x.work, '--reviewed', x.reviewed, '--commit', x.commit])).code).toBe(0);
        expect((await run(['plan', '--work', x.work, '--batch', 'all', '--rest'])).code).toBe(0);
        expect((await run(['upload', '--work', x.work, '--batch', 'all'], env)).code).toBe(0);
        const keys = json((await run(['keys', '--work', x.work, '--batch', 'all'])).out);
        const dn = () =>
          run(
            ['delete-new', '--work', x.work, '--batch', 'all', '--origin', f.url, '--confirm', keys.new.confirm],
            env,
          );
        const newLeft = () => [1, 2, 3].filter((n) => f.store.has(`bucket/${newKey(n)}`)).length;
        f.publicSpots = []; // 空の一覧 (違う origin・欠けた一覧)
        const e1 = await dn();
        expect(e1.code).toBe(1);
        expect(e1.err).toMatch(/全部は無い/);
        f.publicSpots = [{ id: A, images: [x.ou('a1'), x.ou('a2')] }]; // 一部の一覧 (回の B が無い)
        expect((await dn()).code).toBe(1);
        expect(newLeft()).toBe(3);
        f.publicSpots = [
          { id: A, images: [x.ou('a1'), x.ou('a2')] },
          { id: B, images: [x.ou('b1')] },
        ];
        expect((await dn()).code).toBe(0);
        expect(newLeft()).toBe(0);
      } finally {
        await new Promise((r) => f.server.close(r));
      }
    });

    it('置き場の新しい key に違う中身があれば上書きしない。上げた後の読み直しが合わなければ失敗にする', async () => {
      const f = await fake();
      try {
        const x = folders(f.url);
        const env = envFor(f);
        expect((await run(['compare', '--work', x.work, '--reviewed', x.reviewed, '--commit', x.commit])).code).toBe(0);
        expect((await run(['plan', '--work', x.work, '--batch', 'all', '--rest'])).code).toBe(0);
        // 同じ大きさで違う中身 (md5 が違う) は、済みとみなさず、上書きもしない
        f.store.set(`bucket/${newKey(3)}`, {
          body: Buffer.alloc(10, 7),
          etag: md5(Buffer.alloc(10, 7)),
          type: 'image/jpeg',
        });
        f.corruptPut.add(`bucket/${newKey(2)}`);
        const r = await run(['upload', '--work', x.work, '--batch', 'all'], env);
        expect(r.code).toBe(3);
        expect(r.out).toContain('"uploaded":1');
        expect(r.out).toContain('"failed":2');
        expect(f.store.get(`bucket/${newKey(3)}`)?.body.equals(Buffer.alloc(10, 7))).toBe(true);
      } finally {
        await new Promise((r) => f.server.close(r));
      }
    });

    it('門: 照らしの後に台帳が変わった・古い key と新しい key が重なる・照らしが通っていない、のどれでも止まる', async () => {
      const f = await fake();
      try {
        const x = folders(f.url);
        expect((await run(['compare', '--work', x.work, '--reviewed', x.reviewed, '--commit', x.commit])).code).toBe(0);
        const m = path.join(x.work, 'manifest.jsonl');
        const orig = readFileSync(m, 'utf8');
        put(m, orig.split('a1.jpg').join('a9.jpg'));
        expect((await run(['plan', '--work', x.work, '--batch', 't', '--rest'])).err).toMatch(/台帳が変わった/);
        put(m, orig);
        // 新しい key が古い key と同じ (台帳を書き換えて新しい object を消させる形)
        const y = folders(f.url);
        const bad = y.make(true, (n) => (n === 1 ? 'spots/1700000000000-a2.jpg' : newKey(n)));
        const rev = y.make(false, (n) => (n === 1 ? 'spots/1700000000000-a2.jpg' : newKey(n)));
        expect((await run(['compare', '--work', bad, '--reviewed', rev, '--commit', y.commit])).code).toBe(0);
        expect((await run(['plan', '--work', bad, '--batch', 't', '--rest'])).err).toMatch(/重なる/);
        // 照らしが通っていない
        put(path.join(x.reviewed, 'out', '2.jpg'), Buffer.from([0xff, 0xd8, 0x00, 0xff, 0xd9]));
        const recs = readFileSync(path.join(x.reviewed, 'state', 'process.jsonl'), 'utf8')
          .split('\n')
          .filter(Boolean)
          .map((l) => JSON.parse(l));
        recs[1].sha256 = sha256(Buffer.from([0xff, 0xd8, 0x00, 0xff, 0xd9]));
        put(path.join(x.reviewed, 'state', 'process.jsonl'), recs.map((r) => JSON.stringify(r)).join('\n') + '\n');
        expect((await run(['compare', '--work', x.work, '--reviewed', x.reviewed, '--commit', x.commit])).code).toBe(3);
        expect((await run(['plan', '--work', x.work, '--batch', 't', '--rest'])).code).toBe(1);
      } finally {
        await new Promise((r) => f.server.close(r));
      }
    });

    it('spot を選んだ回 (--spots-file): ほかの回にある spot は --redo のときだけ。台帳に無い spot は止める', async () => {
      const f = await fake();
      try {
        const x = folders(f.url);
        expect((await run(['compare', '--work', x.work, '--reviewed', x.reviewed, '--commit', x.commit])).code).toBe(0);
        expect((await run(['plan', '--work', x.work, '--batch', 'trial', '--rest'])).code).toBe(0);
        const list = path.join(x.work, 'pick.txt');
        put(list, `${B}\n`);
        expect((await run(['plan', '--work', x.work, '--batch', 'trial-b', '--spots-file', list])).err).toMatch(
          /--redo/,
        );
        const ok = await run(['plan', '--work', x.work, '--batch', 'trial-b', '--spots-file', list, '--redo']);
        expect(ok.code).toBe(0);
        expect(JSON.parse(readFileSync(path.join(x.work, 'batches', 'trial-b.json'), 'utf8'))).toMatchObject({
          spotIds: [B],
          ns: [3],
          redo: true,
        });
        put(list, '33333333-3333-4333-8333-333333333333\n');
        expect(
          (await run(['plan', '--work', x.work, '--batch', 'trial-c', '--spots-file', list, '--redo'])).err,
        ).toMatch(/台帳に無い/);
      } finally {
        await new Promise((r) => f.server.close(r));
      }
    });

    it('鍵が足りないとき・口が 2 つのとき・形が違うときは、名だけを出して止まる (値は出さず、動いている置き場への要求も 0)', async () => {
      const f = await fake();
      try {
        const x = folders(f.url);
        expect((await run(['compare', '--work', x.work, '--reviewed', x.reviewed, '--commit', x.commit])).code).toBe(0);
        expect((await run(['plan', '--work', x.work, '--batch', 'k', '--rest'])).code).toBe(0);
        const none = {
          N24_R2_ACCOUNT_ID: '',
          N24_R2_ENDPOINT: '',
          N24_R2_ACCESS_KEY_ID: '',
          N24_R2_SECRET_ACCESS_KEY: '',
          N24_R2_BUCKET: '',
        };
        const up = (env: Record<string, string>) => run(['upload', '--work', x.work, '--batch', 'k'], env);
        const noKey = await up(none);
        expect(noKey.code).toBe(1);
        for (const name of [
          'N24_R2_ACCESS_KEY_ID',
          'N24_R2_SECRET_ACCESS_KEY',
          'N24_R2_BUCKET',
          'N24_R2_ACCOUNT_ID か N24_R2_ENDPOINT',
        ])
          expect(noKey.err).toContain(name);
        // 一部だけある: 足りない名だけを出し、ある値は出さない
        const some = await up({ ...none, N24_R2_ENDPOINT: f.url, N24_R2_ACCESS_KEY_ID: KEYID, N24_R2_BUCKET: BUCKET });
        expect(some.code).toBe(1);
        expect(some.err).toContain('N24_R2_SECRET_ACCESS_KEY');
        expect(some.err).not.toMatch(/N24_R2_ACCESS_KEY_ID|N24_R2_BUCKET|N24_R2_ACCOUNT_ID か/);
        // 口が 2 つ
        const two = await up({
          N24_R2_ACCOUNT_ID: ACCT,
          N24_R2_ENDPOINT: f.url,
          N24_R2_ACCESS_KEY_ID: KEYID,
          N24_R2_SECRET_ACCESS_KEY: SECRET,
          N24_R2_BUCKET: BUCKET,
        });
        expect(two.code).toBe(1);
        expect(two.err).toMatch(/両方/);
        // 形が違う (bucket の末尾に空白・鍵の ID が大文字)
        const odd = await up(envFor(f, { N24_R2_BUCKET: `${BUCKET} `, N24_R2_ACCESS_KEY_ID: KEYID.toUpperCase() }));
        expect(odd.code).toBe(1);
        expect(odd.err).toMatch(/形が違う.*N24_R2_ACCESS_KEY_ID.*N24_R2_BUCKET/);
        for (const r of [noKey, some, two, odd])
          for (const v of VALUES) expect((r.out + r.err).toLowerCase()).not.toContain(v.toLowerCase());
        expect(f.log).toEqual([]); // 動いている置き場に、要求を 1 つも送っていない
        expect(existsSync(path.join(x.work, 'state', 'upload.jsonl'))).toBe(false);
        expect(existsSync(path.join(x.work, 'state', 'upload-error.jsonl'))).toBe(false);
      } finally {
        await new Promise((r) => f.server.close(r));
      }
    });

    it('成功の道と失敗の道を作り物の値で流しても、出力・すべての記録・status・一番上の誤りに値を出さない (置き場が誤りの文言に要求の頭・鍵の ID・秘密・bucket を返す形を含む)', async () => {
      const f = await fake();
      try {
        const x = folders(f.url);
        for (const r of x.rows)
          f.store.set(`${BUCKET}/${r.oldKey}`, { body: x.inp(r.n), etag: md5(x.inp(r.n)), type: x.typeOf(r.n) });
        const oldState = [
          { id: A, images: [x.ou('a1'), x.ou('a2')] },
          { id: B, images: [x.ou('b1')] },
        ];
        const newState = [
          { id: A, images: [x.nu(1), x.nu(2)] },
          { id: B, images: [x.nu(3)] },
        ];
        f.publicSpots = oldState;
        const env = envFor(f, { N24_R2_BUCKET: BUCKET });
        expect((await run(['compare', '--work', x.work, '--reviewed', x.reviewed, '--commit', x.commit])).code).toBe(0);
        expect((await run(['plan', '--work', x.work, '--batch', 'v', '--rest'])).code).toBe(0);
        const outs: string[] = [];
        const go = async (args: string[], e: Record<string, string> = env) => {
          const r = await run(args, e);
          outs.push(r.out, r.err);
          return r;
        };
        const w = ['--work', x.work, '--batch', 'v'];
        // 知りうる値を全部返す置き場 (秘密は要求に載らないが、最悪の形として返させる)
        const echo = `key=${KEYID}; secret=${SECRET}; bucket=${BUCKET}`;
        // 上げる: 断られる → 通る
        f.echoPut = echo;
        expect((await go(['upload', ...w])).code).toBe(3);
        f.echoPut = null;
        expect((await go(['upload', ...w])).out).toContain('"uploaded":3');
        const keys = json((await go(['keys', ...w])).out);
        // 古い object を消す: 断られる → 通る
        f.publicSpots = newState;
        f.echoDelete = echo;
        expect((await go(['delete', ...w, '--origin', f.url, '--confirm', keys.old.confirm])).code).toBe(3);
        f.echoDelete = null;
        expect((await go(['delete', ...w, '--origin', f.url, '--confirm', keys.old.confirm])).code).toBe(0);
        // 古い object を上げ直す: 断られる → 通る
        f.echoPut = echo;
        expect((await go(['restore-old', ...w, '--confirm', keys.old.confirm])).code).toBe(3);
        f.echoPut = null;
        expect((await go(['restore-old', ...w, '--confirm', keys.old.confirm])).out).toContain('"uploaded":3');
        // 新しい object を消す: 断られる → 通る
        f.publicSpots = oldState;
        f.echoDelete = echo;
        expect((await go(['delete-new', ...w, '--origin', f.url, '--confirm', keys.new.confirm])).code).toBe(3);
        f.echoDelete = null;
        expect((await go(['delete-new', ...w, '--origin', f.url, '--confirm', keys.new.confirm])).code).toBe(0);
        expect((await go(['status', '--work', x.work])).code).toBe(0);
        // 一番上の誤り (応答の本文を含む形): 公開の一覧が JSON でない本文を返す。Node の文言は本文の頭 10 字ほどを含むので、そこに収まる短い bucket の名で見る (頭が n・t・f や数字だと、本文を含まない文言になる)
        f.publicRaw = 'k24b; denied';
        const top = await go(
          ['delete', ...w, '--origin', f.url, '--confirm', keys.old.confirm],
          envFor(f, { N24_R2_BUCKET: 'k24b' }),
        );
        expect(top.code).toBe(1);
        expect(top.err).toContain('<…>; deni'); // 本文が一番上の誤りまで届き、値が外れた
        // 置き場の文言が 4 つの誤りの記録まで届き、値が外れている。成功の記録もある
        for (const stage of ['upload-error', 'delete-error', 'restore-old-error', 'delete-new-error']) {
          const t = readFileSync(path.join(x.work, 'state', `${stage}.jsonl`), 'utf8');
          expect(t, stage).toContain('secret=<…>');
          expect(t, stage).toContain('Credential=<…>/');
        }
        for (const stage of ['upload', 'delete', 'restore-old', 'delete-new'])
          expect(existsSync(path.join(x.work, 'state', `${stage}.jsonl`)), stage).toBe(true);
        // state/ と batches/ の下の全部のファイルと、全部の出力を、値で探す (大文字・小文字を問わない)
        const files = ['state', 'batches'].flatMap((d) =>
          readdirSync(path.join(x.work, d)).map((n) => readFileSync(path.join(x.work, d, n), 'utf8')),
        );
        for (const t of [...outs, ...files])
          for (const v of [KEYID, SECRET, BUCKET, 'k24b']) expect(t.toLowerCase()).not.toContain(v.toLowerCase());
      } finally {
        await new Promise((r) => f.server.close(r));
      }
    }, 120_000);

    it('keys は、書く前に元の画像と出力のファイルそのものを記録と照らし、違えばどのファイルも書かずに止まる', async () => {
      const x = folders('http://127.0.0.1:9');
      const prep = async () => {
        const wk = x.make(true);
        expect((await run(['compare', '--work', wk, '--reviewed', x.reviewed, '--commit', x.commit])).code).toBe(0);
        expect((await run(['plan', '--work', wk, '--batch', 'f', '--rest'])).code).toBe(0);
        return wk;
      };
      const editJsonl = (file: string, n: number, change: (o: Record<string, unknown>) => Record<string, unknown>) =>
        put(
          file,
          readFileSync(file, 'utf8')
            .split('\n')
            .filter(Boolean)
            .map((l) => {
              const o = JSON.parse(l);
              return JSON.stringify(o.n === n ? change(o) : o);
            })
            .join('\n') + '\n',
        );
      const stopped = async (wk: string, counts: string) => {
        const r = await run(['keys', '--work', wk, '--batch', 'f']);
        expect(r.code).toBe(1);
        expect(r.err).toContain(counts);
        for (const name of ['f.old-keys.txt', 'f.old-keys.detail.tsv', 'f.new-keys.txt', 'f.new-keys.detail.tsv'])
          expect(existsSync(path.join(wk, 'batches', name))).toBe(false);
      };
      let wk = await prep();
      put(path.join(wk, 'in', '2.jpg'), Buffer.from('original-X')); // 元の画像を書き換える (同じ大きさ)
      await stopped(wk, '元の画像 1 枚・出力 0 枚');
      wk = await prep();
      unlinkSync(path.join(wk, 'in', '1.jpg')); // 元の画像が無い
      await stopped(wk, '元の画像 1 枚・出力 0 枚');
      wk = await prep();
      editJsonl(path.join(wk, 'state', 'fetch.jsonl'), 3, (o) => ({ ...o, sha256: 'f'.repeat(64) })); // 取り込みの記録の sha256 がファイルと違う
      await stopped(wk, '元の画像 1 枚・出力 0 枚');
      wk = await prep();
      editJsonl(path.join(wk, 'state', 'fetch.jsonl'), 1, (o) => ({ ...o, size: Number(o.size) + 1 })); // 取り込みの記録の大きさがファイルと違う
      await stopped(wk, '元の画像 1 枚・出力 0 枚');
      wk = await prep();
      editJsonl(path.join(wk, 'state', 'process.jsonl'), 2, (o) => ({ ...o, size: Number(o.size) + 1 })); // 出力の記録の大きさだけを、照らしの後に変える (門は sha256 と key を見る)
      await stopped(wk, '元の画像 0 枚・出力 1 枚');
      wk = await prep();
      expect((await run(['keys', '--work', wk, '--batch', 'f'])).code).toBe(0); // 揃っていれば書く
      expect(existsSync(path.join(wk, 'batches', 'f.old-keys.detail.tsv'))).toBe(true);
    }, 120_000);

    it('keys は、key の並びとは別に、key ごとの大きさと sha256 の並び (detail) も書く。承認の hash は key だけの並びのまま', async () => {
      const x = folders('http://127.0.0.1:9');
      const keyOf = (n: number) => newKey(4 - n); // 新しい key を番号と逆の順にして、並べ替えが効くことを見る
      const reviewed = x.make(false, keyOf);
      const work = x.make(true, keyOf);
      expect((await run(['compare', '--work', work, '--reviewed', reviewed, '--commit', x.commit])).code).toBe(0);
      expect((await run(['plan', '--work', work, '--batch', 'd', '--rest'])).code).toBe(0);
      const r = await run(['keys', '--work', work, '--batch', 'd']);
      expect(r.code).toBe(0);
      const out = json(r.out);
      const read = (name: string) => readFileSync(path.join(work, 'batches', name), 'utf8');
      const [oldKeys, oldDetail, newKeys, newDetail] = [
        'd.old-keys.txt',
        'd.old-keys.detail.tsv',
        'd.new-keys.txt',
        'd.new-keys.detail.tsv',
      ].map(read);
      // 古い object は取り込んだときの記録、新しい object は出力の記録の値。key の小さい順
      expect(oldDetail).toBe(
        x.rows
          .map((row) => `${row.oldKey}\t${x.inp(row.n).length}\t${sha256(x.inp(row.n))}`)
          .sort()
          .join('\n') + '\n',
      );
      expect(newDetail).toBe(
        [3, 2, 1].map((n) => `${keyOf(n)}\t${x.out(n).length}\t${sha256(x.out(n))}`).join('\n') + '\n',
      );
      // key の列は、key の並びのファイルと同じ順
      const keyColumn = (t: string) =>
        t
          .split('\n')
          .filter(Boolean)
          .map((l) => l.split('\t')[0])
          .join('\n') + '\n';
      expect(keyColumn(oldDetail)).toBe(oldKeys);
      expect(keyColumn(newDetail)).toBe(newKeys);
      // detail の hash を出す。承認の hash (keysSha256・confirm) は key だけの並びのまま
      expect(out.old.detailSha256).toBe(sha256(oldDetail));
      expect(out.new.detailSha256).toBe(sha256(newDetail));
      expect(out.old.keysSha256).toBe(sha256(oldKeys));
      expect(out.new.keysSha256).toBe(sha256(newKeys));
      const manifestSha256 = sha256(readFileSync(path.join(work, 'manifest.jsonl')));
      expect(out.old.confirm).toBe(
        approvalDigest({ kind: 'old', keys: oldKeys.split('\n').filter(Boolean), manifestSha256 }).confirm,
      );
      expect(out.new.confirm).toBe(
        approvalDigest({ kind: 'new', keys: newKeys.split('\n').filter(Boolean), manifestSha256 }).confirm,
      );
      // 取り込みの記録が欠けた枚があれば、どのファイルも書かずに止まる
      const w2 = x.make(true, keyOf);
      expect((await run(['compare', '--work', w2, '--reviewed', reviewed, '--commit', x.commit])).code).toBe(0);
      expect((await run(['plan', '--work', w2, '--batch', 'd', '--rest'])).code).toBe(0);
      const fetchFile = path.join(w2, 'state', 'fetch.jsonl');
      put(
        fetchFile,
        readFileSync(fetchFile, 'utf8')
          .split('\n')
          .filter((l) => l && JSON.parse(l).n !== 2)
          .join('\n') + '\n',
      );
      const miss = await run(['keys', '--work', w2, '--batch', 'd']);
      expect(miss.code).toBe(1);
      for (const name of ['d.old-keys.txt', 'd.old-keys.detail.tsv', 'd.new-keys.txt', 'd.new-keys.detail.tsv'])
        expect(existsSync(path.join(w2, 'batches', name))).toBe(false);
    });

    it('置き場につながらないときの誤りの字に、口のホストを出さない', async () => {
      const f = await fake();
      try {
        const x = folders(f.url);
        expect((await run(['compare', '--work', x.work, '--reviewed', x.reviewed, '--commit', x.commit])).code).toBe(0);
        expect((await run(['plan', '--work', x.work, '--batch', 't', '--rest'])).code).toBe(0);
        const r = await run(
          ['upload', '--work', x.work, '--batch', 't'],
          envFor(f, { N24_R2_ENDPOINT: 'http://no-such-host-n24.invalid:9' }),
        );
        expect(r.code).toBe(3);
        const recorded = readFileSync(path.join(x.work, 'state', 'upload-error.jsonl'), 'utf8');
        for (const s of [r.out, r.err, recorded]) expect(s).not.toMatch(/no-such-host-n24/);
        // 一番上で止まる誤り (消す前の新しい object の読みが繋がらない) も、ホストを出さない
        f.publicSpots = [
          { id: A, images: [x.nu(1), x.nu(2)] },
          { id: B, images: [x.nu(3)] },
        ];
        const keys = json((await run(['keys', '--work', x.work, '--batch', 't'])).out);
        const d = await run(
          ['delete', '--work', x.work, '--batch', 't', '--origin', f.url, '--confirm', keys.old.confirm],
          envFor(f, { N24_R2_ENDPOINT: 'http://no-such-host-n24.invalid:9' }),
        );
        expect(d.code).toBe(1);
        expect(d.err).toMatch(/止まった/);
        for (const s of [d.out, d.err]) expect(s).not.toMatch(/no-such-host-n24/);
      } finally {
        await new Promise((r) => f.server.close(r));
      }
    });
  });
});
