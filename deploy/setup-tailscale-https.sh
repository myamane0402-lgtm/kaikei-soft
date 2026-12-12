#!/usr/bin/env bash
# クラブ会計 — Tailscale 経由で HTTPS 配信する設定
#
# tailscale serve を使うと、証明書の取得・更新が自動の
#   https://<Piの名前>.<テイルネット名>.ts.net:8443
# でアプリを開けます。ルーターのポート開放は要りません。
# 見られるのは、同じ Tailscale につないだ自分の端末だけです。
#
# device_war が 443 番を使っていても重ならないように、既定は 8443 番です。
#
#   ./deploy/setup-tailscale-https.sh           設定する
#   HTTPS_PORT=443 ./deploy/setup-tailscale-https.sh   443 番で出す
#   ./deploy/setup-tailscale-https.sh --show    いまの状態を見る
#   ./deploy/setup-tailscale-https.sh --off     解除する
set -euo pipefail
# shellcheck source=deploy/common.sh
. "$(dirname "${BASH_SOURCE[0]}")/common.sh"

HTTPS_PORT="${HTTPS_PORT:-8443}"
MODE="${1:-setup}"

ts() { if [ "$(id -u)" -eq 0 ]; then tailscale "$@"; else sudo tailscale "$@"; fi; }

if ! command -v tailscale >/dev/null 2>&1; then
  c_err 'tailscale コマンドが見つかりません。'
  echo '  インストール: curl -fsSL https://tailscale.com/install.sh | sh'
  echo '  ログイン    : sudo tailscale up'
  exit 1
fi
if ! tailscale status >/dev/null 2>&1; then
  c_err 'Tailscale につながっていません。先に sudo tailscale up を実行してください。'
  exit 1
fi
NAME="$(tailscale status --json 2>/dev/null | python3 -c 'import sys,json; print(json.load(sys.stdin).get("Self",{}).get("DNSName","").rstrip("."))' 2>/dev/null || true)"
URL="https://${NAME}"
[ "${HTTPS_PORT}" = "443" ] || URL="${URL}:${HTTPS_PORT}"

case "${MODE}" in
  --show)
    ts serve status || echo '（serve の設定はありません）'
    echo
    echo "クラブ会計のURL: ${URL}"
    exit 0
    ;;
  --off)
    ts serve --https="${HTTPS_PORT}" off || true
    c_ok "HTTPS 配信（${HTTPS_PORT}番）を解除しました。"
    exit 0
    ;;
esac

c_head 'Tailscale HTTPS の設定'
if [ -z "${NAME}" ]; then
  c_err 'Tailscale 上の名前を取得できませんでした。tailscale status で確かめてください。'
  exit 1
fi
echo "このPiの Tailscale 名: ${NAME}"

if curl -fsS --max-time 3 "http://127.0.0.1:${PORT}/api/ping" >/dev/null 2>&1; then
  c_ok "アプリは動いています（ポート ${PORT}）"
else
  c_warn "アプリがポート ${PORT} で応答していません。先に ./deploy/install-raspberrypi.sh を実行してください。"
fi

c_head '証明書の用意'
if ! ts cert "${NAME}" >/dev/null 2>&1; then
  c_warn '証明書を取得できませんでした。Tailscale の管理画面（DNS のページ）で次の2つを有効にしてください:'
  echo '    - MagicDNS'
  echo '    - HTTPS Certificates'
  read -r -p '有効にしたら Enter を押してください（やめるときは Ctrl+C）: ' _
  if ! ts cert "${NAME}" >/dev/null 2>&1; then
    c_err 'まだ証明書を取得できません。上の2つの設定を確かめてください。'
    exit 1
  fi
fi
c_ok '証明書を用意できました。'

c_head 'HTTPS の転送を設定'
# --bg で常駐させる。Pi を再起動しても設定は残る
ts serve --bg --https="${HTTPS_PORT}" "http://127.0.0.1:${PORT}"
c_ok "${URL} → http://127.0.0.1:${PORT}"

c_head '完了'
echo "スマホやパソコンに Tailscale を入れて同じアカウントでログインすると、次のURLで開けます:"
echo "  ${URL}"
echo 'スマホでは、ブラウザのメニューから「ホーム画面に追加」すると、アプリのように使えます。'
