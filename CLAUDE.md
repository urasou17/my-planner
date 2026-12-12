# CLAUDE.md — my-planner

## このプロジェクトについて
- 持ち主専用のスケジュール・タスク管理Webアプリ。スマホとPCの両方で使い、データはクラウドで同期する。
- 公開先: https://urasou17.github.io/my-planner/ （GitHub Pages。main ブランチへの push で自動的に反映される）
- データの保存: Firebase（プロジェクトID: `my-planner-808b1`）
  - ログイン: Firebase Authentication の Google ログイン
  - 保存先: Cloud Firestore。`users/{ログインした人のuid}/...` の下だけを使う
  - アクセス制限: `firestore.rules`（自分のデータだけ読み書きできる）。変更したら `firebase deploy --only firestore` で反映する（持ち主のPCで実行）
  - 料金プラン: Blaze（通知に Cloud Functions を使うため）。予算アラートは100円
- 通知: 締め切り（予定は開始）の1時間前・5分前に Web プッシュ通知を送る。サブスクは当日／1日前／3日前／1週間前から選んだタイミング・時刻に送る
  - サーバー側は `functions/`（Cloud Functions、東京リージョン）。60分ごとに次の約1時間の通知を Cloud Tasks で時刻ちょうどに予約し、追加・変更時もすぐ予約する
  - 無料の範囲の8割に近づくと自動で止め、`status/notify` に記録→アプリの背景色が変わる。翌日／翌月（米国太平洋時間）に自動で再開
  - 反映は持ち主のPCで `firebase deploy --only firestore,functions`（手順は README）
- 画面は下のタブで切り替える（PayPay のような下部タブ）。今は「タスク」「スケジュール」「カレンダー」「メモ」の4つ
- 見た目は白ベース（色は `style.css` の `:root` の変数）
- スケジュール: 0〜24時の目盛りに予定をブロックで並べる1日の画面。カレンダーは 月／週 の2つで、日付を押すとスケジュールのその日が開く
- メモ: 自由なメモと、サブスク（金額・毎月/毎年・次の支払日・通知タイミング）。サブスクは1か月あたりの合計を出し、支払日が過ぎたら次の支払日に進める（アプリ側とサーバー側の両方）
- 繰り返しタスク（毎日／平日／毎週／毎月）は、完了にすると次の回を自動で作る。完了を取り消すと、自動で作った次の回（未完了なら）を消す
- 今後の予定: ① ToDoリスト（できた）→ ② カレンダー表示（できた）→ ③ バイトのシフト管理（下のタブに追加する想定）

## 動かし方・確認のしかた
- ビルドは不要。HTML/CSS/JavaScript をそのまま配信する。
- ローカル確認: `python3 -m http.server 8000` → http://localhost:8000/
  - `localhost` は Firebase の承認済みドメインに最初から入っているので、ローカルでもログインできる。
- クラウドの開発環境などで Google に接続できない場合は、Playwright で `https://www.gstatic.com/firebasejs/...` へのリクエストを差し替え、偽の Firebase（ログイン済み・メモリ上に保存）で画面と操作を確認する。
- 変更後に確認すること:
  - タスクの追加・完了チェック・編集・削除ができる
  - 期限切れ／今日／これから／期限なし／完了 に正しく分かれる
  - スマホ幅（390px程度）とPC幅の両方で表示が崩れない
  - カレンダー: 月／週の切り替え、前後への移動、「今日」ボタン、月・週で日付を押すとスケジュールのその日が開く
  - スケジュール: 前後の日・「今日」。予定が時刻の位置・長さで並び、重なる予定は横に並ぶ。空き時間を押すとその時刻で追加。終日の予定と時刻のないタスクは上に出る
  - 繰り返しタスク: 完了で次の回ができる（毎月31日→月末に合わせる、過ぎた回は飛ばす）。取り消すと次の回が消える
  - メモ: メモ・サブスクの追加・編集・削除。サブスクの合計金額、過ぎた支払日が次に進むこと
  - 予定の追加（時刻あり・終日）・編集・削除。終了が開始より前だと保存されない
  - 下のタブで画面が切り替わり、再読み込みしても最後に開いたタブが残る
  - `<b>` などの文字を入力しても、そのまま文字として表示される
  - 通知: タスクの締め切り時刻・予定の開始時刻があるときだけ「通知する」を切り替えられる。停止中（`status/notify` の paused）は背景色が変わる
- 通知のサーバー側のテスト: `cd functions && npm install && npm test`（偽のデータベースで試す）
- 本当の同期・本当の通知の確認は持ち主にお願いする（スマホとPCで同じアカウントでログインして、片方の変更がもう片方に出るか／iPhoneに通知が届くか）。

## ファイル構成
- `index.html` … 画面の骨組み（ログイン前の画面、タスク画面、カレンダー画面、下のタブ、追加・編集ダイアログ）
- `style.css` … 見た目（白ベース。色は `:root` の変数）
- `app.js` … 動き（ログイン、Firestore への保存と読み込み、タスク一覧、カレンダー、予定とタスク共通の追加・編集ダイアログ）
- `firestore.rules` … Firestore のアクセス制限
- `firestore.indexes.json` … 通知の検索に使う索引
- `firebase-messaging-sw.js` … 通知を受け取る Service Worker
- `functions/` … 通知を送るサーバー側プログラム（`index.js` はつなぐだけ、中身は `lib.js`、テストは `test/`）
- `firebase.json`, `.firebaserc` … `firebase deploy` 用の設定
- `manifest.webmanifest`, `icons/` … スマホのホーム画面に追加したときの名前とアイコン

## データ構造（Firestore）
- `users/{uid}/tasks/{id}`
  - `title`: 文字列（100字まで）
  - `due`: 期限 `"YYYY-MM-DD"` または `null`（期限なし）
  - `done`: 完了したか（true/false）
  - `createdAt`: 作成日時、`doneAt`: 完了日時（未完了なら null）
  - `dueTime`: 締め切り時刻 `"HH:MM"` または `null`／`notify`: 通知するか／`at`: 締め切りの日時（Timestamp。通知の基準。時刻がなければ null）
  - `repeat`: 繰り返し `"daily"`／`"weekdays"`／`"weekly"`／`"monthly"` または `null`／`repeatDom`: 毎月の日（31など）／`nextId`: 完了時に自動で作った次の回のID
- `users/{uid}/events/{id}`（予定）
  - `title`: 文字列（100字まで）
  - `date`: 日付 `"YYYY-MM-DD"`（必須）
  - `start`, `end`: 時刻 `"HH:MM"`。終日の予定は `start` が `null`（`end` も `null`）
  - `createdAt`: 作成日時
  - `notify`: 通知するか／`at`: 開始日時（Timestamp。終日なら null）
- `users/{uid}/memos/{id}`（メモとサブスク）
  - `kind`: `"note"`（メモ）または `"sub"`（サブスク）／`title`（100字まで）／`body`（2000字まで）／`createdAt`, `updatedAt`
  - サブスクだけ: `amount`（円）／`cycle`: `"monthly"`・`"yearly"`／`nextDate`: 次の支払日 `"YYYY-MM-DD"`／`dom`: 支払日の日（31など）／`notify`／`remindDays`: 0・1・3・7／`notifyTime`: `"HH:MM"`／`offsets`: 何分前に通知するか（`[remindDays×1440]`。サーバーが使う）／`at`: 支払日の通知時刻（Timestamp）
- `users/{uid}/tokens/{トークン}` … 通知を届ける端末の登録（`token`, `ua`, `updatedAt`）
- `status/notify` … 通知が止まっているか（`paused`, `scope`: day/month, `until`）。サーバーだけが書く
- `system/usage-d-日付`, `system/usage-m-月` … サーバーが使った量の記録（アプリからは読めない）
- カレンダーには、予定と「期限のあるタスク」の両方を表示する
- データの形を変えると、すでに入っているタスクが表示されなくなる可能性がある。変えるときは古い形のデータも読めるようにし、持ち主に説明すること。

## ルール
- Firebase SDK は CDN（`https://www.gstatic.com/firebasejs/13.4.0/...`）から読み込む。バージョンを上げるときは3ファイルとも同じ番号にそろえる。
- `firebaseConfig` の値は書き換えない（公開して問題ない値。安全性は Firestore のルールで守る）。
- アプリ本体は npm やビルドツールを使わない構成を保つ（npm を使うのは `functions/` だけ）。必要になったら先に相談する。
- 通知用の公開鍵 `VAPID_KEY`（app.js）は公開して問題ない値。
- 入力された文字は必ず `textContent` で表示する（`innerHTML` を使わない）。
- 画面の文言はすべて日本語。日付は「12/15(月)」の形で表示する。
- 計画や進捗のメモ用ファイル（TODO.md など）は作らない。記録はコミットメッセージに残す。

## 失敗から学んだこと
（AIが同じ間違いをしたら、ここに1行ずつ追加していく）
- 画像だけのメッセージに英語で返答してしまった（3回）。画像だけ・英語の画面を見た直後でも、返答は必ず日本語で書く。
