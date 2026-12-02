import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CLI = join(ROOT, 'cli.mjs');

function run(args) {
  return spawnSync(process.execPath, [CLI, ...args], { cwd: ROOT, encoding: 'utf8' });
}

test('cli all 全流程退出 0 并写出报告与端输入', async () => {
  const out = await mkdtemp(join(tmpdir(), 'pron-cli-'));
  try {
    const r = run(['all', '--root', ROOT, '--out', out]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /编译单元 11/);
    assert.match(r.stdout, /review=4/);
    const md = await readFile(join(out, '听审报告.md'), 'utf8');
    assert.ok(md.includes('APR-002'));
    assert.ok(md.includes('必须听出区别'));
    assert.ok((await readFile(join(out, 'endpoints', 'review.plan.json'), 'utf8')).includes('must-distinguish-collapse'));
  } finally {
    await rm(out, { recursive: true, force: true });
  }
});

test('cli audit --why 给出致因规则链', async () => {
  const out = await mkdtemp(join(tmpdir(), 'pron-audit-'));
  try {
    const r = run(['audit', '--why', 'APR-002', '--root', ROOT, '--out', out]);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(r.stdout.includes('candidate-rev2-north-station'));
    assert.ok(r.stdout.includes('superseded-by-new-rule'));
  } finally {
    await rm(out, { recursive: true, force: true });
  }
});

test('cli import-shapes 归一化下一套稿型', async () => {
  const out = await mkdtemp(join(tmpdir(), 'pron-import-'));
  try {
    const r = run(['import-shapes', join(ROOT, 'data', 'shapes.next.json'), '--out', out]);
    assert.equal(r.status, 0, r.stderr);
    const files = await import('node:fs/promises').then((fs) => fs.readdir(out));
    assert.ok(files.some((f) => f.startsWith('imported-shapes-next')));
  } finally {
    await rm(out, { recursive: true, force: true });
  }
});

test('cli help 列出命令', () => {
  const r = run(['help']);
  assert.equal(r.status, 0);
  assert.ok(r.stdout.includes('import-shapes'));
  assert.ok(r.stdout.includes('regenerate'));
  assert.ok(r.stdout.includes('approve'));
});

test('cli approve 向台账追加只覆盖指定语境的核准', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'pron-approve-'));
  try {
    const ledger = join(dir, 'ledger.json');
    const r = run([
      'approve', '--shape', 'echo', '--site', 'north', '--place', '青湾',
      '--quoteTone', '确认', '--speaker', 'N1',
      '--phones', 'qing1,wan1', '--endpoints', 'tv,review',
      '--ledger', ledger, '--id', 'APR-TEST-1',
    ]);
    assert.equal(r.status, 0, r.stderr);
    const saved = JSON.parse(await readFile(ledger, 'utf8'));
    assert.equal(saved.records.length, 1);
    assert.equal(saved.records[0].id, 'APR-TEST-1');
    assert.deepEqual(saved.records[0].phones, ['qing1', 'wan1']);
    assert.deepEqual(saved.records[0].checkedEndpoints, ['tv', 'review']);
    assert.equal(saved.records[0].shape, 'echo');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
