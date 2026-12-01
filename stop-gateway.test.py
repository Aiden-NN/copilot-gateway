import json
import re
import shutil
import subprocess
import tempfile
import time
import tomllib
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parent


class StopGatewayTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name).resolve()
        self.state = self.root / '.state'
        self.state.mkdir()
        self.user = self.root / 'user'
        (self.user / '.codex').mkdir(parents=True)
        (self.user / '.claude').mkdir()
        for name in ['stopCopilotGateway', 'desktop-route.py', 'claude-route.mjs', 'claude-desktop-route.mjs']:
            content = (ROOT / name).read_text()
            content = content.replace('Path.home()', f'Path({str(self.user)!r})')
            content = content.replace('homedir()', json.dumps(str(self.user)))
            (self.root / name).write_text(content)
        self.library = self.user / 'Library/Application Support/Claude-3p/configLibrary'
        self.library.mkdir(parents=True)
        (self.library / 'desktop-entry.json').write_text(json.dumps({'inferenceProvider': 'gateway', 'inferenceGatewayBaseUrl': 'http://127.0.0.1:4141', 'inferenceCredentialKind': 'static'}))
        (self.library / '_meta.json').write_text(json.dumps({'appliedId': 'desktop-entry', 'entries': [{'id': 'desktop-entry', 'name': 'Default'}]}))
        self.config = self.user / '.codex/config.toml'
        self.settings = self.user / '.claude/settings.json'
        self.config.write_text('model = "gateway-model"\nmodel_provider = "copilot_gateway"\nmodel_catalog_json = "/gateway/catalog.json"\nweb_search = "disabled"\n[features]\nkeep = true\n[model_providers.copilot_gateway]\nbase_url = "http://127.0.0.1:4141"\n')
        (self.state / 'native-routing.json').write_text(json.dumps({'model': 'personal-model', 'model_reasoning_effort': 'high'}))
        self.settings.write_text(json.dumps({
            'permissions': {'allow': ['Read']},
            'env': {'KEEP': 'yes', 'ANTHROPIC_BASE_URL': 'http://127.0.0.1:4141', 'CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY': '1', 'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC': '1'},
            'apiKeyHelper': f"/bin/cat '{self.state / 'gateway-key'}'",
            'modelPicker': {'options': [{'model': 'gateway-model'}]},
        }))
        (self.state / 'claude-native-routing.json').write_text(json.dumps({'modelPicker': {'native': True}, 'env': {}}))
        self.auth = self.user / '.codex/auth.json'
        self.auth.write_text('{"auth_mode":"chatgpt","tokens":{"fixture":true}}\n')
        self.main = self.root / 'node_modules/@jeffreycao/copilot-api/dist/main.js'
        self.main.parent.mkdir(parents=True)
        self.main.write_text('setInterval(() => {}, 1000);\n')

    def start_gateway(self, write_pid=True):
        process = subprocess.Popen([shutil.which('node'), str(self.main), f'--api-home={self.state}', 'start', '--host', '127.0.0.1', '--port', '4141'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        self.addCleanup(self.finish_process, process)
        time.sleep(0.05)
        if write_pid:
            (self.state / 'server.pid').write_text(str(process.pid))
        return process

    def finish_process(self, process):
        if process.poll() is None:
            process.terminate()
        process.wait(timeout=5)

    def stop(self):
        return subprocess.run(['zsh', str(self.root / 'stopCopilotGateway')], capture_output=True, text=True, timeout=20)

    def assert_native(self):
        self.assertEqual(tomllib.loads(self.config.read_text()), {'model': 'personal-model', 'model_reasoning_effort': 'high', 'features': {'keep': True}})
        self.assertEqual(json.loads(self.settings.read_text()), {'permissions': {'allow': ['Read']}, 'env': {'KEEP': 'yes'}, 'modelPicker': {'native': True}})
        self.assertEqual(self.auth.read_text(), '{"auth_mode":"chatgpt","tokens":{"fixture":true}}\n')
        self.assertFalse((self.state / 'native-routing.json').exists())
        self.assertFalse((self.state / 'claude-native-routing.json').exists())
        self.assertFalse(self.library.exists())

    def test_stopped_server_still_restores_both_routes(self):
        result = self.stop()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assert_native()

    def test_managed_server_stops_and_restores_both_routes(self):
        process = self.start_gateway()
        result = self.stop()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIsNotNone(process.poll())
        self.assert_native()

    def test_missing_pid_file_still_stops_every_managed_server(self):
        processes = [self.start_gateway(False), self.start_gateway(False)]
        result = self.stop()
        self.assertEqual(result.returncode, 0, result.stderr)
        for process in processes:
            self.assertIsNotNone(process.poll())
        self.assert_native()

    def test_stale_pid_does_not_kill_unrelated_process(self):
        unrelated = subprocess.Popen(['sleep', '60'])
        self.addCleanup(self.finish_process, unrelated)
        (self.state / 'server.pid').write_text(str(unrelated.pid))
        result = self.stop()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIsNone(unrelated.poll())
        self.assertFalse((self.state / 'server.pid').exists())
        self.assert_native()

    def test_repeated_stop_preserves_native_settings(self):
        first = self.stop()
        second = self.stop()
        self.assertEqual(first.returncode, 0, first.stderr)
        self.assertEqual(second.returncode, 0, second.stderr)
        self.assert_native()

    def test_route_failure_still_stops_server_and_restores_other_client(self):
        self.config.write_text('invalid TOML [')
        process = self.start_gateway()
        result = self.stop()
        self.assertNotEqual(result.returncode, 0)
        self.assertIsNotNone(process.poll())
        self.assertNotIn('ANTHROPIC_BASE_URL', json.loads(self.settings.read_text())['env'])
        self.assertTrue((self.state / 'native-routing.json').exists())

    def test_missing_baselines_report_unrestored_gateway_routes(self):
        (self.state / 'native-routing.json').unlink()
        (self.state / 'claude-native-routing.json').unlink()
        result = self.stop()
        self.assertNotEqual(result.returncode, 0)
        self.assertNotIn('Native routing restored.', result.stdout)

    def test_shell_wrappers_clear_gateway_key_and_preserve_failure(self):
        shell_config = (Path.home() / '.zshrc').read_text()
        for name in ['stopCopilotGateway', 'useNativeCodexApp']:
            with self.subTest(command=name):
                executable = self.root / name
                executable.write_text('#!/bin/zsh\nexit 7\n')
                executable.chmod(0o700)
                function = re.search(rf'^{name}\(\) \{{\n.*?^\}}', shell_config, re.M | re.S).group()
                function = function.replace(str(ROOT), str(self.root))
                script = function + f'\nexport GITHUB_COPILOT_API_KEY=fixture\n{name}\nlocal command_result=$?\n[[ "$command_result" -eq 7 && -z ${{GITHUB_COPILOT_API_KEY+x}} ]]\n'
                result = subprocess.run(['zsh', '-f'], input=script, capture_output=True, text=True, timeout=5)
                self.assertEqual(result.returncode, 0, result.stderr)


if __name__ == '__main__':
    unittest.main()
