// 发音规则编译器：把展开后的待播单元编译成带候选、差异与触发词条的发音事件流。
// 编译是“意图读音”层面的，与播音端能力解耦；端点适配在 endpoints.mjs。

import {
  matchRules, findCharacterAligned, rankRules,
  expandEquivalentPhones, approvedEquivalenceFor, buildFormSiteIndex,
} from './wordbook.mjs';
import { diffPhoneSequences, phoneCore } from './phone.mjs';

let spanSeq = 0;
function spanId() { spanSeq += 1; return `span-${spanSeq}`; }

function makeCandidate({ phones, rule, matchType, equivalenceGroup = null, derivedFrom = null }) {
  return {
    candidateId: `cand-${spanSeq}-${Math.random().toString(36).slice(2, 8)}`,
    phones: [...phones],
    phoneKey: phones.join(' '),
    ruleId: rule?.id ?? null,
    ruleOrigin: rule?.origin ?? equivalenceGroup?.source ?? 'policy',
    revision: rule?.revision ?? null,
    site: rule?.site ?? equivalenceGroup?.site ?? null,
    boundary: rule?.boundary ?? equivalenceGroup?.boundary ?? null,
    form: rule?.form ?? null,
    matchType, // rule | character-aligned | approved-equivalence
    equivalenceGroupId: equivalenceGroup?.id ?? null,
    derivedFrom: derivedFrom ?? null,
  };
}

// 解析单个内容 span 的全部适用候选并做等价/差异分析。
export function resolveSpan(span, book, equivalenceGroups) {
  const ctx = { ...span.context, tokens: span.tokens ?? [], text: span.text };
  const exact = rankRules(matchRules(book.rules, ctx));
  // 仅当没有任何“token 序列 + 维度 + 边界”精确命中时，才用同字对齐兜底
  // （例如 rev1 词表下被拆开记录的引语 tokens）；已有精确规则时不跨边界借用
  // 其它分词方式的词条，避免外层/异边界词条吞掉内层边界。
  const aligned = exact.length === 0 ? findCharacterAligned(book.rules, ctx) : [];

  const candidates = [];
  const seen = new Set();
  const push = (c) => {
    const dedupKey = `${c.phoneKey}|${c.ruleId}|${c.matchType}|${c.equivalenceGroupId ?? ''}`;
    if (seen.has(dedupKey)) return;
    seen.add(dedupKey);
    candidates.push(c);
  };

  for (const rule of exact) push(makeCandidate({ phones: rule.phones, rule, matchType: 'rule' }));
  for (const { rule, matchType } of aligned) {
    if (!candidates.some((c) => c.ruleId === rule.id)) {
      push(makeCandidate({ phones: rule.phones, rule, matchType }));
    }
  }
  // 栏目认可的同音变体：在匹配语境下展开等价读音（与已有关联候选同含义）。
  for (const base of [...candidates]) {
    const expansions = expandEquivalentPhones(base.phones, ctx, equivalenceGroups);
    for (const { phones, group } of expansions) {
      push(makeCandidate({
        phones,
        rule: null,
        matchType: 'approved-equivalence',
        equivalenceGroup: group,
        derivedFrom: base.candidateId,
      }));
    }
  }

  // 可听感聚类：音节+声调相同即同一听感核；尾部标记差异另行判定授权。
  const clusters = new Map();
  for (const c of candidates) {
    const coreKey = c.phones.map(phoneCore).join(' ');
    if (!clusters.has(coreKey)) clusters.set(coreKey, { coreKey, candidateIds: [] });
    clusters.get(coreKey).candidateIds.push(c.candidateId);
  }

  const selected = candidates[0] ?? null;
  const analysis = analyzeCandidates(span, selected, candidates, equivalenceGroups);

  return { span, candidates, clusters: [...clusters.values()], selectedCandidateId: selected?.candidateId ?? null, analysis };
}

function analyzeCandidates(span, selected, candidates, groups) {
  const charList = span.chars ?? Array.from(span.text ?? '');
  const charDiffs = [];
  const equivalentCandidateIds = [];
  const audibleAlternatives = [];
  const markerAlternatives = [];

  if (!selected) {
    return {
      charDiffs, equivalentCandidateIds, audibleAlternatives, markerAlternatives,
      hasAudibleConflict: false, hasUnauthorizedMarker: false,
    };
  }

  for (const c of candidates) {
    if (c.candidateId === selected.candidateId) continue;
    const diffs = diffPhoneSequences(selected.phones, c.phones, charList);
    const audible = diffs.filter((d) => d.kind === 'audible' || d.kind === 'missing');
    const marker = diffs.filter((d) => d.kind === 'marker');

    const triggeredBy = [...new Set([selected.ruleId, c.ruleId].filter(Boolean))];
    const diffRecords = diffs.map((d) => ({
      ...d,
      selectedPhone: selected.phones[d.index] ?? null,
      alternativePhone: c.phones[d.index] ?? null,
      selectedRuleId: selected.ruleId,
      alternativeRuleId: c.ruleId,
      triggeredRuleIds: [...new Set([selected.ruleId, c.ruleId].filter(Boolean))],
    }));
    charDiffs.push(...diffRecords);

    if (audible.length > 0) {
      audibleAlternatives.push({
        candidateId: c.candidateId, phones: c.phones, ruleId: c.ruleId,
        ruleOrigin: c.ruleOrigin, matchType: c.matchType,
        diffs: audible.map((d) => ({ ...d })), triggeredRuleIds: triggeredBy,
      });
      continue;
    }

    // 听感核相同：判断标记差异是否在当前语境被认可为同音变体。
    if (marker.length > 0) {
      let coveredBy = null;
      for (const d of marker) {
        const g = approvedEquivalenceFor(d.before, d.after, span.context, groups)
          ?? approvedEquivalenceFor(d.after, d.before, span.context, groups);
        if (g) coveredBy = g;
      }
      if (coveredBy) {
        equivalentCandidateIds.push(c.candidateId);
        markerAlternatives.push({
          candidateId: c.candidateId, phones: c.phones, ruleId: c.ruleId,
          matchType: c.matchType, equivalenceGroupId: coveredBy.id,
          relation: 'approved-equivalent', diffs: marker, triggeredRuleIds: triggeredBy,
        });
      } else {
        markerAlternatives.push({
          candidateId: c.candidateId, phones: c.phones, ruleId: c.ruleId,
          ruleOrigin: c.ruleOrigin, matchType: c.matchType,
          relation: 'marker-divergence-outside-approved-context',
          diffs: marker, triggeredRuleIds: triggeredBy,
        });
      }
    } else {
      equivalentCandidateIds.push(c.candidateId);
    }
  }

  const hasAudibleConflict = audibleAlternatives.length > 0;
  const hasUnauthorizedMarker = markerAlternatives.some((m) => m.relation !== 'approved-equivalent');

  return {
    charDiffs, equivalentCandidateIds, audibleAlternatives, markerAlternatives,
    hasAudibleConflict, hasUnauthorizedMarker,
  };
}

// 把模板 AST 展开为有序事件，并为发音内容建立 span。
function expandShapeEvents(unit, formSiteIndex) {
  const events = [];
  const walk = (nodes, env) => {
    for (const node of nodes) {
      if (node.kind === 'pause') {
        events.push({ seq: events.length, kind: 'pause' });
        continue;
      }
      if (node.kind === 'quote') {
        events.push({ seq: events.length, kind: 'quote-mark', mark: '「', quoteDepth: env.depth + 1 });
        walk(node.inner, { ...env, inQuote: true, boundary: 'quote', depth: env.depth + 1 });
        events.push({ seq: events.length, kind: 'quote-mark', mark: '」', quoteDepth: env.depth + 1 });
        continue;
      }
      if (node.kind === 'slot') {
        const value = unit.assignments[node.name];
        if (node.name === 'place') {
          events.push(makeWordEvent(value, {
            site: formSiteIndex.get(String(value).replace(/\s+/g, '')) ?? unit.anchorSite,
            boundary: env.inQuote ? 'quote' : 'station',
            speaker: null, language: null, depth: env.depth,
            inQuote: env.inQuote, slot: node.name,
          }));
        } else {
          // 其它槽位（说话人、语气等）：若候选值本身是登记词则编译，否则作为文本保留。
          const compact = String(value ?? '').replace(/\s+/g, '');
          const home = formSiteIndex.get(compact);
          if (home) {
            events.push(makeWordEvent(value, {
              site: home, boundary: env.inQuote ? 'quote' : 'word',
              speaker: null, language: null, depth: env.depth, inQuote: env.inQuote, slot: node.name,
            }));
          } else {
            events.push({ seq: events.length, kind: 'text', text: String(value ?? ''), slot: node.name });
          }
        }
        continue;
      }
      // lit
      const compact = node.text.replace(/\s+/g, '');
      const home = formSiteIndex.get(compact);
      if (home) {
        events.push(makeWordEvent(node.text, {
          site: home,
          boundary: env.inQuote ? 'quote' : 'word',
          speaker: null, language: null, depth: env.depth, inQuote: env.inQuote,
        }));
      } else {
        events.push({ seq: events.length, kind: 'text', text: node.text });
      }
    }
  };
  walk(unit.ast, { inQuote: false, boundary: 'word', depth: 0 });
  // 重新编号 seq（quote-mark 也占序）
  events.forEach((e, i) => { e.seq = i; });
  return events;
}

function makeWordEvent(text, context) {
  const id = spanId();
  const chars = Array.from(String(text).replace(/\s+/g, ''));
  const tokens = String(text).trim().split(/\s+/).filter(Boolean);
  return {
    seq: -1,
    kind: 'word',
    spanId: id,
    text: String(text),
    chars,
    tokens: tokens.length ? tokens : chars,
    internalBoundaries: Math.max(0, (tokens.length || chars.length) - 1),
    context,
  };
}

function expandQuoteUnit(unit) {
  const span = {
    spanId: spanId(),
    kind: 'word',
    text: unit.quoteSpan.text,
    chars: Array.from(unit.quoteSpan.text),
    tokens: [...unit.quoteSpan.tokens],
    internalBoundaries: unit.quoteSpan.internalBoundaries,
    context: { ...unit.quoteSpan.context },
    seq: 0,
  };
  return [span];
}

function applyPin(compiled, pin) {
  if (!pin) return;
  const targetKey = (pin.phones ?? []).join(' ');
  for (const ev of compiled.events) {
    if (ev.kind !== 'word' || !ev.resolution) continue;
    const match = ev.resolution.candidates.find((c) => c.phoneKey === targetKey);
    if (match) {
      ev.resolution.selectedCandidateId = match.candidateId;
      ev.resolution.selectedPinned = { approvalId: pin.approvalId ?? pin.id, phones: pin.phones };
      compiled.pinApplied = { approvalId: pin.approvalId ?? pin.id, spanId: ev.spanId, candidateId: match.candidateId };
    }
  }
  if (!compiled.pinApplied) compiled.pinBroken = { approvalId: pin.approvalId ?? pin.id, phones: pin.phones };
  recomputeIntent(compiled);
}

function recomputeIntent(compiled) {
  const phones = [];
  const provenance = [];
  for (const ev of compiled.events) {
    if (ev.kind !== 'word' || !ev.resolution) continue;
    const sel = ev.resolution.candidates.find((c) => c.candidateId === ev.resolution.selectedCandidateId)
      ?? ev.resolution.selected;
    if (!sel) continue;
    phones.push(...sel.phones);
    provenance.push({
      spanId: ev.spanId, text: ev.text, phones: sel.phones,
      ruleId: sel.ruleId, matchType: sel.matchType,
      selectionSource: ev.resolution.selectedPinned ? `approval:${ev.resolution.selectedPinned.approvalId}` : 'rule-precedence',
      equivalenceGroupId: sel.equivalenceGroupId ?? null,
    });
  }
  compiled.intentPhones = phones;
  compiled.selectedProvenance = provenance;
}

export function compileUnit(unit, book, equivalenceGroups, pin = null, formSiteIndex = null) {
  const fsi = formSiteIndex ?? buildFormSiteIndex(book.rules);
  let events;
  if (unit.kind === 'quote') {
    events = expandQuoteUnit(unit);
  } else {
    events = expandShapeEvents(unit, fsi);
  }

  const wordSpans = [];
  for (const ev of events) {
    if (ev.kind !== 'word') continue;
    const resolution = resolveSpan(ev, book, equivalenceGroups);
    ev.resolution = resolution;
    wordSpans.push({ eventSeq: ev.seq, spanId: ev.spanId, text: ev.text, context: ev.context, resolution });
  }

  const compiled = {
    id: unit.id,
    kind: unit.kind,
    shapeName: unit.shapeName,
    shapeSource: unit.shapeSource ?? null,
    quoteStructureId: unit.quoteStructureId ?? null,
    anchorSite: unit.anchorSite ?? null,
    quotedSite: unit.quotedSite ?? null,
    speaker: unit.speaker ?? null,
    assignments: unit.assignments ?? {},
    text: unit.text,
    events,
    wordSpans,
    pauseCount: events.filter((e) => e.kind === 'pause').length,
    intentPhones: [],
    selectedProvenance: [],
    conflicts: [],
    unresolved: [],
    pinApplied: null,
    pinBroken: null,
    status: 'ok',
  };

  for (const ws of wordSpans) {
    const { resolution } = ws;
    if (!resolution.selectedCandidateId || resolution.candidates.length === 0) {
      compiled.unresolved.push(ws.spanId);
      continue;
    }
    const a = resolution.analysis;
    if (a.hasAudibleConflict) {
      compiled.conflicts.push({
        type: 'audible-difference',
        spanId: ws.spanId,
        text: ws.text,
        context: ws.context,
        charDiffs: a.charDiffs.filter((d) => d.kind === 'audible' || d.kind === 'missing'),
        alternatives: a.audibleAlternatives,
        triggeredRuleIds: [...new Set(a.audibleAlternatives.flatMap((x) => x.triggeredRuleIds))],
      });
    }
    if (a.hasUnauthorizedMarker) {
      compiled.conflicts.push({
        type: 'variant-outside-approved-context',
        spanId: ws.spanId,
        text: ws.text,
        context: ws.context,
        charDiffs: a.charDiffs.filter((d) => d.kind === 'marker'),
        alternatives: a.markerAlternatives.filter((m) => m.relation !== 'approved-equivalent'),
        triggeredRuleIds: [...new Set(a.markerAlternatives.filter((m) => m.relation !== 'approved-equivalent').flatMap((x) => x.triggeredRuleIds))],
      });
    }
  }

  if (pin) applyPin(compiled, pin);
  else recomputeIntent(compiled);

  if (compiled.unresolved.length) compiled.status = 'unresolved';
  else if (compiled.pinBroken) compiled.status = 'pin-broken';
  else if (compiled.conflicts.length) compiled.status = 'conflict';
  else compiled.status = 'ok';

  return compiled;
}

export function compileUniverse(universe, wordbook, revision = 'rev2', pins = new Map()) {
  const book = wordbook.books[revision];
  const fsi = buildFormSiteIndex(book.rules);
  const sentences = universe.units.map((u) =>
    compileUnit(u, book, wordbook.equivalenceGroups, pins.get(u.id) ?? null, fsi));
  return { revision, book, sentences, byId: new Map(sentences.map((s) => [s.id, s])) };
}
