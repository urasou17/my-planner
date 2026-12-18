# my-planner を「Discord の日程調整・共有メモ」だけにする（2026-12-18 決定）

持ち主の判断で my-planner はやめる。**Discord と連携する機能（/日程・/メモ・/連携、Discord の中のカレンダー画面）と、それを動かすためのホストの「共有スペース」画面だけを残し、ほかはすべて外す。** これより前の改修の設計メモ（my-planner-v2-spec）はこの決定で古くなったので、そちらには従わない。

## 1. 残すもの
- **Discord 側**: `functions/discord.js`（/日程・/メモ・/連携・ボタン・モーダル）、`functions/activity.js` と `activity/`（Discord の中のカレンダー画面）、`functions/discord-config.js`・`discord-setup.js`。関数名 `discord` と URL は変えない（Discord の Developer Portal の設定をやり直さずに済むように）。
- **ホストの画面**: Google ログインと、共有スペースの画面（日程調整・候補日の追加・メモ・メンバー：名簿の名前変更／外す・Discord の連携コード・連携解除）。**アプリを開いたら、最初から共有スペースの画面が出る**ようにする（個人用の画面との切り替えはなくす）。
- **データ**: `spaces/...` と `discordGuilds/...`。
- 秘密の値 `DISCORD_CLIENT_SECRET`。料金プランは Blaze のまま（Cloud Functions に必要）、支出の上限100円もそのまま。

## 2. 外すもの
- **画面**: ホーム・カレンダー・スケジュール・追加（タスク・予定・メモ）・お金・メモ・検索・通知の設定・バイト・時間割・勤怠・Claude × Muse 掲示板（メモタブの長押し）・設定画面のうち共有スペースに関係のない項目。個人用と共有スペースの切り替え。
- **通知**: Web プッシュ通知のしくみ一式（`firebase-messaging-sw.js`、通知の許可、Cloud Tasks での予約、60分ごとの予約、無料の範囲で止めるしくみ・`status/notify`、`VAPID_KEY`）。すでに入っている Service Worker は、アプリを開いたときに登録を外す。
- **サーバー**: 通知・勤怠（`kintai`・`kintaiWeekly`）・掲示板（`board`・`boardWatch`）・お金に関わる Cloud Functions と、そのためのコード（`lib.js` の該当部分、`kintai.js`、`kintai-parse.js`、`board.js` とそのテスト）。消した関数は、デプロイのときに Firebase からも削除する（関数名の一覧を持ち主に示す）。
- **秘密の値**: `KINTAI_ID`・`KINTAI_PASSWORD`・`GITHUB_BOARD_TOKEN`。持ち主に `firebase functions:secrets:destroy` で消してもらう（特に勤怠のIDとパスワードは、使わなくなったら残さない）。
- **README・CLAUDE.md**: 残す機能だけの説明に書き直す。

## 3. 自分用のデータ：書き出してから消す
`users/{持ち主のuid}/...` の下（タスク・予定・バイト・授業・お金・メモ・勤怠の記録・通知の登録など）が対象。消すと元に戻せないので、次の順で進める。
1. **書き出しボタンを足して公開する**: 設定に「自分用のデータを書き出す」を置き、`users/{uid}` の下を全部読んで、1つの JSON ファイルとしてダウンロードさせる（件数も画面に出す）。
2. **持ち主が書き出して中身を確かめる**: ファイルを開き、件数が合っているかを見てもらう。ここで持ち主の「確かめた」を待つ。
3. **機能を外して公開する**: 2章のとおり外す。このとき設定に「自分用のデータを消す」を1回だけ使うボタンとして残す（確認の画面で、消すものの件数を出し、「元に戻せません」と書く）。
4. **持ち主が消す**: ボタンで `users/{uid}` の下を消す。消し終わったら、そのボタンも外して公開する。
5. **ルールを締める**: `firestore.rules` を、`spaces/...`（ホストだけが読み書き）と、サーバーだけが使う `discordGuilds/...` だけにし、`users/...` は読み書きできないようにする。

## 4. 進め方
- 外す前に、今の main にタグ `before-discord-only` を付けて push する（あとで戻したくなったとき用）。
- 公開（push）は持ち主が「公開して」と言ってから。
- 外したあと、/日程・/メモ・Discord の中のカレンダー・ホストの候補日の追加・連携コード が今までどおり動くかを確かめる（`functions` のテストと、画面のテスト）。
- このファイル（`DISCORD_ONLY_PLAN.md`）は、作業が全部終わったら消してよい。

## 5. 持ち主の作業
1. 3章の2: 書き出した JSON を確かめる
2. `firebase deploy --only firestore,functions`（消す関数を聞かれたら、2章の一覧のとおり消す）
3. 3章の4: 自分用のデータを消すボタンを押す
4. 秘密の値を消す: `firebase functions:secrets:destroy KINTAI_ID`、`KINTAI_PASSWORD`、`GITHUB_BOARD_TOKEN`
5. GitHub の「Fine-grained tokens」で、掲示板用の鍵（`muse-board` 用）を削除する。`muse-board` リポジトリ自体を残すか消すかは自由
6. Discord の Developer Portal の設定は変えなくてよい
