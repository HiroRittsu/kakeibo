# PRのコメントから家計簿をリリースする

リポジトリの所有者が、マージ済みのPRに `/release` とだけコメントすると、GitHub Actionsで本番Workerがデプロイされます。新しく投稿したPRの通常コメントが対象です。Issueのコメント、レビューコメント、コメントの編集ではデプロイされません。

## 最初に設定する

1. このワークフローを既定ブランチ（現在は `main`）まで取り込みます。PRを `develop` にマージしただけでは、コメントが処理されません。[GitHub公式: コメントで実行されるワークフロー](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#issue_comment)
2. 本番に出すブランチを決めます。既定は `main` です。`develop` へのマージ後に本番へ出す場合だけ、GitHubの **Settings → Secrets and variables → Actions → Variables** でリポジトリ変数 `RELEASE_BRANCH` に `develop` を設定します。他のブランチ名を設定すると、デプロイは止まります。
3. CloudflareでCI用APIトークンを作ります。対象は家計簿があるアカウントに絞ります。権限は、Workerをデプロイするための **Workers Scripts: Edit** と、リモートDBにマイグレーションを適用するための **D1: Edit** を指定します。Global API Keyは使いません。[Cloudflare公式: GitHub Actionsの認証設定](https://developers.cloudflare.com/workers/ci-cd/external-cicd/github-actions/) / [D1のAPIトークン権限](https://developers.cloudflare.com/d1/best-practices/import-export-data/)
4. GitHubの **Settings → Environments** で `production` を作ります。その環境のSecretsに `CLOUDFLARE_ACCOUNT_ID` と `CLOUDFLARE_API_TOKEN` を追加します。環境にデプロイ元の制限を設定する場合は、このワークフローが起動する既定ブランチを許可します。必要なら、本番デプロイ前の承認も設定できます。[GitHub公式: デプロイ環境と保護ルール](https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments)
5. プランによって環境のSecretsが使えない場合は、リポジトリ所有者だけがワークフローと本番ブランチを管理できることを確認したうえで、同名の値を **Settings → Secrets and variables → Actions → Secrets** に登録します。この場合、環境の承認は使えません。値はチャット、コメント、ソース、ログに書かないでください。

## リリースする

1. PRの差分とテスト結果を確認して、本番に出すブランチへマージします。別リポジトリのブランチから作ったPRは対象外です。
2. 所有者は、このPRの **Conversation** に通常コメントとして `/release` と投稿します。GitHubの **Actions → Release Kakeibo** を開き、結果を確認します。
3. マージされたコミットが本番ブランチの先頭と一致すると、そのコミットだけが取得されます。デプロイの直前にも一致するか確認されます。その間に別のPRがマージされて先頭が変わった場合は、デプロイされません。新しい先頭に対応するPRから改めて実行してください。
4. 同時に実行される本番デプロイは1件だけです。新しいリクエストで待機中の実行が置き換わる場合があります。デプロイ中の実行は中断されません。[GitHub公式: 同時実行の制御](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#concurrency)
5. `./deploy.sh` に従い、リモートD1にマイグレーションが適用され、モバイル画面がビルドされてから、統合Workerがデプロイされます。成功後は、[Workerのヘルスチェック](https://kakeibo.zq1012noza.workers.dev/health) と通常のログインを確認します。

初回設定では、このワークフローを使うリリース対象のPRが本番ブランチへマージされていることを確認します。単なるブランチへの直接コミットは、`/release` の対象になりません。ダミーMCPの設定と有効化は、リリースとは別に行います。

## 本番を変更せずに条件を確認する

リポジトリのルートで、次を実行します。GitHubとCloudflareには接続されません。

```sh
node --test scripts/release-gate.test.mjs
```
