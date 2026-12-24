# 既にある画像を本番に替える道具 (#24・#26 の段 4〜6)

既に上がっている画像 810 枚を、描き直してぼかした出力 (PR-A の道具 `tools/existing-images/` で作ったもの) に替える。計画は #24 の 7999407205・7999410658、MO の決めは #24 の 7999729357 (C・H・J・K・L)、MO の抜き取りは #24 の 8004915293。

- **本番に書く段 (4〜6) と戻す手は、どれも、その前に MO の承認を得る。** この道具は、承認の前には本番に何も書かない (`compare`・`plan`・`sql`・`keys`・`check-public`・`diff`・`status` は、作業 PC の上のファイルを読み書きし、公開の口を読むだけ)。
- 本番の DB は、この道具からは書かない。道具が SQL のファイルを作り、platform の PM が本番の DB に流す。
- 公開の場 (Issue・PR) に書いてよいのは、数と hash だけ。URL・key・spot の id は、作業のフォルダと、作った SQL のファイルの中だけにある。SQL のファイルを platform に渡す道は、公開の場を通さない (渡した後に sha256 で照らす)。道具の誤りの字からも、置き場の口・ホストの名・URL を外す。

## 手順 (誰が・どの順で・戻す手)

道具は `node db/images/apply.mjs <命令> --work <作り直しのフォルダ>` (アプリのフォルダで)。`<origin>` はアプリの公開の origin。

| # | すること | 誰が | 本番に書くか | 戻す手 |
|---|---|---|---|---|
| 0 | **作り直しの照らし**: PR-A を merge した commit の道具で 810 枚を別のフォルダに一から作り直し (`tools/existing-images/run.mjs process`)、`compare --reviewed <レビューした出力のフォルダ> --commit <その commit>` で、レビューした出力とバイトまで同じ・key と下見の箱が同じ・記録の版がその commit で差なし、を照らす。以後の命令は、この照らしと、照らしの後に台帳・記録・出力・箱が変わっていないこと、古い key と新しい key が重ならないことを門にする | AI (作業 PC) | 書かない | — |
| 1 | **回を決める**: `plan --batch trial --max-images 10` (試しの回)、`plan --batch rest --rest` (残りの回)。同じ spot を 2 つの回に入れない (止まった回のやり直しは下の「止まったとき」) | AI | 書かない | — |
| 2 | **SQL を作る**: `sql --batch <回> --out-dir <dir>` で、前向き (`<回>.forward.sql`)・逆向き (`<回>.reverse.sql`)・照らし (`<回>.verify.sql`) を作る。出すのは数と sha256 だけ | AI | 書かない | — |
| | 以下を、試しの回、次に残りの回の順に行う。試しの回の 3〜9 が済んで、MO が残りの回を承認してから残りの回に進む | | | |
| 3 | **段 4 上げる**: `upload --batch <回>`。新しい key で R2 に足すだけ (どこからも指されないので、利用者には見えない)。**毎回、1 枚ずつ置き場を読む** (手元の記録に頼らない): 同じ大きさ・同じ md5 のものがあれば上げない、違う中身があれば上書きしない。上げた後に読み直し、大きさと md5 を照らす。向き先 (本番の R2 か手元の口か) と宛先の印を 1 行出す (値は出さない) | AI (鍵は C の仕事だけの鍵。下の「鍵」)。MO の承認の後 | R2 に足す | `delete-new` (下の「戻す手」) |
| 4 | **公開の URL の照らし**: `check-public --batch <回>`。新しい公開の URL を GET し、200・`image/jpeg`・中身の sha256 が記録と同じことを数える (鍵は要らない)。1 枚でも合わなければ段 5 に進まない | AI | 書かない | — |
| 5 | **段 5 DB を替える**: 下の「DB に流す命令」の全文のとおり。(a) 流す直前に DB の dump を 1 本取る。(b) `verify.sql` で流す前の数を見込み (下の表) と照らす。(c) `forward.sql` を流し、終了コードが 0 であることを見る。(d) `verify.sql` で流した後の数を見込みと照らす。出すのは数だけ (`forward.sql` は、流しても何も出さない) | platform の PM (ホストで、手動モード)。SQL のファイルの sha256 を MO が承認した後 | DB | 古い object を消す前: `reverse.sql` を同じ命令で流す。DB が壊れたとき: (a) の dump から戻す (platform の手。MO の承認。dump から戻すと履歴の写しの小数がずれうる注意は platform への頼み) |
| 6 | **画面の確かめ**: `diff --batch <回> --origin <origin>` で、公開の一覧の回の spot が全部新しい並び (`new`) で、古い URL を指す画像が 0 (`oldRefs`) であることを数える。試しの回は、地図の画面で回の spot の画像が出ることも目で見る | AI と MO | 書かない | — |
| 7 | **翌朝の NAS の照らし**: `keys --batch <回>` が出す古い並びの数・大きさの和・`keysSha256` と、key ごとの大きさと sha256 の並び (`<回>.old-keys.detail.tsv`・`new-keys.detail.tsv`。下の「作業のフォルダに足すもの」) を platform に渡し、NAS の写しにそれが全部あることと、新しい object を取ったことを 1 本ずつ照らしてもらう (MO の決め K) | AI と platform | 書かない | — |
| 8 | **段 6 古い object を消す** (区分 5): AI は `delete --batch <回> --origin <origin> --confirm <keys の old.confirm>` の全文と、対象の数・`old.confirm` を Issue に書き、所有者の承認を得て、手動モードで所有者が確認を押す。道具は、消す直前に (i) 公開の一覧で回の spot が全部新しい並びで、古い URL を指す画像が一覧の全部で 0、(ii) 新しい object が全部あり、大きさと md5 が出力と同じ、を読み、どちらかが違えば 1 つも消さない。消した後に、古い object がどれも読めないことを読む。`--confirm` が `old.confirm` と違えば、置き場にも公開の口にも何も送らない | AI が流し、所有者が承認して確認を押す | R2 から消す | `restore-old` (下の「戻す手」) と `reverse.sql` |
| 9 | **cache と後の照らし**: 画像のホストの cache (最長 4 時間) を消す (platform)。アプリの画像の最適化の cache は、次の deploy で消える。消した翌朝の NAS の回は「消えた」で 1 回知らせが出る (期待どおり)。1 週間後に `diff` と `verify.sql` で、古い URL を指す画像が 0 のまま (開いたままの編集の画面が古い並びで保存すると戻りうるため) | platform と AI | (cache) | — |

- 試しの回 (2026-12-24 の計画): spot 5、画像 8。残りの回: spot 474、画像 802。
- **承認する人は、承認に出す命令の全文の `--origin` が本番のアプリの origin であることを見る。** `--origin` は、`delete`・`delete-new`・`diff` が読む公開の一覧の拠り所で、道具は形 (`http(s)://ホスト`) だけを見る (違う origin で回の spot が一覧に無ければ、`delete`・`delete-new` は止まる)。

### DB に流す命令 (段 5。この形だけで流す)

```bash
mysql --default-character-set=utf8mb4 --skip-reconnect <接続の引数> <database> < <回>.verify.sql    # 流す前の数
mysql --default-character-set=utf8mb4 --skip-reconnect <接続の引数> <database> < <回>.forward.sql   # 終了コードを見る
echo "exit=$?"
mysql --default-character-set=utf8mb4 --skip-reconnect <接続の引数> <database> < <回>.verify.sql    # 流した後の数
```

- **標準入力で渡す。`--force`・`source`・対話の形 (`mysql>` に貼る) を使わない。** 終了コードを見る。0 でなければ `verify.sql` を流し、「流す前の見込み」のまま (何も確定していない) か、「流した後の見込み」か (確定した直後に接続が切れた形) を見て、数を PM と MO に知らせる。どちらでもない数なら、続けて何も流さずに PM と MO に返す。
- SQL は、照らしが合わなければ、流し方によらずサーバーの側で `ROLLBACK` を選び、その後に誤り (`ERROR 1146 … n24_check_failed_rolled_back_fwd`) を出す。選んだ確定の後には条件なしの `ROLLBACK` を置くので、`PREPARE` が通らないとき (prepared statement の上限など) も、開いたままの transaction は取り消され、続く `autocommit = 1` で確定しない。`--force`・`source` (対話の形を含む) と `PREPARE` が通らない形でも、何も確定しないことを手元で試した (下の「手元の試し」)。それでも上の形に固定する (誤りで止まり、終了コードで分かる形がいちばん読みやすい)。
- 書く文はどれも、この流しの接続が頭で立てた印 (`@n24_run = 1`) の行にだけ当たる。途中で接続が切れて CLI が繋ぎ直しても、新しい接続では印が無いので、続きの文は何も書かない (`--skip-reconnect` で繋ぎ直しもさせない)。印は、自動の確定を止める設定 (`autocommit = 0`) と、字の読み (`sql_mode`・`collation_connection`)・時刻 (`time_zone`) の設定と同じ 1 つの文で立てる。印を立てる文そのものが新しい接続で流し直されても、書く文が 1 文ずつ確定することはなく、`updated_at` の時刻も同じになる (印のある接続は、必ず transaction と設定を持つ)。結合テストで、照らしが合わないときはどの文の所で繋ぎ直しても何も変わらないこと、正しい前提ではどこで繋ぎ直しても「何も変わらない」か「全部替わる」のどちらかで、接続の既定の時刻帯が UTC でなくても `updated_at` が UTC であることを留めた。

### 止まったとき・数が合わないとき

| 形 | 手 |
|---|---|
| 段 5 の前向きが止まった (終了コード 0 でない) | 何も変わっていない (`verify.sql` が流す前の見込みのまま)。`diff --batch <回> --origin <origin>` で回の spot を見分ける: `old` (流す前のまま)、`other` (投稿者が画像を替えた spot)、`missing` (消された spot)。`other`・`missing` の spot を除いた並び (`batches/<回>.diff.old.txt`) で `plan --batch <回>-b --spots-file <その並び> --redo` を作り、`sql` から段 5 をやり直す (MO の承認を取り直す)。`other`・`missing` の spot は、PM と MO に返す (その spot の画像の扱いは別に決める) |
| 段 5 の逆向きが止まった | 同じく何も変わっていない。`diff` で、前向きの後のまま (`new`) の spot だけの並び (`diff.new.txt`) で回を作り、その回の `reverse.sql` を流す。`other` の spot は PM と MO に返す |
| 段 8 の前に、古い URL を指す画像が 0 でない (`delete` が止まる) | 消さない。`diff` で見分ける: 前向きの後に、開いたままの編集の画面が古い並びで保存した spot は `old` になる。その spot だけの回 (`diff.old.txt`、`--redo`) を作り、前向きの SQL を流し直してから (MO の承認)、段 8 に戻る。回の外の spot が古い URL を指す形 (`oldRefs` が回の spot の数より多い) は、PM と MO に返す |
| 段 8 の後に、古い URL を指す画像が出てきた | 古い object はもう無いので、その spot の画像は出ない。`diff` で見分け、その spot だけの回で前向きの SQL を流す (新しい object はある)。急ぐなら、先に `restore-old` で古い object を上げ直す |
| 照らしの SQL の `old_in_history_all` が `old_in_history` より多い | 回の外の spot の履歴の写しに、回の古い URL がある (替えない)。数を PM に返す |
| `upload` で「違う中身の object が既にある」 | 上書きしない。新しい object を消してから上げ直すなら `delete-new` (承認の後)。置き場の中身が欠けた形でも同じ |

### 戻す手 (どれも MO の承認の後。承認された並びの hash を `--confirm` で渡したときだけ動く)

- **`delete-new --batch <回> --origin <origin> --confirm <keys の new.confirm>`**: 回の新しい object を消す (段 3 の戻す手。段 5 の前、または逆向きの SQL の後)。公開の一覧に回の spot が全部あり (空の一覧・欠けた一覧・違う origin では止まる)、回の新しい URL を 1 つも指していないときだけ消す。消した後に読めないことを読む。
- **`restore-old --batch <回> --confirm <keys の old.confirm>`**: 消した古い object を、作業のフォルダの元 (`in/`。取り込んだときの sha256 と照らす) から同じ key・同じ型で上げ直す (段 8 の戻す手)。同じものがあれば上げない、違う中身があれば上書きしない。作業 PC の元が無いときは、NAS の写しから (platform と所有者の手)。続けて `reverse.sql` を流す。
- 承認の hash (`keys` の `confirm`) は、並びの種類 (`old`・`new`)・key の並びの sha256 (`keysSha256`)・台帳の sha256 (`manifestSha256`) から作る。並びか台帳が変われば値が変わり、道具は動かない。

## SQL の形

前向き (`<回>.forward.sql`)。値 (`<…>`) は道具が台帳から入れる (spot の id は UUID の形、URL は英数字と `.`・`_`・`-`・`:`・`/` だけの形を照らしてから入れる。逃がしの要る字を持つ値は止める)。

```sql
-- #24・#26 既にある画像の URL の替え (前向き)。回 <回>: spot <数>、画像 <数>
-- 作り直しの照らし: commit <頭 12 字>、810 枚が同じ。台帳の sha256 の頭 <12 字>。作った時刻 <時刻>
-- 流し方 (README の段 5 の命令の全文): 標準入力で渡す。--force・source・対話の形を使わない。終了コードを見る
SET NAMES utf8mb4 COLLATE utf8mb4_0900_bin;
START TRANSACTION;
SET SESSION sql_mode = 'ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION', time_zone = '+00:00', collation_connection = 'utf8mb4_0900_bin', autocommit = 0, @n24_run = 1, @n24_spots = 0, @n24_hist = 0, @n24_lock = NULL, @n24_ok = 0;
-- ↑ 印 (@n24_run) と、字の読み・時刻・自動の確定を止める設定を 1 つの文で。替えた行の数え
-- ここから spot ごと (試しの回は 5 回、残りの回は 474 回)
SELECT id FROM spots WHERE id = '<spot の id>' FOR UPDATE INTO @n24_lock;   -- 行の鍵 (行を返さない)
-- (L) 前からある履歴の写しの中の古い URL を、並びの位置のまま新しい URL に。画像 1 枚につき、位置 0〜9 の 10 文
UPDATE spot_history SET snapshot = JSON_SET(snapshot, '$.images[<位置>]', '<新しい URL>')
  WHERE spot_id = '<spot の id>' AND @n24_run = 1 AND JSON_EXTRACT(snapshot, '$.images[<位置>]') = CAST('"<古い URL>"' AS JSON);
-- 変える前の行を履歴に書く (DatabaseSchema.md の「手で変えるとき」と同じ形。この行は古い URL を持つ。変えた記録)
INSERT INTO spot_history (id, spot_id, snapshot, operation)
  SELECT UUID(), id, JSON_OBJECT('id', id, 'title', title, 'description', description, 'rating', rating,
    'best_time', best_time, 'lat', lat, 'lng', lng, 'audience_attributes', audience_attributes,
    'car_accessibility', car_accessibility, 'images', images,
    'created_at', DATE_FORMAT(created_at, '%Y-%m-%dT%H:%i:%s.%f+00:00'),
    'updated_at', DATE_FORMAT(updated_at, '%Y-%m-%dT%H:%i:%s.%f+00:00')), 'UPDATE'
  FROM spots WHERE id = '<spot の id>' AND images = CAST('<古い並び (JSON の配列)>' AS JSON) AND @n24_run = 1;
SET @n24_hist = @n24_hist + ROW_COUNT();
-- (H) 並びを新しい URL に替え、updated_at を上げる
UPDATE spots SET images = CAST('<新しい並び>' AS JSON), updated_at = CURRENT_TIMESTAMP(6)
  WHERE id = '<spot の id>' AND images = CAST('<古い並び>' AS JSON) AND @n24_run = 1;
SET @n24_spots = @n24_spots + ROW_COUNT();
-- spot ごとはここまで
-- 照らし: 合えば COMMIT、合わなければ ROLLBACK (サーバーの側で選ぶ)
SET @n24_ok = IF(
  @n24_run = 1
  AND @n24_spots = <spot の数> AND @n24_hist = <spot の数>
  AND (回の spot の行の数) = <spot の数>
  AND (回の spot の画像の数の和) = <画像の数>
  AND (回の spot の画像のうち、新しい URL の数) = <画像の数>
  AND (spots の全部の行の画像のうち、古い URL の数) = 0
  AND (回の spot の履歴の写しの中の、古い URL の数) = <画像の数>,
  1, 0);
SET @n24_end = IF(@n24_ok = 1, 'COMMIT', 'ROLLBACK');
PREPARE n24_end FROM @n24_end;
EXECUTE n24_end;
DEALLOCATE PREPARE n24_end;
-- 確定の後なら何もしない。PREPARE が通らなかったときは取り消す (次の autocommit = 1 を確定にしない)
ROLLBACK;
SET SESSION autocommit = 1;
-- 合わなかったときは、取り消した後に誤りを出して止める (無い表を読む)
SET @n24_fail = IF(@n24_ok = 1, 'DO 0', 'SELECT 1 FROM n24_check_failed_rolled_back_fwd');
PREPARE n24_fail FROM @n24_fail;
EXECUTE n24_fail;
DEALLOCATE PREPARE n24_fail;
```

- 「今の並びが台帳の古い並びと同じ」の行だけに当たる。流す前に投稿者が画像を替えた spot がある・同じ回を 2 度流す・回の外の spot が古い URL を指す、のどれでも、照らしが合わずに全体が取り消される。
- 履歴の写しを字に戻して読み直すと、17 桁の小数 (緯度・経度) が 1 ulp ずれることがある (DatabaseSchema.md の「JSON の中の小数」)。なので字の置き換えはせず、位置ごとに `JSON_SET` で替える。位置 10 以上に古い URL が残れば、最後の照らし (履歴の中の古い URL の数) で取り消される。替えるのは回の spot の履歴だけ (回の外の spot の写しにある古い URL は `old_in_history_all` に出る)。
- 何も書き残さない (`schema_migrations` にも触れない)。流しても何も出さない (誤りのときの誤りの字だけ)。
- 逆向き (`<回>.reverse.sql`) は、古い URL と新しい URL を入れ替えた同じ形 (読む無い表の名は `n24_check_failed_rolled_back_rev`)。

## 照らしの SQL (`<回>.verify.sql`。読むだけ。数だけを出す)

| 名 | 数えるもの | 流す前の見込み | 前向きの後の見込み |
|---|---|---|---|
| `batch_spots` | 回の spot の行 | spot の数 | spot の数 |
| `batch_images_total` | 回の spot の画像の数の和 | 画像の数 | 画像の数 |
| `batch_images_new` | 回の spot の画像のうち、新しい URL | 0 | 画像の数 |
| `batch_images_old` | 回の spot の画像のうち、古い URL | 画像の数 | 0 |
| `old_in_spots` | spots の全部の行の画像のうち、回の古い URL | 画像の数 | 0 |
| `old_in_history` | 回の spot の履歴の写しの中の、回の古い URL | (本番の履歴による) | 画像の数 (この回で書いた変える前の行の分) |
| `new_in_history` | 回の spot の履歴の写しの中の、回の新しい URL | 0 | 流す前の `old_in_history` |
| `old_in_history_all` | 履歴の全部の行の中の、回の古い URL | `old_in_history` と同じ (多ければ PM に返す) | 画像の数 (同じく) |
| `new_in_history_all` | 履歴の全部の行の中の、回の新しい URL | 0 | `new_in_history` と同じ |
| `all_images_total` | spots の全部の画像の数 | 810 (その日の数) | 同じ |
| `all_images_not_new_form` | spots の全部の画像のうち、新しい形 (`<13 桁>-<UUID>.jpg`) でないもの | (その日の数) | 残りの回の後は 0 |

`sql` が、回ごとの見込みを `<回>.summary.json` に書く。`old_in_history_all` が `old_in_history` より多いときは、回の外の spot の履歴の写しに回の古い URL がある (替えない)。数を PM に返す (止める理由にはしない。段 8 で古い object を消すと、その写しの URL は読めなくなる)。

## 鍵 (MO の決め C)

- R2 に書くのは、この仕事だけの期限つきの鍵 (アプリのバケットだけ、Object Read & Write)。作るのは所有者 (区分 3)。作業 PC の金庫に置き、道具には環境変数で渡す (AI は値を見ない)。終わったら消す。
- 名: `N24_R2_ACCOUNT_ID`・`N24_R2_ACCESS_KEY_ID`・`N24_R2_SECRET_ACCESS_KEY`・`N24_R2_BUCKET` (アプリの鍵の名 `R2_*` と分ける)。手元の試しは `N24_R2_ACCOUNT_ID` の代わりに `N24_R2_ENDPOINT` で偽物に向ける。**両方あれば止まる** (どちらを向くかを黙って決めない)。足りないときは、名だけを出して止まる (どちらも値は出さない)。
- **値の形も照らす** (R2 の決まり): アカウントの ID と鍵の ID は小文字の 16 進 32 桁、秘密は小文字の 16 進 64 桁、bucket は小文字・数字・`-` の 3〜63 字 (頭と末尾は小文字か数字)、手元の口は `http(s)://ホスト[:口]`。形が違えば (前後の空白・改行・引用符・大文字・桁の違い)、その名と形だけを出して、置き場に何も送らずに止まる。金庫の値を貼り付けたときの余計な字を、鍵を初めて使う回で止めるため (値に余計な字があると、置き場が返す字と 1 字ずれて、誤りの字から外れない)。
- 道具の出力・誤りの字・記録 (`state/*.jsonl`)・`status` に、この 4 つ (と `N24_R2_ENDPOINT`) の値を出さない。誤りの字は、これらの値 (前後の空白・改行・引用符を落とした形と、大文字・小文字の違う形も)・URL・ホストの名の形を外してから出す (置き場が誤りの文言に要求の頭や鍵の ID を返しても外れる)。**外せるのは、値がまるごとの字で入っているときだけ**: 一部だけ返す形・途中で割った形・base64 などに変えた形と、3 字より短い値は外れない (例: 公開の一覧が JSON でない本文を返したときの Node の誤りの字は本文の頭 10 字ほどを含み、値の一部が残りうる)。なので、誤りの字は公開の場に貼らない。
- 上げるときは、こちらで計算した Content-MD5 を付け、置き場の ETag と照らす。記録には宛先の印 (口の種類・口・バケットの sha256 の頭 8 字。platform の線にそろえる) を残す。

## 作業のフォルダに足すもの

| 所 | 中身 |
|---|---|
| `state/compare.json` | 作り直しの照らしの結果 (commit、数、記録の hash、台帳の hash) |
| `batches/index.txt`・`batches/<回>.json` | 回の spot の id と番号 |
| `batches/<回>.old-keys.txt`・`<回>.new-keys.txt` | 回の古い key・新しい key の並び (`keys` が書く。key の小さい順、1 行に 1 つ。承認の hash (`keysSha256`・`confirm`) はこの並びから取る) |
| `batches/<回>.old-keys.detail.tsv`・`<回>.new-keys.detail.tsv` | key ごとの大きさと sha256 (`keys` が書く。1 行に `key<TAB>大きさ (バイト)<TAB>sha256 (16 進 64 桁)`、key の小さい順で上の並びと同じ順。古い object は取り込んだときのバイト (`state/fetch.jsonl`)、新しい object は出力 (`state/process.jsonl`) の値。NAS の照らしを 1 本ずつにする。`keys` は、このファイルの sha256 も `detailSha256` として出す。書く前に、元の画像 (`in/`) と出力 (`out/`) のファイルそのものの大きさと sha256 を記録と照らし、違う枚・記録の欠けた枚があれば (数だけを出して) どのファイルも書かずに止まる。止まっても、前に流した `keys` のファイルは残るので、**platform に渡す前に `keys` の終了の値が 0 であることを見る**) |
| `batches/<回>.diff.<new・old・other・missing>.txt` | `diff` が見分けた spot の id の並び (やり直しの回に使う) |
| `state/upload.jsonl`・`delete.jsonl`・`restore-old.jsonl`・`delete-new.jsonl` (と `*-error`) | 上げた・消した記録 (宛先の印つき) |

## 手元の試し

- `src/__tests__/infrastructure/dbImagesTool.test.ts`: SQL の値の照らしと形 (条件なしの COMMIT が無い、行を返さない、`@n24_run` の印)、回、作り直しの照らし、承認の hash、公開の一覧の見分け、誤りの字 (鍵の秘密・鍵の ID・アカウントの ID・bucket の値も外す。前後に余計な字が付いた形・大文字の形も。本物に似た形の作り物の値で)、本番の口の形の向き先の行と宛先の印 (8 字、作り方)、鍵の環境変数の値の形の照らし、detail の値の形の照らし。`apply.mjs` を手元の偽物 (S3 の口・公開の GET・公開の一覧) に向けて走らせる流れ: 照らしの前は門で止まる、毎回置き場を読む (記録を消しても・宛先を替えても正しく扱う)、口が 2 つなら止まる、上書きしない・上げた後の読み直し、公開の URL の照らし、見分け、消す前の公開の一覧 (空の一覧でも止まる) と新しい object の中身の読み、消しても残るものの数え (消した直後に無くても、最後の読みで有れば終了 3)、`restore-old` (取り込んだときの型で戻す)・`delete-new` (回の spot が一覧に全部あるときだけ)、台帳の変わり・key の重なりで止まる、spot を選んだ回、鍵が足りない・口が 2 つ・値の形が違うときは名だけを出して止まる (動いている偽物への要求 0)、成功の道と失敗の道 (上げる・消す・上げ直す・新しい object を消す) を作り物の値で流して、置き場が誤りの文言に要求の頭・鍵の ID・秘密・bucket を返しても、出力・`state/` と `batches/` の全部のファイル・`status`・本文を含む一番上の誤りに値を出さない、`keys` の detail (形・順・値の出どころ・hash、承認の hash は key だけの並びのまま、記録の欠けや、元の画像・出力のファイルが記録と違えば止まる)、誤りの字に口のホストを出さない。
- `src/__tests__/integration/mysql/imagesSql.test.ts` (TEST_DB_* があるとき): 前向き、止まる形 4 つ (投稿者の直し・2 度目・位置 10 以上・回の外の spot が古い URL を指す)、続きを流す形 (`--force`・`source`) と繋ぎ直した形 (照らしが合わないとき、前向き・逆向きとも、どの文の所で繋ぎ直しても) でも変わらない、正しい前提ではどこで繋ぎ直しても「変わらない」か「全部替わる」のどちらか (時刻は UTC)、`PREPARE` が通らない形で続きを流しても確定しない (正しい前提でも合わない前提でも、前向き・逆向きとも)、出力に行が出ない、回の外の履歴は替えない、逆向き、照らしの数。
- 2026-12-24 に、手元の使い捨ての MySQL 8.4.13 に本番の公開の一覧の 679 spot (画像 810) と作り物の履歴を入れ、作った SQL を `mysql` の CLI で、標準入力・`--force`・`-e "source …"`・対話の `mysql>` の `source` (pty) の形で流した。サーバーの `max_prepared_stmt_count` を 0 にした形でも流した (PR の本文)。
