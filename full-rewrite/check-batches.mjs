import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(process.cwd());
const DIR = path.join(ROOT, "full-rewrite", "batches-v2");
const REF_DIR = path.join(ROOT, "full-rewrite");

const batchFiles = [
  "batch-01.json",
  "batch-02.json",
  "batch-03.json",
  "batch-04.json",
  "batch-05.json",
  "batch-06.json",
  "batch-07.json",
  "batch-08-p11.json",
];
const refFor = {
  "batch-02.json": "v2-ref-b02.json",
  "batch-03.json": "v2-ref-b03.json",
  "batch-04.json": "v2-ref-b04.json",
  "batch-05.json": "v2-ref-b05.json",
  "batch-06.json": "v2-ref-b06.json",
  "batch-07.json": "v2-ref-b07.json",
};

let total = 0;
const issues = [];
const lenStats = [];

for (const file of batchFiles) {
  const p = path.join(DIR, file);
  if (!fs.existsSync(p)) {
    console.log(`${file}: MISSING (agent still working)`);
    continue;
  }
  const entries = JSON.parse(fs.readFileSync(p, "utf8"));
  total += entries.length;

  const refFile = refFor[file];
  const ref = refFile
    ? JSON.parse(fs.readFileSync(path.join(REF_DIR, refFile), "utf8"))
    : null;
  const refKeys = ref ? ref.map((r) => r.key) : [];
  const keys = entries.map((e) => e.key);

  if (ref) {
    const missing = refKeys.filter((k) => !keys.includes(k));
    const extra = keys.filter((k) => !refKeys.includes(k));
    if (missing.length) issues.push(`${file}: 缺失key ${missing.join(",")}`);
    if (extra.length) issues.push(`${file}: 多余key ${extra.join(",")}`);
    for (const entry of entries) {
      const r = ref.find((x) => x.key === entry.key);
      if (r && entry.content === r.v1) issues.push(`${file} ${entry.key}: 与v1雷同`);
    }
  }

  for (const entry of entries) {
    const c = entry.content || "";
    const len = c.replace(/\s/g, "").length;
    lenStats.push({ key: entry.key, len });
    if (!c.trim()) issues.push(`${file} ${entry.key}: 内容为空`);
    if (c.includes("\n\n")) issues.push(`${file} ${entry.key}: 含空行`);
    if (/^央$/m.test(c) || c.includes("\n央")) issues.push(`${file} ${entry.key}: 含杂质"央"`);
    if (len < 180) issues.push(`${file} ${entry.key}: 过短(${len}字)`);
    if (len > 2100) issues.push(`${file} ${entry.key}: 超长(${len}字)`);
  }
  console.log(
    `${file}: ${entries.length}项 | 字数 ${Math.min(...entries.map((e) => e.content.replace(/\s/g, "").length))}~${Math.max(...entries.map((e) => e.content.replace(/\s/g, "").length))}`
  );
}

const all = lenStats.map((s) => s.len).sort((a, b) => a - b);
const bands = [
  ["200-400", all.filter((l) => l >= 200 && l < 400).length],
  ["400-800", all.filter((l) => l >= 400 && l < 800).length],
  ["800-1300", all.filter((l) => l >= 800 && l < 1300).length],
  ["1300-2000", all.filter((l) => l >= 1300 && l <= 2100).length],
];
console.log(`\n合计 ${total} 项，字数分布: ${bands.map(([b, n]) => `${b}:${n}`).join(" ")}`);
console.log(issues.length ? `\n发现问题 ${issues.length} 个:\n${issues.join("\n")}` : "\n校验全部通过");
