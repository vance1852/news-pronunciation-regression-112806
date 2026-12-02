// 公共 API 出口：供测试或其它编排脚本以库形式接入。
export { readBundle } from '../bundle.mjs';
export { loadWorkspace } from './workspace.mjs';
export { buildWordbook, ruleMatches, matchRules, buildFormSiteIndex, approvedEquivalenceFor } from './wordbook.mjs';
export { parseProgram, parseTemplateBody, normalizeShapePack } from './dsl.mjs';
export { buildUniverse, enumerateShapeSentences, approvalKey, sentenceKey } from './shapes.mjs';
export { compileUnit, compileUniverse, resolveSpan } from './compile.mjs';
export { compareUniverses } from './compare.mjs';
export { evaluateApprovals, whyLost } from './audit.mjs';
export {
  renderSentence, analyzeEndpoint, analyzeMustDistinguish,
  analyzeProtectedWords, adaptPhone, findSafeAlternative, surfacePhone,
} from './endpoints.mjs';
export { analyzeWorkspace, writeArtifacts, runPipeline } from './pipeline.mjs';
export { parsePhone, phoneCore, diffPhoneSequences } from './phone.mjs';
