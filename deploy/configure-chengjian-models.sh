#!/usr/bin/env bash
set -euo pipefail

ENV_FILE="/etc/hiesg/hiesg.env"
SERVICE="hiesg"

if [[ ${EUID} -ne 0 ]]; then
  echo "请使用 sudo 运行此脚本。" >&2
  exit 1
fi
if [[ ! -f "$ENV_FILE" ]]; then
  echo "未找到服务环境文件：$ENV_FILE" >&2
  exit 1
fi

read -r -s -p "请输入新的文本模型 API Key（输入不回显）: " TEXT_KEY
echo
read -r -s -p "请输入新的图片模型 API Key（输入不回显）: " IMAGE_KEY
echo

for VALUE in "$TEXT_KEY" "$IMAGE_KEY"; do
  if [[ -z "$VALUE" || ! "$VALUE" =~ ^[A-Za-z0-9._-]+$ ]]; then
    echo "API Key 为空或包含不支持的字符，未写入任何配置。" >&2
    exit 1
  fi
done

umask 077
TEMP_FILE=$(mktemp "${ENV_FILE}.tmp.XXXXXX")
trap 'rm -f "$TEMP_FILE"' EXIT
awk '!/^(RESPONSES_API_KEY|IMAGE_API_KEY)=/' "$ENV_FILE" > "$TEMP_FILE"
printf 'RESPONSES_API_KEY=%s\nIMAGE_API_KEY=%s\n' "$TEXT_KEY" "$IMAGE_KEY" >> "$TEMP_FILE"
install -o root -g hiesg -m 640 "$TEMP_FILE" "$ENV_FILE"
systemctl restart "$SERVICE"
systemctl is-active --quiet "$SERVICE"
echo "模型密钥已由 systemd 环境文件加载，服务已重启并处于运行状态。"
