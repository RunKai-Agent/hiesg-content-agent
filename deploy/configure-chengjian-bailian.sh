#!/usr/bin/env bash
set -euo pipefail

ENV_FILE="/etc/hiesg/hiesg.env"
SERVICE="hiesg"

if [[ ${EUID} -ne 0 ]]; then echo "请使用 sudo 运行此脚本。" >&2; exit 1; fi
if [[ ! -f "$ENV_FILE" ]]; then echo "未找到服务环境文件：$ENV_FILE" >&2; exit 1; fi

read -r -p "请输入百炼业务空间 API Host（不含 /compatible-mode/v1）: " API_HOST
read -r -s -p "请输入百炼 API Key（输入不回显）: " API_KEY
echo
API_HOST=${API_HOST%/}
API_HOST=${API_HOST%/compatible-mode/v1}
[[ "$API_HOST" =~ ^https://[A-Za-z0-9._-]+\.maas\.aliyuncs\.com$ ]] || { echo "API Host 格式不正确。" >&2; exit 1; }
[[ "$API_KEY" =~ ^[A-Za-z0-9._-]+$ ]] || { echo "API Key 为空或包含不支持的字符。" >&2; exit 1; }

umask 077
TEMP_FILE=$(mktemp "${ENV_FILE}.tmp.XXXXXX")
trap 'rm -f "$TEMP_FILE"' EXIT
awk '!/^(RESPONSES_API_KEY|IMAGE_API_KEY|TEXT_PROVIDER_PROTOCOL|IMAGE_PROVIDER_PROTOCOL|TEXT_API_BASE_URL|IMAGE_API_BASE_URL|TEXT_MODEL|IMAGE_MODEL|OPENAI_REASONING_EFFORT)=/' "$ENV_FILE" > "$TEMP_FILE"
cat >> "$TEMP_FILE" <<EOF
RESPONSES_API_KEY=$API_KEY
IMAGE_API_KEY=$API_KEY
TEXT_PROVIDER_PROTOCOL=responses
IMAGE_PROVIDER_PROTOCOL=dashscope-image
TEXT_API_BASE_URL=$API_HOST/compatible-mode/v1
IMAGE_API_BASE_URL=$API_HOST
TEXT_MODEL=qwen3.7-plus
IMAGE_MODEL=qwen-image-3.0
OPENAI_REASONING_EFFORT=none
EOF
install -o root -g hiesg -m 640 "$TEMP_FILE" "$ENV_FILE"
systemctl restart "$SERVICE"
systemctl is-active --quiet "$SERVICE"
echo "百炼文本与图片模型已安全写入并生效。"
