#!/usr/bin/env node
/**
 * Validates the Nidus Agent Plugin 1.0.0 package and writes a clean,
 * ready-to-upload ZIP to `plugins/openai-nidus/dist/nidus-openai-plugin.zip`.
 *
 * Usage:
 *   node plugins/openai-nidus/build-zip.mjs
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const pluginDir = path.join(here, "plugin");
const distDir = path.join(here, "dist");
const outZip = path.join(distDir, "nidus-openai-plugin.zip");

function fail(message) {
  console.error(`Plugin validation failed: ${message}`);
  process.exit(1);
}

function readJson(filePath) {
  if (!fs.existsSync(filePath)) fail(`Missing required file: ${filePath}`);
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch (error) {
    fail(`Invalid JSON in ${filePath}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

// 1. Validate plugin.json against Agent Plugins 1.0.0 schema
const manifest = readJson(path.join(pluginDir, "plugin.json"));
const allowedManifestKeys = new Set([
  "$schema",
  "name",
  "version",
  "description",
  "author",
  "homepage",
  "repository",
  "license",
  "keywords",
  "extensions",
]);
for (const key of Object.keys(manifest)) {
  if (!allowedManifestKeys.has(key)) fail(`Unexpected key in plugin.json: "${key}"`);
}
if (manifest.$schema !== "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json") {
  fail(`plugin.json $schema must be https://agent-plugins.org/schemas/1.0.0/plugin.schema.json`);
}
if (typeof manifest.name !== "string" || !/^(?!.*(?:--|\.\.))[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(manifest.name)) {
  fail(`plugin.json name "${manifest.name}" does not match Agent Plugins 1.0.0 pattern`);
}

// Validate OpenAI extension interface & asset references resolve inside pluginDir
const openaiInterface = manifest.extensions?.["com.openai"]?.interface;
if (!openaiInterface || typeof openaiInterface !== "object") {
  fail(`plugin.json is missing extensions["com.openai"].interface`);
}
for (const field of ["composerIcon", "logo"]) {
  const rel = openaiInterface[field];
  if (typeof rel !== "string" || !rel.startsWith("./") || rel.includes("..")) {
    fail(`extensions["com.openai"].interface.${field} must be a ./-prefixed relative path`);
  }
  const abs = path.resolve(pluginDir, rel);
  if (!abs.startsWith(pluginDir + path.sep) || !fs.existsSync(abs)) {
    fail(`Referenced asset does not exist: ${rel}`);
  }
}

// 2. Validate mcp.json against Agent Plugins 1.0.0 MCP schema
const mcp = readJson(path.join(pluginDir, "mcp.json"));
for (const key of Object.keys(mcp)) {
  if (key !== "$schema" && key !== "mcpServers") fail(`Unexpected key in mcp.json: "${key}"`);
}
if (mcp.$schema !== "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json") {
  fail(`mcp.json $schema must be https://agent-plugins.org/schemas/1.0.0/mcp.schema.json`);
}
if (!mcp.mcpServers || typeof mcp.mcpServers !== "object" || Object.keys(mcp.mcpServers).length === 0) {
  fail(`mcp.json must declare at least one server in mcpServers`);
}
for (const [serverName, cfg] of Object.entries(mcp.mcpServers)) {
  if (!cfg || typeof cfg !== "object") fail(`Invalid server config for "${serverName}"`);
  if (cfg.type !== "streamable-http") fail(`Server "${serverName}" must use type "streamable-http"`);
  if (typeof cfg.url !== "string" || !cfg.url.startsWith("https://")) {
    fail(`Server "${serverName}" url must be an HTTPS URL`);
  }
  for (const k of Object.keys(cfg)) {
    if (!["type", "url", "headers", "extensions"].includes(k)) fail(`Unexpected key "${k}" on mcpServers.${serverName}`);
  }
  const auth = cfg.extensions?.["com.openai"]?.auth;
  if (!auth || auth.type !== "oauth" || !auth.authorizationUrl || !auth.tokenUrl) {
    fail(`mcpServers.${serverName}.extensions["com.openai"].auth must declare OAuth endpoints`);
  }
}

// 3. Validate skills/*/SKILL.md frontmatter
const skillsDir = path.join(pluginDir, "skills");
if (fs.existsSync(skillsDir)) {
  for (const entry of fs.readdirSync(skillsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const skillPath = path.join(skillsDir, entry.name, "SKILL.md");
    if (!fs.existsSync(skillPath)) fail(`Skill directory "${entry.name}" is missing SKILL.md`);
    const text = fs.readFileSync(skillPath, "utf8");
    const match = /^---\n([\s\S]*?)\n---/.exec(text);
    if (!match) fail(`${skillPath} is missing YAML frontmatter`);
    if (!/^name:\s*\S+/m.test(match[1])) fail(`${skillPath} frontmatter missing name`);
    if (!/^description:\s*\S+/m.test(match[1])) fail(`${skillPath} frontmatter missing description`);
  }
}

// 4. Build clean ZIP with plugin.json at the ZIP root
fs.mkdirSync(distDir, { recursive: true });
if (fs.existsSync(outZip)) fs.unlinkSync(outZip);

execFileSync("zip", ["-r", "-X", outZip, ".", "-x", "*.DS_Store", "__MACOSX/*"], {
  cwd: pluginDir,
  stdio: "inherit",
});

const stat = fs.statSync(outZip);
console.log(`\nBuilt ${outZip} (${stat.size} bytes)`);
