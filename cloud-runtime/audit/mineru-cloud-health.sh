#!/usr/bin/env bash
# MinerU cloud runtime health check.
#
# This script is intentionally read-only.  It does not contact mineru.net,
# install packages, create a virtual environment, source application secrets,
# or modify hiesg.service.  It is safe to run before a controlled installation.

set -u

APP_ROOT="${HIESG_APP_ROOT:-/opt/hiesg/current}"
VENV_DIR="${MINERU_PARSER_VENV:-/opt/hiesg/parser-venv}"
MIN_FREE_GB="${MINERU_MIN_FREE_GB:-2}"
RECOMMENDED_FREE_GB="${MINERU_RECOMMENDED_FREE_GB:-5}"
MIN_MEMORY_MB="${MINERU_MIN_MEMORY_MB:-1024}"
RECOMMENDED_MEMORY_MB="${MINERU_RECOMMENDED_MEMORY_MB:-4096}"

PASS_COUNT=0
WARN_COUNT=0
FAIL_COUNT=0

pass_check() {
  PASS_COUNT=$((PASS_COUNT + 1))
  printf '[PASS] %s\n' "$1"
}

warn_check() {
  WARN_COUNT=$((WARN_COUNT + 1))
  printf '[WARN] %s\n' "$1"
}

fail_check() {
  FAIL_COUNT=$((FAIL_COUNT + 1))
  printf '[FAIL] %s\n' "$1"
}

usage() {
  cat <<'USAGE'
MinerU cloud runtime health check (read-only)

Usage:
  mineru-cloud-health.sh [--help]

The default mode is a dry-run health check.  There is deliberately no install
mode: create the venv and install the pinned packages only after reviewing the
generated report and the separate installation runbook.

Environment overrides:
  HIESG_APP_ROOT              Application root (default: /opt/hiesg/current)
  MINERU_PARSER_VENV          Dedicated parser venv (default: /opt/hiesg/parser-venv)
  MINERU_MIN_FREE_GB          Hard disk minimum (default: 2)
  MINERU_RECOMMENDED_FREE_GB  Recommended disk free space (default: 5)
  MINERU_MIN_MEMORY_MB        Hard memory minimum (default: 1024)
  MINERU_RECOMMENDED_MEMORY_MB Recommended memory (default: 4096)
USAGE
}

if [ "${1:-}" = '--help' ] || [ "${1:-}" = '-h' ]; then
  usage
  exit 0
fi

if [ "${1:-}" != '' ]; then
  printf '[ERROR] Unsupported argument: %s\n' "$1" >&2
  usage >&2
  exit 2
fi

printf '%s\n' 'MinerU cloud runtime health check (read-only dry-run)'
printf 'app_root=%s\n' "$APP_ROOT"
printf 'parser_venv=%s\n' "$VENV_DIR"
printf '%s\n' 'No MinerU API request will be made; secret values are never printed.'

PYTHON_BIN="${PYTHON_BIN:-}"
if [ -z "$PYTHON_BIN" ]; then
  for candidate in python3 python; do
    if command -v "$candidate" >/dev/null 2>&1; then
      PYTHON_BIN="$(command -v "$candidate")"
      break
    fi
  done
fi

if [ -n "$PYTHON_BIN" ] && [ -x "$PYTHON_BIN" ]; then
  python_version="$($PYTHON_BIN -c 'import sys; print("%d.%d.%d" % sys.version_info[:3])' 2>/dev/null || true)"
  python_major="${python_version%%.*}"
  python_rest="${python_version#*.}"
  python_minor="${python_rest%%.*}"
  if [ -n "$python_version" ] && [ "${python_major:-0}" -ge 3 ] && [ "${python_minor:-0}" -ge 8 ]; then
    pass_check "Python ${python_version} (${PYTHON_BIN})"
  else
    fail_check "Python 3.8+ is required; detected ${python_version:-unavailable}"
  fi
  if "$PYTHON_BIN" -c 'import venv' >/dev/null 2>&1; then
    pass_check 'Python venv module is available (no environment created)'
  else
    warn_check 'Python venv module is unavailable; create/install a dedicated parser environment after maintenance approval'
  fi
else
  fail_check 'python3/python was not found'
fi

if command -v curl >/dev/null 2>&1; then
  curl_version="$(curl --version 2>/dev/null | awk 'NR == 1 {print $1 " " $2}')"
  pass_check "curl is available (${curl_version:-version unknown})"
else
  fail_check 'curl is not available; MinerU file upload requires curl'
fi

if command -v soffice >/dev/null 2>&1; then
  soffice_version="$(soffice --version 2>/dev/null | head -n 1)"
  pass_check "LibreOffice/soffice is available (${soffice_version:-version unknown})"
else
  warn_check 'soffice is not available; oversized .doc/.docx conversion fallback will remain disabled'
fi

if [ -d "$APP_ROOT" ]; then
  pass_check "application root exists: ${APP_ROOT}"
else
  warn_check "application root does not exist: ${APP_ROOT}"
fi

if [ -d "$VENV_DIR" ]; then
  pass_check "dedicated parser venv exists: ${VENV_DIR}"
  if [ -x "$VENV_DIR/bin/python" ]; then
    VENV_PYTHON="$VENV_DIR/bin/python"
    pass_check 'dedicated parser venv has an executable Python'
  else
    warn_check 'dedicated parser venv exists but bin/python is missing or not executable'
    VENV_PYTHON=''
  fi
else
  warn_check "dedicated parser venv is not installed: ${VENV_DIR}"
  VENV_PYTHON=''
fi

check_module() {
  module_name="$1"
  label="$2"
  interpreter="$3"
  if [ -z "$interpreter" ]; then
    warn_check "${label} cannot be checked because its interpreter is unavailable"
  elif "$interpreter" -c 'import importlib.util, sys; sys.exit(0 if importlib.util.find_spec(sys.argv[1]) else 1)' "$module_name" >/dev/null 2>&1; then
    pass_check "${label} is importable"
  else
    warn_check "${label} is not installed in ${interpreter}"
  fi
}

if [ -n "$PYTHON_BIN" ] && [ -x "$PYTHON_BIN" ]; then
  check_module pypdf 'pypdf (PDF page counting/splitting)' "$PYTHON_BIN"
  check_module docx 'python-docx (DOCX fallback parsing)' "$PYTHON_BIN"
  check_module openpyxl 'openpyxl (XLSX fallback parsing)' "$PYTHON_BIN"
fi
if [ -n "$VENV_PYTHON" ]; then
  check_module pypdf 'pypdf in dedicated parser venv' "$VENV_PYTHON"
  check_module docx 'python-docx in dedicated parser venv' "$VENV_PYTHON"
  check_module openpyxl 'openpyxl in dedicated parser venv' "$VENV_PYTHON"
fi

if command -v df >/dev/null 2>&1 && [ -d "$APP_ROOT" ]; then
  available_kb="$(df -Pk "$APP_ROOT" 2>/dev/null | awk 'NR == 2 {print $4}')"
  if [ "${available_kb:-0}" -gt 0 ]; then
    available_gb=$((available_kb / 1024 / 1024))
    if [ "$available_kb" -lt $((MIN_FREE_GB * 1024 * 1024)) ]; then
      fail_check "disk free space ${available_gb} GiB is below ${MIN_FREE_GB} GiB minimum"
    elif [ "$available_kb" -lt $((RECOMMENDED_FREE_GB * 1024 * 1024)) ]; then
      warn_check "disk free space ${available_gb} GiB meets minimum but is below ${RECOMMENDED_FREE_GB} GiB recommendation"
    else
      pass_check "disk free space ${available_gb} GiB"
    fi
  else
    warn_check "could not read disk free space for ${APP_ROOT}"
  fi
fi

memory_total_kb=''
if command -v free >/dev/null 2>&1; then
  memory_total_kb="$(free -k 2>/dev/null | awk '/^Mem:/ {print $2}')"
fi
if [ -z "$memory_total_kb" ] && [ -r /proc/meminfo ]; then
  memory_total_kb="$(awk '/^MemTotal:/ {print $2}' /proc/meminfo)"
fi
if [ "${memory_total_kb:-0}" -gt 0 ]; then
  memory_total_mb=$((memory_total_kb / 1024))
  if [ "$memory_total_mb" -lt "$MIN_MEMORY_MB" ]; then
    fail_check "total memory ${memory_total_mb} MiB is below ${MIN_MEMORY_MB} MiB minimum"
  elif [ "$memory_total_mb" -lt "$RECOMMENDED_MEMORY_MB" ]; then
    warn_check "total memory ${memory_total_mb} MiB meets minimum but is below ${RECOMMENDED_MEMORY_MB} MiB recommendation"
  else
    pass_check "total memory ${memory_total_mb} MiB"
  fi
else
  warn_check 'could not read total memory'
fi

if command -v systemctl >/dev/null 2>&1; then
  if systemctl is-active --quiet hiesg.service 2>/dev/null; then
    pass_check 'hiesg.service is active (health check did not modify it)'
  else
    warn_check 'hiesg.service is not active or is not installed'
  fi
else
  warn_check 'systemctl is unavailable; service state was not checked'
fi

token_found=0
for token_file in /etc/hiesg/hiesg.env /etc/hiesg/mineru.env; do
  if [ -r "$token_file" ] && grep -Eq '^[[:space:]]*MINERU_TOKEN(_1)?[[:space:]]*=[[:space:]]*[^[:space:]#]+' "$token_file"; then
    token_found=1
    break
  fi
done
if [ -n "${MINERU_TOKEN:-}" ] || [ -n "${MINERU_TOKEN_1:-}" ]; then
  token_found=1
fi
if [ "$token_found" -eq 1 ]; then
  warn_check 'a MinerU token source is present (value hidden); keep it in a dedicated parser worker environment, not in report data or logs'
else
  warn_check 'no MinerU token source detected; this is expected until API access is explicitly configured'
fi

printf '%s\n' ''
printf 'Summary: %d passed, %d warnings, %d failures\n' "$PASS_COUNT" "$WARN_COUNT" "$FAIL_COUNT"
printf '%s\n' 'Next step: review the installation runbook, create a dedicated venv during maintenance, install only pinned parser dependencies, then rerun this read-only check.'

if [ "$FAIL_COUNT" -gt 0 ]; then
  exit 1
fi
exit 0
