/**
 * Runs a command that regenerates files and fails if it changed any file of the given
 * directories (generated files out of date). It compares against the content before the
 * command, so it works with uncommitted changes, unlike `git diff`.
 *
 * Usage: bun run scripts/check-generated.ts <dir>... -- <command> [args...]
 */
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

const separator = process.argv.indexOf("--");
const dirs = process.argv.slice(2, separator);
const command = process.argv.slice(separator + 1);
if (separator < 0 || dirs.length === 0 || command.length === 0) {
  console.error("usage: check-generated.ts <dir>... -- <command> [args...]");
  process.exit(2);
}

async function snapshot(): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  async function walk(dir: string) {
    for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) await walk(path);
      else files.set(path, createHash("sha256").update(await readFile(path)).digest("hex"));
    }
  }
  for (const dir of dirs) await walk(dir);
  return files;
}

const before = await snapshot();
const run = Bun.spawnSync(command, { stdout: "inherit", stderr: "inherit" });
if (run.exitCode !== 0) process.exit(run.exitCode ?? 1);
const after = await snapshot();

const stale = [...new Set([...before.keys(), ...after.keys()])]
  .filter((path) => before.get(path) !== after.get(path))
  .sort();
if (stale.length > 0) {
  console.error(`Generated files out of date (now regenerated; commit them):\n  ${stale.join("\n  ")}`);
  process.exit(1);
}
console.log(`generated files up to date (${dirs.join(", ")})`);
