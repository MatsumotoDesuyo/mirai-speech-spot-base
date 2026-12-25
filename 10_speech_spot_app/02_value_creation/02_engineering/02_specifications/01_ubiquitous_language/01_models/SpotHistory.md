# Model: SpotHistory

## 概要
`Spot` の変更履歴を記録する監査ログエンティティ。Spot の INSERT / UPDATE / DELETE 時に自動生成される。
生成するのは、Spot を作る・変える・消すのと同じ transaction の中のリポジトリ (`MySqlSpotRepository`)。snapshot は、作るときは入れた行、変える・消すときは変える前の行 (#73。前は DB の trigger)。

## 識別子
- `id`: UUID（自動生成）

## プロパティ

| プロパティ | 型 | 必須 | 制約 |
|:---|:---|:---:|:---|
| `spotId` | UUID | ✅ | 対象の Spot ID |
| `snapshot` | JSON | ✅ | 変更時点での Spot データの完全コピー |
| `operation` | string | ✅ | `INSERT` / `UPDATE` / `DELETE` のいずれか |
| `createdAt` | datetime | ✅ | 自動設定 |

## 不変条件
- SpotHistory は書き込み専用（Append Only）。更新・削除はされない。
- snapshot には変更時点での Spot の完全なデータが含まれる。
- snapshot の画像の URL は字のまま残す。画像の掃除が置き場から消した後は、消えた object を指しうる (MO の決め M3。#123。[ImageManagement](../../../../01_design/01_behaviors/ImageManagement.md) の「置き場から消す」)。
