import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const source = await readFile(fileURLToPath(new URL("./claude-desktop-route.mjs", import.meta.url)), "utf8");
const gatewayKey = "a".repeat(64);
const baseUrl = "http://127.0.0.1:4141";

let root;
let user;
let library;
let state;

const script = () => join(root, "claude-desktop-route.mjs");
const route = (mode) => run(process.execPath, [script(), mode]).catch((error) => ({ failed: true, stdout: error.stdout, stderr: error.stderr }));
const readJson = async (path) => JSON.parse(await readFile(path, "utf8"));
const writeEntry = (id, config) => writeFile(join(library, `${id}.json`), JSON.stringify(config));
const writeMeta = (meta) => writeFile(join(library, "_meta.json"), JSON.stringify(meta));

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "desktop-route-"));
  user = join(root, "user");
  state = join(root, ".state");
  library = join(user, "Library", "Application Support", "Claude-3p", "configLibrary");
  await mkdir(state, { recursive: true });
  await writeFile(script(), source.replaceAll("homedir()", JSON.stringify(user)));
  await writeFile(join(state, "gateway-key"), `${gatewayKey}\n`);
  await writeFile(join(state, "models.json"), JSON.stringify({ data: [{ id: "claude-sonnet-5-5" }, { id: "claude-haiku-5-5" }, { id: "gpt-6-sol" }] }));
});

afterEach(() => rm(root, { recursive: true, force: true }));

test("copilot creates and applies a gateway entry when no library exists", async () => {
  const result = await route("copilot");
  assert.ok(!result.failed, result.stderr);
  const meta = await readJson(join(library, "_meta.json"));
  assert.equal(meta.entries.length, 1);
  assert.equal(meta.appliedId, meta.entries[0].id);
  const config = await readJson(join(library, `${meta.appliedId}.json`));
  assert.deepEqual(config, {
    inferenceProvider: "gateway",
    inferenceGatewayBaseUrl: baseUrl,
    inferenceGatewayApiKey: gatewayKey,
    inferenceCredentialKind: "static",
    inferenceModels: ["claude-sonnet-5-5", "claude-haiku-5-5"],
  });
  assert.match((await route("status")).stdout, /Claude Desktop route: copilot/);
});

test("native removes the library when the gateway entry was the only one", async () => {
  await route("copilot");
  const result = await route("native");
  assert.ok(!result.failed, result.stderr);
  await assert.rejects(readdir(library), { code: "ENOENT" });
  assert.match((await route("status")).stdout, /Claude Desktop route: native/);
});

test("native restores a previously applied entry and keeps it intact", async () => {
  await mkdir(library, { recursive: true });
  const personal = { inferenceProvider: "bedrock", keep: true };
  await writeEntry("personal", personal);
  await writeMeta({ appliedId: "personal", entries: [{ id: "personal", name: "Personal" }] });
  await route("copilot");
  const applied = await readJson(join(library, "_meta.json"));
  assert.notEqual(applied.appliedId, "personal");
  assert.equal(applied.entries.length, 2);
  const result = await route("native");
  assert.ok(!result.failed, result.stderr);
  const meta = await readJson(join(library, "_meta.json"));
  assert.deepEqual(meta, { appliedId: "personal", entries: [{ id: "personal", name: "Personal" }] });
  assert.deepEqual(await readJson(join(library, "personal.json")), personal);
});

test("an existing gateway entry for this gateway is adopted and refreshed in place", async () => {
  await mkdir(library, { recursive: true });
  await writeEntry("default", { inferenceProvider: "gateway", inferenceGatewayBaseUrl: baseUrl, inferenceGatewayApiKey: "stale", inferenceCredentialKind: "static", inferenceCustomHeaders: { "X-Keep": "1" } });
  await writeMeta({ appliedId: "default", entries: [{ id: "default", name: "Default" }] });
  const result = await route("copilot");
  assert.ok(!result.failed, result.stderr);
  const meta = await readJson(join(library, "_meta.json"));
  assert.deepEqual(meta, { appliedId: "default", entries: [{ id: "default", name: "Default" }] });
  const config = await readJson(join(library, "default.json"));
  assert.equal(config.inferenceGatewayApiKey, gatewayKey);
  assert.deepEqual(config.inferenceCustomHeaders, { "X-Keep": "1" });
});

test("native without any switch leaves an unrelated configuration untouched", async () => {
  await mkdir(library, { recursive: true });
  await writeEntry("other", { inferenceProvider: "gateway", inferenceGatewayBaseUrl: "https://example.com" });
  await writeMeta({ appliedId: "other", entries: [{ id: "other", name: "Other" }] });
  const result = await route("native");
  assert.ok(!result.failed, result.stderr);
  assert.equal((await readJson(join(library, "_meta.json"))).appliedId, "other");
  assert.deepEqual((await readdir(library)).sort(), ["_meta.json", "other.json"]);
});

test("an invalid gateway key preserves the existing configuration", async () => {
  await writeFile(join(state, "gateway-key"), "not-a-key\n");
  const result = await route("copilot");
  assert.ok(result.failed);
  await assert.rejects(readdir(library), { code: "ENOENT" });
});

test("a stale lock blocks the command", async () => {
  await mkdir(join(state, "claude-desktop-config.lock"));
  const result = await route("copilot");
  assert.ok(result.failed);
  assert.match(result.stderr, /Another Claude Desktop configuration command is running/);
});

test("every change leaves a private backup of the previous library", async () => {
  await route("copilot");
  await route("copilot");
  const backups = (await readdir(state)).filter((name) => name.startsWith("claude-desktop-config-") && name !== "claude-desktop-config.lock");
  assert.equal(backups.length, 1);
});
