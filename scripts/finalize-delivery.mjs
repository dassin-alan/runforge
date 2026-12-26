import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { collectFiles } from "./lib/files.mjs";
import { createZip, listZip } from "./lib/zip.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DELIVERY = join(ROOT, "_delivery");
const ZIP_NAME = "runforge-opencode-deepseek-v4flash.zip";
const ROOT_DIR = "runforge-opencode-deepseek-v4flash";
const ZIP_PATH = join(DELIVERY, ZIP_NAME);

function sha256(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

mkdirSync(DELIVERY, { recursive: true });

// Read the current zip hash to bake into the docs.
const currentZipHash = sha256(readFileSync(ZIP_PATH));

// 1. update project-root docs with the current zip hash
const manifestPath = join(ROOT, "BENCHMARK_MANIFEST.json");
const reportPath = join(ROOT, "FINAL_REPORT.md");

let manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
manifest.delivery.deliverySha256 = currentZipHash;
writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n", "utf8");

let report = readFileSync(reportPath, "utf8");
report = report.replace(/- ZIP SHA-256: `TBD`/, `- ZIP SHA-256: \`${currentZipHash}\``);
writeFileSync(reportPath, report, "utf8");

console.log(`baked hash ${currentZipHash} into docs`);

// 2. rebuild the zip with the updated docs
const FORBIDDEN = new Set([
  "node_modules", "dist", ".git", "test-results", "playwright-report",
  "_delivery", ".EVIDENCE_TMP", ".env", "credentials", "trace", "audit.json",
]);
const files = collectFiles(ROOT, { excludeDirs: FORBIDDEN });
const allowedExtensions = /\.(ts|tsx|mjs|js|json|css|html|md|txt|log|png|svg|yml|yaml|toml)$/;
const filtered = files.filter((rel) => allowedExtensions.test(rel) || rel.endsWith(".png"));
const entries = new Map();
for (const rel of filtered) {
  const abs = join(ROOT, rel);
  const st = (await import("node:fs")).statSync(abs);
  if (!st.isFile()) continue;
  entries.set(rel, readFileSync(abs));
}
const sumLines = [...entries.keys()]
  .sort()
  .map((rel) => `${sha256(entries.get(rel))}  ${rel}`)
  .join("\n");
entries.set("SHA256SUMS.txt", Buffer.from(sumLines + "\n", "utf8"));

const zipFiles = [...entries.entries()].map(([rel, content]) => ({
  path: `${ROOT_DIR}/${rel}`,
  content,
}));
const zipBuffer = createZip(zipFiles);
writeFileSync(ZIP_PATH, zipBuffer);

// 3. the final authoritative hash
const finalHash = sha256(zipBuffer);
writeFileSync(`${ZIP_PATH}.sha256.txt`, `${finalHash}  ${ZIP_NAME}\n`, "utf8");

// 4. update project-root docs to the final hash
manifest.delivery.deliverySha256 = finalHash;
writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n", "utf8");
report = readFileSync(reportPath, "utf8").replace(currentZipHash, finalHash);
writeFileSync(reportPath, report, "utf8");

// 5. validate the final archive
const listed = listZip(zipBuffer);
const names = listed.map((e) => e.name);
const ok =
  names.every((n) => n.startsWith(`${ROOT_DIR}/`)) &&
  !names.some((n) => n.includes("\\")) &&
  names.includes(`${ROOT_DIR}/SHA256SUMS.txt`) &&
  readFileSync(`${ZIP_PATH}.sha256.txt`, "utf8").trim().startsWith(finalHash);

console.log(`final entries: ${names.length}`);
console.log(`final ZIP SHA-256: ${finalHash}`);
console.log(`structure ok: ${ok}`);
if (!ok) process.exit(1);
