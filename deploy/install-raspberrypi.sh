#!/usr/bin/env bash
# クラブ会計 — Raspberry Pi へのインストールと自動起動の設定
#
#   git clone https://github.com/myamane0402-lgtm/kaikei-soft.git
#   cd kaikei-soft
#   ./deploy/install-raspberrypi.sh
#
# 追加のインストール（npm install）は要りません。Node.js 18 以上だけで動きます。
# systemd への登録に sudo を使います（必要なところだけ）。
set -euo pipefail
# shellcheck source=deploy/common.sh
. "$(dirname "${BASH_SOURCE[0]}")/common.sh"

echo "== クラブ会計 — Raspberry Pi セットアップ =="
echo "アプリの場所  : ${APP_DIR}"
echo "実行ユーザー  : ${RUN_USER}"
echo "ポート        : ${PORT}"
echo "データの保存先: ${DATA_DIR}"

c_head '1/3 Node.js の確認'
need_node
c_ok "Node.js $(node -v)"

c_head '2/3 データの置き場所を用意'
prepare_data_dir
c_ok "${DATA_DIR}"

c_head '3/3 自動起動の設定（systemd・要sudo）'
if ! command -v systemctl >/dev/null 2>&1; then
  c_warn 'systemd がない環境です。手で起動してください: node server/index.js'
  exit 0
fi
install_unit
restart_and_check

c_head '完了'
echo '電源を入れ直しても、自動で立ち上がります。'
print_urls
echo
print_admin_password
echo
echo 'AI（OpenAI）で読み取る : 設定画面から、または ./deploy/set-openai-key.sh'
echo '管理パスワードの表示   : ./deploy/admin-password.sh'
echo 'HTTPSで外から使う      : ./deploy/setup-tailscale-https.sh'
echo "状態の確認             : sudo systemctl status ${SERVICE_NAME}"
echo "ログの確認             : journalctl -u ${SERVICE_NAME} -f"
echo '更新                   : ./deploy/update.sh'
echo '自動起動の解除         : ./deploy/uninstall-raspberrypi.sh'
