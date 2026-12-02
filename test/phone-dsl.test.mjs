import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parsePhone, phoneCore, isMarkerOnlyDelta, diffPhoneSequences,
} from '../src/phone.mjs';
import {
  parseProgram, parseTemplateBody, normalizeShapePack, tokenizeForm,
} from '../src/dsl.mjs';

test('phone 解析：音节+声调+可选变体标记', () => {
  assert.deepEqual(parsePhone('qing1'), { raw: 'qing1', syllable: 'qing', tone: 1, marker: '' });
  assert.deepEqual(parsePhone('wan1a'), { raw: 'wan1a', syllable: 'wan', tone: 1, marker: 'a' });
  assert.equal(phoneCore('wan1a'), 'wan1');
  assert.equal(phoneCore('qing2'), 'qing2');
  assert.throws(() => parsePhone('qing'), /无法解析/);
});

test('逐字差异区分可听差异与纯标记差异', () => {
  const audible = diffPhoneSequences(['qing1', 'wan1'], ['qing2', 'wan1'], ['青', '湾']);
  assert.equal(audible[0].kind, 'audible');
  assert.equal(audible[0].char, '青');
  const marker = diffPhoneSequences(['qing1', 'wan1'], ['qing1', 'wan1a'], ['青', '湾']);
  assert.equal(marker[0].kind, 'marker');
  assert.equal(marker[0].char, '湾');
  assert.equal(isMarkerOnlyDelta('wan1', 'wan1a'), true);
  assert.equal(isMarkerOnlyDelta('qing1', 'qing2'), false);
});

test('DSL 词表行与引述行解析', () => {
  const text = [
    'site east word 青湾 phones qing1 wan1',
    'speaker north quote site east words 青 湾',
  ].join('\n');
  const dsl = parseProgram(text);
  assert.equal(dsl.vocab[0].site, 'east');
  assert.deepEqual(dsl.vocab[0].tokens, ['青湾']);
  assert.deepEqual(dsl.vocab[0].phones, ['qing1', 'wan1']);
  assert.deepEqual(dsl.quotes[0].tokens, ['青', '湾']);
  assert.equal(dsl.quotes[0].quotedSite, 'east');
  assert.equal(tokenizeForm('青 湾').length, 2);
});

test('模板 AST：槽位、pause、嵌套引语', () => {
  const ast = parseTemplateBody('station {place} says {quoteTone}');
  assert.deepEqual(ast.map((n) => n.kind), ['lit', 'slot', 'lit', 'slot']);
  assert.equal(ast[1].name, 'place');

  const close = parseTemplateBody('「不是」 pause {place}');
  assert.equal(close[0].kind, 'quote');
  assert.equal(close[0].inner[0].text, '不是');
  assert.equal(close[1].kind, 'pause');
  assert.equal(close[2].name, 'place');

  const nested = parseTemplateBody('「引述 「内层」 」');
  assert.equal(nested[0].kind, 'quote');
  const innerQuote = nested[0].inner.find((n) => n.kind === 'quote');
  assert.ok(innerQuote);
  assert.equal(innerQuote.inner[0].text, '内层');
});

test('稿型包归一化校验槽位 body', () => {
  const pack = normalizeShapePack({
    packId: 'p1',
    slotCandidates: { place: ['青湾'] },
    shapes: [{ name: 's1', at: '{site}', body: 'x {place}' }],
  });
  assert.equal(pack.shapes[0].at.kind, 'slot');
  assert.equal(pack.shapes[0].ast[1].name, 'place');
  assert.throws(() => normalizeShapePack({ shapes: [{ name: 'x' }] }), /name\/body/);
});
