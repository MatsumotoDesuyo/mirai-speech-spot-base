import { defineConfig } from 'vitest/config';
import path from 'path';

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    include: ['src/__tests__/**/*.test.ts'],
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
