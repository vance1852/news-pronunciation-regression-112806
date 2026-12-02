// 词表：把 fixture 的结构化 tokens、program.txt 的 DSL 登记行、
// 修订候选变更（candidateChanges）统一成带维度的发音规则，
// 并组装 rev1（核准基线）与 rev2（候选升级）两个版本。
//
// 规则维度：site（站名所属记者站/引述方站点）、speaker（说话人）、
// language（引述语种）、boundary（词边界用途：station/quote/word/any）。

import { tokenizeForm, parseProgram } from './dsl.mjs';
import { charList } from './phone.mjs';

export function ruleId(r) {
  return r.id;
}

function slug(s) {
  return String(s).replace(/\s+/g, '_').replace(/[^\w一-鿿-]/g, '');
}

let seq = 0;
function nextId(prefix) {
  seq += 1;
  return `${prefix}-${seq.toString(36)}`;
}

export function normalizeRule(input) {
  const form = input.form ?? input.text ?? '';
  const tokens = input.tokens ?? tokenizeForm(form);
  const phones = [...(input.phones ?? [])];
  if (!phones.length) throw new Error(`规则缺少 phones：${JSON.stringify(input)}`);
  const chars = charList(String(form).replace(/\s+/g, ''));
  if (phones.length !== chars.length && !input.lengthMismatchOk) {
    // 合成资料中读音按字对齐；长度不一致时保留信息但标记，供编译器报告。
    input._lengthMismatch = true;
  }
  return {
    id: input.id ?? nextId('rule'),
    origin: input.origin ?? 'unknown',
    revision: Number(input.revision ?? 1),
    site: input.site ?? null,           // east / north / public / null(通用)
    speaker: input.speaker ?? null,
    language: input.language ?? null,
    boundary: input.boundary ?? 'any',    // station | quote | word | any
    form: String(form),
    tokens: [...tokens],
    chars,
    phones,
    meaningId: input.meaningId ?? `${input.site ?? 'any'}:${tokens.join('')}`,
    note: input.note ?? null,
    lengthMismatch: Boolean(input._lengthMismatch),
  };
}

// 从交换资料构造词表与栏目策略。
export function buildWordbook(workspace) {
  const { scenario, programText } = workspace;
  const dsl = workspace.dsl ?? parseProgram(programText);

  const baseRules = [];
  const crossChecks = [];

  // 1) scenario.tokens —— 结构化公开词表（rev1 基线）
  scenario.tokens.forEach((t, i) => {
    baseRules.push(normalizeRule({
      id: `base-token-${i + 1}-${slug(t.form)}`,
      origin: 'scenario.tokens',
      revision: 1,
      site: t.site,
      boundary: 'any',
      form: t.form,
      tokens: tokenizeForm(t.form),
      phones: t.phones,
      meaningId: `word:${t.site}:${t.form}`,
    }));
  });

  // 2) program.txt 的 site/word 登记行 —— 与 tokens 交叉核对（同一合成资料的两种载体）
  for (const v of dsl.vocab) {
    const hit = baseRules.find((r) => r.site === v.site && r.form.replace(/\s/g, '') === v.form.replace(/\s/g, ''));
    if (!hit) {
      baseRules.push(normalizeRule({
        id: `dsl-vocab-L${v.lineNo}-${slug(v.form)}`,
        origin: 'program.txt:site-word',
        revision: 1,
        site: v.site,
        boundary: 'any',
        form: v.form,
        tokens: v.tokens,
        phones: v.phones,
      }));
      crossChecks.push({ line: v.lineNo, form: v.form, status: 'only-in-dsl' });
    } else {
      const samePhones = JSON.stringify(hit.phones) === JSON.stringify(v.phones);
      crossChecks.push({
        line: v.lineNo, form: v.form, status: samePhones ? 'consistent' : 'phone-mismatch',
        dslPhones: v.phones, tablePhones: hit.phones,
      });
      if (!samePhones) {
        throw new Error(`program.txt 第 ${v.lineNo} 行与 scenario.tokens 读音不一致：${v.form}`);
      }
    }
  }

  // 3) candidateChanges —— rev2 候选升级规则（叠加保留旧规则，形成多候选覆盖）
  const candidateRules = (scenario.candidateChanges ?? []).map((c, i) => normalizeRule({
    id: `candidate-rev${c.revision}-${c.site}-${c.boundary}-${i + 1}-${slug(c.form)}`,
    origin: 'scenario.candidateChanges',
    revision: c.revision,
    site: c.site,
    boundary: c.boundary,
    form: c.form,
    tokens: tokenizeForm(c.form),
    phones: c.phones,
    meaningId: `word:${c.site}:${c.form.replace(/\s/g, '')}`,
    note: c.note ?? null,
  }));

  // 4) 栏目认可的同音变体等价范围（按 context = "<site>/<boundary>" 限定）
  const equivalenceGroups = (scenario.approvedVariants ?? []).map((g, i) => ({
    id: `equiv-${i + 1}`,
    context: g.context,
    site: g.context.split('/')[0] ?? null,
    boundary: g.context.split('/')[1] ?? null,
    phones: [...g.phones],
    meaning: g.meaning ?? 'same-broadcast-meaning',
    source: 'scenario.approvedVariants',
  }));

  const mustDistinguish = (scenario.mustDistinguish ?? []).map((pair, i) => ({
    id: `distinguish-${i + 1}`,
    forms: [...pair],
  }));

  const endpoints = scenario.targets;

  // 5) 引述语段结构（结构化记录 + DSL 行互为印证）
  const quoteStructures = [];
  if (scenario.nestedQuote) {
    const nq = scenario.nestedQuote;
    quoteStructures.push({
      id: 'quote-nested-fixture',
      source: 'scenario.nestedQuote',
      speakerSite: nq.site ?? null,
      speaker: nq.speaker ?? null,
      quotedSite: nq.child?.site ?? nq.site ?? null,
      language: nq.language ?? null,
      tokens: nq.child?.tokens ?? [],
      depth: nq.depth ?? 1,
    });
  }
  for (const q of dsl.quotes) {
    const existing = quoteStructures.find((qs) => qs.quotedSite === q.quotedSite &&
      JSON.stringify(qs.tokens) === JSON.stringify(q.tokens));
    if (existing) {
      existing.dslLine = q.lineNo;
      existing.speakerSite = existing.speakerSite ?? q.speakerSite;
    } else {
      quoteStructures.push({
        id: `quote-dsl-L${q.lineNo}`,
        source: 'program.txt:speaker-quote',
        speakerSite: q.speakerSite,
        speaker: null,
        quotedSite: q.quotedSite,
        language: null,
        tokens: q.tokens,
        depth: 1,
        dslLine: q.lineNo,
      });
    }
  }

  const books = {
    rev1: { revision: 1, rules: baseRules, label: '核准基线（revision 1）' },
    rev2: { revision: 2, rules: [...baseRules, ...candidateRules], label: '候选升级（revision 2 = 基线 + candidateChanges）' },
  };

  return {
    baseRules,
    candidateRules,
    books,
    equivalenceGroups,
    mustDistinguish,
    endpoints,
    quoteStructures,
    crossChecks,
    dsl,
    slotCandidates: scenario.shapeSlots ?? {},
  };
}

// 词形（去空格）-> 所属站点索引（用于槽位/字面量展开时确定语境站点；
// public 普通词同样入索引，其规则在匹配时按通用规则处理）。
export function buildFormSiteIndex(rules) {
  const idx = new Map();
  for (const r of rules) {
    const compact = r.form.replace(/\s+/g, '');
    if (!idx.has(compact) && r.site) idx.set(compact, r.site);
  }
  return idx;
}

function tokensEqual(a, b) {
  return a.length === b.length && a.every((t, i) => t === b[i]);
}

// 边界/维度感知的规则匹配：token 序列必须逐词相等，
// 因此跨引语内层边界的连续整词条目不会匹配被拆开的引语 token。
export function ruleMatches(rule, ctx) {
  if (!tokensEqual(rule.tokens, ctx.tokens)) return false;
  if (rule.boundary && rule.boundary !== 'any' && rule.boundary !== ctx.boundary) return false;
  if (rule.site && rule.site !== 'public' && rule.site !== ctx.site) return false;
  if (rule.speaker && ctx.speaker && rule.speaker !== ctx.speaker) return false;
  if (rule.speaker && !ctx.speaker) return false; // 规则限定说话人时，语境必须给出说话人
  if (rule.language && rule.language !== ctx.language) return false;
  return true;
}

export function matchRules(rules, ctx) {
  return rules.filter((r) => ruleMatches(r, ctx));
}

// 字符对齐兜底：token 边界不同但字符序列一致时，可按字取得读音候选，
// 但保留原 token 边界（不把外层整词规则当成跨边界匹配）。
export function findCharacterAligned(rules, ctx) {
  const wantChars = charList(ctx.text ?? ctx.tokens.join(''));
  const wantCompact = wantChars.join('');
  const out = [];
  for (const r of rules) {
    const rCompact = r.chars.join('');
    if (rCompact !== wantCompact) continue;
    if (r.phones.length !== wantChars.length) continue;
    if (r.boundary && r.boundary !== 'any' && r.boundary !== ctx.boundary) continue;
    if (r.site && r.site !== 'public' && r.site !== ctx.site) continue;
    if (r.speaker && r.speaker !== ctx.speaker) continue;
    if (r.language && r.language !== ctx.language) continue;
    out.push({ rule: r, matchType: 'character-aligned' });
  }
  return out;
}

// 规则优先级评分：越具体（边界/站点/说话人/语种限定）越优先；同具体度时新版本优先。
export function specificityScore(r) {
  let s = 0;
  if (r.boundary && r.boundary !== 'any') s += 10;
  if (r.site && r.site !== 'public') s += 4;
  if (r.speaker) s += 2;
  if (r.language) s += 2;
  s += (r.revision ?? 1) * 1; // 版本仅在同具体度时起决定作用
  return s;
}

export function rankRules(matches) {
  return [...matches].sort((a, b) => {
    const sa = specificityScore(a);
    const sb = specificityScore(b);
    if (sb !== sa) return sb - sa;
    return a.id.localeCompare(b.id);
  });
}

// 查某语境下两个 phone 是否被栏目认可的等价组覆盖（上下文必须匹配）。
export function approvedEquivalenceFor(phoneA, phoneB, ctx, groups) {
  const contextKey = `${ctx.site ?? 'any'}/${ctx.boundary ?? 'any'}`;
  const candidates = groups.filter((g) =>
    g.context === contextKey ||
    (g.site === (ctx.site ?? g.site) && g.boundary === (ctx.boundary ?? g.boundary)));
  for (const g of candidates) {
    if (g.phones.includes(phoneA) && g.phones.includes(phoneB)) return g;
  }
  // 跨上下文但组本身声明为通配时（context 含 *）也接受
  for (const g of groups) {
    if (g.context.includes('*') && g.phones.includes(phoneA) && g.phones.includes(phoneB)) return g;
  }
  return null;
}

// 由认可等价组扩展候选读音（同播音含义的同音变体）。
export function expandEquivalentPhones(phones, ctx, groups) {
  const result = [];
  for (const g of groups) {
    const contextMatches = g.context === `${ctx.site ?? 'any'}/${ctx.boundary ?? 'any'}` ||
      (g.site === ctx.site && g.boundary === ctx.boundary) || g.context.includes('*');
    if (!contextMatches) continue;
    if (!g.phones.some((p) => phones.includes(p))) continue;
    const variants = g.phones.filter((p) => !phones.includes(p));
    for (const v of variants) {
      const idx = phones.findIndex((p) => g.phones.includes(p));
      const expanded = [...phones];
      if (idx >= 0) expanded[idx] = v;
      result.push({ phones: expanded, group: g });
    }
  }
  return result;
}
