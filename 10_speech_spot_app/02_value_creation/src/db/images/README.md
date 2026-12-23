# 既にある画像を本番に替える道具 (#24・#26 の段 4〜6)

既に上がっている画像 810 枚を、描き直してぼかした出力 (PR-A の道具 `tools/existing-images/` で作ったもの) に替える。計画は #24 の 7999407205・7999410658、MO の決めは #24 の 7999729357 (C・H・J・K・L)、MO の抜き取りは #24 の 8004915293。

- **本番に書く段 (4〜6) は、どれも、その前に MO の承認を得る。** この道具は、承認の前には本番に何も書かない (`plan`・`sql`・`keys`・`compare` は作業 PC の上のファイルだけを読み書きする)。
- 本番の DB は、この道具からは書かない。道具が SQL のファイルを作り、platform の PM が本番の DB に流す。
- 公開の場 (Issue・PR) に書いてよいのは、数と hash だけ。URL・key・spot の id は、作業のフォルダと、作った SQL のファイルの中だけにある。SQL のファイルを platform に渡す道は、公開の場を通さない (渡した後に sha256 で照らす)。

## 手順 (誰が・どの順で・戻す手)

道具は `node db/images/apply.mjs <命令> --work <作り直しのフォルダ>` (アプリのフォルダで)。

| # | すること | 誰が | 本番に書くか | 戻す手 |
|---|---|---|---|---|
| 0 | **作り直しの照らし**: PR-A を merge した commit の道具で 810 枚を別のフォルダに一から作り直し (`tools/existing-images/run.mjs process`)、`compare --reviewed <レビューした出力のフォルダ> --commit <その commit>` で、レビューした出力とバイトまで同じ・key と下見の箱が同じ・記録の版がその commit で差なし、を照らす。以後の命令は、この照らしと、照らしの後に記録・出力・箱が変わっていないことを門にする | AI (作業 PC) | 書かない | — |
| 1 | **回を決める**: `plan --batch trial --max-images 10` (試しの回)、`plan --batch rest --rest` (残りの回)。同じ spot を 2 つの回に入れない | AI | 書かない | — |
| 2 | **SQL を作る**: `sql --batch <回> --out-dir <dir>` で、前向き (`<回>.forward.sql`)・逆向き (`<回>.reverse.sql`)・照らし (`<回>.verify.sql`) を作る。出すのは数と sha256 だけ | AI | 書かない | — |
| | 以下を、試しの回、次に残りの回の順に行う。試しの回の 3〜8 が済んで、MO が残りの回を承認してから残りの回に進む | | | |
| 3 | **段 4 上げる**: `upload --batch <回>`。新しい key で R2 に足すだけ (どこからも指されないので、利用者には見えない)。先に読み、同じものがあれば上げない (続きから流せる)。違う中身があれば上書きしない。上げた後に読み直し、大きさと md5 を照らす | AI (鍵は C の仕事だけの鍵。下の「鍵」)。MO の承認の後 | R2 に足す | 新しい key を消す (誰からも指されていない) |
| 4 | **段 5 DB を替える**: (a) 流す直前に DB の dump を 1 本取る。(b) `verify.sql` を流し、流す前の数を見込み (下の表) と照らす。(c) `forward.sql` を流す (1 つの transaction。照らしが合わなければ止まって取り消される)。(d) `verify.sql` を流し、流した後の数を見込みと照らす。出すのは数だけ | platform の PM (ホストで、手動モード)。SQL の全文 (sha256) を MO が承認した後 | DB | 古い object を消す前: `reverse.sql` (同じ形で戻す)。DB が壊れたとき: (a) の dump から戻す (platform の手。MO の承認) |
| 5 | **翌朝の NAS の照らし**: `keys --batch <回>` が出す古い key の数・大きさの和・並びの sha256 を platform に渡し、NAS の写しにそれが全部あることと、新しい object を取ったことを照らしてもらう (MO の決め K) | AI と platform | 書かない | — |
| 6 | **段 6 古い object を消す** (区分 5): 直前に platform が `verify.sql` で `old_in_spots` が 0 であることを照らす。AI は `delete --batch <回> --confirm <古い key の並びの sha256>` の全文と、対象の数・sha256 を Issue に書き、所有者の承認を得て、手動モードで所有者が確認を押す。道具は、新しい object が全部あることを読んでから消し、消した後に古い object がどれも読めないことを読む。`--confirm` が承認された sha256 と違えば消さない | AI が流し、所有者が承認して確認を押す | R2 から消す | 古い object を、作業 PC の元 (`in/`) か NAS の写しから同じ key で上げ直してから、`reverse.sql` |
| 7 | **cache を消す**: 画像のホストの cache (最長 4 時間) を消す。アプリの画像の最適化の cache は、次の deploy で消える | platform | (cache) | — |
| 8 | **後の照らし**: 消した翌朝の NAS の回は「消えた」で 1 回知らせが出る (期待どおり)。1 週間後に `verify.sql` で `old_in_spots` が 0 のまま (開いたままの編集の画面が古い並びで保存すると戻りうるため) | platform と AI | 書かない | — |

- 試しの回 (2026-12-24 の計画): spot 5、画像 8。残りの回: spot 474、画像 802。

## SQL の形

前向き (`<回>.forward.sql`)。値 (`<…>`) は道具が台帳から入れる (spot の id は UUID の形、URL は英数字と `.`・`_`・`-`・`:`・`/` だけの形を照らしてから入れる。逃がしの要る字を持つ値は止める)。

```sql
-- #24・#26 既にある画像の URL の替え (前向き)。回 <回>: spot <数>、画像 <数>
-- 作り直しの照らし: commit <頭 12 字>、810 枚が同じ。作った時刻 <時刻>
SET SESSION sql_mode = 'ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION';
SET NAMES utf8mb4 COLLATE utf8mb4_0900_bin;
SET time_zone = '+00:00';
START TRANSACTION;
SET @n24_spots = 0, @n24_hist = 0;   -- この流しで替えた spots の行と、書いた履歴の行を数える
-- ここから spot ごと (試しの回は 5 回、残りの回は 474 回)
SELECT id FROM spots WHERE id = '<spot の id>' FOR UPDATE;
-- (L) 前からある履歴の写しの中の古い URL を、並びの位置のまま新しい URL に。画像 1 枚につき、位置 0〜9 の 10 文
UPDATE spot_history SET snapshot = JSON_SET(snapshot, '$.images[<位置>]', '<新しい URL>')
  WHERE spot_id = '<spot の id>' AND JSON_EXTRACT(snapshot, '$.images[<位置>]') = CAST('"<古い URL>"' AS JSON);
-- 変える前の行を履歴に書く (DatabaseSchema.md の「手で変えるとき」と同じ形。この行は古い URL を持つ。変えた記録)
INSERT INTO spot_history (id, spot_id, snapshot, operation)
  SELECT UUID(), id, JSON_OBJECT('id', id, 'title', title, 'description', description, 'rating', rating,
    'best_time', best_time, 'lat', lat, 'lng', lng, 'audience_attributes', audience_attributes,
    'car_accessibility', car_accessibility, 'images', images,
    'created_at', DATE_FORMAT(created_at, '%Y-%m-%dT%H:%i:%s.%f+00:00'),
    'updated_at', DATE_FORMAT(updated_at, '%Y-%m-%dT%H:%i:%s.%f+00:00')), 'UPDATE'
  FROM spots WHERE id = '<spot の id>' AND images = CAST('<古い並び (JSON の配列)>' AS JSON);
SET @n24_hist = @n24_hist + ROW_COUNT();
-- (H) 並びを新しい URL に替え、updated_at を上げる
UPDATE spots SET images = CAST('<新しい並び>' AS JSON), updated_at = CURRENT_TIMESTAMP(6)
  WHERE id = '<spot の id>' AND images = CAST('<古い並び>' AS JSON);
SET @n24_spots = @n24_spots + ROW_COUNT();
-- spot ごとはここまで
-- 照らし (合わなければ NOT NULL の列に NULL を入れて止める。mysql の CLI は誤りで止まり、transaction は取り消される)
INSERT INTO schema_migrations (version) VALUES (IF(
  @n24_spots = <spot の数> AND @n24_hist = <spot の数>
  AND (回の spot の行の数) = <spot の数>
  AND (回の spot の画像の数の和) = <画像の数>
  AND (回の spot の画像のうち、新しい URL の数) = <画像の数>
  AND (spots の全部の行の画像のうち、古い URL の数) = 0
  AND (回の spot の履歴の写しの中の、古い URL の数) = <画像の数>,
  'n24-<回>-fwd', NULL));
DELETE FROM schema_migrations WHERE version = 'n24-<回>-fwd';
COMMIT;
```

- 「今の並びが台帳の古い並びと同じ」の行だけに当たる。流す前に投稿者が画像を替えた spot があれば、その spot は当たらず、照らしの数が合わずに全体が止まって取り消される (直して作り直す)。同じ回を 2 度流しても、2 度目は替えた行が 0 (`@n24_spots`) なので止まる。
- 履歴の写しを字に戻して読み直すと、17 桁の小数 (緯度・経度) が 1 ulp ずれることがある (DatabaseSchema.md の「JSON の中の小数」)。なので字の置き換えはせず、位置ごとに `JSON_SET` で替える。位置 10 以上に古い URL が残れば、最後の照らし (履歴の中の古い URL の数) で止まる。
- 照らしで入れた行は、同じ transaction の中で消す (`schema_migrations` に残らない)。
- 逆向き (`<回>.reverse.sql`) は、古い URL と新しい URL を入れ替えた同じ形 (照らしの名は `n24-<回>-rev`)。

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
| `all_images_total` | spots の全部の画像の数 | 810 (その日の数) | 同じ |
| `all_images_not_new_form` | spots の全部の画像のうち、新しい形 (`<13 桁>-<UUID>.jpg`) でないもの | (その日の数) | 残りの回の後は 0 |

`sql` が、回ごとの見込みを `<回>.summary.json` に書く。

## 鍵 (MO の決め C)

- R2 に書くのは、この仕事だけの期限つきの鍵 (アプリのバケットだけ、Object Read & Write)。作るのは所有者 (区分 3)。作業 PC の金庫に置き、道具には環境変数で渡す (AI は値を見ない)。終わったら消す。
- 名: `N24_R2_ACCOUNT_ID`・`N24_R2_ACCESS_KEY_ID`・`N24_R2_SECRET_ACCESS_KEY`・`N24_R2_BUCKET` (アプリの鍵の名 `R2_*` と分ける。手元の試しは `N24_R2_ENDPOINT` で偽物に向ける)。足りないときは、名だけを出して止まる。
- 上げるときは、こちらで計算した Content-MD5 を付け、置き場の ETag と照らす。

## 作業のフォルダに足すもの

| 所 | 中身 |
|---|---|
| `state/compare.json` | 作り直しの照らしの結果 (commit、数、記録の hash) |
| `batches/index.txt`・`batches/<回>.json` | 回の spot の id と番号 |
| `batches/<回>.old-keys.txt` | 回の古い key の並び (`keys` が書く。NAS の照らしと消す承認に使う) |
| `state/upload.jsonl`・`state/delete.jsonl` (と `*-error`) | 上げた・消した記録 |

## 手元の試し

- `src/__tests__/infrastructure/dbImagesTool.test.ts`: SQL の値の照らしと形、回、作り直しの照らし、`apply.mjs` を手元の偽物の S3 に向けて走らせる流れ (照らしの前は門で止まる、上げる・続きから・上書きしない、消すのは承認の hash が合うときだけ、新しい object が無ければ消さない)。
- `src/__tests__/integration/mysql/imagesSql.test.ts` (TEST_DB_* があるとき): 前向き・止まる形 3 つ・逆向き・照らしの数。
- 2026-12-24 に、手元の使い捨ての MySQL 8.4.13 に本番の公開の一覧の 679 spot (画像 810) と作り物の履歴を入れ、作った SQL を `mysql` の CLI で流した (PR の本文)。
