# Test Strategy

## 1. 目的

本ドキュメントは、Speech Spot アプリケーションにおけるテスト戦略を定義する。
DDD（ドメイン駆動設計）アーキテクチャ（[ADR-001](./adr/ADR-001_DDD_Architecture.md)）のもと、プロダクトの振る舞いと設計品質の両方を担保するテスト体系を構築する。

## 2. テスト方針

### 2.1. 2層テストアーキテクチャ

テストを**振る舞いテスト**と**構造テストの**2層に分離し、リファクタリング耐性と設計品質の両方を担保する。

| 層 | 目的 | リファクタリング時 | テスト対象 |
|:---|:---|:---|:---|
| **振る舞いテスト** | 仕様通りに動作することを保証 | **変更しない** | ユースケースの入力→出力 |
| **構造テスト** | DDDの設計品質を保証 | DDD実装後に**新規追加** | Value Object, Entity, Domain Rule |

**原則：** 振る舞いテストは「何をするか（What）」を検証し、構造テストは「どう実現するか（How）」を検証する。

### 2.2. テストフレームワーク

- **Vitest** を採用する。ESMネイティブ対応、TypeScriptとの親和性、Next.js環境との互換性による。
- テストファイルの配置: `src/__tests__/` 配下に層別ディレクトリを設ける。

### 2.3. テストファイル配置規約

```
src/
├── __tests__/
│   ├── behavior/                    # 振る舞いテスト
│   │   ├── spot/
│   │   │   ├── createSpot.test.ts
│   │   │   ├── updateSpot.test.ts
│   │   │   ├── deleteSpot.test.ts
│   │   │   ├── getUploadUrls.test.ts
│   │   │   ├── listMapSpots.test.ts
│   │   │   ├── compressImage.test.ts
│   │   │   ├── faceBlur.test.ts
│   │   │   ├── faceBlurDetect.test.ts
│   │   │   ├── faceBlurP7.test.ts
│   │   │   ├── faceBlurPipeline.test.ts
│   │   │   ├── imageIntake.test.ts
│   │   │   ├── imageIntakeManual.test.ts
│   │   │   ├── lightboxBackground.test.ts
│   │   │   ├── manualBlur.test.ts
│   │   │   ├── spotFormClose.test.ts
│   │   │   ├── createSpotHint.test.ts
│   │   │   ├── spotDetailLayout.test.ts
│   │   │   ├── spotListLoader.test.ts
│   │   │   ├── imageRejection.test.ts
│   │   │   └── spotShare.test.ts
│   │   ├── images/                  # 画像の掃除の規則と流れ（#123）
│   │   │   ├── imageSweepPlan.test.ts
│   │   │   └── sweepImages.test.ts
│   │   ├── api/
│   │   │   ├── getSpotsApi.test.ts
│   │   │   ├── apiKeyManagement.test.ts
│   │   │   ├── apiKeyAdmin.test.ts
│   │   │   ├── health.test.ts
│   │   │   └── imageSweepRoute.test.ts
│   │   ├── config/
│   │   │   ├── nextConfig.test.ts
│   │   │   └── pnpmWorkspace.test.ts
│   │   ├── analytics/
│   │   │   └── googleAnalytics.test.ts
│   │   └── observability/
│   │       └── unexpectedErrors.test.ts
│   ├── domain/                      # 構造テスト（Domain層）
│   │   └── models/
│   │       ├── Rating.test.ts
│   │       ├── Location.test.ts
│   │       ├── CarAccessibility.test.ts
│   │       ├── BestTime.test.ts
│   │       ├── AudienceAttributes.test.ts
│   │       ├── Spot.test.ts
│   │       ├── ImagePublicUrl.test.ts
│   │       └── ApiKeyValue.test.ts
│   ├── infrastructure/              # インフラのテスト（DBの pool・取り出し口・時刻の形・外部APIのリポジトリの誤り）
│   │   ├── apiRepositories.test.ts
│   │   ├── convertTools.test.ts
│   │   ├── dbImagesTool.test.ts
│   │   ├── dbPool.test.ts
│   │   ├── existingImagesTool.test.ts
│   │   ├── repositoriesEntry.test.ts
│   │   └── timestamps.test.ts
│   ├── observability/               # Sentry のテスト（init の options・送る数の抑え・起動・送る前の event。#88）
│   │   ├── sentryOptions.test.ts
│   │   ├── reportLimiter.test.ts
│   │   ├── sentryStart.test.ts
│   │   ├── sentryEvent.test.ts
│   │   ├── sentrySpans.test.ts
│   │   └── serverTiming.test.ts
│   ├── integration/                 # 結合テスト（TEST_DB_* があるときだけ。CIでは結合テストのステップで走る）
│   │   └── mysql/
│   │       ├── testDb.ts
│   │       ├── repositories.test.ts
│   │       ├── actions.test.ts
│   │       ├── imagesSql.test.ts
│   │       ├── rateLimit.test.ts
│   │       ├── imageReferences.test.ts
│   │       └── sentrySpans.test.ts
│   └── helpers/                     # テストヘルパー
│       ├── inMemoryRepositories.ts
│       ├── serverOnly.ts
│       ├── formDataHelper.ts
│       └── p7Reference.ts           # P7 の前の実装の写し（速くした実装と 1 画素ずつ突き合わせる。#23）
```

### 2.4. ファイル命名規則

- テストファイル: `[テスト対象名].test.ts`
- テストスイート名（`describe`）: テスト対象のクラス名またはユースケース名
- テスト名（`it`）: 仕様ID + 日本語の振る舞い記述（例: `it('UC-CS-01: 正しいパスコードと有効データでSpotが作成される')`）

## 3. テスト層の詳細

### 3.1. 振る舞いテスト（Behavior Tests）

#### 目的
仕様ドキュメント（Use Cases / Business Rules）に定義された振る舞いが正しく実装されていることを保証する。
内部構造のリファクタリング時に**テストケースを変更しない**ことで、安全ネットとして機能する。

#### カバレッジ目標

| 対象 | カバレッジ | 備考 |
|:---|:---|:---|
| UseCase 正常系 | **100%** | 全ユースケースの正常系シナリオを網羅 |
| UseCase 異常系 | **100%** | 全ユースケースの異常系シナリオを網羅 |
| Business Rule | **100%** | SpotValidation, Authentication, RateLimit の全ルール |

#### テスト対象ユースケース

| ID | ユースケース | テストファイル |
|:---|:---|:---|
| UC-CS | CreateSpot | `behavior/spot/createSpot.test.ts`、`behavior/spot/getUploadUrls.test.ts`（UC-CS-04） |
| R-SV-10 | 上げる画像の描き直し（ユースケースではない。ブラウザの部品 `src/lib/imageCompression.ts` の `compressImage`。#25）。どの画像もそのまま返さず、Canvas で描き直した JPEG を返すこと、元のバイトと元の名前が出力に届かないこと（名前は乱数）、縮め・白の下地・差し込み口（#23。heic-convert の道でも）の順と失敗、投稿の画面に出す決まった誤りの文言。Canvas の書き出しにメタ情報が無いことと向きは、ここでは確かめられない（手元の本物のブラウザで確かめた。PR の本文） | `behavior/spot/compressImage.test.ts` |
| R-SV-11 | 上げる画像の顔のぼかし（ユースケースではない。ブラウザの部品 `src/lib/faceBlur/`。#23）。P7 の値と塗り方（モデルに頼らない純な関数。範囲の外は変えない・芯はぼける・縁のなじませ・ぼけの広がりが σ・alpha は変えない）、YuNet の入力と出力の読み方・閾値・NMS・ぼかしの範囲の広げ、置いたモデル（自分の origin の下のパス・sha256・LICENSE・onnxruntime-web で読み込めて人の写らない画像から顔を出さない）、Worker が読む runtime の束ねが外の CDN を指さないこと、画面の側の手（Worker との受け渡し・1 枚ずつ・読み直し 1 回・読み込みは進みがある間は待ち、進みが 30 秒無いか全体で 10 分を超えたら誤り・1 枚のぼかしは 60 秒・ぼかせなかったときに描き戻さない・preload と release）、読み込みの進みを知らせる fetch（`fetchProgress.ts`）、投稿の画面が画像を受け取る流れ（`src/lib/imageIntake.ts`。中身の区切り: 位置の調整の往復では落とさない・閉じたら残りを処理せず結果を捨てる・閉じた後に Worker を作り直さない・読み込みを待つのをやめる・失敗の文言の枚数）。手でぼかす画面の中身（`src/lib/manualBlur/`。#23 の PR-3。示した所の扱い（触れたときの大きさと形・囲み・選ぶ・消す・戻す）、指の扱い（1 本の指だけを見る・少し動いた触れは触れる。`gesture.ts`）、頼みと答え（画像が見えてから 0.6 秒（示さずに付ける答えは 1.5 秒）より後に始まった押しの答えだけを受ける。二度押し・押しっぱなし・連打）、確定した所だけを元の大きさでぼかす beforeEncode・0 か所の確定（G2）・付けない・閉じたとき・当てる所の失敗の文言）と、流れが手でぼかす画面に回すもの（自動でぼかせなかった画像だけ。読めない画像・読み込みを待つ間の「やめる」（G1）・自動でぼかせた画像は回さない。自動のぼかしは画面の操作では飛ばせない。付ける順・何枚目かの数）。投稿の画面の組み立て（`src/lib/spotImageIntake.ts`。`FaceBlurError` だけを回す・G1 の決め・付けないと止めたときは文言を出さない）は、本物のつなぎのまま留める。速くした P7 が前の実装と 1 画素も違わないこと（前の実装の写し `helpers/p7Reference.ts` と突き合わせる）。Worker の中の手順（入力 → 推論 → 箱 → P7）は `pipeline.ts` の 1 つの関数で、前の Worker の手順と画素も箱も同じこと、既にある画像を描き直す道具（`tools/existing-images`。#24・#26）の頁も同じ関数と `compressImage` を呼ぶこと（`faceBlurPipeline.test.ts`）。投稿の画面の側の残り（`SpotFormSheet.tsx` の位置の調整の見分け、`newSession`、「やめる」の手）と、手でぼかす画面の部品（`ManualBlurEditor.tsx`。ボタンの置き方と押せない間、手でぼかす流れの間と後の覆い・投稿の画面を閉じないこと、小さな画面）は node のテストに入らないので、本物のブラウザで確かめた（PR #116 と PR #127 の本文）。Worker の中で本当にぼけること、外へ通信しないことは、ここでは確かめられない（手元の本物のブラウザで確かめた。PR の本文） | `behavior/spot/faceBlurP7.test.ts`、`behavior/spot/faceBlurDetect.test.ts`、`behavior/spot/faceBlurPipeline.test.ts`、`behavior/spot/faceBlur.test.ts`、`behavior/spot/imageIntake.test.ts`、`behavior/spot/manualBlur.test.ts`、`behavior/spot/imageIntakeManual.test.ts` |
| VD-LB | 画像の拡大表示（Lightbox）の背景のタップの判定（ユースケースではない。UC-VD の一部。部品 `ImageLightbox` が使う純粋な関数 `src/lib/lightboxBackground.ts`。#58）。`object-contain` で見えている画像の矩形（箱より小さい画像は拡大して収める。拡大・移動を含んだ矩形でも、その中に収める）、帯の上は閉じて画像の上（境を含む）は閉じないこと、タップを始めた時かクリックの時のどちらかで拡大中なら閉じないこと（ダブルタップで1倍に戻す2回目と、拡大する2回目）、開いてから500 ms より前に始めたタップでは閉じないこと（シートの写真のダブルタップの2回目）、ボタンの上は閉じないこと、画像が見えていないときは全面を背景とみなすこと。閉じた直後のタップを受け止める覆いは部品の側で、ブラウザで確かめた（PR の本文）。仕様は [SpotDetail.md](../../01_design/01_behaviors/SpotDetail.md) の「画像の全画面表示（Lightbox）」 | `behavior/spot/lightboxBackground.test.ts` |
| VD-SH | 詳しい表示の「共有」で、リンクをコピーする流れ（ユースケースではない。部品 `SpotDetailSheet` が使う、React に頼らない流れ `src/lib/spotShare.ts`。#154）。「コピーしました！」の印は、2 つの手（`navigator.clipboard`、だめなら入力欄を選んで `execCommand`）のどちらかが通ったときだけ出して 2 秒で消すこと、どちらの手も通らない形（無い・投げる・断る・false を返す）では印を一度も出さず、知らせ（MO の決めの字）とリンクを出し、時間では消さないこと、答えを待つ間に押し直したときは後の押しの結果だけを出し、先の押しが後からクリップボードを書き替えないこと、別のスポットに替わったか閉じたら前の印と知らせを出さないこと、2 つ目の手の入力欄（置く所、字の全部を選べたときだけコピーすること、焦点を戻して欄を外すこと。頁の要素は偽物）。部品の配線（知らせの置き場と寄せ、リンクの選び）は、テストの環境が node で DOM が無いので、本物のブラウザで確かめた（#154 の PR の本文）。仕様は [SpotDetail.md](../../01_design/01_behaviors/SpotDetail.md) の「共有」 | `behavior/spot/spotShare.test.ts` |
| SF-CL | 投稿・編集の画面を閉じるときに、書いた中身を守る判定（ユースケースではない。部品 `SpotFormSheet` が使う純粋な関数 `src/lib/spotFormClose.ts`。#130）。開いた時の初めの値（新規は空の既定、編集はそのスポットの値。説明・時間帯・聴衆の null をそろえる）、中身があるかの判定（題・説明・スコア・時間帯・聴衆・選挙カー・画像・位置の調整のどれかが初めの値と違うか、画像を処理している間。題・説明は字のまま、時間帯と聴衆は選んだ物の集まりで、画像は並びのままで比べる。戻せば無い。共有パスコードは数えない）、閉じる頼みの分け（手でぼかす守りの間・送信の間・開いていないときは何もしない、中身があれば問う、無ければすぐ閉じる）、「続ける」の後の覆いの長さ（拡大表示を閉じた後の覆いと同じ 500 ms）。部品の配線（外の押し・Esc・✕ が onOpenChange に来ること、問いの画面の形と focus、Esc の押し続け、「続ける」の二度押しの 2 回目を覆いが受け止めること、問いの間に手でぼかす流れが始まったら問いを閉じること、投稿・保存の後と位置の調整は問わないこと、PR #127 の守りが変わらないこと）は、テストの環境が node で DOM が無いので、本物のブラウザで確かめた（#130 の PR の本文）。仕様は [SpotPosting.md](../../01_design/01_behaviors/SpotPosting.md) の「閉じる」 | `behavior/spot/spotFormClose.test.ts` |
| SF-RJ | 写真の選び場が、選んだ時に付けなかったファイルの知らせの文言（ユースケースではない。R-SV-07・R-SV-08 の一部。部品 `SpotFormSheet` が使う純粋な関数 `src/lib/imageRejection.ts`。#155）。大きさと形式の文言（MO の決めの字）、同じ理由は何枚でも 1 行、1 つのファイルが両方に当たるときは形式だけ、理由が違えば大きさ・形式の順に 1 行ずつ、知らない理由の印でも黙らないこと。部品の配線（枠の置き場と寄せ、一緒に選んだ使える画像が付くこと、次に選ぶと消えること）は、テストの環境が node で DOM が無いので、本物のブラウザで確かめた（#155 の PR の本文）。仕様は [ImageManagement.md](../../01_design/01_behaviors/ImageManagement.md) の「選んだときに付けられないファイル」 | `behavior/spot/imageRejection.test.ts` |
| MV-HT | 地図の頁の下の案内の帯の文を、端末の主の入力で出し分ける（ユースケースではない。UC-BM の一部。部品 `MapView` が使う純粋な関数 `src/lib/createSpotHint.ts`。#27）。2つの文の字（PCは「右クリックで新規登録」、スマホ・タブレットは前からの「長押しで新規登録」）、問う media query（`(hover: hover) and (pointer: fine)`）、今の値（その query の答えのとおり。`matchMedia` が無ければスマホの文。`matchMedia` は window から呼ぶ）、変わり目の購読（同じ query の change に1つ付け、外す手で外す。購読できない環境では何もしない）、サーバーの描画の値（スマホの文）。部品の配線（帯に出ること、初めの描画で字が1通りだけ出て hydration の誤りが無いこと、入力が替わったときに文が替わること、右クリックと長押しが今までどおり効くこと、帯の行の数とプライバシーポリシーのリンクとの重なり）は、テストの環境が node で DOM が無いので、本物のブラウザで確かめた（#27 の PR の本文）。仕様は [MapView.md](../../01_design/01_behaviors/MapView.md) の「操作」の「下の案内の帯」 | `behavior/spot/createSpotHint.test.ts` |
| MV-FC | 詳しい表示の形（画面の幅で、左の横の帯か下からのシートか。#43）と、マーカーを押したとき・共有URLで開いたときに、地図を、詳しい表示で隠れない所の中央へ寄せる（#44）（ユースケースではない。UC-BM の一部。部品 `MapView` と `SpotDetailSheet` が使う純粋な関数と値 `src/lib/spotDetailLayout.ts`）。下からのシートの高さ（画面の70%）、左の帯の幅（400px）と、帯にする幅の query（`(min-width: 768px)`）、今の形（その query の答えのとおり。`matchMedia` が無ければ下からのシート。`matchMedia` は window から呼ぶ）、幅の変わり目の購読（同じ query の change に1つ付け、外す手で外す。購読できない環境では何もしない）、サーバーの描画の値（下からのシート）、寄せの縮尺と時間（#44 の前の動きのまま。縮尺16・1.5秒）、覆う所（シートは下の辺に画面の高さの70%、帯は左の辺に帯の幅）、padding（覆う辺だけ。0から地図の箱の大きさ（下は高さ、左は幅）までに頭打ち、数でない値は0）、flyTo の中身（center は [経度, 緯度] の順、padding はその回の動きだけ（`retainPadding: false`）、`offset` と `essential` は渡さない）、幅の境を越えた時の寄せ直しの jumpTo の中身（縮尺・時間を渡さない）。部品の配線（押した時・共有URLで開いた時に、ピンの先が見える所の中央に来ること、動きを減らす設定で跳ぶこと、押しても一覧を読み直さないこと、位置調整モードの中央のピンがずれないこと、「編集する」で読み直した今の値で編集が始まること、帯の振る舞い（地図を動かせる、ほかのピンで替わる、空いた所の押しで閉じない、✕と Esc で閉じる、右クリック・長押しで閉じて新規登録を開く）、幅の境を越えた時の形の替わりと寄せ直し、案内の帯と Mapbox の印の置き場、帯の間の Tab の行き先（帯の端で、帯の外の焦点の止まる所へ動かす）は、テストの環境が node で DOM が無いので、本物のブラウザで確かめた（#44・#43 の PR の本文）。帯の間の Tab の行き先は、Radix の3つの働きに頼る: `Slot` が子の handler を先に呼ぶこと、`trapped` でない `FocusScope` が焦点を引き戻さないこと、見えない焦点の受けの印 `data-radix-focus-guard`。版が上がってどれかが変わっても CI では落ちず、帯の中を回るだけの形に戻るか、見えない所に止まる形になる（頁が落ちたり、Esc が効かなくなったりはしない。#43 の PR のレビュー 2 回目の任意 1）。Radix の版を上げる PR では、帯の Tab を手で（本物のブラウザで）確かめ直す。仕様は [MapView.md](../../01_design/01_behaviors/MapView.md) の「操作」 | `behavior/spot/spotDetailLayout.test.ts` |
| UC-BM-E01 | BrowseMap のうち、スポットの一覧を読めなかったときの知らせと読み直し（部品 `MapView` が使う、React に頼らない流れ `src/lib/spotListLoader.ts`。#153）。知らせを出す時と出さない時、前の一覧を消さないこと、「もう一度読み込む」の待ち・連打・もう一度の失敗、読み上げに届け直すために字を出し直す時と出し直さない時、読み込みが重なって古い答えが後から届いても新しい一覧と知らせを上書きしないこと、共有URLのスポットを開く・開かない・1 回だけ。頁の配線（知らせの置き場と隠す間、どの操作がどの読み込みを呼ぶか、地図の寄せ）は、テストの環境が node で DOM が無いので、本物のブラウザで確かめた（#153 の PR の本文）。仕様は [MapView.md](../../01_design/01_behaviors/MapView.md) の「スポットの一覧を読めなかったとき」 | `behavior/spot/spotListLoader.test.ts` |
| UC-US | UpdateSpot | `behavior/spot/updateSpot.test.ts` |
| UC-DS | DeleteSpot | `behavior/spot/deleteSpot.test.ts` |
| IS | 画像の掃除（ユースケースではない。仕様は [ImageManagement.md](../../01_design/01_behaviors/ImageManagement.md) の「置き場から消す」の IS-01〜IS-09。#123）。規則（純な関数 `planImageSweep`）: 今指されている object は消さない（ほかのスポットが指す画像、大小の字だけ違う key を含む）、レビュー 1 回目の必須 1 の10通りの形（`?`・`#`・末尾の `/`・空白・`%5F`・`%2E`・大小の字・`spots//`・`spots/./`・`spots/x/../`）で指される object は、上限が0・5・1000・照らさないのどれでも候補にならないか止まる、猶予（削除1時間・編集で外した24時間・指されたことの無い object 24時間。境の内と外）、key とスポットの組ごとに、その key を持つ一番新しい写しで期限を出し、スポットをまたいでは一番遅いもの（外さない編集（題だけ）の後の削除は削除から1時間・外した後の題だけの変更で延びも縮みもしない・2つのスポットが同じ画像を持つ形・時刻が同じ写し・読む順によらない。レビュー 2 回目の必須 1）、作るの写しが一番新しい組は24時間（作るの写しは外れた時刻に数えない）、写しの URL をゆるく key に直す、置き場の最後の書き込みからも待つ、時刻の読めない object は消さない、止める照らし（公開の URL の下に無い URL・決まった形でない参照・画像が0・指されているのに無い数の上限（数えるだけでは照らさない）・1回100本）。引き直し（`recheckCandidate`）: key で照らし、今の画像・読んだ後の写しが持てば消さない、今の画像に決まった形でない URL があれば止める。流れ（`SweepImagesUseCase`。置き場と DB の参照は偽物）: 数えるだけでは消しも引き直しもしない、消すモードは key の順に引き直してから1本ずつ消し sha256 を返す、引き直しで指されていたら消さない・決まった形でない URL を見つけたら止める・引き直せなければ止める、消せなかった object を数えて続ける、消しが時間切れならそこで止めて、その key を消えたか分からない key として返す（消した key と sha256 に入れない。レビュー 2 回目の任意 2）、止める照らしで1本も消さない、読めない・設定が無いときは投げる。口（`POST /api/internal/image-sweep`。SDK と Sentry の送る手を偽物にする）: 秘密が無い・短いと404、違うと401（置き場に触れない）、同時の2つ目は409、モードの読み、応答の status（数えるだけは200、消すときの止める照らしと引き直しの止まりは503、消せない・引き直せない・消しの時間切れは500、読めないは500）、同じ失敗が続いても Sentry には1日1件、stdout の要約と消した key の行と消えたか分からない key の行、本文と記録に URL・ホスト・bucket・鍵・秘密を出さない。置き場の一覧の頁送りと途中で切れたとき、呼び出しの30秒の時間切れ（消しの時間切れは、ほかの誤りと分けて投げる）、消すのは `spots/` の下の1本だけ | `behavior/images/imageSweepPlan.test.ts`、`behavior/images/sweepImages.test.ts`、`behavior/api/imageSweepRoute.test.ts` |
| UC-BM-05 | BrowseMap のうち、地図のスポットの一覧のサーバーのAPI（`GET /api/spots`。#73） | `behavior/spot/listMapSpots.test.ts` |
| UC-GA | GetSpotsApi | `behavior/api/getSpotsApi.test.ts` |
| - | ApiKey Management | `behavior/api/apiKeyManagement.test.ts` |
| - | APIキーの管理の画面の、認証・発行・有効と無効の切り替え・コピーの流れ（ユースケースではない。画面 `/admin/api-keys` が使う、React に頼らない流れ `src/lib/apiKeyAdmin.ts`。仕様は [ExternalApi.md](../../01_design/01_behaviors/ExternalApi.md) の「APIキー管理」。#10）。どの操作が誤りを投げても、文言が出て、ボタンと読み込み中が戻ること。発行・切り替えはできて一覧の読み直しだけ失敗したら、発行したキーと前の一覧が残り、文言が発行・切り替えの失敗と違うこと。コピーできていないのに、できた印が出ないこと。頁の配線（押す所が流れを呼ぶこと、状態が画面に出ること）は、テストの環境が node で DOM が無いので、本物のブラウザで確かめた（PR #152 の本文） | `behavior/api/apiKeyAdmin.test.ts` |
| HC | healthのエンドポイント（ユースケースではない。仕様は [CICD.md](./CICD.md) の「コンテナのイメージ」） | `behavior/api/health.test.ts` |
| IMG | 画像の最適化が取りに行ってよいhostと、画像の最適化の応答の検索の除外（ユースケースではない。仕様は [CICD.md](./CICD.md) の「画像の公開のURL」） | `behavior/config/nextConfig.test.ts` |
| DEP | 公開から7日の版だけを pnpm に解かせる設定（アプリの `pnpm-workspace.yaml` の3つの鍵の名と値。ユースケースではない。pnpm 10 は yaml の知らない鍵を黙って読み飛ばすので、字で留める。pnpm が本当に止まることは、[CICD.md](./CICD.md) の「依存の更新」の「止まる」試しで確かめる。#106） | `behavior/config/pnpmWorkspace.test.ts` |
| ANL | Google アナリティクスのタグ（ユースケースではない。仕様は [MapView.md](../../01_design/01_behaviors/MapView.md) の「全頁に共通（layout）」の「計測」。測定IDと公開のホストは、repoの直下の `ORGANIZATION.md` を読んで照らす。インラインの文は `node:vm` で走らせ、部品と `layout.tsx` はソースの字を読む（ANL-06）） | `behavior/analytics/googleAnalytics.test.ts` |
| - | catchの中の想定外の誤り（ユースケースではない。#88）。9つの口ごとに、想定外の誤りを種類を付けて送り、想定した誤り（認証・入力・回数の制限）は送らないこと。利用者に返す文言（今ある決まった文言は残し、内部の文言がそのまま出る4つの形だけを決まった文言に替える）。外部APIのキーを照らせない誤りは外の者が起こせる側の枠、利用の記録を書けない誤りは本物の想定外の誤りの枠で送ること（#119）。仕様は [CICD.md](./CICD.md) の「Sentryの3つ」 | `behavior/observability/unexpectedErrors.test.ts` |

#### テスト対象外（振る舞いテストのスコープ外）

以下はUI/ブラウザ依存のため、振る舞いテスト（単体テスト）のスコープ外とする。

| ID | ユースケース | 除外理由 |
|:---|:---|:---|
| UC-BM | BrowseMap（UC-BM-05・UC-BM-E01 を除く） | Mapbox/Geolocation API等のブラウザAPI依存。E2Eテストで担保。下の案内の帯の文の見分けと、ピンを押したときの寄せの計算（純粋な関数）だけは MV-HT と MV-FC で留める。長押しの数えが、地図の頁の上で始まった触れだけで始まること（投稿・詳細の画面など Portal の中の触れでは始まらない）は、本物のブラウザで確かめた（#130 の PR #132 の本文）。 |
| UC-VD | ViewSpotDetail | UIコンポーネントの表示ロジック。E2Eテストで担保。拡大表示の背景のタップの判定（純粋な関数）は VD-LB で、共有のリンクのコピーの流れは VD-SH で留める。部品の配線（ESCの行き先、カルーセルのscrollのlistener、クリックが判定に届くこと、タップを始めた時の倍率と矩形を覚えること、開いた時刻を覚えること、背景のタップで閉じた直後の覆い、拡大表示と覆いが画面の下の端まで覆うこと）は、テストの環境が node で DOM が無いので、本物のブラウザで確かめた（#57・#58・#59 の PR の本文）。 |

#### モック戦略

振る舞いテストでは、外部サービスをモックして実行する。

| 外部依存 | モック方法 | 備考 |
|:---|:---|:---|
| DB（リポジトリ） | `vi.mock('@/infrastructure/repositories')` で、リポジトリの取り出し口をメモリの上の偽物（`helpers/inMemoryRepositories.ts`）に差し替える | DBの道具によらない。何を保存しようとしたか（`Spot.toInsertRecord()` など）を偽物の記録で見る（#73）。DBを Supabase から platform の MySQL に替えたとき（#73 の PR-C）も、振る舞いテストは変えていない（health のテストだけ、触れないことを見る相手を `mysql2` に替えた） |
| Cloudflare R2 | `vi.mock('@aws-sdk/client-s3')` と `vi.mock('@aws-sdk/s3-request-presigner')` で SDK を偽物にする | 上げ先の URL の発行（`getSignedUrl`）の戻り値と誤りを決める（`behavior/spot/getUploadUrls.test.ts`・`behavior/observability/unexpectedErrors.test.ts`）。画像の掃除の一覧（`ListObjectsV2Command`）と消し（`DeleteObjectCommand`）は、偽物の `S3Client.send` が命令を記録し、決めた頁と誤りを返す（`behavior/api/imageSweepRoute.test.ts`。#123）。ほかの Server Action のテストは `src/lib/r2/client.ts` を偽物にせずに読む（読むときは client を作るだけで、R2 には届かない）。サーバーで画像を上げる手は無い（画像はブラウザが presigned URL で直に上げる。使われていなかった `uploadImage` は #63 で消した） |
| 環境変数 | `vi.stubEnv()` | PASSCODE, ADMIN_PASSWORD 等 |
| ブラウザの Canvas と画像・heic-convert | `vi.stubGlobal('document' / 'Image')` で偽物にし（Canvas は呼ばれた手を記録し、`toBlob` は決まったバイトを返す）、`vi.mock('heic-convert/browser')` | `behavior/spot/compressImage.test.ts` だけ。テストの環境は node のまま（jsdom・canvas の道具は入れない。#25） |
| 顔のぼかしの Worker と Canvas の ctx | `createFaceBlurrer` に偽物の Worker を渡し（頼みを記録し、決めた答え・時間切れ・落ちるを返す）、ctx も偽物にする（読んだ画素と描き戻した画素を記録する） | `behavior/spot/faceBlur.test.ts` と `behavior/spot/imageIntake.test.ts`（流れのテストは、本物の `createFaceBlurrer` に偽物の Worker を渡し、1 枚の描き直しを門で待つ偽物にする）と `behavior/spot/imageIntakeManual.test.ts`（投稿の画面と同じ組み立て `createSpotImageIntake` に、描き直しだけ偽物を渡す。手でぼかす画面の答えは、本物の `createManualBlurController` にテストが返す）。顔のモデルは偽物にせず、本物を onnxruntime-web（Node の WASM）で読み込む（`behavior/spot/faceBlurDetect.test.ts`。#23） |
| Sentry の送る手 | `vi.mock('@/lib/observability/sentry')` で `reportToSentry` を偽物にする | `behavior/observability/unexpectedErrors.test.ts` だけ。ほかの振る舞いテストは Sentry を初期化しないので、送る手は何もしない（#88） |

現在の Server Actions は Application 層の UseCase を呼び出す薄いアダプターとなっているが、振る舞いテストは引き続き Server Action を直接呼び出す形式を維持する（エンドツーエンドの振る舞いを検証するため）。

Server Action と route は、リポジトリを取り出し口（`src/infrastructure/repositories/index.ts`）から受け取る。DBの道具を替えるときは取り出し口の後ろだけを替え、振る舞いテストは変えない（#73）。

### 3.2. 構造テスト（Domain Tests）

#### 目的
DDDの戦術パターン（Value Object, Entity）が正しく設計・実装されていることを保証する。

#### カバレッジ目標

| 対象 | カバレッジ | 備考 |
|:---|:---|:---|
| Value Object 生成 | **100%** | 正常値・境界値・不正値の全パターン |
| Value Object 振る舞い | **100%** | ソート、等値比較、変換等 |
| Entity 不変条件 | **100%** | 集約ルートの整合性チェック |

#### テスト対象 Value Object

| Value Object | テスト件数 | 検証ポイント | 仕様根拠 |
|:---|:---|:---|:---|
| `Rating` | 7 | 1-10の範囲制約、equals | R-SV-02 |
| `CarAccessibility` | 7 | 許可値制約（3値）、equals | R-SV-03 |
| `AudienceAttributes` | 7 | 許可値制約、定義順ソート、不変性 | R-SV-06 |
| `BestTime` | 9 | 8-19範囲制約、昇順ソート、不変性 | R-SV-05 |
| `Location` | 9 | 緯度(-90~90)、経度(-180~180)、equals | R-SV-04 |
| `ApiKeyValue` | 6 | mssb\_プレフィックス、SHA-256ハッシュ、一意性 | ApiKey Model |
| `ImagePublicUrl` | 17 | 画像の公開のURLの下か（字のままの前方一致・制御文字と `\`・字でない値・origin・path・利用者の名前と合言葉の有無。今ある画像のURLの形を受ける）。置き場の key に直す（`keyOf`。直さずに後ろの字を返す。#123） | R-SV-09 |

#### テスト対象 Entity

| Entity | テスト件数 | 検証ポイント | 仕様根拠 |
|:---|:---|:---|:---|
| `Spot` | 9 | create/forUpdate/toInsertRecord/toUpdateRecord、ソート適用、タイトル必須 | Spot Model, R-SV-01 |

#### テストの特性

構造テストは以下の特性を持つ：

- **外部依存ゼロ：** ドメイン層は純粋なTypeScriptコードであり、モック不要で高速に実行できる。
- **独立実行可能：** 各Value Object / Entity / Rule は他の層に依存せず単独でテスト可能。
- **仕様との直接対応：** テストケースは `02_specifications` 配下のルール定義と1:1で対応する。

### 3.3. インフラのテスト（Infrastructure Tests）

DBの pool の設定、リポジトリの取り出し口、時刻の形、切り替えの道具の書き出しの読み方、外部APIのリポジトリの誤りの扱いを、DBに繋がずに留める（#73・#119）。

| テストファイル | 対象 | モック方法 |
|:---|:---|:---|
| `infrastructure/apiRepositories.test.ts` | 外部APIの2つのリポジトリ（`MySqlApiKeyRepository`・`MySqlApiAccessLogRepository`）の誤りの扱い（#119）。キーを照らす DB の誤りを `null`（キーが無い）にせず `ApiKeyLookupError` で投げる、利用の記録を書けない誤りを飲み込まず `AccessLogWriteError` で投げる、数え直しの取引では記録を書けなければ COMMIT せずに ROLLBACK して接続を返す、錠・数え・COMMIT の失敗は今のまま決まった文言で包む。どの `execute` も SQL の `?` の数と値の数が同じで、値に `undefined` が無い（7つの文を全部通す。IP の無い記録は `null` で渡す。本物では、値が多いと道具が、少ないとサーバーが、`undefined` があると道具が誤りにする。値の数の誤りは、振る舞いテストでは捕まらず、前は記録の書き込みで飲み込まれた。PR #113 のレビュー2回目の変異 MX6・MX7）。本物の `mysql2` で閉じた口（127.0.0.1 の 1 番）に繋がせ、同じ型と code（`ECONNREFUSED`）になること | 偽の pool と接続（`execute`・取引の始めと終わり・接続を返すことを記録する）。閉じた口の 1 件だけ本物の `mysql2`（DB には繋がない） |
| `infrastructure/dbPool.test.ts` | DBの pool の設定（`src/infrastructure/db/pool.ts` の `buildPoolOptions`）。本数 5、5つの環境変数、無いときは名前だけを出して止める、照合順序と時刻帯をそろえる問い合わせ、`mysql2` を 3.26 以降に上げたら `allowPublicKeyRetrieval` を明示しているか | 要らない（設定を作るだけ） |
| `infrastructure/repositoriesEntry.test.ts` | リポジトリの取り出し口（`src/infrastructure/repositories/index.ts`）。importの時に pool を作らない、3つの口が正しいリポジトリを返す、pool は最初の1回だけ作る、pool.ts のモジュールが2つあっても pool はプロセスに1つ（Next の build は Route Handler と Server Action の組でモジュールを別々に持つ。#77 のレビュー1回目）、接続ごとの初めの問い合わせと、失敗したときに接続を壊すこと | `vi.mock('mysql2/promise')` で `createPool` を偽物にする |
| `infrastructure/timestamps.test.ts` | DBの時刻（`DATETIME(6)`）と、APIの時刻の形（前の Postgres の JSON の形）の行き来 | 要らない |
| `infrastructure/convertTools.test.ts` | 切り替えの道具（`db/convert/` の `to-mysql.mjs`・`compare-with-mysql.mjs`）が、書き出しの行を `\n` だけで分けること（字の中の U+2028・U+2029 で分けない。CRLF も読む。#77） | 要らない（道具を子のプロセスで動かす。照らしは届かない DB で止まる） |
| `infrastructure/existingImagesTool.test.ts` | 既にある画像を描き直す道具（`tools/existing-images/`。#24・#26）の Node の側。台帳（公開の一覧から 1 枚に 1 行、見込みの外の key と同じ URL の 2 度は止める）、新しい key の形（`spots/<時刻>-<乱数の名>.jpg`）と 1 回だけ決めること（`keyFor`）、続きから流す判定（出力と記録と今の箱。`needsProcess`）、記録は番号ごとに最後の行（`loadState`）、今も失敗している枚数、出力の門（メタ情報の区画と型。`assertCleanJpeg`）、下見の箱から手で足す範囲（顔は楕円、ナンバーと人だかりは角丸、中の n とファイルの番号の照らし）。`run.mjs check` を子の process で走らせ、箱を足して `process` を流していない・箱の n の食い違い・出力のメタ情報・出力と記録の食い違いで終了 3 になること。頁の server の配る道の照らし（英数字と . _ - のほかの字の名・上の階層・決まった道の外は 404、GET でない頼みは 405）。自動のテストの外: `run.mjs` の `fetch`・`process` の流れ（通信と Edge が要る。中の判定は上の純な関数で留め、出来上がりは `check` の門で照らす）と、頁の側（Edge の中で描き直す所）。頁の側は `run.mjs selftest`（Edge で作り物の画像を描き直し、手で足す範囲だけがぼけることを見る）と、投稿の画面との比べで確かめた（PR #133 の本文） | 要らない |
| `infrastructure/dbImagesTool.test.ts` | 既にある画像を本番に替える道具（`db/images/`。#24・#26 の段 4〜6）の Node の側。SQL に入れる値の照らし（spot の id と URL の形・長さ・2 度・上限）と SQL の形（1 つの transaction、spot ごとに FOR UPDATE → 履歴の古い URL の替え（位置ごとの `JSON_SET`。字に戻さない）→ 変える前の行 → spots の替えと `updated_at`、最後の照らしの結果で COMMIT か ROLLBACK かをサーバーの側で選ぶ（条件なしの COMMIT は無い。選んだ確定の後に条件なしの ROLLBACK）、書く文はどれも流しの接続の印の行だけ、印は自動の確定を止める設定と同じ文、行の鍵は行を返さない形、逆向きは入れ替えた同じ形）、回（試しは画像の数の上限まで、残りはまだ入っていない全部、spot を選んだやり直しの回）、作り直しの照らし（出力・key・当てた範囲・版の commit と差なし）、承認の hash（並びの種類・key の並び・台帳）、公開の一覧の見分け、誤りの字から鍵の秘密・鍵の ID・アカウントの ID・bucket の値を外すこと（本物に似た形の作り物の値で。前後に余計な字が付いた形・大文字の形も）、本番の口の形の向き先の行と宛先の印（sha256 の頭 8 字、作り方）に値を出さないこと、鍵の環境変数の値の形（前後の空白・改行・引用符・大文字・桁の違いで、名だけを出して止まる）、key ごとの並び（detail）の値の形。`apply.mjs` を子の process で、手元の偽物（このテストの中の小さな http の server。S3 の口・公開の GET・公開の一覧）に向けて走らせ、照らしの前は門で止まる・毎回置き場を読んで上げる（記録を消しても・宛先を替えても）・口が 2 つなら止まる・違う中身を上書きしない・上げた後に読み直す・鍵が足りない・口が 2 つ・値の形が違うときは名だけを出して止まる（値を出さず、動いている偽物への要求 0）・成功の道と失敗の道（上げる・消す・上げ直す・新しい object を消す）を作り物の値で流して、置き場が誤りの文言に要求の頭・鍵の ID・秘密・bucket を返しても、出力・`state/` と `batches/` の全部のファイル・`status`・本文を含む一番上の誤りに値を出さない・公開の URL の照らし・消すのは承認の hash が合い、公開の一覧が古い URL を指さず回の spot が全部新しい並び（空の一覧では止まる）で、新しい object が全部あり中身が同じときだけ・消しても残るものを数える（消した直後に無くても最後の読みで有れば終了 3）・公開の URL の型・戻す手 2 つ（古い object を取り込んだときの型で上げ直す、新しい object の消しは回の spot が一覧に全部あるときだけ）・台帳の変わりと key の重なりで止まる・`keys` が key ごとの大きさと sha256 の並び（detail）を、key の並びと同じ順で書き、その hash を出す（承認の hash は key だけの並びのまま。記録の欠けた枚や、元の画像・出力のファイルが記録と違う枚があれば、どのファイルも書かずに止まる）・誤りの字に口のホストを出さない（ホストの名の形で外す）、を見る。SQL を本物の MySQL に流す振る舞いは `integration/mysql/imagesSql.test.ts` | 要らない（偽物の server） |

### 3.4. MySQL の結合テスト（Integration Tests）

MySQL のリポジトリ（SQL）と、Server Action・route を、本物の MySQL につないで留める（#73）。

- **走るとき**: 環境変数 `TEST_DB_HOST`・`TEST_DB_PORT`・`TEST_DB_USER`・`TEST_DB_PASSWORD`・`TEST_DB_NAME` が全部あるときだけ。無ければ skipped。
- **CI**: `ci.yml` の `Lint, Type Check, Test & Build` が、service container の `mysql`（本番の mysqld と同じ版）に向けて、隔離の水準ごと（REPEATABLE READ・READ COMMITTED）に 1 回ずつ流す。skipped が 1 件でもあれば CI は落ちる（#120。形は [CICD.md](./CICD.md) の「MySQLの結合テスト」）。その前の `pnpm test` では skipped になる。
- **宛先**: `127.0.0.1` か `localhost` だけ（テストが表を落として作り直すため。本番の `DB_*` とは名前を分けている）。テストのファイルは並べて走らせない（`vitest.config.ts` の `fileParallelism`）。
- **用意**: [docs/setup.md](../../../../docs/setup.md) の Step 4 と同じ `mysql:8.4`（database `speech_spots` を `utf8mb4_0900_bin` で、利用者に platform と同じ9種の権限）。migration はテストが当て直す。
- **留めるもの** (`integration/mysql/repositories.test.ts`):
  - migration が platform と同じ権限の利用者で当たる。当てる接続の `sql_mode` はサーバーの既定のまま（本番で当てる mysql の CLI の既定と同じ。`IGNORE_SPACE` なし。#129）。
  - 接続の照合順序（`'は'='ば'` が 0）と時刻帯、trigger と関数が作れないこと。
  - 履歴の写し（作るは入れた行、変える・消すは変える前の行）、値の変わらない更新でも `updated_at` が進む、途中で落ちたら ROLLBACK（変える・消す）。
  - 同じ id を同時に 2 つ消すと、1 つだけが消して履歴を 1 行残し、もう 1 つは「無い」になる（行の鍵 `FOR UPDATE`。#107）。
  - 編集が行の鍵を待つ間に行が消されると、編集は「無い」（`null`）になり、何も変えず、`UPDATE` の履歴を残さない（編集の途中の削除。#121）。
  - 画面が今ある画像として送った URL が今の行に全部あれば変え（外す・並べ替える・足すは受ける）、無いもの（外された・替わった・ほかのスポットの画像。字の大小の違いも別の URL）があれば `'images-changed'` を返し、何も変えず、`UPDATE` の履歴を残さない。編集が行の鍵を待つ間に画像が外された形も同じ。今ある画像の並べ替えだけの保存も変える。行が無ければ、今ある画像を送っても `null`（行が無いことを先に見る）（UC-US-E05。#123）。
  - 写しの小数が行と同じ double であること（MySQL が JSON の字から読むと 1 ulp ずれる 17 桁の値で。#77）。
  - 無い id・形の違う id の扱い、JSON の行き来（日本語・引用符・改行・`\`・絵文字）、浮動小数の値。
  - UTC の0時の境の数え、FK（無いキーへの記録は入らず、`AccessLogWriteError` を投げる。#119）、表の CHECK。
- **留めるもの** (`integration/mysql/sentrySpans.test.ts`。#88): 問い合わせの誤り (重なった鍵の値を含む MySQL の文言) の DB の span に、誤りの文言・値・接続先・DB の名・SQL の字が無く、欄が許す一覧の名だけであること (本物の SDK と、記録するだけの transport)。
- **留めるもの** (`integration/mysql/actions.test.ts`): 投稿 → 地図の一覧 → 編集 → 削除と履歴、削除したスポットの編集は拒み DB を変えない（今ある画像を送っても。UC-US-E02。#121）、ほかの人が画像を外した後の開いたままの古い画面からの保存は拒み DB を変えず、一覧を読み直した行の画像（編集の画面の初めの値の関数 `initialFormValues` に通したもの）で開き直すと保存できる（UC-US-E05。#123）、R-SV-09 で拒んだときに DB に届かない、APIキーの作成・一覧・切り替えと外部API（利用の記録と IP）、1日の上限。
- **留めるもの** (`integration/mysql/imagesSql.test.ts`。#24・#26): 既にある画像の URL を替える SQL (`db/images/lib/sql.mjs`) を 1 つの接続で頭から流し、spots の並びが新しい URL になり `updated_at` が上がること、変える前の行が履歴に足されること、前からの履歴の中の古い URL が並びの位置のまま替わり、台帳に無い URL と緯度・経度の小数 (17 桁) が変わらないこと。今の並びが台帳と違う spot がある・同じ回を 2 度流す・上限の外の位置に古い URL がある・回の外の spot が古い URL を指す、のどれでも何も変えずに止まること。誤りで止まらずに続きを流す形 (mysql の `--force` と `source` の形) と、途中で繋ぎ直した形 (照らしが合わないとき、前向き・逆向きとも、どの文の所で繋ぎ直しても) でも何も変わらないこと。正しい前提では、どの文の所で繋ぎ直しても「何も変わらない」か「全部替わる」のどちらかで、接続の既定の時刻帯が UTC でなくても `updated_at` が UTC であること (印の文が、transaction と字の読み・時刻の設定を持つ)。`PREPARE` が通らない形で続きを流しても確定しないこと (正しい前提でも合わない前提でも、前向き・逆向きとも)。流した出力に行が出ないこと。回の外の spot の履歴は替えないこと (照らしの SQL の `old_in_history_all` に出る)。逆向きで戻ること、照らしの SQL の数、`schema_migrations` に何も残らないこと。
- **留めるもの** (`integration/mysql/imageReferences.test.ts`。#123): 画像の参照の読み（`MySqlImageReferenceRepository`）が、spots の今の画像と履歴の写しの画像（スポット・時刻・操作）を、REPEATABLE READ の一致した写しで、URL を字のまま読むこと。今の画像を読んだ後に、ほかの接続が commit した写しを読まないこと（READ COMMITTED の DB でも。レビュー 2 回目の任意 1）。引き直しの読み（今の画像と、読んだ時刻以後の写し）。掃除の流れ（置き場は偽物）が、本物のリポジトリで書いた履歴で、削除は1時間・編集で外した画像と指されたことの無い object は24時間の後に候補になり、ほかのスポットが指す画像を消さないこと。読んだ後に、外して25時間たった画像を `?v=1` の形で足すと、引き直しが止めて消さず、次の回は決まった形でない参照で止まること（レビュー 1 回目の必須 1）。数えるだけでは消さず、DB に書かないこと。猶予をスポットごとに決めること（レビュー 2 回目の必須 1 の5つの筋書き: 作る → 題だけ変える → 削除は削除から1時間、作る → 削除は1時間、作る → 画像を外すは24時間、作る → 画像を外す → 題だけ変えるは外してから24時間、2つのスポットが同じ画像を持ち片方を削除・もう片方で外すと遅い方。時が経った形は、それまでの写しの時刻を前にずらして作る）。
- **留めるもの** (`integration/mysql/rateLimit.test.ts`。#78): 同じキーに同時に届いた要求でも 1日の成功（200）はちょうど 10 で、残りは 429（記録も同じ数）。前の日の 200 を数えない、キーをまたいで混ざらない、管理の切り替え（同じキーの行の錠）と重なっても 500 にならない、別の pool 2 つ（deploy の入れ替えで並ぶ 2 つのコンテナの形）からでも 10、記録の INSERT だけが落ちたときは取引を取り消して `AccessLogWriteError` を投げ（200 の記録でも 429 の記録でも。錠は外れ、次の呼び出しは通る）、route を通すと記録を書けない要求は 200 にならず、記録は残らない（#119）。同時の回は 3 回繰り返す。隔離の水準は REPEATABLE READ（MySQL 8.4 の既定）と READ COMMITTED の両方の mysqld で走らせ、変異（錠を外す・数えを錠の前に置く・錠の前に錠を取らない読みを置く）で落ちることを確かめた（3つ目は REPEATABLE READ でだけ落ちる。#78 の PR）。
- **走らせ方**: `TEST_DB_HOST=127.0.0.1 TEST_DB_PORT=<口> TEST_DB_USER=app TEST_DB_PASSWORD=<合言葉> TEST_DB_NAME=speech_spots pnpm test`
- `mysql2` を上げる PR では、CI の結合テストが、作り直したばかりの mysqld に入る（run ごとに新しい mysqld なので、`testDb.ts` の接続が RSA の公開鍵の受け渡しの道を通る。アプリの pool の設定（`allowPublicKeyRetrieval` の足し忘れ）は `infrastructure/dbPool.test.ts` が留める）。CI のログで結合テストが全件通ったことを見て、PR に書く（#120 の前は、手元で走らせる約束だった）。

### 3.5. Sentry のテスト（Observability Tests）

Sentry（サーバーの側だけ。#88）の init の options、送る数の抑え、起動、送る前の event を、網に出ずに留める。仕様は [CICD.md](./CICD.md) の「Sentryの3つ」。

| テストファイル | 対象 | モック方法 |
|:---|:---|:---|
| `observability/sentryOptions.test.ts` | init の options（`src/lib/observability/sentryOptions.ts`）。環境変数 3 つの読み（DSN が無い・空・空白だけなら無効）、集める範囲を全部切ること、外す integration、Logs と metrics を送らないこと、送る前の event と span を許す一覧で作り直すこと、traces の率と `/api/health` を外すこと | 要らない（純な関数を、欄ごとに作った入力で読む） |
| `observability/reportLimiter.test.ts` | 送る数の抑え（同じ種類は 60 秒に 1 件。1 日の上限は、本物の想定外の誤りの枠 50 件と、外の者が起こせる誤りの枠 10 件で別々。外の枠を使い切っても本物の枠は減らない） | 要らない（時刻を引数で渡す） |
| `observability/sentryStart.test.ts` | 起動（`src/instrumentation.ts` の `register`）。DSN が無ければ `@sentry/nextjs` を読み込まない、あれば初期化して DSN を記録に出さない。`alert=p2` と fingerprint の付け方、送る数の抑え、`onRequestError`、SDK が自分で捕まえた誤り（tag `kind` の無い event）も beforeSend で抑えを通すこと | `vi.mock('@sentry/nextjs')`（偽物の factory が呼ばれたか = 読み込まれたかも見る） |
| `observability/sentryEvent.test.ts` | 送る前の event。本物の SDK を記録するだけの transport で初期化し、最悪の文脈（要求の header・cookie・query・本文、利用者の IP、extra、breadcrumb）と作り物の想定外の誤りで本物の Server Action を呼び、送らないものが envelope に 1 つも無いこと。受けた JSON が壊れているとき（`BrokenInputError`）は `alert=p2` と固定の fingerprint を付けないこと。想定した誤り（引数の形の違いを含む）では何も送らないこと。外の者が起こせるものを 1 時間続けた後でも、本物の想定外の誤りが `alert=p2` で届くこと | `vi.mock('@/infrastructure/repositories')`。SDK は本物で、transport だけを替える（網に出ない）。秘密の字は走る時に作る（stack の frame の前後のコードの行も送るため、コードに字のまま書かない） |
| `observability/sentrySpans.test.ts` | 送る前の span。本物の SDK (traces の率は 1) で、mysql2 を閉じた口 (127.0.0.1 の 1 番) に繋がせ、SDK が作る DB の span (`mysql2.pool.connect`・`mysql2.connect`。誤りで終わる) に、誤りの文言 (`sentry.status.message`)・接続先の番地と口・DB の利用者の名と DB の名が無いこと。問い合わせの誤りは MySQL の結合テスト (`integration/mysql/sentrySpans.test.ts`) | 要らない (本物の SDK と mysql2。DB には繋がない) |
| `observability/serverTiming.test.ts` | 応答の `Server-Timing` に、SDK が足す trace の印（`sentry-trace`・`baggage`。DSN の鍵の部分と組織の番号が入る）が出ないこと。本物の SDK を、組織の番号の形の host の作り物の DSN で初期化し、手元の HTTP サーバーの 404（`private, no-store`）と動的な頁の header を読む。対照として、歯止めを入れずに初期化すると SDK が header を足すことも見る。アプリが自分で置いた項目は残ること | 要らない（本物の SDK と、手元の HTTP サーバー。送らない transport） |

## 4. テスト実行

### 4.1. コマンド

```bash
# 全テスト実行
pnpm test

# 振る舞いテストのみ
pnpm test -- --dir src/__tests__/behavior

# 構造テスト（ドメイン）のみ
pnpm test -- --dir src/__tests__/domain

# MySQL の結合テスト（手元の mysql:8.4 に向けて。上の 3.4）
TEST_DB_HOST=127.0.0.1 TEST_DB_PORT=<口> TEST_DB_USER=app TEST_DB_PASSWORD=<合言葉> TEST_DB_NAME=speech_spots pnpm test -- --dir src/__tests__/integration

# カバレッジレポート
pnpm test:coverage
```

### 4.2. CI/CD 統合

- プルリクエスト時: 全テスト実行が必須
- マージ条件: 全テストグリーン

### 4.3. 上限（手元で並べて流すとき）

- 1 件の test の上限は 30 秒（`vitest.config.ts` の `testTimeout`。既定の 5 秒から延ばした）。`beforeEach`・`beforeAll` などの上限も 30 秒（`hookTimeout`。既定の 10 秒から延ばした）。上限は仕様ではなく、止まった test を見つけるための値。
- 理由: 同じ作業 PC で vitest を何本も同時に流すと、CPU の取り合いで、子の process を起こす test（`convertTools.test.ts`）や、中で重いモジュールを読む test が 5 秒を超えて落ちた（#48 の J79。測りは #120 の PR #125）。負荷のあるときは、結合テストの `beforeEach`（表の作り直し）も 10 秒で切れた（PR #125 のレビュー 1 回目）。
- `convertTools.test.ts` は、子の process を 60 秒まで待ち、test の上限はそれより 10 秒長い（子が止まったときは、子の時間切れとして落ちる）。

## 5. アプリケーション層テストの方針

振る舞いテストがユースケースの入力→出力を既にカバーしているため、**現時点では振る舞いテスト + 構造テストの2層で十分**とする。
以下のケースでアプリケーション層（Use Case）の単体テスト追加を検討する：

- Use Case 内に複雑なオーケストレーションロジックが追加された場合
- 複数の集約をまたぐトランザクション管理が必要になった場合
- ドメインイベント発行のハンドリングが追加された場合

## 6. テスト実績サマリー

2027-01-01時点（#153 の PR（レビュー 1 回目への対応の後。#156・#157 の後の main を取り込んだ後）・#154 の PR #157・#155 の PR #156・#10 の PR-E・#123 の PR-B（レビュー 2 回目への対応の後。#43 の PR の後の main を取り込んだ後）・#43 の PR (#123 の PR-A の後の main を取り込んだ後)・#123 の PR-A (#44 の PR の後の main を取り込んだ後)・#44 の PR・#24・#26 の PR-C（鍵の値を出さないことと key ごとの並び。レビュー 1 回目への対応の後）・#27 の PR・#24・#26 の PR-B（レビュー 2 回目への対応の後）・#24・#26 の PR-A（レビュー 1 回目への対応の後）・#130 の PR・#129・#23 の PR-3 の PR #127・#57〜#59 の PR #124・#120 の PR #125・#119 の PR #128・#121 の PR #126・#63 の PR #122・#23 の PR #116 の後。`pnpm test` の JSON の報告と `vitest list` の 2 通りで数えた）。

| 種別 | テストファイル数 | テスト件数 |
|:---|:---|:---|
| 振る舞いテスト | 31 | 569 |
| 構造テスト | 8 | 71 |
| インフラのテスト | 7 | 94 |
| Sentry のテスト | 6 | 51 |
| MySQL の結合テスト（`TEST_DB_*` があるときだけ。CIでは結合テストのステップで、隔離の水準ごとに走る） | 6 | 62 |
| **合計** | **58** | **847**（CIの `pnpm test` では 785 が通り、62 が skipped。結合テストのステップで 62 が 2 回通る） |

## 7. 関連ドキュメント

- [ADR-001: DDD アーキテクチャの採用](./adr/ADR-001_DDD_Architecture.md)
- [UseCase 定義](../02_specifications/02_use_cases/)
- [ドメインモデル定義](../02_specifications/01_ubiquitous_language/01_models/)
- [ビジネスルール定義](../02_specifications/01_ubiquitous_language/02_rules/)
- [TechStack](./TechStack.md)
