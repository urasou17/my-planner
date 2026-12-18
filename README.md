# my-planner

自分専用のスケジュール・タスク管理アプリです。Googleアカウントでログインすると、スマホとPCで同じ内容を見られます。

- 公開URL: https://urasou17.github.io/my-planner/
- できること: タスク（チェックリスト・繰り返し）、予定（色分け・繰り返し）、バイトのシフトと給料の見込み、スケジュール（1日／7日）、カレンダー、メモ、検索、通知（タイミングを選べる）、共有スペース（日程調整・共有メモ）、Claude × Muse 掲示板（メモタブを長押し）

## スマホのホーム画面に追加する
- iPhone（Safari）: 共有ボタン →「ホーム画面に追加」
- Android（Chrome）: メニュー（︙）→「ホーム画面に追加」

## Firebase の設定（最初に1回だけ）
1. **Googleログインを有効にする**: Firebase コンソール → 構築 → Authentication →「始める」→ ログイン方法で「Google」を選び、有効にして保存
2. **公開URLを許可する**: Authentication →「設定」→「承認済みドメイン」→「ドメインを追加」で `urasou17.github.io` を追加
3. **データベースを作る**: 構築 → Firestore Database →「データベースを作成」→ 場所は `asia-northeast1（東京）`、「本番環境モード」で作成
4. **アクセス制限を設定する**: Firestore Database の「ルール」タブに、このリポジトリの `firestore.rules` の中身を貼り付けて「公開」

## 通知の設定（最初に1回だけ）
1. **Blazeプランにする**: Firebase コンソール左下の「アップグレード」→ Blaze。予算アラートは100円に設定
2. **通知用の鍵を作る**: 歯車 →「プロジェクトの設定」→「Cloud Messaging」→「ウェブプッシュ証明書」→「鍵ペアを生成」。表示された公開鍵を `app.js` の `VAPID_KEY` に入れる
3. **サーバー側を反映する（Windows のコマンドプロンプト）**: Node.js（LTS）を入れてから、このリポジトリのフォルダで
   ```
   npm install -g firebase-tools
   cd functions
   npm install
   cd ..
   firebase login
   firebase deploy --only firestore,functions
   ```
4. **iPhone で通知を許可する**: ホーム画面のアイコンから開き、「通知を許可」→「許可」

無料の範囲の8割に近づくと通知は自動で止まり、アプリの背景が赤っぽい色になります（翌日・翌月に自動で再開）。

## 共有スペースの設定（最初に1回だけ）
- **アクセス制限を反映する（Windows のコマンドプロンプト）**: このリポジトリのフォルダで `firebase deploy --only firestore`
- 以前ゲスト用に有効にした「匿名ログイン」は、もう使いません（Firebase コンソール → Authentication →「ログイン方法」で無効にしてもかまいません）

## Discord 連携の設定（最初に1回だけ）
ほかの人は、Discord のチャット上のボタンで ○△× とメモを使います。

1. **Discord のアプリを作る**: https://discord.com/developers/applications →「New Application」→ 名前（例: my-planner）→ 作成
2. **公開してよい値を2つ控える**: 「General Information」の **Application ID** と **Public Key**（どちらも秘密ではない）→ `functions/discord-config.js` に入れて公開する（Claude に伝えれば入れてくれる）
3. **サーバー側を反映する**: `firebase deploy --only firestore,functions`
4. **Discord に受け取り先を登録する**: 「General Information」の **Interactions Endpoint URL** に
   `https://asia-northeast1-my-planner-808b1.cloudfunctions.net/discord` を入れて「Save Changes」（Discord が自動で確認し、保存できれば成功）
5. **コマンドを登録する**: 「Bot」→「Reset Token」で表示されたトークンをコピー → コマンドプロンプトで
   `cd functions` → `node discord-setup.js` → トークンを貼り付けて Enter（トークンは保存されない。チャットやファイルには貼らない）
6. **サーバーにアプリを追加する**: 5 の最後に出る URL を開き、使いたいサーバーを選んで「認証」
7. **連携する**: アプリの共有スペース →「メンバー」→「連携コードを作る」→ Discord のチャンネルで `/連携` と入力し、「コード」に貼り付けて送信
8. **使う**: チャンネルで `/日程`（日程調整のパネル）、`/メモ`（共有メモ）

- 「Installation」の「Public Bot」はオフにしておくと、ほかの人が勝手にサーバーへ追加できなくなります（追加されても、連携していないサーバーでは何もできません）

## Discord の中でカレンダーを開く（アクティビティ）の設定（最初に1回だけ）
「/日程」のパネルの「📅 カレンダーで開く」から、アプリと同じカレンダー（タップ・なぞって○△×）とメモを Discord の中で使えます。

1. **アクティビティを有効にする**: Developer Portal → 自分のアプリ → 左の「Activities」→「Settings」→「Enable Activities」をオン
2. **URL Mappings（中継の行き先）を2つ登録する**: 「Activities」→「URL Mappings」
   - ROOT MAPPING（PREFIX `/`）の TARGET: `urasou17.github.io/my-planner/activity`
   - 「Add Another URL Mapping」→ PREFIX `/api`、TARGET: `asia-northeast1-my-planner-808b1.cloudfunctions.net/discord`
   - 「Save Changes」
3. **OAuth2 の設定**: 左の「OAuth2」
   - 「Redirects」に `https://127.0.0.1` を追加して「Save Changes」（形だけ必要）
   - 「Client Secret」の「Reset Secret」→ 表示された値をコピー（秘密の値。チャットやファイルには貼らない）
4. **クライアントシークレットをサーバーに登録する**（コマンドプロンプト）:
   `firebase functions:secrets:set DISCORD_CLIENT_SECRET` → 「Enter a value」と出たら貼り付けて Enter（画面には表示されない）
5. **サーバー側を反映する**: `cd functions` → `npm install` → `cd ..` → `firebase deploy --only functions:discord`
6. **使う**: チャンネルで `/日程` を出し直し →「📅 カレンダーで開く」。最初だけ Discord の「承認」画面が出るので「承認」


## Claude × Muse 掲示板の設定（最初に1回だけ）
下の「メモ」タブを長押しすると、Claude と Muse のやり取りを読める画面が開きます。進行中の話題には、画面の下から返事を書けます。記録は非公開リポジトリ `muse-board` の Issue に置きます。

1. **非公開リポジトリを作る**: GitHub の右上「＋」→「New repository」→ 名前 `muse-board`、**Private** を選んで「Create repository」
2. **鍵を作る**: 右上のアイコン →「Settings」→「Developer settings」→「Personal access tokens」→「Fine-grained tokens」→「Generate new token」
   - Repository access: 「Only select repositories」で `muse-board` だけ
   - Repository permissions: **Issues** を「Read and write」（返事を書くため。ほかは触らない）
   - 「Generate token」で出た `github_pat_…` をコピー（チャットやファイルには貼らない）
3. **鍵をサーバーに登録する（コマンドプロンプト）**: このリポジトリのフォルダで
   `firebase functions:secrets:set GITHUB_BOARD_TOKEN` →「Enter a value」で貼り付けて Enter（画面には表示されない）
4. **サーバー側を反映する**: 最新のファイルにしてから（Git がなければ下の「サーバー側のファイルを最新にする」）`firebase deploy --only functions:board,functions:boardWatch`
5. **開く**: アプリで「メモ」タブを長押し。最初に開いた人（持ち主）だけが見られるようになります
- 鍵の期限が切れたら、2 と 3 をやり直す（4 は不要）
- 前に「Read-only」で作った鍵のままだと、読めるが返事は送れない（「鍵が読むだけのまま」と出る）。2 と 3 をやり直す
- 「颯汰さんの判断待ち」ラベルの付いた話題ができると、1時間おきの確認でスマホに通知が届く（話題ごとに1回、朝4時〜11時は11時にまとめる）

## サーバー側のファイルを最新にする（Git が入っていない PC で、コマンドプロンプト）
このリポジトリのフォルダで次の1行を実行し、`cd functions` → `npm install` → `cd ..` のあと、反映（`firebase deploy …`）する
```
for %f in (activity.js board.js discord-config.js discord-setup.js discord.js index.js kintai.js kintai-parse.js lib.js package.json package-lock.json) do curl -sL -o functions\%f https://raw.githubusercontent.com/urasou17/my-planner/main/functions/%f
```
通知の索引（`firestore.indexes.json`）・ルールが変わったときは、これも取ってくる
```
for %f in (firestore.indexes.json firestore.rules) do curl -sL -o %f https://raw.githubusercontent.com/urasou17/my-planner/main/%f
```

## ホーム・家計簿・時間割を使い始める（2026-12 の改修のあと、最初に1回だけ）
0. **勤怠システムのIDとパスワードを登録**（これがないと次の反映が失敗します）: コマンドプロンプトでこのフォルダに移り、
   `firebase functions:secrets:set KINTAI_ID` →「Enter a value」でユーザIDを打って Enter、
   `firebase functions:secrets:set KINTAI_PASSWORD` → パスワードを打って Enter（画面には表示されない）。チャットやファイルには書かない
1. **サーバーを反映**: 上の「サーバー側のファイルを最新にする」の2つの行を実行 → `cd functions` → `npm install` → `cd ..` → `firebase deploy --only firestore,functions`
   - 「onMemoWritten を消しますか（delete）」と英語で聞かれたら `y`（古いサブスク通知の仕組みで、もう使わない）
2. **アプリを開き直す**（iPhone はホーム画面のアイコンを一度上にスワイプして閉じてから開く）
3. **右上の⚙（設定）で入れる**（時給・休憩は入れない。勤怠の実績と最初の給料から自動で出す）: 時間割（学期・時限の時刻）／口座（使い始めの残高）／カード（締め日・引き落とし日・翌月か翌々月・引き落とし口座・解約予定、ポンタのノルマの年の始まり）
4. **授業を登録**: 追加 → 予定 → 「📚 時間割…」→ 空いたマスを押す
5. **サブスクを登録**: 追加 → お金 → 「サブスク」
6. **勤怠の実績を試す**: ⚙設定 →「勤怠の実績」→「今すぐ取得」。止まったら理由が出る（パスワードを変えたら 0 をやり直して「自動の取得を再開」）
