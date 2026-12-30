const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { join } = require("node:path");
const { createInterface } = require("node:readline");

async function withCloud(origins, run, { admin = false } = {}) {
  const proc = spawn(process.env.VERBA_CLOUD_PYTHON || "python", ["-B", join(__dirname, "cloud-test-server.py"),
    ...(admin ? ["--admin"] : []), ...origins.flatMap(value => ["--origin", value])],
    { windowsHide: true, stdio: ["pipe", "pipe", "inherit"] });
  const finished = once(proc, "close");
  const output = createInterface({ input: proc.stdout });
  const timer = setTimeout(() => proc.kill(), 30000);
  try {
    const [line] = await Promise.race([once(output, "line"), finished.then(() => { throw Error("Local API did not start"); })]);
    clearTimeout(timer);
    const config = JSON.parse(line);
    assert.match(config.url, admin ? /^http:\/\/localhost:\d+$/ : /^http:\/\/127\.0\.0\.1:\d+$/);
    return await run(config);
  } finally {
    clearTimeout(timer);
    proc.stdin.end();
    const force = setTimeout(() => proc.kill(), 12000);
    try { assert.equal((await finished)[0], 0); }
    finally { clearTimeout(force); }
  }
}
module.exports = { withCloud };
