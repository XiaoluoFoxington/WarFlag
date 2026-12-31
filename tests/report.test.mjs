import assert from 'node:assert/strict'
import test from 'node:test'
import { orders, participants, reportPages, subject } from '../src/report.ts'

test('public responses stay attached to their play, not a duplicate card name', () => {
  const card = { zid: 0 }, counter = { zid: 1 }, target = { uid: 0, id: 3, side: 1 }
  const view = {
    logs: ['旧版', '[1] 旧记录', '[1] 发动', '[1] 反制', '[1] 失效', '[1] 发动'],
    logMeta: [
      { kind: 'play', refs: [card] },
      { kind: 'play', action: 1, refs: [card, target, { side: 0 }] },
      { kind: 'counter', action: 1, refs: [counter, { side: 1 }] },
      { kind: 'negate', action: 1, refs: [counter, card] },
      { kind: 'play', action: 2, refs: [card] },
    ],
  }
  const history = orders(view)
  assert.deepEqual(history.map(o => o.steps.length), [1, 1, 3, 1])
  assert.deepEqual(participants(history[2]), [card, target, counter, { side: 0 }, { side: 1 }])
  assert.equal(history[0].steps[0].message, '旧版')
})

test('pages end on the latest order, never split actions or mix turns', () => {
  const view = {
    logs: ['[1] 结束', '[2] 开始', '[2] 前推', '[2] 部署', '[2] 移动'],
    logMeta: ['turnEnd','turnStart','push','deploy','move'].map((kind,i) => ({ kind, action: [1,2,3,3,4][i], refs: [] })),
  }
  const pages = reportPages(view, 2)
  assert.deepEqual(pages.map(p => p.map(order => subject(order).kind)), [['turnEnd'], ['turnStart'], ['deploy','move']])
  assert.equal(pages[2][0].steps[0].message, '前推')
})
