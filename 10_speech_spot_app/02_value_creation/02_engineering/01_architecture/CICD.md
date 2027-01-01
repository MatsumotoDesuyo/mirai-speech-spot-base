# CI/CD

## 概要

本プロジェクトのCI/CDパイプラインは、**GitHub Actions（CIとイメージのrelease）** と **platform（my-server。CD）** の組み合わせで構成する。

- **CI（継続的インテグレーション）:** GitHub Actionsにより、コードの品質を自動検証する
- **イメージのrelease:** GitHub Actionsで、mainへのmergeごとにコンテナのイメージをGHCRにpushし、platform（my-server）に知らせる（下の「イメージのrelease」）
- **CD（継続的デリバリー）:** 知らせを受けたplatformが、本番のコンテナを入れ替える（下の「CD: platform」）。Vercelは旧URLを308で転送するだけで、deployしない

## CI: GitHub Actions

### トリガー条件

| イベント | 対象ブランチ | 実行条件 |
|:---|:---|:---|
| `push` | `main` | mainへのpush時。下の「判定の範囲」の3つに変更があった場合のみ実行する（`paths`フィルター） |
| `pull_request` | `main` | mainへのPR作成・更新時。すべてのPRで実行する（判定の範囲に触れるかは、下の「ジョブ構成」の判定ジョブで決める） |

`pull_request` を `paths` で絞らないのは、絞りで飛ばされたPRではrequired check `ci` がPendingのまま残り、mergeできなくなるため（#52）。

### 判定の範囲

次の3つのどれかに触れるとき、段（下の「実行ステップ」）とイメージの確かめ（下の「イメージの確かめ」）を走らせる（#69）。判定ジョブのgrepと、`push` の `paths` は、同じ3つ。

| パス | 入れる理由 |
|:---|:---|
| `10_speech_spot_app/02_value_creation/src/` 配下 | アプリケーションコード（`Dockerfile`・`.dockerignore` を含む） |
| `.github/workflows/ci.yml` | CIの定義そのもの。CIを変えるPRでも、本物の段を走らせる（届く範囲は下の「届く範囲」） |
| `.github/workflows/build.yml` | イメージのpushの定義。イメージの確かめが、`build.yml` のpushと同じbuilderの指定で確かめる |

- 2つのworkflowは、パスの全体で当てる（`ci.yml.bak` やほかのworkflowは当たらない）
- 改名は、旧と新の両方のパスで見る（範囲から外へ移すPRも、範囲に触れるとみなす）
- **届く範囲:** PRのworkflowは、そのPRのmerge commitの `ci.yml` で走る。だから機械が守るのは、判定と門を保ったまま `ci.yml`・`build.yml` を変えるPRだけ。判定と門そのものを書き換えるPRは、書き換えた後の版で判定される（例: この形の前に戻すただのrevertのPRは、古い `ci.yml` で、段を走らせずに通る）。そこを守るのは、`.github/**` のMOの承認とレビュー（platformの `ops/ai/envelope.md` の「AIを縛る仕組み」の区画）

### ジョブ構成

| ジョブ（checkの名前） | 実行条件 | 内容 |
|:---|:---|:---|
| `Detect app changes` | 常に | PRが判定の範囲に触れるかを判定する（PRのmerge commitと、その1番目の親との差分）。merge commitの2番目の親がPRのhead（eventの `pull_request.head.sha`）と違うとき、または差分の一覧を書けない・読めないときは失敗にする（門を閉じる）。`push`では判定せず、触れるとみなす |
| `Lint, Type Check, Test & Build` | 判定が「触れる」のとき | 下の「実行ステップ」を実行する。MySQLの結合テストのDB（下の「MySQLの結合テスト」）をservice containerとして立てる |
| `Check image (no push)` | 判定が「触れる」のとき | イメージをbuildして起動し、確かめる（下の「イメージの確かめ」。#69で `build.yml` の `check` から移した） |
| `ci` | 常に（`if: always()`） | 上の3つのジョブの結果をまとめる門。required check（下の「mainの保護」）。触れるPRでは `Lint, Type Check, Test & Build` と `Check image (no push)` の両方の成功を、触れないPRでは両方のスキップを求め、それ以外（判定の失敗・取り消しなど）は失敗にする |

### 実行ステップ

| # | ステップ | コマンド | 目的 |
|:---|:---|:---|:---|
| 1 | 依存関係インストール | `pnpm install --frozen-lockfile` | 再現可能なインストール |
| 2 | 静的解析 (Lint) | `pnpm lint` | ESLintによるコード品質チェック。待たれていないPromise（起きた誤りが、利用者にも記録にも見えないまま終わる形）も、型の情報を使う2つの規則で見つける（#10）。警告も1件あれば失敗にする（`--max-warnings=0`） |
| 3 | 書式の確認 (Format check) | `pnpm format:check` | 書き方がPrettierの形のとおりかを確かめる（書き換えない。#10）。違うファイルが1つでもあれば失敗にする。直し方は [docs/setup.md](../../../../docs/setup.md) のStep 6 |
| 4 | 型チェック | `pnpm tsc --noEmit` | TypeScript型安全性の検証 |
| 5 | テスト | `pnpm test` | Vitestの全テスト実行（件数は [TestStrategy.md](./TestStrategy.md) の「テスト実績サマリー」）。MySQLの結合テストは、ここではskippedになる（`TEST_DB_*` を置かない） |
| 6 | ビルド検証 | `pnpm build` | Next.jsビルドの成功確認（standaloneの出力も作る。下の「コンテナのイメージ」） |
| 7 | 結合テストのDBの用意 | `docker exec … mysql`（rootで） | databaseとテストの利用者を作る（下の「MySQLの結合テスト」） |
| 8 | MySQLの結合テスト | `pnpm vitest run src/__tests__/integration`（隔離の水準ごとに2回） | 本物のMySQLにつないで、SQLとServer Action・routeを確かめる。skippedが1件でもあれば失敗にする |

**書式の確認 (Format check) の届く範囲:** 物差しは、アプリの `.prettierrc.json`・`.prettierignore`・`.gitignore` と、`package.json` のscriptが持つ。これを変えるPRは変えた後の物差しで通り（例: `.prettierignore` に1行足すと、その分は見なくなる）、機械では止まらないので、レビューで守る。

### MySQLの結合テスト（#120）

`Lint, Type Check, Test & Build` のジョブに、使い捨てのMySQLをservice containerで立て、結合テスト（`src/__tests__/integration/mysql/`）を流す。#73の判断7で後に回したもの。

- **イメージ:** 本番のmysqldと同じ版（`mysql:8.4.13`）をdigestで固める（multi-archのindex）。mysqldの引数は渡さず、イメージの既定で動かす
- **イメージを上げるとき:** CIのmysqlのdigestは、本番のmysqldに合わせる。platformが本番のmysqldを上げた後に、CIを上げる（本番より先に上げない）。Renovateの `github-actions` のmanagerがworkflowの `services:` のイメージを読み、`renovate.json` の規則で、`actions-and-docker` と別の組（`ci-mysql-service`）にし、Dependency Dashboardで承認したときだけPRにする。本番が上がったことを見て、PMがDashboardで承認する。上げるPRは、platformの `ops/ai/dependency-trust.md` の基準に照らす（本番の側の依存ではない）。新しいdigestの問い3の証拠は、platformの脆弱性の見回りの記録（本番の同じdigestを見たもの）を使う。勧告の番号と、部品の名と版の組は、publicのPRに書かない
- **利用者と合言葉:** workflowに合言葉の字も `secrets.*` も書かない。rootは合言葉なしで `root@localhost` だけを作り（`MYSQL_ROOT_HOST: localhost`）、コンテナの中（`docker exec`）からだけ入れる。用意のステップで、rootが `localhost` のほかに無いこと（外に出した口からrootで入れないこと）を照らし、あれば失敗にする。テストの利用者 `app` は、[docs/setup.md](../../../../docs/setup.md) のStep 4と同じ形（databaseは `utf8mb4_0900_bin`、platformと同じ9種の権限、同時20本）で、runごとに作った合言葉で作る。合言葉はlogで伏せ（`::add-mask::`）、`RUNNER_TEMP` のファイルにだけ置いて、結合テストのステップが読む。forkからのPRでも走る（secretが要らない）
- **口:** runnerの空いた口に出し、テストは `job.services.mysql.ports` で口を読む。宛先は `127.0.0.1`（結合テストは `127.0.0.1`・`localhost` にだけ流す）
- **隔離の水準:** REPEATABLE READ（MySQL 8.4の既定。本番の見込み）とREAD COMMITTEDの2回流す（#78）。水準は `SET PERSIST transaction_isolation` でそろえ、読み直して違えば失敗にする
- **skippedを落とす:** 結合テストは `TEST_DB_*` が欠けるとskippedになり、vitestは0で終わる。だから、JSONの報告で、件数が0より多く、全件が通り、skipped・todo・失敗が0であることを見る（件数は固定しない）
- **`TEST_DB_*` は結合テストのステップにだけ置く:** ジョブに置くと、`vitest.config.ts` の `fileParallelism` で、ステップ5の全部のファイルが1本ずつ走る
- **記録:** 用意のステップで、サーバーの版・`sql_mode`・時刻帯・文字の集合と照合順序・隔離の水準と、`app` の権限をlogに出す（本番の値と照らすため。#120）。本番のサーバーの `sql_mode` は、イメージの既定と同じ（platformが2026-12-23に本番で読んだ。my-server#1101）。セッションの `sql_mode` は、アプリのpoolでも、`testDb.ts` のmigrationを当てる接続でも、サーバーの既定のまま（mysql2は既定で `IGNORE_SPACE` の旗を送り、接続の `sql_mode` の頭に `IGNORE_SPACE` が付くので、poolは `src/infrastructure/db/pool.ts` で、`testDb.ts` は `resetSchema` の接続で、どちらも `flags: ['-IGNORE_SPACE']` で外す。migrationを当てる接続は、本番で当てるmysqlのCLIの既定と同じ形にする。#129）。結合テストの `repositories.test.ts` が、poolの接続に `IGNORE_SPACE` が無いことと、migrationを当てた接続の `sql_mode` がサーバーの既定と等しいことを見る
- **RSAの公開鍵の道:** runごとに新しいmysqldなので、結合テストの最初の接続（`testDb.ts` の `resetSchema` が作る接続）は、TLSなしでRSAの公開鍵を受け取って合言葉を送る道を通る（上の「DBの接続の5つ」）。この接続も、poolと同じく `allowPublicKeyRetrieval: true` を明示する（`mysql2` 3.26から要る。PR #147 で、明示しないこの接続が、全部のファイルで「Server requested authentication using caching_sha2_password, which needs the server's RSA public key.」で始まる誤りで止まるのをCIで見た（run 51861895537。上流のcodeの読みでは、この誤りのcodeは `PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED`））。アプリのpoolの接続は、合言葉のcacheが温まった後になるので、CIではこの道を通らない。ただし、鍵を受け取りに行くのは、作り直しの後の最初の接続に限らない。サーバーが完全な認証を求めれば、cacheが温まっていても受け取りに行き、網の途中でサーバーになりすませる者は、どの接続でもこれを求められる（設定が真なら、自分の鍵で包んだ合言葉を受け取れる）。今の本番の接続も同じ道を通っていて、この設定で露出は広がらない。害の大きさは、アプリとmysqldの間の網（同じホストの内の網）に割り込める者がいるかで決まる。poolの設定（`allowPublicKeyRetrieval` の足し忘れ）は `src/__tests__/infrastructure/dbPool.test.ts` が留める。用意のステップでは `app` でTCPに入らない（mysqlのCLIはTLSで入り、合言葉のcacheを温めてしまう）
- **届く範囲:** 上の「判定の範囲」と同じ。このステップを消すPRは、その後の版で走るので、機械では止まらない（`.github/**` のMOの承認とレビューで守る）

### イメージの確かめ（`Check image (no push)`）

任意の3つのbuildの引数を渡さずにイメージをbuildして起動し、`GET /api/health` が200を返すこと、npm・npx・corepack・yarn・yarnpkgが無いことを確かめる。必須の引数が1つ欠けるとbuildが止まること、任意の3つを空で渡す形（`build.yml` のpushの形）でもbuildが通ること、来歴（provenance）にbuildの引数とGitHubのeventのpayloadが載らないことも確かめる。

- **pushも、loginも、知らせもしない**。buildの引数は上の「ビルド検証」と同じダミーで、secretsとvariablesを使わない
- `build.yml` の `Build and push image` と同じbuilderの指定（`provenance-add-gha=false`）と来歴の指定（`mode=min`）で確かめる。片方を変えるときは、もう片方も揃える
- PRでも `push`（main）でも、判定が「触れる」ときに走る
- #69までは `build.yml` の `check`（`Check image (PR, no push)`）として門の外にあった。#69で `ci.yml` に移し、門 `ci` に入れた（rulesetは変えていない）

### 環境

- **Node.js:** 24.x（`node-version: 24`。majorだけを書くので、patchはrunnerが持つ版になる。イメージの土台（`Dockerfile`）とアプリの `package.json` の `engines` も24。#80）
- **runner:** `ubuntu-26.04`（`runs-on` を版で固める。`ci.yml`・`build.yml` のどのジョブも同じ。platformのworkflowと同じ形。#80）
- **パッケージマネージャー:** pnpm 10。版は、アプリの `package.json` の `packageManager`（`pnpm@10.34.10`）で決まる。`pnpm/action-setup` は、その `package.json` を読んで（`package_json_file`）その版を入れる。イメージの `Dockerfile` も同じ `packageManager` を読むので、版の出どころは1つ（#69。前は `version: 10` でその時のpnpm 10の最新を入れ、pnpmが自分で `packageManager` の版に切り替えていた）。`version` は書かない（`packageManager` と字が同じでないと、actionが止まる）。lockは `pnpm-lock.yaml` だけ
- **作業ディレクトリ:** `10_speech_spot_app/02_value_creation/src`
- **権限:** ワークフローの既定は `{}`。checkoutするジョブ（`Detect app changes`・`Lint, Type Check, Test & Build`・`Check image (no push)`）だけ `contents: read`。checkoutは `persist-credentials: false`（#69。`build.yml` と同じ形）
- **actionの版:** `uses:` は、tagの指すcommitのSHA（40桁）で固め、行の末尾に版を書く（`# vX.Y.Z`。`build.yml` と同じ形。#69）。版を上げるときは、platformの `ops/ai/dependency-trust.md` の基準（3つの問い、公開から7日）に照らす

### 環境変数（CI用）

テストはモック化されているため、外部サービスのシークレットは不要。
DBは、振る舞いのテストではリポジトリの取り出し口の偽物、インフラのテストでは `mysql2` の偽物を使う。MySQLの結合テスト（`src/__tests__/integration/mysql/`）は、`TEST_DB_*` の5つがあるときだけ走る。CIでは、ステップ8だけに `TEST_DB_*` を置き、service containerのMySQLに向けて流す（上の「MySQLの結合テスト」。手元の走らせ方は [TestStrategy.md](./TestStrategy.md) の「MySQLの結合テスト」）。CIに `DB_*` は要らない。
ビルド検証ステップでは、Next.jsのビルド時に環境変数の参照が必要となるため、ダミー値を設定する。

### ワークフローファイル

- `/.github/workflows/ci.yml`（CI。門 `ci`。イメージの確かめを含む）
- `/.github/workflows/build.yml`（イメージのbuild・GHCRへのpush・platformへの知らせ。PRでは走らない。下の「イメージのrelease」）

## コンテナのイメージ

platform（my-server）の上で動かすためのイメージ（#60）。PRでは `ci.yml` の `Check image (no push)` がbuildと起動を確かめ（門 `ci` の内。#69）、mainへのmergeで `build.yml` が不変のタグのイメージをGHCRにpushする（#66。下の「イメージのrelease」）。

### 形

- **Dockerfile:** `10_speech_spot_app/02_value_creation/src/Dockerfile`。buildのcontextはこのフォルダ。`.dockerignore` が、どの深さの `.env*`・`*.pem` も外し、`node_modules`・`.next` なども外す
- **build:** `next.config.ts` の `output: 'standalone'` で、`.next/standalone/server.js` と要るファイルだけを作る。依存は `pnpm install --frozen-lockfile`（pnpmの版は `packageManager`）
- **走らせる段:** Docker Official Imageの `node`（Node 24、Debian trixieのslim。tagとdigestで固める）の上で、`node` の身元（uid 1000）で `node server.js` を走らせる。pnpmと開発用の依存（eslint・vitest・typescriptなど）は入らない。土台のイメージに付いているnpm・npx・corepack・yarn・yarnpkgは、この段で外す（#66。`node server.js` は使わない）
- **口:** 3000（環境変数 `PORT`）。`HOSTNAME` は `0.0.0.0`
- **ログ:** stdout

### buildの引数（公開の値）

次の5つを `docker build --build-arg` で渡す。必須の2つのどれかが空ならbuildが止まる。任意の3つ（地図の既定の中心と縮尺）は、渡せば使い、空か無ければコードの既定の値（`src/lib/constants.ts` の `MAP_DEFAULTS`）になる。今の本番も、この3つは既定の値で動いている（#66）。
ブラウザに配るJSと `server.js` の設定に**buildの時に焼き込まれる**ので、起動の時に環境変数で変えても効かない。どれもブラウザに配る公開の値で、秘密ではない。
前のDB（Supabase）の2つ（`NEXT_PUBLIC_SUPABASE_URL`・`NEXT_PUBLIC_SUPABASE_ANON_KEY`）は、アプリが #73 のPR-C（DBをplatformのMySQLに入れ替えた変更）から読まなくなり、#90 のD2で `Dockerfile`・`ci.yml`・`build.yml` から外した。同じ名前のrepository variablesは、D2のmergeの後にMOが消す（先に消すと、D2の前の `Dockerfile` の必須の照らしで `build.yml` が止まるため）。

| 変数名 | 必須 | 説明 |
|:---|:---|:---|
| `NEXT_PUBLIC_MAPBOX_ACCESS_TOKEN` | 必須 | Mapboxアクセストークン |
| `NEXT_PUBLIC_DEFAULT_CENTER_LNG` | 任意（既定 139.7447） | デフォルト中心経度 |
| `NEXT_PUBLIC_DEFAULT_CENTER_LAT` | 任意（既定 35.6762） | デフォルト中心緯度 |
| `NEXT_PUBLIC_DEFAULT_ZOOM` | 任意（既定 14） | デフォルトズームレベル |
| `NEXT_PUBLIC_R2_PUBLIC_URL` | 必須 | R2公開URL。画像の最適化が取りに行ってよいhostも、これで決まる（下の「画像の公開のURL」） |

### 画像の公開のURL

`NEXT_PUBLIC_R2_PUBLIC_URL` は、次の3つを決める（#61、#73）。
- 上がる画像のURL（`src/lib/r2/client.ts` の `getPublicUrl`）
- 画像の最適化（`next/image` の `/_next/image`）が取りに行ってよいhost（`next.config.ts` の `images.remotePatterns`）
- 投稿と編集で受ける画像のURL。この値の下にあるものだけを受ける（R-SV-09。`02_specifications` の SpotValidation）

値はbuildの時に固まるので、替えるときは値を替えてbuildし直す。

| 項目 | 内容 |
|:---|:---|
| IMG-01 | 画像の最適化は、この値のprotocol・host・portの画像だけを取りに行く。pathでは絞らない。上がる画像のURLは許される |
| IMG-02 | ほかのhost・protocol・portの画像は取りに行かない（本番では `/_next/image` が400を返し、その画像だけが出ない）。hostに `*` を使わない |
| IMG-03 | 値が無いか、http・httpsのURLでないか、hostに `*` などのglobの字があるときは、`next.config.ts` の読み込みで止まる（`next build`・`next dev` が始まらない） |
| IMG-04 | 画像の最適化の応答（`/_next/image`）に `X-Robots-Tag: noindex` を付け、投稿の画像をGoogle検索に載せない（`next.config.ts` の `headers()`。#16）。頁とAPIの応答には付けない（頁は `layout.tsx` の meta の noindex で外す） |

- IMG-04は、投稿の顔の写った写真の直しが済むまで。画像の公開のホストの元のURLの分は、platformがそのホストの応答に付ける（#108）。`robots.txt` で塞がない（塞ぐとGoogleは見出しを読めない）。戻すときは `headers()` を消し、画像の公開のホストの分と同じ時に外す
- DBの画像の列（`spots.images`）は、hostつきの完全なURLを持つ。値だけを替えると、前のhostの画像は最適化で許されなくなり、その画像を持つスポットは編集で拒まれる（R-SV-09）。hostを移すときは、DBのURLのhostも合わせて替える

### 起動の時の環境変数（秘密）

[Deployment.md](./Deployment.md) の環境変数一覧のうち、スコープが Server の7つ（`R2_ACCOUNT_ID`・`R2_ACCESS_KEY_ID`・`R2_SECRET_ACCESS_KEY`・`R2_BUCKET_NAME`・`PASSCODE`・`ADMIN_PASSWORD`・`API_ADMIN_PASSCODE`）を、起動の時に環境変数で渡す。buildには要らないので、buildの引数にしない（イメージに入れない）。画像の掃除の2つ（`IMAGE_SWEEP_TOKEN`・`IMAGE_SWEEP_MODE`。#123）も同じく起動の時に渡す（下の「画像の掃除の口」）。

#### DBの接続の5つ（platformのMySQL。#72）

platform（my-server）は、DBの接続の次の5つを、コンテナの起動の時に環境変数で渡す（渡し始めるのは、platformの側の変更 my-server#1188 から）。名前はこのアプリが決め、platformに知らせた（#72）。

| 変数名 | 中身 | 秘密 |
|:---|:---|:---|
| `DB_HOST` | DBのホスト名（コードに書かず、環境から読む） | いいえ |
| `DB_PORT` | DBのポート（`3306`） | いいえ |
| `DB_USER` | DBの利用者の名前 | いいえ（ただし、公開の場には書かない） |
| `DB_PASSWORD` | DBの利用者の合言葉 | **はい** |
| `DB_NAME` | databaseの名前（`speech_spots`） | いいえ |

- **アプリは、この5つを読む**（#73のPR-Cから。`src/infrastructure/db/pool.ts`）。読むのは、DBを最初に使うとき（起動の時ではない）
- 5つのどれかが無いか、`DB_PORT` が口の番号でないと、DBを使う頼み（地図の一覧、投稿・編集・削除、APIキー、外部API）が500になり、サーバーの記録に変数の名前だけが出る（`DbConfigError`。値は出さない）。healthはDBに触れないので200のまま
- 接続の形: poolはプロセスに1つで5本（Route HandlerとServer Actionで分け合う。platformの上限は、利用者ごとに同時20本。deployの入れ替えの間に古いコンテナと並んでも10本）。接続ごとの初めに、照合順序を `utf8mb4_0900_bin`、時刻帯を `+00:00` にそろえる（`mysql2` は接続の始めにこの照合順序を選べない）。TLSは使わない（platformの形）
- mysqldが作り直された後の最初の接続は、サーバーのRSAの公開鍵を受け取って合言葉を送る。`mysql2` 3.25まではこれを既定で行った。3.26からは `allowPublicKeyRetrieval: true` の明示が要り、poolはこれを明示する（PR #147。無いと、作り直しの後の最初の接続が `PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED` で止まる。`src/__tests__/infrastructure/dbPool.test.ts` が、明示していることを確かめる）。鍵を受け取りに行くのは作り直しの後に限らず、網の途中でサーバーになりすませる者は、どの接続でもこれを求められる。今の本番の接続も同じ道を通っていて、この設定で露出は広がらない。害の大きさは、アプリとmysqldの間の網（同じホストの内の網）に割り込める者がいるかで決まる（上の「RSAの公開鍵の道」）
- 上の「イメージの確かめ」と下の「手元で試す」のhealthには要らない。DBを使う道を手元で試すときは、手元の `mysql:8.4`（[docs/setup.md](../../../../docs/setup.md)）に向けて渡す
- どれも、buildの引数にも `NEXT_PUBLIC_*` にもしない（イメージにも、ブラウザに配るJSにも入れない）。起動の時に、platformが入れる
- URLの1本（`DATABASE_URL` など）は使わない。要るときは、アプリの側で5つから組む
- 値は、このrepo（public）に書かない。値の在処はplatform
- 名前を変えるときは、platformに `to-platform` のIssueで知らせる（#72）

#### Sentryの3つ（platformが渡す。#88）

platform（my-server）は、Sentry（アプリの信号のerrorsとtraces。platformとの契約の「可視性」）の次の3つを、コンテナの起動の時に環境変数で渡す。渡し始めるのは、platformの側の変更（my-server#1292）から。それまでは渡らないので、SDKは無効のまま。

| 変数名 | 中身 | 秘密 |
|:---|:---|:---|
| `SENTRY_DSN` | Sentryのproject（`speech-spots-server`）へ送るための鍵（DSN） | **はい**（送るだけの鍵だが、このrepoには書かない） |
| `SENTRY_ENVIRONMENT` | 環境の名。platformは `prod`、手元は `dev` | いいえ |
| `SENTRY_RELEASE` | デプロイ中のイメージのタグ | いいえ |

- **アプリは、この3つを起動の時に読む**（`src/instrumentation.ts` から `src/lib/observability/sentry.ts`）。初期化はサーバーの側だけ。ブラウザに配るJSにSDKを入れない（`instrumentation-client` を置かず、`next.config.ts` を `withSentryConfig` で包まない。`@sentry/*` の読み込みはESLintで1か所に限る）
- `SENTRY_DSN` が空か無ければ、SDKを読み込まない（無効）。起動の記録に `[sentry] 無効: …` の1行が出る。有効なときは `[sentry] 有効: environment=… release=…` の1行（DSNは出さない）
- `SENTRY_ENVIRONMENT` が無ければ `dev`。platformの知らせは `prod` のeventだけを見るので、手元のeventで知らせは鳴らない
- **送るもの**:
  - Server Actionとrouteのcatchの中の、想定外の誤り。想定した誤り（認証・入力の検査・回数の制限）は送らない
  - Nextが受けた、catchの外の誤り（`onRequestError`）と、SDKが自分で捕まえた誤り（unhandled rejectionなど）
  - traces（率は0.1。`/api/health` は外す）と、要求の数の集計（release health の session。数だけ）
  - 書き込みの道（投稿・編集・削除・画像の上げ先の発行）と地図の一覧の読みの誤りには、tag `alert=p2` と、種類ごとの固定のfingerprint `["speech-spots", "<種類>"]` を付ける（新規のissueで、platformの知らせが1回鳴る）。ただし、受けた入力のJSONの字が壊れているときの誤り（`BrokenInputError`。合言葉を照らす前に起き、利用者の側か細工されたclientが起こす）は、送るが `alert=p2` を付けない
  - 送る数の抑え（プロセスの中の数え）: 同じ種類は60秒に1件まで。1日（UTC）の上限は2つの枠で別々に数える。本物の想定外の誤りは50件まで。外の者（合言葉を知らない者・細工されたclient）が起こせる誤り（壊れた入力のJSON・catchの外の誤り・SDKが自分で捕まえた誤り・外部APIのキーを照らせない誤り（下の項））と、外部APIで飛ばした行の知らせ（下の項。1日1件まで）は、別の枠で10件まで。外の者が何をしても、本物の想定外の誤りの枠と間隔は減らない。ただし、外の枠は外の者が1日のうちに使い切れる。使い切った日は、本物の `onRequestError`（catchの外の誤り）とSDKが自分で捕まえた誤りも、UTCの日が変わるまでSentryに行かない（stdoutには残る。本物の想定外の誤りの枠50と `alert=p2` は減らない）
  - 外部APIの一覧（`GET /api/v1/spots`）で、保存の検査に通らない行を飛ばしたとき（GetSpotsApi の UC-GA-02。#76）: 種類 `api-v1-spots-invalid-rows` で、誤りの名前（`InvalidStoredSpotError`）だけを送る（数・id・行の値は送らない）。`alert=p2` は付けない（外部APIの読みは、ほかの誤りも `alert=p2` の外）。呼ぶ回数は鍵を持つ外の者が決めるので、外の者が起こせる側の枠で数える。Sentryに送るのはUTCの1日に1件まで（検査に通らない行が残る間に、この種類が外の枠を使い切らないため。送れた日の2回目からは送らず、stdoutの行の末尾に `(Sentry へは送らない: この種類は 1 日 1 件)` と書く。数とidはstdoutの行が毎回持つ）。stdoutには、飛ばすたびに1行（`[GET /api/v1/spots] 保存の検査に通らない行を飛ばした (api-v1-spots-invalid-rows): <数> 件 / 全 <数> 件。規則: <番号>=<数>, …。id: <id>, …`。idはUUIDの形のものだけ20件まで、残りは数だけ。行の値と、検査の誤りの文言は出さない）
  - 外部APIの、キーを照らせない誤りと、利用の記録を書けない誤り（GetSpotsApi の UC-GA-E05・E06。#119）: どちらも種類 `api-v1-spots` で、`alert=p2` は付けない。キーを照らせない誤り（`ApiKeyLookupError`）は、キーを確かめる前に起き、DBが落ちている間はキーを持たない誰でも起こせるので、数えの名 `api-v1-spots:key-lookup` と外の者が起こせる側の枠で数える（応答は401にせず500）。利用の記録を書けない誤り（`AccessLogWriteError`）は、キーを確かめた後にだけ起きるので、本物の想定外の誤りの枠で数える（応答は、数え直しの記録なら500、前の確かめで上限を超えた要求の429の記録なら429のまま）。ただし、DBの書く権限を全部外したとき（INSERT・UPDATE・DELETE。#82 の形）は、数え直しの最初の錠の文（`SELECT … FOR UPDATE`。#78）が先に権限で落ちるので、`AccessLogWriteError` ではなく `Error (code: ER_TABLEACCESS_DENIED_ERROR)` の名で出る（応答はこの変更の前から500。`AccessLogWriteError` で出るのは、INSERTだけが落ちる形）。新しい抑えは足さない（上の60秒に1件と、2つの枠の1日の上限のまま。上限は1日60件で変わらない）
  - 外から来たtrace（要求の `sentry-trace`・`baggage`）は、組織の番号が合うときだけ続く（`strictTraceContinuation`。DSNのhostに組織の番号が無いときは比べられず続く）。外から決められるのはtraceの番号と親の番号だけで、率は0.1のまま
- **送らないもの**: 利用者のIP・cookie・header・要求の本文・Server Actionの引数と返り値・URLのquery・APIの鍵・スタックのローカル変数・誤りの文言（名前とcodeだけを送る。`src/lib/describeError.ts` の形）。集める範囲を既定に頼らず全部の鍵で書いて切り、送る前のeventとspanを許す一覧で作り直す（`src/lib/observability/sentryOptions.ts`）。spanの欄は名を並べた一覧だけを残す（頭の字では通さない。誤りの文言の `sentry.status.message`、DBの接続先の番地・口・DBの名、SQLの字は落とす）。SentryのLogsとmetricsは送らない（ログはstdout）。SDKが応答の `Server-Timing` に足すtraceの印（`sentry-trace`・`baggage`。baggageにはDSNの鍵の部分と組織の番号が入る）は、どの応答からも落とす（`src/lib/observability/serverTiming.ts`）
- Server Actionは、ブラウザに配るJSにあるidで誰でも、どの値でも呼べるので、口の最初で引数の形を照らす。形が違えば入力の誤り（「入力の形が正しくありません」。送らない）
- 想定外の誤りは、Sentryが無効でもstdoutに1行残る（`[<口>] 想定外の誤り (<種類>): <名前> (code: <code>)`）。利用者には、リポジトリが包んだ決まった文言（例: 「削除に失敗しました」）を今のまま返し、内部の文言がそのまま出る形（画像の上げ先の発行のSDKの誤り・`DbConfigError`・壊れた入力のJSON・エンジンの誤り）は「予期せぬエラーが発生しました」に替える
- どれも、buildの引数にも `NEXT_PUBLIC_*` にもしない（イメージにも、ブラウザに配るJSにも入れない）。起動の時に、platformが入れる
- 手元は既定で無効（`SENTRY_DSN` を渡さない）。配線を確かめたいときだけ渡し、`SENTRY_ENVIRONMENT` を `dev` にする（DSNの読み方は、直下の [DEPLOYMENT.md](../../../../DEPLOYMENT.md) の「可視性」の末の行。値はこのrepoに書かない）
- 名前を変えるときは、platformに `to-platform` のIssueで知らせる

### healthのエンドポイント

platformが、コンテナの起動の後と常時に、HTTPのstatusで確かめる（platformとの契約の「リリースの受け渡し」。正本はmy-serverの `docs/deployment-contract.md` で、このrepoの直下の `DEPLOYMENT.md` がその写し。写しはこのrepoのPR #53（platformの写しの同期）で入った）。

| 項目 | 内容 |
|:---|:---|
| 道 | `GET /api/health`（`src/app/api/health/route.ts`） |
| HC-01 | 200、本文 `{"status":"ok"}`、`Cache-Control: no-store` を返す |
| HC-02 | DB（platformのMySQL）・R2・Mapboxに触れず、起動の時の設定（`DB_*` の5つを含む）にも頼らずに答える。外のサービスに届かなくても200 |

- **失敗の定義:** プロセスが頼みに答えるかだけを見る。失敗は、接続できない（プロセスが無い・口が開いていない）、時間内に答えない、200以外を返す、のどれか（platformの判定）
- **見ないもの:** DB・R2・Mapboxに届くか。外のサービスの不調は、直前のタグに戻しても直らず、戻しと通知を無駄に起こすため
- **platformへの宣言:** 道は `/api/health`（末尾の `/` 無し）で書く。`/api/health/` は308（転送）を返し、platformは200だけを成功とするので、失敗になる
- Next.js 16.4は、route handlerの応答を `Accept-Encoding` に合わせて圧縮する。statusは変わらない

### 画像の掃除の口（#123）

platformのタイマーが毎時叩く、定期処理の口（platformとの契約の「可視性」の、定期処理の「HTTP エンドポイント」の形。2xxが成功、400以上が失敗）。何を消すかの規則は [ImageManagement.md](../../01_design/01_behaviors/ImageManagement.md) の「置き場から消す」。

| 項目 | 内容 |
|:---|:---|
| 道 | `POST /api/internal/image-sweep`（`src/app/api/internal/image-sweep/route.ts`） |
| 秘密 | `Authorization: Bearer <IMAGE_SWEEP_TOKEN>`。秘密が設定されていない（32字より短いを含む）ときは404（口は無いのと同じ）。無い・違う頼みは401で、置き場にもDBにも触れない（比べは時間を一定にする） |
| 同時 | 同じプロセスで同時に2つは走らない（2つ目は409） |
| モード | `IMAGE_SWEEP_MODE` が `delete` のときだけ消す。無い・ほかの値は数えるだけ（置き場にもDBにも書かない） |

- **失敗の定義:**
  - 数えるだけ: 流せたら200。止める照らしに当たっても200で、本文と記録に当たった照らしを出す（数えるだけの間に、毎時の失敗で知らせが鳴り続けないように。PMの決め P3 の案）
  - 消す: 止める照らしに当たったか、消す直前の引き直しで決まった形でない参照を見つけて止めたら503（その回はそれ以上消さない）。消せなかったobjectがあるか、消す直前の引き直しでDBを読めなかったか、消しが時間切れになってその回を止めたら500。ほかは200
  - どちらのモードでも、置き場（R2）の一覧かDBを読めない、画像の公開のURLが無いときは500。stdoutに `[POST /api/internal/image-sweep] 想定外の誤り (image-sweep): <名前> (code: <code>)` の1行（毎回）と、Sentryへの送り（UTCの1日に1件まで。同じ失敗が毎時続いても、本物の想定外の誤りの1日の枠を食わないように。`alert=p2` は付けない。知らせはplatformのタイマーの見張りが出すので、2つにしない）
- **出すもの:** stdoutに要約の1行（`[POST /api/internal/image-sweep] mode=… listed=… referencedObjects=… missingReferenced=… … candidates=… aborts=… deleted=… failed=… uncertain=… deletedKeysSha256=… ms=…`）と、消したときは消したkeyの1行（`… 消した key: spots/… spots/…`。PMの決め P4）。消しが時間切れになったときは、そのkeyを消したkeyの行とsha256に入れず、`… 消えたか分からない key (消しが時間切れ。この回はここで止めた): spots/…` の1行に出す。どの行もホストとbucketを含まない。#25の後に上がったkeyは乱数の名で、#25の前のobjectの元のファイルの名を持ちうるkeyは、消すモードに切り替える前に無くなる前提（[ImageManagement.md](../../01_design/01_behaviors/ImageManagement.md) の「消すモードに切り替える前に確かめること」）。応答の本文は数と、消したkeyの並びのsha256だけ。画像のURL・ホスト・bucket・鍵・秘密は、どこにも出さない
- **置き場の操作:** `spots/` の頭の一覧（`ListObjectsV2`。続きの印で頁送り）と、1本ずつの消し（`DeleteObject`）だけ。どちらも1回30秒で時間切れにする（答えが返らないまま、同時の守りが立ち続けないように）。消しが時間切れになったら、その回はそこで止める（1本ごとに30秒を待ち続けない。#123 の PR-B のレビュー 2 回目）。まとめて消す命令とbucketの設定には触れない。アプリのR2の鍵が一覧と消しをできるかはplatformが確かめる（頼みは my-server#1101 の 8048334020 の1）
- **起動の時の環境変数（platformが入れる）:**

| 変数名 | 中身 | 秘密 |
|:---|:---|:---|
| `IMAGE_SWEEP_TOKEN` | 口の秘密（32字以上） | **はい** |
| `IMAGE_SWEEP_MODE` | `delete` で消す。無ければ数えるだけ（初めは入れない） | いいえ |

- DBを dump から戻すときは、その前に掃除を止める（`IMAGE_SWEEP_MODE` を外すかタイマーを止める。[DatabaseSchema.md](./DatabaseSchema.md) の「戻すとき」）
- 値は、このrepo（public）に書かない。名前を変えるときは、platformに `to-platform` のIssueで知らせる

### 手元で試す

```bash
cd 10_speech_spot_app/02_value_creation/src
docker build -t mirai-speech-spot-base:local \
  --build-arg NEXT_PUBLIC_MAPBOX_ACCESS_TOKEN=dummy-mapbox-token-ci \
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

- DBの接続の5つ（`DB_*`）は、healthには要らない。DBを使う頁とAPIを試すときは、`-e DB_HOST=… -e DB_PORT=… -e DB_USER=… -e DB_PASSWORD=… -e DB_NAME=…` で手元のMySQLに向ける（[docs/setup.md](../../../../docs/setup.md)）

## イメージのrelease（GHCRへのpushとplatformへの知らせ）

platformとの契約（my-serverの `docs/deployment-contract.md` の「リリースの受け渡し」）の形で、イメージをGHCRにpushし、platformにリリースの対象 `(service, tag)` を知らせる（#66）。

### トリガーとジョブ

| イベント | ジョブ（checkの名前） | 内容 |
|:---|:---|:---|
| `push`（`main`。アプリケーションコード（`10_speech_spot_app/02_value_creation/src/`配下）か `build.yml` に触れるとき） | `Build and push image` → `Notify platform` | 不変のタグでGHCRにpushし、platformに知らせる |
| `workflow_dispatch`（`main` だけ） | 同上 | mainの今の先端を、タグが無ければbuildしてpushし、知らせる（知らせ直すとき） |

- `build.yml` はPRでは走らない。PRでのイメージの確かめは、`ci.yml` の `Check image (no push)`（上の「イメージの確かめ」。門 `ci` の内）が行う（#69）
- 門（required check）は `ci.yml` の `ci` だけ。`build.yml` のジョブは門に入らない。mergeの前に、`gh pr checks` がすべて成功であることも見る
- runはrefごとに1本ずつ走る。mainのrunは1本ずつで、知らせの順をmergeの順に保つ（待ちのrunは新しいrunに置き換わるが、新しいrunが前の変更を含む）。main以外のbranchの `workflow_dispatch` は、mainの待ちのrunを取り消さない。mainの `ci` の成功は待たない（mergeの条件で、同じ中身が `ci` を通っている）
- **古いrunを再実行しない。** platformが古いタグとして拒み、deployの失敗のrunになる。知らせ直すときは、mainで `workflow_dispatch` を使う
- **知らせがwarning（受け付けられたが、platformのrunのidを読めない）で終わったrunも、再実行しない。** 知らせは届いていて、再実行すると同じ `(service, tag)` を二重に送る。platformの側のrunを確かめる。知らせが失敗（4xx・5xx。届いていない）で終わったときは、そのrunがmainの最新なら再実行してよい。statusの出ていない失敗（時間切れ・接続の切れ）は、届いていることがあるので、再実行の前にplatformの側のrunを見る
- runnerはGitHubのhosted（`packages: write` とAppの鍵を持つので、作業PCのrunnerには載せない）

### 権限

| ジョブ | `permissions` |
|:---|:---|
| （ワークフローの既定） | なし（`{}`） |
| `Build and push image` | `contents: read`、`packages: write`（GHCRへのpush。既定より広げるのはこれだけ） |
| `Notify platform` | なし（GitHub Appのtokenだけを使う） |

### イメージとタグ

- **イメージ:** `ghcr.io/matsumotodesuyo/mirai-speech-spot-base`
- **タグ:** `server-<git SHAの先頭7桁>`（例 `server-3f2a1c9`）の1つだけ。roleは `server`。動くタグ（`latest` など）はpushしない
- **再pushしない:** buildの前にタグを引き、「無い」と分かったときだけbuildしてpushする。既にあればbuildもpushも飛ばす。「無い」と読むのは、manifestが無いことを表す返事だけ（buildxの `ERROR: <ref>: not found` の行と、registryの `MANIFEST_UNKNOWN`）。ほかの返事（認証・通信の失敗など）では止める
- **ラベル:** `org.opencontainers.image.source`（このrepo）、`org.opencontainers.image.revision`（git SHA）
- **来歴（provenance）:** `mode=min`。buildの引数の値を載せない（publicのrepoでの既定の `mode=max` は載せる）。builderは `provenance-add-gha=false` で、GitHubのeventのpayload（PRの本文、pushのcommitとpusherの名前・メールなど）を来歴に足さない（足すと、イメージの来歴と、公開のrunのログのbuildのmetadataに載る）。pushの後に、来歴にbuildの引数とeventのpayloadが無いことを確かめる。buildの記録はartifactに上げない

### 最初のmainのrunが止まったとき

次の3つは、最初のmainのrunでしか確かめられない。どれもplatformへの知らせの前で止まるので、本番のコンテナは入れ替わらない。どれも再実行では直らない（直すものを直してから動かす）。手でpushしない（タグとイメージの作り手をworkflowの1つに保つ）。

1. **`Check the tag is new` で「タグの有無を確かめられない」として止まる。** packageがまだ無いときに、GHCRが `GITHUB_TOKEN` に何を返すか（404か403か）は、最初のrunまで確かめられない。imageはpushしていない
   - 再実行では直らない（packageができないので、同じ返事で止まる）
   - runのログから止まった返事を引き、その返事だけを「無い」の判定に足すPRを出す（`.github/**` の振る舞いに触れるので、MOの形）。判定を広く緩めない
2. **`Build and push` でpushが拒まれる。** 同じ名前のpackageが別にあってこのrepoに結び付いていない、または `GITHUB_TOKEN` がpackageを作れない。imageはpushしていない
   - 再実行では直らない（設定が同じなので、同じ所で拒まれる）
   - runのログから拒まれた返事を引き、直す所を決める。packageの設定で直るとき（packageの「Manage Actions access」にこのrepoを書き込みの権限で足す、packageとこのrepoを結ぶ）は、MOが行う（権限の変更）。workflowを直すときは、直すPRを出す（MOの形）
   - 直した後は、mainで `workflow_dispatch` を走らせる
3. **`Mint a token for the platform` で止まる。** 資格情報はあるが、tokenを作れない（鍵かClient IDが違う、鍵が消された、Appがmy-serverに入っていない）。imageはpush済みで、知らせは送っていない
   - 再実行では直らない（資格情報を直すまで、同じ所で止まる）
   - 鍵の作り直しと、secret（`APP_CLIENT_ID`・`APP_PRIVATE_KEY`）の登録し直し、Appの入れる先の確かめは、MOが行う（資格情報の変更）
   - 直した後は、そのrunがmainの最新なら、失敗したjob（`Notify platform`）だけを再実行する（imageは同じタグで既にある。`PLATFORM_SERVICE` が空の間は、tokenを作った後、送る前の守りで止まる）。最新でなければ、mainで `workflow_dispatch` を使う

### buildの引数（repository variables）

上の「buildの引数（公開の値）」の5つを、同じ名前のrepository variables（`vars.NEXT_PUBLIC_*`）から渡す。必須の2つのどれかが空ならbuildが止まり、pushしない。任意の3つはvariablesが無ければ空で渡り、コードの既定の値になる。切り替えで値が変わるときは、variablesを書き換える（次のbuildから効く）。

値は来歴には載らないが、公開のrunのログ（buildxのcommandの行と、actionが出すmetadata）には出る。どれも公開の値だけで、秘密をbuildの引数に足さない。

### platformへの知らせ

`Notify platform` が、GitHub App（アプリの役のApp。platformの `deploy.yml` を起こす権限だけを持つ）の短命のtokenで、my-serverの `deploy.yml` を `workflow_dispatch` する（入力 `service` と `tag`、ref `main`）。

| 名前 | 種類 | 中身 |
|:---|:---|:---|
| `APP_CLIENT_ID` | secret | AppのClient ID |
| `APP_PRIVATE_KEY` | secret | Appの秘密鍵（このrepo用の1本） |
| `PLATFORM_SERVICE` | variable | platformのサービス名（`deploy.yml` の入力 `service`）。2026-12-03から入っている。消すと知らせが止まる（下の「止め方と戻し方」） |

- tokenは、my-serverの `actions: write` だけに絞って作る（1時間で切れ、ジョブの終わりに取り消される）
- 資格情報が無いときは、tokenを作らず知らせない。`PLATFORM_SERVICE` が空のときは、tokenを作るところまでで止める。`PLATFORM_SERVICE` があるのに資格情報が無いときは失敗にする
- `service` は `^[a-z0-9-]+$`、`tag` は `^server-[0-9a-f]{7}$` の形のときだけ送る。**空の `service` はplatformの全サービスのdeployになるので、決して送らない**
- 送るときは `return_run_details: true` を付け、返事の200と `workflow_run_id` を読む。返事の扱いは次の3つ
  - 2xxで、runのidを読めた: 成功。idをログに出す
  - 2xxなのに、idを読めない: 知らせは届いているので、warningを出して成功で終える（失敗にすると、再実行で二重に送るため）
  - 4xx・5xx: 届いていないので、失敗にする
- ログには、platformのrunのidだけを出す（platformのrepoの名前を含むURLは出さない。tokenのactionがログに出す宛先は伏せる）
- 知らせの後の配置・health・ロールバックはplatformが行う。healthの宣言は `/api/health`（上の「healthのエンドポイント」）

### 止め方と戻し方

- **すぐ止める:** `gh workflow disable build.yml`（戻すのは `gh workflow enable build.yml`）。知らせだけを止めるなら、variable `PLATFORM_SERVICE` を消す
- **戻す:** revertのPR（`ci` の門を通る）
- GHCRにpushした版は消さない（不変のタグ。platformがpinする）

## CD: platform

本番は、platform（my-server）の上のコンテナ（2026-12-05 の切り替えから。#73、my-server#1214）。配信の今の形（公開のホスト、DB、画像、旧URL）は [Deployment.md](./Deployment.md)。

| 項目 | 内容 |
|:---|:---|
| 入れ替え | `build.yml` の `Notify platform` の知らせ（`service` と `tag`）を受けて、platformが新しいタグのイメージを入れ、healthを確かめて本番のコンテナを入れ替える（上の「イメージのrelease」「healthのエンドポイント」） |
| PRのPreview | 無い（PRでは、`ci.yml` の `Check image (no push)` がイメージをbuildして起動するだけ） |
| 起動の時の環境変数 | platformが入れる（上の「起動の時の環境変数（秘密）」「DBの接続の5つ」） |
| 戻し | healthが通らなければ、platformが前のタグに戻す。中身を戻すときは、revertのPRをmergeして新しいタグを出す（上の「止め方と戻し方」） |

### Vercel（旧URLの308だけ）

Vercelは、旧URLを新しいホストへ308で転送するだけで、このrepoのどのbranchもdeployしない（Gitの連携を外した。アプリのフォルダの `vercel.json` の `git.deploymentEnabled: false` も残す）。projectは308を続けるために残す（扱いは platform の my-server#1297）。
#73のPR-Cの前は、PRの作成・更新でPreview、mainへのmergeでProductionをVercelがdeployしていた（その時の設定は、このファイルのgitの履歴にある）。

## 依存の更新（Renovate と Dependabot alerts）

依存を上げる手と、依存の脆弱性を知る手。形は #99 で MO が決めた（#99 の M1・M3）。設定の理由は `renovate.json` の `description` にも書いてある。公開から7日の版だけを解く pnpm の設定（アプリの `pnpm-workspace.yaml`）と、月1回の lock の作り直しは #106 で入れた（作り直しは #106 の M1 の MO の決め）。

| 項目 | 形 |
|:---|:---|
| 上げる | Renovate（直下の `renovate.json`）。週1回（土曜の7時（JST）より前）に、npm（アプリの `package.json`・`pnpm-lock.yaml`）の minor と patch を1つのPRに（`prettier` だけは別の1つのPRに。下の「prettier」の行）、GitHub Actions（SHAで固めた `uses:`）と `Dockerfile` の土台（tagとdigest）を1つのPRにする。CIの結合テストのMySQLのイメージ（`ci.yml` の `services:`）は、この組に入れず、Dashboardで承認したときだけ別のPRにする（下の「承認してからPRにするもの」。#120）。月1回（第1土曜の7時（JST）より前）に、lock の作り直しを1つのPRにする（下の行）。同時に開くPRは3つまで（`prConcurrentLimit`）で、承認なしでPRになる組は4つ（npm・`prettier`・actionsと土台・lock の作り直し）なので、4つが重なる週や、前のPRが開いたままの週は、あふれた組がPRにならずにDashboardで待つ（Renovateが並べる順の読みでは、lock の作り直しが後ろに回る）。開いたままのbotのPRを先に片付けるか、Dashboardの印で作る。Dependency Dashboard（RenovateのIssue。public）が1つ開いたままになり、待っている更新が並ぶ |
| lock の作り直し | Renovate の `lockFileMaintenance`。lock だけを消して、アプリのフォルダで `pnpm install --lockfile-only` を流す。`package.json` は変えず、推移的な依存と、範囲（`^` など）で書いた直接の依存の lock の版を、範囲の内の公開から7日以上の新しい版にまとめて上げる（本番の直接の依存も動く。週1の npm の組が運ぶ範囲の内の更新も、まとめて運ぶ）。月1回、第1土曜の7時（JST）より前（`renovate.json` の `* 0-6 1-7 * 6`。日と曜日の両方に当たる日だけ）。Dashboard の承認は挟まない（要らない月は閉じる）。自動の merge はしない。Renovate の待ち（`minimumReleaseAge`）はこの型だけ外す（作り直しには公開の時刻が無く、外さないと、PR は作られるが `timestamp-required` で `renovate/stability-days` の印が pending のまま付き、platform の merge の条件（`gh pr checks` がすべて成功）を満たせない）。7日は pnpm が守る（上の `pnpm-workspace.yaml` を pnpm が読む）。**pnpm が満たせない月は、作り直しの PR が出ない**（変わるファイルが 0 になるので、log に残るだけで、Dashboard にも並ばない。前の月の PR が開いたままなら、その PR に artifact の誤りが付く）。第1土曜の後に PR が無い月を「上げるものが無い月」と読み違えない（PM が Dashboard と Renovate の log を見て、要るなら手元で同じ命令を流す）。開いたままの作り直しの PR は、Renovate が rebase するたびに lock を解き直し、中身が変わる（merge の前に、今の head で lock の差を照らし直す）。月1の窓（7時間）を Renovate の run が逃した月は、Dashboard の「Awaiting Schedule」の印で作れる。merge する AI は、ほかの bot の PR と同じく、lock の差で新しく入った版を数えて公開の時刻を引く（platform の `renovate-automerge.md` の「手元の AI が merge するとき」）。merge すると本番に出る |
| prettier | minor と patch を、npm の組に入れず、組 `prettier` の別の1つのPRにする（週1回。#10）。整え方は patch の版でも変わりうるので、同じ組だと、整え方の変わる版のときに、CIの `pnpm format:check`（上の「実行ステップ」）で組のPRごと止まり、ほかの依存の更新も待つことになる。このPRが `pnpm format:check` で落ちたら、そのPRのbranchで `pnpm install` と `pnpm format` を流し、差を新しいcommitで同じPRに入れる（Renovateのcommitはamendしない。手でcommitを足したPRは、Renovateが自分では更新・rebaseしなくなるので、mainの取り込みも手で行う）。commitを足した後は、Renovateのrebaseの印（PRの本文とDashboardの印、`rebase` のlabel）を付けない（足したcommitが捨てられ、MOが承認した差も消える）。整えた差にMOの形のファイルが入るときの承認と、整えただけのcommitの扱いは、[docs/workflow.md](../../../../docs/workflow.md) の「4. コードの書式（Prettier）」。major は、ほかと同じくDashboardの承認を待つ（下の「承認してからPRにするもの」） |
| 7日の待ち | 2つの仕組みで守る（platform の `dependency-trust.md` の「版の選び方」: lock に新しく入る版は、推移的な版も含めて公開から7日以上）。(1) Renovate が選ぶ版（直接の依存、action、土台の tag と digest）は、`renovate.json` の `minimumReleaseAge`。(2) pnpm が解く版（推移的な依存を含む。手元の `pnpm add`・`update`・`install` と、Renovate の run の lock の更新と作り直し）は、アプリの `pnpm-workspace.yaml` の `minimumReleaseAge`（10080分）。満たす版が無いときと、公開の時刻が無い版は、pnpm が `ERR_PNPM_NO_MATURE_MATCHING_VERSION`（か `ERR_PNPM_MISSING_TIME`）で止まる（Renovate の週1の PR では artifact の誤りになる。lock の作り直しでは PR が出ない。上の「lock の作り直し」の行）。止まったら待つ。脆弱性の修正で待てないときだけ、要る版を `minimumReleaseAgeExclude` に名前@版で、外す日を添えて書く。CI と `Dockerfile` の `--frozen-lockfile` の install は版を解かないので照らさない（pnpm 10 は、lock に前からある版も照らし直さない）。設定なしで書いた lock（古い pnpm で書いたもの、命令の引数 `--config.minimumReleaseAge=0` で上書きして書いたものなど。命令の引数は yaml に勝つ。環境変数とフォルダの `.npmrc` は勝たない）も CI を通るので、merge する AI は、lock に新しく入った版の公開の時刻も引いて確かめる。Renovate は pnpm に年齢を渡さない（`minimumReleaseAgePackageManagerSync` は入れない）。pnpm が yaml を読む |
| pnpm の設定を変えるとき | `pnpm-workspace.yaml` を直すPRと、pnpm の版（`packageManager`）が変わるPRは、下の「止まる」試しを流して、結果をPRに書く。pnpm 10 は yaml の知らない鍵を黙って読み飛ばす（鍵の字を誤ると、7日の門が黙って外れる）。鍵の名と値は、テスト `behavior/config/pnpmWorkspace.test.ts`（DEP-01）が CI の `pnpm test` で留める。手元では、アプリのフォルダで `pnpm config get minimumReleaseAge` が `10080` を返すことでも分かる（字を誤ると `undefined`） |
| 承認してからPRにするもの | major。Dependency Dashboard で承認したときだけPRになる。Node の major は Renovate では上げない（`Dockerfile`・`ci.yml`・`engines`・`@types/node` を揃えて手で上げる）。CIの結合テストのMySQLのイメージ（`ci.yml` の `services:` の `mysql`）は、patch と digest も、組 `ci-mysql-service` で Dashboard の承認を待つ。本番のmysqldと同じdigestに合わせるため、platformが本番を上げた後に PM が承認する（上の「MySQLの結合テスト」。#120） |
| 見る範囲 | アプリ（`10_speech_spot_app/02_value_creation/src/`）と `.github/workflows/` だけ（`includePaths`）。manager も npm・dockerfile・github-actions の3つだけ（`enabledManagers`）。直下の `package.json`・`package-lock.json`（`tools/` の workspace）は、#90 の D3 で直るまで見ない |
| merge | bot は merge しない（自動の merge を切っている）。mergeすると本番に出る（下の「パイプラインフロー」）ので、botのPRは AI が platform の「計画の無いPR」の手順（my-server の `ops/ai/issue-loop/merge.md`）で扱い、時期は MO が決める。承認の形は、PRが触れる行の区画で決まる（`.github/workflows/**` の振る舞いを変える行は MO。依存の区画は my-server の `ops/ai/dependency-trust.md` の赤信号か、答えが分かれるときは MO。どちらも、時期のほかは AI で決まるとは限らない） |
| PRの本文 | 上流の release notes を写さない（`fetchChangeLogs: off`）。notes に勧告の番号があると public のPRに載るため。changelog は、レビュアーが上流で読む |
| 知る | Dependabot alerts（repo の設定で、MO が有効にする。見られるのは repo の admin だけ）。Renovate の脆弱性のPR（勧告の細部を public のPRに書く）は切っている。警告に当たったら、直すPRを手で作り、勧告の番号と、脆弱性のある包みの名と版の組を public に書かない（`SECURITY.md`、#99 の J28 と同じ扱い） |
| 知る手の無いもの | 土台のイメージの中の脆弱性（Renovate は digest を新しくするだけ。#48 の J62）。CIの結合テストのMySQLのイメージも同じ（本番の側ではない。本番のmysqldと同じdigestのあいだは、platformの見回りが同じものを見る。#120） |
| 設定を変えるとき | `renovate.json` は platform の許容範囲の外（my-server の `ops/ai/envelope.md` の依存更新の bot の設定の区画）。取得先と自動の merge の範囲を広げる行は、PRに対して MO の承認が要る |

### 「止まる」試し（pnpm の 7 日）

先に、アプリのフォルダで `pnpm config get minimumReleaseAge` が `10080` を返すことを見る。
次に、手元の空のフォルダ（repo の外）に、下の 3 つを作り、`pnpm install --lockfile-only --ignore-scripts` を流す。直接と推移的の試しにはアプリの `pnpm-workspace.yaml` を写して置き（対照には置かない）、3 つとも `package.json` の `packageManager` はアプリと同じにする。

| 試し | `dependencies` | 期待 |
|:---|:---|:---|
| 直接 | 公開から7日未満の版を、版を固定して1つ | `ERR_PNPM_NO_MATURE_MATCHING_VERSION` で止まり（終わりの値 1）、lock を書かない |
| 推移的 | `file:` の親を1つ。親の `dependencies` が、公開から7日未満の版を固定で求める | 同じく止まる（「while installing the dependencies of …」） |
| 対照 | 直接の試しと同じで、`pnpm-workspace.yaml` を置かない | 通る（7日未満の版が入る） |

7日未満の版は、npm の registry の `time`（`npm view <名> time --json`）で選ぶ。#106 の記録（PR-A）に、版と結果を残した。

## CI → CD の連携

### mainの保護（ruleset `main-protection`）

GitHubのruleset `main-protection`（既定のブランチ `main` に適用）で、CIを通過しないコードが本番デプロイされることを防止する。値は2026-12-02に読んだ設定（`ci` の出どころを足した後）。

| 設定項目 | 値 |
|:---|:---|
| Require status checks to pass before merging | 有効 |
| Required status checks | `ci` （`ci.yml` の門のジョブ。段とイメージの確かめの結果をまとめる。上の「ジョブ構成」）。GitHub Actionsが出した `ci` だけを数える（出どころ `integration_id: 15368`。2026-12-02にMOの依頼でPMが足した。記録は #48 の issuecomment-7331362182） |
| Require branches to be up to date before merging | 有効 |
| ブランチの削除・force push | 禁止 |

### パイプラインフロー

```
PR作成/更新
    └─→ GitHub Actions (CI): Detect app changes
             ├─→ 判定の範囲（src/・ci.yml・build.yml）に触れるとき（2つは並んで走る）:
             │        ├─→ (MySQLのservice) lint → format-check → type-check → test → build → MySQLの結合テスト (REPEATABLE READ・READ COMMITTED)
             │        └─→ Check image: build → 起動して health → package managerが無い → 必須の引数の照らし → 任意の引数を空で渡すbuild → 来歴（pushしない）
             └─→ ci（結果をまとめる門）
         │
    ci 成功（と gh pr checks がすべて成功）→ PRマージ可能に
         │
    main マージ
    ├─→ GitHub Actions (CI): 判定の範囲に触れるとき、PRと同じジョブ
    └─→ GitHub Actions (build.yml): src/ か build.yml に触れるとき
             └─→ Build and push image（GHCR、server-<SHA7>）→ Notify platform
                      └─→ platform: 新しいタグのコンテナに入れ替え → health（通らなければ前のタグに戻す）
```
