# mirai-speech-spot-base — AI の入口

この repo で作業する AI は、ここから辿る。

- **全体像**: [README.md](README.md)。プロジェクトの思想 (C2V)・ミッションと、貢献のガイド・開発の手順への入口。
- **機械が読む宣言** (書式は gitignore と同じ glob):
  - プロジェクト憲章: [.claude/upper-docs](.claude/upper-docs) (C2V の写し `00_C2V` は、platform 共通の宣言にある)
  - 取り返しのつかないもの: [.claude/irreversible-paths](.claude/irreversible-paths)
- **AI のループの規則**: platform (my-server) の正本に従う。読むのは作業 PC の my-server の clone の `origin/main` の `ops/ai/issue-loop.md` (許容範囲の platform 共通の分は `ops/ai/envelope.md`)。
- **アプリ**: [10_speech_spot_app/02_value_creation/src](10_speech_spot_app/02_value_creation/src) (Next.js、pnpm、vitest)。build とテストの流儀は [CICD.md](10_speech_spot_app/02_value_creation/02_engineering/01_architecture/CICD.md) の「CI: GitHub Actions」、手元の環境は [docs/setup.md](docs/setup.md)。
- **この repo は public**。Issue・PR・コメント・commit に、秘密、ほかのアプリの値、private の repo の `owner/repo` の形を書かない。
