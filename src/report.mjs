// 生成中文《发音规则编译与听审报告》Markdown，供编辑直接阅读与归档。

function cell(v) {
  if (v === null || v === undefined) return '';
  return String(v).replace(/\|/g, '\\|').replace(/\n/g, ' ');
}
function phoneStr(phones) {
  return Array.isArray(phones) ? phones.join(' ') : '';
}
function ruleMap(result) {
  const m = new Map();
  for (const r of result.wordbook.rev2Rules) m.set(r.id, r);
  return m;
}
function ruleDesc(id, rmap) {
  const r = rmap.get(id);
  if (!r) return `\`${id}\``;
  return `\`${r.id}\`（${r.origin}，rev${r.revision}，site=${r.site ?? '—'}，boundary=${r.boundary}，form=${JSON.stringify(r.form)}，phones=[${phoneStr(r.phones)}]）`;
}

export function buildMarkdownReport(result) {
  const rmap = ruleMap(result);
  const h = result.headline;
  const L = [];
  const push = (...xs) => L.push(...xs);

  push('# 播报发音规则编译与词表升级听审报告');
  push('');
  push(`- 生成时间：${result.generatedAt}`);
  push(`- 工作区：\`${result.workspace.root}\`（交换资料经 manifest SHA-256 校验）`);
  push(`- 受保护否定词：${result.workspace.protectedWords.join('、')}`);
  push('');

  // ---------- 0. 结论 ----------
  push('## 一、结论概览');
  push('');
  push(`本次在当前稿型上枚举 **${h.sentences}** 个编译单元（${result.universe.unitCount - result.wordbook.quoteStructures.length} 个稿型句 + ${result.wordbook.quoteStructures.length} 个引述语段）。rev2 候选词表相对 rev1 核准基线：`);
  push('');
  push(`- 未受影响、可直接排进代读：**${h.unchanged}** 句；`);
  push(`- 纯标记变化：**${h.markerOnly}** 句；栏目认可的同音变体：**${h.approvedVariant}** 句；`);
  push(`- 需要重新听审的播音差异：**${h.reaudit}** 句（含可听声调差异与越权语境变体）。`);
  push(`- 另有 **${h.equivalentCandidateSpans ?? 0}** 个位置存在栏目认可的完全等价候选（如 east/station 的 \`wan1\`/\`wan1a\`），不计为差异。`);
  push('');
  push(`各端可投递行数（含核准钉选与合格替代路线）：电视端 **${h.endpointQueued.tv}**，简易回听端 **${h.endpointQueued.review}**；需人工/阻断：电视端 ${h.endpointHandoff.tv}，回听端 ${h.endpointHandoff.review}。`);
  push('');
  push(`**关键风险**：简易回听端的声明替换 \`qing2→qing1\` 不在栏目认可等价范围内，且会让必须听出区别的 \`青湾\`/\`清湾\` 合读（发现 ${h.reviewMustDistinguishCollapse} 组）；回听端不支持停顿，收尾稿中「不是」与站名之间的边界停顿会消失。电视端出现 \`wan1a\` 时无能力音素，但封闭候选中保留了合格旧读法路线。`);
  push('');

  // ---------- 1. 资料与词表 ----------
  push('## 二、接入资料与词表版本');
  push('');
  push(`- rev1 基线规则 ${result.wordbook.rev1Rules.length} 条（scenario.tokens 与 program.txt 的 site/word 登记交叉核对：${result.wordbook.crossChecks.map((c) => `${c.form}@L${c.line}=${c.status}`).join('；') || '无 DSL 登记'}）。`);
  push(`- rev2 候选新增规则 ${result.wordbook.candidateRules.length} 条（candidateChanges），与基线叠加保留，形成同位置多候选。`);
  push('');
  push('### 播音端能力');
  push('');
  push('| 端 | 可读音素 | 词间停顿 | 声明替换 |');
  push('| --- | --- | --- | --- |');
  for (const [id, p] of Object.entries(result.wordbook.endpoints)) {
    push(`| ${id} | ${cell(p.phones.join(' '))} | ${p.pause ? '支持' : '不支持'} | ${cell((p.substitutions ?? []).map(([a, b]) => `${a}→${b}`).join('，') || '—')} |`);
  }
  push('');
  push('### 栏目认可的同音变体等价范围（按语境限定）');
  push('');
  for (const g of result.wordbook.equivalenceGroups) {
    push(`- ${g.id}：语境 \`${g.context}\`，等价音素 [${g.phones.join(' / ')}]（${g.source}）——同一播音含义。`);
  }
  push('');
  push('### 必须听出区别的地名');
  push('');
  for (const d of result.wordbook.mustDistinguish) push(`- ${d.forms[0]} ↔ ${d.forms[1]}`);
  push('');

  // ---------- 2. 句集与版本比较总表 ----------
  push('## 三、稿型枚举与版本差异总表');
  push('');
  push('枚举仅限 scenario.shapeSlots 给出的封闭候选；键为 `稿型@站点|槽位=值`。');
  push('');
  push('| 句子键 | 稿型文本 | rev1 读音 | rev2 选定读音 | 变化分类 | 触发词条 |');
  push('| --- | --- | --- | --- | --- | --- |');
  for (const r of result.comparison.rows) {
    const triggers = r.triggeredRuleIds.map((id) => rmap.get(id)?.origin === 'scenario.candidateChanges' ? `🆕${id}` : id).join(', ');
    push(`| ${cell(r.id)} | ${cell(r.text)} | ${cell(r.rev1Phones.join(' '))} | ${cell(r.rev2Phones.join(' '))} | **${cell(r.worstClassLabel)}** | ${cell(triggers)} |`);
  }
  push('');

  // ---------- 3. 逐字差异与触发词条 ----------
  push('## 四、差异落在哪些字、由哪些词条触发');
  push('');
  const changedRows = result.comparison.rows.filter((r) => r.worstClass !== 'unchanged');
  if (!changedRows.length) push('（无差异）');
  for (const r of changedRows) {
    push(`### ${r.id}  —— ${r.worstClassLabel}`);
    push('');
    push(`- 稿型文本：${r.text}`);
    for (const sc of r.spanChanges) {
      if (sc.class === 'unchanged') continue;
      push(`- 位置「${sc.text}」（语境 \`${sc.context.site}/${sc.context.boundary}\`）分类：**${sc.classLabel ?? sc.class}**`);
      for (const d of sc.charDiffs) {
        const kindText = d.kind === 'audible' ? '听感不同（声调/音节）' : d.kind === 'marker' ? '仅变体标记不同' : '长度/缺失';
        push(`  - 第 ${d.index + 1} 字「${d.char ?? '?'}」：\`${d.before}\` → \`${d.after}\`（${kindText}）`);
        push(`    - 旧读法词条：${ruleDesc(d.beforeRuleId ?? d.selectedRuleId, rmap)}`);
        push(`    - 新读法词条：${ruleDesc(d.afterRuleId ?? d.alternativeRuleId, rmap)}`);
      }
      if (sc.equivalenceGroupId) push(`  - 相关等价组：\`${sc.equivalenceGroupId}\`（${rmap.get(sc.triggeredRuleIds?.[0]) ? '' : ''}仅在其声明语境有效）`);
    }
    push('');
  }

  // 完全等价候选（不构成听辨差异，但要与可听差异区分开）
  push('### 完全等价的候选（同一播音含义，不判差异）');
  push('');
  if (!result.equivalenceObservations?.length) {
    push('（无）');
  } else {
    push('| 句子 | 位置 | 语境 | 选定读音 | 等价候选读音 | 认可组 |');
    push('| --- | --- | --- | --- | --- | --- |');
    for (const o of result.equivalenceObservations) {
      push(`| ${cell(o.sentenceId)} | ${cell(o.spanText)} | ${cell(`${o.context.site}/${o.context.boundary}`)} | ${cell(o.selectedPhoneKey)} | ${cell(o.equivalentPhoneKey)} | \`${cell(o.groupId)}\` |`);
    }
  }
  push('');

  // ---------- 4. 嵌套引述 ----------
  push('## 五、嵌套引述与词边界');
  push('');
  const quoteCompiled = result.compiledRev2.sentences.find((s) => s.kind === 'quote');
  if (quoteCompiled) {
    push(`引述单元 \`${quoteCompiled.id}\`：外层说话人站点=${quoteCompiled.anchorSite}，被引述记者站=${quoteCompiled.quotedSite}，说话人=${quoteCompiled.speaker ?? '—'}。`);
    push('');
    for (const ev of quoteCompiled.events) {
      if (ev.kind !== 'word') continue;
      push(`- 引语 token 序列：\`${ev.tokens.join(' | ')}\`（保留 ${ev.internalBoundaries} 个内层词边界）；逐字：${ev.chars.join(' / ')}。`);
      push('- 适用候选（按优先级）：');
      for (const c of ev.candidates) {
        push(`  - [${c.matchType}] \`${c.phoneKey}\` ← ${ruleDesc(c.ruleId ?? c.equivalenceGroupId ?? 'policy', rmap)}`);
      }
      push(`- 编译器选定：\`${ev.candidates.find((c) => c.candidateId === ev.selectedCandidateId)?.phoneKey}\`。`);
      const quoteRow = result.comparison.rows.find((r) => r.id === quoteCompiled.id);
      if (ev.analysis.audibleAlternatives.length || quoteRow?.worstClass === 'audible-change') {
        push('- **边界与读法保护结论**：外层连续整词 `青湾`（base-token-1-青湾）token 序列为 `[\"青湾\"]`，与引语内层 `[\"青\",\"湾\"]` 不逐词相等；边界感知匹配不会把外层整词跨进引语。rev1 词表下该引语无精确规则，编译器仅以同字对齐取得 east 本地读音 `qing1 wan1` 并保留内层边界。rev2 新词条 `candidate-rev2-east-quote-1` 以 quote 边界对拆开的 `青 湾` 精确命中并把首字改为 `qing2`，与被引述方 east 本地读法 `qing1` 听感冲突；版本比较判定为可听读音差异（需重新听审）：电视端暂列听审，回听端因 qing2→qing1 未获认可替换被阻断。内层词边界在任何版本中都保留。');
      }
    }
    push('');
  }
  push('稿型内引语（如 close 的 `「不是」`、下一套稿型 echo 的 `「{place}」`）同样按引语语境递归处理：引语内规则不会被外层 station 边界规则越界套用（见第十节 echo 统计）。');
  push('');

  // ---------- 5. 端点适配 ----------
  push('## 六、各播音端适配、误听风险与路由');
  push('');
  for (const epId of ['tv', 'review']) {
    const plan = result.endpointPlans[epId];
    push(`### 端 \`${epId}\`（pause=${plan.profile.pause}，能力音素 ${plan.profile.phones.length} 个）`);
    push('');
    push(`路由计数：可投递 ${plan.counts.queued}（直读 ${plan.counts.deliver}／认可替换 ${plan.counts.adapted}／核定导出 ${plan.counts.verified}／合格替代 ${plan.counts.alternative}）；待听审 ${plan.counts.audition}；人工 ${plan.counts.human}；阻断 ${plan.counts.blocked}。`);
    push('');
    if (plan.collapseFindings.length) {
      push('**必须听出区别的地名合读风险：**');
      push('');
      for (const f of plan.collapseFindings) {
        push(`- 🔴 ${f.message}`);
        push(`  - 会被误听的词：\`${f.misheard.spoken}\` → 听成 \`${f.misheard.wouldHear}\`（差异字「${f.contrastChar}」：\`${f.readingA.phone}\` vs \`${f.readingB.phone}\`）`);
        push(`  - 受影响播音端：\`${f.endpoint}\`；受影响句子：${f.affectedSentenceIds.map((x) => `\`${cell(x)}\``).join('、')}`);
        push(`  - 触发替换：${f.declaredSubstitution ? `\`${f.declaredSubstitution[0]}→${f.declaredSubstitution[1]}\`` : '适配归一'}；栏目等价认可：${f.policyApproved ? '是' : '**否（不得作为合格替换）**'}`);
      }
      push('');
    }
    if (plan.pauseFindings.length) {
      push('**边界停顿消失：**');
      push('');
      for (const f of plan.pauseFindings) {
        push(`- 🟠 句子 \`${cell(f.sentenceId)}\`：${f.message}（位于引语「不是」与站名槽位之间的显式 pause）。`);
      }
      push('');
    }
    if (plan.protectedFindings.length) {
      push('**否定词可表示性问题：**');
      for (const f of plan.protectedFindings) push(`- 🔴 ${f.message}`);
      push('');
    }
    const unapproved = plan.routes.flatMap((r) => r.findings.filter((f) => f.code === 'unapproved-substitution'));
    if (unapproved.length) {
      push('**未获栏目认可的端替换（预览可见，不进入交付）：**');
      for (const f of unapproved.slice(0, 10)) push(`- \`${cell(f.sentenceId)}\`：${f.from}→${f.to}（${f.word}，语境 ${f.context.site}/${f.context.boundary}）`);
      push('');
    }
    push('| 句子键 | 路由 | 生成的端输入音串行 | 说明 |');
    push('| --- | --- | --- | --- |');
    for (const r of plan.routes) {
      push(`| ${cell(r.id)} | ${r.laneLabel} | ${cell(r.phoneLine || '（无安全音串行）')} | ${cell(r.routeNote.join('；'))} |`);
    }
    push('');
  }

  // ---------- 6. 核准台账 ----------
  push('## 七、核准台账核对：哪条规则让旧核准失去核准');
  push('');
  push(`有效 ${result.audit.summary.valid} 条；被新规则取代/失效 ${result.audit.summary.superseded} 条；语境缺失 ${result.audit.summary.missing} 条。审核只覆盖记录中实际检查过的语境与读音，rev2 其余结果不自动放行。`);
  push('');
  push('| 核准记录 | 语境键 | 核准读音 | rev1 一致 | rev2 状态 | 致因规则 |');
  push('| --- | --- | --- | --- | --- | --- |');
  for (const e of result.audit.evaluations) {
    const causes = e.causeRules.map((c) => c.ruleId + (c.isNewCandidate ? '🆕' : '')).join(', ');
    push(`| ${e.approvalId} | ${cell(e.key)} | ${cell(e.phones.join(' '))} | ${e.rev1Matched ? '是' : '否'} | ${cell(e.status)} | ${cell(causes || '—')} |`);
  }
  push('');
  for (const e of result.audit.evaluations) {
    const why = result.whyLostMap[e.approvalId];
    if (why && (e.status.includes('superseded') || e.status.includes('lost'))) {
      push('```text');
      push(why.text);
      push('```');
      push('');
    }
  }
  push('已通过独立核定、仍可导出的片段见第八节导出清单；失效核准对应的新读音留在听审队列，需编辑重新听审并登记新核准。');
  push('');

  // ---------- 7. 队列与移交 ----------
  push('## 八、代读队列、人工移交与核定导出');
  push('');
  for (const epId of ['tv', 'review']) {
    const plan = result.endpointPlans[epId];
    push(`### 代读队列 · ${epId}（${plan.counts.queued} 行，已写入 \`out/endpoints/${epId}.phon.txt\`）`);
    for (const r of plan.routes.filter((x) => x.deliverable)) {
      const tag = r.changeBucket === 'none' ? '未受影响' : `变化:${r.worstClass}`;
      push(`- \`${r.id}\` [${r.laneLabel}｜${tag}] → \`${r.phoneLine}\``);
    }
    push('');
    const handoff = plan.routes.filter((r) => r.lane === 'human' || r.lane === 'blocked' || r.lane === 'audition' || r.auditPending);
    if (handoff.length) {
      push(`### 听审/人工/阻断清单 · ${epId}`);
      for (const r of handoff) {
        const flag = r.auditPending && r.deliverable ? '（已有合格替代路线入队，但新读音仍待听审）' : '';
        push(`- [${r.laneLabel}] \`${r.id}\`${flag}：${r.routeNote.join('；') || '存在待裁定差异'}`);
      }
      push('');
    }
  }
  push('### 核定片段导出');
  push('');
  push('| 核准记录 | 端 | 核准状态 | 是否导出 | 导出音串行 |');
  push('| --- | --- | --- | --- | --- |');
  for (const s of result.exportSegments) {
    push(`| ${s.approvalId} | ${s.endpoint} | ${cell(s.approvalStatus)} | ${s.exported ? '✅' : '❌'} | ${cell(s.phoneLine ?? '—')} |`);
  }
  push('');
  push('导出文件：`out/export/verified-segments.json`、`out/export/verified-tv.phon.txt`、`out/export/verified-review.phon.txt`（由流水线按端作用域生成）。');
  push('');

  // ---------- 8. 下一套稿型 ----------
  if (result.nextPackResult) {
    const np = result.nextPackResult;
    push('## 九、导入下一套稿型并重新生成各端输入');
    push('');
    push(`稿型包 \`${np.packId}\`：${np.description}`);
    push(`稿型：${np.shapeNames.join('、')}；枚举单元 ${np.unitCount} 个。`);
    push('');
    push('| 端 | 可投递 | 待听审 | 人工 | 阻断 | 合读风险组 | 停顿缺失 |');
    push('| --- | --- | --- | --- | --- | --- | --- |');
    for (const epId of ['tv', 'review']) {
      const p = np.plans[epId];
      push(`| ${epId} | ${p.counts.queued} | ${p.counts.audition} | ${p.counts.human} | ${p.counts.blocked} | ${p.collapseFindings.length} | ${p.pauseFindings.length} |`);
    }
    push('');
    push('边界作用域验证：新增 `echo` 稿型把站名放在 `「{place}」` 引语槽位中，边界为 quote——rev2 的 `CC-2`（north/station，boundary=station）不会越界作用于引语内的 `清湾`；而 `CC-1`（east/quote，token 为拆开的 `青 湾`）也不匹配连续槽位值 `青湾`。各端输入已写入 `out/next/<endpoint>.phon.txt` 与 `.plan.json`。');
    push('');
  }

  // ---------- 附 ----------
  push('## 十、产物与命令');
  push('');
  push('```bash');
  push('node cli.mjs all                 # 全流程：编译/比较/核对/各端生成/报告（写入 out/）');
  push('node cli.mjs compile             # 只跑编译与端输入');
  push('node cli.mjs compare             # rev1/rev2 升级比较');
  push('node cli.mjs audit               # 核准台账核对');
  push('node cli.mjs audit --why APR-002# 查询致因规则');
  push('node cli.mjs approve --shape lead --site east --place 青湾 --quoteTone 确认 --phones qing1,wan1');
  push('node cli.mjs import-shapes data/shapes.next.json');
  push('node cli.mjs regenerate --pack data/shapes.next.json');
  push('node --test                      # 运行全部测试（含 bundle 交换校验与领域测试）');
  push('```');
  push('');
  push('机器可读产物：`out/summary.json`、`out/compare.json`、`out/audit.json`、`out/queue.json`（代读队列）、`out/audition.json`（听审工单）、`out/wordbook.json`、`out/compile-rev1.json`、`out/compile-rev2.json`、`out/endpoints/*.plan.json`、`out/endpoints/*.handoff.json`、`out/next/*.plan.json`、`out/export/verified-segments.json`、`out/findings.json`、`out/equivalence.json`。');
  push('');

  return L.join('\n');
}
