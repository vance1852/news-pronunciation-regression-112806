// 播音端适配与听审约束：
// - tv：接受音素与词间停顿，能力表 targets.tv.phones / pause=true
// - review（简易回听端）：只能用公开读音表 targets.review.phones，pause=false，
//   自带 substitutions 只是设备声明的替换能力；任何替换仍须落在栏目认可等价范围，
//   且不得让 mustDistinguish 的地名合读、不得让否定词或边界停顿消失。

import { approvedEquivalenceFor } from './wordbook.mjs';
import { diffPhoneSequences, phoneCore } from './phone.mjs';

export function surfacePhone(phone, endpoint) {
  const accepted = endpoint.phones ?? [];
  if (accepted.includes(phone)) return phone;
  const sub = (endpoint.substitutions ?? []).find(([from]) => from === phone);
  if (sub && accepted.includes(sub[1])) return sub[1];
  return null;
}

// 带栏目策略的适配：优先直读，其次端声明替换（校验等价范围），
// 再其次栏目认可等价组（要求替换目标在端能力表内）。
export function adaptPhone(phone, endpoint, ctx, groups) {
  const accepted = endpoint.phones ?? [];
  if (accepted.includes(phone)) return { ok: true, phone, path: 'direct', policyApproved: true };

  const sub = (endpoint.substitutions ?? []).find(([from]) => from === phone);
  if (sub) {
    const [from, to] = sub;
    if (accepted.includes(to)) {
      const g = approvedEquivalenceFor(from, to, ctx, groups)
        ?? approvedEquivalenceFor(to, from, ctx, groups);
      return {
        ok: true, phone: to, path: 'endpoint-substitution',
        policyApproved: Boolean(g), group: g ?? null,
      };
    }
    return { ok: false, phone: null, path: 'endpoint-substitution', reason: `替换目标 ${to} 不在端能力表` };
  }

  for (const g of groups ?? []) {
    const ctxOk = g.context === `${ctx.site ?? 'any'}/${ctx.boundary ?? 'any'}`
      || (g.site === ctx.site && g.boundary === ctx.boundary)
      || String(g.context).includes('*');
    if (!ctxOk || !g.phones.includes(phone)) continue;
    const target = g.phones.find((p) => p !== phone && accepted.includes(p));
    if (target) {
      return { ok: true, phone: target, path: 'column-equivalence', policyApproved: true, group: g };
    }
  }
  return { ok: false, phone: null, path: 'none', reason: '端能力表无此音素，且无栏目认可等价路径' };
}

// 渲染单个编译句。choices: Map<spanId, candidateId> 用于寻找替代路线。
export function renderSentence(compiled, endpoint, groups, choices = null) {
  const outEvents = [];
  const adaptations = [];
  const findings = [];

  const candidateFor = (ev) => {
    const res = ev.resolution;
    const forced = choices?.get(ev.spanId);
    return res.candidates.find((c) => c.candidateId === forced)
      ?? res.candidates.find((c) => c.candidateId === res.selectedCandidateId)
      ?? res.selected;
  };

  for (const ev of compiled.events) {
    if (ev.kind === 'pause') {
      if (endpoint.pause) {
        outEvents.push({ kind: 'pause', marker: 'PAUSE' });
      } else {
        findings.push({
          code: 'boundary-pause-unsupported', severity: 'block',
          endpoint: endpoint.id, sentenceId: compiled.id,
          message: `播音端 ${endpoint.id} 不支持词间停顿标记，显式停顿将消失`,
        });
        outEvents.push({ kind: 'pause', marker: 'PAUSE', dropped: true });
      }
      continue;
    }
    if (ev.kind === 'quote-mark') {
      outEvents.push({ kind: 'quote-mark', mark: ev.mark });
      continue;
    }
    if (ev.kind === 'text') {
      outEvents.push({ kind: 'text', text: ev.text });
      continue;
    }
    if (ev.kind !== 'word') continue;

    const cand = candidateFor(ev);
    if (!cand) {
      findings.push({ code: 'unresolved-span', severity: 'block', endpoint: endpoint.id, sentenceId: compiled.id, word: ev.text });
      continue;
    }
    const phonesOut = [];
    cand.phones.forEach((phone, i) => {
      const a = adaptPhone(phone, endpoint, ev.context, groups);
      phonesOut.push(a.phone ?? `?${phone}`);
      if (a.path !== 'direct') {
        adaptations.push({
          spanId: ev.spanId, word: ev.text, char: ev.chars?.[i] ?? null,
          from: phone, to: a.phone, path: a.path, policyApproved: a.policyApproved,
          groupId: a.group?.id ?? null,
        });
      }
      if (!a.ok) {
        findings.push({
          code: 'phone-unsupported', severity: 'block', endpoint: endpoint.id, sentenceId: compiled.id,
          word: ev.text, char: ev.chars?.[i] ?? null, phone, context: ev.context,
          message: `音素 ${phone}（${ev.text}${ev.chars?.[i] ? ` 第 ${i + 1} 字「${ev.chars[i]}」` : ''}）在 ${endpoint.id} 无法表示`,
        });
      } else if (a.path === 'endpoint-substitution' && !a.policyApproved) {
        findings.push({
          code: 'unapproved-substitution', severity: 'block', endpoint: endpoint.id, sentenceId: compiled.id,
          word: ev.text, char: ev.chars?.[i] ?? null, from: phone, to: a.phone,
          context: ev.context,
          message: `端 ${endpoint.id} 声明替换 ${phone}→${a.phone}，但该替换不在栏目认可发音等价范围（${ev.context.site}/${ev.context.boundary}）`,
        });
      }
    });
    outEvents.push({
      kind: 'word', spanId: ev.spanId, text: ev.text,
      phones: phonesOut, sourcePhones: cand.phones,
      candidateId: cand.candidateId, ruleId: cand.ruleId, matchType: cand.matchType,
    });
  }

  const phoneLine = outEvents
    .map((e) => (e.kind === 'pause' ? (e.dropped ? '' : 'PAUSE') : e.kind === 'word' ? e.phones.join(' ') : ''))
    .filter(Boolean)
    .join(' ').replace(/\s+/g, ' ').trim();
  const previewLine = outEvents
    .map((e) => (e.kind === 'pause' ? 'PAUSE' : e.kind === 'word' ? e.phones.join(' ') : ''))
    .filter(Boolean).join(' ');

  return {
    sentenceId: compiled.id,
    endpointId: endpoint.id,
    events: outEvents,
    phoneLine,
    previewLine,
    adaptations,
    findings,
    blocking: findings.filter((f) => f.severity === 'block'),
    renderable: findings.filter((f) => f.severity === 'block').length === 0,
  };
}

// 为受阻句子寻找“合格替代路线”：逐个 span 换用其它已登记候选，
// 找到在该端无阻断发现的整句渲染（封闭候选集内的替代，不新造读音）。
export function findSafeAlternative(compiled, endpoint, groups) {
  const wordEvents = compiled.events.filter((e) => e.kind === 'word' && e.resolution);
  const attempts = [];
  for (const ev of wordEvents) {
    const currentId = ev.resolution.selectedCandidateId;
    for (const cand of ev.resolution.candidates) {
      if (cand.candidateId === currentId) continue;
      const choices = new Map([[ev.spanId, cand.candidateId]]);
      const render = renderSentence(compiled, endpoint, groups, choices);
      attempts.push({ spanId: ev.spanId, candidate: cand, render });
    }
  }
  const safe = attempts.filter((a) => a.render.renderable);
  // 优先选择仍保留原听感核（只换标记/旧规则）的路线
  safe.sort((a, b) => {
    const coreA = a.candidate.phones.map(phoneCore).join(' ');
    const coreB = b.candidate.phones.map(phoneCore).join(' ');
    const sel = compiled.events.find((e) => e.spanId === a.spanId);
    const selCand = sel.resolution.candidates.find((c) => c.candidateId === sel.resolution.selectedCandidateId);
    const coreSel = selCand.phones.map(phoneCore).join(' ');
    return Number(coreB === coreSel) - Number(coreA === coreSel);
  });
  return safe[0] ?? null;
}

function spansByCompactText(compiledSentences) {
  const map = new Map();
  for (const s of compiledSentences) {
    for (const ws of s.wordSpans) {
      const compact = ws.text.replace(/\s+/g, '');
      const sel = ws.resolution.candidates.find((c) => c.candidateId === ws.resolution.selectedCandidateId);
      if (!sel) continue;
      if (!map.has(compact)) map.set(compact, []);
      map.get(compact).push({ sentenceId: s.id, span: ws, candidate: sel });
    }
  }
  return map;
}

// 批次级 mustDistinguish 合读检测。
export function analyzeMustDistinguish(compiledSentences, endpoint, wordbook) {
  const findings = [];
  const index = spansByCompactText(compiledSentences);
  for (const pair of wordbook.mustDistinguish) {
    const [formA, formB] = pair.forms;
    const occA = index.get(formA) ?? [];
    const occB = index.get(formB) ?? [];
    if (!occA.length || !occB.length) continue;

    // 取两种地名各自的代表读音（同形式在不同语境可能有不同规则，逐对检查）
    for (const a of occA) {
      for (const b of occB) {
        const charsA = Array.from(formA);
        const diffs = diffPhoneSequences(a.candidate.phones, b.candidate.phones, charsA);
        const contrasts = diffs.filter((d) => d.kind === 'audible');
        for (const d of contrasts) {
          const phoneA = a.candidate.phones[d.index];
          const phoneB = b.candidate.phones[d.index];
          const surfA = surfacePhone(phoneA, endpoint);
          const surfB = surfacePhone(phoneB, endpoint);
          const declaredSub = (endpoint.substitutions ?? []).find(([f, t]) =>
            (f === phoneA && t === phoneB) || (f === phoneB && t === phoneA));
          const mergedByAdaptation = surfA && surfB && surfA === surfB;
          if (mergedByAdaptation || declaredSub) {
            const ctx = b.span.context;
            const policyG = approvedEquivalenceFor(phoneA, phoneB, ctx, wordbook.equivalenceGroups)
              ?? approvedEquivalenceFor(phoneB, phoneA, ctx, wordbook.equivalenceGroups);
            findings.push({
              code: 'must-distinguish-collapse',
              severity: 'block',
              endpoint: endpoint.id,
              pair: [formA, formB],
              contrastChar: d.char ?? charsA[d.index] ?? null,
              charIndex: d.index,
              readingA: { form: formA, phone: phoneA, occurrence: a.sentenceId, ruleId: a.candidate.ruleId },
              readingB: { form: formB, phone: phoneB, occurrence: b.sentenceId, ruleId: b.candidate.ruleId },
              surfaceA: surfA, surfaceB: surfB,
              declaredSubstitution: declaredSub ? [declaredSub[0], declaredSub[1]] : null,
              policyApproved: Boolean(policyG),
              policyGroupId: policyG?.id ?? null,
              affectedSentenceIds: [...new Set([a.sentenceId, b.sentenceId])],
              misheard: { wouldHear: formA, spoken: formB, note: `${formB} 在 ${endpoint.id} 上会被听成 ${formA}` },
              message: `必须听出区别的地名 ${formA}（${phoneA}）与 ${formB}（${phoneB}）在 ${endpoint.id} 上${declaredSub ? ` 经声明替换 ${declaredSub[0]}→${declaredSub[1]} ` : ' 适配后 '}合读；该替换${policyG ? '在认可范围内' : '不在栏目认可等价范围'}`,
            });
          }
        }
      }
    }
  }
  // 去重（同一 pair/endpoint/char/替换多条 occurrence 对合并，合并受影响句）
  const merged = new Map();
  for (const f of findings) {
    const k = `${f.endpoint}|${f.pair.join('~')}|${f.charIndex}|${f.declaredSubstitution?.join('>') ?? ''}`;
    if (!merged.has(k)) merged.set(k, f);
    else {
      const old = merged.get(k);
      old.affectedSentenceIds = [...new Set([...old.affectedSentenceIds, ...f.affectedSentenceIds])];
    }
  }
  return [...merged.values()];
}

// 否定词等受保护词在端侧的可表示性检查（防止替换让否定词消失/不可读）。
export function analyzeProtectedWords(compiledSentences, endpoint, groups, protectedWords) {
  const findings = [];
  const index = spansByCompactText(compiledSentences);
  for (const word of protectedWords) {
    const occ = index.get(word) ?? [];
    if (!occ.length) continue;
    for (const o of occ) {
      o.candidate.phones.forEach((phone, i) => {
        const a = adaptPhone(phone, endpoint, o.span.context, groups);
        if (!a.ok) {
          findings.push({
            code: 'protected-word-unrepresentable', severity: 'block', endpoint: endpoint.id,
            word, char: o.span.chars?.[i] ?? null, phone, sentenceId: o.sentenceId,
            message: `受保护否定词「${word}」的音素 ${phone} 在 ${endpoint.id} 无公开读音/认可替换，否定语义可能消失`,
          });
        }
      });
    }
  }
  return findings;
}

// 汇总一个端对整批编译句的渲染与约束分析。
export function analyzeEndpoint(compiledSentences, endpoint, wordbook, protectedWords = ['不是']) {
  const renders = compiledSentences.map((c) => renderSentence(c, endpoint, wordbook.equivalenceGroups));
  const collapse = analyzeMustDistinguish(compiledSentences, endpoint, wordbook);
  const protectedFindings = analyzeProtectedWords(compiledSentences, endpoint, wordbook.equivalenceGroups, protectedWords);
  const pauseFindings = renders.flatMap((r) => r.findings.filter((f) => f.code === 'boundary-pause-unsupported'));
  const unapproved = renders.flatMap((r) => r.findings.filter((f) => f.code === 'unapproved-substitution'));
  const unsupported = renders.flatMap((r) => r.findings.filter((f) => f.code === 'phone-unsupported'));
  return {
    endpoint: endpoint.id,
    profile: endpoint,
    renders,
    findings: [...collapse, ...protectedFindings, ...pauseFindings, ...unapproved, ...unsupported],
    collapseFindings: collapse,
    protectedFindings,
    pauseFindings,
  };
}
