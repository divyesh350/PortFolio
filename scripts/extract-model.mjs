import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, "..");
const htmlPath = join(
  root,
  "docs",
  "Divyesh Bakaraniya – Full-Stack & AI Engineer.html",
);
const outDir = join(root, "public", "models");
const outPath = join(outDir, "iron-man-mark-85.glb");

const html = readFileSync(htmlPath, "utf8");
const match = html.match(/var MODEL_B64='([^']+)'/);

if (!match?.[1]) {
  console.error("MODEL_B64 not found in reference HTML");
  process.exit(1);
}

const buffer = Buffer.from(match[1], "base64");
const magic = buffer.subarray(0, 4).toString("ascii");

if (magic !== "glTF") {
  console.error(`Invalid GLB magic header: ${magic}`);
  process.exit(1);
}

if (!existsSync(outDir)) {
  mkdirSync(outDir, { recursive: true });
}

writeFileSync(outPath, buffer);
console.log(`Wrote ${outPath} (${buffer.byteLength} bytes)`);
