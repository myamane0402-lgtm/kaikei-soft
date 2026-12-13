#!/usr/bin/env bash
# クラブ会計 — レシートをAI（OpenAI）で読み取るための APIキーを Pi に設定する
#
#   ./deploy/set-openai-key.sh            キーを設定する（入力は画面に出ません）
#   ./deploy/set-openai-key.sh --model    使うモデルを変える
#   ./deploy/set-openai-key.sh --show     いまの設定を見る（キーそのものは表示しません）
#   ./deploy/set-openai-key.sh --remove   キーを消す（AIを使わない）
#
# キーは data/.env（持ち主だけが読める・gitの管理外）に保存し、サーバーの中だけで使います。
set -euo pipefail
# shellcheck source=deploy/common.sh
. "$(dirname "${BASH_SOURCE[0]}")/common.sh"

MODE="${1:-set}"

# data/.env の1行を書き換える（無ければ足す）。ほかの行はそのまま残す
set_line() {
  local key="$1" val="$2" tmp
  tmp="$(mktemp "${DATA_DIR}/.env.XXXXXX")"
  if [ -f "${ENV_FILE}" ]; then grep -v -E "^[[:space:]]*(export[[:space:]]+)?${key}=" "${ENV_FILE}" > "${tmp}" || true; fi
  if [ -n "${val}" ]; then printf '%s=%s\n' "${key}" "${val}" >> "${tmp}"; fi
  chmod 600 "${tmp}"
  mv "${tmp}" "${ENV_FILE}"
  if [ "$(id -u)" -eq 0 ] && [ "${RUN_USER}" != "root" ]; then chown "${RUN_USER}:" "${ENV_FILE}"; fi
}

get_line() {
  [ -f "${ENV_FILE}" ] || return 0
  grep -E "^[[:space:]]*(export[[:space:]]+)?$1=" "${ENV_FILE}" | tail -1 | cut -d= -f2- || true
}

restart_if_running() {
  if command -v systemctl >/dev/null 2>&1 && systemctl is-enabled --quiet "${SERVICE_NAME}" 2>/dev/null; then
    restart_and_check || true
  else
    c_warn 'サービスが登録されていません。サーバーを起動し直すと反映されます。'
  fi
}

show() {
  local key model
  key="$(get_line OPENAI_API_KEY)"
  model="$(get_line OPENAI_MODEL)"
  if [ -n "${key}" ]; then
    c_ok "APIキー: 設定済み（末尾 ${key: -4}）"
  else
    c_warn 'APIキー: 未設定（レシートは端末の中で読み取ります）'
  fi
  echo "モデル : ${model:-gpt-6.1-terra（既定）}"
  echo "保存先 : ${ENV_FILE}"
}

prepare_data_dir

case "${MODE}" in
  --show)
    show
    ;;
  --remove)
    set_line OPENAI_API_KEY ''
    c_ok 'APIキーを消しました。'
    restart_if_running
    ;;
  --model)
    read -r -p 'モデル名（空のままEnterで既定の gpt-6.1-terra）: ' model
    if [ -n "${model}" ] && ! [[ "${model}" =~ ^[A-Za-z0-9._:-]+$ ]]; then
      c_err 'モデル名に使えない文字が入っています。'
      exit 1
    fi
    set_line OPENAI_MODEL "${model}"
    c_ok "モデル: ${model:-gpt-6.1-terra（既定）}"
    restart_if_running
    ;;
  set)
    echo 'OpenAI の APIキーを貼り付けて Enter を押してください。'
    echo '（キーは画面に表示されません。キーは https://platform.openai.com/api-keys で作れます）'
    read -r -s -p 'APIキー: ' key
    echo
    key="$(printf '%s' "${key}" | tr -d '[:space:]')"
    if [ -z "${key}" ]; then
      c_err '何も入力されませんでした。'
      exit 1
    fi
    if ! [[ "${key}" =~ ^sk-[A-Za-z0-9_-]{20,}$ ]]; then
      c_err 'APIキーの形が違うようです（sk- で始まる文字列です）。'
      exit 1
    fi
    set_line OPENAI_API_KEY "${key}"
    unset key
    c_ok "保存しました（${ENV_FILE}・持ち主だけが読めます）"
    restart_if_running
    show
    echo
    echo 'アプリの「設定」に「AIで読み取る」が出ていれば使えます（画面は読み込み直してください）。'
    ;;
  *)
    sed -n '2,10p' "$0"
    exit 1
    ;;
esac
