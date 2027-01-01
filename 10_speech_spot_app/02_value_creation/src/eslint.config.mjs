import { defineConfig, globalIgnores } from 'eslint/config';
import nextVitals from 'eslint-config-next/core-web-vitals';
import nextTs from 'eslint-config-next/typescript';

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    '.next/**',
    'out/**',
    'build/**',
    'next-env.d.ts',
  ]),
  // 待たれていない Promise を止める (#10)。起きた誤りが、利用者にも記録にも見えないまま終わるのを防ぐ。
  // 型の情報を使う規則なので、tsconfig.json の include と同じ ts・tsx・mts だけに当てる (test も見る。待ち忘れた expect は、落ちるはずの test を通すため)。
  // mjs の道具 (db/・tools/) は tsconfig.json の外なので見ない (作業 PC で手で流すもので、受けられなかった誤りは Node が process を落として見せる)。
  // 待たなくてよい所 (誤りを中で受けて、画面か記録に出している関数) は、その根拠をコメントに書いて void を付ける。
  // plugin と parser は eslint-config-next/typescript が連れてくるもの
  {
    files: ['**/*.{ts,tsx,mts}'],
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    rules: {
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': 'error',
    },
  },
  // Sentry の SDK は、サーバーの側の 1 か所 (src/lib/observability/sentry.ts) から、DSN があるときだけ動的に読み込む (#88)。
  // ほかの所で読み込むと、ブラウザに配る JS に入りうる (頁の部品から) か、DSN が無いときもメモリを使う。型だけの import は許す。
  // test (src/__tests__) は、送る前の event を本物の SDK で読むので外す。
  // このフォルダの直下の設定のファイル (next.config.ts など。withSentryConfig で包まない決め) も見る。require() も止める
  {
    files: ['src/**/*.{ts,tsx}', '*.{ts,mts}'],
    ignores: ['src/__tests__/**'],
    rules: {
      '@typescript-eslint/no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@sentry/*'],
              allowTypeImports: true,
              message:
                'Sentry の SDK は src/lib/observability/sentry.ts からだけ読み込む (#88)。送るときは src/lib/observability/unexpectedError.ts の手を使う',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['src/**/*.{ts,tsx}', '*.{ts,mts,js,mjs,cjs}'],
    ignores: ['src/lib/observability/sentry.ts', 'src/__tests__/**'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: 'ImportExpression[source.value=/^@sentry/]',
          message: 'Sentry の SDK は src/lib/observability/sentry.ts からだけ読み込む (#88)',
        },
        {
          selector: "CallExpression[callee.name='require'][arguments.0.value=/^@sentry/]",
          message: 'Sentry の SDK は src/lib/observability/sentry.ts からだけ読み込む (#88)',
        },
      ],
    },
  },
]);

export default eslintConfig;
