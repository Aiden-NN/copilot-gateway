import { chmod, mkdir, readFile, rename, rm, stat, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const state = join(root, ".state");
const settingsPath = join(homedir(), ".claude", "settings.json");
const snapshotPath = join(state, "claude-native-routing.json");
const pickerPath = join(state, "claude-settings.json");
const lockPath = join(state, "claude-config.lock");
const keyPath = join(state, "gateway-key");
const envKeys = ["ANTHROPIC_BASE_URL", "CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY", "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC"];
const routeEnv = { ANTHROPIC_BASE_URL: "http://127.0.0.1:4141", CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY: "1", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" };
const apiKeyHelper = `/bin/cat '${keyPath}'`;

const readJson = async (path, fallback) => {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT" && fallback !== undefined) return fallback;
    throw error;
  }
};

const exists = async (path) => stat(path).then(() => true, (error) => {
  if (error.code === "ENOENT") return false;
  throw error;
});

const atomicWrite = async (path, content, mode) => {
  const temporary = join(dirname(path), `.${Date.now()}.${process.pid}.tmp`);
  await writeFile(temporary, content, { mode });
  await chmod(temporary, mode);
  await rename(temporary, path);
};

const isCopilot = (settings) => settings.env?.ANTHROPIC_BASE_URL === routeEnv.ANTHROPIC_BASE_URL && settings.apiKeyHelper === apiKeyHelper;

const restore = (settings, key, value) => {
  if (value === undefined) delete settings[key];
  else settings[key] = value;
};

async function switchRoute(mode) {
  await mkdir(dirname(settingsPath), { recursive: true });
  const original = await readFile(settingsPath, "utf8").catch((error) => {
    if (error.code === "ENOENT") return "{}\n";
    throw error;
  });
  const settings = JSON.parse(original);
  const fileMode = await stat(settingsPath).then((info) => info.mode & 0o777, () => 0o600);
  if (mode === "copilot") {
    const picker = (await readJson(pickerPath)).modelPicker;
    if (!Array.isArray(picker?.options) || picker.options.length === 0) throw new Error("The generated Claude model picker is empty. Claude routing was preserved.");
    if (!(await exists(snapshotPath))) {
      if (isCopilot(settings)) throw new Error("Claude settings already use the gateway but no native baseline exists. Resolve it before switching.");
      const baseline = { apiKeyHelper: settings.apiKeyHelper, modelPicker: settings.modelPicker, env: Object.fromEntries(envKeys.map((key) => [key, settings.env?.[key]])) };
      await atomicWrite(snapshotPath, JSON.stringify(baseline, null, 2) + "\n", 0o600);
      await atomicWrite(join(state, `claude-native-${new Date().toISOString().replace(/[:.]/g, "-")}.json`), original, 0o600);
    }
    settings.env = { ...settings.env, ...routeEnv };
    settings.apiKeyHelper = apiKeyHelper;
    settings.modelPicker = picker;
  } else {
    if (!(await exists(snapshotPath))) {
      if (settings.env?.ANTHROPIC_BASE_URL === routeEnv.ANTHROPIC_BASE_URL || settings.apiKeyHelper === apiKeyHelper) throw new Error("Claude still uses Copilot but its saved native routing is missing. Restore the native settings from a private backup before using personal accounts.");
      console.log("No Claude switch has been applied. Claude settings are unchanged.");
      return;
    }
    const baseline = await readJson(snapshotPath);
    restore(settings, "apiKeyHelper", baseline.apiKeyHelper);
    restore(settings, "modelPicker", baseline.modelPicker);
    settings.env = { ...settings.env };
    for (const key of envKeys) restore(settings.env, key, baseline.env?.[key]);
    if (Object.keys(settings.env).length === 0) delete settings.env;
  }
  if ((await readFile(settingsPath, "utf8").catch(() => "{}\n")) !== original) throw new Error("Claude settings changed during setup. Retry to preserve those edits.");
  await atomicWrite(settingsPath, JSON.stringify(settings, null, 2) + "\n", fileMode);
  if (mode === "native") await unlink(snapshotPath);
  console.log(`Claude Code routing is now ${mode}. Restart Claude CLI sessions and reload IDE windows that use the Claude Code extension.`);
}

async function status() {
  const settings = await readJson(settingsPath, {});
  console.log(`Claude Code route: ${isCopilot(settings) ? "copilot" : "native"} (${settingsPath})`);
}

const mode = process.argv[2];
try {
  if (!["copilot", "native", "status"].includes(mode) || process.argv.length !== 3) throw new Error("Usage: claude-route.mjs copilot|native|status");
  if (mode === "status") {
    await status();
  } else {
    await mkdir(state, { recursive: true, mode: 0o700 });
    await mkdir(lockPath).catch((error) => {
      if (error.code === "EEXIST") throw new Error(`Another Claude configuration command is running. If it was interrupted, remove ${lockPath}`);
      throw error;
    });
    try {
      await switchRoute(mode);
    } finally {
      await rm(lockPath, { recursive: true, force: true });
    }
  }
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
