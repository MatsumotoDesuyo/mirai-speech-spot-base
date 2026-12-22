/**
 * 振る舞いテスト: 画像の最適化が取りに行ってよい host (next.config.ts の images.remotePatterns) と、
 * 画像の最適化の応答の検索の除外 (next.config.ts の headers)
 *
 * 仕様根拠:
 *   - CICD.md の「コンテナのイメージ」の「画像の公開のURL」(IMG-01 ~ IMG-04)
 *
 * 照らしには Next.js 自身の関数を使う。
 *   - hasRemoteMatch: /_next/image が url を許すかを決める関数
 *   - getPathMatch と modifyRouteRegex: headers() の規則の source を path に照らす形
 *     (Next の server/lib/router-utils/filesystem.js の buildCustomRoute と同じ組み方)
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { hasRemoteMatch } from 'next/dist/shared/lib/match-remote-pattern';
import { getPathMatch } from 'next/dist/shared/lib/router/utils/path-match';
import { modifyRouteRegex } from 'next/dist/lib/redirect-status';

// --- Mocks ---
// getPublicUrl (src/lib/r2/client.ts) を読むために要る。R2 には届かない
vi.mock('@aws-sdk/client-s3', () => ({
  S3Client: class MockS3Client {},
  PutObjectCommand: class MockPutObjectCommand {},
}));
vi.mock('@aws-sdk/s3-request-presigner', () => ({
  getSignedUrl: vi.fn(),
}));

const PUBLIC_URL_NAME = 'NEXT_PUBLIC_R2_PUBLIC_URL';

/** 環境変数を替えて、next.config.ts と getPublicUrl を読み直す */
async function load(publicUrl: string | undefined) {
  vi.resetModules();
  vi.stubEnv(PUBLIC_URL_NAME, publicUrl);
  const config = (await import('../../../../next.config')).default;
  const { getPublicUrl } = await import('@/lib/r2/client');
  return { config, patterns: config.images?.remotePatterns ?? [], getPublicUrl };
}

function allows(patterns: Awaited<ReturnType<typeof load>>['patterns'], url: string) {
  return hasRemoteMatch([], patterns, new URL(url));
}

/**
 * path に当たる headers() の規則の見出しを、Next が規則を照らすのと同じ形で集める。
 * この照らしは path だけを見る。Next は規則の has・missing (query・header などの条件) も照らすので、
 * それを持つ規則が来たら、照らしが外れたまま緑にならないよう止める
 */
async function headersFor(pathname: string) {
  const { config } = await load('https://images.example.com');
  const rules = (await config.headers?.()) ?? [];
  return rules
    .filter((rule) => {
      if (rule.has || rule.missing) {
        throw new Error(`headers() の規則 ${rule.source} に has・missing がある。この照らしは path だけを見るので、照らし方を足すこと`);
      }
      const match = getPathMatch(rule.source, {
        strict: true,
        removeUnnamedParams: true,
        regexModifier: (regex) => modifyRouteRegex(regex),
      });
      return match(pathname) !== false;
    })
    .flatMap((rule) => rule.headers);
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('next.config の images.remotePatterns', () => {
  // ===========================================
  // 正常系
  // ===========================================

  describe('正常系', () => {
    it.each([
      ['https://images.example.com'],
      ['https://images.example.com/'],
      ['https://cdn.example.com/img'],
      ['http://localhost'],
      ['http://localhost:9000'],
    ])('IMG-01: 値が %s のとき、上がる画像の URL (getPublicUrl) が許される', async (publicUrl) => {
      const { patterns, getPublicUrl } = await load(publicUrl);

      expect(allows(patterns, getPublicUrl('spots/1700000000000-photo.jpg'))).toBe(true);
    });

    it('IMG-01: path では絞らない (値が path つきでも、同じ host のほかの path が許される)', async () => {
      const { patterns } = await load('https://cdn.example.com/img');

      expect(allows(patterns, 'https://cdn.example.com/other/a.jpg')).toBe(true);
    });

    it('IMG-01: 許すのは、値の protocol・host・port の 1 件だけ', async () => {
      const { patterns } = await load('https://images.example.com');

      expect(patterns).toEqual([
        { protocol: 'https', hostname: 'images.example.com', port: '', pathname: '/**' },
      ]);
    });
  });

  // ===========================================
  // 異常系
  // ===========================================

  describe('異常系', () => {
    it('IMG-02: ほかの host・protocol・port の画像は許されない', async () => {
      const { patterns } = await load('https://images.example.com');

      expect(allows(patterns, 'https://images.example.com/spots/a.jpg')).toBe(true);
      expect(allows(patterns, 'https://other.example.org/spots/a.jpg')).toBe(false);
      expect(allows(patterns, 'https://sub.images.example.com/spots/a.jpg')).toBe(false);
      expect(allows(patterns, 'http://images.example.com/spots/a.jpg')).toBe(false);
      expect(allows(patterns, 'https://images.example.com:8443/spots/a.jpg')).toBe(false);
    });

    it('IMG-02: host に * を使わない', async () => {
      const { patterns } = await load('https://images.example.com');

      for (const pattern of patterns) {
        expect(pattern.hostname).not.toContain('*');
      }
    });

    // 止まる理由 (文の違う部分) まで見る。どの照らしを外しても、別の照らしで止まって通ってしまわないように
    it.each([
      ['無い', undefined, '設定されていません'],
      ['空の', '', '設定されていません'],
      ['URL の形でない', 'images.example.com', 'URL の形ではありません'],
      ['http(s) でない', 'ftp://images.example.com', 'http か https の URL にしてください'],
      ['host に * がある', 'https://**', '使えない字'],
    ])('IMG-03: 値が%sとき、next.config.ts の読み込みで止まる', async (_label, publicUrl, reason) => {
      const loading = load(publicUrl);

      await expect(loading).rejects.toThrow(PUBLIC_URL_NAME);
      await expect(loading).rejects.toThrow(reason);
    });
  });
});

describe('next.config の headers (画像の最適化の応答の検索の除外)', () => {
  it('IMG-04: 画像の最適化の応答 (/_next/image) に X-Robots-Tag: noindex を付ける', async () => {
    expect(await headersFor('/_next/image')).toEqual([{ key: 'X-Robots-Tag', value: 'noindex' }]);
  });

  // 頁は layout.tsx の meta の noindex で外す。頁と API の応答の見出しは変えない。
  // /_next/ の下のほかの path (JS・CSS、似た名前) にも付けない (/_next/image にだけ付ける)
  it.each([
    ['/'],
    ['/admin'],
    ['/admin/api-keys'],
    ['/api/spots'],
    ['/api/v1/spots'],
    ['/api/health'],
    ['/_next/static/chunks/x.js'],
    ['/_next/images'],
  ])(
    'IMG-04: %s には見出しを付けない',
    async (pathname) => {
      expect(await headersFor(pathname)).toEqual([]);
    }
  );
});
