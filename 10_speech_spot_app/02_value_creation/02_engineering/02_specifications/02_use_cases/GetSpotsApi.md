# UseCase: GetSpotsApi

## 概要
外部アプリが演説スポットデータを一括取得する。

## アクター
API Consumer（外部アプリ開発者）

## 事前条件
- 有効なAPIキーが発行されている。

---

## 正常系

### UC-GA-01: 全スポットデータをGeoJSON形式で取得できる
- **Given:** 有効かつアクティブなAPIキーが `X-API-Key` ヘッダーに指定されている
- **When:** `GET /api/v1/spots` にリクエストする
- **Then:**
  - GeoJSON `FeatureCollection` 形式で全スポットが返却される（保存の検査に通らない値を持つスポットは除く。UC-GA-02）
  - スポットは作った日時の古い順に並ぶ（作った日時が同じスポットは id の順。id は字の符号の順）
  - 座標は GeoJSON 準拠で `[経度, 緯度]` の順（DB の `lng`, `lat` と順序が逆であることに注意）
  - 時間帯・聴衆属性は保存の形（時間帯は昇順、聴衆属性は定義順。空なら `null`）で返る
  - メタデータ（帰属表示、ライセンスとその URL（この repo の直下の `LICENSE`）、生成日時、総件数）が含まれる。総件数は返したスポットの数（`features` の数）
  - `Cache-Control: no-store` ヘッダーが付与される

### UC-GA-02: 保存の検査に通らない値を持つスポットは返さず、ほかのスポットを返す
- **Given:** DB に、保存の検査（[SpotValidation](../01_ubiquitous_language/02_rules/SpotValidation.md) の R-SV-02〜06）に通らない値を持つスポットの行がある。投稿と編集では入らないが、前からの行や、選択肢を減らす・名前を替えた後の行がなりうる（#76）
- **When:** 有効かつアクティブなAPIキーで `GET /api/v1/spots` にリクエストする
- **Then:**
  - 200 で、検査に通るスポットだけを UC-GA-01 の形で返す。通らないスポットは `features` に含めない（1 つでも通らない行があると全体が 500 になる形にはしない）
  - 総件数（`metadata.total_count`）は返したスポットの数。飛ばした数は応答に含めない
  - 飛ばした数・当たった規則の番号・id（UUID の形のものだけ、20 件まで）は、サーバーの記録（stdout）に 1 行で残す。Sentry には種類 `api-v1-spots-invalid-rows` で、UTC の 1 日に 1 件まで知らせる。どちらにも行の値は出さない（[CICD.md](../../01_architecture/CICD.md) の「Sentryの3つ」）
  - 呼び出しは成功（200）として記録する（1 日の上限の数えに入る。RateLimit の R-RL-01）
  - 検査でない誤り（配列でない値など。DB の `CHECK` が守るので、起きればコードか DB の形の誤り）は、行を飛ばさずに 500 `INTERNAL_ERROR` を返す（空の一覧を 200 で返さないため）
- **利用者への影響:** 外部アプリが受けた一覧で自分のDBを置き換える形なら、飛ばしたスポットはその写しから消え、行の値を直すと戻る

---

## 異常系

### UC-GA-E01: APIキーが未指定の場合
- **Given:** `X-API-Key` ヘッダーが存在しない
- **When:** `GET /api/v1/spots` にリクエストする
- **Then:** 401 `INVALID_API_KEY` が返却される

### UC-GA-E02: APIキーが無効な場合
- **Given:** 存在しないAPIキーが指定されている
- **When:** `GET /api/v1/spots` にリクエストする
- **Then:** 401 `INVALID_API_KEY` が返却される

### UC-GA-E03: APIキーが無効化されている場合
- **Given:** `isActive = false` のAPIキーが指定されている
- **When:** `GET /api/v1/spots` にリクエストする
- **Then:** 403 `API_KEY_DISABLED` が返却される

### UC-GA-E04: 日次リクエスト上限を超過した場合
- **Given:** 当日すでに10回リクエストしたAPIキーが指定されている
- **When:** `GET /api/v1/spots` にリクエストする
- **Then:** 429 `RATE_LIMIT_EXCEEDED` が返却される

### UC-GA-E05: APIキーを照らせない場合（DB の失敗。#119）
- **Given:** `X-API-Key` ヘッダーはあるが、キーを引く DB の問い合わせが失敗する（DB に届かないなど）
- **When:** `GET /api/v1/spots` にリクエストする
- **Then:**
  - 500 `INTERNAL_ERROR`（決まった文言）が返却される。キーの誤り（401 `INVALID_API_KEY`）にはしない（どのキーでも、存在しないキーでも同じ）
  - 一覧を読まず、利用の記録も書かない（成功として数えない）
  - 想定外の誤りとして、サーバーの記録（stdout）と Sentry に送る。Sentry では種類 `api-v1-spots`、`alert=p2` なし。キーを確かめる前に起き、キーを持たない者も起こせるので、送る数の抑えは外の者が起こせる側の枠で数える（[CICD.md](../../01_architecture/CICD.md) の「Sentryの3つ」）
  - `X-API-Key` ヘッダーが無い要求は、DB に触れずに 401（UC-GA-E01 のまま）

### UC-GA-E06: 利用の記録を書けない場合（#119）
- **Given:** 有効かつアクティブなAPIキーで、`api_access_logs` への記録の書き込みが失敗する（DB の失敗、値の誤りなど）
- **When:** `GET /api/v1/spots` にリクエストする
- **Then:**
  - 数え直しの 1 歩（RateLimit の R-RL-01）の記録（200 か 429）を書けないときは、500 `INTERNAL_ERROR` が返却される。一覧は返さない。記録は何も残らず、成功として数えない（記録の無い 200 を返さない。200 の記録が 1 日の上限の数えそのものなので、書けないまま 200 を返すと上限が外れる）
  - 前の確かめで上限を超えていた要求（UC-GA-E04）は、その 429 の記録を書けなくても 429 `RATE_LIMIT_EXCEEDED` が返却される（この記録は上限の数えに入らない）
  - どちらも、記録を書けなかったことを想定外の誤りとして、サーバーの記録（stdout）と Sentry に送る（種類 `api-v1-spots`、`alert=p2` なし、本物の想定外の誤りの枠）
