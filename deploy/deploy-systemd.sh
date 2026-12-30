#!/usr/bin/env bash
# Run on the deployment host, as the owner of the configured user services.
set -euo pipefail

revision=${1:?Usage: deploy-systemd.sh COMMIT_SHA PROJECT_PATH}
project_path=${2:?Missing project path}
app_port=${3:-${OPENPBL_PORT:-3000}}
[[ "$app_port" =~ ^[0-9]{1,5}$ ]] && (( 10#$app_port > 0 && 10#$app_port <= 65535 )) || {
  echo 'Invalid application port' >&2; exit 2;
}
[[ "$revision" =~ ^[0-9a-f]{40}$ ]] || { echo 'Expected a full commit SHA' >&2; exit 2; }
[[ "$project_path" = /* ]] || { echo 'Expected an absolute project path' >&2; exit 2; }
cd "$project_path"
[[ "$(git rev-parse --show-toplevel)" = "$(pwd -P)" ]]

SECONDS=0
stage=''
show_stage() {
  stage=$2
  printf '\n[%s/6] %s\n' "$1" "$stage"
}
report_failure() {
  printf '\n更新失败 · %s（退出码 %s）\n' "$stage" "$1" >&2
  exit "$1"
}
trap 'report_failure "$?"' ERR

show_stage 1 '检查本机部署环境'
# Serialize manual and CI updates on the host as well as in GitHub Actions.
exec 9>"$(git rev-parse --git-path openpbl-deploy.lock)"
flock -n 9 || { echo 'Another deployment is running' >&2; exit 1; }
[[ -z "$(git status --porcelain)" ]] || { echo 'Deployment checkout has local changes' >&2; exit 1; }
for executable in pnpm node python3 systemctl journalctl curl readlink; do command -v "$executable" >/dev/null; done
required_services=(openpbl.service openpbl-course-generation.service)
active_auxiliary=()
for service in "${required_services[@]}"; do
  [[ "$(systemctl --user show "$service" --property=WorkingDirectory --value)" = "$(pwd -P)" ]] || {
    echo "$service must be installed for $project_path before deployment" >&2; exit 1;
  }
done
for service in openpbl-code-runner.service openpbl-survey-nlp.service openpbl-speech-alignment.service openpbl-outbound-proxy.service; do
  if systemctl --user is-active --quiet "$service" &&
    [[ "$(systemctl --user show "$service" --property=WorkingDirectory --value)" = "$(pwd -P)" ]]; then
    active_auxiliary+=("$service")
  fi
done
has_auxiliary() { [[ " ${active_auxiliary[*]} " = *" $1 "* ]]; }

deploy_remote=${OPENPBL_DEPLOY_REMOTE:-$(git config --get openpbl.updateRemote || true)}
deploy_remote=${deploy_remote:-origin}
[[ "$deploy_remote" =~ ^[a-zA-Z0-9][a-zA-Z0-9._/-]*$ ]] || {
  echo 'Expected a configured Git remote name' >&2; exit 2;
}

show_stage 2 '同步目标版本'
previous_revision=$(git rev-parse HEAD)
git fetch --no-tags "$deploy_remote" "$revision"
git checkout --no-overwrite-ignore --detach "$revision"
printf '  目标提交  %.8s\n' "$revision"

show_stage 3 '安装锁定的依赖'
if has_auxiliary openpbl-survey-nlp.service; then python3 scripts/setup-survey-nlp.py; fi
if has_auxiliary openpbl-speech-alignment.service; then python3 scripts/setup-speech-alignment.py; fi
pnpm install --frozen-lockfile
show_stage 4 '构建生产版本'
printf '  构建期间，当前运行版本继续提供服务。\n'
pnpm build
# A successful build must have prepared this exact immutable runtime, including
# its browser dependencies, before any running service is interrupted.
build_id=$(<.next-build/BUILD_ID)
runtime_server=$(node scripts/lib/production-runtime-release.mjs "$project_path" "$build_id")
node scripts/lib/deployment-campus-entry.mjs "${runtime_server%/*}/.next-build"
# The application service applies committed migrations before it starts.
# Failed builds never restart the currently serving immutable release.
show_stage 5 '切换并重启服务'
pin_root="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
pin_backup=$(mktemp -d)
pin_rollback_needed=0
pin_temporary=''
cleanup() {
  local result=$? service index=0
  if (( pin_rollback_needed )); then
    for service in "${required_services[@]}"; do
      if [[ -f "$pin_backup/$index" ]]; then
        cp -p "$pin_backup/$index" "$pin_root/$service.d/90-openpbl-release.conf"
      else
        rm -f "$pin_root/$service.d/90-openpbl-release.conf"
      fi
      index=$((index + 1))
    done
    systemctl --user daemon-reload || true
  fi
  if [[ -n "$pin_temporary" ]]; then rm -f "$pin_temporary"; fi
  rm -rf "$pin_backup"
  return "$result"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
index=0
for service in "${required_services[@]}"; do
  pin_path="$pin_root/$service.d/90-openpbl-release.conf"
  if [[ -L "$pin_path" || ( -e "$pin_path" && ! -f "$pin_path" ) ]]; then
    echo "Refusing a non-regular managed runtime pin for $service" >&2; exit 1
  fi
  if [[ -f "$pin_path" ]]; then cp -p "$pin_path" "$pin_backup/$index"; fi
  index=$((index + 1))
done
pin_rollback_needed=1
for service in "${required_services[@]}"; do
  pin_directory="$pin_root/$service.d"
  install -d -m 0755 "$pin_directory"
  pin_temporary=$(mktemp "$pin_directory/.90-openpbl-release.XXXXXX")
  printf '[Service]\nEnvironment=OPENPBL_RUNTIME_BUILD_ID=%s\n' "$build_id" > "$pin_temporary"
  chmod 0644 "$pin_temporary"
  mv "$pin_temporary" "$pin_directory/90-openpbl-release.conf"
  pin_temporary=''
done
systemctl --user daemon-reload
for service in "${required_services[@]}"; do
  # EnvironmentFile overrides Environment, and UnsetEnvironment is applied last.
  # Inspect only the pin; never print another environment value or file content.
  python3 - "$service" "$build_id" <<'PY'
import glob
from pathlib import Path
import re
import shlex
import subprocess
import sys

service, expected = sys.argv[1:]
key = 'OPENPBL_RUNTIME_BUILD_ID'

def property_value(name):
    return subprocess.run(['systemctl', '--user', 'show', service,
                           '--property=' + name, '--value'], check=True,
                          stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                          text=True).stdout.strip()

def file_pin(filename):
    lines = iter(Path(filename).read_text(encoding='utf-8').splitlines(keepends=True))
    pin = None
    for line in lines:
        if not line.strip() or line.lstrip().startswith(('#', ';')):
            continue
        assignment = re.match(r'\s*([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)', line)
        if not assignment:
            continue
        name, raw = assignment.groups()
        raw = raw.lstrip(' \t\r')
        quote = raw[:1] if raw[:1] in ("'", '"') else ''
        if quote:
            raw = raw[1:]
            value = ''
            while True:
                position = 0
                while position < len(raw):
                    character = raw[position]
                    if character == quote:
                        if raw[position + 1:].strip():
                            raise ValueError('unsupported quoted assignment')
                        break
                    if quote == '"' and character == '\\' and position + 1 == len(raw):
                        # The first logical line excludes its terminating newline.
                        raw = next(lines)
                        position = 0
                        continue
                    if quote == '"' and character == '\\' and position + 1 < len(raw):
                        following = raw[position + 1]
                        if following in '\\"`$':
                            value += following
                            position += 2
                            continue
                        if following == '\n':
                            position += 2
                            continue
                    value += character
                    position += 1
                else:
                    value += '\n' if not raw.endswith('\n') else ''
                    raw = next(lines)
                    continue
                break
        else:
            # Only an unescaped trailing backslash continues a logical line.
            # A pair is a literal backslash, so the next assignment stays separate.
            while (len(raw) - len(raw.rstrip('\\'))) % 2:
                raw = raw[:-1] + next(lines).rstrip('\n')
            value = raw.strip(' \t\r')
            # Runtime IDs need no escape sequences. Reject complex unquoted
            # pins rather than accidentally discarding escaped whitespace.
            if name == key and '\\' in value:
                raise ValueError('unsupported escaped runtime pin')
        if name == key:
            pin = value
    return pin

try:
    values = shlex.split(property_value('Environment'))
    pins = [value.split('=', 1)[1] for value in values if value.startswith(key + '=')]
    if not pins:
        raise ValueError('missing managed pin')
    actual = pins[-1]
    for entry in property_value('EnvironmentFiles').splitlines():
        match = re.fullmatch(r'(.*) \(ignore_errors=(yes|no)\)', entry)
        if not match:
            raise ValueError('unrecognized environment file metadata')
        names = shlex.split(match[1])
        if len(names) != 1:
            raise ValueError('unrecognized environment file path')
        files = sorted(glob.glob(names[0]))
        if not files and match[2] == 'no':
            raise ValueError('required environment file missing')
        for filename in files:
            pin = file_pin(filename)
            if pin is not None:
                actual = pin
    unset = shlex.split(property_value('UnsetEnvironment'))
    if key in unset or key + '=' + actual in unset:
        actual = None
    if actual != expected:
        raise ValueError('conflicting runtime pin')
except (OSError, ValueError, StopIteration, subprocess.CalledProcessError):
    sys.exit(service + ': cannot verify effective OPENPBL_RUNTIME_BUILD_ID; '
             'check Environment, EnvironmentFile and UnsetEnvironment overrides. '
             'Deployment stopped before restart; managed pins will be restored.')
PY
done
# From here, startup may apply database migrations. Keep the selected release on
# failure for diagnosis; changing the pin is not a safe database rollback.
pin_rollback_needed=0
systemctl --user restart "${active_auxiliary[@]}" "${required_services[@]}"

check_running_release() {
  local service pid cwd
  # is-active with several units succeeds when any one is active.
  for service in "${required_services[@]}" "${active_auxiliary[@]}"; do
    systemctl --user is-active --quiet "$service" || return 1
  done
  for service in "${required_services[@]}"; do
    pid=$(systemctl --user show "$service" --property=MainPID --value) || return 1
    [[ "$pid" =~ ^[1-9][0-9]*$ ]] || return 1
    cwd=$(readlink -e "/proc/$pid/cwd") || return 1
    [[ "$cwd" = "$(pwd -P)/.openpbl-runtime/releases/$build_id" ]] || return 1
  done
}

check_auxiliary_health() {
  if has_auxiliary openpbl-outbound-proxy.service; then
    curl --fail --silent --show-error --max-time 10 http://127.0.0.1:19999/health/ready >/dev/null || return 1
  fi
  if has_auxiliary openpbl-survey-nlp.service; then
    curl --fail --silent --show-error --max-time 3 http://127.0.0.1:3003/health/live >/dev/null || return 1
  fi
  if has_auxiliary openpbl-speech-alignment.service; then
    curl --fail --silent --show-error --max-time 3 http://127.0.0.1:3004/health/live >/dev/null || return 1
  fi
}

check_release_readiness() {
  local worker=openpbl-course-generation.service pid invocation runner_port=''
  pid=$(systemctl --user show "$worker" --property=MainPID --value) || return 1
  invocation=$(systemctl --user show "$worker" --property=InvocationID --value) || return 1
  [[ "$pid" =~ ^[1-9][0-9]*$ && "$invocation" =~ ^[a-f0-9]{32}$ ]] || return 1
  # Do not accept a ready line from a previous process, even after PID reuse.
  journalctl --user -b --no-pager -o cat "_SYSTEMD_INVOCATION_ID=$invocation" "_PID=$pid" \
    --grep='Course generation worker ready; durable design/content queues are active' -n 1 | \
    grep -Fq 'Course generation worker ready; durable design/content queues are active' || return 1
  if has_auxiliary openpbl-code-runner.service; then runner_port=${OPENPBL_CODE_RUNNER_PORT:-3002}; fi
  node deploy/check-release-ready.mjs "$app_port" "$runner_port" || return 1
  [[ "$(systemctl --user show "$worker" --property=InvocationID --value)" = "$invocation" ]] || return 1
}

check_javascript_asset() {
  local metadata status mime
  metadata=$(curl --fail --silent --show-error --max-time 10 --output /dev/null \
    --write-out '%{http_code} %{content_type}' "$1") || return 1
  status=${metadata%% *}
  mime=${metadata#* }
  [[ "$status" =~ ^2[0-9]{2}$ ]] || return 1
  case "${mime,,}" in
    application/javascript|application/javascript\;*|text/javascript|text/javascript\;*|application/x-javascript|application/x-javascript\;*) return 0 ;;
    *) return 1 ;;
  esac
}

show_stage 6 '检查服务和浏览器资源'
for attempt in {1..60}; do
  if check_running_release && check_auxiliary_health >/dev/null 2>&1 &&
    curl --fail --silent --show-error --max-time 3 "http://127.0.0.1:$app_port/api/health/live" >/dev/null 2>&1 &&
    check_javascript_asset "http://127.0.0.1:$app_port/vendor/pdfjs/pdf.legacy.min.mjs" >/dev/null 2>&1 &&
    check_javascript_asset "http://127.0.0.1:$app_port/vendor/pdfjs/pdf.worker.legacy.min.mjs" >/dev/null 2>&1 &&
    check_release_readiness >/dev/null 2>&1 && check_running_release; then
    printf '\n更新成功 · 服务健康检查通过\n'
    printf '  部署提交  %.8s\n  构建编号  %s\n  部署耗时  %s 分 %02d 秒\n' \
      "$revision" "$build_id" "$((SECONDS / 60))" "$((SECONDS % 60))"
    printf 'Healthy deployment: %s\n' "$revision"
    exit 0
  fi
  sleep 3
done
printf '\n更新失败 · 服务或浏览器资源未通过健康检查，请查看 systemd 用户服务日志。\n' >&2
printf 'Deployment health check failed; inspect user services. Previous commit: %s\n' "$previous_revision" >&2
# Schema migrations can make automatic rollback unsafe; leave diagnosis explicit.
exit 1
