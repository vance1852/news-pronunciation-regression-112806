// 核准台账核对：每条核准只对“实际检查过的语境 + 读音”有效。
// 用 rev2 候选编译结果逐条核对，指出哪条规则让原本核准的读法不再是产物默认读音。

import { approvalKey } from './shapes.mjs';
import { diffPhoneSequences } from './phone.mjs';

function ruleById(wordbook, id) {
  for (const book of Object.values(wordbook.books)) {
    const r = book.rules.find((x) => x.id === id);
    if (r) return r;
  }
  return wordbook.candidateRules.find((r) => r.id === id) ?? null;
}

function findApprovedSpan(compiled, approvedPhones) {
  const key = approvedPhones.join(' ');
  for (const ws of compiled.wordSpans) {
    const cand = ws.resolution.candidates.find((c) => c.phoneKey === key);
    if (cand) return { ws, candidate: cand };
  }
  // 退回：整句意图读音相等（核准记录覆盖整句的情况）
  if (compiled.intentPhones.join(' ') === key) {
    const ws = compiled.wordSpans[compiled.wordSpans.length - 1];
    const sel = ws?.resolution.candidates.find((c) => c.candidateId === ws.resolution.selectedCandidateId);
    return ws ? { ws, candidate: sel, wholeSentence: true } : null;
  }
  return null;
}

export function evaluateApprovals(approvalRecords, compiledRev2, compiledRev1, wordbook) {
  const evaluations = [];
  for (const raw of approvalRecords) {
    const approval = { ...raw, approvalId: raw.id ?? raw.approvalId ?? `approval-${evaluations.length + 1}` };
    const key = approvalKey(approval);
    const s2 = compiledRev2.byId.get(key) ?? null;
    const s1 = compiledRev1?.byId.get(key) ?? null;

    const ev = {
      approvalId: approval.approvalId,
      source: approval.source ?? 'ledger',
      key,
      shape: approval.shape ?? approval.shapeName,
      site: approval.site ?? approval.anchorSite ?? null,
      place: approval.place ?? null,
      quoteTone: approval.quoteTone ?? null,
      revision: approval.revision ?? null,
      phones: approval.phones ?? [],
      checkedEndpoints: approval.checkedEndpoints ?? approval.endpoints ?? null,
      note: approval.note ?? null,
      rev1Matched: false,
      status: 'context-missing',
      causeRules: [],
      charDiffs: [],
      detail: '',
    };

    if (s1) ev.rev1Matched = s1.intentPhones.join(' ') === ev.phones.join(' ');

    if (!s2) {
      ev.status = 'context-missing';
      ev.detail = `当前稿型枚举中不存在核准语境 ${key}（稿型可能已被导入的下一套替换）`;
      evaluations.push(ev);
      continue;
    }

    const found = findApprovedSpan(s2, ev.phones);
    const currentKey = s2.intentPhones.join(' ');
    const approvedKey = ev.phones.join(' ');

    if (currentKey === approvedKey && s2.status === 'ok') {
      ev.status = 'valid-exact';
      ev.detail = 'rev2 默认编译的选定读音与核准读音逐音一致，核准继续有效，可导出。';
      evaluations.push(ev);
      continue;
    }
    if (currentKey === approvedKey && s2.status !== 'ok') {
      ev.status = 'valid-exact-with-conflict';
      ev.detail = '选定读音与核准一致，但同位置存在待听审候选；核准片段仍可按已核读音导出。';
      evaluations.push(ev);
      continue;
    }

    if (found) {
      const { ws, candidate } = found;
      // 核准读音仍在候选中：区分“授权变体”与“被新规则压低的旧读法”。
      const selected = ws.resolution.candidates.find((c) => c.candidateId === ws.resolution.selectedCandidateId);
      const diffs = diffPhoneSequences(ev.phones, selected?.phones ?? [], ws.text ? Array.from(ws.text.replace(/\s/g, '')) : null);
      ev.charDiffs = diffs.map((d) => ({ ...d }));
      const isEquiv = candidate.matchType === 'approved-equivalence' ||
        (candidate.equivalenceGroupId);
      if (isEquiv) {
        ev.status = 'valid-approved-variant';
        ev.detail = `核准读音 ${approvedKey} 属于栏目认可同音变体（${candidate.equivalenceGroupId}），当前选定为 ${selected?.phoneKey}；按核准语境与读音导出，端侧走认可等价替换。`;
      } else {
        ev.status = 'superseded-by-new-rule';
        ev.detail = `核准读音 ${approvedKey} 仍是适用候选（${candidate.ruleId}），但 rev2 优先级更高的规则把默认产物改为 ${selected?.phoneKey}；旧核准不覆盖新读音，需重新听审。`;
        const causeIds = [...new Set([selected?.ruleId, ...ws.resolution.analysis.audibleAlternatives.flatMap((a) => a.triggeredRuleIds), ...ws.resolution.analysis.markerAlternatives.flatMap((m) => m.triggeredRuleIds)].filter(Boolean))];
        ev.causeRules = causeIds.map((id) => {
          const r = ruleById(wordbook, id);
          return r ? {
            ruleId: r.id, origin: r.origin, revision: r.revision, site: r.site,
            boundary: r.boundary, form: r.form, phones: r.phones,
            isNewCandidate: r.origin === 'scenario.candidateChanges',
          } : { ruleId: id };
        });
      }
      evaluations.push(ev);
      continue;
    }

    // 核准读音在 rev2 候选中彻底消失
    ev.status = 'lost-no-candidate';
    ev.detail = `核准读音 ${approvedKey} 在 rev2 所有适用候选中均不存在。`;
    const selectedSpans = s2.wordSpans.map((ws) => {
      const sel = ws.resolution.candidates.find((c) => c.candidateId === ws.resolution.selectedCandidateId);
      return { spanId: ws.spanId, text: ws.text, ruleId: sel?.ruleId, phones: sel?.phones };
    });
    ev.causeRules = selectedSpans.map((s) => ruleById(wordbook, s.ruleId)).filter(Boolean).map((r) => ({
      ruleId: r.id, origin: r.origin, revision: r.revision, site: r.site, boundary: r.boundary, form: r.form, phones: r.phones,
      isNewCandidate: r.origin === 'scenario.candidateChanges',
    }));
    evaluations.push(ev);
  }

  const summary = {
    total: evaluations.length,
    valid: evaluations.filter((e) => e.status.startsWith('valid')).length,
    superseded: evaluations.filter((e) => e.status === 'superseded-by-new-rule').length,
    lost: evaluations.filter((e) => e.status === 'lost-no-candidate').length,
    missing: evaluations.filter((e) => e.status === 'context-missing').length,
  };
  return { evaluations, summary };
}

export function whyLost(auditResult, approvalId) {
  const ev = auditResult.evaluations.find((e) => e.approvalId === approvalId);
  if (!ev) return null;
  const lines = [
    `核准记录 ${ev.approvalId}（${ev.key}）状态：${ev.status}`,
    ev.detail,
  ];
  for (const c of ev.causeRules) {
    lines.push(`触发规则 ${c.ruleId} [${c.origin} rev${c.revision} site=${c.site} boundary=${c.boundary}]  form=${JSON.stringify(c.form)} phones=[${c.phones.join(' ')}]${c.isNewCandidate ? '  ← 词表升级新词条' : ''}`);
  }
  for (const d of ev.charDiffs) {
    if (d.kind !== 'unchanged') lines.push(`差异字 ${d.char ?? `#${d.index}`}：核准 ${d.before} → 新产物 ${d.after}（${d.kind === 'audible' ? '听感不同' : '标记/变体差异'}）`);
  }
  return { evaluation: ev, text: lines.join('\n') };
}
