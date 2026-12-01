import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const distDir = join(dirname(fileURLToPath(import.meta.url)), "node_modules", "@jeffreycao", "copilot-api", "dist");

const original = `	return {
		type: "image",
		source: {
			type: "base64",
			media_type: parsed.mediaType,
			data: parsed.data
		}
	};
}
function translateFilePart(part, path) {`;

const replacement = `	const image = fitMessagesImage(parsed.mediaType, parsed.data);
	return {
		type: "image",
		source: {
			type: "base64",
			media_type: image.mediaType,
			data: image.data
		}
	};
}
function translateFilePart(part, path) {`;

const anchor = "function translateImagePart(part, path) {";

const helper = `const MESSAGES_IMAGE_MAX_SIDE = 2000;
const messagesImageCache = new Map();
function fitMessagesImage(mediaType, data) {
	const key = process.getBuiltinModule("node:crypto").createHash("sha1").update(data).digest("hex");
	if (!messagesImageCache.has(key)) {
		if (messagesImageCache.size >= 200) messagesImageCache.delete(messagesImageCache.keys().next().value);
		messagesImageCache.set(key, resizeMessagesImage(mediaType, data));
	}
	return messagesImageCache.get(key) ?? { mediaType, data };
}
function resizeMessagesImage(mediaType, data) {
	const nodeFs = process.getBuiltinModule("node:fs");
	const nodePath = process.getBuiltinModule("node:path");
	const { execFileSync } = process.getBuiltinModule("node:child_process");
	const dir = nodeFs.mkdtempSync(nodePath.join(process.getBuiltinModule("node:os").tmpdir(), "copilot-image-"));
	try {
		const input = nodePath.join(dir, "input");
		nodeFs.writeFileSync(input, Buffer.from(data, "base64"));
		const info = execFileSync("/usr/bin/sips", ["-g", "pixelWidth", "-g", "pixelHeight", input], { encoding: "utf8" });
		const width = Number(/pixelWidth: (\\d+)/.exec(info)?.[1]);
		const height = Number(/pixelHeight: (\\d+)/.exec(info)?.[1]);
		if (!(Math.max(width, height) > MESSAGES_IMAGE_MAX_SIDE)) return null;
		const format = mediaType === "image/jpeg" ? "jpeg" : "png";
		const output = nodePath.join(dir, "output");
		execFileSync("/usr/bin/sips", ["-Z", String(MESSAGES_IMAGE_MAX_SIDE), "-s", "format", format, input, "--out", output], { stdio: "ignore" });
		return {
			mediaType: \`image/\${format}\`,
			data: nodeFs.readFileSync(output).toString("base64")
		};
	} catch {
		return null;
	} finally {
		nodeFs.rmSync(dir, { recursive: true, force: true });
	}
}
`;

let patched = 0;
let already = 0;

for (const file of readdirSync(distDir).filter((name) => /^server-.*\.js$/.test(name))) {
  const path = join(distDir, file);
  const source = readFileSync(path, "utf8");
  if (source.includes("fitMessagesImage")) {
    already += 1;
    continue;
  }
  if (source.split(original).length !== 2 || source.split(anchor).length !== 2) continue;
  writeFileSync(path, source.replace(original, replacement).replace(anchor, helper + anchor));
  patched += 1;
}

if (patched + already === 0) {
  console.error("patch-image-size: no matching server bundle found; the gateway dependency may have changed");
  process.exit(1);
}

console.log(`patch-image-size: patched ${patched}, already patched ${already}`);
