import { readFileSync, writeFileSync, mkdirSync, rmSync, existsSync } from "node:fs";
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

const FORBIDDEN = new Set([
  "node_modules",
  "dist",
  ".git",
  "test-results",
  "playwright-report",
  "_delivery",
  ".EVIDENCE_TMP",
  ".env",
  "credentials",
  "trace",
  "audit.json",
]);

function sha256(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

mkdirSync(DELIVERY, { recursive: true });

const files = collectFiles(ROOT, {
  excludeDirs: FORBIDDEN,
  include: (rel) => !rel.startsWith(".env"),
});

const allowedExtensions = /\.(ts|tsx|mjs|js|json|css|html|md|txt|log|png|svg|yml|yaml|toml|map)$/;
const filtered = files.filter((rel) => allowedExtensions.test(rel) || rel.endsWith(".png"));

if (filtered.length === 0) {
  console.error("no files collected");
  process.exit(1);
}

// 1. build the file map
const entries = new Map();
for (const rel of filtered) {
  const abs = join(ROOT, rel);
  entries.set(rel, readFileSync(abs));
}

// 2. SHA256SUMS.txt covers every packaged file
const sumLines = [...entries.keys()]
  .sort()
  .map((rel) => `${sha256(entries.get(rel))}  ${rel}`)
  .join("\n");
entries.set("SHA256SUMS.txt", Buffer.from(sumLines + "\n", "utf8"));

// 3. wrap every entry under the single root directory with "/" separators
const zipFiles = [...entries.entries()].map(([rel, content]) => ({
  path: `${ROOT_DIR}/${rel}`,
  content,
}));

const zipBuffer = createZip(zipFiles);
writeFileSync(ZIP_PATH, zipBuffer);

// 4. external checksum file
const zipHash = sha256(zipBuffer);
writeFileSync(`${ZIP_PATH}.sha256.txt`, `${zipHash}  ${ZIP_NAME}\n`, "utf8");

// 5. verify the produced archive
const listed = listZip(zipBuffer);
const names = listed.map((e) => e.name);
const hasRoot = names.every((n) => n.startsWith(`${ROOT_DIR}/`));
const hasBackslash = names.some((n) => n.includes("\\"));
const forbiddenEntries = names.filter((n) =>
  FORBIDDEN.has(n.split("/")[1] ?? "") || n.split("/").some((part) => FORBIDDEN.has(part)),
);
const hasSums = names.includes(`${ROOT_DIR}/SHA256SUMS.txt`);

console.log(`packaged ${names.length} entries (${zipBuffer.length} bytes)`);
console.log(`single root dir: ${hasRoot}`);
console.log(`forward-slash separators: ${!hasBackslash}`);
console.log(`forbidden entries: ${forbiddenEntries.length}`);
console.log(`SHA256SUMS.txt inside: ${hasSums}`);
console.log(`ZIP SHA-256: ${zipHash}`);
console.log(`ZIP path: ${ZIP_PATH}`);

if (!hasRoot || hasBackslash || forbiddenEntries.length > 0 || !hasSums) {
  console.error("package validation failed");
  process.exit(1);
}
