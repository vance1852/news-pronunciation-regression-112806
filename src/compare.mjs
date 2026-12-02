// 词表版本比较：在同一批本地稿型 × 封闭候选生成的句子上，
// 对比 rev1（核准基线）与 rev2（候选升级）的意图读音，
// 把变化分成：纯标记变化 / 栏目认可同音变体 / 语境越权变体 / 可听差异（需重新听审）。

import { diffPhoneSequences } from './phone.mjs';
import { approvedEquivalenceFor } from './wordbook.mjs';

const CLASS_LABEL = {
  unchanged: '未变化',
  'marker-only': '纯标记变化',
  'approved-variant': '栏目认可的同音变体',
  'variant-out-of-context': '变体超出认可语境（需重新听审）',
  'audible-change': '可听读音差异（需重新听审）',
  'span-added': '新增读音段',
  'span-removed': '读音段消失',
};

const REVIEW_BUCKET = {
  unchanged: 'none',
  'marker-only': 'marker',
  'approved-variant': 'approved',
  'variant-out-of-context': 'reaudit',
  'audible-change': 'reaudit',
  'span-added': 'reaudit',
  'span-removed': 'reaudit',
};

function findGroupContainingPair(phoneA, phoneB, groups) {
  return groups.find((g) => g.phones.includes(phoneA) && g.phones.includes(phoneB)) ?? null;
}

function compareSpan(span1, span2, groups) {
  const sel1 = span1.resolution.candidates.find((c) => c.candidateId === span1.resolution.selectedCandidateId);
  const sel2 = span2.resolution.candidates.find((c) => c.candidateId === span2.resolution.selectedCandidateId);
  if (!sel1 || !sel2) return { class: sel1 ? 'span-removed' : 'span-added', charDiffs: [], triggeredRuleIds: [] };

  const chars = span2.event?.chars ?? span2.resolution.span.chars ?? Array.from(span2.text ?? '');
  const diffs = diffPhoneSequences(sel1.phones, sel2.phones, chars);
  if (diffs.length === 0) {
    // 读音序列相同；候选集合层面的等价扩展不影响“选定产物”比较。
    return { class: 'unchanged', charDiffs: [], triggeredRuleIds: [] };
  }
  const annotated = diffs.map((d) => ({
    ...d,
    beforeRuleId: sel1.ruleId,
    afterRuleId: sel2.ruleId,
  }));

  const audible = diffs.filter((d) => d.kind === 'audible' || d.kind === 'missing');
  const marker = diffs.filter((d) => d.kind === 'marker');
  const triggeredRuleIds = [...new Set([sel1.ruleId, sel2.ruleId].filter(Boolean))];

  if (audible.length > 0) {
    return {
      class: 'audible-change',
      charDiffs: annotated,
      triggeredRuleIds,
      selectedBefore: sel1, selectedAfter: sel2,
    };
  }

  // 全部是标记差异：判断是否落在栏目认可等价范围内、且语境匹配。
  let coveredInContext = true;
  let anyGroup = null;
  for (const d of marker) {
    const gHere = approvedEquivalenceFor(d.before, d.after, span2.context, groups)
      ?? approvedEquivalenceFor(d.after, d.before, span2.context, groups);
    if (gHere) {
      coveredInContext = true;
      anyGroup = gHere;
    } else {
      coveredInContext = false;
      anyGroup = findGroupContainingPair(d.before, d.after, groups) ?? anyGroup;
    }
  }

  if (coveredInContext) {
    return { class: 'approved-variant', charDiffs: annotated, triggeredRuleIds, equivalenceGroupId: anyGroup?.id ?? null, selectedBefore: sel1, selectedAfter: sel2 };
  }
  if (anyGroup) {
    return {
      class: 'variant-out-of-context',
      charDiffs: annotated.map((d) => ({ ...d, knownGroupContext: anyGroup.context })),
      triggeredRuleIds,
      equivalenceGroupId: anyGroup.id,
      selectedBefore: sel1, selectedAfter: sel2,
    };
  }
  return { class: 'marker-only', charDiffs: annotated, triggeredRuleIds, selectedBefore: sel1, selectedAfter: sel2 };
}

export function compareUniverses(compiledRev1, compiledRev2, wordbook) {
  const rows = [];
  for (const s2 of compiledRev2.sentences) {
    const s1 = compiledRev1.byId.get(s2.id);
    if (!s1) {
      rows.push({ id: s2.id, shapeName: s2.shapeName, text: s2.text, classes: ['span-added'], worstClass: 'span-added', bucket: 'reaudit', spanChanges: [], triggeredRuleIds: [] });
      continue;
    }
    const n = Math.max(s1.wordSpans.length, s2.wordSpans.length);
    const spanChanges = [];
    const allTriggered = new Set();
    const classRank = ['unchanged', 'marker-only', 'approved-variant', 'variant-out-of-context', 'audible-change', 'span-added', 'span-removed'];
    let worst = 'unchanged';
    for (let i = 0; i < n; i += 1) {
      const w1 = s1.wordSpans[i];
      const w2 = s2.wordSpans[i];
      if (!w1 || !w2) {
        const cls = w2 ? 'span-added' : 'span-removed';
        spanChanges.push({ index: i, text: (w2 ?? w1).text, class: cls, charDiffs: [], triggeredRuleIds: [] });
        worst = classRank.includes(cls) && classRank.indexOf(cls) > classRank.indexOf(worst) ? cls : worst;
        continue;
      }
      const change = compareSpan(w1, w2, wordbook.equivalenceGroups);
      spanChanges.push({
        index: i,
        spanId: w2.spanId,
        text: w2.text,
        context: w2.context,
        class: change.class,
        classLabel: CLASS_LABEL[change.class],
        charDiffs: change.charDiffs,
        triggeredRuleIds: change.triggeredRuleIds,
        equivalenceGroupId: change.equivalenceGroupId ?? null,
      });
      for (const id of change.triggeredRuleIds) allTriggered.add(id);
      if (classRank.indexOf(change.class) > classRank.indexOf(worst)) worst = change.class;
    }
    rows.push({
      id: s2.id,
      kind: s2.kind,
      shapeName: s2.shapeName,
      anchorSite: s2.anchorSite,
      assignments: s2.assignments,
      text: s2.text,
      classes: spanChanges.map((c) => c.class),
      worstClass: worst,
      worstClassLabel: CLASS_LABEL[worst],
      bucket: REVIEW_BUCKET[worst] ?? 'reaudit',
      spanChanges,
      triggeredRuleIds: [...allTriggered],
      rev1Phones: s1.intentPhones,
      rev2Phones: s2.intentPhones,
      rev2Status: s2.status,
    });
  }

  const summary = {
    total: rows.length,
    unchanged: rows.filter((r) => r.worstClass === 'unchanged').length,
    markerOnly: rows.filter((r) => r.worstClass === 'marker-only').length,
    approvedVariant: rows.filter((r) => r.worstClass === 'approved-variant').length,
    reaudit: rows.filter((r) => ['audible-change', 'variant-out-of-context', 'span-added', 'span-removed'].includes(r.worstClass)).length,
    byClass: Object.fromEntries(Object.keys(CLASS_LABEL).map((k) => [k, rows.filter((r) => r.worstClass === k).length])),
  };
  return { rows, summary, classLabels: CLASS_LABEL };
}
