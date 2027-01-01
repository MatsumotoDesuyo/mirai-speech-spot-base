# Tech Stack

## フロントエンド
- **フレームワーク:** Next.js 16+ (App Router, Turbopack)
- **UI:** React 19, Tailwind CSS, Shadcn/UI, Lucide React
- **地図:** react-map-gl v8, mapbox-gl
- **フォーム:** react-dropzone（画像アップロード）

## バックエンド / データベース
- **DB:** platform (my-server) の MySQL 8.4 (database `speech_spots`、照合順序 `utf8mb4_0900_bin`)。driver は `mysql2`。DB に届くのはサーバーだけで、ブラウザはサーバーの API から受ける (#73。前は Supabase (PostgreSQL)。表の形は [DatabaseSchema.md](./DatabaseSchema.md))

## ストレージ
- **画像保存:** Cloudflare R2 (@aws-sdk/client-s3)
  - 転送量無料。このサービス用の新しいバケットから、組織のドメインの下の公開の名前で配る（#73、my-server#1101。名前はこのrepoに書かない。[Deployment.md](./Deployment.md)）。前は、開発用の公開URL（Public Development URL。レート制限がある）で配っていた。
  - 公開URLは環境変数 `NEXT_PUBLIC_R2_PUBLIC_URL` で決まる。画像の最適化（`next/image`）は、そのhostの画像だけを取りに行く（[CICD.md](./CICD.md) の「画像の公開のURL」）。

## ホスティング
- **デプロイ先:** platform（my-server）の上のコンテナ（2026-12-05 から。#73）。`main` へのmergeで、GHCRのイメージに入れ替わる（[CICD.md](./CICD.md)）
- **旧URL:** Vercelが新しいホストへ308で転送するだけ（deployしない。[Deployment.md](./Deployment.md)）

## 監視
- **errors と traces:** Sentry（`@sentry/nextjs`。サーバーの側だけで、ブラウザに配るJSには入れない。`SENTRY_DSN` が無ければ無効。#88。[CICD.md](./CICD.md) の「Sentryの3つ」）
- **ログ:** stdout。platformが集める（Sentryには送らない）

## 開発の道具
- **lint:** ESLint 9（`eslint-config-next`。設定は `eslint.config.mjs`。待たれていないPromiseの規則は [docs/workflow.md](../../../../docs/workflow.md) の「5. 待たれていない Promise（ESLint）」。#10）。CIの `pnpm lint`
- **書式:** Prettier（版を固定。設定は `.prettierrc.json`・`.prettierignore`。規則は [docs/workflow.md](../../../../docs/workflow.md) の「4. コードの書式（Prettier）」。#10）。CIの `pnpm format:check`
- **テスト:** Vitest（[TestStrategy.md](./TestStrategy.md)）

## 主要なアーキテクチャ決定

### 認証戦略
ユーザー管理（Sign Up/Login）を廃止し、「共有パスコード」による書き込み制限と「環境変数パスワード」による管理者認証を採用。認証基盤の実装・テスト工数をゼロにし、コア機能に集中するため。

### 地図プロバイダー
Mapbox (`react-map-gl/mapbox` v8) を採用。セットアップが容易で、Reactとの親和性が高く、無料枠内で十分なパフォーマンス。v8では `react-map-gl/mapbox` からインポートする（`react-map-gl` 直接インポートは非推奨）。

### 画像ストレージ
Cloudflare R2 (S3 Compatible)。転送量無料でランニングコストを抑えつつS3互換SDKで迅速に実装可能。

### 地図の日本語化
マップ読み込み後に全テキストラベルを日本語（`name_ja`）優先に動的変更。Mapbox streets-v12スタイルはデフォルトで英語ラベルのため。
