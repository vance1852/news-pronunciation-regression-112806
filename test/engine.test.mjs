import test from 'node:test';
import assert from 'node:assert/strict';
import { parseProgram } from '../src/dsl.mjs';
import { buildWordbook, ruleMatches } from '../src/wordbook.mjs';
import { buildUniverse } from '../src/shapes.mjs';
import { compileUniverse } from '../src/compile.mjs';
import { compareUniverses } from '../src/compare.mjs';
import { adaptPhone, analyzeProtectedWords } from '../src/endpoints.mjs';

function harness({ program, scenario }) {
  const dsl = parseProgram(program);
  const wb = buildWordbook({ scenario, programText: program, dsl });
  const universe = buildUniverse(wb);
  return { wb, universe };
}

const baseScenario = (over = {}) => ({
  tokens: [
    { form: '青湾', site: 'east', phones: ['qing1', 'wan1'] },
    { form: '清湾', site: 'north', phones: ['qing2', 'wan1'] },
    { form: '不是', site: 'public', phones: ['bu2', 'shi4'] },
  ],
  shapeSlots: { site: ['east', 'north'], place: ['青湾', '清湾'] },
  targets: {
    tv: { phones: ['qing1', 'qing2', 'wan1', 'bu2', 'shi4'], pause: true },
    review: { phones: ['qing1', 'wan1', 'bu2', 'shi4'], pause: false, substitutions: [['qing2', 'qing1']] },
  },
  approvedVariants: [{ context: 'east/station', phones: ['wan1', 'wan1a'] }],
  mustDistinguish: [['青湾', '清湾']],
  ...over,
});

test('站名按所属记者站本地读法，不被播报站点覆盖', () => {
  const program = [
    'site east word 青湾 phones qing1 wan1',
    'site north word 清湾 phones qing2 wan1',
    'shape lead at {site} = station {place}',
  ].join('\n');
  const { wb, universe } = harness({ program, scenario: baseScenario() });
  const rev1 = compileUniverse(universe, wb, 'rev1');
  const northAnchorEastName = rev1.byId.get('lead|@north|place=青湾');
  const eastAnchorNorthName = rev1.byId.get('lead|@east|place=清湾');
  assert.deepEqual(northAnchorEastName.intentPhones, ['qing1', 'wan1']);
  assert.deepEqual(eastAnchorNorthName.intentPhones, ['qing2', 'wan1']);
});

test('嵌套引语：外层连续词条不吞内层边界，rev1 同字对齐保留对方读法', () => {
  const program = [
    'site east word 青湾 phones qing1 wan1',
    'speaker north quote site east words 青 湾',
  ].join('\n');
  const { wb, universe } = harness({ program, scenario: baseScenario({ shapeSlots: {} }) });
  assert.equal(universe.units.length, 1);
  assert.equal(universe.units[0].kind, 'quote');
  const rev1 = compileUniverse(universe, wb, 'rev1');
  const q = rev1.sentences[0];
  assert.deepEqual(q.intentPhones, ['qing1', 'wan1']);
  const ev = q.events[0];
  assert.deepEqual(ev.tokens, ['青', '湾']);
  assert.equal(ev.internalBoundaries, 1);
  assert.equal(ev.resolution.candidates[0].matchType, 'character-aligned');
});

test('rev2 引语新词条制造可听差异，比较器定位到字与词条', () => {
  const program = [
    'site east word 青湾 phones qing1 wan1',
    'speaker north quote site east words 青 湾',
  ].join('\n');
  const scenario = baseScenario({
    shapeSlots: {},
    candidateChanges: [
      { revision: 2, site: 'east', boundary: 'quote', form: '青 湾', phones: ['qing2', 'wan1'] },
    ],
  });
  const { wb, universe } = harness({ program, scenario });
  const rev1 = compileUniverse(universe, wb, 'rev1');
  const rev2 = compileUniverse(universe, wb, 'rev2');
  const cmp = compareUniverses(rev1, rev2, wb);
  const row = cmp.rows[0];
  assert.equal(row.worstClass, 'audible-change');
  assert.equal(row.bucket, 'reaudit');
  const d = row.spanChanges[0].charDiffs[0];
  assert.equal(d.char, '青');
  assert.equal(d.before, 'qing1');
  assert.equal(d.after, 'qing2');
  assert.ok(d.beforeRuleId.includes('base-token'));
  assert.ok(d.afterRuleId.includes('candidate-rev2'));
});

test('规则维度：说话人与引述语种隔离', () => {
  const langRule = {
    id: 'r-lang', tokens: ['问候'], boundary: 'quote', site: 'east',
    speaker: null, language: 'minlang',
  };
  assert.equal(ruleMatches(langRule, { tokens: ['问候'], boundary: 'quote', site: 'east', language: 'minlang' }), true);
  assert.equal(ruleMatches(langRule, { tokens: ['问候'], boundary: 'quote', site: 'east', language: 'zh' }), false);

  const speakerRule = {
    id: 'r-spk', tokens: ['青', '湾'], boundary: 'quote', site: 'east',
    speaker: 'N1', language: null,
  };
  assert.equal(ruleMatches(speakerRule, { tokens: ['青', '湾'], boundary: 'quote', site: 'east', speaker: 'N1' }), true);
  assert.equal(ruleMatches(speakerRule, { tokens: ['青', '湾'], boundary: 'quote', site: 'east', speaker: 'N2' }), false);
});

test('端适配：认可等价走栏目组，未认可的端替换被标记', () => {
  const groups = [{ id: 'g1', context: 'east/station', site: 'east', boundary: 'station', phones: ['wan1', 'wan1a'] }];
  const tv = { id: 'tv', phones: ['qing1', 'qing2', 'wan1'], pause: true };
  const review = { id: 'review', phones: ['qing1', 'wan1'], pause: false, substitutions: [['qing2', 'qing1']] };

  const ok = adaptPhone('wan1a', tv, { site: 'east', boundary: 'station' }, groups);
  assert.equal(ok.ok, true);
  assert.equal(ok.phone, 'wan1');
  assert.equal(ok.path, 'column-equivalence');
  assert.equal(ok.policyApproved, true);

  const risky = adaptPhone('qing2', review, { site: 'north', boundary: 'station' }, groups);
  assert.equal(risky.phone, 'qing1');
  assert.equal(risky.path, 'endpoint-substitution');
  assert.equal(risky.policyApproved, false);

  const missing = adaptPhone('zz9', review, { site: 'public', boundary: 'word' }, groups);
  assert.equal(missing.ok, false);
});

test('受保护否定词音素不可表示时报告消失风险', () => {
  const fakeCompiled = [{
    id: 's1',
    wordSpans: [{
      text: '不是', chars: ['不', '是'], context: { site: 'public', boundary: 'word' },
      resolution: { selectedCandidateId: 'c1', candidates: [{ candidateId: 'c1', phones: ['bu9', 'shi4'], ruleId: 'r' }] },
    }],
  }];
  const findings = analyzeProtectedWords(fakeCompiled, { id: 'review', phones: ['shi4'] }, [], ['不是']);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].code, 'protected-word-unrepresentable');
  assert.equal(findings[0].word, '不是');
  assert.equal(findings[0].phone, 'bu9');
});

test('无等价组背书的标记变化归类为纯标记变化', () => {
  const program = 'shape read at public = {place}';
  const scenario = baseScenario({
    shapeSlots: { place: ['码表'] },
    tokens: [{ form: '码表', site: 'public', phones: ['ma3', 'biao3'] }],
    candidateChanges: [
      { revision: 2, site: 'public', boundary: 'station', form: '码表', phones: ['ma3', 'biao3a'] },
    ],
    approvedVariants: [],
    mustDistinguish: [],
  });
  const { wb, universe } = harness({ program, scenario });
  const rev1 = compileUniverse(universe, wb, 'rev1');
  const rev2 = compileUniverse(universe, wb, 'rev2');
  const cmp = compareUniverses(rev1, rev2, wb);
  assert.equal(cmp.rows[0].worstClass, 'marker-only');
  assert.equal(cmp.summary.markerOnly, 1);
});
