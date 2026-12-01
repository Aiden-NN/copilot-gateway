import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const distDir = join(dirname(fileURLToPath(import.meta.url)), "node_modules", "@jeffreycao", "copilot-api", "dist");

const original = `		input_schema: registration.kind === "custom" ? CUSTOM_TOOL_INPUT_SCHEMA : registration.parameters ?? {
			type: "object",
			properties: {}
		},`;

const replacement = `		input_schema: registration.kind === "custom" ? CUSTOM_TOOL_INPUT_SCHEMA : sanitizeMessagesToolInputSchema(registration.parameters),`;

const anchor = "function registerMessagesTool(registration, registry) {";

const helper = `function sanitizeMessagesToolInputSchema(schema) {
	if (!schema) return {
		type: "object",
		properties: {}
	};
	const { oneOf, allOf, anyOf, ...rest } = schema;
	if (!oneOf && !allOf && !anyOf) return schema;
	const properties = { ...isRecord$2(rest.properties) ? rest.properties : {} };
	for (const branch of [
		...Array.isArray(allOf) ? allOf : [],
		...Array.isArray(anyOf) ? anyOf : [],
		...Array.isArray(oneOf) ? oneOf : []
	]) if (isRecord$2(branch) && isRecord$2(branch.properties)) for (const [key, value] of Object.entries(branch.properties)) if (!(key in properties)) properties[key] = value;
	return {
		...rest,
		type: "object",
		properties
	};
}
`;

let patched = 0;
let already = 0;

for (const file of readdirSync(distDir).filter((name) => /^server-.*\.js$/.test(name))) {
  const path = join(distDir, file);
  const source = readFileSync(path, "utf8");
  if (source.includes("sanitizeMessagesToolInputSchema")) {
    already += 1;
    continue;
  }
  if (source.split(original).length !== 2 || source.split(anchor).length !== 2) continue;
  writeFileSync(path, source.replace(original, replacement).replace(anchor, helper + anchor));
  patched += 1;
}

if (patched + already === 0) {
  console.error("patch-tool-schema: no matching server bundle found; the gateway dependency may have changed");
  process.exit(1);
}

console.log(`patch-tool-schema: patched ${patched}, already patched ${already}`);
