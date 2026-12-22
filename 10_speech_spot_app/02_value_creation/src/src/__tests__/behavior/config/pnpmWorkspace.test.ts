/**
 * 振る舞いテスト: pnpm に公開から 7 日の版だけを解かせる設定 (アプリの pnpm-workspace.yaml。#106)
 *
 * 仕様根拠:
 *   - CICD.md の「依存の更新」の「7日の待ち」と「pnpm の設定を変えるとき」(DEP-01)
 *
 * pnpm 10 は yaml の知らない鍵を黙って読み飛ばす。鍵の字を 1 つ誤ると、7 日の門が黙って外れる (#106 で試した)。
 * ここでは、頭の段の鍵の名と値を字で留め、字の誤り・行の削除・値の変更を CI の pnpm test で赤にする。
 * pnpm が本当に止まることは、CICD.md の「止まる」試しで確かめる (ここでは pnpm を走らせない)。
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** アプリのフォルダ (package.json と pnpm-workspace.yaml がある所) */
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');

/** yaml の頭の段 (字下げの無い行) の「鍵: 値」を読む。コメントの行と空の行は飛ばし、値の後ろのコメントは外す */
function topLevelEntries(text: string): Map<string, string> {
  const entries = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    if (line === '' || line.startsWith('#') || /^\s/.test(line)) continue;
    const m = /^([^:\s]+):(.*)$/.exec(line);
    if (!m) continue;
    entries.set(m[1], m[2].replace(/\s+#.*$/, '').trim());
  }
  return entries;
}

describe('pnpm の 7 日の設定 (pnpm-workspace.yaml)', () => {
  it('DEP-01: 7 日 (10080 分)・満たせないときは止まる・時刻の無い版は満たさない、の 3 つの鍵が、この字と値で頭の段にある', () => {
    const entries = topLevelEntries(fs.readFileSync(path.join(appDir, 'pnpm-workspace.yaml'), 'utf8'));

    expect(entries.get('minimumReleaseAge')).toBe('10080');
    expect(entries.get('minimumReleaseAgeStrict')).toBe('true');
    expect(entries.get('minimumReleaseAgeIgnoreMissingTime')).toBe('false');
  });
});
