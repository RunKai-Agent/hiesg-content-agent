#!/usr/bin/env node

import fs from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const REQUEST_FILE = path.join(ROOT, "flowchart-request.json");
const OUTPUT_DIR = path.join(ROOT, "flowcharts");
const MANIFEST_FILE = path.join(ROOT, "flowchart-manifest.json");
const PLAN_FILE = path.join(ROOT, "hiesg-flowchart-plan.json");
const WIDTH = 1600;
const HEIGHT = 900;

function clean(value) {
  return String(value ?? "").replace(/[\u00a0\u200b-\u200d\ufeff]/g, " ").replace(/\s+/g, " ").trim();
}

function escapeXml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function wrapText(value, limit = 12) {
  const text = clean(value);
  const lines = [];
  let current = "";
  for (const char of text) {
    const weight = /[\x00-\xff]/.test(char) ? 0.55 : 1;
    const currentWeight = [...current].reduce((sum, item) => sum + (/[\x00-\xff]/.test(item) ? 0.55 : 1), 0);
    if (current && currentWeight + weight > limit) {
      lines.push(current);
      current = char;
    } else current += char;
  }
  if (current) lines.push(current);
  return lines.slice(0, 3);
}

function safeId(value) {
  return clean(value).toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 50) || "flowchart";
}

function stamp() {
  return new Date().toISOString().replace(/[:.]/g, "-");
}

const THEMES = {
  esg: { primary: "#0F6B67", secondary: "#2AA889", accent: "#75C9B7", bg: "#F4FAF8", surface: "#FFFFFF", text: "#123D3A", muted: "#66827F", line: "#73BDB1", soft: "#DDF2EC" },
  ocean: { primary: "#174A7E", secondary: "#2F73B7", accent: "#65B9D5", bg: "#F4F8FC", surface: "#FFFFFF", text: "#173A5E", muted: "#6A8096", line: "#76A8D3", soft: "#E3EFF9" },
  forest: { primary: "#376B3D", secondary: "#6A9C55", accent: "#A7C978", bg: "#F7FAF4", surface: "#FFFFFF", text: "#294D2D", muted: "#758672", line: "#91B887", soft: "#EAF3E3" },
  gold: { primary: "#7B5A28", secondary: "#B78A45", accent: "#D7B97A", bg: "#FBF8F2", surface: "#FFFFFF", text: "#4F402D", muted: "#887A67", line: "#C6A469", soft: "#F4EAD8" },
  violet: { primary: "#4B4D9B", secondary: "#7274C8", accent: "#A9A7E8", bg: "#F7F7FC", surface: "#FFFFFF", text: "#343665", muted: "#777896", line: "#999BDB", soft: "#EAEAF8" }
};

const VISUAL_STYLES = new Set(["timeline", "cycle", "staircase", "swimlane", "radial", "cards"]);
const STYLE_LABELS = {
  timeline: "现代时间轴",
  cycle: "环形闭环",
  staircase: "阶梯进阶",
  swimlane: "双层泳道",
  radial: "中心辐射",
  cards: "商务卡片"
};

function textBlock(text, x, centerY, { width = 220, fontSize = 24, color = "#123D3A", weight = 600, className = "" } = {}) {
  const limit = Math.max(6, Math.floor(width / (fontSize * 1.05)));
  const lines = wrapText(text, limit);
  const lineHeight = fontSize * 1.35;
  const startY = centerY - ((lines.length - 1) * lineHeight) / 2 + fontSize * 0.34;
  const spans = lines.map((line, index) => `<tspan x="${x}" y="${startY + index * lineHeight}">${escapeXml(line)}</tspan>`).join("");
  return `<text x="${x}" class="${className}" style="font:${weight} ${fontSize}px 'Microsoft YaHei','Noto Sans CJK SC',sans-serif;fill:${color};text-anchor:middle">${spans}</text>`;
}

function stepBadge(index, x, y, theme, dark = false, radius = 22) {
  return `<circle cx="${x}" cy="${y}" r="${radius}" fill="${dark ? "#FFFFFF" : theme.soft}" fill-opacity="${dark ? 0.2 : 1}"/>
    <text x="${x}" y="${y + 7}" style="font:700 20px 'Microsoft YaHei',sans-serif;fill:${dark ? "#FFFFFF" : theme.primary};text-anchor:middle">${String(index + 1).padStart(2, "0")}</text>`;
}

function renderTimeline(steps, theme) {
  const count = steps.length;
  if (count > 7) return renderCards(steps, theme);
  const startX = 135;
  const endX = 1465;
  const gap = count === 1 ? 0 : (endX - startX) / (count - 1);
  const axisY = 450;
  const axis = `<line x1="${startX - 25}" y1="${axisY}" x2="${endX + 25}" y2="${axisY}" class="flow-line"/>`;
  const nodes = steps.map((step, index) => {
    const x = startX + gap * index;
    const top = index % 2 === 0;
    const cardY = top ? 245 : 520;
    const cardH = 135;
    const cardW = Math.min(220, Math.max(160, gap - 28));
    const connectorY = top ? cardY + cardH : cardY;
    const featured = index === 0 || index === count - 1;
    return `<g>
      <line x1="${x}" y1="${axisY}" x2="${x}" y2="${connectorY}" stroke="${theme.line}" stroke-width="3" stroke-dasharray="7 7"/>
      <circle cx="${x}" cy="${axisY}" r="12" fill="${featured ? theme.primary : theme.surface}" stroke="${theme.primary}" stroke-width="5"/>
      <rect x="${x - cardW / 2}" y="${cardY}" width="${cardW}" height="${cardH}" rx="20" fill="${featured ? theme.primary : theme.surface}" stroke="${featured ? theme.primary : theme.soft}" stroke-width="2" filter="url(#shadow)"/>
      ${stepBadge(index, x - cardW / 2 + 30, cardY + 30, theme, featured, 18)}
      ${textBlock(step, x, cardY + 76, { width: cardW - 30, fontSize: 21, color: featured ? "#FFFFFF" : theme.text })}
    </g>`;
  }).join("\n");
  return `${axis}${nodes}`;
}

function renderCycle(steps, theme) {
  const count = steps.length;
  const cx = 800;
  const cy = 470;
  const rx = count > 8 ? 390 : 350;
  const ry = count > 8 ? 245 : 225;
  const cardW = count > 8 ? 185 : 220;
  const cardH = count > 8 ? 92 : 108;
  const points = steps.map((_, index) => {
    const angle = -Math.PI / 2 + index * (Math.PI * 2 / count);
    return { x: cx + Math.cos(angle) * rx, y: cy + Math.sin(angle) * ry, angle };
  });
  const arrows = points.map((point, index) => {
    const next = points[(index + 1) % count];
    const midX = (point.x + next.x) / 2;
    const midY = (point.y + next.y) / 2;
    const controlX = cx + (midX - cx) * 1.23;
    const controlY = cy + (midY - cy) * 1.23;
    const splitControl1X = (point.x + controlX) / 2;
    const splitControl1Y = (point.y + controlY) / 2;
    const curveMidX = (point.x + 2 * controlX + next.x) / 4;
    const curveMidY = (point.y + 2 * controlY + next.y) / 4;
    const splitControl2X = (controlX + next.x) / 2;
    const splitControl2Y = (controlY + next.y) / 2;
    return `<path d="M ${point.x} ${point.y} Q ${splitControl1X} ${splitControl1Y} ${curveMidX} ${curveMidY} Q ${splitControl2X} ${splitControl2Y} ${next.x} ${next.y}" class="flow-line" style="marker-mid:url(#arrowhead)"/>`;
  }).join("");
  const nodes = steps.map((step, index) => {
    const { x, y } = points[index];
    return `<g>
      <rect x="${x - cardW / 2}" y="${y - cardH / 2}" width="${cardW}" height="${cardH}" rx="${cardH / 2}" fill="${index === 0 ? theme.primary : theme.surface}" stroke="${index === 0 ? theme.primary : theme.line}" stroke-width="2" filter="url(#shadow)"/>
      ${stepBadge(index, x - cardW / 2 + 28, y, theme, index === 0, 18)}
      ${textBlock(step, x + 13, y, { width: cardW - 62, fontSize: count > 8 ? 17 : 19, color: index === 0 ? "#FFFFFF" : theme.text })}
    </g>`;
  }).join("");
  return `${arrows}<circle cx="${cx}" cy="${cy}" r="105" fill="${theme.soft}"/><circle cx="${cx}" cy="${cy}" r="86" fill="${theme.surface}" stroke="${theme.primary}" stroke-width="3"/><text x="${cx}" y="${cy - 8}" class="hub-title">ESG</text><text x="${cx}" y="${cy + 32}" class="hub-subtitle">持续改进闭环</text>${nodes}`;
}

function renderStaircase(steps, theme) {
  const count = steps.length;
  const cols = Math.min(6, count);
  if (count > 6) return renderCards(steps, theme);
  const cardW = 190;
  const cardH = 112;
  const gapX = (1340 - cardW) / Math.max(1, cols - 1);
  const nodes = steps.map((step, index) => {
    const x = 130 + index * gapX;
    const y = 610 - index * (300 / Math.max(1, count - 1));
    const isLast = index === count - 1;
    const nextY = 610 - (index + 1) * (300 / Math.max(1, count - 1));
    const midX = (x + cardW + x + gapX) / 2;
    const connector = index < count - 1
      ? `<path d="M ${x + cardW} ${y + cardH / 2} H ${midX} V ${nextY + cardH / 2} H ${x + gapX - 14}" class="flow-line arrow-end"/>`
      : "";
    return `${connector}<g>
      <rect x="${x}" y="${y}" width="${cardW}" height="${cardH}" rx="18" fill="${isLast ? theme.primary : theme.surface}" stroke="${isLast ? theme.primary : theme.line}" stroke-width="2" filter="url(#shadow)"/>
      <rect x="${x}" y="${y}" width="10" height="${cardH}" rx="5" fill="${isLast ? theme.accent : theme.secondary}"/>
      ${stepBadge(index, x + 35, y + 31, theme, isLast, 18)}
      ${textBlock(step, x + cardW / 2 + 8, y + 67, { width: cardW - 34, fontSize: 19, color: isLast ? "#FFFFFF" : theme.text })}
    </g>`;
  }).join("");
  return `<path d="M 100 760 L 1500 760" stroke="${theme.soft}" stroke-width="20" stroke-linecap="round"/>${nodes}`;
}

function renderSwimlane(steps, theme) {
  const split = Math.ceil(steps.length / 2);
  const rows = [steps.slice(0, split), steps.slice(split)];
  const laneY = [275, 525];
  const labels = ["前段流程", "后段流程"];
  const content = rows.map((rowSteps, rowIndex) => {
    const count = rowSteps.length;
    const gap = 1170 / Math.max(1, count);
    const direction = rowIndex === 0 ? 1 : -1;
    const items = rowSteps.map((step, localIndex) => {
      const visualIndex = direction === 1 ? localIndex : count - 1 - localIndex;
      const globalIndex = rowIndex === 0 ? localIndex : split + localIndex;
      const x = 300 + visualIndex * gap;
      const y = laneY[rowIndex];
      const nextVisualIndex = direction === 1 ? localIndex + 1 : count - 2 - localIndex;
      const nextX = 300 + nextVisualIndex * gap;
      const arrow = localIndex >= count - 1 ? "" : nextX > x
        ? `<line x1="${x + 205}" y1="${y + 58}" x2="${nextX - 14}" y2="${y + 58}" class="flow-line arrow-end"/>`
        : `<line x1="${x}" y1="${y + 58}" x2="${nextX + 219}" y2="${y + 58}" class="flow-line arrow-end"/>`;
      return `${arrow}<g><rect x="${x}" y="${y}" width="205" height="116" rx="18" fill="${globalIndex === 0 || globalIndex === steps.length - 1 ? theme.primary : theme.surface}" stroke="${theme.line}" stroke-width="2" filter="url(#shadow)"/>${stepBadge(globalIndex, x + 30, y + 30, theme, globalIndex === 0 || globalIndex === steps.length - 1, 17)}${textBlock(step, x + 102, y + 69, { width: 175, fontSize: 19, color: globalIndex === 0 || globalIndex === steps.length - 1 ? "#FFFFFF" : theme.text })}</g>`;
    }).join("");
    return `<rect x="100" y="${laneY[rowIndex] - 30}" width="1400" height="176" rx="26" fill="${rowIndex === 0 ? theme.soft : theme.surface}" fill-opacity="${rowIndex === 0 ? 0.8 : 0.92}" stroke="${theme.soft}"/><rect x="100" y="${laneY[rowIndex] - 30}" width="150" height="176" rx="26" fill="${theme.primary}"/><text x="175" y="${laneY[rowIndex] + 67}" class="lane-label">${labels[rowIndex]}</text>${items}`;
  }).join("");
  return `${content}<path d="M 1420 391 C 1510 410 1510 490 1420 510" class="flow-line arrow-end"/>`;
}

function renderRadial(steps, theme) {
  const count = steps.length;
  const cx = 800;
  const cy = 465;
  const rx = 465;
  const ry = 250;
  const cardW = count > 8 ? 190 : 220;
  const cardH = count > 8 ? 88 : 104;
  const nodes = steps.map((step, index) => {
    const angle = -Math.PI / 2 + index * (Math.PI * 2 / count);
    const x = cx + Math.cos(angle) * rx;
    const y = cy + Math.sin(angle) * ry;
    return `<line x1="${cx + Math.cos(angle) * 112}" y1="${cy + Math.sin(angle) * 88}" x2="${x - Math.cos(angle) * cardW * 0.42}" y2="${y - Math.sin(angle) * cardH * 0.42}" stroke="${theme.line}" stroke-width="3"/><g><rect x="${x - cardW / 2}" y="${y - cardH / 2}" width="${cardW}" height="${cardH}" rx="18" fill="${theme.surface}" stroke="${theme.soft}" stroke-width="2" filter="url(#shadow)"/>${stepBadge(index, x - cardW / 2 + 27, y, theme, false, 17)}${textBlock(step, x + 12, y, { width: cardW - 62, fontSize: count > 8 ? 17 : 19, color: theme.text })}</g>`;
  }).join("");
  return `<circle cx="${cx}" cy="${cy}" r="122" fill="${theme.primary}" filter="url(#shadow)"/><circle cx="${cx}" cy="${cy}" r="98" fill="none" stroke="#FFFFFF" stroke-opacity=".32" stroke-width="2"/><text x="${cx}" y="${cy - 12}" class="hub-title hub-light">ESG</text><text x="${cx}" y="${cy + 30}" class="hub-subtitle hub-light">协同管理机制</text>${nodes}`;
}

function renderCards(steps, theme) {
  const columns = steps.length <= 4 ? steps.length : steps.length <= 8 ? 4 : 6;
  const rows = Math.ceil(steps.length / columns);
  const cardW = columns >= 6 ? 210 : 270;
  const cardH = rows >= 3 ? 132 : 150;
  const gapX = columns >= 6 ? 28 : 52;
  const gapY = rows >= 3 ? 30 : 70;
  const gridW = columns * cardW + (columns - 1) * gapX;
  const gridH = rows * cardH + (rows - 1) * gapY;
  const startX = (WIDTH - gridW) / 2;
  const startY = 215 + Math.max(0, (535 - gridH) / 2);
  const positions = steps.map((_, index) => {
    const row = Math.floor(index / columns);
    const rawColumn = index % columns;
    const rowCount = Math.min(columns, steps.length - row * columns);
    const column = row % 2 === 0 ? rawColumn : rowCount - 1 - rawColumn;
    return { x: startX + column * (cardW + gapX), y: startY + row * (cardH + gapY), row, column };
  });
  const arrows = positions.slice(0, -1).map((from, index) => {
    const to = positions[index + 1];
    if (from.row === to.row) {
      const direction = to.x > from.x ? 1 : -1;
      return `<line x1="${from.x + (direction > 0 ? cardW : 0)}" y1="${from.y + cardH / 2}" x2="${to.x + (direction > 0 ? -15 : cardW + 15)}" y2="${to.y + cardH / 2}" class="flow-line arrow-end"/>`;
    }
    return `<path d="M ${from.x + cardW / 2} ${from.y + cardH} V ${from.y + cardH + gapY / 2} H ${to.x + cardW / 2} V ${to.y - 15}" class="flow-line arrow-end"/>`;
  }).join("");
  const nodes = steps.map((step, index) => {
    const { x, y } = positions[index];
    const featured = index === 0 || index === steps.length - 1;
    return `<g><rect x="${x}" y="${y}" width="${cardW}" height="${cardH}" rx="22" fill="${featured ? theme.primary : theme.surface}" stroke="${featured ? theme.primary : theme.soft}" stroke-width="2" filter="url(#shadow)"/><rect x="${x}" y="${y}" width="${cardW}" height="9" rx="5" fill="${featured ? theme.accent : theme.secondary}"/>${stepBadge(index, x + 34, y + 37, theme, featured, 19)}${textBlock(step, x + cardW / 2, y + cardH / 2 + 17, { width: cardW - 30, fontSize: columns >= 6 ? 19 : 22, color: featured ? "#FFFFFF" : theme.text })}</g>`;
  }).join("");
  return `${arrows}${nodes}`;
}

function renderSvg(request) {
  const steps = request.steps.map(clean);
  const displaySection = request.section.replace(/\s*[（(](?:已完成|未完成|\d+\s*\/\s*\d+)[）)]\s*$/, "");
  const theme = THEMES[request.colorTheme] || THEMES.esg;
  const style = VISUAL_STYLES.has(request.visualStyle) ? request.visualStyle : "timeline";
  const renderers = { timeline: renderTimeline, cycle: renderCycle, staircase: renderStaircase, swimlane: renderSwimlane, radial: renderRadial, cards: renderCards };
  const diagram = renderers[style](steps, theme);
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}" viewBox="0 0 ${WIDTH} ${HEIGHT}">
  <defs>
    <linearGradient id="background" x1="0" y1="0" x2="1" y2="1"><stop stop-color="${theme.bg}"/><stop offset="1" stop-color="#FFFFFF"/></linearGradient>
    <filter id="shadow" x="-20%" y="-30%" width="140%" height="170%"><feDropShadow dx="0" dy="8" stdDeviation="10" flood-color="${theme.primary}" flood-opacity="0.12"/></filter>
    <marker id="arrowhead" markerWidth="12" markerHeight="12" refX="9" refY="4" orient="auto"><path d="M0,0 L0,8 L10,4 z" fill="${theme.secondary}"/></marker>
  </defs>
  <style>
    .title{font:700 46px 'Microsoft YaHei','Noto Sans CJK SC',sans-serif;fill:${theme.text};text-anchor:middle}
    .subtitle{font:400 21px 'Microsoft YaHei','Noto Sans CJK SC',sans-serif;fill:${theme.muted};text-anchor:middle}
    .flow-line{fill:none;stroke:${theme.secondary};stroke-width:4;stroke-linecap:round;stroke-linejoin:round}
    .arrow-end{marker-end:url(#arrowhead)}
    .footer{font:400 17px 'Microsoft YaHei','Noto Sans CJK SC',sans-serif;fill:${theme.muted};text-anchor:middle}
    .hub-title{font:800 42px 'Microsoft YaHei',sans-serif;fill:${theme.primary};text-anchor:middle}.hub-subtitle{font:500 19px 'Microsoft YaHei',sans-serif;fill:${theme.muted};text-anchor:middle}.hub-light{fill:#FFFFFF}
    .lane-label{font:700 22px 'Microsoft YaHei',sans-serif;fill:#FFFFFF;text-anchor:middle;writing-mode:vertical-rl;letter-spacing:4px}
  </style>
  <rect width="${WIDTH}" height="${HEIGHT}" fill="url(#background)"/>
  <path d="M 0 0 H 520 L 445 14 H 0 Z" fill="${theme.primary}"/><path d="M 1080 0 H 1600 V 14 H 1155 Z" fill="${theme.accent}"/>
  <text x="${WIDTH / 2}" y="84" class="title">${escapeXml(request.title)}</text>
  <text x="${WIDTH / 2}" y="124" class="subtitle">${escapeXml(displaySection)} · ESG 管理流程</text>
  <line x1="620" y1="153" x2="980" y2="153" stroke="${theme.accent}" stroke-width="3" stroke-linecap="round"/>
  ${diagram}
  <text x="${WIDTH / 2}" y="862" class="footer">本图为管理流程示意，须结合公司现行制度及实际执行记录复核后使用</text>
</svg>`;
}

async function readRequest(requestArgument = "") {
  const requestPath = path.resolve(ROOT, requestArgument || REQUEST_FILE);
  const request = JSON.parse(await fs.readFile(requestPath, "utf8"));
  request.pageIndex = Number(request.pageIndex);
  request.section = clean(request.section);
  request.disclosureItem = clean(request.disclosureItem);
  request.title = clean(request.title);
  request.steps = Array.isArray(request.steps) ? request.steps.map(clean).filter(Boolean) : [];
  request.visualStyle = clean(request.visualStyle || "timeline");
  request.colorTheme = clean(request.colorTheme || "esg");
  const errors = [];
  if (!Number.isInteger(request.pageIndex) || request.pageIndex < 1) errors.push("pageIndex 必须为正整数");
  if (!request.section) errors.push("缺少 section");
  if (!request.disclosureItem) errors.push("缺少 disclosureItem");
  if (!request.title || request.title.length > 120) errors.push("title 必须为 1–120 字");
  if (request.steps.length < 2 || request.steps.length > 12) errors.push("steps 必须包含 2–12 个步骤");
  if (request.steps.some((step) => step.length > 36)) errors.push("单个步骤不得超过 36 字");
  if (!VISUAL_STYLES.has(request.visualStyle)) errors.push("visualStyle 不受支持");
  if (!THEMES[request.colorTheme]) errors.push("colorTheme 不受支持");
  if (errors.length) throw new Error(`流程图请求无效：${errors.join("；")}`);
  return request;
}

async function renderPng(svg, pngFile) {
  const { chromium } = await import("playwright");
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 1 });
    await capturePng(page, svg, pngFile);
  } finally {
    await browser.close();
  }
}

async function capturePng(page, svg, pngFile) {
  await page.setContent(`<style>html,body{margin:0;width:${WIDTH}px;height:${HEIGHT}px;overflow:hidden}</style>${svg}`, { waitUntil: "load" });
  await page.screenshot({ path: pngFile, type: "png", fullPage: false });
}

async function renderGallery(request) {
  const { chromium } = await import("playwright");
  const galleryDir = path.join(OUTPUT_DIR, "template-gallery");
  await fs.mkdir(galleryDir, { recursive: true });
  const previousFiles = await fs.readdir(galleryDir);
  const disposablePatterns = [/^sample_.*\.(?:png|svg)$/i, /^版式画廊_.*\.html$/i];
  await Promise.all(previousFiles
    .filter((fileName) => disposablePatterns.some((pattern) => pattern.test(fileName)))
    .map((fileName) => fs.unlink(path.join(galleryDir, fileName))));
  const galleryStamp = stamp();
  const browser = await chromium.launch({ headless: true });
  const files = [];
  try {
    const page = await browser.newPage({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 1 });
    for (const visualStyle of VISUAL_STYLES) {
      const sampleRequest = { ...request, visualStyle };
      const baseName = `sample_${visualStyle}_${request.colorTheme}_${galleryStamp}`;
      const svgFile = path.join(galleryDir, `${baseName}.svg`);
      const pngFile = path.join(galleryDir, `${baseName}.png`);
      const svg = renderSvg(sampleRequest);
      await fs.writeFile(svgFile, svg, "utf8");
      await capturePng(page, svg, pngFile);
      files.push({ visualStyle, label: STYLE_LABELS[visualStyle], pngFile, svgFile });
      console.log(`已生成版式样图：${STYLE_LABELS[visualStyle]} → ${pngFile}`);
    }
  } finally {
    await browser.close();
  }
  const cards = files.map((item) => `<article><h2>${escapeXml(item.label)}</h2><img src="${path.basename(item.pngFile)}" alt="${escapeXml(item.label)}"><p>${escapeXml(request.colorTheme)} · PNG / SVG</p></article>`).join("\n");
  const htmlFile = path.join(galleryDir, `版式画廊_${galleryStamp}.html`);
  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>HiESG 流程图版式画廊</title><style>body{margin:0;background:#eef3f6;color:#173a3a;font-family:'Microsoft YaHei',sans-serif}.wrap{max-width:1460px;margin:auto;padding:34px}h1{text-align:center}main{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:24px}article{background:white;border-radius:18px;padding:18px;box-shadow:0 8px 28px #174a7e1a}h2{margin:0 0 12px;font-size:20px}img{display:block;width:100%;border-radius:12px;border:1px solid #dfe9e7}p{color:#71817f}@media(max-width:900px){main{grid-template-columns:1fr}}</style></head><body><div class="wrap"><h1>${escapeXml(request.title)} · 版式画廊</h1><main>${cards}</main></div></body></html>`;
  await fs.writeFile(htmlFile, html, "utf8");
  const galleryManifest = path.join(galleryDir, "latest-gallery.json");
  await fs.writeFile(galleryManifest, `${JSON.stringify({ generatedAt: new Date().toISOString(), title: request.title, colorTheme: request.colorTheme, htmlFile, files }, null, 2)}\n`, "utf8");
  console.log(`版式画廊已完成：${htmlFile}`);
}

async function main() {
  const args = process.argv.slice(2);
  const galleryMode = args.includes("--gallery");
  const requestArgument = args.find((argument) => argument !== "--gallery") || "";
  const request = await readRequest(requestArgument);
  await fs.mkdir(OUTPUT_DIR, { recursive: true });
  if (galleryMode) {
    await renderGallery(request);
    return;
  }
  const id = `flow_p${String(request.pageIndex).padStart(2, "0")}_${safeId(request.visualStyle || request.template || "custom")}_${stamp()}`;
  const svgFile = path.join(OUTPUT_DIR, `${id}.svg`);
  const pngFile = path.join(OUTPUT_DIR, `${id}.png`);
  const svg = renderSvg(request);
  await fs.writeFile(svgFile, svg, "utf8");
  console.log(`已生成可编辑源文件：${svgFile}`);
  await renderPng(svg, pngFile);
  const pngStats = await fs.stat(pngFile);
  console.log(`已生成网站上传图：${pngFile}（${Math.round(pngStats.size / 1024)} KB）`);
  const generatedAt = new Date().toISOString();
  const manifest = {
    version: 1,
    generatedAt,
    pageIndex: request.pageIndex,
    section: request.section,
    disclosureItem: request.disclosureItem,
    title: request.title,
    template: request.template || "自定义",
    visualStyle: request.visualStyle,
    colorTheme: request.colorTheme,
    steps: request.steps,
    pngFile,
    svgFile,
    reviewed: false
  };
  await fs.writeFile(MANIFEST_FILE, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  const plan = {
    version: 1,
    description: "由流程图生成器创建；必须在桌面软件中预览确认后方可上传。",
    operations: [{
      id,
      enabled: false,
      pageIndex: request.pageIndex,
      sectionContains: request.section.replace(/\s*[（(].*?[）)]\s*$/, ""),
      disclosureItemContains: request.disclosureItem,
      type: "flowchart_upload",
      title: request.title,
      file: pngFile,
      reviewStatus: "待审核",
      evidence: "用户在流程图预览界面逐项核对的流程步骤",
      notes: "PNG 用于 HiESG 上传；SVG 为可编辑源文件。默认不覆盖、不追加已有流程图。"
    }]
  };
  await fs.writeFile(PLAN_FILE, `${JSON.stringify(plan, null, 2)}\n`, "utf8");
  console.log(`已生成待审核上传计划：${PLAN_FILE}`);
  console.log("请在软件中预览并确认；当前未连接网站、未上传、未保存。");
}

main().catch((error) => {
  console.error(`错误：${error.message}`);
  process.exitCode = 1;
});
