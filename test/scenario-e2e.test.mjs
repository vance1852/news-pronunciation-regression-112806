import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadWorkspace } from '../src/workspace.mjs';
import { analyzeWorkspace, writeArtifacts } from '../src/pipeline.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

let result;
test.before(async () => {
  const ws = await loadWorkspace({ root: ROOT });
  result = await analyzeWorkspace(ws);
});

test('句集枚举：当前稿型 10 句 + 1 引语 = 11 单元', () => {
  assert.equal(result.headline.sentences, 11);
  const ids = result.universe.ids;
  assert.ok(ids.includes('lead|@east|place=青湾|quoteTone=确认'));
  assert.ok(ids.includes('close|@east|place=清湾'));
  assert.ok(ids.includes('quote:quote-nested-fixture'));
});

test('版本比较：5 句未变，5 句清湾变体越权，1 句引语可听差异', () => {
  const s = result.comparison.summary;
  assert.equal(s.total, 11);
  assert.equal(s.unchanged, 5);
  assert.equal(s.reaudit, 6);
  const q = result.comparison.rows.find((r) => r.id === 'quote:quote-nested-fixture');
  assert.equal(q.worstClass, 'audible-change');
  assert.equal(q.bucket, 'reaudit');
  const qing = result.comparison.rows.filter((r) => r.worstClass === 'variant-out-of-context');
  assert.equal(qing.length, 5);
  for (const r of qing) {
    assert.ok(r.triggeredRuleIds.some((id) => id.includes('candidate-rev2-north-station')));
    const changedSpan = r.spanChanges.find((sc) => sc.class === 'variant-out-of-context');
    assert.ok(changedSpan, `${r.id} 应有越权变体 span`);
    const d = changedSpan.charDiffs[0];
    assert.equal(d.char, '湾');
    assert.equal(d.before, 'wan1');
    assert.equal(d.after, 'wan1a');
  }
});

test('嵌套引语 rev1 保留 east 读法且边界不被外层吞掉', () => {
  const q1 = result.compiledRev1.sentences.find((s) => s.id === 'quote:quote-nested-fixture');
  assert.deepEqual(q1.intentPhones, ['qing1', 'wan1']);
  const ev = q1.events.find((e) => e.kind === 'word');
  assert.deepEqual(ev.tokens, ['青', '湾']);
  assert.equal(ev.internalBoundaries, 1);
  assert.equal(ev.candidates[0].matchType, 'character-aligned');
});

test('核准台账：固定核准有效，APR-002 被 CC-2 取代，APR-003 为认可变体', () => {
  const byId = Object.fromEntries(result.audit.evaluations.map((e) => [e.approvalId, e]));
  assert.equal(byId['APR-FIXTURE-001'].status, 'valid-exact');
  assert.equal(byId['APR-003'].status, 'valid-approved-variant');
  const apr2 = byId['APR-002'];
  assert.equal(apr2.status, 'superseded-by-new-rule');
  assert.ok(apr2.causeRules.some((c) => c.ruleId === 'candidate-rev2-north-station-2-清湾' && c.isNewCandidate));
  assert.equal(result.audit.summary.valid, 2);
  assert.equal(result.audit.summary.superseded, 1);
});

test('回听端 qing2→qing1 替换被判定为必须区分地名合读', () => {
  const review = result.endpointPlans.review;
  assert.equal(review.collapseFindings.length, 1);
  const f = review.collapseFindings[0];
  assert.equal(f.endpoint, 'review');
  assert.deepEqual(f.pair, ['青湾', '清湾']);
  assert.deepEqual(f.declaredSubstitution, ['qing2', 'qing1']);
  assert.equal(f.policyApproved, false);
  assert.equal(f.misheard.spoken, '清湾');
  assert.equal(f.misheard.wouldHear, '青湾');
  assert.ok(f.affectedSentenceIds.includes('lead|@east|place=清湾|quoteTone=确认'));
  // 电视端能力表含 qing2，不产生该合读告警
  assert.equal(result.endpointPlans.tv.collapseFindings.length, 0);
});

test('回听端不支持停顿：close 两句都报边界停顿消失', () => {
  const ids = result.endpointPlans.review.pauseFindings.map((f) => f.sentenceId);
  assert.ok(ids.includes('close|@east|place=青湾'));
  assert.ok(ids.includes('close|@east|place=清湾'));
  assert.equal(result.endpointPlans.tv.pauseFindings.length, 0);
});

test('路由：电视端 10 行入队、引语待听审；回听端 4 行入队、停顿句人工、清湾阻断', () => {
  const tv = result.endpointPlans.tv;
  const rv = result.endpointPlans.review;
  assert.equal(tv.counts.queued, 10);
  assert.equal(tv.routes.find((r) => r.id === 'quote:quote-nested-fixture').lane, 'audition');
  assert.equal(tv.routes.find((r) => r.id === 'close|@east|place=清湾').lane, 'verified');
  const a3tv = tv.routes.find((r) => r.id === 'lead|@east|place=青湾|quoteTone=否认');
  assert.equal(a3tv.phoneLine, 'qing1 wan1'); // wan1a 经栏目等价替换为 wan1
  assert.ok(a3tv.adaptations.some((a) => a.from === 'wan1a' && a.to === 'wan1' && a.path === 'column-equivalence'));

  assert.equal(rv.counts.queued, 4);
  assert.equal(rv.routes.find((r) => r.id === 'close|@east|place=青湾').lane, 'human');
  for (const id of [
    'lead|@east|place=清湾|quoteTone=否认',
    'lead|@north|place=清湾|quoteTone=确认',
    'close|@east|place=清湾',
    'quote:quote-nested-fixture',
  ]) {
    assert.equal(rv.routes.find((r) => r.id === id).lane, 'blocked', `${id} 应阻断`);
  }
});

test('核定片段导出按端作用域生成', () => {
  const exported = result.exportSegments.filter((s) => s.exported);
  const keys = exported.map((s) => `${s.approvalId}@${s.endpoint}`).sort();
  assert.deepEqual(keys, [
    'APR-002@tv',
    'APR-003@review',
    'APR-003@tv',
    'APR-FIXTURE-001@review',
    'APR-FIXTURE-001@tv',
  ]);
  const a2 = exported.find((s) => s.approvalId === 'APR-002');
  assert.ok(a2.phoneLine.includes('bu2 shi4'));
  assert.ok(a2.phoneLine.includes('PAUSE'));
});

test('导入下一套稿型后重生成：27 单元且 station 边界规则不越界进入引语槽位', () => {
  const np = result.nextPackResult;
  assert.equal(np.packId, 'shapes-next-2026-12');
  assert.equal(np.unitCount, 27);
  const echoQingNorth = np.plans.tv.routes.find(
    (r) => r.id === 'echo|@north|place=清湾|quoteTone=确认|speaker=N1',
  );
  assert.equal(echoQingNorth.lane, 'deliver');
  assert.equal(echoQingNorth.phoneLine, 'qing2 wan1');
  // 回听端 echo 清湾仍因 qing2 替换风险阻断
  const echoRv = np.plans.review.routes.find(
    (r) => r.id === 'echo|@north|place=清湾|quoteTone=确认|speaker=N1',
  );
  assert.equal(echoRv.lane, 'blocked');
  // bulletin 带尾停顿：回听端人工
  const bulletinRv = np.plans.review.routes.find(
    (r) => r.id === 'bulletin|@east|place=青湾|quoteTone=确认',
  );
  assert.equal(bulletinRv.lane, 'human');
});

test('writeArtifacts 写出报告、端输入、比较与导出文件', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'pron-tool-'));
  try {
    await writeArtifacts(result, dir);
    const md = await readFile(join(dir, '听审报告.md'), 'utf8');
    assert.ok(md.includes('发音规则编译与词表升级听审报告'));
    assert.ok(md.includes('mustDistinguish') || md.includes('必须听出区别'));
    const tvPhon = await readFile(join(dir, 'endpoints', 'tv.phon.txt'), 'utf8');
    assert.ok(tvPhon.includes('close|@east|place=清湾'));
    assert.ok(tvPhon.includes('bu2 shi4 PAUSE qing2 wan1'));
    const rvPhon = await readFile(join(dir, 'endpoints', 'review.phon.txt'), 'utf8');
    assert.ok(rvPhon.includes('lead|@east|place=青湾|quoteTone=确认'));
    assert.ok(!rvPhon.includes('清湾'));
    const verifiedReview = await readFile(join(dir, 'export', 'verified-review.phon.txt'), 'utf8');
    assert.ok(verifiedReview.includes('APR-FIXTURE-001'));
    const compare = JSON.parse(await readFile(join(dir, 'compare.json'), 'utf8'));
    assert.equal(compare.summary.total, 11);
    const queue = JSON.parse(await readFile(join(dir, 'queue.json'), 'utf8'));
    assert.equal(queue.tv.length, 10);
    assert.equal(queue.review.length, 4);
    assert.ok(queue.tv.some((q) => q.id === 'close|@east|place=青湾' && q.changeBucket === 'none'));
    const audition = JSON.parse(await readFile(join(dir, 'audition.json'), 'utf8'));
    assert.equal(audition.length, 6);
    assert.ok(audition.some((a) => a.id === 'quote:quote-nested-fixture' && a.worstClass === 'audible-change'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
