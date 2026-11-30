# CI/CD

## 概要

本プロジェクトのCI/CDパイプラインは、**GitHub Actions（CI）** と **Vercel（CD）** の組み合わせで構成する。

- **CI（継続的インテグレーション）:** GitHub Actionsにより、コードの品質を自動検証する
- **CD（継続的デリバリー）:** VercelのGitHub連携により、自動デプロイを行う

## CI: GitHub Actions

### トリガー条件

| イベント | 対象ブランチ | 実行条件 |
|:---|:---|:---|
| `push` | `main` | mainへのpush時。アプリケーションコード（`10_speech_spot_app/02_value_creation/src/`配下）に変更があった場合のみ実行する（`paths`フィルター） |
| `pull_request` | `main` | mainへのPR作成・更新時。すべてのPRで実行する（アプリケーションコードに触れるかは、下の「ジョブ構成」の判定ジョブで決める） |

`pull_request` を `paths` で絞らないのは、絞りで飛ばされたPRではrequired check `ci` がPendingのまま残り、mergeできなくなるため（#52）。

### ジョブ構成

| ジョブ（checkの名前） | 実行条件 | 内容 |
|:---|:---|:---|
| `Detect app changes` | 常に | PRがアプリケーションコード（`10_speech_spot_app/02_value_creation/src/`配下）に触れるかを判定する（PRのmerge commitと、その1番目の親との差分）。`push`では判定せず、触れるとみなす |
| `Lint, Type Check, Test & Build` | 判定が「触れる」のとき | 下の「実行ステップ」を実行する |
| `ci` | 常に（`if: always()`） | 上の2つのジョブの結果をまとめる門。required check（下の「mainの保護」）。触れるPRでは `Lint, Type Check, Test & Build` の成功を、触れないPRではそのスキップを求め、それ以外（判定の失敗・取り消しなど）は失敗にする |

### 実行ステップ

| # | ステップ | コマンド | 目的 |
|:---|:---|:---|:---|
| 1 | 依存関係インストール | `pnpm install --frozen-lockfile` | 再現可能なインストール |
| 2 | 静的解析 (Lint) | `pnpm lint` | ESLintによるコード品質チェック |
| 3 | 型チェック | `pnpm tsc --noEmit` | TypeScript型安全性の検証 |
| 4 | テスト | `pnpm test` | Vitestの全テスト実行（15ファイル、125件。2026-12-01時点） |
| 5 | ビルド検証 | `pnpm build` | Next.jsビルドの成功確認（standaloneの出力も作る。下の「コンテナのイメージ」） |

### 環境

- **Node.js:** 22.x
- **パッケージマネージャー:** pnpm 10。`pnpm/action-setup` は `version: 10` でpnpm 10を入れ、実際に走る版は、アプリの `package.json` の `packageManager`（`pnpm@10.34.9`）にpnpmが切り替える。lockは `pnpm-lock.yaml` だけ
- **作業ディレクトリ:** `10_speech_spot_app/02_value_creation/src`

### 環境変数（CI用）

テストはモック化されているため、外部サービスのシークレットは不要。
ビルド検証ステップでは、Next.jsのビルド時に環境変数の参照が必要となるため、ダミー値を設定する。

### ワークフローファイル

`/.github/workflows/ci.yml`

## コンテナのイメージ（platformへの移設の準備）

platform（my-server）の上で動かすためのイメージ（#60）。今は手元でbuildして試す。GHCRへのpushとplatformへの通知は、まだ無い（後の子タスク）。

### 形

- **Dockerfile:** `10_speech_spot_app/02_value_creation/src/Dockerfile`。buildのcontextはこのフォルダ。`.dockerignore` が、どの深さの `.env*`・`*.pem` も外し、`node_modules`・`.next` なども外す
- **build:** `next.config.ts` の `output: 'standalone'` で、`.next/standalone/server.js` と要るファイルだけを作る。依存は `pnpm install --frozen-lockfile`（pnpmの版は `packageManager`）
- **走らせる段:** Docker Official Imageの `node`（Node 22、Debian trixieのslim。tagとdigestで固める）の上で、`node` の身元（uid 1000）で `node server.js` を走らせる。pnpmと開発用の依存（eslint・vitest・typescriptなど）は入らない。土台のイメージに付いているnpm・yarn・corepackは残る（`node server.js` は使わない）
- **口:** 3000（環境変数 `PORT`）。`HOSTNAME` は `0.0.0.0`
- **ログ:** stdout

### buildの引数（公開の値）

次の7つを `docker build --build-arg` で渡す。どれも必須で、1つでも空ならbuildが止まる。
ブラウザに配るJSと `server.js` の設定に**buildの時に焼き込まれる**ので、起動の時に環境変数で変えても効かない。どれもブラウザに配る公開の値で、秘密ではない。

| 変数名 | 説明 |
|:---|:---|
| `NEXT_PUBLIC_SUPABASE_URL` | Supabase接続URL |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Supabase匿名キー |
| `NEXT_PUBLIC_MAPBOX_ACCESS_TOKEN` | Mapboxアクセストークン |
| `NEXT_PUBLIC_DEFAULT_CENTER_LNG` | デフォルト中心経度 |
| `NEXT_PUBLIC_DEFAULT_CENTER_LAT` | デフォルト中心緯度 |
| `NEXT_PUBLIC_DEFAULT_ZOOM` | デフォルトズームレベル |
| `NEXT_PUBLIC_R2_PUBLIC_URL` | R2公開URL。画像の最適化が取りに行ってよいhostも、これで決まる（下の「画像の公開のURL」） |

### 画像の公開のURL

`NEXT_PUBLIC_R2_PUBLIC_URL` は、次の2つを決める（#61）。
- 上がる画像のURL（`src/lib/r2/client.ts` の `getPublicUrl`）
- 画像の最適化（`next/image` の `/_next/image`）が取りに行ってよいhost（`next.config.ts` の `images.remotePatterns`）

Vercelのbuildも同じ。値はbuildの時に固まるので、替えるときは値を替えてbuildし直す。

| 項目 | 内容 |
|:---|:---|
| IMG-01 | 画像の最適化は、この値のprotocol・host・portの画像だけを取りに行く。pathでは絞らない。上がる画像のURLは許される |
| IMG-02 | ほかのhost・protocol・portの画像は取りに行かない（本番では `/_next/image` が400を返し、その画像だけが出ない）。hostに `*` を使わない |
| IMG-03 | 値が無いか、http・httpsのURLでないか、hostに `*` などのglobの字があるときは、`next.config.ts` の読み込みで止まる（`next build`・`next dev` が始まらない） |

- DBの画像の列（`spots.images`）は、hostつきの完全なURLを持つ。値だけを替えると、前のhostの画像は最適化で許されなくなる。hostを移すときは、DBのURLのhostも合わせて替える

### 起動の時の環境変数（秘密）

[Deployment.md](./Deployment.md) の環境変数一覧のうち、スコープが Server の7つ（`R2_ACCOUNT_ID`・`R2_ACCESS_KEY_ID`・`R2_SECRET_ACCESS_KEY`・`R2_BUCKET_NAME`・`PASSCODE`・`ADMIN_PASSWORD`・`API_ADMIN_PASSCODE`）を、起動の時に環境変数で渡す。buildには要らないので、buildの引数にしない（イメージに入れない）。

### healthのエンドポイント

platformが、コンテナの起動の後と常時に、HTTPのstatusで確かめる（platformとの契約の「リリースの受け渡し」。正本はmy-serverの `docs/deployment-contract.md` で、このrepoへの写し `DEPLOYMENT.md` はplatformのPR #53で届く）。

| 項目 | 内容 |
|:---|:---|
| 道 | `GET /api/health`（`src/app/api/health/route.ts`） |
| HC-01 | 200、本文 `{"status":"ok"}`、`Cache-Control: no-store` を返す |
| HC-02 | DB（Supabase）・R2・Mapboxに触れず、起動の時の設定にも頼らずに答える。外のサービスに届かなくても200 |

- **失敗の定義:** プロセスが頼みに答えるかだけを見る。失敗は、接続できない（プロセスが無い・口が開いていない）、時間内に答えない、200以外を返す、のどれか（platformの判定）
- **見ないもの:** DB・R2・Mapboxに届くか。外のサービスの不調は、直前のタグに戻しても直らず、戻しと通知を無駄に起こすため
- Next.js 16.4は、route handlerの応答を `Accept-Encoding` に合わせて圧縮する。statusは変わらない

### 手元で試す

```bash
cd 10_speech_spot_app/02_value_creation/src
docker build -t mirai-speech-spot-base:local \
  --build-arg NEXT_PUBLIC_SUPABASE_URL=http://localhost:54321 \
  --build-arg NEXT_PUBLIC_SUPABASE_ANON_KEY=dummy \
  --build-arg NEXT_PUBLIC_MAPBOX_ACCESS_TOKEN=dummy \
  --build-arg NEXT_PUBLIC_DEFAULT_CENTER_LNG=139.7671 \
  --build-arg NEXT_PUBLIC_DEFAULT_CENTER_LAT=35.6812 \
  --build-arg NEXT_PUBLIC_DEFAULT_ZOOM=13 \
  --build-arg NEXT_PUBLIC_R2_PUBLIC_URL=http://localhost \
  .
docker run --rm -p 127.0.0.1:3000:3000 \
  -e R2_ACCOUNT_ID=dummy -e R2_ACCESS_KEY_ID=dummy -e R2_SECRET_ACCESS_KEY=dummy -e R2_BUCKET_NAME=dummy \
  -e PASSCODE=dummy -e ADMIN_PASSWORD=dummy -e API_ADMIN_PASSCODE=dummy-passcode-for-ci-build-32chars \
  mirai-speech-spot-base:local
curl -i http://127.0.0.1:3000/api/health
```

値はCI（`ci.yml`）と同じダミー。本物の値は使わない。

## CD: Vercel

### デプロイ戦略

| トリガー | デプロイ先 | 説明 |
|:---|:---|:---|
| PRの作成・更新 | Preview | PR毎にプレビュー環境を自動生成 |
| mainブランチへのマージ | Production | 本番環境へ自動デプロイ |

### Vercel設定

- **Root Directory:** `10_speech_spot_app/02_value_creation/src`
- **Framework Preset:** Next.js（自動検出）
- **環境変数:** Vercelダッシュボードで設定（[Deployment.md](./Deployment.md) の環境変数一覧を参照）

### ロールバック

Vercelダッシュボードから、任意の過去デプロイメントへ即座にロールバック可能。

## CI → CD の連携

### mainの保護（ruleset `main-protection`）

GitHubのruleset `main-protection`（既定のブランチ `main` に適用）で、CIを通過しないコードが本番デプロイされることを防止する。値は2026-11-29に読んだ設定。

| 設定項目 | 値 |
|:---|:---|
| Require status checks to pass before merging | 有効 |
| Required status checks | `ci` （`ci.yml` の門のジョブ。上の「ジョブ構成」） |
| Require branches to be up to date before merging | 有効 |
| ブランチの削除・force push | 禁止 |

### パイプラインフロー

```
PR作成/更新
    ├─→ GitHub Actions (CI): Detect app changes
    │        ├─→ src/ に触れるとき: lint → type-check → test → build
    │        └─→ ci（結果をまとめる門）
    └─→ Vercel: Preview Deploy
         │
    ci 成功 → PRマージ可能に
         │
    main マージ
    └─→ Vercel: Production Deploy
```
