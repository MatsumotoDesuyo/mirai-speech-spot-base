import { defineConfig } from 'vitest/config';
import path from 'path';

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    include: ['src/__tests__/**/*.test.ts'],
    // 1 件の test の上限 (既定は 5 秒)。上限は仕様ではなく、止まった test を見つけるための値。
    // 手元で vitest を何本も同時に流すと (同じ作業 PC で複数の作業が test を流す)、CPU の取り合いで、
    // 中で重いモジュールを読む test や、ファイルの最初の test が 5 秒を超えて落ちた (#48 の J79。#120 の測り)。CI は 1 本で流すので、ふだんは 1 秒前後
    testTimeout: 30_000,
    // beforeEach・beforeAll などの上限 (既定は 10 秒)。test と同じ理由で、上と同じ値にそろえる。
    // 手元で負荷のあるときに、結合テストの beforeEach (表の作り直しと行の用意) が 10 秒で切れ、切られた hook がまだ表を作る間に
    // 次の hook が走って巻き添えで落ちた (#125 のレビュー 1 回目の推奨 1。#119・#121 の作者も見た)。CI では、この hook は 1 秒より短い
    hookTimeout: 30_000,
    // MySQL の結合テスト (TEST_DB_* があるときだけ走る) は、同じ DB の表を作り直すので、ファイルを並べて走らせない (#73)
    fileParallelism: !process.env.TEST_DB_HOST,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'html'],
      include: ['src/**/*.ts'],
      exclude: [
        'src/__tests__/**',
        'src/components/**',
        'src/app/layout.tsx',
        'src/app/page.tsx',
        'src/app/globals.css',
        'src/lib/utils.ts',
      ],
    },
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
      // サーバーだけのモジュールの印 (src/infrastructure/db/pool.ts)。Next は内に持つが、vitest では空のモジュールに当てる (#73)
      'server-only': path.resolve(__dirname, './src/__tests__/helpers/serverOnly.ts'),
    },
  },
});
