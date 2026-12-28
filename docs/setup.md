# 開発環境セットアップガイド (Setup)

本プロジェクトは Next.js, MySQL (本番は platform の MySQL 8.4), Mapbox, Cloudflare R2 を使用しています。このドキュメントでは、エンジニア向けのローカル開発環境構築手順（QuickStart）を説明します。

## Step 1: リポジトリのクローンと依存関係のインストール
前提: Node.js 24（CI・イメージと同じ。アプリの `package.json` の `engines`）と pnpm。
pnpm の版は、アプリの `package.json` の `packageManager`（今は `pnpm@10.34.10`）で決まります。`corepack enable pnpm` か `npm install -g pnpm@10.34.10` で入れてください（pnpm 10 のほかの版で実行しても、pnpm が `packageManager` の版に切り替えて動きます）。

```bash
git clone https://github.com/MatsumotoDesuyo/mirai-speech-spot-base.git
cd mirai-speech-spot-base/10_speech_spot_app/02_value_creation/src
pnpm install
```
*(※リポジトリの直下ではなく、アプリの実装ディレクトリである `10_speech_spot_app/02_value_creation/src` に移動して実行してください)*
*(※lock は `pnpm-lock.yaml` だけです。`npm install` は別の lock を作るので使わないでください)*

## Step 2: 外部サービスのAPIキー取得（BYOK: Bring Your Own Key）
ローカル開発用に、以下の無料アカウントを各自で作成し、キーを取得してください。
* **Mapbox**: [Mapbox Access Token](https://www.mapbox.com/)（public のトークン）

Cloudflare R2 の鍵は、手元の開発では使いません（本番の秘密を手元に置かないため。#90）。そのため、手元では画像の投稿は試せません（画像を付けない投稿は R2 に触れません）。

## Step 3: 環境変数の設定
`10_speech_spot_app/02_value_creation/src/` にある例のファイル `.env.local.example` を、同じフォルダの `.env.local` に写します。

```bash
cd 10_speech_spot_app/02_value_creation/src
cp -n .env.local.example .env.local
```
*(※PowerShell では `if (-not (Test-Path .env.local)) { Copy-Item .env.local.example .env.local }`)*
*(※どちらも、既にある `.env.local` は上書きしません。既に `.env.local` がある人は、上書きせず、例と見比べて足りない名前だけを足してください)*

写した `.env.local` の、次の値を替えてください。例の値はどれもダミーです。
* `NEXT_PUBLIC_MAPBOX_ACCESS_TOKEN`: Step 2 で取った Mapbox の public のトークン（替えないと地図の絵が出ません）
* `DB_PASSWORD`: Step 4 で決める、アプリの利用者の合言葉
* `PASSCODE`・`ADMIN_PASSWORD`・`API_ADMIN_PASSCODE`: 手元だけの開発の値（例のままでも動きます。本番の値は入れないでください。`API_ADMIN_PASSCODE` は 32 字以上）

`.env.local` は git に入りません（`.gitignore` が外します）。例のファイル `.env.local.example` は git に入るので、本物の値を書かないでください。
画像の公開URLの `NEXT_PUBLIC_R2_PUBLIC_URL` が無いと、`pnpm dev` は始まりません。例の値（`http://localhost`）のままで構いません。

## Step 4: 手元の MySQL の起動とスキーマ適用
Docker が起動していることを確認し、公式のイメージ `mysql:8.4` で、本番 (platform) と同じ照合順序と権限の database と利用者を作ります。合言葉は手元だけの使い捨ての値にし、`.env.local` のほかには書かないでください。口は `127.0.0.1` だけに開きます。

```bash
docker run -d --name mirai-mysql -p 127.0.0.1:3306:3306 -e MYSQL_ROOT_PASSWORD='<root の合言葉>' mysql:8.4
# 起動を待ってから (数十秒)
docker exec -i mirai-mysql mysql -uroot -p'<root の合言葉>' <<'SQL'
CREATE DATABASE speech_spots CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin;
CREATE USER 'app'@'%' IDENTIFIED WITH caching_sha2_password BY '<アプリの合言葉>' WITH MAX_USER_CONNECTIONS 20;
GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, DROP, INDEX, REFERENCES ON `speech\_spots`.* TO 'app'@'%';
SQL
cd 10_speech_spot_app/02_value_creation/src
docker exec -i mirai-mysql mysql --default-character-set=utf8mb4 -uapp -p'<アプリの合言葉>' speech_spots < db/migrations/0001_init.sql
```
権限の文の database の名前は `` `speech\_spots` `` と書きます (権限の文では `_` が任意の 1 字に当たるので `\_` にする。platform と同じ形)。
`.env.local` の DB の接続の 5 つ（Step 3 で例から写したもの）のうち、`DB_PASSWORD` を上の `<アプリの合言葉>` に替えます。ほかの 4 つ（`DB_HOST=127.0.0.1`、`DB_PORT=3306`、`DB_USER=app`、`DB_NAME=speech_spots`）は、上の手のとおりに作ったなら例の値のままです。
表の形と migration の当て方は [DatabaseSchema.md](../10_speech_spot_app/02_value_creation/02_engineering/01_architecture/DatabaseSchema.md)。MySQL の結合テストの走らせ方は [TestStrategy.md](../10_speech_spot_app/02_value_creation/02_engineering/01_architecture/TestStrategy.md) の「MySQL の結合テスト」。

## Step 5: 開発サーバーの起動

```bash
cd 10_speech_spot_app/02_value_creation/src
pnpm dev
```
`http://localhost:3000` にアクセスしてマップが表示されれば成功です！

## Step 6: 書式と lint（コードを書くとき）
書き方は Prettier、正しさは ESLint で見ます（#10）。書き方の規則と、整える範囲・外すものは [workflow.md](./workflow.md) の「4. コードの書式（Prettier）」です。

```bash
cd 10_speech_spot_app/02_value_creation/src
pnpm format:check   # 書き方を確かめるだけ（ファイルを書き換えない）
pnpm format         # 書き方を整える（ファイルを書き換える）
pnpm lint           # ESLint
```
* VS Code では、勧めの拡張（Prettier・ESLint・EditorConfig。repo の直下の `.vscode/extensions.json`）を入れてください。repo の直下の `.vscode/settings.json` が、既定の formatter を Prettier にし、保存のときに整えます。設定の無い所（アプリのフォルダの外）と、アプリの `.prettierignore` が外すもの（md など）は整えません。アプリの `.editorconfig` が、改行（LF）・末尾の改行・行末の空白を保存のときにそろえます（MO の形の `supabase/` と、配布元の `public/models/` は外します）。
* **blame で、整えただけの commit を飛ばす:** repo の直下で一度だけ `git config blame.ignoreRevsFile .git-blame-ignore-revs` を流してください。アプリのフォルダを全部整えた commit（#10 の PR-2）などを `git blame` が飛ばし、行を整える前の commit に結び直します（1 行を何行にも折った所など、結び直せない行は、整えた commit のまま残ります。GitHub の blame は、設定なしでこのファイルを読みます）。この設定は同じ clone の worktree にも効き、`.git-blame-ignore-revs` の無い checkout（PR-2 より前の branch・worktree、取り込む前の手元の main）では `git blame` が `fatal: could not open object name list` で止まります。そういう checkout が残る間は、設定を置かずに、ファイルのある checkout で `git blame --ignore-revs-file .git-blame-ignore-revs <ファイル>` を都度使うか、main を取り込んでから設定を置いてください。
* **既にある clone で、`pnpm format:check` が改行だけで落ちるとき**（Windows の `core.autocrlf=true` の clone。`.gitattributes` が入る前に取り出した、中身の変わらないファイルは CRLF のまま残るため）: アプリのフォルダに未 commit の変更が無いことを `git status` で確かめてから、アプリのフォルダで `pnpm format` を流し、続けて `git add -u .` を流してください。改行が LF になるだけで中身は変わらないので、`git status` に出る `M` も消え、commit するものは出ません。
* **全部を整える PR（#10 の PR-2）より前に切った branch の取り込み方:** 先に自分の branch で `pnpm install` と `pnpm format` を流し、`style:` の commit にします（自分が変えていないファイルは、main と同じ形になります）。その後に main を **merge で**取り込みます（rebase しない）。衝突が残ったら、自分の変更を残して解き、もう一度 `pnpm format` を流します。branch にアプリの `.prettierrc.json` が無いとき（#139 より前に切ったとき）は、先に #139 の merge commit（`4a2db54`）を merge で取り込んでから始めます。
