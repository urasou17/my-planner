# my-planner

自分専用のスケジュール・タスク管理アプリです。Googleアカウントでログインすると、スマホとPCで同じ内容を見られます。

- 公開URL: https://urasou17.github.io/my-planner/
- できること: タスク（チェックリスト・繰り返し）、予定（色分け・繰り返し）、バイトのシフトと給料の見込み、スケジュール（1日／7日）、カレンダー、メモ、検索、通知（タイミングを選べる）、共有スペース（日程調整・共有メモ）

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
1. **匿名ログインを有効にする**: Firebase コンソール → 構築 → Authentication →「ログイン方法」→「新しいプロバイダを追加」→「匿名」→ 有効にして保存（ゲストが名前を選ぶだけで参加するため）
2. **アクセス制限を反映する（Windows のコマンドプロンプト）**: このリポジトリのフォルダで `firebase deploy --only firestore`
