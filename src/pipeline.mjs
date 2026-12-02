// 端到端流水线：装载资料 -> 构词表 -> 枚举句集 -> 两版编译 -> 版本比较
// -> 核准核对 -> 各端适配/约束/路由 -> 下一套稿型重生成 -> 核定片段导出 -> 写产物。

import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { loadWorkspace } from './workspace.mjs';
import { buildWordbook } from './wordbook.mjs';
import { buildUniverse, approvalKey } from './shapes.mjs';
import { compileUniverse } from './compile.mjs';
import { compareUniverses } from './compare.mjs';
import { evaluateApprovals, whyLost } from './audit.mjs';
import { analyzeEndpoint, findSafeAlternative } from './endpoints.mjs';
import { buildMarkdownReport } from './report.mjs';

const ENDPOINT_IDS = ['tv', 'review'];
const LANE_LABEL = {
  deliver: '直读可交付',
  adapted: '认可替换后可交付',
  verified: '独立核定片段导出',
  alternative: '合格候选替代路线',
  audition: '待听审（差异未决）',
  human: '移交人工读',
  blocked: '禁止自动生成（误听风险）',
};
const DELIVERABLE_LANES = new Set(['deliver', 'adapted', 'verified', 'alternative']);

function pinsForEndpoint(approvals, endpointId) {
  const pins = new Map();
  for (const a of approvals) {
    const scope = a.checkedEndpoints ?? a.endpoints ?? null;
    if (Array.isArray(scope) && scope.length && !scope.includes(endpointId)) continue;
    pins.set(approvalKey(a), a);
  }
  return pins;
}

function routePlan(compiled, analysis, endpoint, wordbook, compareById) {
  const renderById = new Map(analysis.renders.map((r) => [r.sentenceId, r]));
  const routes = [];
  for (const c of compiled.sentences) {
    const render = renderById.get(c.id);
    const row = compareById?.get(c.id) ?? null;
    let lane;
    let alternative = null;
    let phoneLine = render.phoneLine;
    let effectiveRender = render;
    const routeNote = [];

    const hasAudibleConflict = c.conflicts.some((cf) => cf.type === 'audible-difference');
    const compareReaudit = row?.bucket === 'reaudit';
    const notesFor = (r) => r.adaptations.map((a) =>
      `${a.from}→${a.to}（${a.path}${a.policyApproved ? '，栏目认可等价' : '，未获认可'}）`);

    if (c.status === 'unresolved') {
      lane = 'human';
      routeNote.push('存在无任何适用规则的读音段');
    } else if (render.blocking.length === 0) {
      if ((hasAudibleConflict || compareReaudit) && !c.pinApplied) {
        lane = 'audition';
        routeNote.push(hasAudibleConflict
          ? '同位置存在听得出区别的候选，需编辑听审裁定'
          : `词表升级比较判定为「${row?.worstClassLabel ?? '需重新听审'}」，新产物在听审前不自动排播`);
        routeNote.push(...notesFor(render));
      } else if (c.pinApplied) {
        lane = 'verified';
        routeNote.push(`按核准记录 ${c.pinApplied.approvalId} 的已核读音选定`);
        routeNote.push(...notesFor(render));
      } else if (render.adaptations.length > 0) {
        lane = 'adapted';
        routeNote.push(...notesFor(render));
      } else {
        lane = 'deliver';
      }
    } else {
      const alt = findSafeAlternative(c, endpoint, wordbook.equivalenceGroups);
      if (alt) {
        lane = 'alternative';
        alternative = {
          viaSpanId: alt.spanId,
          candidateId: alt.candidate.candidateId,
          ruleId: alt.candidate.ruleId,
          matchType: alt.candidate.matchType,
          phones: alt.candidate.phones,
          phoneLine: alt.render.phoneLine,
        };
        phoneLine = alt.render.phoneLine;
        effectiveRender = alt.render;
        routeNote.push(`主选读法在 ${endpoint.id} 受阻，改用封闭候选中的合格路线（规则 ${alt.candidate.ruleId}）`);
        routeNote.push(...notesFor(alt.render));
      } else {
        // 逐句判定：该句自身的渲染发现里若有未认可替换（批次合读分析见 batchFindings），
        // 归 blocked；仅停顿/音素能力缺口归 human。
        const collapseHit = render.findings.some((f) => f.code === 'unapproved-substitution');
        lane = collapseHit ? 'blocked' : 'human';
        routeNote.push(collapseHit
          ? '替换会造成必须区分的地名合读或使用未认可替换，禁止自动生成，编辑须查看误听词与受影响端'
          : '端能力无法表示且无合格替代路线，移交人工读');
      }
    }

    routes.push({
      id: c.id,
      kind: c.kind,
      shapeName: c.shapeName,
      anchorSite: c.anchorSite,
      assignments: c.assignments,
      text: c.text,
      lane,
      laneLabel: LANE_LABEL[lane],
      deliverable: DELIVERABLE_LANES.has(lane),
      auditPending: (c.conflicts.length > 0 || compareReaudit) && lane !== 'verified',
      changeBucket: row?.bucket ?? null,
      worstClass: row?.worstClass ?? null,
      phoneLine,
      primaryPhoneLine: render.phoneLine,
      previewLine: render.previewLine,
      adaptations: effectiveRender.adaptations,
      findings: render.findings,
      conflicts: c.conflicts,
      status: c.status,
      pinApplied: c.pinApplied,
      alternative,
      routeNote,
    });
  }
  return routes;
}

function buildEndpointPlans(compiled, wordbook, compareRows, protectedWords = ['不是']) {
  const compareById = new Map(compareRows.map((r) => [r.id, r]));
  const plans = {};
  for (const epId of ENDPOINT_IDS) {
    const profile = { id: epId, ...wordbook.endpoints[epId] };
    const analysis = analyzeEndpoint(compiled.sentences, profile, wordbook, protectedWords);
    const routes = routePlan(compiled, analysis, profile, wordbook, compareById);
    plans[epId] = {
      endpointId: epId,
      profile: {
        id: epId,
        phones: profile.phones,
        pause: Boolean(profile.pause),
        substitutions: profile.substitutions ?? [],
      },
      routes,
      batchFindings: analysis.findings,
      collapseFindings: analysis.collapseFindings,
      protectedFindings: analysis.protectedFindings,
      pauseFindings: analysis.pauseFindings,
      counts: {
        total: routes.length,
        queued: routes.filter((r) => r.deliverable).length,
        deliver: routes.filter((r) => r.lane === 'deliver').length,
        adapted: routes.filter((r) => r.lane === 'adapted').length,
        verified: routes.filter((r) => r.lane === 'verified').length,
        alternative: routes.filter((r) => r.lane === 'alternative').length,
        audition: routes.filter((r) => r.lane === 'audition').length,
        human: routes.filter((r) => r.lane === 'human').length,
        blocked: routes.filter((r) => r.lane === 'blocked').length,
      },
    };
  }
  return plans;
}

export async function analyzeWorkspace(ws) {
  const wordbook = buildWordbook(ws);

  // 当前稿型（program.txt 中的 shape 行 + scenario 候选集）
  const universe = buildUniverse(wordbook);
  const compiledRev1 = compileUniverse(universe, wordbook, 'rev1');
  const compiledRev2Raw = compileUniverse(universe, wordbook, 'rev2');
  const comparison = compareUniverses(compiledRev1, compiledRev2Raw, wordbook);
  const audit = evaluateApprovals(ws.approvals, compiledRev2Raw, compiledRev1, wordbook);

  // 完全等价候选（栏目认可同音变体）观察：与可听差异并列呈现。
  const equivalenceObservations = [];
  for (const s of compiledRev2Raw.sentences) {
    for (const ev of s.events) {
      if (ev.kind !== 'word' || !ev.resolution) continue;
      const sel = ev.resolution.candidates.find((c) => c.candidateId === ev.resolution.selectedCandidateId);
      for (const m of ev.resolution.analysis.markerAlternatives) {
        if (m.relation !== 'approved-equivalent') continue;
        equivalenceObservations.push({
          sentenceId: s.id,
          spanText: ev.text,
          context: ev.context,
          selectedPhoneKey: sel?.phoneKey ?? null,
          equivalentPhoneKey: m.phones.join(' '),
          groupId: m.equivalenceGroupId,
          candidateRuleId: m.ruleId,
        });
      }
    }
  }

  // 各端投递编译：核准记录按其 checkedEndpoints 作用域作为读音钉选。
  const endpointPlans = {};
  for (const epId of ENDPOINT_IDS) {
    const pins = pinsForEndpoint(ws.approvals, epId);
    const compiledEp = compileUniverse(universe, wordbook, 'rev2', pins);
    endpointPlans[epId] = buildEndpointPlans(compiledEp, wordbook, comparison.rows, ws.protectedWords)[epId];
  }

  // 下一套稿型导入后的重新生成
  let nextPackResult = null;
  if (ws.nextPack) {
    const nextUniverse = buildUniverse(wordbook, ws.nextPack);
    const nextPlans = {};
    for (const epId of ENDPOINT_IDS) {
      const pins = pinsForEndpoint(ws.approvals, epId);
      const compiledNext = compileUniverse(nextUniverse, wordbook, 'rev2', pins);
      // 共享的 lead/close/引语单元复用当前稿型包的比较结论；新增稿型无比较行。
      nextPlans[epId] = buildEndpointPlans(compiledNext, wordbook, comparison.rows, ws.protectedWords)[epId];
    }
    nextPackResult = {
      packId: ws.nextPack.packId,
      description: ws.nextPack.description,
      shapeNames: ws.nextPack.shapes.map((s) => s.name),
      unitCount: nextUniverse.units.length,
      plans: nextPlans,
    };
  }

  // 核定片段导出（按核准记录 + 端作用域，取该端路由中的已核读音行）
  const exportSegments = [];
  for (const ev of audit.evaluations) {
    const approval = ws.approvals.find((a) => (a.id ?? a.approvalId) === ev.approvalId);
    const scope = approval?.checkedEndpoints ?? approval?.endpoints ?? ENDPOINT_IDS;
    for (const epId of scope) {
      const plan = endpointPlans[epId];
      const route = plan?.routes.find((r) => r.id === ev.key);
      exportSegments.push({
        approvalId: ev.approvalId,
        source: ev.source,
        key: ev.key,
        endpoint: epId,
        approvalStatus: ev.status,
        checkedPhones: ev.phones,
        exported: Boolean(route?.deliverable),
        lane: route?.lane ?? null,
        phoneLine: route?.phoneLine ?? null,
        note: ev.detail,
      });
    }
  }

  const headline = buildHeadline({ comparison, audit, endpointPlans, nextPackResult, equivalenceObservations });

  return {
    generatedAt: new Date().toISOString(),
    workspace: { root: ws.root, fixtureDir: ws.fixtureDir, protectedWords: ws.protectedWords },
    equivalenceObservations,
    wordbook: {
      rev1Rules: wordbook.books.rev1.rules,
      rev2Rules: wordbook.books.rev2.rules,
      candidateRules: wordbook.candidateRules,
      equivalenceGroups: wordbook.equivalenceGroups,
      mustDistinguish: wordbook.mustDistinguish,
      endpoints: wordbook.endpoints,
      quoteStructures: wordbook.quoteStructures,
      crossChecks: wordbook.crossChecks,
      slotCandidates: wordbook.slotCandidates,
    },
    universe: {
      unitCount: universe.units.length,
      ids: universe.units.map((u) => u.id),
      shapes: wordbook.dsl.shapes.map((s) => ({ name: s.name, at: s.at, bodyText: s.bodyText, source: s.source })),
    },
    compiledRev1: serializeCompiled(compiledRev1),
    compiledRev2: serializeCompiled(compiledRev2Raw),
    comparison,
    audit,
    endpointPlans,
    nextPackResult,
    exportSegments,
    headline,
    whyLostMap: Object.fromEntries(audit.evaluations.map((e) => [e.approvalId, whyLost(audit, e.approvalId)])),
  };
}

function buildHeadline({ comparison, audit, endpointPlans, nextPackResult, equivalenceObservations = [] }) {
  const reviewCollapse = endpointPlans.review.collapseFindings.length;
  const tvCollapse = endpointPlans.tv.collapseFindings.length;
  return {
    sentences: comparison.summary.total,
    changed: comparison.summary.reaudit + comparison.summary.markerOnly + comparison.summary.approvedVariant,
    unchanged: comparison.summary.unchanged,
    reaudit: comparison.summary.reaudit,
    approvedVariant: comparison.summary.approvedVariant,
    markerOnly: comparison.summary.markerOnly,
    equivalentCandidateSpans: new Set(equivalenceObservations.map((o) => `${o.sentenceId}|${o.spanText}`)).size,
    approvalsValid: audit.summary.valid,
    approvalsSuperseded: audit.summary.superseded + audit.summary.lost,
    reviewMustDistinguishCollapse: reviewCollapse,
    tvMustDistinguishCollapse: tvCollapse,
    endpointQueued: Object.fromEntries(ENDPOINT_IDS.map((id) => [id, endpointPlans[id].counts.queued])),
    endpointHandoff: Object.fromEntries(ENDPOINT_IDS.map((id) => [id, endpointPlans[id].counts.human + endpointPlans[id].counts.blocked])),
    nextPackUnits: nextPackResult?.unitCount ?? 0,
    nextPackQueued: nextPackResult ? Object.fromEntries(ENDPOINT_IDS.map((id) => [id, nextPackResult.plans[id].counts.queued])) : null,
  };
}

function serializeCompiled(compiled) {
  return {
    revision: compiled.revision,
    sentences: compiled.sentences.map((s) => ({
      id: s.id, kind: s.kind, shapeName: s.shapeName, anchorSite: s.anchorSite,
      quotedSite: s.quotedSite ?? null, speaker: s.speaker ?? null,
      assignments: s.assignments, text: s.text, status: s.status,
      intentPhones: s.intentPhones,
      selectedProvenance: s.selectedProvenance,
      pauseCount: s.pauseCount,
      conflicts: s.conflicts,
      unresolved: s.unresolved,
      pinApplied: s.pinApplied,
      events: s.events.map((e) => {
        if (e.kind !== 'word') return e;
        const res = e.resolution;
        return {
          seq: e.seq, kind: 'word', spanId: e.spanId, text: e.text, chars: e.chars,
          tokens: e.tokens, internalBoundaries: e.internalBoundaries, context: e.context,
          selectedCandidateId: res.selectedCandidateId,
          candidates: res.candidates.map((c) => ({
            candidateId: c.candidateId, phones: c.phones, phoneKey: c.phoneKey,
            ruleId: c.ruleId, ruleOrigin: c.ruleOrigin, revision: c.revision,
            site: c.site, boundary: c.boundary, form: c.form, matchType: c.matchType,
            equivalenceGroupId: c.equivalenceGroupId,
          })),
          analysis: res.analysis,
        };
      }),
    })),
  };
}

async function writeJson(path, obj) {
  await mkdir(join(path, '..'), { recursive: true });
  await writeFile(path, `${JSON.stringify(obj, null, 2)}\n`, 'utf8');
}

function phonTxt(plan, { onlyQueued = true } = {}) {
  const lines = [];
  for (const r of plan.routes) {
    if (onlyQueued && !r.deliverable) continue;
    const tag = `[${r.lane}]`;
    lines.push(`${r.id}\t${tag}\t${r.phoneLine}`);
  }
  return `${lines.join('\n')}\n`;
}

export async function writeArtifacts(result, outDir) {
  await mkdir(outDir, { recursive: true });
  await writeJson(join(outDir, 'summary.json'), result.headline);
  await writeJson(join(outDir, 'wordbook.json'), result.wordbook);
  await writeJson(join(outDir, 'compile-rev1.json'), result.compiledRev1);
  await writeJson(join(outDir, 'compile-rev2.json'), result.compiledRev2);
  await writeJson(join(outDir, 'compare.json'), result.comparison);
  await writeJson(join(outDir, 'audit.json'), result.audit);
  await writeJson(join(outDir, 'export', 'verified-segments.json'), result.exportSegments);
  for (const epId of ENDPOINT_IDS) {
    const segLines = result.exportSegments
      .filter((s) => s.endpoint === epId && s.exported)
      .map((s) => `${s.approvalId}\t${s.key}\t[${s.approvalStatus}]\t${s.phoneLine}`);
    await writeFile(join(outDir, 'export', `verified-${epId}.phon.txt`), `${segLines.join('\n')}${segLines.length ? '\n' : ''}`, 'utf8');
  }
  await writeJson(join(outDir, 'findings.json'), {
    tv: result.endpointPlans.tv.batchFindings,
    review: result.endpointPlans.review.batchFindings,
    nextTv: result.nextPackResult?.plans.tv.batchFindings ?? [],
    nextReview: result.nextPackResult?.plans.review.batchFindings ?? [],
  });
  await writeJson(join(outDir, 'equivalence.json'), result.equivalenceObservations ?? []);

  for (const epId of ENDPOINT_IDS) {
    const plan = result.endpointPlans[epId];
    await writeJson(join(outDir, 'endpoints', `${epId}.plan.json`), plan);
    await writeFile(join(outDir, 'endpoints', `${epId}.phon.txt`), phonTxt(plan), 'utf8');
    const handoff = plan.routes.filter((r) => r.lane === 'human' || r.lane === 'blocked');
    await writeJson(join(outDir, 'endpoints', `${epId}.handoff.json`), handoff);
  }

  // 代读队列（可投递行，含变化标签，未受影响句优先可排）与听审工单。
  const queue = {};
  for (const epId of ENDPOINT_IDS) {
    queue[epId] = result.endpointPlans[epId].routes
      .filter((r) => r.deliverable)
      .map((r) => ({
        id: r.id, lane: r.lane, phoneLine: r.phoneLine,
        changeBucket: r.changeBucket, worstClass: r.worstClass,
        approvalId: r.pinApplied?.approvalId ?? null, auditPending: r.auditPending,
      }));
  }
  await writeJson(join(outDir, 'queue.json'), queue);

  const audition = result.comparison.rows
    .filter((r) => r.bucket === 'reaudit')
    .map((row) => ({
      id: row.id,
      shapeName: row.shapeName,
      text: row.text,
      worstClass: row.worstClass,
      worstClassLabel: row.worstClassLabel,
      charDiffs: row.spanChanges.flatMap((sc) => sc.charDiffs.map((d) => ({ span: sc.text, ...d }))),
      triggeredRuleIds: row.triggeredRuleIds,
      endpointLanes: Object.fromEntries(ENDPOINT_IDS.map((ep) => [
        ep, result.endpointPlans[ep].routes.find((r) => r.id === row.id)?.lane ?? null,
      ])),
    }));
  await writeJson(join(outDir, 'audition.json'), audition);

  if (result.nextPackResult) {
    await writeJson(join(outDir, 'next', 'pack.json'), {
      packId: result.nextPackResult.packId,
      description: result.nextPackResult.description,
      shapeNames: result.nextPackResult.shapeNames,
      unitCount: result.nextPackResult.unitCount,
    });
    for (const epId of ENDPOINT_IDS) {
      const plan = result.nextPackResult.plans[epId];
      await writeJson(join(outDir, 'next', `${epId}.plan.json`), plan);
      await writeFile(join(outDir, 'next', `${epId}.phon.txt`), phonTxt(plan), 'utf8');
    }
  }

  const md = buildMarkdownReport(result);
  await writeFile(join(outDir, '听审报告.md'), md, 'utf8');
  return md;
}

export async function runPipeline(options = {}) {
  const root = options.root ?? process.cwd();
  const outDir = options.out ?? join(root, 'out');
  const ws = await loadWorkspace({ root, ...options });
  const result = await analyzeWorkspace(ws);
  const md = await writeArtifacts(result, outDir);
  return { result, outDir, markdown: md };
}
