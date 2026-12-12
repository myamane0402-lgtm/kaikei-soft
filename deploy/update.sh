#!/usr/bin/env bash
# クラブ会計 — 最新版に更新（git pull → systemd ユニットの再設置 → 再起動）
#
# データ（data/）とAPIキー（data/.env）はそのまま残ります。
set -euo pipefail
# shellcheck source=deploy/common.sh
. "$(dirname "${BASH_SOURCE[0]}")/common.sh"

cd "${APP_DIR}"
c_head '最新のプログラムを取得'
git pull --ff-only

c_head 'Node.js の確認'
need_node

c_head 'サービスを入れ直して再起動（要sudo）'
prepare_data_dir
install_unit
restart_and_check
echo
print_urls
print_admin_password
c_ok '更新が終わりました。開いている画面は、一度読み込み直してください。'
