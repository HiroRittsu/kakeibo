# PRのコメントから家計簿をリリースする

リポジトリの所有者が、`main` にマージしたPRの **Conversation** に `/release` とだけ投稿すると、GitHub Actionsで本番のWorkerがデプロイされます。Issueのコメント、レビューコメント、コメントの編集ではデプロイされません。

## 最初に設定する

1. ワークフローのPR #4を既定ブランチの `develop` にマージします。GitHubは既定ブランチのワークフローでコメントを処理します。**ワークフローは `develop`、本番に出すコードは `main`** です。[GitHub公式: コメントで実行されるワークフロー](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#issue_comment)
2. CloudflareでCI用APIトークンを作ります。対象は家計簿があるアカウントに絞ります。権限は、Workerをデプロイするための **Workers Scripts: Edit** と、リモートDBにマイグレーションを適用するための **D1: Edit** を指定します。Global API Keyは使いません。[Cloudflare公式: GitHub Actionsの認証設定](https://developers.cloudflare.com/workers/ci-cd/external-cicd/github-actions/) / [D1のAPIトークン権限](https://developers.cloudflare.com/d1/best-practices/import-export-data/)
3. GitHubの **Settings → Environments** で `production` を作り、その環境のSecretsに `CLOUDFLARE_ACCOUNT_ID` と `CLOUDFLARE_API_TOKEN` を追加します。環境にデプロイ元の制限を設定する場合は、ワークフローが起動する `develop` を許可します。本番に出るコードは、ワークフロー内で `main` に限定されます。[GitHub公式: デプロイ環境と保護ルール](https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments)
4. プランによって環境のSecretsが使えない場合は、リポジトリ所有者だけがワークフローと本番ブランチを管理できることを確認し、同名の値を **Settings → Secrets and variables → Actions → Secrets** に登録します。この場合、環境の承認は使えません。値はチャット、コメント、ソース、ログに書かないでください。

## リリースする

1. 対象の変更を `develop` にマージします。初回にダミーMCPも含める場合は、レビュー後にPR #2を `develop` にマージします。ダミーMCPの有効化は別途行います。
2. `develop` から `main` へのリリースPRを開き、差分とテスト結果を確認してマージします。他リポジトリのブランチから作ったPRや、`main` への直接コミットは対象外です。
3. 所有者は、手順2でマージしたPRに `/release` と投稿します。マージされたコミットが `main` の先頭にある場合だけ、そのコミットがデプロイされます。デプロイ処理の開始前にも先頭が確認されます。別のPRが先にマージされて先頭が変わった場合は、新しい先頭に対応するPRから実行します。
4. `./deploy.sh` に従い、モバイル画面がビルドされ、リモートD1にマイグレーションが適用されてから、Workerがデプロイされます。ビルドに失敗した場合、D1マイグレーションは始まりません。
5. **Actions → Release Kakeibo** の実行結果を開きます。公開されたGit SHAとCloudflare WorkerのバージョンIDは、実行の **Summary** に記録されます。ヘルスチェックに失敗しても、公開済みのバージョンは確認できます。ヘルスチェックが成功したら、通常のログインも確認します。

本番デプロイは同時に1件ずつ実行されます。新しいリクエストによって待機中の実行が置き換わる場合がありますが、デプロイ中の実行は中断されません。[GitHub公式: 同時実行の制御](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#concurrency)

## 元のコードに戻す

問題のある変更を取り消すPRを `main` にマージし、そのPRに `/release` と投稿します。取り消した内容は `develop` にも反映します。**すでに適用されたD1マイグレーションは自動で取り消されません。** 元のコードが現在のDB構造で動かない場合は、先に互換性を保つ修正やDBの復旧手順を用意します。

## 本番を変更せずに確認する

リポジトリのルートで次を実行します。GitHubとCloudflareには接続されません。

```sh
node --test scripts/release-gate.test.mjs scripts/release-summary.test.mjs
```
