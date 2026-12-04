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
