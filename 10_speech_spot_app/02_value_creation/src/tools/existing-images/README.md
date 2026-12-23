# 既にある画像を描き直す道具 (#24・#26)

既に上がっている画像 (#25・#23 より前の上げ方のもの) を、新しく上がる画像と同じに描き直す道具。計画は #24 の 7999407205・7999410658、承認は 7999729357。

- 描き直し (メタ情報を落とす・向きを当てる・長辺 1920px まで・品質 0.8 の JPEG・元によらない乱数の名) と、顔のぼかし (YuNet・閾値 0.5・箱を広げて P7) を、**投稿の画面と同じ関数**で行う:
  `src/lib/imageCompression.ts` の `compressImage` と、`src/lib/faceBlur/pipeline.ts` の `blurFacesInPixels` (Worker と同じ関数)。
- 走らせる所は、作業 PC の headless の Edge (使い捨ての profile、名前の解決は 127.0.0.1 だけ)。アプリの TS は、Node の組み込みの型の取り除き (`node:module` の `stripTypeScriptTypes`) で ES module にして、手元の server (127.0.0.1) から頁に配る。onnxruntime-web とモデルは、アプリの `node_modules` と `public/` のものをそのまま配る。**新しい依存は無い** (Node の組み込みだけ)。
- この道具は**本番に書かない** (段 0〜3)。読むのは公開の一覧 (`/api/spots`) と公開の画像の URL (GET) だけ。本番の R2 と DB に書く道具 (段 4〜6) は別 (`src/db/images/`。宣言の区画)。

## 作業のフォルダ

`--work <フォルダ>` に、台帳・記録・画像を置く。repo の外に置く (人の写る画像と、spot の id と画像の対応を含む。公開の場に出さない)。

| 所 | 中身 |
|---|---|
| `spots.json` | 公開の一覧 (`list` が 1 回 GET したもの) |
| `manifest.jsonl` | 台帳 (1 枚に 1 行: 番号 `n`、spot の id、並びの位置、古い URL と key、拡張子) |
| `in/<n>.<拡張子>` | 取り込んだ元の画像 (**信頼しないデータ**。頁にバイトのまま渡すだけで、道具は中身を走らせない) |
| `out/<n>.jpg` | 描き直した出力 |
| `state/<段>.jsonl` | 段ごとの記録 (足すだけ)。`fetch`・`process`・`keys` (新しい key。1 回だけ決める)・`*-error` |
| `review/boxes/<n>.json` | 下見の箱 (下の「下見」) |
| `review/index.html` | MO の抜き取りの頁 (`sample` が作る。手元のファイルを開くだけ) |
| `check.json`・`parity.json` | 数え (`check`)、投稿の画面との比べ (`parity`) |
| `edge-profiles/` | Edge の使い捨ての profile (起こすたびに 1 つ。道具は消さない。後でまとめて消す) |

## 命令 (アプリのフォルダで)

```bash
T="node tools/existing-images/run.mjs"
$T list     --work W --origin <アプリの origin>   # 公開の一覧を 1 回 GET して spots.json に置く
$T manifest --work W                              # 台帳を作る (既にあれば、同じかを照らすだけ)
$T fetch    --work W [--only 1,5,9-12] [--concurrency 4]   # 段 1: 元の画像を公開の URL から GET
$T process  --work W [--only ...]                 # 段 2・3: 描き直してぼかす (下見の箱があれば、それも当てる)
$T check    --work W                              # 出力の数え (メタ情報の区画、新しい key、下見の箱と出力の食い違い、コードの版)
$T serve    --work W [--port 8924]                # 下見の絵の server (止めるまで動く)
$T view     --n <番号> --out <ファイル> [--rect x,y,w,h] [--outW 1200] [--boxes] [--src in] [--port 8924]
$T sample   --work W [--count 40]                 # MO の抜き取りの頁 (無作為の枚数 + 決めかねた画像)
$T parity   --work W --app <手元のアプリの origin> --only <番号の並び>   # 投稿の画面の出力と比べる
$T status   --work W                              # 段ごとの数と、今も失敗している枚数
$T selftest --work W                              # 頁の側の自己の試し (作り物の画像。W は Edge の profile の置き場だけに使う)
```

- どの段も、済んだ行を記録で知って飛ばす。途中で止まっても、同じ命令で続きから流せる (`fetch` は取ったファイルの sha256、`process` は出力の sha256 と当てた箱が記録と同じなら飛ばす)。
- `check` は、今の下見の箱が、出力を作った記録の範囲と違う画像 (箱を足すか直して `process` を流していない、または流したが失敗した) を数え、1 枚でもあれば終了 3 にする。箱のファイルの中の `n` がファイルの番号と違うときも終了 3。
- `process` の記録には、出力を作ったコードの版を残す: アプリの repo の commit、作業ツリーの差の有無 (`src/lib`・道具・モデルの道で)、出力を決めるファイル (描き直しとぼかしの TS、頁、server、モデル、onnxruntime-web の束ねと wasm) の中身の hash。`check` は版ごとの枚数を出す (前の版の記録は `withoutVersion` に数える)。
- 新しい key は `spots/<処理の時刻>-<compressImage が付けた乱数の名>` (新しく上がる画像と同じ形)。初めて描き直したときに 1 回だけ決め、描き直し直しても変えない。
- `process` は、出力にメタ情報の区画 (EXIF・XMP の APP1、IPTC の APP13、注記、ほかの APP) があれば、その画像を失敗にする。許すのは JFIF の APP0 と、色の表し方 (sRGB の ICC) の APP2 だけ (Chromium の Canvas の JPEG が付けるもの。新しく上がる画像も同じ)。

## 扱えない形

- HEIC・HEIF は扱えない。頁が `compressImage` に渡す名 (`in-<n>`) と型 (JPEG・PNG・WebP・GIF のほかは `application/octet-stream`) では、`compressImage` の HEIC の道 (heic-convert) に入らず、Edge が読めなければ失敗として記録に出る (出力は作らない)。2026-12-24 の 810 枚は、頭のバイトで JPEG 746・PNG 64 で、当たらない。#123 で別の object を扱うときは、先に形を数える。
- SVG と画像でないファイルも失敗として記録に出る。

## 下見 (AI) と手で足す範囲

自動のぼかしの後、出力を見て、残った顔と読めるナンバーに箱を付ける (MO の決め F・E。#24 の 7999729357)。手順の正本は #24 のコメント (下見の手順)。

`review/boxes/<n>.json` の形 (座標は出力 (描き直した後) の画素。`[x0, y0, x1, y1]`、x1・y1 は端を含まない):

```json
{ "n": 12, "faces": [{ "b": [x0, y0, x1, y1], "kind": "real" }], "crowds": [{ "b": [x0, y0, x1, y1] }],
  "plates": [{ "b": [x0, y0, x1, y1] }], "doubt": false, "note": "" }
```

- `faces` は楕円、`plates` と `crowds` は角丸で、`applyP7` を当てる (PR-3 の手でぼかすモードと同じ関数と形)。自動のぼかしの後に当て、元の画像から描き直し直す (出力にぼかしを重ねない)。
- `doubt: true` の画像は、MO の抜き取りの頁に載る。
