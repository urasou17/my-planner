# CLAUDE.md — my-planner

## このプロジェクトについて
- 持ち主専用のスケジュール・タスク管理Webアプリ。スマホとPCの両方で使い、データはクラウドで同期する。
- 公開先: https://urasou17.github.io/my-planner/ （GitHub Pages。main ブランチへの push で自動的に反映される）
- データの保存: Firebase（プロジェクトID: `my-planner-808b1`）
  - ログイン: Firebase Authentication の Google ログイン
  - 保存先: Cloud Firestore。`users/{ログインした人のuid}/...` の下だけを使う
  - アクセス制限: `firestore.rules`（自分のデータだけ読み書きできる）。変更したら Firebase コンソールの Firestore →「ルール」に貼り直す必要がある
- 今後の予定: ① ToDoリスト（できた）→ ② カレンダー表示（月・週）→ ③ バイトのシフト管理

## 動かし方・確認のしかた
- ビルドは不要。HTML/CSS/JavaScript をそのまま配信する。
- ローカル確認: `python3 -m http.server 8000` → http://localhost:8000/
  - `localhost` は Firebase の承認済みドメインに最初から入っているので、ローカルでもログインできる。
- クラウドの開発環境などで Google に接続できない場合は、Playwright で `https://www.gstatic.com/firebasejs/...` へのリクエストを差し替え、偽の Firebase（ログイン済み・メモリ上に保存）で画面と操作を確認する。
- 変更後に確認すること:
  - タスクの追加・完了チェック・編集・削除ができる
  - 期限切れ／今日／これから／期限なし／完了 に正しく分かれる
  - スマホ幅（390px程度）とPC幅の両方で表示が崩れない
  - `<b>` などの文字を入力しても、そのまま文字として表示される
- 本当の同期の確認は持ち主にお願いする（スマホとPCで同じアカウントでログインして、片方の変更がもう片方に出るか）。

## ファイル構成
- `index.html` … 画面の骨組み（ログイン前の画面、タスク画面、編集ダイアログ）
- `style.css` … 見た目（ダークテーマ。色は `:root` の変数）
- `app.js` … 動き（ログイン、Firestore への保存と読み込み、一覧の表示）
- `firestore.rules` … Firestore のアクセス制限（コンソールに貼る用）
- `manifest.webmanifest`, `icons/` … スマホのホーム画面に追加したときの名前とアイコン

## データ構造（Firestore）
- `users/{uid}/tasks/{id}`
  - `title`: 文字列（100字まで）
  - `due`: 期限 `"YYYY-MM-DD"` または `null`（期限なし）
  - `done`: 完了したか（true/false）
  - `createdAt`: 作成日時、`doneAt`: 完了日時（未完了なら null）
- データの形を変えると、すでに入っているタスクが表示されなくなる可能性がある。変えるときは古い形のデータも読めるようにし、持ち主に説明すること。

## ルール
- Firebase SDK は CDN（`https://www.gstatic.com/firebasejs/13.4.0/...`）から読み込む。バージョンを上げるときは3ファイルとも同じ番号にそろえる。
- `firebaseConfig` の値は書き換えない（公開して問題ない値。安全性は Firestore のルールで守る）。
- npm やビルドツールは使わない構成を保つ。必要になったら先に相談する。
- 入力された文字は必ず `textContent` で表示する（`innerHTML` を使わない）。
- 画面の文言はすべて日本語。日付は「12/15(月)」の形で表示する。
- 計画や進捗のメモ用ファイル（TODO.md など）は作らない。記録はコミットメッセージに残す。

## 失敗から学んだこと
（AIが同じ間違いをしたら、ここに1行ずつ追加していく）
