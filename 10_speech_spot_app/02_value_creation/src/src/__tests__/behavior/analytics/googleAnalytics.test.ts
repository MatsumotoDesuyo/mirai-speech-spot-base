/**
 * 振る舞いテスト: Google アナリティクス (GA4) のタグ (src/lib/analytics/googleAnalytics.ts)
 *
 * 仕様根拠:
 *   - MapView.md の「全頁に共通（layout）」の「計測」(ANL-01 ~ ANL-06)
 *   - repo の直下の ORGANIZATION.md の「カタログ」・「計測の識別子」・「同意」の項 (#87 の M1・M2)
 *
 * ANL-01 ~ ANL-05: インラインの script の文を node:vm で、偽の window・document の上で走らせ、
 * dataLayer に積まれたものと、足されたローダーの script を読む。
 * ANL-06: 部品 (GoogleAnalytics.tsx) と layout.tsx のソースを字で読む (#95 のレビュー 1 回目の推奨 2)。
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import {
  CONSENT_DENIED_REGIONS,
  GA_LOADER_URL,
  GA_MEASUREMENT_ID,
  GA_PRODUCTION_HOSTNAME,
  gtagInlineScript,
} from '@/lib/analytics/googleAnalytics';

// #87 の本文の 32 の地域 (EEA の 30 と GB・CH)。コードの一覧とは別に書き、照らす
const EXPECTED_REGIONS = [
  'AT',
  'BE',
  'BG',
  'HR',
  'CY',
  'CZ',
  'DK',
  'EE',
  'FI',
  'FR',
  'DE',
  'GR',
  'HU',
  'IE',
  'IT',
  'LV',
  'LT',
  'LU',
  'MT',
  'NL',
  'PL',
  'PT',
  'RO',
  'SK',
  'SI',
  'ES',
  'SE',
  'IS',
  'LI',
  'NO',
  'GB',
  'CH',
];

const APP_NAME = 'mirai-speech-spot-base';

/** このファイルから上へ辿り、最初に見つかった ORGANIZATION.md を読む (CI では repo の直下) */
function readOrganizationMd(): string {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (;;) {
    const candidate = path.join(dir, 'ORGANIZATION.md');
    if (fs.existsSync(candidate)) return fs.readFileSync(candidate, 'utf8');
    const parent = path.dirname(dir);
    if (parent === dir) throw new Error('ORGANIZATION.md が見つからない');
    dir = parent;
  }
}

/** 見出し (## か ###) の下の節から、1 列目がこのアプリの名前の表の行の、列 (前後の空白を除く) を返す */
function appRowCells(md: string, heading: string): string[] {
  const lines = md.split(/\r?\n/);
  const start = lines.findIndex((l) => l.trim() === heading);
  expect(start, `${heading} の見出し`).toBeGreaterThanOrEqual(0);
  const level = heading.split(' ')[0];
  for (const line of lines.slice(start + 1)) {
    if (/^#{1,3} /.test(line) && line.split(' ')[0].length <= level.length) break;
    const cells = line.split('|').map((c) => c.trim());
    if (cells[1] === APP_NAME) return cells.slice(1, -1);
  }
  throw new Error(`${heading} に ${APP_NAME} の行が無い`);
}

type Loader = { tagName: string; async: boolean; src: string; dataLayerLengthWhenAppended: number };

/** インラインの文を、そのホストの偽の window で走らせる */
function runInlineScript(hostname: string) {
  const appended: Loader[] = [];
  const context: Record<string, unknown> = { Date };
  context.window = context;
  context.location = { hostname };
  context.document = {
    createElement: (tagName: string) => ({ tagName, async: false, src: '' }),
    head: {
      appendChild: (el: Omit<Loader, 'dataLayerLengthWhenAppended'>) => {
        const dataLayer = context.dataLayer as unknown[] | undefined;
        appended.push({ ...el, dataLayerLengthWhenAppended: dataLayer ? dataLayer.length : -1 });
      },
    },
  };
  vm.createContext(context);
  vm.runInContext(gtagInlineScript(), context);
  const dataLayer = context.dataLayer as ArrayLike<unknown>[] | undefined;
  // gtag は arguments を積む。配列にして読む。vm の中で作られた object と配列は、このテストの側の値に写す
  // (realm が違うと、型の照らしが合わない)。日時は Date のまま残す
  const toHost = (value: unknown): unknown =>
    Object.prototype.toString.call(value) === '[object Date]' || typeof value !== 'object' || value === null
      ? value
      : JSON.parse(JSON.stringify(value));
  return {
    dataLayer: dataLayer ? Array.from(dataLayer, (args) => Array.from(args, toHost)) : undefined,
    appended,
    globals: Object.keys(context),
  };
}

describe('Google アナリティクスのタグ', () => {
  describe('ANL-01: 測定 ID と公開のホストが ORGANIZATION.md と同じ', () => {
    const md = readOrganizationMd();

    it('測定 ID は「計測の識別子」の表の、このアプリの行の値', () => {
      const cells = appRowCells(md, '### 計測の識別子 (読み経路で使う)');
      const ids = cells[1].match(/G-[A-Z0-9]+/g);
      expect(ids).toEqual([GA_MEASUREMENT_ID]);
    });

    it('公開のホストは「カタログ」の表の、このアプリの行の「公開ホスト」の列の最初の値', () => {
      const cells = appRowCells(md, '## カタログ');
      const host = cells[1].split(/[\s(]/)[0];
      expect(host).toBe(GA_PRODUCTION_HOSTNAME);
    });
  });

  describe('ANL-02: 公開のホストでは、同意の既定を config より前に積み、その後にローダーを足す', () => {
    const { dataLayer, appended } = runInlineScript(GA_PRODUCTION_HOSTNAME);

    it('dataLayer の順は、同意の既定 (32 の地域) → 同意の既定 (ほかの地域) → js → config', () => {
      expect(dataLayer?.map((args) => args.slice(0, 2).filter((a) => typeof a === 'string'))).toEqual([
        ['consent', 'default'],
        ['consent', 'default'],
        ['js'],
        ['config', GA_MEASUREMENT_ID],
      ]);
    });

    it('32 の地域では、4 つとも denied', () => {
      const { region, ...flags } = dataLayer?.[0][2] as Record<string, unknown>;
      expect(flags).toEqual({
        ad_storage: 'denied',
        ad_user_data: 'denied',
        ad_personalization: 'denied',
        analytics_storage: 'denied',
      });
      expect(Array.isArray(region)).toBe(true);
      const regions = region as string[];
      expect(regions).toHaveLength(32);
      expect(new Set(regions).size).toBe(32);
      expect([...regions].sort()).toEqual([...EXPECTED_REGIONS].sort());
      expect([...CONSENT_DENIED_REGIONS].sort()).toEqual([...EXPECTED_REGIONS].sort());
    });

    it('ほかの地域では、広告の 3 つは denied、analytics_storage は granted (地域を名指さない)', () => {
      expect(dataLayer?.[1][2]).toEqual({
        ad_storage: 'denied',
        ad_user_data: 'denied',
        ad_personalization: 'denied',
        analytics_storage: 'granted',
      });
    });

    it('js は日時を、config は測定 ID だけを渡す (送り方の設定を上書きしない)', () => {
      expect(dataLayer?.[2]).toHaveLength(2);
      expect(Object.prototype.toString.call(dataLayer?.[2][1])).toBe('[object Date]');
      expect(dataLayer?.[3]).toEqual(['config', GA_MEASUREMENT_ID]);
    });

    it('ローダーは 1 つだけ、async で、4 つを積んだ後に足す', () => {
      expect(appended).toEqual([
        {
          tagName: 'script',
          async: true,
          src: `https://www.googletagmanager.com/gtag/js?id=${GA_MEASUREMENT_ID}`,
          dataLayerLengthWhenAppended: 4,
        },
      ]);
      expect(GA_LOADER_URL).toBe(appended[0].src);
    });
  });

  describe('ANL-03: 公開のホストでなければ、何もしない', () => {
    it.each([
      'localhost',
      '127.0.0.1',
      '0.0.0.0',
      `www.${GA_PRODUCTION_HOSTNAME}`,
      `${GA_PRODUCTION_HOSTNAME}.example.com`,
      GA_PRODUCTION_HOSTNAME.toUpperCase(),
      'example.com',
      '',
    ])('%s: dataLayer を作らず、ローダーを足さない', (hostname) => {
      const { dataLayer, appended, globals } = runInlineScript(hostname);
      expect(dataLayer).toBeUndefined();
      expect(globals).not.toContain('dataLayer');
      expect(appended).toEqual([]);
    });
  });

  describe('ANL-04: page_view をコードから送らない', () => {
    it('積むのは consent・js・config だけで、event は積まない', () => {
      const { dataLayer } = runInlineScript(GA_PRODUCTION_HOSTNAME);
      expect(dataLayer?.map((args) => args[0])).toEqual(['consent', 'consent', 'js', 'config']);
    });

    it('文に page_view・send_page_view・event の字が無い', () => {
      const text = gtagInlineScript();
      expect(text).not.toMatch(/page_view/);
      expect(text).not.toMatch(/['"]event['"]/);
    });
  });

  describe('ANL-05: gtag を window に出さない', () => {
    it('公開のホストで走らせても、window に増えるのは dataLayer だけ', () => {
      const { globals } = runInlineScript(GA_PRODUCTION_HOSTNAME);
      expect(globals.sort()).toEqual(['Date', 'dataLayer', 'document', 'location', 'window'].sort());
    });
  });

  describe('ANL-06: タグは layout の 1 か所に置き、部品の <Script> に src を渡さない', () => {
    // このファイルは src/src/__tests__/behavior/analytics/ にある。3 つ上が src/src、4 つ上がアプリのフォルダ
    const srcDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
    const appDir = path.dirname(srcDir);
    const read = (rel: string) => fs.readFileSync(path.join(srcDir, rel), 'utf8');

    it('部品の <Script> は 1 つで、id="google-analytics"・strategy="afterInteractive"、src を持たず、インラインの文を渡す', () => {
      const component = read('components/analytics/GoogleAnalytics.tsx');
      expect(component).toMatch(/^import Script from ['"]next\/script['"];?$/m);
      const tags = [...component.matchAll(/<Script\b([^>]*)>/g)].map((m) => m[1]);
      expect(tags).toHaveLength(1);
      expect(tags[0]).not.toMatch(/\bsrc\s*=/);
      expect(tags[0]).not.toMatch(/\{\s*\.\.\./); // 属性を広げて渡さない (src が紛れ込む形)
      expect(tags[0]).toMatch(/\bid="google-analytics"/);
      expect(tags[0]).toMatch(/\bstrategy="afterInteractive"/);
      expect(component).toMatch(/\{gtagInlineScript\(\)\}/);
    });

    it('layout.tsx は部品を 1 つだけ置く', () => {
      const layout = read('app/layout.tsx');
      expect(layout).toMatch(/^import GoogleAnalytics from ['"]@\/components\/analytics\/GoogleAnalytics['"];?$/m);
      expect(layout.match(/<GoogleAnalytics\b/g)).toHaveLength(1);
      expect(layout).toMatch(/<GoogleAnalytics\s*\/>/);
    });

    it('googletagmanager の字は、src/lib/analytics/googleAnalytics.ts の外 (src と public の下。テストを除く) に無い', () => {
      const hits: string[] = [];
      const walk = (dir: string) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) {
            if (entry.name !== '__tests__') walk(full);
          } else if (fs.readFileSync(full, 'latin1').toLowerCase().includes('googletagmanager')) {
            hits.push(path.relative(appDir, full).split(path.sep).join('/'));
          }
        }
      };
      walk(srcDir);
      walk(path.join(appDir, 'public'));
      expect(hits).toEqual(['src/lib/analytics/googleAnalytics.ts']);
    });
  });
});
