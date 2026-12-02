// 稿型展开：把稿型 AST 与“封闭候选集”枚举成具体待播句（业务输入之外不枚举）。
// 另外把词表中的引述语段结构（nestedQuote / DSL quote 行）构造成编译单元。

import { astSlotNames, astLinearText } from './dsl.mjs';

export function sentenceKey(parts) {
  // 稳定键：shape 名 + 生产站点(at) + 各槽位赋值（at 槽已由 anchorSite 承载，不重复）
  const exclude = new Set(parts.excludeKeys ?? []);
  const entries = Object.entries(parts.assignments ?? {})
    .filter(([k, v]) => v !== null && v !== undefined && v !== '' && !exclude.has(k))
    .sort(([a], [b]) => a.localeCompare(b));
  const at = parts.anchorSite ? `@${parts.anchorSite}` : '';
  return [parts.shapeName ?? 'quote', at, ...entries.map(([k, v]) => `${k}=${v}`)].join('|');
}

// 核准记录 -> 与编译单元一致的键（记录字段 site 对应稿型 at 语境）。
export function approvalKey(a) {
  const assignments = {};
  for (const k of ['place', 'quoteTone', 'speaker', 'quoteSite', 'quoteWords', 'language']) {
    if (a[k] !== undefined && a[k] !== null && a[k] !== '') assignments[k] = a[k];
  }
  return sentenceKey({
    shapeName: a.shape ?? a.shapeName,
    anchorSite: a.site ?? a.anchorSite ?? null,
    assignments,
  });
}

function cartesian(lists) {
  const keys = Object.keys(lists);
  let combos = [{}];
  for (const k of keys) {
    const next = [];
    for (const combo of combos) {
      for (const v of lists[k]) next.push({ ...combo, [k]: v });
    }
    combos = next;
  }
  return combos;
}

// 枚举一个稿型包下的全部句子。候选集只来自 pack.slotCandidates（数据给定的封闭集）。
export function enumerateShapeSentences(pack) {
  const candidates = pack.slotCandidates ?? {};
  const units = [];
  for (const shape of pack.shapes) {
    const slotNames = new Set(astSlotNames(shape.ast));
    if (shape.at?.kind === 'slot') slotNames.add(shape.at.name);

    const lists = {};
    for (const name of slotNames) {
      const vals = candidates[name];
      if (!Array.isArray(vals) || vals.length === 0) {
        throw new Error(`稿型 ${shape.name} 的槽位 {${name}} 没有封闭候选集，拒绝枚举（仅限业务输入）`);
      }
      lists[name] = vals.map((v) => (typeof v === 'string' ? v : JSON.stringify(v)));
    }

    for (const assignments of cartesian(lists)) {
      const atSlotName = shape.at?.kind === 'slot' ? shape.at.name : null;
      const anchorSite = shape.at?.kind === 'lit'
        ? shape.at.value
        : (atSlotName ? assignments[atSlotName] : null);
      const id = sentenceKey({
        shapeName: shape.name,
        anchorSite,
        assignments,
        excludeKeys: atSlotName ? [atSlotName] : [],
      });
      units.push({
        kind: 'shape',
        id,
        shapeName: shape.name,
        shapeSource: shape.source,
        at: shape.at,
        anchorSite,
        assignments,
        ast: shape.ast,
        bodyText: shape.bodyText,
        text: astLinearText(shape.ast, assignments),
      });
    }
  }
  return units;
}

// 引述语段结构 -> 编译单元（带嵌套语境与内层 token 边界）。
export function quoteStructureToUnit(q) {
  const tokens = q.tokens ?? [];
  return {
    kind: 'quote',
    id: `quote:${q.id}`,
    shapeName: 'nested-quote',
    quoteStructureId: q.id,
    source: q.source,
    speakerSite: q.speakerSite ?? null,
    speaker: q.speaker ?? null,
    language: q.language ?? null,
    anchorSite: q.speakerSite ?? null, // 说话人所属站点（外层播报语境）
    quotedSite: q.quotedSite ?? null,  // 被引述记者站（内层读法归属）
    tokens,
    text: tokens.join(''),
    assignments: {},
    // 一个引语内容 span，内部 token 边界必须保留
    quoteSpan: {
      text: tokens.join(''),
      tokens: [...tokens],
      internalBoundaries: tokens.length - 1,
      context: {
        site: q.quotedSite ?? null,
        boundary: 'quote',
        speaker: q.speaker ?? null,
        language: q.language ?? null,
        depth: q.depth ?? 1,
        speakerSite: q.speakerSite ?? null,
      },
    },
  };
}

export function buildUniverse(wordbook, pack = null) {
  const activePack = pack ?? {
    packId: 'program.txt',
    slotCandidates: wordbook.slotCandidates,
    shapes: wordbook.dsl.shapes,
  };
  const shapeUnits = enumerateShapeSentences(activePack);
  const quoteUnits = wordbook.quoteStructures.map(quoteStructureToUnit);
  return { pack: activePack, shapeUnits, quoteUnits, units: [...shapeUnits, ...quoteUnits] };
}
