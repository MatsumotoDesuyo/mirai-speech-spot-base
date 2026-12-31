# 開発ワークフローとルール (Development Workflow)

本プロジェクトでは、複数の開発者が効率的かつコンフリクトなく開発を進められるよう、以下の開発ワークフローと規約を採用しています。

## 1. ブランチ戦略: GitHub Flow

本プロジェクトは、シンプルでアジャイルな開発に適した **GitHub Flow** を採用しています。複雑な管理（Git Flow等）は避け、常に本番環境へデプロイ可能な状態を維持します。

1. **`main` ブランチは常にデプロイ可能**: `main` ブランチは常に安定しており、いつでも本番環境にデプロイできる状態を保ちます。
2. **作業用ブランチを作成する**: 新機能の追加やバグ修正を行う際は、必ず `main` から新しい機能ブランチを作成します。
   * **ブランチ名の例**:
     * `feature/add-map-pin` (新機能)
     * `bugfix/fix-login-error` (バグ修正)
     * `docs/update-readme` (ドキュメント更新)
3. **ローカルでコミットする**: 変更を加え、後述の「Conventional Commits」に従ってコミットメッセージを記述します。
4. **Pull Request (PR) を作成する**: 作業が完了したら、`main` ブランチに向けてPRを作成します。PR上でコードレビューや議論を行います。
5. **マージする**: レビューが承認され、CIのテストをパスしたら、`main` にマージされます。

## 2. コミットメッセージ規約: Conventional Commits

コミットの意図を明確にし、他開発者や将来の自分にとって履歴を追いやすくするため、**[Conventional Commits](https://www.conventionalcommits.org/ja/v1.0.0/)** を採用しています。

### 基本フォーマット
```text
<type>[optional scope]: <description>
```

### Type（種類）
コミットの性質に応じて、以下のプレフィックスを使用してください。

* **`feat`**: 新機能の追加 (Feature)
* **`fix`**: バグの修正 (Bug fix)
* **`docs`**: ドキュメントの変更のみ (Documentation)
* **`style`**: コードの動作に影響しないフォーマットの変更 (スペース、セミコロン欠落など)
* **`refactor`**: バグ修正や機能追加を含まないコードの書き換え (Refactoring)
* **`perf`**: パフォーマンスを向上させるコード変更 (Performance)
* **`test`**: テストの追加や修正 (Tests)
* **`chore`**: ビルドプロセスやツール、ライブラリの変更 (Chores)

### 記入例
* `feat(map): 演説スポットのピンの色をスコアに応じて変更する機能を追加`
* `fix(auth): パスコード入力エラー時にアプリがクラッシュする問題を修正`
* `docs: READMEにデザイナー向けのポータルリンクを追加`

## 3. Pull Request のルール

* PRを作成する際は、必ず **PRテンプレート (`PULL_REQUEST_TEMPLATE.md`)** の内容に従って記述してください。（※テンプレート準備中）
* その変更が「どのIssueを解決するものか」「ミッションにどう貢献するか」を必ず明記してください。ミッションから逸脱したPRはマージされません。

## 4. コードの書式（Prettier）

アプリ（`10_speech_spot_app/02_value_creation/src`）のコードの書き方は、Prettier でそろえます（#10。規則は Mission Owner が決めました）。書き方は話し合わずに、道具の出力に従います。CI が `pnpm format:check` で確かめ、書き方の違うファイルが 1 つでもある PR は merge できません。正しさ（誤りの見落とし）は ESLint（`pnpm lint`）が見ます。CI では、ESLint の警告も 1 件あれば merge できません。

| 項目 | 規則 | `.prettierrc.json` の値 |
|:---|:---|:---|
| 引用符 | single（`'`）。JSX の属性は double のまま | `"singleQuote": true` |
| 文の終わり | セミコロンを付ける | `"semi": true` |
| 1 行の幅 | 120 字 | `"printWidth": 120` |
| 末尾のカンマ | 複数行に折ったときは付ける（関数の引数を含む） | `"trailingComma": "all"` |
| 字下げ | 空白 2 つ | `"tabWidth": 2` |
| arrow 関数の引数の括弧 | いつも付ける | `"arrowParens": "always"` |
| 改行 | LF（アプリのフォルダの `.gitattributes` が、Windows の clone でも、これから取り出すファイル（新しい clone と、中身が変わったファイル）を LF で取り出させる。既にある clone で改行が CRLF のまま残ったときの直し方は [setup.md](./setup.md) の「Step 6」） | `"endOfLine": "lf"` |

* **整える範囲:** アプリの ts・tsx・mts・mjs・cjs・js と、json・css・html。外すもの（アプリの `.prettierignore`）は、`package.json`・`pnpm-lock.yaml`・`pnpm-workspace.yaml`、md、`public/models/`、作られるもの（アプリの `.gitignore` が外すもの）です。アプリの外（文書、直下の `tools/`、`.github/`）は整えません。
* **MO の形のファイル**（repo の `.claude/irreversible-paths` の行。アプリのフォルダの `db/**`・`src/infrastructure/repositories/MySqlSpotRepository.ts`・`src/infrastructure/db/transaction.ts` など）も整える範囲に入ります。整えただけの差でも、その PR に Mission Owner の承認が要ります。
* **Prettier の版は固定します**（アプリの `package.json` に `^` を付けない）。patch の版でも整え方が変わりうるためです。版を上げて整え方が変わったら、同じ PR で整え直します。
* **使い方**は [setup.md](./setup.md) の「Step 6」です。
* 整えただけの commit の type は `style` です。アプリのフォルダは #10 の PR-2 で全部整えました。整えただけの commit（版を上げて整え直したときなど）は、repo の直下の `.git-blame-ignore-revs` に sha を書き、merge commit で入れます（squash すると sha が変わるため）。

## 5. 待たれていない Promise（ESLint）

待たれていない Promise の中で起きた誤りは、利用者にも記録にも見えないまま終わります。アプリの ts・tsx・mts では、次の 2 つの規則がこれを誤りにします（#10。規則を足すことは Mission Owner が決めました）。

* `@typescript-eslint/no-floating-promises`: `await` も `.catch` も `void` も無いまま、Promise を捨てている所。
* `@typescript-eslint/no-misused-promises`: Promise を返す関数を、返り値を待たない所（`onClick`・`onSubmit` など）に渡している所。

直し方は、まず誤りがどこへ行くかを見て決めます。

1. 誤りを受ける所が無ければ、関数の中で受けて（`try` / `catch` / `finally`）、利用者に知らせ、押せる形に戻します。
2. もう中で受けていて、待つ必要が無ければ、`void` を付けて呼び、受けている根拠をコメントに書きます。
3. 規則を黙らせるだけの `void` や、空の `catch` は書きません。
