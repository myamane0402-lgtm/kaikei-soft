#!/usr/bin/env bash
# クラブ会計 — 設定画面の「管理パスワード」を表示する／作り直す
#
#   ./deploy/admin-password.sh           # いまのパスワードを表示
#   ./deploy/admin-password.sh --reset   # 新しいパスワードに作り直す（再起動します・要sudo）
#
# 管理パスワードは、設定画面で OpenAI の APIキーやモデルを変えるときに使います。
set -euo pipefail
# shellcheck source=deploy/common.sh
. "$(dirname "${BASH_SOURCE[0]}")/common.sh"

f="${DATA_DIR}/admin-password.txt"
case "${1:-}" in
  --reset)
    rm -f "$f"
    if command -v systemctl >/dev/null 2>&1 && systemctl list-unit-files "${SERVICE_NAME}.service" >/dev/null 2>&1; then
      restart_and_check
    else
      c_warn 'サーバーを起動し直すと、新しいパスワードができます: node server/index.js'
      exit 0
    fi
    print_admin_password
    ;;
  ''|--show)
    if [ -s "$f" ]; then
      print_admin_password
    else
      c_warn "まだありません。サーバーを一度起動すると作られます: ${f}"
    fi
    ;;
  *)
    echo "使い方: $0 [--show|--reset]" >&2
    exit 2
    ;;
esac
