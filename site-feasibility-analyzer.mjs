#!/usr/bin/env node

import fs from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import readline from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const ROOT = path.dirname(fileURLToPath(import.meta.url));

function parseArgs(argv) {
  const result = {};
  for (let index = 2; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith("--")) continue;
    const key = token.slice(2).replace(/-([a-z])/g, (_, char) => char.toUpperCase());
    const next = argv[index + 1];
    if (!next || next.startsWith("--")) result[key] = true;
    else {
      result[key] = next;
      index += 1;
    }
  }
  return result;
}

function decodeRepeatedly(value) {
  let decoded = String(value || "").trim();
  for (let count = 0; count < 3; count += 1) {
    try {
      const next = decodeURIComponent(decoded);
      if (next === decoded) break;
      decoded = next;
    } catch {
      break;
    }
  }
  return decoded;
}

function validUrl(value) {
  let candidate = String(value || "").trim();
  if (/^(service|redirect_uri|redirectUrl|returnUrl|target|url)=/i.test(candidate)) {
    candidate = candidate.slice(candidate.indexOf("=") + 1);
  }
  candidate = decodeRepeatedly(candidate);
  if (candidate.startsWith("//")) candidate = `https:${candidate}`;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(candidate) && /^[\w.-]+\.[a-z]{2,}(?:[/:?#]|$)/i.test(candidate)) {
    candidate = `https://${candidate}`;
  }
  const url = new URL(candidate);
  if (!["http:", "https:"].includes(url.protocol)) throw new Error("只支持 http/https 网站地址。");
  return url;
}

function safeLocation(value) {
  try {
    const url = new URL(value);
    return `${url.origin}${url.pathname}`;
  } catch {
    return String(value || "");
  }
}

function extractIntendedTarget(url) {
  const keys = ["service", "redirect_uri", "redirectUrl", "returnUrl", "target", "url"];
  for (const key of keys) {
    const raw = url.searchParams.get(key);
    if (!raw) continue;
    try {
      return validUrl(raw);
    } catch {
      // Continue checking the other common redirect parameters.
    }
  }
  return null;
}

async function waitForUserDecision(message) {
  console.log(`[WAIT_LOGIN] ${message}`);
  console.log("[ACTION] 请在弹出的浏览器里完成登录，然后点击右侧“已登录，继续分析”；也可点击“分析当前页”。");
  const terminal = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answer = await terminal.question("[INPUT] 等待软件按钮操作……\n");
  terminal.close();
  return answer.trim().toLowerCase();
}

async function collectDetails(page) {
  return page.evaluate(() => {
    const visible = (element) => Boolean(element.offsetWidth || element.offsetHeight || element.getClientRects().length);
    const text = (document.body?.innerText || "").slice(0, 20000);
    const buttons = [...document.querySelectorAll('button,input[type="button"],input[type="submit"],[role="button"]')]
      .filter(visible).map((item) => (item.innerText || item.value || item.getAttribute("aria-label") || "").trim()).filter(Boolean);
    const inputs = [...document.querySelectorAll("input,textarea,select,[contenteditable=true]")].filter(visible);
    const iframeOrigins = [...document.querySelectorAll("iframe")].map((frame) => {
      try { return new URL(frame.src, location.href).origin; } catch { return "unknown"; }
    });
    return {
      title: document.title,
      forms: document.forms.length,
      inputs: inputs.length,
      textareas: document.querySelectorAll("textarea").length,
      contentEditable: document.querySelectorAll("[contenteditable=true]").length,
      tables: document.querySelectorAll("table").length,
      buttons: buttons.length,
      buttonSamples: buttons.slice(0, 25),
      fileUploads: document.querySelectorAll('input[type="file"]').length,
      passwordFields: document.querySelectorAll('input[type="password"]').length,
      iframes: iframeOrigins.length,
      crossOriginIframes: iframeOrigins.filter((origin) => origin !== location.origin).length,
      captcha: /验证码|captcha|recaptcha|hcaptcha/i.test(text + document.documentElement.innerHTML.slice(0, 50000)),
      loginIndicators: /登录|登陆|sign\s*in|log\s*in/i.test(text),
      saveIndicators: /保存|暂存|save/i.test(buttons.join(" ")),
      submitIndicators: /提交|发布|submit|publish/i.test(buttons.join(" ")),
      spa: Boolean(window.__VUE__ || window.__REACT_DEVTOOLS_GLOBAL_HOOK__ || document.querySelector("[data-reactroot],#__next,[ng-version]")),
      bodyTextLength: text.length
    };
  });
}

function isAuthenticationPage(details, currentUrl) {
  let authPath = false;
  try {
    const url = new URL(currentUrl);
    authPath = /(?:^|[\/_-])(login|signin|sso|oauth|auth|cas)(?:[\/_-]|$)/i.test(`${url.hostname}${url.pathname}`);
  } catch {
    authPath = false;
  }
  return Boolean(
    details.passwordFields
    || authPath
    || (details.loginIndicators && details.forms > 0 && details.inputs > 0 && !details.saveIndicators)
  );
}

const args = parseArgs(process.argv);
const target = validUrl(args.url || "");
const intendedTarget = extractIntendedTarget(target);
const output = path.resolve(ROOT, args.output || "site-feasibility.json");
const profileDir = path.resolve(ROOT, args.profileDir || ".site-analysis-profile");

console.log("[PHASE 1/4] 正在启动独立分析浏览器……");
if (intendedTarget) {
  console.log(`[REDIRECT] 检测到统一认证跳转，认证后的目标是 ${safeLocation(intendedTarget.href)}`);
}

const context = await chromium.launchPersistentContext(profileDir, {
  headless: Boolean(args.headless),
  viewport: null,
  args: ["--start-maximized", "--hide-crash-restore-bubble", "--disable-session-crashed-bubble"]
});
context.setDefaultTimeout(45000);

try {
  const page = context.pages()[0] || await context.newPage();
  console.log(`[PHASE 2/4] 正在打开 ${target.hostname} 并等待页面载入……`);
  let response = null;
  try {
    response = await page.goto(target.href, { waitUntil: "domcontentloaded", timeout: 45000 });
  } catch (error) {
    if (page.url() === "about:blank") throw error;
    console.log(`[WARNING] 页面载入等待超时，仍将分析当前已显示内容：${error.message}`);
  }
  await page.waitForTimeout(2000);

  const initialLocation = safeLocation(page.url());
  if (initialLocation !== safeLocation(target.href)) {
    console.log(`[REDIRECT] 页面已跳转到 ${initialLocation}`);
  }

  let details = await collectDetails(page);
  const initialAuthenticationPage = isAuthenticationPage(details, page.url());
  let userDecision = "not-required";
  if (args.interactive && initialAuthenticationPage) {
    userDecision = await waitForUserDecision("检测到登录或统一身份认证页面，分析器已暂停，不会重复扫描。");
    console.log("[PHASE 3/4] 已收到操作，正在读取当前浏览器页面……");
    await page.waitForLoadState("domcontentloaded", { timeout: 15000 }).catch(() => {});
    await page.waitForTimeout(1500);
    details = await collectDetails(page);
  } else if (initialAuthenticationPage) {
    console.log("[PHASE 3/4] 当前是登录页；非交互模式将只评估认证页面本身……");
  } else {
    console.log("[PHASE 3/4] 未发现必须人工处理的登录页，正在采集页面控件……");
  }

  const finalUrl = page.url();
  const finalAuthenticationPage = isAuthenticationPage(details, finalUrl);
  const knownHiESG = [target.hostname, new URL(finalUrl).hostname].some((host) => host.endsWith("hiesg.com"));
  let score = 82;
  const blockers = [];
  const advantages = [];
  if (details.bodyTextLength < 50) { score -= 25; blockers.push("页面正文很少，可能尚未加载完成或受访问限制"); }
  if (details.captcha) { score -= 30; blockers.push("检测到验证码，需要人工完成身份验证"); }
  if (details.crossOriginIframes) { score -= 18; blockers.push("存在跨域 iframe，内部控件可能需要单独适配"); }
  if (finalAuthenticationPage) { score -= 25; blockers.push("当前仍停留在登录/统一认证页，尚未读取目标业务页面"); }
  else if (initialAuthenticationPage) { advantages.push("登录后的会话可在独立浏览器配置中复用，后续通常无需重复登录"); }
  if (details.inputs || details.contentEditable) advantages.push("检测到可编辑控件，可进行字段级自动化评估");
  if (details.saveIndicators) advantages.push("检测到保存/暂存入口，可设计保存后回读校验");
  if (details.tables) advantages.push("检测到表格结构，可提取或按结构填充");
  if (knownHiESG) { score = Math.max(score, finalAuthenticationPage ? 55 : 92); advantages.push("已有 HiESG 专用适配器和断点保存机制"); }
  score = Math.max(0, Math.min(100, score));
  const level = score >= 75 ? "高" : score >= 45 ? "中" : "低";
  const authenticationState = finalAuthenticationPage
    ? "仍在登录页"
    : initialAuthenticationPage
      ? "已进入登录后页面"
      : "未检测到登录拦截";
  const nextSteps = finalAuthenticationPage
    ? ["在分析浏览器中完成登录后重新扫描", "确认输入的是完整网址，而不是被截断的跳转参数"]
    : knownHiESG
      ? ["先执行只读扫描和小范围预演", "通过专用适配器填写并在保存后回读验证"]
      : ["建立页面字段与业务数据的映射", "先做单页只读预演", "再开发该网站专用填写、保存与回读适配器"];
  const result = {
    generatedAt: new Date().toISOString(),
    requestedUrl: target.href,
    intendedTargetUrl: intendedTarget?.href || null,
    finalUrl,
    httpStatus: response?.status() || null,
    title: details.title,
    authentication: {
      detectedInitially: initialAuthenticationPage,
      state: authenticationState,
      userDecision
    },
    feasibility: { score, level },
    capabilities: {
      readAndScan: details.bodyTextLength > 50 && !finalAuthenticationPage,
      structuredExtraction: Boolean((details.tables || details.forms || details.inputs) && !finalAuthenticationPage),
      fieldFilling: finalAuthenticationPage
        ? "尚未进入业务页面，暂无法判断"
        : knownHiESG
          ? "已支持"
          : details.inputs
            ? "可行，但需要为该网站开发适配器"
            : "当前页面未发现可编辑控件",
      saveAndVerify: finalAuthenticationPage
        ? "尚未进入业务页面，暂无法判断"
        : knownHiESG
          ? "已支持"
          : details.saveIndicators
            ? "可能可行，需要适配和测试"
            : "未检测到明确保存入口",
      automaticSubmit: "默认禁用，必须由用户单独授权"
    },
    pageSignals: details,
    advantages,
    blockers,
    nextSteps,
    recommendation: finalAuthenticationPage
      ? "当前只分析到了认证页。请完成登录后重新扫描，或直接输入登录后的业务页面地址。"
      : knownHiESG
        ? "可直接使用现有专用流程；首次仍建议先扫描和小范围试填。"
        : "建议先完成只读字段映射和一页预演，再开发该网站专用适配器；不要直接复用 HiESG 写入选择器。"
  };
  console.log("[PHASE 4/4] 正在生成可行性结论……");
  await fs.writeFile(output, `${JSON.stringify(result, null, 2)}\n`, "utf8");
  console.log(`[RESULT] 网站可行性：${level}（${score}/100）；登录状态：${authenticationState}`);
  console.log(`[RESULT] 详细结果：${output}`);
  console.log(`[RESULT] ${result.recommendation}`);
} finally {
  await context.close();
}
