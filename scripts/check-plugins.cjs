const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

global.window = globalThis;
require("../web/plugins.js");

const ROOT = path.resolve(__dirname, "..");
const PLUGINS_DIR = path.join(ROOT, "plugins");

function memoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

test("official plugin catalog has 18 verified packages and exact SHA-256 digests", async () => {
  const regText = fs.readFileSync(path.join(PLUGINS_DIR, "registry.json"), "utf8");
  const webRegText = fs.readFileSync(path.join(ROOT, "web", "plugins-registry.json"), "utf8");
  assert.equal(regText, webRegText, "web/plugins-registry.json must stay in sync with plugins/registry.json");

  const registry = VerbaPlugins.validateRegistry(JSON.parse(regText));
  assert.equal(registry.plugins.length, 18);

  const views = new Set();
  const categories = new Set();
  for (const entry of registry.plugins) {
    views.add(entry.view);
    categories.add(entry.category);
    assert.ok(entry.files.length >= 2, `${entry.id} should ship plugin.json + data.json`);
    for (const f of entry.files) {
      const full = path.join(PLUGINS_DIR, entry.id, f.path);
      const buf = fs.readFileSync(full);
      assert.equal(buf.length, f.bytes, `${entry.id}/${f.path} byte size mismatch`);
      const shaNode = crypto.createHash("sha256").update(buf).digest("hex");
      assert.equal(shaNode, f.sha256, `${entry.id}/${f.path} sha256 mismatch`);
      const shaPure = await VerbaPlugins.sha256Hex(new Uint8Array(buf));
      assert.equal(shaPure, f.sha256, `${entry.id}/${f.path} VerbaPlugins.sha256Hex mismatch`);
    }
  }
  assert.deepEqual([...views].sort(), ["calculator", "grammar", "guide", "lexicon", "planner"]);
  assert.equal(categories.size, 5);
});

test("on-demand installer verifies SHA-256, rejects tampered payloads, and persists toggle/uninstall state", async () => {
  const regRaw = fs.readFileSync(path.join(PLUGINS_DIR, "registry.json"), "utf8");
  let tamper = false;
  const mockFetch = async (url) => {
    if (url.includes("plugins-registry.json") || url.includes("registry.json")) {
      return { ok: true, status: 200, json: async () => JSON.parse(regRaw) };
    }
    const match = url.match(/\/plugins\/([^/]+)\/(.+)$/);
    if (!match) return { ok: false, status: 404 };
    const buf = fs.readFileSync(path.join(PLUGINS_DIR, match[1], match[2]));
    const out = Buffer.from(buf);
    if (tamper && match[2] === "data.json") out[0] = out[0] ^ 0x20;
    return { ok: true, status: 200, arrayBuffer: async () => out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength) };
  };

  const storage = memoryStorage();
  const mgr = VerbaPlugins.createManager({
    storage,
    fetch: mockFetch,
    fileBases: ["https://mock.local/plugins/"],
    registryUrls: ["https://mock.local/registry.json"],
  });

  await mgr.loadBundledCatalog();
  assert.equal(mgr.list().length, 18);
  assert.equal(mgr.enabledPlugins().length, 0);

  // Tampered download must be rejected before installation
  tamper = true;
  await assert.rejects(() => mgr.install("root-affix-lab"), /SHA-256/);
  assert.equal(mgr.getInstalled("root-affix-lab"), null);

  // Clean download installs and mounts plugin
  tamper = false;
  const rec = await mgr.install("root-affix-lab");
  assert.equal(rec.id, "root-affix-lab");
  assert.equal(rec.enabled, true);
  assert.ok(Array.isArray(rec.data.items) && rec.data.items.length >= 30);
  assert.equal(mgr.enabledPlugins().length, 1);

  // Toggle disable / enable
  mgr.setEnabled("root-affix-lab", false);
  assert.equal(mgr.enabledPlugins().length, 0);
  mgr.setEnabled("root-affix-lab", true);
  assert.equal(mgr.enabledPlugins().length, 1);

  // Minimalist built-in module toggles
  assert.equal(mgr.isMinimalMode(), false);
  mgr.setMinimalMode(true);
  assert.equal(mgr.isMinimalMode(), true);
  assert.equal(mgr.isModuleEnabled("studio"), false);
  mgr.setModuleEnabled("studio", true);
  assert.equal(mgr.isMinimalMode(), false);

  // Offline bundle export & import round-trip + tamper rejection
  const bundle = await mgr.exportBundle("root-affix-lab");
  assert.equal(bundle.format, "verba-folio-plugin-bundle-1");
  assert.equal(bundle.manifest.id, "root-affix-lab");
  const badBundle = { ...bundle, sha256: "0".repeat(64) };
  await assert.rejects(() => mgr.importBundle(badBundle), /SHA-256/);

  const offlineMgr = VerbaPlugins.createManager({ storage: memoryStorage(), fetch: mockFetch });
  const imported = await offlineMgr.importBundle(JSON.stringify(bundle));
  assert.equal(imported.id, "root-affix-lab");
  assert.equal(imported.localImport, true);
  assert.equal(offlineMgr.enabledPlugins().length, 1);

  // Custom mirror validation & persistence
  assert.throws(() => mgr.setMirrorBase("http://evil.example.com/plugins"), /HTTPS/);
  assert.throws(() => mgr.setMirrorBase("https://user:pass@cdn.example.com/plugins"), /凭证/);
  assert.equal(mgr.setMirrorBase("https://mirror.example.com/plugins/"), "https://mirror.example.com/plugins");
  assert.equal(mgr.getMirrorBase(), "https://mirror.example.com/plugins");
  mgr.setMirrorBase("");
  assert.equal(mgr.getMirrorBase(), "");

  // Reloading from same storage restores installed plugin and module state
  const restored = VerbaPlugins.createManager({ storage, fetch: mockFetch });
  assert.equal(restored.enabledPlugins().length, 1);
  assert.equal(restored.isModuleEnabled("studio"), true);
  assert.equal(restored.isModuleEnabled("assistant"), false);

  // Uninstall removes plugin cleanly
  assert.equal(restored.uninstall("root-affix-lab"), true);
  assert.equal(restored.enabledPlugins().length, 0);
});

test("path safety, semver comparison, and local grammar analyzer work deterministically", () => {
  assert.equal(VerbaPlugins.safeRelPath("data.json"), true);
  assert.equal(VerbaPlugins.safeRelPath("../secret.json"), false);
  assert.equal(VerbaPlugins.safeRelPath("/etc/passwd"), false);
  assert.equal(VerbaPlugins.safePluginId("root-affix-lab"), true);
  assert.equal(VerbaPlugins.safePluginId("../evil"), false);
  assert.equal(VerbaPlugins.compareSemver("1.1.0", "1.0.9") > 0, true);
  assert.equal(VerbaPlugins.compareSemver("1.0.0", "1.0.0"), 0);

  const sample = "Although many educators contend that digital tools — which evolve rapidly — may distract readers, evidence suggests that guidance helps.";
  const res = VerbaPlugins.analyzeSentence(sample);
  assert.ok(res.stats.words >= 18);
  assert.ok(res.stats.logic >= 1);
  assert.ok(res.stats.clauses >= 1);
  assert.ok(res.stats.inserts >= 1);
  assert.ok(res.advice.length >= 2);
});
