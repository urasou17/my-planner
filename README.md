# my-planner

自分専用のスケジュール・タスク管理アプリです。Googleアカウントでログインすると、スマホとPCで同じ内容を見られます。

- 公開URL: https://urasou17.github.io/my-planner/
- できること: タスクの追加・完了・編集・削除、期限ごとの自動仕分け（期限切れ／今日／これから／期限なし／完了）

## スマホのホーム画面に追加する
- iPhone（Safari）: 共有ボタン →「ホーム画面に追加」
- Android（Chrome）: メニュー（︙）→「ホーム画面に追加」

## Firebase の設定（最初に1回だけ）
1. **Googleログインを有効にする**: Firebase コンソール → 構築 → Authentication →「始める」→ ログイン方法で「Google」を選び、有効にして保存
2. **公開URLを許可する**: Authentication →「設定」→「承認済みドメイン」→「ドメインを追加」で `urasou17.github.io` を追加
3. **データベースを作る**: 構築 → Firestore Database →「データベースを作成」→ 場所は `asia-northeast1（東京）`、「本番環境モード」で作成
4. **アクセス制限を設定する**: Firestore Database の「ルール」タブに、このリポジトリの `firestore.rules` の中身を貼り付けて「公開」
