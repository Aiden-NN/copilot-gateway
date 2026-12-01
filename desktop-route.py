import datetime
import json
import os
import re
import sqlite3
import subprocess
import sys
import tempfile
import tomllib
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent
STATE = ROOT / '.state'
CONFIG = Path.home() / '.codex/config.toml'
PROFILE = Path.home() / '.codex/copilot-desktop.config.toml'
CATALOG = Path.home() / '.codex/copilot-model-catalog.json'
SNAPSHOT = STATE / 'native-routing.json'
ROUTING_KEYS = ('model', 'model_provider', 'model_catalog_json', 'model_reasoning_effort', 'web_search')
PROVIDER_ID = 'copilot_gateway'


def atomic_write(path, content):
    fd, temporary = tempfile.mkstemp(prefix='.' + path.name + '.', dir=path.parent)
    try:
        with os.fdopen(fd, 'w') as output:
            output.write(content)
            output.flush()
            os.fsync(output.fileno())
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def rewrite_config(text, routing, provider=''):
    lines = text.splitlines(keepends=True)
    output = []
    in_root = True
    in_gateway = False
    root_inserted = False
    assignments = ''.join(f'{key} = {json.dumps(value)}\n' for key, value in routing.items() if value is not None)
    for line in lines:
        header = re.match(r'^\s*\[([^\]]+)\]\s*(?:#.*)?$', line.strip())
        if header:
            if not root_inserted:
                # Drop blank lines left by removed assignments so repeated switches do not accumulate them.
                while output and not output[-1].strip():
                    output.pop()
                if output:
                    output.append('\n')
                if assignments:
                    output.append(assignments + '\n')
                root_inserted = True
            in_root = False
            in_gateway = header.group(1) in (f'model_providers.{PROVIDER_ID}', f'model_providers.{PROVIDER_ID}.auth')
        if in_gateway:
            continue
        assignment = re.match(r'^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=', line)
        if in_root and assignment and assignment.group(1) in ROUTING_KEYS:
            continue
        output.append(line)
    if not root_inserted:
        output.append('\n' + assignments)
    result = ''.join(output).rstrip() + '\n'
    if provider:
        result += '\n' + provider
    before = tomllib.loads(text)
    after = tomllib.loads(result)
    for key in ROUTING_KEYS:
        if after.get(key) != routing.get(key):
            raise RuntimeError('The generated configuration does not match the requested route.')
        before.pop(key, None)
        after.pop(key, None)
    for settings in (before, after):
        providers = settings.get('model_providers', {})
        providers.pop(PROVIDER_ID, None)
        if not providers:
            settings.pop('model_providers', None)
    if before != after:
        raise RuntimeError('The configuration layout cannot be edited without changing unrelated settings.')
    return result


def prepare():
    cli_profile = Path.home() / '.codex/copilot.config.toml'
    if not cli_profile.exists():
        raise RuntimeError('Run useCopilotGateway and finish GitHub sign-in before configuring the app.')
    settings = tomllib.loads(cli_profile.read_text())
    key = (STATE / 'gateway-key').read_text().strip()
    request = urllib.request.Request('http://127.0.0.1:4141/models?client_version=0.159.2', headers={
        'Authorization': 'Bearer ' + key,
        'User-Agent': 'codex-tui/0.159.2 (macOS; arm64)',
        'originator': 'codex-tui',
        'version': '0.159.2',
        'Accept': 'application/json',
    })
    with urllib.request.urlopen(request, timeout=30) as response:
        catalog = json.load(response)
    models = catalog.get('models') if isinstance(catalog, dict) else None
    if not isinstance(models, list) or not models or not all(isinstance(model, dict) and isinstance(model.get('slug'), str) for model in models):
        raise RuntimeError('Gateway returned an invalid Codex model catalog. Native routing was preserved.')
    if settings['model'] not in {model['slug'] for model in models}:
        raise RuntimeError('The selected Copilot model is missing from the app catalog. Native routing was preserved.')
    for model in models:
        model['supports_search_tool'] = True
    atomic_write(CATALOG, json.dumps(catalog, indent=2) + '\n')
    routing = {'model': settings['model'], 'model_provider': PROVIDER_ID, 'model_catalog_json': str(CATALOG), 'web_search': 'disabled'}
    if 'model_reasoning_effort' in settings:
        routing['model_reasoning_effort'] = settings['model_reasoning_effort']
    provider = f'''[model_providers.{PROVIDER_ID}]
name = "OpenAI"
base_url = "http://127.0.0.1:4141"
wire_api = "responses"
supports_websockets = false
stream_idle_timeout_ms = 300000

[model_providers.{PROVIDER_ID}.auth]
command = "/bin/cat"
args = [{json.dumps(str(STATE / 'gateway-key'))}]
timeout_ms = 5000
refresh_interval_ms = 300000
'''
    atomic_write(PROFILE, rewrite_config('', routing, provider))
    return routing, provider


def gateway_healthy():
    try:
        key = (STATE / 'gateway-key').read_text().strip()
        request = urllib.request.Request('http://127.0.0.1:4141/v1/models', headers={'Authorization': 'Bearer ' + key})
        with urllib.request.urlopen(request, timeout=3) as response:
            return response.status == 200
    except Exception:
        return False


def app_processes():
    result = subprocess.run(['ps', '-axo', 'pid=,lstart=,command='], capture_output=True, text=True, check=False)
    processes = []
    for line in result.stdout.splitlines():
        match = re.match(r'^\s*(\d+)\s+(\w{3}\s+\w{3}\s+\d+\s+[\d:]+\s+\d{4})\s+(.*)$', line)
        if match and re.search(r'/(ChatGPT|Codex)\.app/Contents/MacOS/(ChatGPT|Codex)$', match.group(3)):
            started = datetime.datetime.strptime(' '.join(match.group(2).split()), '%a %b %d %H:%M:%S %Y')
            processes.append((int(match.group(1)), started, match.group(3)))
    return processes


def recent_threads(limit=8):
    database = Path.home() / '.codex/state_5.sqlite'
    if not database.exists():
        return []
    try:
        connection = sqlite3.connect(f'file:{database}?mode=ro', uri=True, timeout=2)
        try:
            return connection.execute(
                'SELECT id, model_provider, model, updated_at, title FROM threads '
                "WHERE archived = 0 AND (source = 'vscode' OR source = 'cli' OR source = 'exec') "
                'ORDER BY updated_at DESC LIMIT ?', (limit,)).fetchall()
        finally:
            connection.close()
    except sqlite3.Error:
        return []


def status():
    settings = tomllib.loads(CONFIG.read_text())
    provider = settings.get('model_provider') or 'openai'
    route = 'copilot' if provider == PROVIDER_ID else 'native'
    print(f'Shared config route: {route} (model_provider={provider}, model={settings.get("model")})')
    print(f'Gateway on 127.0.0.1:4141: {"responding" if gateway_healthy() else "NOT responding"}')
    config_changed = datetime.datetime.fromtimestamp(CONFIG.stat().st_mtime)
    processes = app_processes()
    if not processes:
        print('Codex desktop app: not running')
    for pid, started, _ in processes:
        stale = started < config_changed.replace(microsecond=0)
        note = ' -> started before config.toml last changed; restart it if you switched routes since opening it' if stale else ''
        print(f'Codex desktop app: PID {pid}, started {started:%Y-%m-%d %H:%M:%S}{note}')
    threads = recent_threads()
    if threads:
        print('\nRecent chats (each chat keeps the provider it was created with):')
        for thread_id, thread_provider, model, updated_at, title in threads:
            label = 'Copilot' if thread_provider == PROVIDER_ID else 'ChatGPT' if thread_provider == 'openai' else thread_provider
            when = datetime.datetime.fromtimestamp(updated_at).strftime('%m-%d %H:%M')
            heading = ' '.join((title or '').split())[:50]
            print(f'  {when}  {label:<8} {model or "":<14} {thread_id}  {heading}')
    if route == 'copilot' and any(row[1] != PROVIDER_ID for row in threads):
        print('\nChats marked ChatGPT still use your ChatGPT/Codex quota when you continue them. Start a NEW chat to use Copilot.')


def switch(mode):
    if mode == 'status':
        status()
        return
    STATE.mkdir(mode=0o700, exist_ok=True)
    lock = STATE / 'desktop-config.lock'
    try:
        lock.mkdir()
    except FileExistsError:
        raise RuntimeError('Another desktop configuration command is running. If it was interrupted, remove ' + str(lock))
    try:
        if mode == 'prepare':
            prepare()
            print('Prepared desktop profile and model catalog. Shared routing is unchanged.')
            return
        original = CONFIG.read_text()
        parsed = tomllib.loads(original)
        if mode == 'copilot':
            routing, provider = prepare()
            if not SNAPSHOT.exists():
                if PROVIDER_ID in parsed.get('model_providers', {}) or parsed.get('model_provider') == PROVIDER_ID:
                    raise RuntimeError('An existing copilot_gateway provider has no saved native baseline. Resolve it before switching.')
                baseline = {key: parsed.get(key) for key in ROUTING_KEYS}
                atomic_write(SNAPSHOT, json.dumps(baseline, indent=2) + '\n')
                backup = STATE / ('codex-native-' + datetime.datetime.now().strftime('%Y%m%d-%H%M%S') + '.toml')
                atomic_write(backup, original)
            updated = rewrite_config(original, routing, provider)
        elif mode == 'native':
            if not SNAPSHOT.exists():
                if parsed.get('model_provider') == PROVIDER_ID:
                    raise RuntimeError('Codex still uses Copilot but its saved native routing is missing. Restore the native configuration from a private backup before using personal accounts.')
                print('No desktop switch has been applied. Native configuration is unchanged.')
                return
            routing = json.loads(SNAPSHOT.read_text())
            updated = rewrite_config(original, routing)
        else:
            raise RuntimeError('Usage: desktop-route.py prepare|copilot|native|status')
        if CONFIG.read_text() != original:
            raise RuntimeError('Codex configuration changed during setup. Retry to preserve those edits.')
        atomic_write(CONFIG, updated)
        if mode == 'native':
            SNAPSHOT.unlink()
        print(f'Codex app routing is now {mode}. Save your work, fully quit the app, and reopen it; start a new chat.')
        if mode == 'copilot':
            print('Note: existing chats stay bound to the provider they were created with. Continuing a chat created '
                  'under native routing still uses your ChatGPT/Codex quota; only NEW chats use Copilot.')
        else:
            print('Note: chats created while routing was copilot still need the gateway when you continue them.')
    finally:
        lock.rmdir()


if __name__ == '__main__':
    try:
        if len(sys.argv) != 2:
            raise RuntimeError('Usage: desktop-route.py prepare|copilot|native|status')
        switch(sys.argv[1])
    except Exception as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
