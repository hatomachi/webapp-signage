# デプロイ＆セットアップガイド（webapp-signage）

`webapp-signage`（静的 PWA）× データリポジトリ（GitHub Private Repo）を立ち上げる手順です。

---

## STEP 1: GitHub リポジトリ作成・push

GitHub の [New repository](https://github.com/new) で、**README / .gitignore を付けず空のまま** 2つ作成します。

1. **`<your-data-repo>`**（**Private 必須**：`board.json` / `themes.json` / `feedback.json` 用）
2. **`webapp-signage`**（Public / Private どちらでも可：PWA アプリ本体用）

作成後、各ディレクトリでリモートを設定して push します：

```bash
# 1) データリポ（Private）
cd /path/to/<your-data-repo>
git remote add origin https://github.com/<your-owner>/<your-data-repo>.git
git branch -M main
git push -u origin main

# 2) アプリリポ（webapp-signage）
cd /path/to/webapp-signage
git remote add origin https://github.com/<your-owner>/webapp-signage.git
git branch -M main
git push -u origin main
```

---

## STEP 2: 静的ホスティングへデプロイ

### パターンA: Cloudflare Pages（外出先スマホ向け）

1. [Cloudflare ダッシュボード](https://dash.cloudflare.com/) → **Workers & Pages** → **作成** → **Pages** → **Git に接続**。
2. **`webapp-signage`** を選択してセットアップ開始。
3. ビルド設定：
   - **プロジェクト名**: `webapp-signage`（公開URL例: `https://webapp-signage.pages.dev`）
   - **本番環境ブランチ**: `main`
   - **フレームワークプリセット**: `None`
   - **ビルドコマンド**: （空欄）
   - **ビルド出力ディレクトリ**: `public`
   - **環境変数**: 不要（PAT は各端末ブラウザの `localStorage` に保存）
4. **保存してデプロイ**。以降、`webapp-signage` へ `git push` するたびに自動反映されます。

### パターンB: nginx 等の静的 Web サーバー（社内 EC2 等）

`public/` 配下をそのままドキュメントルートに配置するだけで動作します。同一オリジンに `board.json` / `themes.json` を置けば PAT 未設定でも相対 fetch で表示できます。

---

## STEP 3: Fine-grained PAT を発行

1. GitHub の [Personal Access Tokens (Fine-grained)](https://github.com/settings/tokens?type=beta) を開く。
2. **Generate new token**：
   - **Token name**: `webapp-signage-mobile`
   - **Expiration**: 任意（例: 1年）
   - **Repository access**: **Only select repositories** → **`<your-data-repo>`** のみ選択
   - **Repository permissions**: **Contents** → **`Read and write`**
3. 生成された `github_pat_...` を控える。

---

## STEP 4: スマホ・タブレットで PWA 化 ＆ 連携設定

1. Safari で公開 URL を開く。
2. 共有メニュー → **「ホーム画面に追加」**（アイコン名: `朝刊看板`）。
3. ホーム画面から起動 → **「GitHub 連携を設定」** をタップ：
   - Owner: `<your-owner>`
   - Private Repo 名: `<your-data-repo>`
   - Branch: `main`
   - PAT: STEP 3 の `github_pat_...`
4. **「接続テスト」** で `board.json / themes.json / feedback.json` が OK になることを確認 → **「保存して同期」**。
5. 確認ポイント：
   - モバイル回線（Wi-Fi オフ）で朝刊・ご本尊が即表示されるか。
   - カードタップ → 4ボタン押下でデータリポに `feedback.json` の commit が入るか。
   - データリポを更新・`git push` → アプリの「再読込」または復帰で即反映されるか。

---

## STEP 5: 定期 AI 更新ジョブを push 対応にする

データリポジトリを更新する定期実行（cron / AI 自動化）では、以下の手順を組み込みます：

- **作業開始前**: データリポジトリで `git pull --rebase`（端末からの `feedback.json` commit を取り込む）
- **更新完了後**: `git add board.json themes.json`（変更ファイルのみ）→ `git commit -m "chore(signage): daily board update"` → `git push`

---

## STEP 6: 既存ローカル配信サーバがある場合の停止（任意）

実機で Cloudflare Pages + PAT の安定動作を確認できたら、既存の常駐配信サーバを停止して問題ありません。
