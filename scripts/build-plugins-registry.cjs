#!/usr/bin/env node
"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const PLUGINS_DIR = path.join(ROOT, "plugins");
const REGISTRY_PATH = path.join(PLUGINS_DIR, "registry.json");
const WEB_REGISTRY_PATH = path.join(ROOT, "web", "plugins-registry.json");
const REPO = "dkvkvk/verba-folio";

const REQUIRED_FIELDS = ["id", "name", "version", "category", "author", "tabTitle", "tabDesc", "description", "view"];
const VALID_VIEWS = new Set(["lexicon", "guide", "grammar", "planner", "calculator"]);

function sha256(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function collectFiles(baseDir, relPrefix = "") {
  const out = [];
  const entries = fs.readdirSync(baseDir, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name, "en"));
  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    const abs = path.join(baseDir, entry.name);
    const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      out.push(...collectFiles(abs, rel));
    } else if (entry.isFile()) {
      const data = fs.readFileSync(abs);
      out.push({
        path: rel,
        bytes: data.length,
        sha256: sha256(data),
      });
    }
  }
  return out;
}

function buildRegistry() {
  if (!fs.existsSync(PLUGINS_DIR)) {
    throw new Error(`Missing plugins directory: ${PLUGINS_DIR}`);
  }
  const dirs = fs.readdirSync(PLUGINS_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith("."))
    .map((d) => d.name)
    .sort((a, b) => a.localeCompare(b, "en"));

  const plugins = [];
  const seen = new Set();

  for (const dirName of dirs) {
    const dirPath = path.join(PLUGINS_DIR, dirName);
    const manifestPath = path.join(dirPath, "plugin.json");
    if (!fs.existsSync(manifestPath)) continue;
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    for (const field of REQUIRED_FIELDS) {
      if (!manifest[field] || typeof manifest[field] !== "string") {
        throw new Error(`Plugin ${dirName} missing required string field "${field}"`);
      }
    }
    if (manifest.id !== dirName || !/^[a-z0-9-]+$/.test(manifest.id)) {
      throw new Error(`Plugin id "${manifest.id}" must match folder "${dirName}" and be lowercase slug`);
    }
    if (seen.has(manifest.id)) {
      throw new Error(`Duplicate plugin id: ${manifest.id}`);
    }
    if (!VALID_VIEWS.has(manifest.view)) {
      throw new Error(`Plugin ${manifest.id} has invalid view "${manifest.view}"`);
    }
    seen.add(manifest.id);

    const files = collectFiles(dirPath);
    if (!files.some((f) => f.path === "data.json")) {
      throw new Error(`Plugin ${manifest.id} must include data.json`);
    }
    const totalBytes = files.reduce((sum, f) => sum + f.bytes, 0);

    plugins.push({
      id: manifest.id,
      name: manifest.name,
      version: manifest.version,
      category: manifest.category,
      author: manifest.author,
      tabTitle: manifest.tabTitle,
      tabDesc: manifest.tabDesc,
      description: manifest.description,
      view: manifest.view,
      tags: Array.isArray(manifest.tags) ? manifest.tags : [],
      guide: Array.isArray(manifest.guide) ? manifest.guide : [],
      platforms: Array.isArray(manifest.platforms) ? manifest.platforms : ["web", "desktop", "android"],
      totalBytes,
      entry: manifest.entry || { data: "data.json" },
      files,
    });
  }

  const registry = {
    schemaVersion: 1,
    repository: REPO,
    plugins,
  };
  const json = JSON.stringify(registry, null, 2) + "\n";
  fs.writeFileSync(REGISTRY_PATH, json, "utf8");
  fs.writeFileSync(WEB_REGISTRY_PATH, json, "utf8");
  return registry;
}

if (require.main === module) {
  const reg = buildRegistry();
  const total = reg.plugins.reduce((sum, p) => sum + p.totalBytes, 0);
  console.log(`Built plugins/registry.json & web/plugins-registry.json: ${reg.plugins.length} plugins, ${(total / 1024).toFixed(1)} KiB total`);
}

module.exports = { buildRegistry };
