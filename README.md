# Personal Copilot gateway

This project installs `@jeffreycao/copilot-api` version `2.6.24` with a pinned npm dependency tree. It listens on `127.0.0.1:4141` and routes requests to GitHub Copilot.

Gateway credentials, configuration, logs, usage history, and the local client key live in the private `.state/` directory. Credentials are plaintext files protected by owner-only permissions. Do not share that directory. Verbose logging and token display are disabled.

## Shell commands

Open a new terminal or load the commands into your current shell:

```sh
source ~/.zshrc
```

Stop the gateway and restore native Codex and Claude routing:

```sh
stopCopilotGateway
```

`useCopilotGateway` and `copilotClaude` start the gateway when needed. The server runs independently of the terminal that started it. Repeated starts reuse the managed server. The stop command first restores both clients' saved native routing, even when the server is already stopped. It discovers processes belonging to this gateway installation instead of relying on the saved PID file, checks their command before terminating them, and verifies that port 4141 has no listener. It preserves unrelated processes and reports incomplete shutdown or restoration as an error. The shell function also clears `GITHUB_COPILOT_API_KEY` from the calling terminal. Simultaneous control commands are rejected.

After stopping, fully quit and reopen Codex, start a new chat, restart Claude sessions, and reload IDE windows. Older Codex chats retain their original provider. Use plain `claude` for your personal account; `copilotClaude` explicitly starts the gateway again.

Routing and account login are separate. Check `codex login status` and `claude auth status`. Claude must report a subscription login to use your subscription; if it reports `api_key`, run `claude auth login --claudeai` and complete the browser sign-in with your subscription account. The stop command preserves existing login credentials.

## Codex desktop app

Use Copilot in the app:

```sh
useCopilotGateway
```

This starts the gateway, refreshes the model catalog, saves the current native routing, and configures `~/.codex/config.toml` with the `copilot_gateway` provider. It also routes Claude Code through the gateway by updating `~/.claude/settings.json`, which the Claude CLI and the Claude Code IDE extensions read. Save your work, fully quit the app, reopen it, and create a new chat. Add `--restart` to quit and reopen the app automatically (`useCopilotGateway --restart`).

For Claude Code, restart running `claude` sessions and reload IDE windows after switching. The Claude route sets `ANTHROPIC_BASE_URL`, gateway model discovery, the generated Copilot `/model` picker, and an `apiKeyHelper` that reads `.state/gateway-key`. The key itself is not written to Claude settings. The original Claude values are saved in `.state/claude-native-routing.json`, with a full private backup under `.state/claude-native-*.json`.

**Only new chats use Copilot.** Codex stores a provider on every chat when it is created, and the app sends that stored provider again whenever you continue the chat. Chats created under native routing (`openai`) keep using your ChatGPT/Codex quota after the switch, even with the gateway running. Likewise, chats created under Copilot routing still need the gateway after you switch back. Background memory generation (`[memories] generate_memories`) also uses the ChatGPT account regardless of this route.

Check the active route, gateway health, whether the app was opened before the last config change, and which provider each recent chat is bound to:

```sh
statusCopilotCodexApp
```

The provider uses a credential helper: `/bin/cat` reads the private `.state/gateway-key` file. The app can therefore obtain its gateway credential when opened from the Dock or Finder, without relying on terminal environment variables. The GitHub Copilot token stays inside the gateway.

Desktop model metadata is saved to `~/.codex/copilot-model-catalog.json`. The separate `~/.codex/copilot-desktop.config.toml` profile contains the same provider settings and is used for testing the app's bundled engine.

Return to native Codex:

```sh
useNativeCodexApp
```

Save your work, fully quit the app, reopen it, and create a new chat (or use `useNativeCodexApp --restart`). This also restores the saved Claude Code settings; restart Claude sessions and reload IDE windows. `useNativeCodexApp` keeps the server running. Use `stopCopilotGateway` to restore both clients and stop the server in one command.

The switch restores only the saved routing settings and removes its own provider definition. It preserves unrelated configuration changes made later. A private full configuration backup is also retained under `.state/codex-native-*.toml`. Existing ChatGPT authentication remains in place.

The desktop and plain CLI share `~/.codex/config.toml`, so changing the desktop route also changes the default route for new plain CLI sessions. `stopCopilotGateway` restores native routing before stopping the server. Keep the gateway running while the app uses Copilot.

## Claude desktop app

The Claude macOS app ignores `~/.claude/settings.json` for gateway routing. It reads its own third-party inference configuration from `~/Library/Application Support/Claude-3p/configLibrary/`: `_meta.json` records the applied configuration and each configuration is a `<id>.json` file.

`useCopilotGateway` also runs `claude-desktop-route.mjs copilot`, which writes a gateway configuration there (`inferenceProvider: gateway`, base URL `http://127.0.0.1:4141`, the key from `.state/gateway-key`, and the preferred Claude models that the gateway lists). An existing gateway entry for this gateway is refreshed in place; any other applied entry is kept and restored later. The saved baseline is `.state/claude-desktop-native-routing.json`, and each change first copies the previous library to `.state/claude-desktop-config-*`.

`useNativeCodexApp` and `stopCopilotGateway` run `claude-desktop-route.mjs native`, which removes the gateway entry and re-applies the previous one. When nothing else remains it deletes `configLibrary`, which returns the app to standard mode. Fully quit and reopen the app (⌘Q) after either switch; `--restart` on `useCopilotGateway` or `useNativeCodexApp` does this through `restartClaudeDesktopApp`. After going native, choose the Anthropic sign-in if the app asks. Gateway mode has no Anthropic cloud environments or Remote Control, and its chats live in `Claude-3p`, separate from the standard app's data.

Check the current route with `statusCopilotCodexApp`. Run `node --test claude-desktop-route.test.mjs` for the isolated checks.

## Split routing

Use Copilot for one side and your personal account for the other:

| Command | Codex app and CLI | Claude desktop app and Claude Code |
| --- | --- | --- |
| `useCopilotForCodex` | Copilot | Personal |
| `useCopilotForClaude` | Personal | Copilot |

Both start the gateway when needed and accept `--restart`, which quits and reopens both desktop apps. Run `--restart` from a standalone terminal, because quitting the Claude app also ends terminals running inside it. `useCopilotForCodex` exports `GITHUB_COPILOT_API_KEY` into the calling terminal and `useCopilotForClaude` clears it. `useCopilotGateway`, `useNativeCodexApp`, and `stopCopilotGateway` still switch both sides together.

## Opt-in CLI profile

For the separate CLI profile, run these commands in the same terminal:

```sh
useCopilotGateway
codex --profile copilot
```

The shell function exports `GITHUB_COPILOT_API_KEY` into that terminal. The profile is created from the authenticated model listing on the first successful start and preserved on subsequent starts. Its trial settings use workspace writes, manual approvals, and disabled web search.

## Verification

GitHub authorization completed. The app's bundled Codex engine `0.159.2` successfully used `gpt-6.1-sol` through the gateway with no gateway-key environment variable. Tests covered a streamed reply, reading and writing files, and a resumed follow-up turn. Gateway usage records identified the source as `copilot`. Requests with missing or incorrect local credentials returned HTTP 401.

The bundled engine also returned a native response with the gateway stopped. Live shared-configuration switching and rollback preserved unrelated settings. Start, duplicate start, stop, repeated stop, stale PID, unrelated process, port conflict, private file modes, and syntax checks passed.

Run `python3 stop-gateway.test.py` for isolated shutdown regression checks. They exercise the real route restorers against temporary settings and local dummy processes, without contacting Copilot or changing personal credentials.

A new desktop app chat created after the switch was confirmed in the gateway usage history (`source=copilot`), while continuing an older native chat still went to ChatGPT, as described above. The older standalone CLI `0.146.1` rejected the native `gpt-6.1-sol` setting during the earlier baseline check. That older CLI issue was not changed by this setup.

## Diagnostics and removal

Read `.state/server.log` for startup failures and `.state/models.json` for the authenticated model listing. An interrupted control command may leave `.state/control.lock` or `.state/desktop-config.lock`; remove the relevant empty lock directory only after confirming no corresponding command is running.

The launcher loads `gateway-network.mjs` for the gateway and its initial login. GitHub and Copilot requests first use system DNS. If resolution fails or takes longer than two seconds, `dns-fallback.mjs` queries Cloudflare (`1.1.1.1`) and Google (`8.8.8.8`) DNS for `github.com`, `api.github.com`, and `githubcopilot.com` or its subdomains. Other domains continue to use system DNS. This does not change macOS DNS settings, pin IP addresses, or disable HTTPS certificate verification. Public resolvers receive only DNS queries, not gateway credentials. Run `node --test dns-fallback.test.mjs` to check the fallback behavior.

Reauthorize Copilot from this directory with:

```sh
node --import ./gateway-network.mjs ./node_modules/@jeffreycao/copilot-api/dist/main.js --api-home="$PWD/.state" auth login --provider copilot
```

Reinstall dependencies with `npm ci --no-fund --no-audit`.

Before removal, use `useNativeCodexApp`, restart the app, and stop the gateway. Remove the seven shell functions from `~/.zshrc`, the two Copilot profiles and separate catalog from `~/.codex`, and this project directory when ready to lose its credentials, logs, and usage history. Revoke its GitHub authorization through GitHub account settings if required.

References: [reviewed gateway CLI documentation](https://github.com/caozhiyuan/copilot-api/blob/bee4e2d4830a8e3f15b7ccbf64bbe1542e2c59cc/docs/guides/en/cli.md), [Codex gateway setup](https://learn.chatgpt.com/docs/enterprise/connect-to-a-gateway), and [credential-helper configuration](https://learn.chatgpt.com/docs/config-file/config-advanced#custom-model-providers).
