// 音素标记核心：phone = 演练音节标识 + 声调数字 + 可选变体标记字母。
// 例如 qing1 -> { syllable:'qing', tone:1, marker:'' }
//      wan1a  -> { syllable:'wan',  tone:1, marker:'a' }
// 听感核心只看音节与声调；尾部标记是词表/变体记号，不改变演练读音核心。

const PHONE_RE = /^([a-z]+)([0-9]+)([a-z]*)$/;

export function parsePhone(phone) {
  if (typeof phone !== 'string') {
    throw new TypeError(`音素必须是字符串，收到 ${JSON.stringify(phone)}`);
  }
  const m = PHONE_RE.exec(phone.trim());
  if (!m) throw new Error(`无法解析音素标记：${JSON.stringify(phone)}（期望 <音节><声调数字>[<变体字母>]）`);
  return { raw: phone.trim(), syllable: m[1], tone: Number(m[2]), marker: m[3] };
}

export function phoneCore(phone) {
  const p = parsePhone(phone);
  return `${p.syllable}${p.tone}`;
}

export function sameAudibleCore(a, b) {
  return phoneCore(a) === phoneCore(b);
}

export function isMarkerOnlyDelta(a, b) {
  const pa = parsePhone(a);
  const pb = parsePhone(b);
  return pa.syllable === pb.syllable && pa.tone === pb.tone && pa.marker !== pb.marker;
}

export function phoneSequenceKey(phones) {
  return (phones || []).join(' ');
}

// 按字（Unicode 码位）对齐两个等长读音序列，返回逐字差异。
// formChars 可选：给出每个音素对应的字，用于“差异落在哪些字”。
export function diffPhoneSequences(before, after, formChars = null) {
  const a = before || [];
  const b = after || [];
  const len = Math.max(a.length, b.length);
  const diffs = [];
  for (let i = 0; i < len; i += 1) {
    const x = a[i] ?? null;
    const y = b[i] ?? null;
    if (x === y) continue;
    let kind = 'missing';
    if (x && y) {
      const px = parsePhone(x);
      const py = parsePhone(y);
      if (px.syllable !== py.syllable || px.tone !== py.tone) kind = 'audible';
      else kind = 'marker';
    }
    diffs.push({
      index: i,
      char: formChars?.[i] ?? null,
      before: x,
      after: y,
      kind, // audible = 听得出区别；marker = 仅变体/标记；missing = 长度不齐
    });
  }
  return diffs;
}

export function charList(text) {
  return Array.from(text || '');
}
