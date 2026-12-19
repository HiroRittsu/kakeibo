# workers.dev でAPIと画面を同じWorkerにまとめる

## 目的

APIと画面（`apps/mobile/dist`）は、`pages.dev` と `workers.dev` に分けず、`https://kakeibo.zq1012noza.workers.dev` の単一Workerから配信されます。

## 前提

- CloudflareアカウントでWorkersとD1の `kakeibo` データベースを使える。
- Google OAuthクライアントの設定を編集できる。

## Workerの設定

1. Workerに `kakeibo` という名前を付けます。
2. Worker Assetsの配信元に `../mobile/dist` を設定します。
3. fetchハンドラで、APIへのリクエストはHonoに、それ以外はAssetsに振り分けられます。
4. SPAのURLに対応するファイルがなければ、`index.html` が返されます。

## Google OAuthの事前設定

OAuthクライアントの「Authorized redirect URI」に次のURLを追加します。

- `https://kakeibo.zq1012noza.workers.dev/auth/google/callback`

旧URLを使っている場合は、新URLでログインできることを確認してから旧URLを削除します。

## デプロイ

リポジトリのルートで次のコマンドを実行します。

```bash
./deploy.sh
```

スクリプトの実行後、次の変更が順番に反映されます。

1. リモートのD1にマイグレーションが適用されます。
2. モバイル画面がビルドされます。`VITE_API_BASE_URL` の既定値は `https://kakeibo.zq1012noza.workers.dev` です。
3. APIと画面が一つのWorkerとしてデプロイされます。

## 動作確認

1. `https://kakeibo.zq1012noza.workers.dev/health` にアクセスし、`{"ok":true}` が返ることを確認します。
2. `https://kakeibo.zq1012noza.workers.dev/` を開き、アプリが表示されることを確認します。
3. iOSのSafariとChromeで、それぞれGoogleログインできることを確認します。
4. ログイン後、`GET /auth/session` で `200` と `session.status=ready` が返ることを確認します。
5. ログイン後、`/bootstrap` と `/sync` の両方が成功することを確認します。

## 失敗時に確認すること

1. `GOOGLE_CLIENT_ID` と `GOOGLE_CLIENT_SECRET` をWorker `kakeibo` に設定したか確認します。
2. Google OAuthの戻り先が「Google OAuthの事前設定」に記載したURLと一致するか確認します。
3. Workerに設定した `APP_ORIGIN` と `ALLOWED_ORIGINS` が、`wrangler.jsonc` の `vars` と一致するか確認します。

## 元の構成に戻す手順

1. 旧Workerが残っている場合は、`VITE_API_BASE_URL` に旧URLを指定して画面を再ビルドします。
2. Google OAuthの戻り先を旧URLに戻します。
3. 旧Workerを再デプロイします。
