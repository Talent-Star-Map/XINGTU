import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import ts from 'typescript'

const source = readFileSync(new URL('../src/lib/learningPhases.ts', import.meta.url), 'utf8')
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText
const { groupMissingSkills, remainingSkills, targetFromHistory, totalWeeksOf } = await import(`data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`)

test('诊断、工作台和学习共用名称，重复技能优先补最紧迫的一项', () => {
  const miss = [{ skill: 'K8s', learning_name: 'Kubernetes', priority: 'low' },
    { skill: 'Kubernetes', priority: 'high' }, { name: 'docker ', priority: 'medium' }, 'C++']
  const grouped = groupMissingSkills(miss)
  assert.deepEqual(grouped, { high: ['Kubernetes'], medium: ['docker'], low: ['C++'] })
  assert.equal(totalWeeksOf(grouped), 7)
  assert.deepEqual(remainingSkills(miss, new Set([' Kubernetes', 'Docker', 'C'])), [{ skill: 'C++', priority: 'low' }])
})

test('空数据、旧记录与异常字段均不产生虚构目标', () => {
  for (const miss of [undefined, {}, 'string', [null, { name: {} }, { skill: ' ' }]]) {
    assert.equal(totalWeeksOf(groupMissingSkills(miss)), 0)
  }
  assert.equal(targetFromHistory(), null)
  assert.equal(targetFromHistory({ job_id: 3, skills: {} }), null)
  assert.equal(targetFromHistory({ job_id: 4, skills: { have: ['SQL'] } }).job.id, 4)
})
