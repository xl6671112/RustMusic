import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const source = path.join(root, "_third_party/folia-web");
for (const name of ["folia-glow-colors.patch", "folia-memory-lifecycle.patch", "folia-nebbia-memory-recovery.patch", "folia-nebbia-resource-reuse.patch"]) {
  const patch = path.join(root, "patches", name);
  const git = (...args) => spawnSync("git", ["-C", source, "apply", ...args, patch], { encoding: "utf8" });
  if (git("--reverse", "--check").status === 0) {
    console.log(`Folia patch already applied: ${name}`);
    continue;
  }
  const check = git("--check");
  if (check.status !== 0) throw new Error(`Folia patch check failed: ${name}. Initialize the pinned submodule first.\n${check.stderr}`);
  const apply = git();
  if (apply.status !== 0) throw new Error(`Folia patch failed: ${name}.\n${apply.stderr}`);
  console.log(`Applied Folia patch: ${name}`);
}
