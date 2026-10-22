import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const profilePath = join(homedir(), ".codex", "copilot.config.toml");
try {
  await access(profilePath);
  console.log(`Using existing profile: ${profilePath}`);
  process.exit(0);
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}

const modelsPath = fileURLToPath(new URL(".state/models.json", import.meta.url));
const catalog = JSON.parse(await readFile(modelsPath, "utf8"));
if (!Array.isArray(catalog.data)) throw new Error("Gateway returned an invalid model listing.");
const models = catalog.data.filter((model) =>
  typeof model.id === "string" &&
  model.id.startsWith("gpt-") &&
  model.policy?.state !== "disabled" &&
  model.capabilities?.supports?.tool_calls !== false &&
  model.supported_endpoints?.some((endpoint) => ["/responses", "/v1/responses", "ws:/responses"].includes(endpoint))
).sort((left, right) => right.id.localeCompare(left.id, "en", { numeric: true }));
const model = models[0];
if (!model) throw new Error(`No GPT model supporting Responses and tools was returned. Review ${modelsPath} before configuring Codex.`);
const efforts = model.capabilities?.supports?.reasoning_effort;
const reasoningEffort = Array.isArray(efforts)
  ? ["medium", "high", "low", "minimal", "none", "xhigh"].find((effort) => efforts.includes(effort))
  : undefined;
const profile = `model = ${JSON.stringify(model.id)}
${reasoningEffort ? `model_reasoning_effort = ${JSON.stringify(reasoningEffort)}\n` : ""}model_provider = "copilot_api"
sandbox_mode = "workspace-write"
approval_policy = "on-request"
web_search = "disabled"

[model_providers.copilot_api]
name = "OpenAI"
base_url = "http://127.0.0.1:4141"
env_key = "GITHUB_COPILOT_API_KEY"
requires_openai_auth = false
wire_api = "responses"
supports_websockets = false
stream_idle_timeout_ms = 300000
`;
await mkdir(join(homedir(), ".codex"), { recursive: true });
await writeFile(profilePath, profile, { flag: "wx", mode: 0o600 });
console.log(`Created Copilot profile using model ${model.id}: ${profilePath}`);
