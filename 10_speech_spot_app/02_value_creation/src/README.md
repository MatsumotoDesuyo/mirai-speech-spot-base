# みらい演説スポットBase のアプリ

このフォルダは、アプリの実装です（Next.js、pnpm、vitest）。

- **手元の開発環境**（依存の入れ方、`.env.local`、手元の MySQL、`pnpm dev`）: [docs/setup.md](../../../docs/setup.md)
- **build・テスト・CI・コンテナのイメージ・本番への出し方**: [CICD.md](../02_engineering/01_architecture/CICD.md)
- **本番**: platform（my-server）の上のコンテナで動きます。`main` への merge（このフォルダか `build.yml` に触れるもの）で `build.yml` がイメージを作り、platform が本番のコンテナを入れ替えます。

依存は `pnpm install` で入れます（lock は `pnpm-lock.yaml` だけ）。
依存を足す・上げるときは、公開から7日たった版だけが入ります（`pnpm-workspace.yaml` の `minimumReleaseAge`。推移的な依存も同じ）。`ERR_PNPM_NO_MATURE_MATCHING_VERSION` で止まったら、7日を待ってください（形は [CICD.md](../02_engineering/01_architecture/CICD.md) の「依存の更新」）。
