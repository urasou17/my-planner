# my-planner

Discord で使う **日程調整と共有メモ** です。ホスト（持ち主）はこのアプリで候補日を出し、ほかの人は Discord のチャット上のボタンで ○△ とメモを使います。

- 公開URL（ホスト用の画面）: https://urasou17.github.io/my-planner/
- できること: 日程調整（候補日・○△・スコア順）、共有メモ、メンバー（名簿・Discord連携）
- Discord 側: `/日程`（パネル）、`/メモ`、`/連携`、Discord の中で開くカレンダー（アクティビティ）
- 2026-12-18 に、それまでのタスク・予定・家計簿・勤怠・通知・掲示板は外しました。以前の形は GitHub のタグ `before-discord-only` に残っています

## スマホのホーム画面に追加する
- iPhone（Safari）: 共有ボタン →「ホーム画面に追加」
- Android（Chrome）: メニュー（︙）→「ホーム画面に追加」

## Firebase の設定（最初に1回だけ）
1. **Googleログインを有効にする**: Firebase コンソール → 構築 → Authentication →「始める」→ ログイン方法で「Google」を選び、有効にして保存
2. **公開URLを許可する**: Authentication →「設定」→「承認済みドメイン」→「ドメインを追加」で `urasou17.github.io` を追加
3. **データベースを作る**: 構築 → Firestore Database →「データベースを作成」→ 場所は `asia-northeast1（東京）`、「本番環境モード」で作成
4. **アクセス制限を設定する**: Firestore Database の「ルール」タブに、このリポジトリの `firestore.rules` の中身を貼り付けて「公開」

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
7. **連携する**: アプリの「メンバー」→「連携コードを作る」→ Discord のチャンネルで `/連携` と入力し、「コード」に貼り付けて送信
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

## サーバー側を最新にして反映する（持ち主のPC）
PC の `ダウンロード\my-planner-git` が、このリポジトリの写しです（Git が入っています）。PowerShell で:
```
cd $HOME\Downloads\my-planner-git
git pull
cd functions
npm install
cd ..
firebase deploy --only firestore,functions
```
