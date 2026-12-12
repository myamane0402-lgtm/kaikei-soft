#!/usr/bin/env bash
# クラブ会計 — 自動起動の解除
#
# アプリのファイルとデータ（data/）は消しません。
set -euo pipefail
# shellcheck source=deploy/common.sh
. "$(dirname "${BASH_SOURCE[0]}")/common.sh"

echo '== クラブ会計 自動起動の解除 =='
sudo systemctl disable --now "${SERVICE_NAME}" 2>/dev/null || true
sudo rm -f "${SERVICE_FILE}"
sudo systemctl daemon-reload
if command -v tailscale >/dev/null 2>&1 && tailscale serve status 2>/dev/null | grep -q "127.0.0.1:${PORT}"; then
  echo 'Tailscale の HTTPS 配信も止める場合: ./deploy/setup-tailscale-https.sh --off'
fi
c_ok "解除しました（データは ${DATA_DIR} に残っています）。"
