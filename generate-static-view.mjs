#!/usr/bin/env node
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = path.join(ROOT, "outputs");
await fs.mkdir(OUT_DIR, { recursive: true });

const cardData = JSON.parse(await fs.readFile(path.join(ROOT, "hiesg-card-templates.json"), "utf8"));
const cards = cardData.cards;

const PAGE_TO_HIERARCHY = [
  { page: 2,  L1: "报告编制说明",       L2: "公司信息",           color: "#5b8def" },
  { page: 3,  L1: "议题重要性评估",     L2: "双重重要性分析",       color: "#ff9800" },
  { page: 4,  L1: "议题重要性评估",     L2: "尽职调查",            color: "#ff9800" },
  { page: 5,  L1: "议题重要性评估",     L2: "利益相关方沟通",       color: "#ff9800" },
  { page: 6,  L1: "议题重要性评估",     L2: "议题重要性分析结论",   color: "#ff9800" },
  { page: 7,  L1: "公司ESG治理安排",    L2: "ESG治理架构",          color: "#e91e63" },
  { page: 8,  L1: "环境维度议题",       L2: "环境合规管理",         color: "#2196f3" },
  { page: 9,  L1: "环境维度议题",       L2: "能源利用",            color: "#2196f3" },
  { page: 10, L1: "环境维度议题",       L2: "水资源利用",          color: "#2196f3" },
  { page: 11, L1: "环境维度议题",       L2: "污染物排放",          color: "#2196f3" },
  { page: 12, L1: "环境维度议题",       L2: "废弃物处理",          color: "#2196f3" },
  { page: 13, L1: "环境维度议题",       L2: "应对气候变化",        color: "#2196f3" },
  { page: 14, L1: "环境维度议题",       L2: "循环经济",           color: "#2196f3" },
  { page: 15, L1: "环境维度议题",       L2: "生态系统和生物多样性保护", color: "#2196f3" },
  { page: 16, L1: "社会维度议题",       L2: "员工雇佣与权益",      color: "#9c27b0" },
  { page: 17, L1: "社会维度议题",       L2: "职业健康与安全",      color: "#9c27b0" },
  { page: 18, L1: "社会维度议题",       L2: "员工培训与发展",      color: "#9c27b0" },
  { page: 19, L1: "社会维度议题",       L2: "创新驱动",           color: "#9c27b0" },
  { page: 20, L1: "社会维度议题",       L2: "科技伦理",           color: "#9c27b0" },
  { page: 21, L1: "社会维度议题",       L2: "产品和服务安全",     color: "#9c27b0" },
  { page: 22, L1: "社会维度议题",       L2: "数据安全与客户隐私", color: "#9c27b0" },
  { page: 23, L1: "社会维度议题",       L2: "供应链安全",         color: "#9c27b0" },
  { page: 24, L1: "社会维度议题",       L2: "平等对待中小企业",   color: "#9c27b0" },
  { page: 25, L1: "社会维度议题",       L2: "乡村振兴",           color: "#9c27b0" },
  { page: 26, L1: "社会维度议题",       L2: "社会贡献",           color: "#9c27b0" },
  { page: 27, L1: "可持续发展治理",     L2: "反商业贿赂及反贪污", color: "#795548" },
  { page: 28, L1: "可持续发展治理",     L2: "反不正当竞争",       color: "#795548" },
  { page: 29, L1: "ESG数据表和附注",    L2: "ESG数据表",          color: "#607d8b" },
];

const PAGE_MAP = {};
for (const h of PAGE_TO_HIERARCHY) {
  PAGE_MAP[h.page] = h;
}

const ALL_ITEMS = [];
let idx = 0;
for (const h of PAGE_TO_HIERARCHY) {
  const pageCards = cards.filter(c => c.pageIndex === h.page);
  for (const card of pageCards) {
    ALL_ITEMS.push({
      id: idx.toString(),
      pageIndex: card.pageIndex,
      item: card.item,
      guidance: card.guidance,
      templates: card.templates || [],
      L1: h.L1,
      L2: h.L2,
      color: h.color,
    });
    idx++;
  }
}

function esc(s) {
  if (!s) return "";
  return String(s)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

const HIERARCHY = {};
for (const it of ALL_ITEMS) {
  if (!HIERARCHY[it.L1]) HIERARCHY[it.L1] = {};
  if (!HIERARCHY[it.L1][it.L2]) HIERARCHY[it.L1][it.L2] = [];
  HIERARCHY[it.L1][it.L2].push(it);
}

function buildSidebarHTML() {
  let html = "";
  const l1Keys = Object.keys(HIERARCHY);
  for (let l1i = 0; l1i < l1Keys.length; l1i++) {
    const l1 = l1Keys[l1i];
    const l1GroupKey = `l1_${l1i}`;
    html += `<li class="nav-l1">`;
    html += `<span class="nav-l1-header" data-group="${l1GroupKey}"><span class="nav-arrow">▶</span><span class="nav-l1-label">${esc(l1)}</span></span>`;
    html += `<ul class="nav-l1-body" id="${l1GroupKey}">`;
    const l2Keys = Object.keys(HIERARCHY[l1]);
    for (let l2i = 0; l2i < l2Keys.length; l2i++) {
      const l2 = l2Keys[l2i];
      const l2GroupKey = `l2_${l1i}_${l2i}`;
      const items = HIERARCHY[l1][l2];
      html += `<li class="nav-l2">`;
      html += `<span class="nav-l2-header" data-group="${l2GroupKey}"><span class="nav-l2-arrow">▶</span><span class="nav-l2-label">${esc(l2)}</span><span class="nav-l2-count">${items.length}</span></span>`;
      html += `<ul class="nav-l2-body" id="${l2GroupKey}">`;
      for (const it of items) {
        const shortItem = it.item.length > 22 ? it.item.slice(0, 22) + "…" : it.item;
        html += `<li class="nav-item" data-id="${it.id}"><span>P${it.pageIndex} ${esc(shortItem)}</span></li>`;
      }
      html += `</ul></li>`;
    }
    html += `</ul></li>`;
  }
  return html;
}

function buildAllPagesHTML() {
  let html = "";
  for (const it of ALL_ITEMS) {
    html += `<div class="page" data-id="${it.id}">`;
    html += `<div class="page-breadcrumb"><span class="crumb">${esc(it.L1)}</span> <span class="crumb-sep">/</span> <span class="crumb">${esc(it.L2)}</span> <span class="crumb-sep">/</span> <span class="crumb current">P${it.pageIndex}</span></div>`;
    html += `<div class="page-title-area"><span class="page-title-badge" style="background:${it.color || '#1a73e8'}"></span><h1 class="page-title">${esc(it.item)}</h1></div>`;

    html += `<div class="panel"><div class="panel-header"><span>填报指引</span></div>`;
    html += `<div class="panel-body"><div class="guidance-text">${esc(it.guidance)}</div></div></div>`;

    const hasTemplates = it.templates && it.templates.some(t => t.text || (t.tables && t.tables.some(tb => tb.headers && tb.headers.length)));
    if (hasTemplates) {
      html += `<div class="panel"><div class="panel-header collapsible" data-target="tmpl_${it.id}"><span>参考模板 / 优秀案例</span><span class="panel-toggle">▲</span></div>`;
      html += `<div class="panel-body collapsible-body" id="tmpl_${it.id}">`;
      for (const tmpl of it.templates) {
        const src = tmpl.source || "";
        let cls = "tmpl-note";
        if (src.includes("上年填报")) cls = "tmpl-prev";
        else if (src.includes("表格模板")) cls = "tmpl-table";
        else if (src.includes("优秀案例")) cls = "tmpl-case";
        html += `<div class="tmpl-item ${cls}"><div class="tmpl-source">${esc(src)}</div>`;
        if (tmpl.note) html += `<div class="tmpl-note-text">${esc(tmpl.note)}</div>`;
        if (tmpl.text) html += `<div class="tmpl-text">${esc(tmpl.text)}</div>`;
        if (tmpl.tables && tmpl.tables.length > 0) {
          for (const tbl of tmpl.tables) {
            if (tbl.headers && tbl.headers.length > 0 && tbl.rows && tbl.rows.length > 0) {
              html += `<table class="tmpl-table-html"><thead><tr>${tbl.headers.map(h => `<th>${esc(h)}</th>`).join("")}</tr></thead><tbody>${tbl.rows.map(r => `<tr>${r.map(c => `<td>${esc(c)}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
            }
          }
        }
        html += `</div>`;
      }
      html += `</div></div>`;
    }

    html += `<div class="panel answer-panel"><div class="panel-header"><span>填报内容</span><span class="answer-stats" data-id="${it.id}">0 字</span></div>`;
    html += `<div class="panel-body"><textarea class="answer-area" data-id="${it.id}" placeholder="在此输入填报内容，Ctrl+Enter 换行..."></textarea></div></div>`;
    html += `</div>`;
  }
  return html;
}

const sidebarHTML = buildSidebarHTML();
const pagesHTML = buildAllPagesHTML();
const total = ALL_ITEMS.length;

const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>ESG报告填报模板</title>
<style>
*,*::before,*::after{margin:0;padding:0;box-sizing:border-box}
html,body{font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei","Segoe UI",sans-serif;background:#f0f2f5;color:#1a1a1a;font-size:14px;line-height:1.6;overflow:hidden;height:100vh}
.top-bar{position:fixed;top:0;left:0;right:0;z-index:100;background:#fff;border-bottom:1px solid #e8e8e8;padding:0 24px;height:52px;display:flex;align-items:center;justify-content:space-between;box-shadow:0 1px 4px rgba(0,0,0,.06)}
.top-bar-left{display:flex;align-items:center;gap:16px}
.top-bar-logo{font-weight:700;font-size:16px;color:#1a73e8}
.company-name-input{padding:5px 10px;border:1px solid #d9d9d9;border-radius:4px;font-size:13px;width:240px;outline:none;transition:border .2s}
.company-name-input:focus{border-color:#1a73e8}
.company-name-label{font-size:12px;color:#888}
.top-bar-right{display:flex;align-items:center;gap:8px}
.btn{padding:6px 12px;border:1px solid #d9d9d9;border-radius:4px;background:#fff;font-size:12px;cursor:pointer;transition:all .15s;color:#555}
.btn:hover{border-color:#1a73e8;color:#1a73e8}
.btn-primary{background:#1a73e8;color:#fff;border-color:#1a73e8}
.btn-primary:hover{background:#1557b0}
.progress-bar-wrap{width:120px;height:4px;background:#e8e8e8;border-radius:2px;overflow:hidden}
.progress-bar-fill{height:100%;background:#1a73e8;transition:width .3s}
.progress-info{padding:4px 10px;background:#f5f7fa;border-radius:4px;font-size:12px;color:#888}
.progress-info b{color:#1a73e8}
.stat{padding:4px 10px;background:#f5f7fa;border-radius:4px;font-size:12px;color:#888}
.stat b{color:#1a73e8;font-weight:600}
.layout{display:flex;height:calc(100vh - 52px);margin-top:52px}
.sidebar{width:280px;min-width:280px;background:#fff;border-right:1px solid #e8e8e8;overflow-y:auto;padding:10px 0;flex-shrink:0}
.nav-tree{list-style:none}
.nav-l1{margin-bottom:2px}
.nav-l1-header{display:flex;align-items:center;gap:4px;padding:8px 16px;font-size:13px;font-weight:600;cursor:pointer;transition:background .15s;user-select:none}
.nav-l1-header:hover{background:#f0f5ff}
.nav-l1-label{flex:1}
.nav-arrow{display:inline-block;width:10px;transition:transform .2s;font-size:9px}
.nav-arrow.open{transform:rotate(90deg)}
.nav-l1-body{list-style:none;display:none}
.nav-l1-body.show{display:block}
.nav-l2{margin-bottom:1px}
.nav-l2-header{display:flex;align-items:center;gap:4px;padding:6px 16px 6px 28px;font-size:12px;font-weight:500;cursor:pointer;transition:background .15s;color:#444;user-select:none}
.nav-l2-header:hover{background:#f5f8ff;color:#1a73e8}
.nav-l2-arrow{display:inline-block;width:8px;transition:transform .2s;font-size:8px}
.nav-l2-arrow.open{transform:rotate(90deg)}
.nav-l2-label{flex:1}
.nav-l2-count{font-size:11px;color:#aaa;margin-left:6px;font-weight:400}
.nav-l2-body{list-style:none;display:none}
.nav-l2-body.show{display:block}
.nav-item{padding:6px 16px 6px 44px;font-size:12px;color:#555;cursor:pointer;transition:all .15s;border-left:3px solid transparent}
.nav-item:hover{background:#f5f8ff;color:#1a73e8}
.nav-item.active{background:#e6f7ff;color:#1a73e8;font-weight:500;border-left-color:#1a73e8}
.main{flex:1;overflow-y:auto;padding:24px 40px 30px}
.page{display:none}
.page.active{display:block;animation:fadeIn .2s ease}
@keyframes fadeIn{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
.page-breadcrumb{font-size:12px;color:#888;margin-bottom:14px;padding-bottom:10px;border-bottom:1px solid #f0f0f0}
.page-breadcrumb .crumb-sep{margin:0 4px}
.page-breadcrumb .crumb.current{color:#1a73e8;font-weight:600}
.page-title-area{margin-bottom:20px}
.page-title-badge{display:inline-block;width:6px;height:20px;border-radius:3px;margin-right:10px;vertical-align:middle}
.page-title{font-size:18px;font-weight:600;display:inline-block}
.panel{background:#fff;border:1px solid #e8e8e8;border-radius:8px;margin-bottom:14px;overflow:hidden}
.panel-header{display:flex;align-items:center;gap:8px;padding:12px 18px;background:#fafbfc;border-bottom:1px solid #f5f5f5;font-size:13px;font-weight:600;color:#333;cursor:pointer;user-select:none}
.panel-header .panel-toggle{margin-left:auto;font-size:10px;color:#bbb}
.panel-body{padding:16px 18px}
.panel-body.collapsible-body{display:none}
.panel-body.collapsible-body.show{display:block}
.guidance-text{font-size:13px;color:#444;line-height:1.85}
.tmpl-item{margin:8px 0;padding:10px 14px;border-radius:4px;border-left:3px solid}
.tmpl-note{background:#fafafa;border-left-color:#ccc}
.tmpl-prev{background:#fffbe6;border-left-color:#faad14}
.tmpl-table{background:#e6f7ff;border-left-color:#1890ff}
.tmpl-case{background:#f6ffed;border-left-color:#52c41a}
.tmpl-source{font-size:11px;font-weight:600;margin-bottom:4px}
.tmpl-case .tmpl-source{color:#389e0d}
.tmpl-table .tmpl-source{color:#096dd9}
.tmpl-prev .tmpl-source{color:#d48806}
.tmpl-note-text{font-size:12px;color:#999;font-style:italic}
.tmpl-text{font-size:13px;color:#444;line-height:1.8}
.tmpl-table-html{margin-top:6px;width:100%;border-collapse:collapse;font-size:12px}
.tmpl-table-html th,.tmpl-table-html td{border:1px solid #d9d9d9;padding:5px 9px;text-align:left}
.tmpl-table-html th{background:#f5f5f5;font-weight:600}
.answer-area{width:100%;min-height:160px;padding:12px 14px;border:1px solid #e8e8e8;border-radius:6px;font-size:14px;line-height:1.9;resize:vertical;font-family:inherit;outline:none;transition:all .2s;background:#fafbfc}
.answer-area:focus{border-color:#1a73e8;background:#fff;box-shadow:0 0 0 3px rgba(26,115,232,.1)}
.answer-area::placeholder{color:#bbb}
.page-nav{display:flex;align-items:center;justify-content:space-between;padding:16px 20px;background:#fff;border:1px solid #e8e8e8;border-radius:8px;margin-top:8px}
.page-nav-btn{padding:8px 18px;border:1px solid #d9d9d9;border-radius:6px;background:#fff;font-size:13px;cursor:pointer;transition:all .15s;color:#555;display:flex;align-items:center;gap:6px}
.page-nav-btn:hover{border-color:#1a73e8;color:#1a73e8;background:#f0f5ff}
.page-nav-btn.disabled{opacity:.4;cursor:not-allowed}
.page-nav-btn.next{background:#1a73e8;color:#fff;border-color:#1a73e8}
.page-nav-btn.next:hover{background:#1557b0}
.page-nav-info{text-align:center;font-size:12px;color:#888}
.page-nav-info b{color:#1a73e8;font-weight:600;font-size:14px}
.toast{position:fixed;bottom:24px;right:24px;padding:10px 20px;background:#1a73e8;color:#fff;border-radius:6px;font-size:13px;z-index:200;opacity:0;transform:translateY(10px);transition:all .3s;pointer-events:none}
.toast.show{opacity:1;transform:translateY(0)}
::-webkit-scrollbar{width:6px;height:6px}
::-webkit-scrollbar-thumb{background:#d9d9d9;border-radius:3px}
::-webkit-scrollbar-thumb:hover{background:#bbb}
</style>
</head>
<body>
<div class="top-bar">
  <div class="top-bar-left">
    <span class="top-bar-logo">ESG 报告填报</span>
    <span class="company-name-label">公司：</span>
    <input type="text" class="company-name-input" id="companyName" placeholder="请输入公司名称">
    <div class="progress-bar-wrap"><div class="progress-bar-fill" id="progressBar" style="width:0%"></div></div>
    <span class="progress-info" id="progressInfo"><b>0</b>/${total}</span>
  </div>
  <div class="top-bar-right">
    <span class="stat">当前 <b id="currentPageNum">1</b>/${total}</span>
    <button class="btn" id="btnExport">导出</button>
    <button class="btn" id="btnImport">导入</button>
    <button class="btn btn-primary" id="btnClearAll">清空</button>
    <input type="file" id="importInput" accept=".json" style="display:none">
  </div>
</div>
<div class="layout">
  <aside class="sidebar">
    <ul class="nav-tree" id="navTree">
      ${sidebarHTML}
    </ul>
  </aside>
  <main class="main" id="mainArea">
    ${pagesHTML}
    <div class="page-nav">
      <button class="page-nav-btn prev" id="btnPrev"><span>◀</span> 上一页</button>
      <div class="page-nav-info"><span id="navInfo"><b>1</b> / ${total}</span></div>
      <button class="page-nav-btn next" id="btnNext">下一页 <span>▶</span></button>
    </div>
  </main>
</div>
<div class="toast" id="toast"></div>

<script>
const STORAGE_KEY = 'esg_filing_data_v1';
let currentIdx = 0;
const total = ${total};

const pages = document.querySelectorAll('.page');
const navItems = document.querySelectorAll('.nav-item');
const toastEl = document.getElementById('toast');

function showToast(msg){
  toastEl.textContent = msg;
  toastEl.classList.add('show');
  clearTimeout(toastEl._t);
  toastEl._t = setTimeout(function(){toastEl.classList.remove('show')}, 2500);
}

function loadAnswers(){
  try{ var raw = localStorage.getItem(STORAGE_KEY); return raw ? JSON.parse(raw) : {}; }catch(e){return {}}
}
function saveAnswers(){
  var data = {};
  document.querySelectorAll('.answer-area').forEach(function(ta){
    if(ta.value.trim()) data[ta.dataset.id] = ta.value;
  });
  try{ localStorage.setItem(STORAGE_KEY, JSON.stringify(data)); }catch(e){}
}

function updateProgress(){
  var saved = loadAnswers();
  var filled = Object.keys(saved).filter(function(k){return saved[k].trim()}).length;
  document.getElementById('progressBar').style.width = (filled/total*100)+'%';
  document.getElementById('progressInfo').innerHTML = '<b>'+filled+'</b>/'+total;
}

function showPage(idx){
  if(idx < 0 || idx >= total) return;
  currentIdx = idx;
  pages.forEach(function(p){p.classList.remove('active')});
  navItems.forEach(function(n){n.classList.remove('active')});
  var activePage = document.querySelector('.page[data-id="'+idx+'"]');
  if(activePage){
    activePage.classList.add('active');
    document.getElementById('mainArea').scrollTop = 0;
  }
  var activeNav = document.querySelector('.nav-item[data-id="'+idx+'"]');
  if(activeNav){
    activeNav.classList.add('active');
    activeNav.scrollIntoView({behavior:'smooth', block:'nearest'});
    var l2Body = activeNav.closest('.nav-l2-body');
    if(l2Body){
      l2Body.classList.add('show');
      var l2Arrow = l2Body.previousElementSibling.querySelector('.nav-l2-arrow');
      if(l2Arrow) l2Arrow.classList.add('open');
      var l1Body = l2Body.closest('.nav-l1-body');
      if(l1Body){
        l1Body.classList.add('show');
        var l1Arrow = l1Body.previousElementSibling.querySelector('.nav-arrow');
        if(l1Arrow) l1Arrow.classList.add('open');
      }
    }
  }
  document.getElementById('currentPageNum').textContent = idx+1;
  document.getElementById('navInfo').innerHTML = '<b>'+(idx+1)+'</b> / '+total;
  document.getElementById('btnPrev').classList.toggle('disabled', idx === 0);
  document.getElementById('btnNext').classList.toggle('disabled', idx === total-1);
}

(function(){
  var saved = loadAnswers();
  Object.keys(saved).forEach(function(k){
    var ta = document.querySelector('[data-id="'+k+'"]');
    if(ta && ta.tagName === 'TEXTAREA'){
      ta.value = saved[k];
      var stats = document.querySelector('.answer-stats[data-id="'+k+'"]');
      if(stats) stats.textContent = ta.value.length + ' 字';
    }
  });
  updateProgress();
})();

document.querySelectorAll('.answer-area').forEach(function(ta){
  ta.addEventListener('input', function(){
    var stats = document.querySelector('.answer-stats[data-id="'+this.dataset.id+'"]');
    if(stats) stats.textContent = this.value.length + ' 字';
    saveAnswers();
    updateProgress();
  });
  ta.addEventListener('keydown', function(e){
    if(e.ctrlKey && e.key === 'Enter'){
      e.preventDefault();
      this.value += '\\n';
      var stats = document.querySelector('.answer-stats[data-id="'+this.dataset.id+'"]');
      if(stats) stats.textContent = this.value.length + ' 字';
      saveAnswers();
    }
  });
});

document.querySelectorAll('.panel-header.collapsible').forEach(function(h){
  h.addEventListener('click', function(){
    var body = document.getElementById(this.dataset.target);
    if(body){
      body.classList.toggle('show');
      this.querySelector('.panel-toggle').textContent = body.classList.contains('show') ? '▼' : '▲';
    }
  });
});

document.querySelectorAll('.nav-l1-header').forEach(function(h){
  h.addEventListener('click', function(){
    var arrow = this.querySelector('.nav-arrow');
    var body = this.nextElementSibling;
    arrow.classList.toggle('open');
    body.classList.toggle('show');
  });
});

document.querySelectorAll('.nav-l2-header').forEach(function(h){
  h.addEventListener('click', function(){
    var arrow = this.querySelector('.nav-l2-arrow');
    var body = this.nextElementSibling;
    arrow.classList.toggle('open');
    body.classList.toggle('show');
  });
});

document.querySelectorAll('.nav-item').forEach(function(item){
  item.addEventListener('click', function(){ showPage(parseInt(this.dataset.id)); });
});

document.getElementById('btnPrev').addEventListener('click', function(){ if(currentIdx>0) showPage(currentIdx-1); });
document.getElementById('btnNext').addEventListener('click', function(){ if(currentIdx<total-1) showPage(currentIdx+1); });

document.addEventListener('keydown', function(e){
  if(e.target.tagName === 'TEXTAREA' || e.target.tagName === 'INPUT') return;
  if(e.key === 'ArrowLeft' || e.key === 'ArrowUp'){ e.preventDefault(); if(currentIdx>0) showPage(currentIdx-1); }
  if(e.key === 'ArrowRight' || e.key === 'ArrowDown'){ e.preventDefault(); if(currentIdx<total-1) showPage(currentIdx+1); }
});

document.getElementById('btnExport').addEventListener('click', function(){
  var saved = loadAnswers();
  var companyName = document.getElementById('companyName').value;
  var filled = Object.keys(saved).filter(function(k){return saved[k].trim()}).length;
  var meta = { companyName: companyName, exportedAt: new Date().toISOString(), total: total, filled: filled };
  var blob = new Blob([JSON.stringify({meta: meta, answers: saved}, null, 2)], {type:'application/json'});
  var a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = (companyName || 'ESG填报') + '_' + new Date().toISOString().slice(0,10) + '.json';
  a.click();
  showToast('已导出 '+filled+' 项内容');
});

document.getElementById('btnImport').addEventListener('click', function(){ document.getElementById('importInput').click(); });
document.getElementById('importInput').addEventListener('change', function(e){
  var file = e.target.files[0];
  if(!file) return;
  var reader = new FileReader();
  reader.onload = function(ev){
    try{
      var data = JSON.parse(ev.target.result);
      var saved = loadAnswers();
      Object.assign(saved, data.answers || {});
      localStorage.setItem(STORAGE_KEY, JSON.stringify(saved));
      Object.keys(data.answers||{}).forEach(function(k){
        var ta = document.querySelector('[data-id="'+k+'"]');
        if(ta){
          ta.value = data.answers[k];
          var stats = document.querySelector('.answer-stats[data-id="'+k+'"]');
          if(stats) stats.textContent = ta.value.length + ' 字';
        }
      });
      updateProgress();
      showToast('已导入 '+(data.answers||{}).length+' 项内容');
    }catch(err){showToast('导入失败')}
  };
  reader.readAsText(file);
  e.target.value = '';
});

document.getElementById('btnClearAll').addEventListener('click', function(){
  if(confirm('确认清空全部填报内容？')){
    document.querySelectorAll('.answer-area').forEach(function(ta){
      ta.value = '';
      var stats = document.querySelector('.answer-stats[data-id="'+ta.dataset.id+'"]');
      if(stats) stats.textContent = '0 字';
    });
    localStorage.removeItem(STORAGE_KEY);
    updateProgress();
    showToast('已清空全部内容');
  }
});

document.getElementById('companyName').addEventListener('input', function(){
  localStorage.setItem('esg_company_name', this.value);
});
(function(){
  var saved = localStorage.getItem('esg_company_name');
  if(saved) document.getElementById('companyName').value = saved;
})();

showPage(0);
</script>
</body>
</html>`;

await fs.writeFile(path.join(OUT_DIR, "esg-report-static-view.html"), html, "utf8");
const size = (await fs.stat(path.join(OUT_DIR, "esg-report-static-view.html"))).size;
console.log(`[OK] 静态页面已生成: ${path.join(OUT_DIR, "esg-report-static-view.html")}`);
console.log(`[INFO] ${total} 个披露项 (每页一个), 7个维度, ${(size/1024).toFixed(0)} KB`);
