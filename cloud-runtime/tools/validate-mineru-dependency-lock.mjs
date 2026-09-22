#!/usr/bin/env node

// Offline dependency-lock plan and verifier for the MinerU parser worker.
// It never installs packages, reaches a package index, calls MinerU, uploads
// documents, or changes the production service.  Hashes are accepted only when
// they are computed from an artifact supplied by the operator.
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const MINERU_DEPENDENCY_LOCK_VERSION = "mineru-dependency-lock-v1";

export const MINERU_PACKAGE_SPECS = Object.freeze([
  Object.freeze({ name: "pypdf", purpose: "oversized PDF page counting and splitting", required_when: "PDF exceeds 200 pages or 200 MB", direct: true }),
  Object.freeze({ name: "python-docx", purpose: "DOCX fallback inspection", required_when: "local evidence fallback explicitly enabled", direct: true }),
  Object.freeze({ name: "openpyxl", purpose: "XLSX fallback inspection", required_when: "local evidence fallback explicitly enabled", direct: true }),
  Object.freeze({ name: "lxml", purpose: "python-docx runtime dependency", required_when: "python-docx is installed", direct: false }),
  Object.freeze({ name: "et-xmlfile", purpose: "openpyxl runtime dependency", required_when: "openpyxl is installed", direct: false }),
]);

const text = value => value === null || value === undefined ? "" : String(value).trim();
const normalizeName = value => text(value).toLowerCase().replaceAll("_", "-").replaceAll(/\s+/gu, "");
const exists = async file => Boolean(await fs.stat(file).catch(() => null));

export function buildDependencyLockManifest(options = {}) {
  return {
    schema_version: MINERU_DEPENDENCY_LOCK_VERSION,
    generated_at: options.generatedAt || new Date().toISOString(),
    read_only: true,
    status: "not_ready",
    installable: false,
    hash_policy: {
      no_hash_fabrication: true,
      hash_source: "sha256 computed from the exact local wheel/sdist artifact before installation",
      approved_index_and_python_platform_must_be_recorded: true,
      lock_must_be_reviewed_before_pip_execution: true,
    },
    runtime: {
      python: ">=3.8,<3.14",
      target_python: "3.12",
      target_architecture: "record at lock generation time",
      parser_venv: "/opt/hiesg/parser-venv",
    },
    packages: MINERU_PACKAGE_SPECS.map(spec => ({
      ...spec,
      version: null,
      sha256: [],
      artifact_filename: null,
      license_review_status: "required_before_commercial_use",
    })),
    install_command: "python -m pip install --require-hashes -r requirements-mineru-cloud.lock",
    generation_note: "This manifest intentionally contains no version or hash. Populate only from reviewed artifacts; do not replace null/[] by guessed values.",
  };
}

export async function hashFile(file) {
  const buffer = await fs.readFile(file);
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

function parseRequirementLine(line, lineNumber) {
  const trimmed = text(line);
  if (!trimmed || trimmed.startsWith("#")) return null;
  if (trimmed.startsWith("-") || /^(?:https?|git\+|file:)/iu.test(trimmed)) {
    return { error: `line ${lineNumber}: direct URL/options are not allowed; use reviewed wheel/sdist hashes` };
  }
  const tokens = trimmed.split(/\s+/u);
  const spec = tokens.shift();
  const match = /^([A-Za-z0-9_.-]+)==([^\s]+)$/u.exec(spec || "");
  if (!match) return { error: `line ${lineNumber}: package must use exact == version` };
  const name = normalizeName(match[1]);
  const version = match[2];
  if (/[<>]|PIN_REQUIRED|GENERATE_FROM_ARTIFACT/iu.test(trimmed)) return { error: `line ${lineNumber}: placeholder version/hash is not allowed` };
  const hashes = [];
  for (const token of tokens) {
    const hash = /^--hash=sha256:([a-f0-9]{64})$/iu.exec(token);
    if (!hash) return { error: `line ${lineNumber}: every option after version must be a 64-hex sha256 hash` };
    hashes.push(hash[1].toLowerCase());
  }
  if (!hashes.length) return { error: `line ${lineNumber}: at least one sha256 hash is required` };
  return { name, version, hashes, lineNumber };
}

async function artifactFiles(artifactDir) {
  if (!artifactDir) return [];
  const entries = await fs.readdir(artifactDir, { withFileTypes: true });
  return entries.filter(entry => entry.isFile() && /\.(?:whl|tar\.gz|zip)$/iu.test(entry.name)).map(entry => path.join(artifactDir, entry.name));
}

async function verifyArtifacts(packages, artifactDir, errors) {
  if (!artifactDir) return 0;
  if (!(await exists(artifactDir))) {
    errors.push(`artifact directory not found: ${artifactDir}`);
    return 0;
  }
  const files = await artifactFiles(artifactDir);
  let verified = 0;
  for (const pkg of packages) {
    const candidates = files.filter(file => {
      const name = path.basename(file).toLowerCase().replaceAll("_", "-");
      return name.startsWith(`${pkg.name}-`);
    });
    if (!candidates.length) {
      errors.push(`${pkg.name}: no wheel/sdist artifact found in ${artifactDir}`);
      continue;
    }
    const observed = new Set();
    for (const file of candidates) observed.add(await hashFile(file));
    if (!pkg.hashes.some(hash => observed.has(hash))) errors.push(`${pkg.name}: hash mismatch between lock and supplied artifact`);
    else verified += 1;
  }
  return verified;
}

export async function validateDependencyLockText(lockText, options = {}) {
  const required = (options.requiredPackageNames || MINERU_PACKAGE_SPECS.map(spec => spec.name)).map(normalizeName);
  const allowed = new Set(required);
  const errors = [];
  const packages = [];
  const seen = new Set();
  const lines = String(lockText || "").split(/\r?\n/u);
  for (let index = 0; index < lines.length; index += 1) {
    const parsed = parseRequirementLine(lines[index], index + 1);
    if (!parsed) continue;
    if (parsed.error) {
      errors.push(parsed.error);
      continue;
    }
    if (!allowed.has(parsed.name)) errors.push(`line ${parsed.lineNumber}: package ${parsed.name} is not in the reviewed dependency plan`);
    if (seen.has(parsed.name)) errors.push(`line ${parsed.lineNumber}: duplicate package ${parsed.name}`);
    seen.add(parsed.name);
    packages.push(parsed);
  }
  for (const name of required) if (!seen.has(name)) errors.push(`required package missing: ${name}`);
  let artifactsVerified = 0;
  if (!errors.length && options.artifactDir) artifactsVerified = await verifyArtifacts(packages, path.resolve(options.artifactDir), errors);
  if (!errors.length && !options.artifactDir) errors.push("artifact directory is required to verify lock hashes; no installation is authorized");
  return {
    schema_version: MINERU_DEPENDENCY_LOCK_VERSION,
    status: errors.length ? "invalid" : "ready",
    ok: errors.length === 0,
    installable: errors.length === 0,
    packages,
    artifacts_verified: artifactsVerified,
    errors,
    read_only: true,
  };
}

export async function writeDependencyLockManifest(outputPath, options = {}) {
  const manifest = buildDependencyLockManifest(options);
  await fs.writeFile(path.resolve(outputPath), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  return manifest;
}

function parseArgs(argv) {
  const args = [...argv];
  let manifestPath = null;
  let lockPath = null;
  let artifactDir = null;
  let jsonPath = null;
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === "--manifest") manifestPath = args[++index];
    else if (args[index] === "--lock") lockPath = args[++index];
    else if (args[index] === "--artifacts-dir") artifactDir = args[++index];
    else if (args[index] === "--json") jsonPath = args[++index];
  }
  return { manifestPath, lockPath, artifactDir, jsonPath };
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const { manifestPath, lockPath, artifactDir, jsonPath } = parseArgs(process.argv.slice(2));
  const run = async () => {
    const manifest = buildDependencyLockManifest();
    if (manifestPath) await writeDependencyLockManifest(manifestPath);
    if (!lockPath) {
      const output = { mode: "plan_only", manifest_status: manifest.status, installable: false, read_only: true, message: "No lock file was validated; no installation was attempted." };
      if (jsonPath) await fs.writeFile(path.resolve(jsonPath), `${JSON.stringify(output, null, 2)}\n`, "utf8");
      console.log(JSON.stringify(output, null, 2));
      return;
    }
    const result = await validateDependencyLockText(await fs.readFile(lockPath, "utf8"), { artifactDir });
    if (jsonPath) await fs.writeFile(path.resolve(jsonPath), `${JSON.stringify(result, null, 2)}\n`, "utf8");
    console.log(JSON.stringify(result, null, 2));
    if (!result.ok) process.exitCode = 1;
  };
  run().catch(error => {
    console.error(`[FAIL] MinerU dependency lock: ${error.message}`);
    process.exitCode = 2;
  });
}
