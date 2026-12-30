"""Exercise deployment failure boundaries without touching services or a remote host."""
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

SCRIPT = Path(__file__).resolve().parents[2] / 'deploy/deploy-systemd.sh'
CAMPUS_CHECK = SCRIPT.parents[1] / 'scripts/lib/deployment-campus-entry.mjs'
SHA = 'a' * 40
BUILD_ID = 'fixture-build'
CAMPUS_URL = 'https://campus.example.invalid/'


class DeploymentTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.log = self.root / 'commands.log'
        self.home = self.root / 'service-home'
        self.config = self.root / 'user-config'
        self.config.mkdir()
        bin_dir = self.root / 'bin'
        bin_dir.mkdir()
        fake = '''#!/usr/bin/env bash
set -eu
name=${0##*/}
printf '%s %s\\n' "$name" "$*" >> "$TEST_LOG"
case "$name:$1" in
  git:rev-parse)
    case "$2" in
      --show-toplevel) pwd ;;
      --git-path) printf '%s/lock\\n' "$PWD" ;;
      HEAD) printf '%040d\\n' 0 ;;
    esac ;;
  git:status) printf '%s' "${TEST_DIRTY:-}" ;;
  git:config) printf '%s' "${TEST_UPDATE_REMOTE:-}" ;;
  systemctl:--user)
    if [ "$2" = show ]; then
      case "$*" in
        *--property=WorkingDirectory*)
          if [[ " ${TEST_FOREIGN_SERVICES:-} " = *" $3 "* ]]; then
            printf '%s/another-project\\n' "$PWD"
          else pwd; fi ;;
        *--property=EnvironmentFiles*)
          if [ "$3" = openpbl-course-generation.service ]; then
            printf '%s' "${TEST_WORKER_ENVIRONMENT_FILES:-${TEST_ENVIRONMENT_FILES:-}}"
          else printf '%s' "${TEST_ENVIRONMENT_FILES:-}"; fi ;;
        *--property=Environment*)
          if [[ ${TEST_SERVICE_ENVIRONMENT+x} ]]; then
            printf '%s\\n' "$TEST_SERVICE_ENVIRONMENT"
          elif [ "$3" = openpbl-course-generation.service ] && [[ ${TEST_WORKER_ENVIRONMENT+x} ]]; then
            printf '%s\\n' "$TEST_WORKER_ENVIRONMENT"
          else
            while IFS= read -r line; do
              case "$line" in Environment=*) printf '%s\\n' "${line#Environment=}";; esac
            done < "$XDG_CONFIG_HOME/systemd/user/$3.d/90-openpbl-release.conf"
          fi ;;
        *--property=UnsetEnvironment*) printf '%s' "${TEST_UNSET_ENVIRONMENT:-}" ;;
        *--property=InvocationID*) printf '%032d' 1 ;;
        *--property=MainPID*)
          if [ "$3" = openpbl.service ]; then printf '%s\\n' "${TEST_WEB_PID:-123}"
          else printf '%s\\n' "${TEST_WORKER_PID:-456}"; fi ;;
      esac
    elif [ "$2" = is-active ]; then
      for argument in "$@"; do
        if [[ " ${TEST_INACTIVE_SERVICES:-} " = *" $argument "* ]]; then exit 3; fi
      done
    fi ;;
  pnpm:build)
    if [ "${TEST_MISSING_BUILD_ID:-0}" != 1 ]; then
      mkdir -p .next-build
      printf 'fixture-build\\n' > .next-build/BUILD_ID
    fi
    exit "${TEST_BUILD_EXIT:-0}" ;;
  node:scripts/lib/production-runtime-release.mjs)
    printf '%s/.openpbl-runtime/releases/%s/server.js\n' "$2" "$3"
    exit "${TEST_PREPARED_EXIT:-0}" ;;
  node:scripts/lib/deployment-campus-entry.mjs) exec "$TEST_REAL_NODE" "$TEST_CAMPUS_CHECK" "$2" ;;
  node:deploy/check-release-ready.mjs) exit "${TEST_READINESS_EXIT:-0}" ;;
  journalctl:--user)
    [[ "${TEST_WORKER_READY:-1}" = 1 ]] || exit 1
    echo 'Course generation worker ready; durable design/content queues are active' ;;
  python3:scripts/setup-survey-nlp.py) exit "${TEST_NLP_EXIT:-0}" ;;
  python3:scripts/setup-speech-alignment.py) exit "${TEST_ALIGNMENT_EXIT:-0}" ;;
  python3:-) exec "$TEST_REAL_PYTHON" "$@" ;;
  readlink:-e)
    if [ "$2" = /proc/123/cwd ]; then
      printf '%s\\n' "${TEST_WEB_CWD:-$PWD/.openpbl-runtime/releases/fixture-build}"
    elif [ "$2" = /proc/456/cwd ]; then
      printf '%s\\n' "${TEST_WORKER_CWD:-$PWD/.openpbl-runtime/releases/fixture-build}"
    else exit 1; fi ;;
  curl:*)
    case "$*" in
      *'/vendor/pdfjs/pdf.worker.legacy.min.mjs')
        printf '%s %s' "${TEST_WORKER_STATUS:-200}" "${TEST_WORKER_MIME:-application/javascript}"
        exit "${TEST_WORKER_EXIT:-0}" ;;
      *'/vendor/pdfjs/pdf.legacy.min.mjs')
        printf '%s %s' "${TEST_PDF_STATUS:-200}" "${TEST_PDF_MIME:-application/javascript}"
        exit "${TEST_PDF_EXIT:-0}" ;;
    esac
    exit "${TEST_HEALTH_EXIT:-0}" ;;
  flock:*) exit "${TEST_LOCK_EXIT:-0}" ;;
esac
'''
        for command in ['git', 'pnpm', 'node', 'python3', 'systemctl', 'journalctl', 'curl', 'sleep', 'flock', 'readlink']:
            p = bin_dir / command
            p.write_text(fake)
            p.chmod(0o755)
        self.env = {**os.environ, 'PATH': f'{bin_dir}:{os.environ["PATH"]}',
                    'HOME': str(self.home), 'XDG_CONFIG_HOME': str(self.config),
                    'TEST_REAL_NODE': shutil.which('node'), 'TEST_CAMPUS_CHECK': str(CAMPUS_CHECK),
                    'TEST_LOG': str(self.log), 'TEST_REAL_PYTHON': sys.executable}

    def pin_path(self, service='openpbl.service'):
        return self.config / 'systemd/user' / f'{service}.d/90-openpbl-release.conf'

    def environment_file(self, name, value):
        filename = self.root / name
        filename.write_text(value)
        return f'{filename} (ignore_errors=no)\n'

    def run_deploy(self, sha=SHA, **env):
        result = subprocess.run(['bash', str(SCRIPT), sha, str(self.root)],
                                env={**self.env, **env}, text=True, capture_output=True)
        calls = self.log.read_text() if self.log.exists() else ''
        return result, calls

    def campus_fixture(self, address=CAMPUS_URL, html=None, deployment='public'):
        site = self.home / '.config/openpbl/site.env'
        site.parent.mkdir(parents=True, exist_ok=True)
        site.write_text(f'OPENPBL_DEPLOYMENT_ID={deployment}\nNEXT_PUBLIC_CAMPUS_ENTRY_URL="{address}"\n')
        if html is not None:
            homepage = self.root / f'.openpbl-runtime/releases/{BUILD_ID}/.next-build/server/app/index.html'
            homepage.parent.mkdir(parents=True, exist_ok=True)
            homepage.write_text(html)

    def test_public_release_with_host_config_and_homepage_link_is_deployed(self):
        self.campus_fixture(address=CAMPUS_URL.rstrip('/'), html=(
            f'<main><a href="{CAMPUS_URL}"><span>校园版入口<small>需连接校园网</small></span></a></main>'
        ))
        result, calls = self.run_deploy(NEXT_PUBLIC_CAMPUS_ENTRY_URL='https://override.invalid/')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn('生产版本首页校园版入口校验通过', result.stdout)
        check = 'node scripts/lib/deployment-campus-entry.mjs'
        self.assertLess(calls.index(check), calls.index('systemctl --user daemon-reload'))
        self.assertLess(calls.index(check), calls.index('systemctl --user restart'))

    def test_public_release_without_matching_homepage_link_preserves_pins(self):
        previous = '[Service]\nEnvironment=OPENPBL_RUNTIME_BUILD_ID=previous\n'
        self.pin_path().parent.mkdir(parents=True)
        self.pin_path().write_text(previous)
        for html, diagnostic in [
            (None, '生产版本缺少首页 HTML'),
            (f'<main><script>const entry = "{CAMPUS_URL} 校园版入口";</script></main>', '首页缺少'),
            (f'<main><a href="{CAMPUS_URL}">其他链接</a><span>校园版入口</span></main>', '首页缺少'),
            ('<main><a href="https://wrong.invalid/">校园版入口</a></main>', '首页缺少'),
        ]:
            with self.subTest(html=html):
                self.campus_fixture(html=html)
                result, calls = self.run_deploy()
                self.assertNotEqual(result.returncode, 0)
                self.assertIn(diagnostic, result.stderr)
                self.assertNotIn('systemctl --user daemon-reload', calls)
                self.assertNotIn('systemctl --user restart', calls)
                self.assertEqual(self.pin_path().read_text(), previous)
                self.assertFalse(self.pin_path('openpbl-course-generation.service').exists())

    def test_public_release_rejects_missing_or_invalid_host_address(self):
        for address in ['', 'http://campus.example.invalid/', 'https://user:password@campus.example.invalid/']:
            with self.subTest(address=address):
                self.campus_fixture(address=address)
                result, calls = self.run_deploy(NEXT_PUBLIC_CAMPUS_ENTRY_URL=CAMPUS_URL)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn('NEXT_PUBLIC_CAMPUS_ENTRY_URL', result.stderr)
                self.assertNotIn('password', result.stderr)
                self.assertNotIn('systemctl --user restart', calls)

    def test_campus_release_does_not_require_campus_link(self):
        self.campus_fixture(address='', deployment='campus')
        result, _calls = self.run_deploy()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertNotIn('校园版入口校验', result.stdout)

    def test_verified_revision_becomes_healthy(self):
        result, calls = self.run_deploy()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn(f'git checkout --no-overwrite-ignore --detach {SHA}', calls)
        self.assertIn('Healthy deployment:', result.stdout)
        self.assertLess(result.stdout.index('[4/6] 构建生产版本'), result.stdout.index('[5/6] 切换并重启服务'))
        self.assertLess(result.stdout.index('[6/6] 检查服务和浏览器资源'), result.stdout.index('更新成功'))
        self.assertIn(f'部署提交  {SHA[:8]}', result.stdout)
        self.assertIn(f'构建编号  {BUILD_ID}', result.stdout)
        self.assertLess(calls.index('pnpm build'), calls.index('systemctl --user restart'))
        prepared = f'node scripts/lib/production-runtime-release.mjs {self.root} {BUILD_ID}'
        self.assertLess(calls.index('pnpm build'), calls.index(prepared))
        self.assertLess(calls.index(prepared), calls.index('systemctl --user restart'))
        self.assertLess(calls.index('--property=Environment'), calls.index('systemctl --user restart'))
        self.assertIn('openpbl-survey-nlp.service', calls)
        self.assertIn('http://127.0.0.1:3003/health/live', calls)
        self.assertIn('/vendor/pdfjs/pdf.legacy.min.mjs', calls)
        self.assertIn('/vendor/pdfjs/pdf.worker.legacy.min.mjs', calls)
        self.assertIn('_SYSTEMD_INVOCATION_ID=' + '0' * 31 + '1 _PID=456', calls)
        self.assertIn('node deploy/check-release-ready.mjs 3000 3002', calls)

    def test_current_worker_log_and_authenticated_readiness_are_required(self):
        for env in (dict(TEST_WORKER_READY='0'), dict(TEST_READINESS_EXIT='1')):
            with self.subTest(env=env):
                result, _ = self.run_deploy(**env)
                self.assertNotEqual(result.returncode, 0)
                self.assertNotIn('Healthy deployment:', result.stdout)

    def test_incomplete_prepared_release_preserves_running_services(self):
        result, calls = self.run_deploy(TEST_PREPARED_EXIT='1')
        self.assertNotEqual(result.returncode, 0)
        self.assertNotIn('systemctl --user restart', calls)
        self.assertNotIn('Healthy deployment:', result.stdout)

    def test_missing_build_identity_preserves_running_services(self):
        result, calls = self.run_deploy(TEST_MISSING_BUILD_ID='1')
        self.assertNotEqual(result.returncode, 0)
        self.assertNotIn('systemctl --user restart', calls)

    def test_conflicting_or_empty_higher_priority_runtime_pin_preserves_running_services(self):
        for pin in ['older-build', '']:
            with self.subTest(pin=pin):
                result, calls = self.run_deploy(
                    TEST_SERVICE_ENVIRONMENT=f'OPENPBL_RUNTIME_BUILD_ID={pin} SECRET=do-not-print')
                self.assertNotEqual(result.returncode, 0)
                self.assertIn('OPENPBL_RUNTIME_BUILD_ID', result.stderr)
                self.assertNotIn('systemctl --user restart', calls)
                self.assertNotIn('Healthy deployment:', result.stdout)
                self.assertNotIn('do-not-print', result.stdout + result.stderr + calls)
                self.assertFalse(self.pin_path().exists())
                self.assertFalse(self.pin_path('openpbl-course-generation.service').exists())

    def test_matching_quoted_runtime_pin_can_be_deployed(self):
        result, calls = self.run_deploy(
            TEST_SERVICE_ENVIRONMENT=f'"OPENPBL_RUNTIME_BUILD_ID={BUILD_ID}" "SECRET=do not print"')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn('Healthy deployment:', result.stdout)
        self.assertNotIn('do not print', result.stdout + result.stderr + calls)

    def test_invalid_environment_output_preserves_running_services(self):
        result, calls = self.run_deploy(TEST_SERVICE_ENVIRONMENT='SECRET="unterminated')
        self.assertNotEqual(result.returncode, 0)
        self.assertNotIn('systemctl --user restart', calls)
        self.assertNotIn('unterminated', result.stdout + result.stderr + calls)

    def test_failed_local_model_setup_preserves_running_services(self):
        result, calls = self.run_deploy(TEST_NLP_EXIT='1')
        self.assertNotEqual(result.returncode, 0)
        self.assertNotIn('pnpm build', calls)
        self.assertNotIn('systemctl --user restart', calls)

    def test_dirty_checkout_is_preserved(self):
        result, calls = self.run_deploy(TEST_DIRTY=' M user-work.ts')
        self.assertNotEqual(result.returncode, 0)
        self.assertNotIn('git checkout', calls)
        self.assertNotIn('pnpm install', calls)

    def test_failed_build_does_not_restart_live_services(self):
        result, calls = self.run_deploy(TEST_BUILD_EXIT='1')
        self.assertIn('更新失败 · 构建生产版本（退出码 1）', result.stderr)
        self.assertNotIn('更新成功', result.stdout)
        self.assertNotEqual(result.returncode, 0)
        self.assertNotIn('systemctl --user restart', calls)
        self.assertFalse(self.pin_path().exists())
        self.assertFalse(self.pin_path('openpbl-course-generation.service').exists())

    def test_failed_health_is_not_reported_as_success(self):
        result, calls = self.run_deploy(TEST_HEALTH_EXIT='1')
        self.assertNotEqual(result.returncode, 0)
        self.assertNotIn('Healthy deployment:', result.stdout)
        self.assertEqual(calls.count('curl --fail'), 60)

    def test_failed_browser_asset_checks_are_not_reported_as_healthy(self):
        for env in [
            {'TEST_PDF_EXIT': '22'},
            {'TEST_PDF_MIME': 'text/html'},
            {'TEST_PDF_STATUS': '302'},
            {'TEST_WORKER_EXIT': '22'},
            {'TEST_WORKER_MIME': 'application/octet-stream'},
        ]:
            with self.subTest(env=env):
                result, calls = self.run_deploy(**env)
                self.assertNotEqual(result.returncode, 0)
                self.assertNotIn('Healthy deployment:', result.stdout)
                self.assertIn('Deployment health check failed', result.stderr)

    def test_javascript_mime_parameters_are_accepted(self):
        result, _calls = self.run_deploy(TEST_PDF_MIME='text/javascript; charset=UTF-8',
                                        TEST_WORKER_MIME='application/javascript; charset=UTF-8')
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_busy_checkout_is_not_updated(self):
        result, calls = self.run_deploy(TEST_LOCK_EXIT='1')
        self.assertNotEqual(result.returncode, 0)
        self.assertNotIn('git fetch', calls)

    def test_selected_remote_is_used_for_the_verified_revision(self):
        for settings, remote in [({}, 'origin'), ({'TEST_UPDATE_REMOTE': 'github'}, 'github'),
                                 ({'TEST_UPDATE_REMOTE': 'gitee', 'OPENPBL_DEPLOY_REMOTE': 'github'}, 'github')]:
            with self.subTest(remote=remote):
                result, calls = self.run_deploy(**settings)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertIn(f'git fetch --no-tags {remote} {SHA}', calls)

    def test_public_direct_network_does_not_require_inactive_auxiliary_services(self):
        auxiliary = ('openpbl-code-runner.service openpbl-survey-nlp.service '
                     'openpbl-speech-alignment.service openpbl-outbound-proxy.service')
        result, calls = self.run_deploy(TEST_INACTIVE_SERVICES=auxiliary,
                                       TEST_NLP_EXIT='1', TEST_ALIGNMENT_EXIT='1')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertNotIn('python3 scripts/setup-', calls)
        self.assertNotIn('127.0.0.1:19999', calls)
        self.assertNotIn('127.0.0.1:3003', calls)
        self.assertNotIn('127.0.0.1:3004', calls)
        restarts = [line for line in calls.splitlines() if 'systemctl --user restart' in line]
        self.assertEqual(restarts, ['systemctl --user restart openpbl.service openpbl-course-generation.service'])

    def test_other_projects_auxiliary_service_is_left_running(self):
        result, calls = self.run_deploy(TEST_FOREIGN_SERVICES='openpbl-outbound-proxy.service')
        self.assertEqual(result.returncode, 0, result.stderr)
        restarts = [line for line in calls.splitlines() if 'systemctl --user restart' in line]
        self.assertNotIn('openpbl-outbound-proxy.service', restarts[0])
        self.assertNotIn('127.0.0.1:19999', calls)

    def test_required_services_must_belong_to_this_project(self):
        result, calls = self.run_deploy(TEST_FOREIGN_SERVICES='openpbl-course-generation.service')
        self.assertNotEqual(result.returncode, 0)
        self.assertNotIn('git fetch', calls)
        self.assertNotIn('systemctl --user restart', calls)

    def test_success_updates_both_managed_pins_without_changing_local_configuration(self):
        site = self.root / 'site.env'
        original_site = 'OPENPBL_PUBLIC_BASE_URL=https://public.example.invalid\nSECRET=preserve-me\n'
        site.write_text(original_site)
        other = self.pin_path().with_name('40-runtime-build.conf')
        other.parent.mkdir(parents=True)
        other.write_text('[Service]\nEnvironment=OPENPBL_RUNTIME_BUILD_ID=older-build\n')
        original_other = other.read_bytes()
        result, calls = self.run_deploy(TEST_ENVIRONMENT_FILES=f'{site} (ignore_errors=no)\n')
        self.assertEqual(result.returncode, 0, result.stderr)
        for service in ['openpbl.service', 'openpbl-course-generation.service']:
            self.assertEqual(self.pin_path(service).read_text(),
                             f'[Service]\nEnvironment=OPENPBL_RUNTIME_BUILD_ID={BUILD_ID}\n')
        self.assertEqual(site.read_text(), original_site)
        self.assertEqual(other.read_bytes(), original_other)
        self.assertNotIn('preserve-me', result.stdout + result.stderr + calls)

    def test_environment_file_conflict_restores_previous_pins_before_restart(self):
        previous = b'[Service]\n# preserve existing bytes\nEnvironment=OPENPBL_RUNTIME_BUILD_ID=previous\n'
        self.pin_path().parent.mkdir(parents=True)
        self.pin_path().write_bytes(previous)
        self.pin_path().chmod(0o600)
        metadata = self.environment_file('site.env', 'OPENPBL_RUNTIME_BUILD_ID=older-build\nSECRET=hidden\n')
        result, calls = self.run_deploy(TEST_ENVIRONMENT_FILES=metadata)
        self.assertNotEqual(result.returncode, 0)
        self.assertNotIn('systemctl --user restart', calls)
        self.assertEqual(self.pin_path().read_bytes(), previous)
        self.assertEqual(self.pin_path().stat().st_mode & 0o777, 0o600)
        self.assertFalse(self.pin_path('openpbl-course-generation.service').exists())
        self.assertNotIn('hidden', result.stdout + result.stderr + calls)

    def test_worker_environment_conflict_is_detected_before_web_restart(self):
        metadata = self.environment_file('worker.env', 'OPENPBL_RUNTIME_BUILD_ID=other-worker\n')
        for settings in [{'TEST_WORKER_ENVIRONMENT_FILES': metadata},
                         {'TEST_WORKER_ENVIRONMENT': 'OPENPBL_RUNTIME_BUILD_ID=other-worker'},
                         {'TEST_UNSET_ENVIRONMENT': 'OPENPBL_RUNTIME_BUILD_ID'}]:
            with self.subTest(settings=settings):
                result, calls = self.run_deploy(**settings)
                self.assertNotEqual(result.returncode, 0)
                self.assertNotIn('systemctl --user restart', calls)
                self.assertFalse(self.pin_path().exists())
                self.assertFalse(self.pin_path('openpbl-course-generation.service').exists())

    def test_matching_environment_file_pin_and_optional_missing_file_are_accepted(self):
        metadata = self.environment_file('site.env', f'OPENPBL_RUNTIME_BUILD_ID="{BUILD_ID}"\n')
        metadata += f'{self.root}/missing.env (ignore_errors=yes)\n'
        result, _calls = self.run_deploy(TEST_ENVIRONMENT_FILES=metadata)
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_environment_file_order_and_continuations_match_the_effective_pin(self):
        first = self.environment_file('first.env', 'OPENPBL_RUNTIME_BUILD_ID=old-build\n')
        final = self.environment_file('final.env',
                                      'SECRET="line one\nline two"\n'
                                      'OPENPBL_RUNTIME_BUILD_ID="fixture-\\\nbuild"\n')
        result, _calls = self.run_deploy(TEST_ENVIRONMENT_FILES=first + final)
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_escaped_whitespace_in_an_unquoted_pin_is_rejected_before_restart(self):
        metadata = self.environment_file('site.env',
                                         'OPENPBL_RUNTIME_BUILD_ID=\\ fixture-build\n')
        result, calls = self.run_deploy(TEST_ENVIRONMENT_FILES=metadata)
        self.assertNotEqual(result.returncode, 0)
        self.assertNotIn('systemctl --user restart', calls)
        self.assertFalse(self.pin_path().exists())
        self.assertFalse(self.pin_path('openpbl-course-generation.service').exists())

    def test_a_literal_trailing_backslash_cannot_hide_the_next_pin_assignment(self):
        metadata = self.environment_file('site.env',
                                         'OTHER=ends-with-two-backslashes\\\\\n'
                                         'OPENPBL_RUNTIME_BUILD_ID=older-build\n')
        result, calls = self.run_deploy(TEST_ENVIRONMENT_FILES=metadata)
        self.assertNotEqual(result.returncode, 0)
        self.assertNotIn('systemctl --user restart', calls)
        self.assertFalse(self.pin_path().exists())
        self.assertFalse(self.pin_path('openpbl-course-generation.service').exists())

    def test_unquoted_pin_line_continuation_is_accepted(self):
        metadata = self.environment_file('site.env',
                                         'OPENPBL_RUNTIME_BUILD_ID=fixture-\\\nbuild\n')
        result, _calls = self.run_deploy(TEST_ENVIRONMENT_FILES=metadata)
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_unreadable_required_environment_configuration_stops_before_restart(self):
        for metadata in [f'{self.root}/missing.env (ignore_errors=no)\n', 'unrecognized metadata']:
            with self.subTest(metadata=metadata):
                result, calls = self.run_deploy(TEST_ENVIRONMENT_FILES=metadata)
                self.assertNotEqual(result.returncode, 0)
                self.assertNotIn('systemctl --user restart', calls)
                self.assertFalse(self.pin_path().exists())

    def test_wrong_runtime_cwd_or_missing_pid_never_reports_success(self):
        for settings in [{'TEST_WEB_CWD': str(self.root)},
                         {'TEST_WORKER_CWD': str(self.root)}, {'TEST_WORKER_PID': '0'},
                         {'TEST_INACTIVE_SERVICES': 'openpbl-course-generation.service'}]:
            with self.subTest(settings=settings):
                result, calls = self.run_deploy(**settings)
                self.assertNotEqual(result.returncode, 0)
                self.assertNotIn('Healthy deployment:', result.stdout)
                self.assertIn('Deployment health check failed', result.stderr)
                self.assertIn('systemctl --user restart', calls)
                # A failed post-start check must not pretend to undo migrations.
                self.assertIn(BUILD_ID, self.pin_path().read_text())

    def test_invalid_revision_does_not_execute_commands(self):
        result, calls = self.run_deploy(sha='main; echo unexpected')
        self.assertEqual(result.returncode, 2)
        self.assertEqual(calls, '')


if __name__ == '__main__':
    unittest.main()
