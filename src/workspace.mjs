// 工作区装载：先用 bundle.mjs 的 SHA-256 清单校验交换资料，
// 再读入值班台本地资料（栏目策略、核准台账、下一套稿型）。
// 所有路径都可注入，便于测试与传入另一份同结构目录。

import { readFile } from 'node:fs/promises';
import { join, isAbsolute } from 'node:path';
import { readBundle } from '../bundle.mjs';
import { parseProgram, normalizeShapePack } from './dsl.mjs';

async function readJsonIfExists(path) {
  try {
    const buf = await readFile(path);
    return JSON.parse(buf.toString('utf8'));
  } catch (err) {
    if (err?.code === 'ENOENT') return null;
    throw err;
  }
}

export async function loadWorkspace(options = {}) {
  const root = options.root ?? process.cwd();
  const fixtureDir = options.fixtureDir ?? (isAbsolute(root) ? join(root, 'fixtures') : join(root, 'fixtures'));

  const bundle = await readBundle(fixtureDir);
  const programText = bundle.source.toString('utf8');
  const dsl = parseProgram(programText);

  const dataDir = options.dataDir ?? join(root, 'data');
  const deskPolicy = await readJsonIfExists(options.policyPath ?? join(dataDir, 'desk-policy.json'));
  const ledgerFile = await readJsonIfExists(options.ledgerPath ?? join(dataDir, 'approval-ledger.json'));
  const nextPackJson = await readJsonIfExists(options.nextPackPath ?? join(dataDir, 'shapes.next.json'));

  const nextPack = nextPackJson ? normalizeShapePack(nextPackJson, nextPackJson.packId ?? 'shapes.next.json') : null;

  // 核准记录 = 交换场景里的演练核准记录 + 值班台台账（带来源）。
  const scenarioApprovals = (bundle.data.approved ?? []).map((a, i) => ({
    ...a,
    id: a.id ?? `APR-FIXTURE-${String(i + 1).padStart(3, '0')}`,
    source: 'fixtures/scenario.json#approved',
  }));
  const ledgerRecords = ledgerFile?.records ?? [];
  const approvals = [...scenarioApprovals, ...ledgerRecords];

  return {
    root,
    fixtureDir,
    bundle,
    scenario: bundle.data,
    programText,
    dsl,
    deskPolicy,
    ledgerFile,
    nextPack,
    approvals,
    protectedWords: deskPolicy?.protectedWords ?? ['不是'],
  };
}
