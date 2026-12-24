#!/usr/bin/env node
/**
 * Build Agent Plugins 1.0.0 archives for public submission, local Desktop
 * testing and, with a registered app ID, private hosted use. See SUBMISSION.md.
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
const appId = process.env.NIDUS_OPENAI_APP_ID?.trim();
if (appId && !/^asdk_app_[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(appId)) {
  fail("NIDUS_OPENAI_APP_ID must be the registered Nidus app ID (asdk_app_…), not a plugin ID or URL");
}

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

// Pin both declarations to the version accepted by ChatGPT's New Plugin uploader.
// https://developers.openai.com/plugins/build/plugins
function readManifest(kind) {
  const data = readJson(path.join(pluginDir, `${kind}.json`));
  const schema = `https://agent-plugins.org/schemas/1.0.0/${kind}.schema.json`;
  if (data?.$schema !== schema) fail(`${kind}.json $schema must be ${schema}`);
  return data;
}

// 1. Check portable metadata and OpenAI listing fields.
const manifest = readManifest("plugin");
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
if (typeof manifest.name !== "string" || !/^(?!.*(?:--|\.\.))[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(manifest.name)) {
  fail(`plugin.json name "${manifest.name}" does not match Agent Plugins 1.0.0 pattern`);
}

// Validate OpenAI extension interface & asset references resolve inside pluginDir
if (manifest.extensions?.["com.openai"]?.apps != null) {
  fail("Keep private app references out of the public submission manifest");
}
const onboarding = manifest.extensions?.["com.openai"]?.onboardingSkill;
if (!/^\.\/skills\/[a-z0-9-]+\/SKILL\.md$/.test(onboarding) || !fs.existsSync(path.join(pluginDir, onboarding))) {
  fail("onboardingSkill must point to a packaged skill");
}
const openaiInterface = manifest.extensions?.["com.openai"]?.interface;
if (!openaiInterface || typeof openaiInterface !== "object") {
  fail(`plugin.json is missing extensions["com.openai"].interface`);
}
const subtitle = openaiInterface.shortDescription;
if (typeof subtitle !== "string" || !subtitle.trim() || subtitle.length > 30) {
  fail("OpenAI shortDescription must contain 1 to 30 characters");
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

// 2. Check the remote server and OpenAI OAuth extension.
const mcp = readManifest("mcp");
for (const key of Object.keys(mcp)) {
  if (key !== "$schema" && key !== "mcpServers") fail(`Unexpected key in mcp.json: "${key}"`);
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
  if (auth.client?.mode !== "cimd" || Object.keys(auth.client).length !== 1) {
    fail(`Server "${serverName}" must declare only mode "cimd" in auth.client`);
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

// 4. The public portal requires explicit OAuth metadata. ChatGPT Desktop
// 26.1218 rejects server extensions and discovers OAuth from the HTTP 401.
// Keep the source intact and package only the transport fields for Desktop.
const desktopMcp = {
  $schema: mcp.$schema,
  mcpServers: Object.fromEntries(
    Object.entries(mcp.mcpServers).map(([name, { type, url }]) => [name, { type, url }]),
  ),
};

// The portal creates its own app mapping. A private hosted install instead
// references the existing registration and must not launch a second MCP client.
const builds = [
  ["nidus-openai-plugin.zip", "mcp.json", mcp],
  ["nidus-desktop.zip", "mcp.json", desktopMcp],
];
if (appId) {
  builds.push(["nidus-hosted.zip", ".app.json", { apps: { nidus: { id: appId, required: true } } }]);
}

fs.mkdirSync(distDir, { recursive: true });
const staging = fs.mkdtempSync(path.join(distDir, "build-"));
try {
  const bundle = path.join(staging, "plugin");
  fs.cpSync(pluginDir, bundle, { recursive: true });
  for (const [filename, connection, config] of builds) {
    const archive = path.join(staging, filename);
    const packaged = structuredClone(manifest);
    if (connection === ".app.json") packaged.extensions["com.openai"].apps = "./.app.json";
    fs.writeFileSync(path.join(bundle, "plugin.json"), JSON.stringify(packaged, null, 2) + "\n");
    fs.writeFileSync(path.join(bundle, connection), JSON.stringify(config, null, 2) + "\n");
    execFileSync("zip", ["-qrX", archive, "plugin.json", connection, "assets", "skills", "-x", "*.DS_Store"], {
      cwd: bundle,
    });
    execFileSync("unzip", ["-tq", archive]);
    const target = path.join(distDir, filename);
    fs.renameSync(archive, target);
    console.log(`Built ${target} (${fs.statSync(target).size} bytes)`);
  }
} finally {
  fs.rmSync(staging, { recursive: true, force: true });
}
