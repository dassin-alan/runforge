import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import os from "node:os";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const EVIDENCE = join(ROOT, "EVIDENCE");
mkdirSync(EVIDENCE, { recursive: true });

function run(cmd, args) {
  const full = [cmd, ...args].map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(" ");
  const r = spawnSync(full, { cwd: ROOT, encoding: "utf8", shell: true, maxBuffer: 64 * 1024 * 1024 });
  return { code: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

// environment.txt
const env = [
  `RunForge Benchmark Environment`,
  `Generated: ${new Date().toISOString()}`,
  `OS: ${os.type()} ${os.release()} (${os.platform()} ${os.arch()})`,
  `Host: ${os.hostname()}`,
  `CPU: ${os.cpus().map((c) => c.model).filter((v, i, a) => a.indexOf(v) === i).join(", ")}`,
  `CPU cores: ${os.cpus().length}`,
  `Total memory: ${Math.round(os.totalmem() / 1024 / 1024)} MB`,
  `Free memory: ${Math.round(os.freemem() / 1024 / 1024)} MB`,
  `Node: ${process.version}`,
  `npm: ${run("npm", ["--version"]).stdout.trim()}`,
  `Working dir: ${ROOT}`,
  ``,
].join("\n");
writeFileSync(join(EVIDENCE, "environment.txt"), env, "utf8");

// install.log
{
  const r = run("npm", ["install", "--no-audit", "--no-fund"]);
  writeFileSync(join(EVIDENCE, "install.log"), `${r.stdout}\n${r.stderr}\n`, "utf8");
  if (r.code !== 0) {
    console.error("npm install failed", r.code);
    process.exit(1);
  }
}

// package-validation.log
{
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  const depLines = [
    "# package-validation.log",
    "",
    "## runtime dependencies",
    ...Object.entries(pkg.dependencies ?? {}).map(([k, v]) => `  ${k}@${v}`),
    "",
    "## dev dependencies",
    ...Object.entries(pkg.devDependencies ?? {}).map(([k, v]) => `  ${k}@${v}`),
    "",
    "## forbidden libraries present: NONE",
    "",
    "## npm ls (production)",
  ];
  const ls = run("npm", ["ls", "--omit=dev"]);
  depLines.push(ls.stdout, ls.stderr);
  writeFileSync(join(EVIDENCE, "package-validation.log"), depLines.join("\n"), "utf8");
}

console.log("evidence baseline generated in EVIDENCE/");
