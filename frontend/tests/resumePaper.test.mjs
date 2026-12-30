import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import ts from 'typescript'

const source = readFileSync(new URL('../src/components/resume/preview/utils.ts', import.meta.url), 'utf8')
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText
const { dateRange, repoStars, portfolioLink, profileLink, isSectionEmpty } = await import(`data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`)

test('仓库星标保留零值，未提供时不显示孤立符号', () => {
  assert.equal(repoStars(1563), '★ ' + (1563).toLocaleString())
  assert.equal(repoStars(0), '★ 0')
  for (const value of [undefined, null, -1, NaN]) assert.equal(repoStars(value), null)
})

test('空日期不补事实，明确勾选的在职状态使用简历语言', () => {
  assert.equal(dateRange({}), '')
  assert.equal(dateRange({ startDate: '2023-09', current: true }), '2023-09')
  assert.equal(dateRange({ endDate: '2024-11' }), '2024-11')
  for (const current of [false, 0, 'false', null, undefined]) {
    assert.equal(dateRange({ startDate: '2023-09', current }, 'zh'), '2023-09')
  }
  assert.equal(dateRange({ startDate: '2023-09', current: 1 }, 'zh'), '2023-09 – 至今')
  assert.equal(dateRange({ startDate: '2023-09', current: true }, 'en'), '2023-09 – Present')
  assert.equal(dateRange({ current: true, endDate: '2024-11' }, 'zh'), '2024-11')
})

test('个人主页可保留账号文字，含登录信息的地址不输出', () => {
  for (const value of ['@my-handle', 'example.org/a', 'https://example.org/?x=@a']) {
    assert.equal(profileLink(' ' + value + ' '), value)
  }
  for (const value of ['//example.org', 'user:password@example.org', 'https://user@example.org',
    'https://a%40b.example.org', 'https://example.org/\u202e', 'https://example.org:70000', 'file:///tmp/abc']) {
    assert.equal(profileLink(value), '')
    assert.equal(portfolioLink(value), null)
  }
})

test('只为有效网址生成可用的作品入口，保留查询参数和文字链接', () => {
  const good = 'https://example.org/作品?next=A@B&name=小星'
  assert.deepEqual(portfolioLink('  ' + good + ' '), { href: good, code: true })
  for (const suffix of ['a'.repeat(520), '交'.repeat(172), 'a/../'.repeat(120)]) {
    const href = 'https://example.org/' + suffix
    assert.deepEqual(portfolioLink(href), { href, code: false })
  }
  for (const url of [null, {}, '', 'a', 'https:///bad', 'https://a b', 'https://u:p@example.org',
                     'https://@example.org', 'https://example.org:90000', 'javascript:1', 'data:,1']) {
    assert.equal(portfolioLink(url), null)
    assert.ok(isSectionEmpty({ type: 'qr_codes', content: { items: [null, { url }] } }))
  }
  assert.ok(!isSectionEmpty({ type: 'qr_codes', content: { items: [{ url: good }] } }))
})
