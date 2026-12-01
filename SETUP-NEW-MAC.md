# Set up the Copilot gateway on another Mac

Steps 1 and 4 to 9 run from inside the `copilot-gateway` folder.

## 1. Move the code (start on the old Mac)

Pick one option. Never copy `.state/`: it holds credentials, and its saved routing snapshots would make the new Mac "restore" the old Mac's Codex and Claude settings.

### Option A: GitHub

On the old Mac, commit and push everything first. A clone only contains what has been pushed.

```bash
git status --short
```

```bash
git add -A && git commit -m "feat: add Claude desktop and split routing" && git push origin main
```

On the new Mac, create an SSH key for the personal GitHub account:

```bash
mkdir -p -m 700 ~/.ssh && ssh-keygen -t ed25519 -f ~/.ssh/personal_key
```

Add the contents of `~/.ssh/personal_key.pub` in GitHub under Settings, SSH and GPG keys. Then add the host alias:

```bash
cat >> ~/.ssh/config <<'EOF'

Host github.com-personal
  HostName github.com
  User git
  IdentityFile ~/.ssh/personal_key
  IdentitiesOnly yes
  AddKeysToAgent yes
  UseKeychain yes
EOF
```

After installing the tools in step 2, clone:

```bash
mkdir -p ~/Projects/PersonalProjects && cd ~/Projects/PersonalProjects && git clone git@github.com-personal:Aiden-NN/copilot-gateway.git && cd copilot-gateway
```

### Option B: copy an archive

On the old Mac:

```bash
COPYFILE_DISABLE=1 tar --exclude=.state --exclude=node_modules --exclude=__pycache__ -czf ~/Desktop/copilot-gateway.tgz -C .. copilot-gateway
```

Send the archive to the new Mac (AirDrop saves it to Downloads), then:

```bash
mkdir -p ~/Projects/PersonalProjects && tar -xzf ~/Downloads/copilot-gateway.tgz -C ~/Projects/PersonalProjects && cd ~/Projects/PersonalProjects/copilot-gateway
```

Any other folder works if its path has no spaces or quotes.

## 2. Install the tools (new Mac)

| Need | Why |
| --- | --- |
| Command Line Tools | `git` |
| Node 22.13 or newer | gateway and route scripts |
| Python 3.11 or newer | `desktop-route.py` uses `tomllib`; the macOS `/usr/bin/python3` 3.9 fails |
| GitHub account with a Copilot subscription | upstream models |
| Codex desktop app (may be named `ChatGPT.app`) | Codex routing and `restartCodexApp` |
| Claude desktop app | Claude desktop routing and `restartClaudeDesktopApp` |
| Claude Code CLI | `copilotClaude` and native Claude login (old Mac: 2.1.296) |
| Codex CLI | `codex --profile copilot` and native Codex login (old Mac: 0.172.0) |

`curl`, `lsof`, `osascript`, `sips` and `openssl` ship with macOS.

```bash
xcode-select --install
```

Install Homebrew from https://brew.sh. If `brew` is then not found, add it to your `PATH` (Apple silicon path):

```bash
echo 'eval "$(/opt/homebrew/bin/brew shellenv)"' >> ~/.zprofile && eval "$(/opt/homebrew/bin/brew shellenv)"
```

Then:

```bash
brew install node python
```

Check both versions. The second command must finish without an error:

```bash
node --version
```

```bash
python3 -c 'import sys, tomllib; print(sys.version)'
```

## 3. Sign in to the personal accounts

These logins are what the native routes use. Sign in before the first switch.

```bash
codex login
```

```bash
claude auth login --claudeai
```

Also open both desktop apps once and sign in.

## 4. Install dependencies

```bash
npm ci --no-fund --no-audit
```

The output must include `patch-tool-schema: patched 1` and `patch-image-size: patched 1`.

Then apply one more edit. The old Mac's gateway was changed by hand so that it ignores Codex `configuration_update` items instead of rejecting them on the Responses to Messages fallback, and no patch script does this:

```bash
perl -pi -e 's/^(\t+)case "additional_tools": break;$/$1case "additional_tools":\n$1case "configuration_update": break;/' node_modules/@jeffreycao/copilot-api/dist/server-D-oBVjPR.js
```

This must print `1`:

```bash
grep -c 'case "configuration_update": break;' node_modules/@jeffreycao/copilot-api/dist/server-D-oBVjPR.js
```

`npm ci` removes the edit, so run these two commands again after every reinstall.

## 5. Create the private gateway key

No script creates this key, so `startCopilotGateway` fails without it.

```bash
(
  umask 077
  mkdir -p .state
  [[ -s .state/gateway-key ]] || openssl rand -hex 32 > .state/gateway-key
  node node_modules/@jeffreycao/copilot-api/dist/main.js --api-home="$PWD/.state" auth keys --add "$(<.state/gateway-key)"
)
```

Confirm the key is registered. This must print `True`; with no registered key the gateway accepts unauthenticated requests.

```bash
python3 -c 'import json; print(open(".state/gateway-key").read().strip() in json.load(open(".state/config.json"))["auth"]["apiKeys"])'
```

## 6. Create the Codex config file

Switching, stopping and status all fail if this file is missing, even for Claude-only use. `touch` leaves an existing file unchanged.

```bash
mkdir -p ~/.codex && touch ~/.codex/config.toml
```

## 7. Add the shell commands

Run this once, from inside the `copilot-gateway` folder. It writes that folder's full path into `~/.zshrc`.

If `~/.zshrc` already has gateway functions (for example, copied from the old Mac), the command adds nothing and prints their paths. When those paths do not match this folder, or `startCopilotGateway` and the restart functions are missing, delete the old functions and run it again.

```bash
if grep -q '^useCopilotGateway()' ~/.zshrc 2>/dev/null; then
  echo "Gateway functions already exist in ~/.zshrc:"
  grep -n 'copilot-gateway' ~/.zshrc
else
  sed "s|__GATEWAY_DIR__|$PWD|g" >> ~/.zshrc <<'EOF'

copilotClaude() {
  local gateway_dir="__GATEWAY_DIR__"
  "$gateway_dir/startCopilotGateway" || return $?
  export GITHUB_COPILOT_API_KEY="$(<"$gateway_dir/.state/gateway-key")"
  node "$gateway_dir/claude-model-picker.mjs" >/dev/null || return $?
  ANTHROPIC_BASE_URL=http://127.0.0.1:4141 \
  ANTHROPIC_AUTH_TOKEN="$GITHUB_COPILOT_API_KEY" \
  CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY=1 \
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 \
  command claude --settings "$gateway_dir/.state/claude-settings.json" --model claude-sonnet-5-5 "$@"
}

startCopilotGateway() {
  "__GATEWAY_DIR__/startCopilotGateway" "$@"
}

stopCopilotGateway() {
  local gateway_result=0
  "__GATEWAY_DIR__/stopCopilotGateway" "$@" || gateway_result=$?
  unset GITHUB_COPILOT_API_KEY
  return "$gateway_result"
}

useCopilotGateway() {
  local gateway_dir="__GATEWAY_DIR__"
  "$gateway_dir/useCopilotGateway" "$@" || return $?
  export GITHUB_COPILOT_API_KEY="$(<"$gateway_dir/.state/gateway-key")"
}

useCopilotForCodex() {
  local gateway_dir="__GATEWAY_DIR__"
  "$gateway_dir/useCopilotForCodex" "$@" || return $?
  export GITHUB_COPILOT_API_KEY="$(<"$gateway_dir/.state/gateway-key")"
}

useCopilotForClaude() {
  local gateway_result=0
  "__GATEWAY_DIR__/useCopilotForClaude" "$@" || gateway_result=$?
  unset GITHUB_COPILOT_API_KEY
  return "$gateway_result"
}

useNativeCodexApp() {
  local gateway_result=0
  "__GATEWAY_DIR__/useNativeCodexApp" "$@" || gateway_result=$?
  unset GITHUB_COPILOT_API_KEY
  return "$gateway_result"
}

statusCopilotCodexApp() {
  "__GATEWAY_DIR__/statusCopilotCodexApp" "$@"
}

checkCopilotUsage() {
  "__GATEWAY_DIR__/checkCopilotUsage" "$@"
}

restartCodexApp() {
  "__GATEWAY_DIR__/restartCodexApp" "$@"
}

restartClaudeDesktopApp() {
  "__GATEWAY_DIR__/restartClaudeDesktopApp" "$@"
}
EOF
fi
```

```bash
source ~/.zshrc
```

## 8. Run the tests

Run these before the first start. The stop tests fail while anything listens on port 4141.

```bash
node --test dns-fallback.test.mjs claude-desktop-route.test.mjs
```

```bash
python3 stop-gateway.test.py
```

## 9. First start

Run this in an interactive terminal. It shows a GitHub address and code; approve it with the account that has Copilot.

```bash
./startCopilotGateway
```

Expect `Created Copilot profile using model ...` and `Copilot gateway started at http://127.0.0.1:4141`.

Check that requests without the key are rejected. This must print `401`:

```bash
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:4141/v1/models
```

```bash
checkCopilotUsage
```

Switch to Copilot, then check the routes:

```bash
useCopilotGateway
```

```bash
statusCopilotCodexApp
```

Fully quit and reopen both desktop apps, restart `claude` sessions, reload IDE windows, and start a new chat. Old chats keep the provider they were created with.

## Command reference

| Command | What it does |
| --- | --- |
| `startCopilotGateway` | Starts the gateway; signs in to GitHub the first time |
| `useCopilotGateway [--restart]` | Codex and Claude both use Copilot |
| `useCopilotForCodex [--restart]` | Codex uses Copilot, Claude uses your personal account |
| `useCopilotForClaude [--restart]` | Claude uses Copilot, Codex uses your personal account |
| `useNativeCodexApp [--restart]` | Both return to personal accounts; gateway keeps running |
| `stopCopilotGateway` | Both return to personal accounts and the gateway stops |
| `statusCopilotCodexApp` | Shows the three routes and gateway health |
| `checkCopilotUsage [--json]` | Shows the Copilot quota |
| `copilotClaude` | Starts one Claude CLI session through the gateway |
| `restartCodexApp` | Quits and reopens the Codex desktop app |
| `restartClaudeDesktopApp` | Quits and reopens the Claude desktop app |

Use `--restart` and the two restart commands from a standalone terminal, because quitting the Claude app also ends terminals inside it. macOS may ask to let the terminal control these apps. `--restart` needs both apps installed.

Nothing starts the gateway at login. After a reboot, run `startCopilotGateway` if either side still uses Copilot.

Before moving or deleting the folder, run `stopCopilotGateway`, because the Codex and Claude settings store its path.

## Troubleshooting

| Message | Fix |
| --- | --- |
| `no such file or directory: .../gateway-key` or `Invalid gateway key file.` | Step 5. For an invalid key, delete `.state/gateway-key` first |
| `No module named 'tomllib'` | Step 2; `which python3` must not be `/usr/bin/python3` |
| `No such file or directory: .../.codex/config.toml` | Step 6 |
| `Port 4141 is already in use` | `lsof -nP -iTCP:4141 -sTCP:LISTEN` shows the owner |
| `Another gateway command is running` | If none is, remove the empty `.state/control.lock` folder |
| `Gateway startup failed` | Read `.state/server.log` |
| `No GPT model supporting Responses and tools was returned` | Check the account's Copilot plan and model policy; see `.state/models.json` |
| `The selected Copilot model is missing from the app catalog` | Delete `~/.codex/copilot.config.toml`, then run `startCopilotGateway` |
| `permission denied` when running a script | `chmod +x start* stop* use* restart* status* check*` |
