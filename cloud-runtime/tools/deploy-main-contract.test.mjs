import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const file = fileURLToPath(new URL('./deploy-main.sh', import.meta.url));
const source = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
const check = source.match(/node <<'NODE'\n([\s\S]*?)\nNODE/)[1];
const env = { PATH: process.env.PATH, ESG_MODEL_API_URL: 'http://127.0.0.1:9/chat/completions', ESG_MODEL_API_KEY: 'never-print-this-secret', ESG_MODEL_NAME: 'analysis-model', ESG_MODEL_PROTOCOL: 'chat', ESG_DRAFT_API_KEY: 'never-print-this-secret', ESG_DRAFT_MODEL: 'draft-model' };

test('deployment shell syntax and safety gates', () => {
  const bashVersion = spawnSync('bash', ['--version'], { encoding: 'utf8' });
  if (process.platform !== 'win32' || (bashVersion.status === 0 && /GNU bash/i.test(bashVersion.stdout || ''))) {
    assert.equal(spawnSync('bash', ['-n', file]).status, 0);
  }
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

test('confirmed billing profile needs no guessed scalar rates and rejects mismatched routes', () => {
  const profile = { ...env, ESG_MODEL_NAME: 'gpt-5.6-sol', ESG_MODEL_API_URL: 'https://relay.example/v1/responses', ESG_MODEL_PROTOCOL: 'responses', ESG_BILLING_PROFILE: 'relay-sol-deepseek-flash-v1', ESG_DRAFT_MODEL: 'deepseek-v4-flash', ESG_DRAFT_API_URL: 'https://api.deepseek.com/chat/completions' };
  const result = spawnSync(process.execPath, [], { input: check, env: profile, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stdout + result.stderr, /never-print-this-secret/);
  const wrong = spawnSync(process.execPath, [], { input: check, env: { ...profile, ESG_DRAFT_API_URL: 'https://relay.example/chat/completions' }, encoding: 'utf8' });
  assert.notEqual(wrong.status, 0);
  assert.match(wrong.stderr, /official DeepSeek/);
  assert.ok(source.indexOf('set_env_value ESG_BILLING_PROFILE') > source.indexOf('git_as_user merge --ff-only'));
});
