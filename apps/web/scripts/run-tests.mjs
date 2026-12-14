import { readdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const webDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const srcDir = join(webDir, "src");

function collectTests(dir) {
  const found = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      found.push(...collectTests(full));
    } else if (entry.isFile() && entry.name.endsWith(".test.ts")) {
      found.push(relative(webDir, full));
    }
  }
  return found.sort();
}

const files = collectTests(srcDir);
if (files.length === 0) {
  console.error("No *.test.ts files found under src/");
  process.exit(1);
}

const loaderPath = join(webDir, "scripts", "register-ts-loader.mjs");
const result = spawnSync(
  process.execPath,
  ["--experimental-strip-types", "--import", loaderPath, "--test", ...files],
  { cwd: webDir, stdio: "inherit" },
);
process.exit(result.status ?? 1);
