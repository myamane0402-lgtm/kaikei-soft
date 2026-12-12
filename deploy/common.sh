# deploy/ のスクリプトが共通で使う設定と道具（直接は実行しません）
# shellcheck shell=bash

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SERVICE_NAME="kaikei-soft"
SERVICE_FILE="/etc/systemd/system/${SERVICE_NAME}.service"
RUN_USER="${SUDO_USER:-$(id -un)}"
# device_war（8092/8093）と同じPiでも重ならないポート
PORT="${PORT:-8094}"
DATA_DIR="${APP_DIR}/data"
ENV_FILE="${DATA_DIR}/.env"

c_ok()   { printf '\033[32m%s\033[0m\n' "$*"; }
c_warn() { printf '\033[33m%s\033[0m\n' "$*"; }
c_err()  { printf '\033[31m%s\033[0m\n' "$*"; }
c_head() { printf '\n\033[1;36m== %s ==\033[0m\n' "$*"; }

need_node() {
  if ! command -v node >/dev/null 2>&1; then
    c_err 'Node.js が見つかりません。先に Node.js 18 以上を入れてください。'
    echo '  例: curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash - && sudo apt-get install -y nodejs'
    exit 1
  fi
  local major
  major="$(node -p 'process.versions.node.split(".")[0]')"
  if [ "${major}" -lt 18 ]; then
    c_err "Node.js が古すぎます（v${major}）。18 以上が必要です。"
    exit 1
  fi
}

# data/ を作り、サービスの実行ユーザーのものにしておく（sudo で実行したときに root のものにならないように）
prepare_data_dir() {
  mkdir -p "${DATA_DIR}/receipts"
  if [ "$(id -u)" -eq 0 ] && [ "${RUN_USER}" != "root" ]; then
    chown -R "${RUN_USER}:" "${DATA_DIR}"
  fi
  chmod 700 "${DATA_DIR}"
}

# systemd のユニットを（毎回）書き直す。起動のしかたを変えたときに古いまま残らないように
install_unit() {
  local node_bin tmp
  node_bin="$(command -v node)"
  tmp="$(mktemp)"
  sed \
    -e "s#__APP_DIR__#${APP_DIR}#g" \
    -e "s#__USER__#${RUN_USER}#g" \
    -e "s#__NODE__#${node_bin}#g" \
    -e "s#__PORT__#${PORT}#g" \
    "${APP_DIR}/deploy/kaikei-soft.service.template" > "${tmp}"
  sudo cp "${tmp}" "${SERVICE_FILE}"
  rm -f "${tmp}"
  sudo systemctl daemon-reload
  sudo systemctl enable "${SERVICE_NAME}" >/dev/null 2>&1
}

restart_and_check() {
  sudo systemctl restart "${SERVICE_NAME}"
  local i
  for i in 1 2 3 4 5 6 7 8 9 10; do
    if curl -fsS --max-time 2 "http://127.0.0.1:${PORT}/api/ping" >/dev/null 2>&1; then
      c_ok "サービス ${SERVICE_NAME} は動いています（ポート ${PORT}）"
      return 0
    fi
    sleep 1
  done
  c_err 'サービスが起動していません。直近のログ:'
  sudo journalctl -u "${SERVICE_NAME}" -n 30 --no-pager || true
  return 1
}

print_urls() {
  local ip hp
  ip="$(hostname -I 2>/dev/null | awk '{print $1}')"
  echo "家のWi-Fiから: http://${ip:-<PiのIPアドレス>}:${PORT}"
  if command -v tailscale >/dev/null 2>&1; then
    # serve status の「https://… 」の行のうち、このアプリへ転送しているものを探す
    hp="$(tailscale serve status 2>/dev/null | awk -v t="127.0.0.1:${PORT}" '/^https:\/\//{u=$1} index($0,t){if(u!=""){print u; exit}}' || true)"
    [ -n "${hp}" ] && echo "Tailscale（HTTPS）: ${hp}"
  fi
  return 0
}

# 設定画面でAPIキーを変えるときの「管理パスワード」を表示する
# （サーバーが最初の起動で data/admin-password.txt に作ります）
print_admin_password() {
  local f="${DATA_DIR}/admin-password.txt" i
  for i in 1 2 3 4 5 6 7 8 9 10; do
    [ -s "$f" ] && break
    sleep 1
  done
  if [ -s "$f" ]; then
    echo "設定画面の管理パスワード : $(cat "$f")"
    echo "  （APIキーを画面から変えるときに使います。${f} にも書いてあります）"
  else
    c_warn "管理パスワードのファイルがまだできていません: ${f}"
  fi
}
