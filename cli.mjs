#!/usr/bin/env node
// 发音规则编译与听审工具 CLI（Node.js 标准库，无外部依赖）。
//
// 用法：
//   node cli.mjs all [--root .] [--out out]
//   node cli.mjs compile [--root .] [--out out]
//   node cli.mjs compare [--root .] [--out out]
//   node cli.mjs audit [--root .] [--out out] [--why APR-002]
//   node cli.mjs import-shapes <pack.json|pack.txt> [--out out/shapes]
//   node cli.mjs regenerate [--pack data/shapes.next.json] [--root .] [--out out/next-run]
//   node cli.mjs export [--root .] [--out out]

import { resolve, join, basename } from 'node:path';
import { writeFile, mkdir, readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { runPipeline } from './src/pipeline.mjs';
import { loadWorkspace } from './src/workspace.mjs';
import { analyzeWorkspace } from './src/pipeline.mjs';
import { normalizeShapePack, parseProgram } from './src/dsl.mjs';
import { whyLost } from './src/audit.mjs';
import { buildUniverse } from './src/shapes.mjs';
import { buildWordbook } from './src/wordbook.mjs';
import { compileUniverse } from './src/compile.mjs';
import { analyzeEndpoint } from './src/endpoints.mjs';

function parseArgs(argv) {
  const args = { _: [], flags: {} };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) { args.flags[key] = true; }
      else { args.flags[key] = next; i += 1; }
    } else args._.push(a);
  }
  return args;
}

function printHeadline(h) {
  console.log('━━━ 发音规则编译与听审 ━━━');
  console.log(`编译单元 ${h.sentences}：未变化 ${h.unchanged}｜纯标记 ${h.markerOnly}｜认可变体 ${h.approvedVariant}｜需听审 ${h.reaudit}`);
  console.log(`核准：有效 ${h.approvalsValid}｜被新规则取代/失效 ${h.approvalsSuperseded}`);
  console.log(`认可等价候选位置：${h.equivalentCandidateSpans ?? 0}`);
  console.log(`端投递行数：tv=${h.endpointQueued.tv}，review=${h.endpointQueued.review}；人工/阻断：tv=${h.endpointHandoff.tv}，review=${h.endpointHandoff.review}`);
  console.log(`mustDistinguish 合读风险：tv=${h.tvMustDistinguishCollapse}，review=${h.reviewMustDistinguishCollapse}`);
  if (h.nextPackUnits) console.log(`下一套稿型：${h.nextPackUnits} 单元；可投递 tv=${h.nextPackQueued.tv} review=${h.nextPackQueued.review}`);
}

async function cmdAll(args) {
  const root = resolve(args.flags.root ?? process.cwd());
  const out = resolve(args.flags.out ?? join(root, 'out'));
  const { result, outDir } = await runPipeline({ root, out });
  printHeadline(result.headline);
  console.log(`\n报告：${join(outDir, '听审报告.md')}`);
  console.log(`产物目录：${outDir}`);
  return result;
}

async function cmdAudit(args) {
  const root = resolve(args.flags.root ?? process.cwd());
  const out = resolve(args.flags.out ?? join(root, 'out'));
  const { result } = await runPipeline({ root, out });
  if (args.flags.why) {
    const w = whyLost(result.audit, String(args.flags.why));
    if (!w) { console.error(`未找到核准记录 ${args.flags.why}`); process.exitCode = 2; return; }
    console.log(w.text);
  } else {
    for (const e of result.audit.evaluations) {
      console.log(`${e.approvalId}\t${e.status}\t${e.key}\tphones=[${e.phones.join(' ')}]`);
      if (e.causeRules.length) console.log(`  致因: ${e.causeRules.map((c) => `${c.ruleId}(rev${c.revision},${c.origin})`).join('; ')}`);
    }
  }
}

async function cmdImportShapes(args) {
  const packPath = args._[0];
  if (!packPath) { console.error('用法：node cli.mjs import-shapes <pack.json|program.txt>'); process.exitCode = 2; return; }
  const abs = resolve(packPath);
  const text = await readFile(abs, 'utf8');
  let pack;
  if (abs.endsWith('.json')) {
    pack = normalizeShapePack(JSON.parse(text), basename(abs));
  } else {
    const dsl = parseProgram(text);
    pack = { packId: basename(abs), description: '从 DSL 文本导入的稿型', slotCandidates: {}, shapes: dsl.shapes };
  }
  const outDir = resolve(args.flags.out ?? join(process.cwd(), 'out', 'shapes'));
  await mkdir(outDir, { recursive: true });
  const outFile = join(outDir, `imported-${pack.packId.replace(/[^\w.-]/g, '_')}.json`);
  await writeFile(outFile, JSON.stringify(pack, null, 2), 'utf8');
  console.log(`已导入稿型包 ${pack.packId}：${pack.shapes.map((s) => s.name).join(', ')}`);
  console.log(`候选槽位：${Object.keys(pack.slotCandidates).join(', ') || '（DSL 包未携带候选集，枚举前需补 slotCandidates）'}`);
  console.log(`归一化结果：${outFile}`);
}

async function cmdRegenerate(args) {
  const root = resolve(args.flags.root ?? process.cwd());
  const packPath = args.flags.pack ? resolve(args.flags.pack) : join(root, 'data', 'shapes.next.json');
  const out = resolve(args.flags.out ?? join(root, 'out', 'next-run'));
  const ws = await loadWorkspace({ root, nextPackPath: packPath });
  const result = await analyzeWorkspace(ws);
  // 仅写出导入包对应的各端输入
  const np = result.nextPackResult;
  if (!np) throw new Error('稿型包未能载入');
  await mkdir(out, { recursive: true });
  for (const epId of ['tv', 'review']) {
    const plan = np.plans[epId];
    const lines = plan.routes.filter((r) => r.deliverable).map((r) => `${r.id}\t[${r.lane}]\t${r.phoneLine}`);
    await writeFile(join(out, `${epId}.phon.txt`), `${lines.join('\n')}\n`, 'utf8');
    await writeFile(join(out, `${epId}.plan.json`), JSON.stringify(plan, null, 2), 'utf8');
    console.log(`[${epId}] 队列 ${plan.counts.queued}/${plan.counts.total}；听审 ${plan.counts.audition}；人工 ${plan.counts.human}；阻断 ${plan.counts.blocked}；合读风险 ${plan.collapseFindings.length}`);
  }
  console.log(`各端播报输入已重新生成：${out}`);
}

async function cmdApprove(args) {
  const f = args.flags;
  if (!f.shape || !f.phones) {
    console.error('用法：node cli.mjs approve --shape <稿型> --site <站点> [--place <词>] [--quoteTone <语气>] --phones qing1,wan1 [--endpoints tv,review] [--ledger data/approval-ledger.json] [--note ...]');
    process.exitCode = 2;
    return;
  }
  const root = resolve(f.root ?? process.cwd());
  const ledgerPath = resolve(f.ledger ?? join(root, 'data', 'approval-ledger.json'));
  let ledger;
  try {
    ledger = JSON.parse(await readFile(ledgerPath, 'utf8'));
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
    ledger = { ledger: 'desk-approval-ledger', version: 1, records: [] };
  }
  const phones = String(f.phones).split(/[,\s]+/).filter(Boolean);
  const record = {
    id: f.id ?? `APR-NEW-${Date.now().toString(36).toUpperCase()}`,
    source: 'editor-approve-cli',
    shape: f.shape,
    site: f.site ?? null,
    place: f.place ?? null,
    quoteTone: f.quoteTone ?? null,
    speaker: f.speaker ?? null,
    revision: Number(f.revision ?? 1),
    phones,
    checkedEndpoints: f.endpoints ? String(f.endpoints).split(',').map((s) => s.trim()).filter(Boolean) : null,
    context: { recordedAt: new Date().toISOString(), note: f.note ?? '编辑听审后登记，仅覆盖实际检查的语境与读音' },
  };
  ledger.records = ledger.records ?? [];
  ledger.records.push(record);
  await mkdir(join(ledgerPath, '..'), { recursive: true });
  await writeFile(ledgerPath, `${JSON.stringify(ledger, null, 2)}\n`, 'utf8');
  console.log(`已登记核准 ${record.id}：${record.shape}/${record.site ?? '-'}${record.place ? `/${record.place}` : ''} ${phones.join(' ')}`);
  console.log(`台账：${ledgerPath}`);
  console.log('重新运行 node cli.mjs all 即可让该核准参与钉选与导出；其它新结果不会随之自动放行。');
}

async function cmdExport(args) {
  const root = resolve(args.flags.root ?? process.cwd());
  const out = resolve(args.flags.out ?? join(root, 'out'));
  const { result } = await runPipeline({ root, out });
  const seg = result.exportSegments.filter((s) => s.exported);
  console.log(`已导出独立核定片段 ${seg.length} 条：${join(out, 'export', 'verified-segments.json')}`);
  for (const s of seg) console.log(`  ${s.approvalId} @${s.endpoint} [${s.approvalStatus}] -> ${s.phoneLine}`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const cmd = args._[0] ?? 'all';
  args._ = args._.slice(1);
  switch (cmd) {
    case 'all':
    case 'run':
    case 'compile':
    case 'compare':
      await cmdAll(args);
      if (cmd === 'compare') {
        const root = resolve(args.flags.root ?? process.cwd());
        const out = resolve(args.flags.out ?? join(root, 'out'));
        const { readFile: rf } = await import('node:fs/promises');
        const cmp = JSON.parse(await rf(join(out, 'compare.json'), 'utf8'));
        console.log('\n版本比较：', JSON.stringify(cmp.summary, null, 2));
      }
      break;
    case 'audit': await cmdAudit(args); break;
    case 'import-shapes': await cmdImportShapes(args); break;
    case 'regenerate': await cmdRegenerate(args); break;
    case 'approve': await cmdApprove(args); break;
    case 'export': await cmdExport(args); break;
    case 'help':
    case '--help':
    case '-h':
      console.log(`发音规则编译与听审工具

命令：
  all                 全流程并写入 out/
  compile             编译并生成各端输入（等同 all 输出）
  compare             打印 rev1/rev2 比较摘要
  audit [--why ID]    核准台账核对；--why 打印某条核准的致因规则链
  approve ...         登记一条只覆盖已检语境/读音的核准（追加到台账 JSON）
  import-shapes F     导入 JSON/DSL 下一套稿型并归一化
  regenerate [--pack F]  用指定稿型包重新生成各端输入
  export              导出已独立核定片段
  help                显示本帮助`);
      break;
    default:
      console.error(`未知命令：${cmd}（运行 node cli.mjs help 查看用法）`);
      process.exitCode = 2;
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
