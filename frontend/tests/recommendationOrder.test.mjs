import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import ts from 'typescript'

const source = readFileSync(new URL('../src/lib/recommendationOrder.ts', import.meta.url), 'utf8')
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText
const { recommendationOrder, visibleJobSkills } = await import(`data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`)
test('长列表保留命中的原始技能，不改写诊断顺序或添加简历里没有的证据', () => {
  const tags = Object.freeze(['JavaScript','Go','MySQL','Redis','Git','Docker','Java'])
  assert.deepEqual(visibleJobSkills(tags, 'Java'), ['Java','JavaScript','Go','MySQL','Redis','Git'])
  assert.deepEqual(visibleJobSkills(tags, 'SQL'), tags.slice(0, 6))
  assert.deepEqual(visibleJobSkills(tags), tags.slice(0, 6))
  assert.deepEqual(visibleJobSkills([], 'UI'), [])
})

const row = (job_id, overall, matched_count=1, job_skill_count=matched_count) =>
  Object.freeze({job_id, overall, matched_count, job_skill_count})

test('首选保留，前三项都只有一项标签时补一个能对照的选项', () => {
  const items = Object.freeze([row(2,93),row(5,91),row(1,89),row(3,88,1,4),row(6,81,2,4),row(4,80,2)])
  const shown = recommendationOrder(items)
  assert.deepEqual(shown.map(r => r.job_id), [2,6,5,1,3,4])
  assert.equal(new Set(shown).size, items.length)
  assert.ok(items.every(item => shown.includes(item)))
  assert.deepEqual(items.map(r => r.job_id), [2,5,1,3,6,4])
})

test('分差过大、只匹配一项、比较依据已足或列表过短时维持顺序', () => {
  const start = [row(1,92),row(2,91),row(3,90)]
  for (const items of [[],start.slice(0,1),start,[...start,row(4,80,2)],[...start,row(4,89,1,4)],
    [start[0],row(5,91,2),start[2],row(4,88,3)]]) {
    assert.deepEqual(recommendationOrder(items), items)
  }
})
