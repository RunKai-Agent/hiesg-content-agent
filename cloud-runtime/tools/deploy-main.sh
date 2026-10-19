#!/usr/bin/env bash
set -Eeuo pipefail

repo=/opt/hiesg-fast-v3/source-main
runtime="$repo/cloud-runtime"
env_file=/etc/hiesg-fast-v3/runtime.env
current=/opt/hiesg-fast-v3/current
expected="${1:?Missing expected Git commit}"
billing_profile="${2:-${ESG_BILLING_PROFILE:-}}"
if [[ -n "$billing_profile" ]]; then
  test "$billing_profile" = relay-sol-deepseek-flash-v1
  export ESG_BILLING_PROFILE="$billing_profile" ESG_BILLING_CURRENCY=USD ESG_MODEL_REASONING_EFFORT=low
fi
[[ "$EUID" == 0 && "$expected" =~ ^[0-9a-f]{40}$ ]] || { echo 'FAIL: root and a full Git commit are required'; exit 1; }
export GIT_SSH_COMMAND='ssh -i /home/hiesg/.ssh/github_hiesg_deploy -o IdentitiesOnly=yes -o BatchMode=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=15'
git_as_user() { runuser -u hiesg -- git -C "$repo" "$@"; }
cd /
exec 9>/run/lock/hiesg-main-update.lock
flock -n 9 || { echo 'FAIL: another deployment is running'; exit 1; }
test -r "$env_file"
test -r /home/hiesg/.ssh/github_hiesg_deploy
test "$(git_as_user branch --show-current)" = main
test -z "$(git_as_user status --porcelain)"
systemctl is-active --quiet hiesg-fast-v3
curl -fsS --connect-timeout 3 --max-time 5 http://127.0.0.1:3001/healthz >/dev/null

# EnvironmentFile is supplied by systemd, never sourced as shell code or printed.
node <<'NODE'
const env = process.env;
for (const key of ['ESG_MODEL_API_URL','ESG_MODEL_API_KEY','ESG_MODEL_NAME','ESG_MODEL_PROTOCOL']) {
  if (!String(env[key] || '').trim()) throw new Error('Missing configuration: ' + key);
}
function rates(prefix, required) {
  const keys = [prefix + '_INPUT_PRICE_PER_TOKEN', prefix + '_OUTPUT_PRICE_PER_TOKEN'];
  if (!required && keys.every(key => env[key] === undefined)) return;
  for (const key of keys) if (!String(env[key] || '').trim() || !Number.isFinite(Number(env[key])) || Number(env[key]) < 0) throw new Error('Missing/invalid configuration: ' + key + ' (per token, not per million)');
}
if (env.ESG_BILLING_PROFILE) {
  if (env.ESG_BILLING_PROFILE !== 'relay-sol-deepseek-flash-v1' || env.ESG_MODEL_NAME !== 'gpt-5.6-sol') throw new Error('Billing profile requires gpt-5.6-sol analysis model');
  if (new URL(env.ESG_MODEL_API_URL).hostname === 'api.deepseek.com') throw new Error('Analysis route must use the confirmed relay');
  if (!env.ESG_DRAFT_API_KEY || new URL(env.ESG_DRAFT_API_URL || 'https://api.deepseek.com/chat/completions').hostname !== 'api.deepseek.com') throw new Error('Billing profile requires the official DeepSeek draft route');
  if (!['deepseek-flash','deepseek-v4-flash','deepseek-v4-flash-vision-exp','deepseek-v4.1-flash','deepseek-v4.1-flash-1017'].includes(env.ESG_DRAFT_MODEL || 'deepseek-v4-flash')) throw new Error('Billing profile requires the official Flash model');
  console.log('PASS: confirmed USD relay-estimate and DeepSeek cache/peak profile');
  process.exit(0);
}
rates('ESG_MODEL', false);
const dedicated = ['ESG_DRAFT_API_URL','ESG_DRAFT_API_KEY','ESG_DRAFT_MODEL','ESG_DRAFT_PROTOCOL'].some(key => String(env[key] || '').trim());
if (dedicated) {
  if (!String(env.ESG_DRAFT_API_KEY || '').trim()) throw new Error('Missing configuration: ESG_DRAFT_API_KEY');
  rates('ESG_DRAFT', (env.ESG_DRAFT_MODEL || 'deepseek-v4-flash') !== env.ESG_MODEL_NAME);
}
console.log('PASS: model and independent pricing configuration');
NODE

git_as_user fetch origin main
test "$(git_as_user rev-parse origin/main)" = "$expected"
git_as_user merge-base --is-ancestor HEAD "$expected"
# This verified update does not change dependencies. Never reuse incompatible
# dependencies for a rollback or perform an unplanned production installation.
test -z "$(git_as_user diff --name-only HEAD "$expected" -- cloud-runtime/package.json cloud-runtime/package-lock.json)" || { echo 'FAIL: dependency changes require a separate installation plan'; exit 1; }
test "$(df -Pk /opt/hiesg-fast-v3 | awk 'NR==2 {print $4}')" -ge 262144

backup="/opt/hiesg-fast-v3/backups/main-$(date -u +%Y%m%dT%H%M%S)-$$"
install -d -m 755 "$backup"
cp -p "$env_file" "$backup/runtime.env"
chmod 600 "$backup/runtime.env"
previous="$(readlink -f "$current")"
test -d "$previous"
if [[ "$previous" == "$runtime" ]]; then
  git_as_user archive HEAD cloud-runtime | tar -x -C "$backup"
  ln -s "$runtime/node_modules" "$backup/cloud-runtime/node_modules"
  previous="$backup/cloud-runtime"
fi
rollback() {
  trap - ERR
  echo "FAIL: update failed; restoring $previous"
  ln -sfn "$previous" "$current"
  cp -p "$backup/runtime.env" "$env_file"
  systemctl restart hiesg-fast-v3 || true
  echo "Recovery target: $previous; inspect journalctl -u hiesg-fast-v3 -n 60 --no-pager"
  exit 1
}
trap rollback ERR
git_as_user merge --ff-only "$expected"
cd "$runtime"
runuser -u hiesg -- npm run preflight
runuser -u hiesg -- node --input-type=module -e 'import {loadModelConfig,getPricing} from "./src/service/model-service.mjs";await loadModelConfig();getPricing("chat");getPricing("draft");console.log("PASS: deployed billing configuration")'
set_env_value() {
  if grep -q "^$1=" "$env_file"; then sed -i "s/^$1=.*/$1=$2/" "$env_file"; else printf '\n%s=%s\n' "$1" "$2" >> "$env_file"; fi
}
if [[ -n "$billing_profile" ]]; then
  set_env_value ESG_BILLING_PROFILE "$billing_profile"
  set_env_value ESG_BILLING_CURRENCY USD
  set_env_value ESG_MODEL_REASONING_EFFORT low
fi
version="main-${expected:0:7}"
if grep -q '^SERVICE_VERSION=' "$env_file"; then
  sed -i "s/^SERVICE_VERSION=.*/SERVICE_VERSION=$version/" "$env_file"
else
  printf '\nSERVICE_VERSION=%s\n' "$version" >> "$env_file"
fi
ln -sfn "$runtime" "$current"
systemctl restart hiesg-fast-v3
for attempt in {1..30}; do
  if systemctl is-active --quiet hiesg-fast-v3 && curl -fsS --connect-timeout 2 --max-time 3 http://127.0.0.1:3001/healthz | node -e 'let s="";process.stdin.on("data",c=>s+=c).on("end",()=>{try{const x=JSON.parse(s);process.exit(x.status==="ok"&&x.version===process.argv[1]?0:1)}catch{process.exit(1)}})' "$version"; then
    trap - ERR
    echo "SUCCESS: $expected; runtime=$runtime; backup=$backup"
    exit 0
  fi
  sleep 2
done
false
