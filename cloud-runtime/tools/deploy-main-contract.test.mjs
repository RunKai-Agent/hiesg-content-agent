import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const file = fileURLToPath(new URL('./deploy-main.sh', import.meta.url));
const source = fs.readFileSync(file, 'utf8');
const check = source.match(/node <<'NODE'\n([\s\S]*?)\nNODE/)[1];
const env = { PATH: process.env.PATH, ESG_MODEL_API_URL: 'http://127.0.0.1:9/chat/completions', ESG_MODEL_API_KEY: 'never-print-this-secret', ESG_MODEL_NAME: 'analysis-model', ESG_MODEL_PROTOCOL: 'chat', ESG_DRAFT_API_KEY: 'never-print-this-secret', ESG_DRAFT_MODEL: 'draft-model' };

test('deployment shell syntax and safety gates', () => {
  assert.equal(spawnSync('bash', ['-n', file]).status, 0);
  assert.match(source, /flock -n/);
  assert.match(source, /github_hiesg_deploy/);
  assert.match(source, /trap rollback ERR/);
  assert.match(source, /x\.version===process\.argv\[1\]/);
  assert.doesNotMatch(source, /git reset|git clean|DROP TABLE|TRUNCATE|npm run migrate/);
  assert.ok(source.indexOf("rates('ESG_DRAFT'") < source.indexOf('git_as_user merge --ff-only'));
});

test('missing independent pricing stops before deployment without exposing keys', () => {
  const result = spawnSync(process.execPath, [], { input: check, env, encoding: 'utf8' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /ESG_DRAFT_INPUT_PRICE_PER_TOKEN/);
  assert.doesNotMatch(result.stdout + result.stderr, /never-print-this-secret/);
});

test('valid prices and shared-model deployments pass without model requests', () => {
  const configured = spawnSync(process.execPath, [], { input: check, env: { ...env, ESG_DRAFT_INPUT_PRICE_PER_TOKEN: '0.01', ESG_DRAFT_OUTPUT_PRICE_PER_TOKEN: '0.02' }, encoding: 'utf8' });
  assert.equal(configured.status, 0, configured.stderr);
  const shared = spawnSync(process.execPath, [], { input: check, env: { ...env, ESG_DRAFT_MODEL: 'analysis-model' }, encoding: 'utf8' });
  assert.equal(shared.status, 0, shared.stderr);
});
