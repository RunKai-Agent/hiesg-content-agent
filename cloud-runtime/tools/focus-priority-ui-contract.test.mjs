import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const ui = await readFile(new URL("../outputs/focus-priority.js", import.meta.url), "utf8");
const css = await readFile(new URL("../outputs/focus-priority.css", import.meta.url), "utf8");
const server = await readFile(new URL("../src/server/server.mjs", import.meta.url), "utf8");

test("重点事项页面资源由首页注入并使用同源接口", () => {
  assert.match(server, /focus-priority\.css\?v=20260901-01/);
  assert.match(server, /focus-priority\.js\?v=20260901-01/);
  assert.match(ui, /\/api\/filing\/reports\/\$\{encodeURIComponent\(id\)\}\/focus-items\?limit=20/);
  assert.match(ui, /focus-items\/quality/);
  assert.match(ui, /focus-items\/selection/);
});

test("重点事项页面有无障碍弹窗、输入转义和20项保存上限", () => {
  assert.match(ui, /role="dialog"/);
  assert.match(ui, /aria-modal="true"/);
  assert.match(ui, /replace\(\/\[&<>\\"'\]\/g/);
  assert.match(ui, /state\.selected\.size >= 20/);
  assert.match(ui, /maxlength="1000"/);
  assert.match(css, /@media\s*\(max-width:\s*720px\)/);
});
