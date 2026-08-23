#!/usr/bin/env node
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { TEMPLATE_VERSION, getTemplateItems } from "./src/templates/chengjian-template.mjs";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(ROOT, "outputs");
const normalizedItems = await getTemplateItems();
const serialized = JSON.stringify(normalizedItems).replace(/</g, "\\u003c");
const inlineStyles = (await Promise.all(["app.css", "ui-fixes.css", "ai-modes.css", "login.css", "ux-v4.css"].map(file => fs.readFile(path.join(OUT, file), "utf8")))).map(style => style.trim()).join("\n");
const html = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>澄见 ESG · 智能填报工作台</title><meta name="description" content="澄见 ESG 智能填报工作台，支持 AI 草稿、审核与安全填报。"><style>${inlineStyles}</style></head>
<body><div id="app"></div><script>window.CHENGJIAN_TEMPLATE_VERSION=${JSON.stringify(TEMPLATE_VERSION)};window.CHENGJIAN_ITEMS=${serialized};</script><script src="/app.js" defer></script><script src="/ai-modes.js" defer></script><script src="/ux-v4.js" defer></script></body></html>`;
await fs.mkdir(OUT, { recursive: true });
await fs.writeFile(path.join(OUT, "esg-report-static-view.html"), html);
console.log(`Generated ${normalizedItems.length} filing items for ${TEMPLATE_VERSION}.`);
