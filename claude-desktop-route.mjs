import { chmod, cp, mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const state = join(root, ".state");
const libraryPath = join(homedir(), "Library", "Application Support", "Claude-3p", "configLibrary");
const metaPath = join(libraryPath, "_meta.json");
const snapshotPath = join(state, "claude-desktop-native-routing.json");
const lockPath = join(state, "claude-desktop-config.lock");
const keyPath = join(state, "gateway-key");
const modelsPath = join(state, "models.json");
const baseUrl = "http://127.0.0.1:4141";
const entryName = "Copilot Gateway";
const preferredModels = ["claude-sonnet-5-5", "claude-opus-5-5", "claude-haiku-5-5"];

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

const entryPath = (id) => join(libraryPath, `${id}.json`);

const isGatewayEntry = async (id) => {
  if (typeof id !== "string") return false;
  const config = await readJson(entryPath(id), null);
  return config?.inferenceProvider === "gateway" && config.inferenceGatewayBaseUrl === baseUrl;
};

const backupLibrary = async () => {
  if (!(await exists(libraryPath))) return;
  await cp(libraryPath, join(state, `claude-desktop-config-${new Date().toISOString().replace(/[:.]/g, "-")}`), { recursive: true });
};

const resolveSnapshot = async (meta) => {
  const saved = await readJson(snapshotPath, null);
  if (saved) return { snapshot: saved, isNew: false };
  const applied = meta.appliedId;
  if (await isGatewayEntry(applied)) return { snapshot: { entryId: applied, previousAppliedId: null }, isNew: true };
  return { snapshot: null, isNew: true, previousAppliedId: typeof applied === "string" ? applied : null };
};

async function switchToCopilot() {
  const key = (await readFile(keyPath, "utf8")).trim();
  if (!/^[0-9a-f]{64}$/.test(key)) throw new Error("The gateway key file is invalid. Claude Desktop routing was preserved.");
  const catalog = await readJson(modelsPath, { data: [] });
  const available = new Set((catalog.data ?? []).map((model) => model.id));
  const models = preferredModels.filter((id) => available.has(id));
  const meta = await readJson(metaPath, { entries: [] });
  const resolved = await resolveSnapshot(meta);
  const snapshot = resolved.snapshot ?? { entryId: randomUUID(), previousAppliedId: resolved.previousAppliedId };
  await backupLibrary();
  await mkdir(libraryPath, { recursive: true, mode: 0o700 });
  if (resolved.isNew) await atomicWrite(snapshotPath, JSON.stringify(snapshot, null, 2) + "\n", 0o600);
  const existing = await readJson(entryPath(snapshot.entryId), {});
  const config = {
    ...existing,
    inferenceProvider: "gateway",
    inferenceGatewayBaseUrl: baseUrl,
    inferenceGatewayApiKey: key,
    inferenceCredentialKind: "static",
  };
  if (models.length > 0) config.inferenceModels = models;
  await atomicWrite(entryPath(snapshot.entryId), JSON.stringify(config, null, 2) + "\n", 0o600);
  const entries = Array.isArray(meta.entries) ? meta.entries : [];
  if (!entries.some((entry) => entry.id === snapshot.entryId)) entries.push({ id: snapshot.entryId, name: entryName });
  await atomicWrite(metaPath, JSON.stringify({ ...meta, appliedId: snapshot.entryId, entries }, null, 2) + "\n", 0o600);
  console.log("Claude Desktop routing is now copilot. Fully quit and reopen Claude Desktop (⌘Q) to apply it.");
}

async function switchToNative() {
  const meta = await readJson(metaPath, { entries: [] });
  const { snapshot } = await resolveSnapshot(meta);
  if (!snapshot) {
    console.log("No Claude Desktop switch has been applied. Claude Desktop settings are unchanged.");
    return;
  }
  await backupLibrary();
  await rm(entryPath(snapshot.entryId), { force: true });
  const remaining = (Array.isArray(meta.entries) ? meta.entries : []).filter((entry) => entry.id !== snapshot.entryId);
  if (remaining.length === 0) {
    await rm(libraryPath, { recursive: true, force: true });
  } else {
    const previous = remaining.find((entry) => entry.id === snapshot.previousAppliedId) ?? remaining[0];
    await atomicWrite(metaPath, JSON.stringify({ ...meta, appliedId: previous.id, entries: remaining }, null, 2) + "\n", 0o600);
  }
  await rm(snapshotPath, { force: true });
  console.log("Claude Desktop routing is now native. Fully quit and reopen Claude Desktop (⌘Q); choose the Anthropic sign-in if it asks.");
}

async function status() {
  const meta = await readJson(metaPath, {});
  const route = (await isGatewayEntry(meta.appliedId)) ? "copilot" : "native";
  console.log(`Claude Desktop route: ${route} (${libraryPath})`);
}

const mode = process.argv[2];
try {
  if (!["copilot", "native", "status"].includes(mode) || process.argv.length !== 3) throw new Error("Usage: claude-desktop-route.mjs copilot|native|status");
  if (mode === "status") {
    await status();
  } else {
    await mkdir(state, { recursive: true, mode: 0o700 });
    await mkdir(lockPath).catch((error) => {
      if (error.code === "EEXIST") throw new Error(`Another Claude Desktop configuration command is running. If it was interrupted, remove ${lockPath}`);
      throw error;
    });
    try {
      await (mode === "copilot" ? switchToCopilot() : switchToNative());
    } finally {
      await rm(lockPath, { recursive: true, force: true });
    }
  }
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
