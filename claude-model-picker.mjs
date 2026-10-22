import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const excludedIds = /^gemini-/;
const claudeStandIn = "claude-sonnet-5-5";
const modelsPath = fileURLToPath(new URL(".state/models.json", import.meta.url));
const outputPath = fileURLToPath(new URL(".state/claude-settings.json", import.meta.url));

const catalog = JSON.parse(await readFile(modelsPath, "utf8"));
if (!Array.isArray(catalog.data)) throw new Error("Gateway returned an invalid model listing.");

const options = catalog.data
  .filter((model) =>
    typeof model.id === "string" &&
    model.capabilities?.type === "chat" &&
    model.policy?.state !== "disabled" &&
    model.capabilities?.supports?.tool_calls !== false &&
    !excludedIds.test(model.id))
  .map((model) => {
    const isClaude = model.id.startsWith("claude-");
    return {
      model: model.id,
      label: model.display_name ?? model.name ?? model.id,
      description: model.vendor ?? "Copilot",
      isClaude,
      ...(isClaude ? {} : { behavesAs: claudeStandIn }),
    };
  })
  .sort((a, b) => Number(b.isClaude) - Number(a.isClaude) || a.description.localeCompare(b.description) || b.model.localeCompare(a.model, "en", { numeric: true }))
  .map(({ isClaude, ...row }) => row);

await writeFile(outputPath, JSON.stringify({ modelPicker: { replaceBuiltInOptions: true, options } }, null, 2) + "\n", { mode: 0o600 });
console.log(`Claude model picker: ${options.length} Copilot models.`);
