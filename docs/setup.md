# 開発環境セットアップガイド (Setup)

本プロジェクトは Next.js, MySQL (本番は platform の MySQL 8.4), Mapbox, Cloudflare R2 を使用しています。このドキュメントでは、エンジニア向けのローカル開発環境構築手順（QuickStart）を説明します。

## Step 1: リポジトリのクローンと依存関係のインストール
前提: Node.js 24（CI・イメージ・Vercelと同じ。アプリの `package.json` の `engines`）と pnpm。
pnpm の版は、アプリの `package.json` の `packageManager`（今は `pnpm@10.34.9`）で決まります。`corepack enable pnpm` か `npm install -g pnpm@10.34.9` で入れてください（pnpm 10 のほかの版で実行しても、pnpm が `packageManager` の版に切り替えて動きます）。

```bash
git clone https://github.com/MatsumotoDesuyo/mirai-speech-spot-base.git
cd mirai-speech-spot-base/10_speech_spot_app/02_value_creation/src
pnpm install
```
*(※リポジトリの直下ではなく、アプリの実装ディレクトリである `10_speech_spot_app/02_value_creation/src` に移動して実行してください)*
*(※lock は `pnpm-lock.yaml` だけです。`npm install` は別の lock を作るので使わないでください)*

## Step 2: 外部サービスのAPIキー取得（BYOK: Bring Your Own Key）
ローカル開発用に、以下の無料アカウントを各自で作成し、キーを取得してください。
* **Mapbox**: [Mapbox Access Token](https://www.mapbox.com/)
* **Cloudflare R2**: [Cloudflare Dashboard](https://dash.cloudflare.com/)

## Step 3: 環境変数の設定
`10_speech_spot_app/02_value_creation/src/` ディレクトリに `.env.local` を作成します。（`.env.local.example` があればそれをコピーしてください）
先ほど取得したAPIキーなどの必要な環境変数を設定してください。
画像の公開URLの `NEXT_PUBLIC_R2_PUBLIC_URL` が無いと、`pnpm dev` は始まりません（例: R2の公開URLが無ければ、`.env.local` に `NEXT_PUBLIC_R2_PUBLIC_URL=http://localhost`）。

## Step 4: 手元の MySQL の起動とスキーマ適用
Docker が起動していることを確認し、公式のイメージ `mysql:8.4` で、本番 (platform) と同じ照合順序と権限の database と利用者を作ります。合言葉は手元だけの使い捨ての値にし、どこにも書かないでください。口は `127.0.0.1` だけに開きます。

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
`.env.local` に、DB の接続の 5 つを足します: `DB_HOST=127.0.0.1`、`DB_PORT=3306`、`DB_USER=app`、`DB_PASSWORD=<アプリの合言葉>`、`DB_NAME=speech_spots`。
表の形と migration の当て方は [DatabaseSchema.md](../10_speech_spot_app/02_value_creation/02_engineering/01_architecture/DatabaseSchema.md)。MySQL の結合テストの走らせ方は [TestStrategy.md](../10_speech_spot_app/02_value_creation/02_engineering/01_architecture/TestStrategy.md) の「MySQL の結合テスト」。

## Step 5: 開発サーバーの起動

```bash
cd 10_speech_spot_app/02_value_creation/src
pnpm dev
```
`http://localhost:3000` にアクセスしてマップが表示されれば成功です！
