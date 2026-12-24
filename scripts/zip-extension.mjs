import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { zipDirectory } from "../apps/server/dist/zipDir.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dist = path.join(root, "apps/extension/dist");
const targetDir = path.join(root, "public");
const target = path.join(targetDir, "unify-call-coach-extension.zip");

if (!existsSync(path.join(dist, "manifest.json"))) {
  console.error("zip-extension: apps/extension/dist is missing");
  process.exit(1);
}

await mkdir(targetDir, { recursive: true });
await writeFile(target, zipDirectory(dist));
console.log("zip-extension: wrote public/unify-call-coach-extension.zip");
