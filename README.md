# Claude Code スターターセット

Claude Code に「できるだけ任せて」作るための共通設定です。

## 中身
- `.claude/CLAUDE.md` … 指示書（日本語で説明、作業前に確認、安全ルールなど）
- `.claude/skills/new-project/` … 新しく作り始めるときの手順
- `.claude/skills/finish-task/` … 作業の仕上げ（確認・安全チェック・コミット）の手順

## 使い方1：このリポジトリをひな形にする（おすすめ）
1. このリポジトリのページで「Use this template」→「Create a new repository」を押す。
2. 新しいリポジトリの名前を決めて作成する。
3. 作ったリポジトリを Claude で使えるようにする（GitHub の Settings → Applications → Claude → Configure → Repository access に追加）。
4. Claude Code でそのリポジトリを開き、「〇〇を作りたい」と言う。

※「Use this template」ボタンが出ないときは、このリポジトリの Settings → General で「Template repository」にチェックを入れる。

## 使い方2：パソコンの Claude Code 全体に入れる
Claude Code に次のように頼む：
> このリポジトリの `.claude` の中身を、私のホームフォルダの `~/.claude/` にコピーして。すでにファイルがある場合は上書きせず、先に教えて。

こうすると、どのフォルダで作業しても設定が効くようになります。

## 普段の言い方
- 作り始めるとき：「〇〇を作りたい」
- 1つできたとき：「確認してコミットして」
- AIが同じ失敗をしたとき：「今の失敗をCLAUDE.mdに追加して」
