import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
  ]),
  // Sentry の SDK は、サーバーの側の 1 か所 (src/lib/observability/sentry.ts) から、DSN があるときだけ動的に読み込む (#88)。
  // ほかの所で読み込むと、ブラウザに配る JS に入りうる (頁の部品から) か、DSN が無いときもメモリを使う。型だけの import は許す。
  // test (src/__tests__) は、送る前の event を本物の SDK で読むので外す
  {
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["src/__tests__/**"],
    rules: {
      "@typescript-eslint/no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["@sentry/*"],
              allowTypeImports: true,
              message: "Sentry の SDK は src/lib/observability/sentry.ts からだけ読み込む (#88)。送るときは src/lib/observability/unexpectedError.ts の手を使う",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["src/lib/observability/sentry.ts", "src/__tests__/**"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector: "ImportExpression[source.value=/^@sentry/]",
          message: "Sentry の SDK は src/lib/observability/sentry.ts からだけ読み込む (#88)",
        },
      ],
    },
  },
]);

export default eslintConfig;
