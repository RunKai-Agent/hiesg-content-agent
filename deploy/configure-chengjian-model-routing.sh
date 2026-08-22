#!/usr/bin/env bash
set -euo pipefail

ENV_FILE="/etc/hiesg/hiesg.env"
SERVICE="hiesg"

if [[ ${EUID} -ne 0 ]]; then echo "请使用 sudo 运行此脚本。" >&2; exit 1; fi
if [[ ! -f "$ENV_FILE" ]]; then echo "未找到服务环境文件：$ENV_FILE" >&2; exit 1; fi

read -r -p "文本 API 地址 [https://api.openai.com/v1]: " TEXT_BASE
read -r -p "文本模型 [gpt-5.6-terra]: " TEXT_MODEL
read -r -p "图片 API 地址 [https://api.openai.com/v1]: " IMAGE_BASE
read -r -p "图片模型 [gpt-image-2]: " IMAGE_MODEL
TEXT_BASE=${TEXT_BASE:-https://api.openai.com/v1}
TEXT_MODEL=${TEXT_MODEL:-gpt-5.6-terra}
IMAGE_BASE=${IMAGE_BASE:-https://api.openai.com/v1}
IMAGE_MODEL=${IMAGE_MODEL:-gpt-image-2}

for URL in "$TEXT_BASE" "$IMAGE_BASE"; do
  [[ "$URL" =~ ^https://[A-Za-z0-9._/-]+$ ]] || { echo "API 地址必须是 HTTPS 地址。" >&2; exit 1; }
done
for MODEL in "$TEXT_MODEL" "$IMAGE_MODEL"; do
  [[ "$MODEL" =~ ^[A-Za-z0-9._:-]+$ ]] || { echo "模型名包含不支持的字符。" >&2; exit 1; }
done

umask 077
TEMP_FILE=$(mktemp "${ENV_FILE}.tmp.XXXXXX")
trap 'rm -f "$TEMP_FILE"' EXIT
awk '!/^(TEXT_API_BASE_URL|TEXT_MODEL|IMAGE_API_BASE_URL|IMAGE_MODEL)=/' "$ENV_FILE" > "$TEMP_FILE"
printf 'TEXT_API_BASE_URL=%s\nTEXT_MODEL=%s\nIMAGE_API_BASE_URL=%s\nIMAGE_MODEL=%s\n' "$TEXT_BASE" "$TEXT_MODEL" "$IMAGE_BASE" "$IMAGE_MODEL" >> "$TEMP_FILE"
install -o root -g hiesg -m 640 "$TEMP_FILE" "$ENV_FILE"
systemctl restart "$SERVICE"
systemctl is-active --quiet "$SERVICE"
echo "模型路由已加载并生效。"
