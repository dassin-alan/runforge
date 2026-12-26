import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const DEFAULT_EXCLUDE = new Set([
  "node_modules",
  "dist",
  ".git",
  "test-results",
  "playwright-report",
  "_delivery",
  "EVIDENCE",
  ".EVIDENCE_TMP",
]);

/**
 * Recursively collect relative file paths (forward slashes) under root,
 * excluding forbidden directories.
 */
export function collectFiles(root, { excludeDirs = DEFAULT_EXCLUDE, include = () => true } = {}) {
  const excludes = new Set(excludeDirs);
  const out = [];
  const walk = (dir, prefix) => {
    const entries = readdirSync(dir);
    for (const entry of entries.sort()) {
      const abs = join(dir, entry);
      const rel = prefix ? `${prefix}/${entry}` : entry;
      if (excludes.has(entry)) continue;
      const st = statSync(abs);
      if (st.isDirectory()) {
        walk(abs, rel);
      } else {
        if (include(rel)) out.push(rel);
      }
    }
  };
  walk(root, "");
  return out;
}
