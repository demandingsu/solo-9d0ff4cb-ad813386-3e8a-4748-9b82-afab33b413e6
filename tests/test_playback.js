/* 播放引擎纯函数单测（无浏览器依赖）：node tests/test_playback.js */
"use strict";

const assert = require("assert");
const path = require("path");

const { planGains, gainFor, beatIndexAt, MODE_BREATH, MODE_ORIGINAL } =
  require(path.join(__dirname, "..", "app", "static", "playback.js"));

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log("ok   " + name);
  } catch (err) {
    console.error("FAIL " + name);
    console.error(err && err.stack ? err.stack : err);
    process.exitCode = 1;
  }
}

test("换气试听：换气拍整拍静音，其余为 1", () => {
  assert.deepStrictEqual(planGains(6, [2, 5], MODE_BREATH, 1), [1, 0, 1, 1, 0, 1]);
});

test("原声混音：所有拍都不静音", () => {
  assert.deepStrictEqual(planGains(6, [2, 5], MODE_ORIGINAL, 1), [1, 1, 1, 1, 1, 1]);
});

test("从第 4 拍起只生成剩余拍的增益（重排后从下一拍生效）", () => {
  assert.deepStrictEqual(planGains(6, [2, 5], MODE_BREATH, 4), [1, 0, 1]);
});

test("同一拍多名记号也不会越界（求解器保证最多一人）", () => {
  assert.deepStrictEqual(planGains(3, [1, 2, 3], MODE_BREATH, 1), [0, 0, 0]);
});

test("gainFor 只看模式与是否换气拍", () => {
  assert.strictEqual(gainFor(MODE_BREATH, true), 0);
  assert.strictEqual(gainFor(MODE_BREATH, false), 1);
  assert.strictEqual(gainFor(MODE_ORIGINAL, true), 1);
  assert.strictEqual(gainFor(MODE_ORIGINAL, false), 1);
});

test("拍序号：未到首拍为 -1，拍内按整拍向下取整，过尾拍为 beats", () => {
  assert.strictEqual(beatIndexAt(-0.01, 1, 12), -1);
  assert.strictEqual(beatIndexAt(0, 1, 12), 0);
  assert.strictEqual(beatIndexAt(0.99, 1, 12), 0);
  assert.strictEqual(beatIndexAt(1, 1, 12), 1);
  assert.strictEqual(beatIndexAt(11.999, 1, 12), 11);
  assert.strictEqual(beatIndexAt(12, 1, 12), 12);
  assert.strictEqual(beatIndexAt(99, 1, 12), 12);
});

test("拍序号随速度缩放（每拍 0.5 秒）", () => {
  assert.strictEqual(beatIndexAt(0.49, 0.5, 8), 0);
  assert.strictEqual(beatIndexAt(0.5, 0.5, 8), 1);
  assert.strictEqual(beatIndexAt(1.75, 0.5, 8), 3);
});

console.log(`\n${passed} passed`);
