/**
 * 切り替えの変換と照らしの道具 (db/convert/) が、書き出し (JSONL) を読む形のテスト (#77 のレビュー 3 回目の推奨 2)
 *
 * - 行は \n だけで分ける。字の中の U+2028・U+2029 では分けない
 *   (Postgres の JSON は、この 2 つの字を逃がさずに出す。Node 24 の readline は、この 2 つの字でも行を分けた)。
 * - CRLF の書き出しも読める。
 * - DB には繋がない: 変換は SQL を出すだけ。照らしは、書き出しを読み終えた後に、届かない DB で止まる (読みが通った印)。
 */
import { describe, it, expect, afterAll } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const CONVERT_DIR = path.resolve(__dirname, '../../../db/convert');
const LINE_SEPARATOR = ' ';
const PARAGRAPH_SEPARATOR = ' ';
const SPOT_ID = '11111111-1111-4111-8111-111111111111';

const spot = {
  id: SPOT_ID,
  title: `駅前${LINE_SEPARATOR}広場`,
  description: `1 段目${PARAGRAPH_SEPARATOR}2 段目`,
  rating: 7,
  best_time: [8, 10],
  lat: 35.68123456789012,
  lng: 139.76712345678901,
  audience_attributes: ['学生'],
  car_accessibility: 'allowed',
  images: [],
  created_at: '2026-04-05T10:20:30.12+00:00',
  updated_at: '2026-04-05T10:20:30.123456+00:00',
};
const records = [
  { table: 'spots', row: spot },
  {
    table: 'spot_history',
    row: {
      id: '22222222-2222-4222-8222-222222222222',
      spot_id: SPOT_ID,
      snapshot: spot,
      operation: 'INSERT',
      created_at: '2026-04-05T10:20:30.12+00:00',
    },
  },
  {
    table: 'api_keys',
    row: {
      id: '33333333-3333-4333-8333-333333333333',
      app_name: `外の${LINE_SEPARATOR}アプリ`,
      api_key_hash: 'a'.repeat(64),
      api_key_prefix: 'mssb_aaaaaaaa',
      is_active: true,
      created_at: '2026-04-01T01:02:03+00:00',
      updated_at: '2026-04-01T01:02:03+00:00',
    },
  },
  { table: '_counts', name: 'spots', count: 1 },
  { table: '_counts', name: 'spot_history', count: 1 },
  { table: '_counts', name: 'api_keys', count: 1 },
  { table: '_counts', name: 'api_access_logs', count: 0 },
];

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'convert-tools-'));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

function writeExport(name: string, newline: string): string {
  const file = path.join(dir, name);
  fs.writeFileSync(file, records.map((r) => JSON.stringify(r)).join(newline) + newline);
  return file;
}

/** 子の process (道具) を待つ上限。手元で vitest を 5 本同時に流すと、子を起こす test が最大 17 秒かかった (#120 の測り) ので、20 秒から延ばした */
const CHILD_TIMEOUT_MS = 60_000;

function run(tool: string, args: string[], env: Record<string, string> = {}) {
  return spawnSync(process.execPath, [path.join(CONVERT_DIR, tool), ...args], {
    encoding: 'utf8',
    env: { ...process.env, ...env },
    timeout: CHILD_TIMEOUT_MS,
  });
}

// 子の process を同期で起こすので、起動の時間 (ふだん 0.5〜1.3 秒) が test の時間になる。手元で vitest を何本も同時に流すと、
// CPU の取り合いで起動が延び、既定の 5 秒で時間切れになった (#48 の J79。vitest は同期で止まった test も、終わった後に経過の時間で切る)。
// 上限は子の上限より長くする: 子が止まったときは、vitest の時間切れではなく spawnSync の時間切れ (status が null) で落ちる (#120)
describe('切り替えの道具の、書き出しの読み方', { timeout: CHILD_TIMEOUT_MS + 10_000 }, () => {
  it('前提: 書き出しの字の中に U+2028・U+2029 がそのまま入っている (JSON.stringify は逃がさない)', () => {
    const text = fs.readFileSync(writeExport('check.jsonl', '\n'), 'utf8');
    expect(text).toContain(LINE_SEPARATOR);
    expect(text).toContain(PARAGRAPH_SEPARATOR);
    expect(text.split('\n').filter(Boolean)).toHaveLength(records.length);
  });

  it.each([
    ['LF', '\n'],
    ['CRLF', '\r\n'],
  ])('変換 (to-mysql.mjs) は、U+2028・U+2029 を含む %s の書き出しを読み、行を分けない', (name, newline) => {
    const result = run('to-mysql.mjs', [writeExport(`export-${name}.jsonl`, newline)]);

    expect(result.stderr).not.toContain('JSON でない');
    expect(result.status).toBe(0);
    expect(result.stderr).toContain('作った: spots 1、spot_history 1、api_keys 1、api_access_logs 0');
    expect(result.stdout).toContain(`駅前${LINE_SEPARATOR}広場`);
    expect(result.stdout).toContain(`1 段目${PARAGRAPH_SEPARATOR}2 段目`);
  });

  it('照らし (compare-with-mysql.mjs) は、U+2028・U+2029 を含む書き出しを読み終え、届かない DB で止まる', () => {
    const result = run('compare-with-mysql.mjs', [writeExport('export-compare.jsonl', '\n')], {
      DB_HOST: '127.0.0.1',
      DB_PORT: '1',
      DB_USER: 'convert-test',
      DB_PASSWORD: 'convert-test',
      DB_NAME: 'convert_test',
    });

    expect(result.stderr).not.toContain('JSON でない');
    expect(result.stderr).toContain('止めた: DB に繋げない');
    expect(result.status).toBe(2);
  });
});
