// Run with node --experimental-strip-types --test tests/effect-ai.test.mjs
import assert from 'node:assert/strict'
import test from 'node:test'
import { checkGenerated, generateEffects, instructions } from '../src/effect-ai.ts'
import spec from '../warflag/block-spec.json' with { type: 'json' }

const pack = { units: [{ uid: 7 }], cards: [{ zid: 3 }] }
const fee = { op: 'fee', target: 'self', value: 1 }
const hook = (blocks, event = 'play', scope = 'self', when = 'after') => ({ event, scope, when, blocks })
const choice = body => ({ op: 'choose', target: 'self', title: '选择', options: [{ label: '跳过', body: [] }, { label: '支付', body }] })
const schedule = body => ({ op: 'schedule', target: 'self', timing: 'start', body })

test('every extension has a usable signature, enum vocabulary and valid example', () => {
  for (const [op, def] of Object.entries(spec.ops)) {
    const kind = op === 'actions' ? 'country' : ['pickUnit', 'upgradeOf', 'unitRule'].includes(op) ? 'unit' : 'card'
    const guide = instructions(kind, 'friend', '')
    assert.ok(guide.includes(`op:"${op}"`), op)
    const block = { op }
    for (const [key, [, type, value]] of Object.entries(def.params)) {
      assert.ok(guide.includes(`${key}:${type}`), `${op}.${key}`)
      for (const id of Object.keys(spec.enums[type] ?? {})) assert.ok(guide.includes(`${id}=`), `${op}.${id}`)
      block[key] = type === 'uid' ? 7 : type === 'zid' ? 3 : value
    }
    const event = def.group === '规则' ? 'rules' : kind === 'unit' ? 'loss' : 'play'
    checkGenerated([hook([block], event, kind === 'unit' ? 'unit' : 'self')], kind, pack, 'friend')
  }
})

test('static rules belong only to the corresponding entity and top-level after hook', () => {
  const price = { op: 'price', basis: 'round', factor: -1 }
  assert.throws(() => checkGenerated([hook([price], 'rules')], 'country', pack), /常驻/)
  assert.throws(() => checkGenerated([hook([price], 'rules', 'self', 'before')], 'card', pack), /之后/)
  assert.throws(() => checkGenerated([hook([{ op: 'upgradeOf', uid: 7 }], 'rules')], 'unit', pack), /本单位/)
  assert.throws(() => checkGenerated([hook([price, fee], 'rules')], 'card', pack), /常驻/)
  assert.throws(() => checkGenerated([hook([choice([price])])], 'card', pack), /常驻/)
  assert.doesNotMatch(instructions('unit', undefined, ''), /op:"price"/)
  assert.doesNotMatch(instructions('card', 'none', ''), /op:"unitRule"/)
})

test('check IDs and object types even inside options and nested execution bodies', () => {
  const nested = block => checkGenerated([hook([choice([schedule([block])])])], 'card', pack, 'friend')
  const spawn = { op: 'spawn', uid: 7, target: 'self', placement: 'choose', value: 1 }
  nested(spawn)
  assert.throws(() => nested({ ...spawn, uid: 3 }), /UID/)
  assert.throws(() => nested({ op: 'offer', target: 'self', zid: 7, value: 1 }), /ZID/)
  assert.throws(() => nested({ ...spawn, target: 'friends' }), /目标/)
  assert.throws(() => nested({ op: 'math', left: 1, right: { target: 'self', field: 'baseUid' }, symbol: 'add', dest: '值' }), /字段/)
  assert.throws(() => nested({ op: 'change', stat: 'bonusMove', mode: 'add', target: 'self', value: 1 }), /目标/)
  nested({ op: 'change', stat: 'bonusMove', mode: 'add', target: 'chosen', value: 1 })
})

test('choice, discard and deferred bodies use the correct target and cancellation contexts', () => {
  const relocate = { op: 'relocate', target: 'chosen', direction: 'forward' }
  const pick = { op: 'pickUnit', title: '附近单位', radius: 1, group: 'all', target: 'friends', body: [relocate] }
  checkGenerated([hook([pick], 'loss', 'unit')], 'unit', pack)
  assert.throws(() => checkGenerated([hook([pick, relocate], 'loss', 'unit')], 'unit', pack), /指定单位/)
  assert.throws(() => checkGenerated([hook([pick])], 'card', pack), /主体单位/)
  checkGenerated([hook([fee], 'discard')], 'card', pack)
  checkGenerated([hook([fee], 'discard')], 'country', pack)
  assert.throws(() => checkGenerated([hook([fee], 'discard')], 'unit', pack), /弃置/)
  assert.throws(() => checkGenerated([hook([relocate], 'discard')], 'card', pack), /指定单位/)
  const bid = { op: 'bid', minimum: 1, maximum: 2, dest: '支付', body: [fee] }
  assert.throws(() => checkGenerated([hook([bid], 'discard')], 'card', pack), /支付/)
  assert.throws(() => checkGenerated([hook([choice([{ op: 'cancel' }])], 'play', 'self', 'before')], 'card', pack), /之前/)
  const loop = { op: 'each', target: 'friends', body: [schedule([{ op: 'kill', target: 'each' }])] }
  assert.throws(() => checkGenerated([hook([loop])], 'card', pack), /循环项/)
})

test('existing hooks keep their limits, event context and local ID checks', () => {
  const play = hook([fee])
  checkGenerated(Array(12).fill(play), 'card', pack)
  assert.throws(() => checkGenerated(Array(13).fill(play), 'card', pack), /事件过多/)
  assert.throws(() => checkGenerated([hook([])], 'card', pack), /空事件/)
  assert.throws(() => checkGenerated([hook([{ op: 'cancel' }])], 'card', pack), /之前/)
  assert.throws(() => checkGenerated([hook([{ op: 'give', target: 'self', value: 4 }])], 'card', pack), /ZID/)
  const loop = hook([{ op: 'each', target: 'friends', body: [{ op: 'kill', target: 'each' }] }])
  checkGenerated([loop], 'card', pack)
  const readChosen = { ...fee, value: { target: 'chosen', field: 'cost' } }
  assert.throws(() => checkGenerated([hook([readChosen])], 'card', pack, 'none'), /目标/)
})

test('only sends the schema and prompt to the selected provider; rejects echoed keys and oversized replies', async t => {
  const connection = { baseURL: 'https://model.example', apiKey: 'mock-only-token', modelId: 'example' }
  const prompt = '部署后己方增加 1 费用'
  const schema = instructions('unit', undefined, '')
  const hooks = [hook([fee], 'deploy', 'unit')]
  let content = JSON.stringify({ hooks })
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url.href, 'https://model.example/v1/chat/completions')
    assert.equal(init.headers.Authorization, `Bearer ${connection.apiKey}`)
    assert.equal(init.credentials, 'omit')
    assert.equal(init.redirect, 'error')
    assert.equal(init.referrerPolicy, 'no-referrer')
    assert.deepEqual(JSON.parse(init.body), { model: connection.modelId, stream: false, messages: [
      { role: 'system', content: schema }, { role: 'user', content: prompt },
    ] })
    return Response.json({ choices: [{ message: { content } }] })
  })
  const request = () => generateEffects(connection, prompt, schema, new AbortController().signal)
  assert.deepEqual(await request(), hooks)
  content = JSON.stringify({ hooks, leaked: connection.apiKey })
  await assert.rejects(request(), /已丢弃/)
  content = JSON.stringify({ hooks }) + ' '.repeat(32768)
  await assert.rejects(request(), /已丢弃/)
})
