# CLAUDE.md — my-planner

## このプロジェクトについて
- **Discord の日程調整・共有メモ** と、そのホスト（持ち主）用の画面。2026-12-18 に持ち主の判断で、それまでのタスク・予定・バイト・時間割・家計簿・勤怠・通知・検索・Claude × Muse 掲示板を外した（以前の形は GitHub のタグ `before-discord-only` ＝ `0d15446`。外した理由と順番は `DISCORD_ONLY_PLAN.md`）
- 公開先: https://urasou17.github.io/my-planner/ （GitHub Pages。main ブランチへの push で自動的に反映される）
- データの保存: Firebase（プロジェクトID: `my-planner-808b1`）
  - ログイン: Firebase Authentication の Google ログイン（ホストだけ）。匿名ログインは使わない（残っていたらログアウトさせる）
  - 保存先: Cloud Firestore の `spaces/{ホストのuid}/...` と、サーバーだけが使う `discordGuilds/...`
  - アクセス制限: `firestore.rules`。変更したら `firebase deploy --only firestore` で反映する（持ち主のPCで実行）
  - 以前の自分用のデータ `users/{uid}/...` は、設定の「書き出す」で控えを取り、「自分用のデータを消す」（1回だけ使う）で消す。消し終わったらそのボタンを外し、ルールから `users/...` の許可も外す（`DISCORD_ONLY_PLAN.md` の3章）
  - 料金プラン: Blaze（Cloud Functions に必要）。予算アラートは100円。Cloud Functions の支出上限（spend cap）も100円（上限に達すると月末まで関数が起動しなくなり、反映は「Container Healthcheck failed」でログも出ずに失敗する）
- サーバー側は `functions/` の関数 `discord` だけ（東京リージョン）。関数名と URL は変えない（Discord の Developer Portal の設定をやり直さずに済むように）
- 画面: 開くと共有スペース（背景が緑）。下のタブは 日程調整／追加／メモ／メンバー。右上の⚙で「設定」（以前のデータの書き出し・削除とログアウト）
- **追加は「追加」タブだけで行う**（候補日・共有メモ）。他の画面には追加ボタンを置かない
- 他の画面では、項目を**長押し**（PCは右クリック）で「編集／削除」メニュー。普通に押すと開く・閉じるだけ
- 編集ダイアログと追加画面は同じフォーム（`#memoForm`、`#dateForm`）を使い、開くときに置き場所を移す
- 見た目は `style.css` の `:root` の変数（共有スペースの色は `:root.shared`。`<html class="shared">` は常に付いている）。iPhoneの設定に合わせてダークモードになる（`prefers-color-scheme`）。画面上部の色は `syncThemeColor()` で背景に合わせる
- 以前の通知の Service Worker が端末に残っていたら、開いたときに登録を外す
- 共有スペース: `spaces/{持ち主のuid}`（1つだけ）
  - アプリを使うのはホスト（持ち主）だけ。ほかの人は **Discord のチャット上のボタン** で ○△ とメモだけを使う
  - Discord: `functions/discord.js`（Cloud Functions の `discord`。Discord の Interactions Endpoint）。コマンドは /日程（みんなに見えるパネル：「候補日」＝スコア上位5日。1行目に「📅 カレンダーで開く」だけを置いて目立たせ、2行目に ○△を付ける／だれが何？／メモ／最新にする）、/メモ（本人だけに見えるメモ一覧。書く・編集・削除はモーダル）、/連携（ホスト用）。ボットのトークンはサーバーに置かない（コマンド登録の1回だけ、持ち主のPCで `node discord-setup.js` に貼る）
  - Discord で初めて操作した人は、表示名（サーバーのニックネーム優先）で名簿に自動追加（`members/d_DiscordのID`）。名前はホストがあとで変えられ、上書きしない。/連携 を実行した人はホスト（`members/host`）として扱う
  - 連携: メンバー画面で連携コード（8文字・30分有効）を作り、Discord で `/連携 コード:…`。サーバーが `discordGuilds/{サーバーID}` と `spaces` の `discordGuild` を両方確かめる。解除はアプリから
  - Discord の中で開く画面（アクティビティ）: `activity/`（GitHub Pages で配信し、Discord の中継 discordsays.com を通して表示）。アプリと同じカレンダー（「○△を変更する」→タップ・なぞる）・スコア順・共有メモ。パネルの「📅 カレンダーで開く」（返事の type 12）か、Discord のアプリ起動メニューから開く
    - 通信はすべて `discord` 関数を通す（URL Mapping: `/` → `urasou17.github.io/my-planner/activity`、`/api` → `asia-northeast1-my-planner-808b1.cloudfunctions.net/discord`。画面からは `/.proxy/api/…` を先に試し、だめなら `/api/…`）。中身は `functions/activity.js`（/token・/state・/marks・/memo-save・/memo-delete）
    - ログイン: Discord の authorize（scope: identify, guilds.members.read）の code をサーバーでクライアントシークレット（Firebase のシークレット `DISCORD_CLIENT_SECRET`）と交換し、そのサーバーのメンバーか・連携済みかを確かめて、署名付きの通行証（12時間）を渡す。以後は通行証の人の ○△ と、その人のメモ（ホストは全部）だけ変えられる
    - `activity/discord-sdk.js` は `@discord/embedded-app-sdk` を1つのファイルにまとめたもの（MIT）。手で書き換えない。版を上げるときは作業用フォルダで npm install と esbuild でまとめ直す
    - `activity/index.html` の `activity.css?v=…`・`activity.js?v=…`（と activity.js の中の `discord-sdk.js?v=…`）も、変えたら版番号を上げる
    - `discord-setup.js` はコマンドをまとめて上書きするとき、アクティビティの起動コマンド（type 4）を残す
  - Discord の「○△を付ける」は「○の日／△の日」の2つの選択メニュー（今の印が選ばれた状態で出る。外すと なし。25日まで）。チャンネルのパネルは「🔄 最新にする」で更新
  - **印は ○ と △ だけ**。付けていない日は「なし」＝×扱い（以前に付けた "x" も なし として扱う。データは消さない）。数は ○・△・なし（＝名簿の人数−○−△）
  - **スコア順**: なし（×扱い）が少ない順 → △が少ない順 → 日付の早い順（アプリ・Discordの中の画面・Discordのパネルで同じ）
  - 日程調整: 候補日はホストだけ追加・編集・削除。追加はカレンダーで複数の日をまとめて選ぶ（タップ・なぞる、月をまたいでOK）、編集は1日ずつ。○△は各自が自分の分だけ。うっかり変わらないよう「○△を変更する」を押している間だけ変えられる（「変更を終える」か画面を離れると元に戻る）。表示は「カレンダー」（初期。候補日をタップで なし→○→△→なし、指でなぞると同じ印をまとめて付ける。指を離したときに保存）と「スコア順」（過ぎた日は下）
  - 共有メモ: だれでも追加。編集・削除は書いた人とホスト
  - ログアウトは設定（⚙）の一番下

## 動かし方・確認のしかた
- ビルドは不要。HTML/CSS/JavaScript をそのまま配信する。
- ローカル確認: `python3 -m http.server 8000` → http://localhost:8000/
  - `localhost` は Firebase の承認済みドメインに最初から入っているので、ローカルでもログインできる。
- クラウドの開発環境などで Google に接続できない場合は、Playwright で `https://www.gstatic.com/firebasejs/...` へのリクエストを差し替え、偽の Firebase（ログイン済み・メモリ上に保存）で画面と操作を確認する。
- 変更後に確認すること:
  - 開くと日程調整。下のタブで画面が切り替わり、再読み込みしても最後に開いたタブが残る
  - 日程調整のカレンダー: 「変更する」を押す前はタップしても変わらない。押したあとはタップで なし→○→△→なし と切り替え、マウスでも指でもなぞってまとめて付けられる。スコア順の並び（なしが少ない→△が少ない→日付）
  - 候補日の追加: カレンダーで複数選んでまとめて追加。既にある日・過ぎた日は選べない
  - 共有メモ: 追加・長押しで編集・削除。押すと本文が改行どおりに開く
  - メンバー: 名簿の名前変更／外す・Discord連携コード・連携解除
  - 長押し: マウスでもタッチでもメニューが出る。短く押す・指を動かす（スクロール）では出ない。指を離したときにメニューのボタンが押されない
  - 削除はどこから行っても確認が出る
  - `<b>` などの文字を入力しても、そのまま文字として表示される
  - ライト／ダーク、スマホ縦・横（360×640 も）、PC で表示が崩れない
  - 設定: 書き出し（件数が出る）・自分用のデータを消す（確認に件数と「元に戻せません」。共有スペースは消えない）・ログアウト
  - Discord 側は `cd functions && npm test`（偽のデータベースで、署名・/連携・○△・メモ・名簿の自動追加、アクティビティの通行証・○△・メモを試す）。本物の Discord での確認は持ち主にお願いする
  - Discord の中の画面（activity/）: 偽の Discord SDK に差し替え、本物の `functions/activity.js` を偽のデータベースで動かして、スマホ（タッチでなぞる）・PC（マウス）・明暗で操作を確かめる
- 日付で結果が変わる画面テストは、Playwright の `page.clock` で日時を固定して試す
- 持ち主のPC（Windows）: `ダウンロード\my-planner-git` がリポジトリの写し（Git あり。push はブラウザで GitHub にログイン済み）。反映（`firebase deploy`）はそこで `git pull` してから行う。クラウドの作業環境からはタグを push できないので、タグはこのPCから付ける

## ファイル構成
- `index.html` … 画面の骨組み（ログイン前の画面、日程調整・追加・共有メモ・メンバー・設定、下のタブ、候補日・メモ・名簿の編集ダイアログ、長押しメニュー）
- `style.css` … 見た目（色は `:root` の変数）
- `app.js` … 動き（ログイン、共有スペースの読み書き、日程調整のカレンダー、候補日の追加、共有メモ、名簿と Discord 連携、以前のデータの書き出し・削除）
- `firestore.rules` … Firestore のアクセス制限
- `firestore.indexes.json` … 索引（今は使っていない）
- `activity/` … Discord の中で開く日程調整の画面（`index.html`, `activity.js`, `activity.css`, まとめた部品 `discord-sdk.js`）
- `functions/` … サーバー側プログラム（`index.js` はつなぐだけ。Discord は `discord.js`、Discord の中の画面の受け口は `activity.js`、Discord の公開値は `discord-config.js`、コマンド登録は `discord-setup.js`、テストは `test/`）
- `firebase.json`, `.firebaserc` … `firebase deploy` 用の設定
- `manifest.webmanifest`, `icons/` … スマホのホーム画面に追加したときの名前とアイコン
- `DISCORD_ONLY_PLAN.md` … Discord だけにする作業の指示書（全部終わったら消す）

## データ構造（Firestore）
- `spaces/{ホストのuid}` … 共有スペース（`hostUid`, `name`, `createdAt`。Discord: `discordCode`, `discordCodeAt`: 連携コード／`discordGuild`: 連携したサーバーのID／`hostDiscordId`: /連携 した人。古い `inviteKey` は使っていない）
  - `members/{id}` … 名簿（`name`, `order`）。ホスト自身は `members/host`。Discord から自動で入った人は `d_DiscordのID`（`discordId` あり）
  - `dates/{id}` … 候補日（`date`, `note`, `answers`: { 名簿のID: "o" / "t" }。無い＝なし（×扱い）。以前の "x" が残っていても なし として扱う）
  - `memos/{id}` … 共有メモ（`title`, `body`, `createdBy`: 名簿のID, `createdAt`, `updatedAt`）
- `discordGuilds/{DiscordのサーバーID}` … どの共有スペースにつながっているか（`sid`）。サーバーだけが使う
- 以前のもの（消す予定・もう使っていない）: `users/{uid}/...`（タスク・予定・お金・勤怠など。設定のボタンで消す）、`system/...`・`status/notify`（以前の通知・勤怠・掲示板の記録。サーバーだけが書いていた）
- データの形を変えると、すでに入っている候補日やメモが表示されなくなる可能性がある。変えるときは古い形のデータも読めるようにし、持ち主に説明すること。

## ルール
- Firebase SDK は CDN（`https://www.gstatic.com/firebasejs/13.4.0/...`）から読み込む。バージョンを上げるときは app・auth・firestore の3つとも同じ番号にそろえる。
- `firebaseConfig` の値は書き換えない（公開して問題ない値。安全性は Firestore のルールで守る）。
- アプリ本体は npm やビルドツールを使わない構成を保つ（npm を使うのは `functions/` だけ）。必要になったら先に相談する。例外: `activity/discord-sdk.js` は持ち主の了承（「やってみよう」）のうえで、npm の部品をまとめたファイルを置いている（配信にビルドは不要）。
- 入力された文字は必ず `textContent` で表示する（`innerHTML` を使わない）。
- 画面の文言はすべて日本語。日付は「12/15(月)」の形で表示する。
- 計画や進捗のメモ用ファイル（TODO.md など）は作らない。記録はコミットメッセージに残す（例外: 持ち主が置いた作業の指示書。終わったら消す）。
- `index.html` の `style.css?v=…` と `app.js?v=…` の版番号は、公開（push）するたびに必ず新しくする（両方同じ番号。例: `20261212-2`）。古いファイルが端末に残って、新旧が混ざるのを防ぐため。
- ほかの機能を足し直したくなったら、タグ `before-discord-only` の形を参考にする（持ち主の判断で外したので、足す前に相談する）。

## 失敗から学んだこと
（AIが同じ間違いをしたら、ここに1行ずつ追加していく）
- 画像だけのメッセージに英語で返答してしまった（3回）。画像だけ・英語の画面を見た直後でも、返答は必ず日本語で書く。
- 関数の反映が「Container Healthcheck failed」でログも出ずに失敗した原因は、支出上限（spend cap）が¥0で発動していたこと。コードや場所を疑う前に、Firebase の「使用量と請求額」で上限を確認する。
- 公開後、iPhone で新しい index.html と古い app.js が混ざって動かなくなった。公開のたびに版番号（`?v=`）を上げる。
- 持ち主のPCの `my-planner-main`（zip を展開したもの）が古い版のままで、そこから反映すると古い関数に戻るところだった。反映の前に、PCの写しが main と同じかを確かめる（今は `my-planner-git` で `git pull`）。
