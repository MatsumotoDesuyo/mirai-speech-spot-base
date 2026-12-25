# Database Schema (platform の MySQL)

DB は platform (my-server) の MySQL 8.4 の database `speech_spots` (既定の文字コード `utf8mb4`、照合順序 `utf8mb4_0900_bin`)。#73 で Supabase (Postgres) から入れ替えた。

- **定義**: `src/db/migrations/` の素の SQL (今は `0001_init.sql`)。前の定義 (`src/supabase/schema.sql`・`migrations/**`) は、戻すときのために、platform が前の DB を消した後 (my-server#1297 の段 2。2027-01-02 以降) の片付け (#90 の D3) まで残す。
- **届くのはサーバーだけ**。ブラウザは DB を直に読まず、サーバーの API (`GET /api/spots` など) から受ける。接続は `src/infrastructure/db/pool.ts` (環境変数 `DB_HOST`・`DB_PORT`・`DB_USER`・`DB_PASSWORD`・`DB_NAME`。[CICD.md](./CICD.md) の「DBの接続の5つ」)。
- **権限**: platform の利用者は `speech_spots` だけに `SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, DROP, INDEX, REFERENCES` (9 種)。trigger と stored function は作れない (binlog が有効で、全体の権限が無いため)。
- **許容範囲の外**: `src/db/**` と、履歴を残す働きを持つ `src/src/infrastructure/repositories/MySqlSpotRepository.ts` は、`.claude/irreversible-paths` の DB の区画 (全行 MO)。

## Table: `spots`（コアデータ）
演説スポット情報を管理する。

| Column | Type (MySQL) | 前 (Postgres) | Note |
|:---|:---|:---|:---|
| `id` | `CHAR(36)` PK | `uuid` PK, Default `gen_random_uuid()` | アプリが入れる (`crypto.randomUUID()` の v4。前と同じ種類)。MySQL の `UUID()` は v1 なので既定にしない。前の id は字のまま移す |
| `title` | `TEXT` NOT NULL | `text` NOT NULL | 必須。場所の名称。MySQL の TEXT は 65,535 バイトまで |
| `description` | `TEXT` NULL | `text` | 任意。補足情報 |
| `rating` | `SMALLINT` NOT NULL, CHECK 1〜10 | `int2` NOT NULL, CHECK 1〜10 | 必須。演説効果のスコア |
| `best_time` | `JSON` NULL, CHECK (NULL か配列) | `int[]` | 任意。時間に対応する ID (8-19)。保存時に昇順ソート。空は NULL |
| `lat` | `DOUBLE` NOT NULL | `float8` NOT NULL | 必須。緯度 |
| `lng` | `DOUBLE` NOT NULL | `float8` NOT NULL | 必須。経度 |
| `audience_attributes` | `JSON` NULL, CHECK (NULL か配列) | `text[]` | 任意。聴衆の属性タグ。保存時に定義順でソート。空は NULL |
| `car_accessibility` | `VARCHAR(16)` NOT NULL, CHECK 3 値 | `text` NOT NULL, CHECK 3 値 | 必須。`allowed` / `brief_stop` / `not_allowed`。照合順序が bin なので、大文字と小文字を分ける (前と同じ) |
| `images` | `JSON` NOT NULL, Default `(JSON_ARRAY())`, CHECK (配列) | `text[]` NOT NULL, Default `'{}'` | 画像 URL の配列。配列の順序＝表示順序。空配列も許容 |
| `created_at` | `DATETIME(6)` NOT NULL, Default `CURRENT_TIMESTAMP(6)` | `timestamptz` Default `now()` | UTC で持つ (接続ごとに `time_zone` を `+00:00` にそろえる)。NOT NULL に締めた (NULL の並びが Postgres と逆になるのを避ける) |
| `updated_at` | `DATETIME(6)` NOT NULL, Default と `ON UPDATE CURRENT_TIMESTAMP(6)` | `timestamptz` Default `now()` + trigger | 下の「trigger と関数の移し先」 |

索引: `idx_spots_rating (rating)`、`idx_spots_location (lat, lng)` (前と同じ)。

## Table: `spot_history`（監査ログ）
`spots` への全変更（INSERT/UPDATE/DELETE）を記録する。書くのはアプリの transaction (下の「trigger と関数の移し先」)。

| Column | Type (MySQL) | 前 (Postgres) | Note |
|:---|:---|:---|:---|
| `id` | `CHAR(36)` PK | `uuid` PK | アプリの v4 |
| `spot_id` | `CHAR(36)` NOT NULL | `uuid` NOT NULL | 対象の Spot ID。FK は付けない (消えた spot の履歴も残す。前と同じ) |
| `snapshot` | `JSON` NOT NULL | `jsonb` NOT NULL | その時点の `spots` 行の写し (INSERT は入れた行、UPDATE・DELETE は変える前の行)。形は API の行と同じ (時刻は下の「時刻の形」) |
| `operation` | `VARCHAR(6)` NOT NULL, CHECK 3 値 | `text` NOT NULL, CHECK 3 値 | `'INSERT'` / `'UPDATE'` / `'DELETE'` |
| `created_at` | `DATETIME(6)` NOT NULL, Default `CURRENT_TIMESTAMP(6)` | `timestamptz` Default `now()` | 履歴記録日時 |

索引: `idx_spot_history_spot_id (spot_id)`。

- 写しの中の画像の URL は、字のまま残す (MO の決め M3。#123)。画像の掃除 ([ImageManagement](../../01_design/01_behaviors/ImageManagement.md) の「置き場から消す」) は、どのスポットからも指されなくなった画像の object を消すので、写しの URL は、消えた object を指しうる。掃除は、外れた時刻と操作を、この表の写しから読む (`MySqlImageReferenceRepository`。読むだけ)。
- 下の「手で変えるとき」のとおり、手で `spots` の画像を変えるときも写しを書く。写しを書かずに画像を外すと、掃除は外した時刻を知らず、そのスポットでその画像を持つ一番新しい写しの時刻 (作った時か、前の編集の時) から 24 時間で消す (その画像を持つ写しが 1 つも無ければ、上がってから 24 時間)。外してから 24 時間より早く消しうる。

## Table: `api_keys`（APIキー管理）
外部APIアクセス用のAPIキーを管理する。

| Column | Type (MySQL) | 前 (Postgres) | Note |
|:---|:---|:---|:---|
| `id` | `CHAR(36)` PK | `uuid` PK, Default `gen_random_uuid()` | アプリの v4 |
| `app_name` | `TEXT` NOT NULL | `text` NOT NULL | 必須。利用アプリ名 |
| `api_key_hash` | `CHAR(64)` NOT NULL, UNIQUE | `text` NOT NULL, UNIQUE | APIキーの SHA-256 の 16 進。TEXT に長さ無しで UNIQUE を付けられないので CHAR(64) |
| `api_key_prefix` | `VARCHAR(32)` NOT NULL | `text` NOT NULL | キーの先頭 13 文字（`mssb_` + 8 文字）。一覧表示用 |
| `is_active` | `BOOLEAN` NOT NULL, Default `TRUE` | `boolean` NOT NULL, Default `true` | 中身は `TINYINT(1)`。リポジトリが真偽に直す |
| `created_at` | `DATETIME(6)` NOT NULL, Default `CURRENT_TIMESTAMP(6)` | `timestamptz` Default `now()` | |
| `updated_at` | `DATETIME(6)` NOT NULL, Default と `ON UPDATE CURRENT_TIMESTAMP(6)` | `timestamptz` Default `now()` + trigger | 下の「trigger と関数の移し先」 |

索引: `idx_api_keys_active (is_active)`。前の `idx_api_keys_hash` は作らない (UNIQUE の索引と同じ列。働きは UNIQUE の索引が持つ)。

## Table: `api_access_logs`（API利用ログ・レート制限）
APIアクセスをイベントログとして記録する。レート制限の集計元となる。

| Column | Type (MySQL) | 前 (Postgres) | Note |
|:---|:---|:---|:---|
| `id` | `CHAR(36)` PK | `uuid` PK, Default `gen_random_uuid()` | アプリの v4 |
| `api_key_id` | `CHAR(36)` NOT NULL, FK → `api_keys.id` | `uuid` NOT NULL, FK | |
| `accessed_at` | `DATETIME(6)` NOT NULL, Default `CURRENT_TIMESTAMP(6)` | `timestamptz` Default `now()` | アクセス日時。1 日の数えは UTC の 0 時から (R-RL-02) |
| `response_status` | `SMALLINT` NOT NULL | `int2` NOT NULL | HTTP レスポンスステータス |
| `ip_address` | `TEXT` NULL | `text` | リクエスト元 IP アドレス (読み方は R-RL-03)。無いときは NULL |

索引: `idx_api_access_logs_key_id`、`idx_api_access_logs_accessed_at`、`idx_api_access_logs_rate_limit (api_key_id, accessed_at, response_status)` (前と同じ)。

成功 (200) の記録は、`api_keys` の鍵の行を `SELECT … FOR UPDATE` で押さえた transaction の中で、今日の 200 を数え直してから書く (`MySqlApiAccessLogRepository` の `recordWithinDailyLimit`。同じ鍵の要求を 1 本ずつに並べ、同時に届いた要求でも上限を超えない。#78)。transaction の最初の文を `FOR UPDATE` にする (REPEATABLE READ では、錠の前に錠を取らない読みを置くと、古い snapshot で数える)。

## Table: `schema_migrations`（当てた migration の記録）
`version` (`VARCHAR(32)` PK) と `applied_at` (`DATETIME(6)`)。各 migration のファイルが、最後に自分の版を書く。切り替えのデータの変換も、終わりに `import-supabase` を書く。

## trigger と関数の移し先
platform の利用者は trigger と stored function を作れないので、前の 3 つの trigger と 2 つの関数の働きを、列の定義とアプリへ移した。

| 前 (Postgres) | 今 (MySQL) | 前との違い |
|:---|:---|:---|
| 関数 `update_updated_at_column()` + `trigger_spots_updated_at` (BEFORE UPDATE `spots`) | 列の `ON UPDATE CURRENT_TIMESTAMP(6)`、加えて、アプリの UPDATE 文で `updated_at = CURRENT_TIMESTAMP(6)` を明示 | `ON UPDATE` は値の変わらない UPDATE では動かない。前の trigger は毎回進めたので、明示で同じ動きにする |
| `trigger_api_keys_updated_at` (BEFORE UPDATE `api_keys`) | 同上 (有効・無効の切り替えの UPDATE に明示) | 同上 |
| 関数 `record_spot_history()` + `trigger_spot_history` (AFTER INSERT/UPDATE/DELETE `spots`) | `MySqlSpotRepository` の transaction。作るときは入れた行の写しを、変える・消すときは `SELECT … FOR UPDATE` で押さえた変える前の行の写しを、同じ transaction で `spot_history` に書く。どこかで落ちたら ROLLBACK | 前の trigger は、DB へのすべての書き込み (手の SQL を含む) で動いた。今はアプリの経路だけ。**手で `spots` を変えるときは、同じ transaction で `spot_history` にも書く** (下の「手で変えるとき」) |

## 時刻の形
- DB は UTC の `DATETIME(6)` で持つ。接続ごとに `time_zone` を `+00:00` にそろえる (`src/infrastructure/db/pool.ts`)。
- API (`/api/spots`・`/api/v1/spots`) と画面に返す時刻と、履歴の写しの時刻は、前 (Postgres の JSON) と同じ形 `YYYY-MM-DDTHH:MM:SS[.小数]+00:00` (秒の小数は 6 桁まで、末尾の 0 は落とす。`src/infrastructure/db/timestamps.ts`)。

## JSON の中の小数
- MySQL 8.4 (8.4.13 で確かめた) は、JSON の字を JSON の値に読むとき、17 桁の小数 (地図で選んだ緯度・経度など) を 1 ulp ずらして保存することがある。手元の数え: 全部の桁の緯度 (20〜46) で 2 万のうち 1,487、経度 (122〜154) で 2 万のうち 1,937。6 桁までの小数と整数はずれない。DOUBLE の列 (`spots.lat`・`lng`) と、SQL の double の値から入れた JSON の値はずれない (#77)。
- だから、JSON の列に小数を入れるときは、double のまま `JSON_SET` で入れ直す。アプリの履歴の写し (`MySqlSpotRepository.ts` の `lat`・`lng`) と、切り替えの変換 (`to-mysql.mjs`。JSON の列の中の安全な整数でない数 (小数と、絶対値が 2^53 以上の数) を全部) がそうしている。下の「手で変えるとき」の SQL は、`JSON_OBJECT` に列の値をそのまま渡すので当たらない。

## 照合順序
- database の既定 `utf8mb4_0900_bin` を、表と列が受け継ぐ (列ごとには書かない)。等しいかどうかを字のまま比べる (前の Postgres と同じ結果)。
- 接続の照合順序も、接続ごとの初めに `SET NAMES utf8mb4 COLLATE utf8mb4_0900_bin` でそろえる (`mysql2` は接続の始めにこの照合順序を選べない)。SQL には値どうしの比べを書かない (比べはどれも列と値)。

## migration の当て方
- 人の手で当てる。merge やアプリの起動では当たらない。platform の利用者で、`mysql` の CLI から当てる (影の database は使わない)。
  ```bash
  mysql --default-character-set=utf8mb4 -h <DB_HOST> -P <DB_PORT> -u <DB_USER> -p <DB_NAME> < src/db/migrations/0001_init.sql
  ```
- 接続の `sql_mode` は、サーバーの既定のままで当てる (`mysql` の CLI の既定。`--ignore-spaces` (`-i`) と、`sql_mode` を変える `--init-command`・`--init-command-add` を付けない)。`IGNORE_SPACE` は、関数の名と `(` の間の空白の読みを変える (`COUNT (*)` が通るか、`count` を表の名に使えるか)。結合テスト (`testDb.ts`) も、サーバーの既定のままで当てる (#129)。
  - 当てる前に、当てるときと同じ機械で、同じ OS の利用者のまま、同じ選択肢を付けて次を流す。CLI は、命令に書いた選択肢のほかに、その機械とその利用者の設定ファイル (`[client]`・`[mysql]` の組) から選択肢を読む。設定ファイルの `ignore-spaces` や `init-command` も、標準入力から当てる形に効く。だから、当てるときと同じ形で流さないと確かめにならない。出るのは `1` か `0` だけ (値は書き出さない)。
    ```bash
    mysql --default-character-set=utf8mb4 -h <DB_HOST> -P <DB_PORT> -u <DB_USER> -p <DB_NAME> -N -e "SELECT @@SESSION.sql_mode = @@GLOBAL.sql_mode AND FIND_IN_SET('IGNORE_SPACE', @@SESSION.sql_mode) = 0;"
    ```
  - `1` なら、接続はサーバーの既定のままで、`IGNORE_SPACE` も無い。そのまま当てる。
  - `0` なら、当てずに止まる。次に、同じ機械・同じ利用者で `mysql --print-defaults` を流し、設定ファイルから入る選択肢に `--ignore-spaces` か、`sql_mode` を変える `--init-command` が無いかを見る (出力には設定ファイルの中身が出るので、どこにも貼らない)。あれば、その設定ファイルの持ち主 (platform) に問う。無いのに `0` なら、サーバーの既定 (`@@GLOBAL.sql_mode`) に `IGNORE_SPACE` が入っている見込みなので、platform に問う (サーバーの値は platform が読む。repo には書かない)。
- DDL は transaction に入らない。途中で止まったら、`schema_migrations` と `SHOW TABLES` で、どこまで当たったかを読む。同じ版を 2 回当てると止まる (`CREATE TABLE` か、最後の `INSERT INTO schema_migrations`)。
- 次の migration は `0002_<名前>.sql` の形で足し、最後に `INSERT INTO schema_migrations (version) VALUES ('0002');` を書く。`src/db/**` は全行 MO (`.claude/irreversible-paths`)。
  - `DELIMITER` と、CLI だけの命令 (`source` や、`\` で始まる命令) を使わない。CLI は文ごとに送るが、結合テスト (`testDb.ts`) はファイルを 1 つの複数文の問い合わせで送るので、これらは結合テストで同じには当たらない (#129)。

## 手で変えるとき
`spots` を SQL で直に変える・消すときは、アプリと同じく、同じ transaction で変える前の行の写しを `spot_history` に書く。

```sql
START TRANSACTION;
SET NAMES utf8mb4 COLLATE utf8mb4_0900_bin; SET time_zone = '+00:00';
SELECT id FROM spots WHERE id = '<id>' FOR UPDATE;
INSERT INTO spot_history (id, spot_id, snapshot, operation)
  SELECT UUID(), id, JSON_OBJECT('id', id, 'title', title, 'description', description, 'rating', rating,
    'best_time', best_time, 'lat', lat, 'lng', lng, 'audience_attributes', audience_attributes,
    'car_accessibility', car_accessibility, 'images', images,
    'created_at', DATE_FORMAT(created_at, '%Y-%m-%dT%H:%i:%s.%f+00:00'),
    'updated_at', DATE_FORMAT(updated_at, '%Y-%m-%dT%H:%i:%s.%f+00:00')), 'UPDATE'  -- 消すときは 'DELETE'
  FROM spots WHERE id = '<id>';
UPDATE spots SET …, updated_at = CURRENT_TIMESTAMP(6) WHERE id = '<id>';  -- 消すときは DELETE FROM spots WHERE id = '<id>'
COMMIT;
```
(この写しの時刻は、秒の小数を 6 桁のまま書く。アプリの写しは末尾の 0 を落とす。どちらも同じ時刻として読める)

## 既にある画像の URL の替え (#24・#26)
既にある画像を描き直した出力に替えるとき (2026-12 の 810 枚) は、`src/db/images/` の道具が SQL のファイルを作り、platform の PM が本番に流す。手順・SQL の形・照らしの SQL・戻す手は [src/db/images/README.md](../../src/db/images/README.md)。
- 上の「手で変えるとき」と同じく、同じ transaction で変える前の行を `spot_history` に書く。`updated_at` を上げる (MO の決め H)。
- 前からある履歴の写しの中の古い URL も新しい URL に替える (MO の決め L)。写しを字に戻して読み直さず (上の「JSON の中の小数」)、並びの位置ごとに `JSON_SET` で替える。
- 「今の並びが台帳の古い並びと同じ」の行だけに当たり、最後に数を照らして、その結果で COMMIT か ROLLBACK かをサーバーの側で選ぶ (`PREPARE`)。合わなければ取り消した後に誤りを出して止まる。流し方 (`--force`・`source`) や、途中の繋ぎ直しによらず、合わなければ何も確定しない。流し方は README の命令の全文に固定する (標準入力で渡し、終了コードを見る)。

## 切り替え (Supabase → MySQL) のデータの移し
切り替え (2026-12-05。my-server#1214) で使った道具は `src/db/convert/`。前の DB の最後の写し (dump) から変換し直す手として残す (#90 の計画の判断 7)。どれも bash で流す (Windows PowerShell 5.1 の `>` は、出力の頭に BOM を付け、改行を CRLF にする)。
1. 書き込みを止めた後の Supabase の dump を、使い捨ての Postgres に戻し、`export-from-postgres.sql` で 1 行 1 JSON に書き出す (`psql -X -At -v ON_ERROR_STOP=1 -f …`)。浮動小数を変わらない桁まで書くため、`extra_float_digits = 3` を付けている。
2. `node src/db/convert/to-mysql.mjs export.jsonl [--image-base-from <前の頭> [--image-base-from <前の頭 2> …] --image-base-to <新しい公開の URL>] [--history-images] > import.sql`。値の形が違う行があれば、表と id と列だけを出して止まる。
   - 前の頭は複数渡せる (`--image-base-from` を繰り返す。どれも新しい公開の URL に替える)。渡したどの頭の下にも無い画像の URL があれば止まる。出力には、頭ごと (渡した順の番号) に替えた数を出す。
   - 頭の値 (ホストの名前) は repo に書かない。当日に命令の引数で渡す。
   - 画像の頭を替えるときは、履歴の写しの中の画像の URL も替える (MO の決め。my-server#1214)。`--history-images` は前の命令のために同じ意味で受ける (`--image-base-*` と一緒に使う)。JSON の列の中の小数は、double のまま入れる (上の「JSON の中の小数」)。
3. `0001_init.sql` を当てた空の `speech_spots` に、`mysql` の CLI で `import.sql` を流す。
   - 頭で、接続の `sql_mode` を MySQL 8.4 の既定に決める。サーバーの `sql_mode` (`NO_BACKSLASH_ESCAPES` の有無) によらず、字の中の `\` が同じに読まれる。
   - 1 つの transaction で、最後に表ごとの行の数を書き出しの数と照らし、合わなければ止まって取り消される。
4. アプリが書き始める前に、`compare-with-mysql.mjs` で、書き出しと MySQL の行を 4 表の全行・全列で比べる。旗は 2 と同じにする。小数も double のまま比べる (1 ulp の違いも違いとして出す)。「違い: 0 件」と「前の公開の URL の頭が残った画像: 0 件」(前の頭ごとの数も 0) を確かめる。違いがあれば、表と id と列の名前だけを出して 1 で終わる (値は出さない)。
   ```bash
   read -rs DB_PASSWORD && export DB_PASSWORD
   DB_HOST=<…> DB_PORT=<…> DB_USER=<…> DB_NAME=<…> node src/db/convert/compare-with-mysql.mjs export.jsonl \
     --image-base-from <前の頭> [--image-base-from <前の頭 2> …] --image-base-to <新しい公開の URL> [--history-images]
   ```
5. 道具と別の道で、画像の URL を SQL で数える (`mysql` の CLI)。`spots` は、前の頭がどれも 0 件、新しい頭が画像の数と同じであること。履歴の写しの中も、前の頭がどれも 0 件であること。前の頭が複数あるときは、頭ごとに流す。
   ```sql
   SET NAMES utf8mb4 COLLATE utf8mb4_0900_bin;
   SELECT SUM(JSON_LENGTH(images)) AS images_total FROM spots;
   SELECT COUNT(*) AS old_base FROM spots, JSON_TABLE(spots.images, '$[*]' COLUMNS (url TEXT PATH '$')) AS j
     WHERE LEFT(j.url, CHAR_LENGTH('<前の頭>/')) = '<前の頭>/';
   SELECT COUNT(*) AS new_base FROM spots, JSON_TABLE(spots.images, '$[*]' COLUMNS (url TEXT PATH '$')) AS j
     WHERE LEFT(j.url, CHAR_LENGTH('<新しい公開の URL>/')) = '<新しい公開の URL>/';
   SELECT COUNT(*) AS history_old_base FROM spot_history, JSON_TABLE(spot_history.snapshot, '$.images[*]' COLUMNS (url TEXT PATH '$')) AS j
     WHERE LEFT(j.url, CHAR_LENGTH('<前の頭>/')) = '<前の頭>/';
   ```
   `JSON_SEARCH(images, 'one', '<頭>%')` は、この接続の照合順序では `ERROR 1267` (照合順序の混ざり) で止まるので使わない。
- 書き出しと `import.sql` は、利用者の IP と API キーの hash を含む。repo に入れない (扱いは platform の dump と同じ)。
- 履歴の写しの中の画像の URL は、書き換えると MO が決めた (my-server#1214。このアプリの #48 の issuecomment-7362527602 の 2)。2 と 4 の道具は、旗が無くても履歴の中も替える (替えた見込みで比べる)。

## 戻すとき
- **DB を dump から戻すときは、その前に画像の掃除を止める** (環境変数 `IMAGE_SWEEP_MODE` を外すか、platform のタイマーを止める。#123)。古い dump に戻すと、その後に作られたスポットの画像が「どこからも指されたことの無い object」に見え、次の回で消える。
- 定義のファイルは revert。当てた DB は、表を落とす (データを失う。platform の dump を取ってから、MO の承認で行う)。
- 切り替えの後に MySQL に書かれた行は、Supabase には無い。アプリを Supabase の版に戻すときは、その行を手で移す。前の DB (Supabase) は止まっている (Free の自動の止まり。platform が段 1 (2026-12-19) で確かめた)。戻すには platform が起こし直す必要があり、段 2 (2027-01-02 以降) で消した後は、この道は無い (my-server#1297)。
