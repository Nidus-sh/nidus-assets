import { existsSync } from "node:fs";
import { dirname, join, resolve as pathResolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const webSrcDir = pathResolve(dirname(fileURLToPath(import.meta.url)), "../src");

function tryWithExtensions(filePath) {
  for (const candidate of [filePath, `${filePath}.ts`, `${filePath}.tsx`, join(filePath, "index.ts")]) {
    if (existsSync(candidate)) {
      return pathToFileURL(candidate).href;
    }
  }
  return null;
}

export async function resolve(specifier, context, nextResolve) {
  if (specifier.startsWith("~/")) {
    const resolved = tryWithExtensions(pathResolve(webSrcDir, specifier.slice(2)));
    if (resolved) return { url: resolved, shortCircuit: true };
  }
  try {
    return await nextResolve(specifier, context);
  } catch (error) {
    if (
      (specifier.startsWith("./") || specifier.startsWith("../")) &&
      context.parentURL?.startsWith("file://")
    ) {
      const parentDir = dirname(fileURLToPath(context.parentURL));
      const resolved = tryWithExtensions(pathResolve(parentDir, specifier));
      if (resolved) return { url: resolved, shortCircuit: true };
    }
    throw error;
  }
}
