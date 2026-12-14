const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const zlib = require("node:zlib");

const raw = fs.readFileSync(require.resolve("../web/collocations.json"));
const asset = JSON.parse(raw.toString("utf8"));
// Exam tags indicate suitability for a study deck, not observed corpus frequencies.
const exams = new Set(["cet4", "cet6", "kaoyan"]);
const fields = ["common", "examMeaning", "example", "exams", "expr", "key", "kind"];

function validate(items) {
  const keys = new Set();
  const expressions = new Set();
  for (const item of items) {
    const { key, expr, kind, example } = item;
    assert.deepEqual(Object.keys(item).sort(), fields, "unexpected fields: " + key);
    for (const name of fields.filter(name => name !== "exams")) {
      const value = item[name];
      const where = key + "." + name;
      assert.equal(typeof value, "string", where);
      assert.ok(value && value === value.trim(), "blank or untrimmed: " + where);
      assert.doesNotMatch(value, /[<>\p{Cc}\p{Cf}\uFFFD]/u, "invalid text: " + where);
    }
    assert.ok(!keys.has(key), "duplicate key: " + key);
    assert.ok(!expressions.has(expr), "duplicate expression: " + expr);
    keys.add(key);
    expressions.add(expr);
    assert.match(expr, /^[a-z]+(?: [a-z]+)*(?: \.\.\. [a-z]+(?: [a-z]+)*)?$/);
    assert.equal(key, expr.replace(" ... ", " ").replaceAll(" ", "-"));
    assert.equal(kind, expr.includes(" ") ? "collocation" : "polysemy", key);
    assert.ok(Array.isArray(item.exams) && item.exams.length > 0, "missing exams: " + key);
    assert.ok(item.exams.every(exam => exams.has(exam)), "unknown exam: " + key);
    assert.equal(new Set(item.exams).size, item.exams.length, "duplicate exam: " + key);
    for (const gloss of [item.common, item.examMeaning]) {
      assert.match(gloss, /\p{Script=Han}/u, "missing Chinese gloss: " + key);
    }
    assert.notEqual(item.common, item.examMeaning, "identical glosses: " + key);
    // Require the exact headword (or a short, non-empty gap) in its example.
    const pattern = expr.replace(" ... ", " (?:[a-z]+ ){1,4}");
    assert.match(example, new RegExp("\\b" + pattern + "\\b", "i"), "example misses " + key);
  }
}

test("offline study asset: schema, stable identifiers, senses and example coverage", () => {
  assert.equal(asset.version, 1);
  const { items } = asset;
  assert.ok(Array.isArray(items) && items.length >= 400 && items.length <= 600);
  validate(items);
  for (const expr of ["address", "novel", "minute", "deliver", "account for",
    "attribute ... to", "be subject to", "give rise to"]) {
    assert.ok(items.some(item => item.expr === expr), expr);
  }
  const polysemy = items.filter(item => item.kind === "polysemy").length;
  assert.ok(raw.length < 160 * 1024, "offline asset exceeds size budget");
  console.log({ items: items.length, polysemy, collocation: items.length - polysemy,
    bytes: raw.length, gzipBytes: zlib.gzipSync(raw).length });
});

test("reject malformed, duplicate, unsafe and misleading entries", () => {
  const item = asset.items.find(entry => entry.expr === "address");
  const gap = asset.items.find(entry => entry.expr === "attribute ... to");
  const bad = change => () => validate([{ ...item, ...change }]);
  assert.throws(() => validate([item, item]), /duplicate key/);
  assert.throws(() => validate([item, { ...item, key: "another" }]), /duplicate expression/);
  assert.throws(bad({ common: " " }), /blank/);
  assert.throws(bad({ exams: [] }), /missing exams/);
  assert.throws(bad({ exams: ["cet8"] }), /unknown exam/);
  assert.throws(bad({ exams: ["cet4", "cet4"] }), /duplicate exam/);
  assert.throws(bad({ examMeaning: "<img onerror=alert(1)>" }), /invalid text/);
  assert.throws(bad({ example: "The issue remained unaddressed." }), /example misses/);
  assert.throws(() => validate([{ ...gap, example: "They attribute to." }]), /example misses/);
});
