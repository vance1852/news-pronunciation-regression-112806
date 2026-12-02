// 交接源文本 program.txt 的行式 DSL 与稿型模板 AST 解析。
//
// 行类型：
//   site <site> word <form...> phones <phone...>   词表登记
//   speaker <speakerSite> quote site <quotedSite> words <token...>  引述语段结构
//   shape <name> at <{slot}|literal> = <template body>             稿型
//
// 模板 body 是空白分隔的原子序列：
//   {slot}        槽位引用（封闭候选集在数据中给出）
//   pause         显式词间停顿标记
//   「...」        引语字面量（内部可再含槽位/嵌套引语）
//   其它 token     结构/连接文字（不进入音素编译范围，保留在脚本线性文本里）

export class DslError extends Error {}

export function tokenizeForm(form) {
  // 显式空格表示词边界；无空格的中文业务词整体是一个 token（读音按字对齐）。
  return String(form).trim().split(/\s+/).filter(Boolean);
}

// 解析模板正文为 AST 原子数组。支持 「」 嵌套与括号内的 {slot}。
export function parseTemplateBody(body) {
  const nodes = [];
  let i = 0;
  const s = String(body);
  while (i < s.length) {
    const ch = s[i];
    if (/\s/.test(ch)) { i += 1; continue; }
    if (ch === '「') {
      let depth = 1;
      let j = i + 1;
      for (; j < s.length; j += 1) {
        if (s[j] === '「') depth += 1;
        else if (s[j] === '」') {
          depth -= 1;
          if (depth === 0) break;
        }
      }
      if (depth !== 0) throw new DslError(`引语括号不配对：${body}`);
      const inner = s.slice(i + 1, j);
      nodes.push({ kind: 'quote', raw: s.slice(i, j + 1), inner: parseTemplateBody(inner) });
      i = j + 1;
      continue;
    }
    // 读到下一个空白或引语括号为止
    let j = i;
    while (j < s.length && !/\s/.test(s[j]) && s[j] !== '「' && s[j] !== '」') j += 1;
    const tok = s.slice(i, j);
    if (tok === 'pause') {
      nodes.push({ kind: 'pause' });
    } else {
      const m = /^\{([A-Za-z_][\w]*)\}$/.exec(tok);
      if (m) nodes.push({ kind: 'slot', name: m[1] });
      else nodes.push({ kind: 'lit', text: tok });
    }
    i = j;
  }
  return nodes;
}

export function astSlotNames(nodes) {
  const names = new Set();
  const walk = (list) => {
    for (const n of list) {
      if (n.kind === 'slot') names.add(n.name);
      if (n.kind === 'quote') walk(n.inner);
    }
  };
  walk(nodes);
  return [...names];
}

export function astLinearText(nodes, assignments = {}) {
  const out = [];
  for (const n of nodes) {
    if (n.kind === 'pause') out.push('␣PAUSE␣');
    else if (n.kind === 'slot') out.push(assignments[n.name] ?? `{${n.name}}`);
    else if (n.kind === 'quote') out.push(`「${astLinearText(n.inner, assignments)}」`);
    else out.push(n.text);
  }
  return out.join(' ').replace(/\s+/g, ' ').trim();
}

export function parseProgram(text) {
  const lines = String(text).split(/\r?\n/);
  const vocab = [];
  const quotes = [];
  const shapes = [];
  const parseErrors = [];

  lines.forEach((raw, idx) => {
    const lineNo = idx + 1;
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith('//')) return;

    let m = /^site\s+(\S+)\s+word\s+(.+?)\s+phones\s+(\S+(?:\s+\S+)*)\s*$/.exec(line);
    if (m) {
      const [, site, formPart, phonesPart] = m;
      const form = formPart.trim();
      vocab.push({
        kind: 'vocab', lineNo, sourceLine: line,
        site,
        form,
        tokens: tokenizeForm(form),
        phones: phonesPart.split(/\s+/).filter(Boolean),
      });
      return;
    }

    m = /^speaker\s+(\S+)\s+quote\s+site\s+(\S+)\s+words\s+(.+?)\s*$/.exec(line);
    if (m) {
      const [, speakerSite, quotedSite, wordsPart] = m;
      quotes.push({
        kind: 'quoteDirective', lineNo, sourceLine: line,
        speakerSite,
        quotedSite,
        tokens: wordsPart.split(/\s+/).filter(Boolean),
      });
      return;
    }

    m = /^shape\s+([A-Za-z_][\w]*)\s+at\s+(.+?)\s*=\s*(.+?)\s*$/.exec(line);
    if (m) {
      const [, name, atExpr, body] = m;
      let at;
      const sm = /^\{([A-Za-z_][\w]*)\}$/.exec(atExpr.trim());
      if (sm) at = { kind: 'slot', name: sm[1] };
      else at = { kind: 'lit', value: atExpr.trim() };
      shapes.push({
        kind: 'shape', lineNo, sourceLine: line,
        name, at,
        bodyText: body,
        ast: parseTemplateBody(body),
        source: 'program.txt',
      });
      return;
    }

    parseErrors.push({ lineNo, line, reason: '无法识别的 DSL 行' });
  });

  return { vocab, quotes, shapes, parseErrors };
}

// 把 JSON 稿型包（编辑导入的下一套稿型）归一化为与 parseProgram 相同的 shape 结构。
export function normalizeShapePack(pack, sourceName = 'shape-pack.json') {
  if (!pack || !Array.isArray(pack.shapes)) {
    throw new DslError('稿型包必须包含 shapes 数组');
  }
  const shapes = pack.shapes.map((s, i) => {
    if (!s || typeof s.name !== 'string' || typeof s.body !== 'string') {
      throw new DslError(`稿型包第 ${i + 1} 个稿型缺少 name/body`);
    }
    const atExpr = s.at ?? '';
    let at;
    const sm = /^\{([A-Za-z_][\w]*)\}$/.exec(String(atExpr).trim());
    if (sm) at = { kind: 'slot', name: sm[1] };
    else if (atExpr) at = { kind: 'lit', value: String(atExpr).trim() };
    else at = { kind: 'none' };
    return {
      kind: 'shape',
      lineNo: i + 1,
      sourceLine: `${s.name} at ${atExpr} = ${s.body}`,
      name: s.name,
      at,
      bodyText: s.body,
      ast: parseTemplateBody(s.body),
      source: sourceName,
    };
  });
  return {
    packId: pack.packId ?? sourceName,
    description: pack.description ?? '',
    slotCandidates: pack.slotCandidates ?? {},
    shapes,
  };
}
