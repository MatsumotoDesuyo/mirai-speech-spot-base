# Deployment

本番の配信の今の形（2026-12-05 の切り替えの後。#73、my-server#1214）。buildとreleaseの手は [CICD.md](./CICD.md)、platformとの契約の写しはrepoの直下の `DEPLOYMENT.md`。
公開のホストの名前、画像の公開の名前、鍵と合言葉の値は、このrepo（public）に書かない。在処はplatform（my-server）。

## 本番（platform）
- **配信:** platform（my-server）の上のコンテナ。`main` へのmergeで `build.yml` がイメージをGHCRにpushしてplatformに知らせ、platformが本番のコンテナを入れ替える（[CICD.md](./CICD.md) の「イメージのrelease」「CD: platform」）
- **公開のホスト:** platformの新しいホスト。名前とDNSはplatformが持つ
- **起動の時の環境変数:** platformが入れる（下の「環境変数一覧」のスコープ Server の7つと、DBの接続の5つと、Sentryの3つ）
- **healthと戻し:** platformが `GET /api/health` で確かめ、通らなければ前のタグに戻す（[CICD.md](./CICD.md) の「healthのエンドポイント」）

## DB（platformのMySQL）
- platformのMySQL 8.4 の database `speech_spots`。表の形とmigrationの当て方は [DatabaseSchema.md](./DatabaseSchema.md)。接続の5つ（`DB_*`）は [CICD.md](./CICD.md) の「DBの接続の5つ」
- 手元の開発は、手元の `mysql:8.4`（[docs/setup.md](../../../../docs/setup.md) の Step 4）
- 前のDB（Supabase）は使わない（#73 で切り替えた。片付けは platform の my-server#1297）

## Mapbox
- トークンの許可URLに、本番の公開のホストを入れる（Mapboxの画面。MOが持つ）。手元の開発では、各自のトークンを使う（[docs/setup.md](../../../../docs/setup.md) の Step 2）

## Cloudflare R2（画像）
- 投稿の画像は、このサービス用の新しいバケットから、組織のドメインの下の公開の名前で配る（#73、my-server#1101）。公開のURLは `NEXT_PUBLIC_R2_PUBLIC_URL`（buildの引数）で決まる（[CICD.md](./CICD.md) の「画像の公開のURL」）
- 書き込みの鍵（`R2_ACCESS_KEY_ID`・`R2_SECRET_ACCESS_KEY`）は、このバケットだけに届く鍵。platformが起動の時に入れる。手元の開発では使わない（手元では画像の投稿を試さない。[docs/setup.md](../../../../docs/setup.md) の Step 2）
- **CORS:** ブラウザが署名付きのURL（Presigned URL）で画像を直にバケットへ上げる（`PUT`）ので、バケットにCORSの設定が要る。設定（許すorigin・method・header）はplatformが持ち、このrepoには書かない。足す・変えるときは、platformに `to-platform` のIssueで頼む

## Vercel（旧URL）
- 旧URLは、新しいホストへ308で転送するだけ。Vercelはこのrepoのどのbranchもdeployしない（Gitの連携を外した。アプリのフォルダの `vercel.json` の `git.deploymentEnabled: false` も残す）
- projectは308を続けるために残す（扱いは platform の my-server#1297）

## 環境変数一覧

| 変数名 | スコープ | 説明 |
|:---|:---|:---|
| `NEXT_PUBLIC_MAPBOX_ACCESS_TOKEN` | Public | Mapboxアクセストークン |
| `NEXT_PUBLIC_DEFAULT_CENTER_LNG` | Public | デフォルト中心経度（任意） |
| `NEXT_PUBLIC_DEFAULT_CENTER_LAT` | Public | デフォルト中心緯度（任意） |
| `NEXT_PUBLIC_DEFAULT_ZOOM` | Public | デフォルトズームレベル（任意） |
| `NEXT_PUBLIC_R2_PUBLIC_URL` | Public | 画像の公開のURL |
| `R2_ACCOUNT_ID` | Server | Cloudflare R2アカウントID |
| `R2_ACCESS_KEY_ID` | Server | R2アクセスキーID |
| `R2_SECRET_ACCESS_KEY` | Server | R2シークレットアクセスキー |
| `R2_BUCKET_NAME` | Server | R2バケット名 |
| `PASSCODE` | Server | 投稿用共有パスコード |
| `ADMIN_PASSWORD` | Server | 管理者パスワード |
| `API_ADMIN_PASSCODE` | Server | API管理ページ用パスコード（32文字以上） |
| `IMAGE_SWEEP_TOKEN` | Server | 画像の掃除の口の秘密（32文字以上。#123。[CICD.md](./CICD.md) の「画像の掃除の口」） |
| `IMAGE_SWEEP_MODE` | Server | `delete` で画像の掃除が消す。無ければ数えるだけ（#123） |

- **Public:** buildの引数（repository variablesから渡す）。ブラウザに配るJSに焼き込まれる公開の値で、秘密ではない（[CICD.md](./CICD.md) の「buildの引数（公開の値）」）
- **Server:** 起動の時の環境変数。platformが入れる。buildの引数にしない（[CICD.md](./CICD.md) の「起動の時の環境変数（秘密）」）
- DBの接続の5つ（`DB_HOST`・`DB_PORT`・`DB_USER`・`DB_PASSWORD`・`DB_NAME`）も、起動の時の環境変数（[CICD.md](./CICD.md) の「DBの接続の5つ」）
- Sentryの3つ（`SENTRY_DSN`・`SENTRY_ENVIRONMENT`・`SENTRY_RELEASE`）も、起動の時の環境変数。`SENTRY_DSN` が無ければSDKは無効で、platformが渡し始めるまでは無効のまま（[CICD.md](./CICD.md) の「Sentryの3つ」。#88）
- 前のDBの2つ（`NEXT_PUBLIC_SUPABASE_URL`・`NEXT_PUBLIC_SUPABASE_ANON_KEY`）は、アプリが読まない（#73）。buildの引数からの外しは #90 のD2（#93）
- 手元の開発の値の例は、アプリのフォルダの `.env.local.example`（[docs/setup.md](../../../../docs/setup.md) の Step 3）
