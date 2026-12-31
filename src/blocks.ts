/**
 * WarFlag · 可视化效果积木编辑器
 *
 * 负责 Hook[] 的编辑与独立 hooks 文件导入/导出。
 * 数据模型严格等于 src/types.ts 的 Block / Hook（导出时不夹带任何 UI 内部字段）。
 * 交互同时支持鼠标拖拽与触屏/键盘点选。
 */
import type { Block, CardDef, Death, Field, Hook, Notify, Pack, Target, Value } from './types'
import { checkGenerated, connections, generateEffects, instructions, ruleKind } from './effect-ai'
import { api } from './net'
import spec from '../warflag/block-spec.json'
import './blocks.css'

export type BlocksKind = 'unit' | 'country' | 'card'

export interface BlocksOptions {
  kind: BlocksKind
  pack: Pack
  cardTarget?: () => CardDef['target']
  change: (hooks: Hook[]) => void
  notify: Notify
}

type Cleanup = () => void

/* ------------------------------------------------------------------ *
 * 元数据
 * ------------------------------------------------------------------ */

type BlockType = Block['op']
const GROUP_KEY = { 效果: 'effect', 逻辑: 'logic', 规则: 'rule', 状态: 'state', 交互: 'interaction', 内部: 'internal' }
type BlockGroup = keyof typeof GROUP_KEY
const BLOCK_GROUPS = Object.keys(GROUP_KEY) as BlockGroup[]
type Choice = { label: string; body: Block[] }
type ParamSpec = [label: string, type: string, initial: unknown]
type OpSpec = Omit<BlockMeta, 'type'> & { params: Record<string, ParamSpec> }
// JSON imports widen the tuple elements and group labels to arrays/strings.
const extensions = spec.ops as unknown as Record<string, OpSpec>
const enums: Record<string, Record<string, string>> = spec.enums

interface BlockMeta {
  type: BlockType
  label: string
  group: BlockGroup
  desc: string
}

const BLOCK_META: BlockMeta[] = [
  { type: 'set', label: '定义变量', group: '逻辑', desc: '定义一个变量并赋值，后续积木可用「变量」引用它（作用域：本次事件执行）。' },
  { type: 'if', label: '如果 / 如果否则', group: '逻辑', desc: '比较两个数值，成立执行「那么」分支，否则执行「否则」分支。' },
  { type: 'repeat', label: '循环重复', group: '逻辑', desc: '把「循环体」内的积木重复执行若干次（次数被限制在 0～100）。' },
  { type: 'each', label: '遍历每个', group: '逻辑', desc: '依次对目标集合中的每个单位/玩家执行「循环体」，循环内用「当前循环项」引用它。' },
  { type: 'fee', label: '费用增减', group: '效果', desc: '让目标玩家的费用增加或减少（负数即减少，最低为 0）。' },
  { type: 'free', label: '免费部署', group: '效果', desc: '增加或减少目标玩家的「免费部署」次数（负数减少，最低为 0）。' },
  { type: 'draw', label: '抽牌', group: '效果', desc: '让目标玩家抽若干张战术牌。' },
  { type: 'give', label: '给予战术牌', group: '效果', desc: '把指定 ZID 的战术牌直接加入目标玩家手牌若干张。' },
  { type: 'hide', label: '隐匿', group: '效果', desc: '使目标单位在若干回合内无法被自动攻击。' },
  { type: 'kill', label: '击杀', group: '效果', desc: '使目标被击杀（击杀：敌方失去单位；会被「被击杀」类事件感知）。' },
  { type: 'remove', label: '消灭', group: '效果', desc: '使目标被消灭（消灭：任意玩家失去单位；不视为击杀）。' },
  { type: 'destroy', label: '毁灭', group: '效果', desc: '使目标被毁灭（毁灭：既不算击杀也不算消灭，仅触发「被毁灭」事件）。' },
  { type: 'cancel', label: '阻止默认行为', group: '内部', desc: '只能放在「之前」事件里，取消本次默认行为（如取消击杀、取消移动）。' },
  ...Object.entries(extensions).map(([type, meta]) => ({ ...meta, type: type as BlockType })),
]

const byOp = new Map(BLOCK_META.map(m => [m.type as string, m]))
const isRule = (op: BlockType) => byOp.get(op)?.group === '规则'

interface EventMeta {
  id: Hook['event']
  label: string
  desc: string
  kinds: BlocksKind[]
}

const EVENT_META: EventMeta[] = [
  { id: 'deploy', label: '被部署', desc: '此单位被部署时。「之前」表示尚未入场（可用「阻止默认行为」取消部署）；「之后」表示已入场。', kinds: ['unit'] },
  { id: 'move', label: '移动', desc: '此单位完成一次移动时。', kinds: ['unit'] },
  { id: 'auto', label: '自动攻击', desc: '单位移动结束后，被正前方火力覆盖落点、触发自动攻击时（主体为被攻击的一方）。', kinds: ['unit'] },
  { id: 'attack', label: '主动攻击', desc: '此单位进行主动攻击时。', kinds: ['unit'] },
  { id: 'ram', label: '移动攻击', desc: '机械单位进行移动攻击时。', kinds: ['unit'] },
  { id: 'kill', label: '被击杀', desc: '此单位被击杀时（击杀≠消灭）。「之前」单位仍在场，「之后」已被移除。', kinds: ['unit'] },
  { id: 'remove', label: '被消灭', desc: '此单位被消灭时。「之前」单位仍在场，「之后」已被移除。', kinds: ['unit'] },
  { id: 'destroy', label: '被毁灭', desc: '此单位被毁灭时（毁灭既不算击杀也不算消灭）。', kinds: ['unit'] },
  { id: 'capture', label: '攻陷', desc: '可攻陷单位抵达战线底、该战线被攻陷时。', kinds: ['unit', 'country'] },
  { id: 'defeat', label: '被战败', desc: '一方累计丧失四条战线、被判战败时。', kinds: ['country'] },
  { id: 'play', label: '打出战术牌', desc: '战术牌被打出时。卡牌钩子只监听自身打出。', kinds: ['card', 'country'] },
  { id: 'turnStart', label: '回合开始', desc: '某位玩家的回合开始时。', kinds: ['country'] },
  { id: 'income', label: '获取费用', desc: '回合中获取费用时。', kinds: ['country'] },
  { id: 'draw', label: '抽牌', desc: '玩家抽牌时。', kinds: ['country'] },
  { id: 'turnEnd', label: '回合结束', desc: '某位玩家的回合结束时。', kinds: ['country'] },
]
for (const [id, label] of Object.entries(spec.events)) {
  EVENT_META.push({ id: id as Hook['event'], label,
    desc: id === 'rules' ? '静态规则直接声明在此处，不按事件触发，也不能嵌入循环或分支。' : `在「${label}」发生时触发。`,
    kinds: id === 'rules' ? ['unit', 'country', 'card'] : id === 'discard' ? ['country', 'card'] : ['unit', 'country'],
  })
}

const EVENT_BY_ID: Record<string, EventMeta> = {}
for (const e of EVENT_META) EVENT_BY_ID[e.id] = e

const WHEN_META: { id: Hook['when']; label: string; desc: string }[] = [
  { id: 'before', label: '之前', desc: '在默认行为发生前执行。任一「之前」积木调用「阻止默认行为」即取消默认行为（已执行的积木不会回滚）。' },
  { id: 'after', label: '之后', desc: '在默认行为发生后执行。此处「阻止默认行为」无效。' },
]

interface ScopeMeta {
  id: Hook['scope']
  label: string
  desc: string
}
const SCOPE_META: Record<BlocksKind, ScopeMeta[]> = {
  unit: [
    { id: 'unit', label: '本单位为事件主体', desc: '只有当此单位本身是事件主体（被部署/移动/被击杀……）时触发。' },
    { id: 'self', label: '己方场上有该单位', desc: '挂载方的场上存在该单位时触发（与事件由哪方触发无关）。' },
    { id: 'enemy', label: '对方场上有该单位', desc: '挂载方的对手场上存在该单位时触发。' },
    { id: 'any', label: '任意一方有该单位', desc: '任意一方场上存在该单位时触发；双方都有则各触发一次。' },
    { id: 'line', label: '与事件同列', desc: '与事件同一列（按列坐标 x）上存在该单位时触发；机场与防空塔不属于任何战线列。' },
  ],
  country: [
    { id: 'self', label: '事件方为本国', desc: '事件发起方的国家为本国家时触发。' },
    { id: 'enemy', label: '对手方为本国', desc: '事件另一方的国家为本国家时触发。' },
    { id: 'any', label: '任意一方为本国', desc: '任意一方的国家为本国家时触发；双方都是则各触发一次。' },
  ],
  card: [{ id: 'self', label: '仅本战术牌', desc: '卡牌钩子只监听自身，作用域固定为自身。' }],
}

interface TargetMeta {
  id: Target
  label: string
  desc: string
  group: '玩家' | '单位' | '集合' | '循环'
}
const TARGET_META: TargetMeta[] = [
  { id: 'self', label: '己方玩家', desc: '挂载本效果一方的玩家（监听者自己），与事件由谁触发无关。', group: '玩家' },
  { id: 'enemy', label: '对方玩家', desc: '挂载本效果一方的对手玩家。', group: '玩家' },
  { id: 'actor', label: '事件玩家', desc: '触发本次事件的玩家（事件发起方）。想表达「谁触发了事件」请用它。', group: '玩家' },
  { id: 'owner', label: '所属玩家', desc: '事件主体（单位 / 被指定单位 / 攻击来源）的所属玩家。', group: '玩家' },
  { id: 'unit', label: '此单位', desc: '事件主体的单位。', group: '单位' },
  { id: 'source', label: '对方单位', desc: '造成本次事件的对方单位（例如攻击来源）。', group: '单位' },
  { id: 'chosen', label: '被指定单位', desc: '战术牌 / 效果指定的单位。', group: '单位' },
  { id: 'all', label: '所有单位', desc: '场上全部单位。', group: '集合' },
  { id: 'friends', label: '己方所有单位', desc: '挂载本效果一方的全部单位。', group: '集合' },
  { id: 'enemies', label: '敌方所有单位', desc: '挂载本效果一方的对手的全部单位。', group: '集合' },
  { id: 'line', label: '同列单位', desc: '与事件同一列的全部单位（机场与防空塔不属于任何战线列，不参与同列匹配）。', group: '集合' },
  { id: 'land', label: '陆地单位', desc: '位于陆战线上的单位。', group: '集合' },
  { id: 'sea', label: '海上单位', desc: '位于海战线上的单位。', group: '集合' },
  { id: 'each', label: '当前循环项', desc: '仅用于「遍历每个」的循环体中，指代当前单位 / 玩家。', group: '循环' },
]
const TARGET_BY_ID: Record<string, TargetMeta> = {}
for (const t of TARGET_META) TARGET_BY_ID[t.id] = t

interface FieldMeta {
  id: Field
  label: string
  desc: string
  group: '玩家' | '单位' | '全局' | '扩展信息'
}
const FIELD_META: FieldMeta[] = [
  { id: 'fee', label: '费用', desc: '玩家当前费用。', group: '玩家' },
  { id: 'cards', label: '手牌数', desc: '玩家手牌数量。', group: '玩家' },
  { id: 'lost', label: '已失战线数', desc: '玩家已丧失的战线数量。', group: '玩家' },
  { id: 'free', label: '免费部署次数', desc: '玩家剩余免费部署次数。', group: '玩家' },
  { id: 'cid', label: '国家ID', desc: '玩家 / 单位所属国家 CID。', group: '玩家' },
  { id: 'side', label: '阵营', desc: '玩家 / 单位的阵营（0 或 1）。', group: '玩家' },
  { id: 'uid', label: '单位UID', desc: '单位定义的 UID。', group: '单位' },
  { id: 'cost', label: '部署费用', desc: '单位定义的部署费用。', group: '单位' },
  { id: 'moves', label: '移动次数', desc: '单位定义的每回合移动次数。', group: '单位' },
  { id: 'x', label: '列坐标', desc: '单位所在列的绝对 x。', group: '单位' },
  { id: 'y', label: '行坐标', desc: '单位所在行的绝对 y。', group: '单位' },
  { id: 'turn', label: '回合数', desc: '当前回合数。', group: '全局' },
  { id: 'count', label: '目标数量', desc: '该目标当前包含的实体数量。', group: '全局' },
  { id: 'zid', label: '战术牌ZID', desc: '当前打出或主动弃置的战术牌 ZID。', group: '全局' },
]
for (const [id, label] of Object.entries(spec.fields)) {
  FIELD_META.push({ id: id as Field, label, desc: label, group: '扩展信息' })
}
const FIELD_BY_ID: Record<string, FieldMeta> = {}
for (const f of FIELD_META) FIELD_BY_ID[f.id] = f

const CMP_META: { id: '==' | '!=' | '>' | '<' | '>=' | '<='; label: string }[] = [
  { id: '==', label: '等于 =' },
  { id: '!=', label: '不等于 ≠' },
  { id: '>', label: '大于 >' },
  { id: '<', label: '小于 <' },
  { id: '>=', label: '大于等于 ≥' },
  { id: '<=', label: '小于等于 ≤' },
]

const KIND_LABEL: Record<BlocksKind, string> = { unit: '单位', country: '国家', card: '战术牌' }

const DEATHS = new Set<string>(['kill', 'remove', 'destroy'])
const EVENTS = new Set<string>(EVENT_META.map((e) => e.id))
const TARGETS = new Set<string>(TARGET_META.map((t) => t.id))
const FIELDS = new Set<string>(FIELD_META.map((f) => f.id))
const SCOPES = new Set<string>(['unit', 'self', 'enemy', 'any', 'line'])
const CMPS = new Set<string>(['==', '!=', '>', '<', '>=', '<='])

/* ------------------------------------------------------------------ *
 * 工具
 * ------------------------------------------------------------------ */

function elem<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (cls) node.className = cls
  if (text !== undefined) node.textContent = text
  return node
}

function button(cls: string, text: string, title?: string): HTMLButtonElement {
  const b = elem('button', cls, text)
  b.type = 'button'
  if (title) b.title = title
  return b
}

function clone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T
}

function isObj(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

function valueMode(v: Value): 'num' | 'var' | 'ref' {
  if (typeof v === 'number') return 'num'
  if (isObj(v) && 'variable' in v) return 'var'
  return 'ref'
}

function childLists(block: Block): Block[][] {
  if (block.op === 'if') return [block.then, block.else]
  if (block.op === 'repeat' || block.op === 'each') return [block.body]
  const children: Block[][] = []
  const fields: Record<string, unknown> = block
  for (const [key, [, type]] of Object.entries(extensions[block.op]?.params ?? {})) {
    if (type === 'body') children.push(fields[key] as Block[])
    if (type === 'options') for (const choice of fields[key] as Choice[]) children.push(choice.body)
  }
  return children
}

/** 与 warflag.effects.validate_hooks 对齐的结构校验，导入前预检用。 */
function validateHooks(input: unknown, kind: BlocksKind): Hook[] {
  if (!Array.isArray(input)) throw new Error('效果数据必须是事件数组。')
  let total = 0
  const checkText = (v: unknown, path: string) => {
    if (typeof v !== 'string' || !v.trim() || Array.from(v).length > 120) throw new Error(`${path} 应填写 1～120 个字符。`)
  }
  const walkValue = (v: unknown, path: string): void => {
    if (typeof v === 'number') {
      if (!Number.isFinite(v)) throw new Error(`${path} 的数值不是有限数字。`)
      return
    }
    if (!isObj(v)) throw new Error(`${path} 的取值必须是数字、变量或目标信息。`)
    const keys = Object.keys(v)
    if ('variable' in v) {
      if (keys.length !== 1 || typeof v.variable !== 'string' || !v.variable.trim()) throw new Error(`${path} 的变量引用不合法。`)
      return
    }
    if (keys.length !== 2 || !('target' in v) || !('field' in v)) throw new Error(`${path} 的目标信息必须且只能包含 target 与 field。`)
    if (typeof v.target !== 'string' || !TARGETS.has(v.target)) throw new Error(`${path} 的目标不合法。`)
    if (typeof v.field !== 'string' || !FIELDS.has(v.field)) throw new Error(`${path} 的字段不合法。`)
  }
  const walkBlocks = (blocks: unknown, path: string, depth: number, rules = false): void => {
    if (!Array.isArray(blocks)) throw new Error(`${path} 必须是积木数组。`)
    if (depth > 32) throw new Error(`${path} 的嵌套层级过深（最多 32 层）。`)
    blocks.forEach((raw, i) => {
      total += 1
      if (total > 4096) throw new Error('积木总数过多（最多 4096 个）。')
      const here = `${path}第 ${i + 1} 个积木`
      if (!isObj(raw)) throw new Error(`${here} 不是有效积木。`)
      const op = raw.op
      if (typeof op !== 'string' || !byOp.has(op)) throw new Error(`${here} 的操作类型不合法。`)
      if (rules !== isRule(op as BlockType)) throw new Error(`${here} 类型不匹配：规则积木只能直接放在「常驻规则」中，其他积木只能放在触发事件中。`)
      const expect = (...want: string[]): void => {
        if (Object.keys(raw).length !== want.length || !want.every(k => Object.hasOwn(raw, k))) throw new Error(`${here}（${op}）字段应恰为 ${want.join('/')}。`)
      }
      if (extensions[op]) {
        const { params } = extensions[op]
        expect('op', ...Object.keys(params))
        for (const [key, [label, type]] of Object.entries(params)) {
          const val = raw[key]
          const at = `${here}的${label}`
          if (type === 'value') walkValue(val, at)
          else if (type === 'number') {
            if (typeof val !== 'number' || !Number.isInteger(val) || Math.abs(val) > 9999) throw new Error(`${at} 必须是 -9999～9999 的整数。`)
          }
          else if (type === 'body') walkBlocks(val, at, depth + 1)
          else if (type === 'text') checkText(val, at)
          else if (type === 'target') {
            if (typeof val !== 'string' || !TARGETS.has(val)) throw new Error(`${at} 不是有效目标。`)
          } else if (type === 'uid' || type === 'zid') {
            if (typeof val !== 'number' || !Number.isInteger(val) || val < 0 || val > 2147483647) throw new Error(`${at} 编号无效。`)
          } else if (type === 'options') {
            if (!Array.isArray(val) || val.length < 1 || val.length > 8) throw new Error(`${at} 应有 1～8 项。`)
            val.forEach((entry, j) => {
              const item = `${at} ${j + 1}`
              if (!isObj(entry) || Object.keys(entry).length !== 2) throw new Error(`${item} 只能包含 label 与 body。`)
              checkText(entry.label, `${item} 的名称`)
              walkBlocks(entry.body, item, depth + 1)
            })
          } else if (typeof val !== 'string' || !Object.hasOwn(enums[type], val)) throw new Error(`${at} 选项不合法。`)
        }
      } else if (op === 'cancel') {
        expect('op')
      } else if (op === 'fee' || op === 'free' || op === 'hide' || op === 'draw' || op === 'give') {
        expect('op', 'target', 'value')
        if (typeof raw.target !== 'string' || !TARGETS.has(raw.target)) throw new Error(`${here} 的目标不合法。`)
        walkValue(raw.value, `${here}的取值`)
      } else if (DEATHS.has(op)) {
        expect('op', 'target')
        if (typeof raw.target !== 'string' || !TARGETS.has(raw.target)) throw new Error(`${here} 的目标不合法。`)
      } else if (op === 'set') {
        expect('op', 'name', 'value')
        if (typeof raw.name !== 'string' || !raw.name.trim()) throw new Error(`${here} 的变量名不能为空。`)
        walkValue(raw.value, `${here}的取值`)
      } else if (op === 'if') {
        expect('op', 'left', 'cmp', 'right', 'then', 'else')
        walkValue(raw.left, `${here}的左侧`)
        if (typeof raw.cmp !== 'string' || !CMPS.has(raw.cmp)) throw new Error(`${here} 的比较符不合法。`)
        walkValue(raw.right, `${here}的右侧`)
        walkBlocks(raw.then, `${here}.那么`, depth + 1)
        walkBlocks(raw.else, `${here}.否则`, depth + 1)
      } else if (op === 'repeat') {
        expect('op', 'value', 'body')
        walkValue(raw.value, `${here}的次数`)
        walkBlocks(raw.body, `${here}.循环体`, depth + 1)
      } else if (op === 'each') {
        expect('op', 'target', 'body')
        if (typeof raw.target !== 'string' || !TARGETS.has(raw.target)) throw new Error(`${here} 的目标不合法。`)
        walkBlocks(raw.body, `${here}.循环体`, depth + 1)
      }
    })
  }
  input.forEach((raw, i) => {
    const here = `第 ${i + 1} 个事件`
    if (!isObj(raw)) throw new Error(`${here} 不是有效事件。`)
    if (Object.keys(raw).sort().join(',') !== 'blocks,event,scope,when') throw new Error(`${here} 字段应恰为 event/when/scope/blocks。`)
    if (typeof raw.event !== 'string' || !EVENTS.has(raw.event)) throw new Error(`${here} 的事件类型不合法。`)
    if (raw.when !== 'before' && raw.when !== 'after') throw new Error(`${here} 的时机不合法。`)
    if (typeof raw.scope !== 'string' || !SCOPES.has(raw.scope)) throw new Error(`${here} 的作用域不合法。`)
    if (raw.event === 'rules' && (raw.when !== 'after' || raw.scope !== (kind === 'unit' ? 'unit' : 'self'))) {
      throw new Error(`${here} 常驻规则的时机应为 after、作用域应为 ${kind === 'unit' ? 'unit' : 'self'}。`)
    }
    walkBlocks(raw.blocks, `${here}.`, 1, raw.event === 'rules')
  })
  return input as Hook[]
}

function previewEffect(hook: Hook, kind: BlocksKind): HTMLElement {
  const box = elem('section', 'wf-ai__event')
  const scope = SCOPE_META[kind].find(s => s.id === hook.scope)?.label ?? hook.scope
  const label = EVENT_BY_ID[hook.event].label
  box.append(elem('strong', '', hook.event === 'rules' ? `${label} · 本${KIND_LABEL[kind]}` : `${label}${hook.when === 'after' ? '之后' : '之前'} · ${scope}`))
  const describe = (val: Value) => typeof val === 'number' ? String(val) : 'variable' in val ? `「${val.variable}」`
    : `${TARGET_BY_ID[val.target].label}的${FIELD_BY_ID[val.field].label}`
  const lines: string[] = []
  function walk(list: Block[], indent: string) {
    for (const b of list) {
      const op = byOp.get(b.op)!.label
      if (b.op === 'if') {
        lines.push(`${indent}如果 ${describe(b.left)} ${b.cmp} ${describe(b.right)}`)
        walk(b.then, indent + '　')
        if (b.else.length) { lines.push(indent + '否则'); walk(b.else, indent + '　') }
      } else if (b.op === 'set') lines.push(`${indent}${op} ${b.name} = ${describe(b.value)}`)
      else if (extensions[b.op]) {
        const fields: Record<string, unknown> = b
        const head = lines.push(indent + op) - 1
        for (const [key, [name, type]] of Object.entries(extensions[b.op].params)) {
          const val = fields[key]
          if (type === 'body') {
            lines.push(`${indent}　${name}`)
            walk(val as Block[], indent + '　　')
          } else if (type === 'options') {
            for (const choice of val as Choice[]) {
              lines.push(`${indent}　${name}：${choice.label}`)
              walk(choice.body, indent + '　　')
            }
          } else {
            const text = type === 'value' ? describe(val as Value) : type === 'target' ? TARGET_BY_ID[val as Target].label
              : type === 'uid' || type === 'zid' ? `${type.toUpperCase()} ${val}` : enums[type]?.[String(val)] ?? val
            lines[head] += ` · ${name}：${text}`
          }
        }
      } else {
        const target = 'target' in b ? ' · ' + TARGET_BY_ID[b.target as Target].label : ''
        const value = 'value' in b ? ' · ' + (b.op === 'give' ? 'ZID ' : '') + describe(b.value as Value) : ''
        lines.push(`${indent}${op}${target}${value}`)
        if (b.op === 'each' || b.op === 'repeat') walk(b.body, indent + '　')
      }
    }
  }
  walk(hook.blocks, '')
  box.append(elem('div', '', lines.join('\n')))
  return box
}

/* 结构化类型：显式声明，避免联合类型在闭包里丢失收窄。 */
type ValueOpBlock = { op: 'fee' | 'free' | 'hide' | 'draw' | 'give'; target: Target; value: Value }
type DeathOpBlock = { op: Death; target: Target }
type SetBlock = { op: 'set'; name: string; value: Value }
type IfBlock = { op: 'if'; left: Value; cmp: '==' | '!=' | '>' | '<' | '>=' | '<='; right: Value; then: Block[]; else: Block[] }
type RepeatBlock = { op: 'repeat'; value: Value; body: Block[] }
type EachBlock = { op: 'each'; target: Target; body: Block[] }

/* ------------------------------------------------------------------ *
 * 挂载
 * ------------------------------------------------------------------ */

export function mountBlocks(root: HTMLElement, hooks: Hook[], opts: BlocksOptions): Cleanup {
  const kind = opts.kind
  const events = EVENT_META.filter(e => kind === 'card' ? e.kinds.includes('card') : kind !== 'unit' || e.id !== 'discard')
  const paletteMeta = BLOCK_META.filter(m => m.group !== '规则' || ruleKind(m.type) === kind)
  function loadHooks(raw: unknown) {
    // Standalone hook files may come from a different kind of entity. Static
    // declarations have no scope selector, so adapt only the two valid scopes.
    const adapted = Array.isArray(raw) ? raw.map(h => isObj(h) && h.event === 'rules' && (h.scope === 'unit' || h.scope === 'self')
      ? { ...h, scope: defaultScope() } : h) : raw
    return validateHooks(adapted, kind)
  }
  let model: Hook[]
  const invalid = elem('div', 'wf-blocks__invalid')
  invalid.hidden = true
  try {
    model = clone(loadHooks(hooks))
  } catch (err) {
    // Never present a failed load as a new, empty effect or commit over the draft.
    model = hooks
    invalid.hidden = false
    invalid.setAttribute('role', 'alert')
    invalid.textContent = `无法编辑这些积木：${err instanceof Error ? err.message : String(err)} 原数据已保留，请导出备份，修正后重新导入。`
  }

  root.replaceChildren()
  root.classList.add('wf-blocks')
  root.setAttribute('data-kind', kind)

  let destroyed = false
  let focusList: Block[] | null = null
  let dragPayload: { kind: 'new'; type: BlockType } | { kind: 'move'; id: number } | null = null
  let focusHintEl: HTMLElement | null = null

  const idMap = new WeakMap<object, number>()
  const objMap = new Map<number, Block>()
  const parentMap = new Map<number, Block[]>()
  const listOf = new WeakMap<Element, Block[]>()
  const ruleLists = new WeakSet<Block[]>()
  let idSeq = 0

  function idOf(node: Block): number {
    let id = idMap.get(node)
    if (id === undefined) {
      id = ++idSeq
      idMap.set(node, id)
    }
    objMap.set(id, node)
    return id
  }

  /* 工坊已防抖保存；输入时同步更新草稿，以便立即导出、校验或退出。 */
  function commitNow(): void {
    if (destroyed) return
    opts.change(clone(model))
  }

  // Validate after structural edits so moving a whole subtree checks every
  // descendant (including empty child lists). Roll back before notifying callers.
  function commitStructure(undo: () => void, focus?: Block[]): void {
    try { validateHooks(model, kind) } catch (err) {
      undo()
      opts.notify(err instanceof Error ? err.message : '积木结构无效。')
      return
    }
    if (focus) focusList = focus
    commitNow()
    renderCanvas()
  }

  function collectVars(blocks: Block[]): string[] {
    const out: string[] = []
    const walk = (list: Block[]): void => {
      for (const b of list) {
        if (b.op === 'set') out.push(b.name)
        if ('dest' in b && typeof b.dest === 'string') out.push(b.dest)
        childLists(b).forEach(walk)
      }
    }
    walk(blocks)
    return out
  }

  /* ================================================================ *
   * 下拉与取值
   * ================================================================ */

  function groupedSelect(
    items: { group: string; value: string; label: string; title?: string }[],
    value: string,
    onChange: (v: string) => void,
    ariaLabel: string,
  ): HTMLSelectElement {
    const sel = elem('select', 'wf-select')
    sel.setAttribute('aria-label', ariaLabel)
    const groups = new Map<string, { value: string; label: string; title?: string }[]>()
    for (const it of items) {
      if (!groups.has(it.group)) groups.set(it.group, [])
      groups.get(it.group)!.push(it)
    }
    for (const [g, list] of groups) {
      const og = elem('optgroup')
      og.label = g
      for (const it of list) {
        const o = elem('option', undefined, it.label)
        o.value = it.value
        if (it.title) o.title = it.title
        og.append(o)
      }
      sel.append(og)
    }
    if (items.some((i) => i.value === value)) sel.value = value
    sel.addEventListener('change', () => onChange(sel.value))
    return sel
  }

  function targetSelect(cur: Target, onChange: (t: Target) => void): HTMLSelectElement {
    return groupedSelect(
      TARGET_META.map((t) => ({ group: t.group, value: t.id, label: t.label, title: t.desc })),
      cur,
      (v) => {
        onChange(v as Target)
        commitNow()
      },
      '目标',
    )
  }

  function textInput(cls: string, label: string, current: string, update: (text: string) => void, max?: number) {
    const input = elem('input', cls)
    input.type = 'text'
    input.value = current
    input.placeholder = label
    input.setAttribute('aria-label', label)
    input.required = true
    if (max) input.maxLength = max
    input.oninput = () => {
      if (!input.value.trim()) return
      current = input.value
      update(current)
      commitNow()
    }
    input.onblur = () => { input.value = current }
    return input
  }

  function numberInput(current: number, update: (n: number) => void, label = '数值', integer = false) {
    const input = elem('input', 'wf-value__num')
    input.type = 'number'
    input.step = integer ? '1' : 'any'
    if (integer) {
      input.min = '-9999'
      input.max = '9999'
    }
    input.inputMode = 'decimal'
    input.value = String(current)
    input.setAttribute('aria-label', label)
    input.oninput = () => {
      const n = input.valueAsNumber
      if (!Number.isFinite(n) || !input.validity.valid) return
      current = n
      update(current)
      commitNow()
    }
    input.onblur = () => { input.value = String(current) }
    return input
  }

  function renderValue(current: Value, onChange: (v: Value) => void, vars: string[]): HTMLElement {
    const wrap = elem('span', 'wf-value')
    const mode = valueMode(current)

    const seg = elem('span', 'wf-value__seg')
    const modes: { id: 'num' | 'var' | 'ref'; label: string; title: string }[] = [
      { id: 'num', label: '数字', title: '直接填一个数字（可为负）' },
      { id: 'var', label: '变量', title: '引用先前「定义变量」的变量' },
      { id: 'ref', label: '取信息', title: '取某目标的某项信息（如费用、列坐标）' },
    ]
    for (const m of modes) {
      const b = button('wf-value__mode' + (m.id === mode ? ' is-on' : ''), m.label, m.title)
      b.addEventListener('click', () => {
        if (m.id === mode) return
        let next: Value
        if (m.id === 'num') next = 0
        else if (m.id === 'var') next = { variable: Array.from(new Set(vars))[0] || '变量1' }
        else next = { target: 'self', field: 'fee' }
        onChange(next)
        commitNow()
        renderCanvas()
      })
      seg.append(b)
    }
    wrap.append(seg)

    if (mode === 'num') {
      wrap.append(numberInput(current as number, onChange))
    } else if (mode === 'var') {
      const cur = current as { variable: string }
      wrap.append(textInput('wf-value__var', '变量名', cur.variable, variable => onChange({ variable })))
      const names = Array.from(new Set(vars))
      if (names.length > 0) wrap.append(elem('span', 'wf-value__hint', '可用变量：' + names.join('、')))
    } else {
      let cur = current as { target: Target; field: Field }
      const tSel = groupedSelect(
        TARGET_META.map((t) => ({ group: t.group, value: t.id, label: t.label, title: t.desc })),
        cur.target,
        (v) => {
          cur = { ...cur, target: v as Target }
          onChange(cur)
          commitNow()
        },
        '目标',
      )
      tSel.classList.add('wf-value__target')
      const fSel = groupedSelect(
        FIELD_META.map((f) => ({ group: f.group, value: f.id, label: f.label, title: f.desc })),
        cur.field,
        (v) => {
          cur = { ...cur, field: v as Field }
          onChange(cur)
          commitNow()
        },
        '信息字段',
      )
      fSel.classList.add('wf-value__field')
      wrap.append(tSel, fSel)
    }
    return wrap
  }

  /* ================================================================ *
   * 积木
   * ================================================================ */

  function blockActions(host: HTMLElement, block: Block): void {
    const id = idOf(block)
    const up = button('wf-act', '↑', '上移')
    up.addEventListener('click', () => {
      const arr = parentMap.get(id)
      if (!arr) return
      const i = arr.indexOf(block)
      if (i > 0) {
        ;[arr[i - 1], arr[i]] = [arr[i], arr[i - 1]]
        commitNow()
        renderCanvas()
      }
    })
    const down = button('wf-act', '↓', '下移')
    down.addEventListener('click', () => {
      const arr = parentMap.get(id)
      if (!arr) return
      const i = arr.indexOf(block)
      if (i >= 0 && i < arr.length - 1) {
        ;[arr[i + 1], arr[i]] = [arr[i], arr[i + 1]]
        commitNow()
        renderCanvas()
      }
    })
    const copy = button('wf-act', '复制', '复制此积木（含子积木）')
    copy.addEventListener('click', () => {
      const arr = parentMap.get(id)
      if (!arr) return
      const i = arr.indexOf(block)
      if (i < 0) return
      arr.splice(i + 1, 0, clone(block))
      commitStructure(() => arr.splice(i + 1, 1))
    })
    const del = button('wf-act wf-act--danger', '删除', '删除此积木（含子积木）')
    del.addEventListener('click', () => {
      const arr = parentMap.get(id)
      if (!arr) return
      const i = arr.indexOf(block)
      if (i >= 0) {
        arr.splice(i, 1)
        commitNow()
        renderCanvas()
      }
    })
    host.append(up, down, copy, del)
  }

  function branch(label: string, arr: Block[], depth: number, vars: string[]): HTMLElement {
    const wrap = elem('div', 'wf-branch')
    wrap.append(elem('div', 'wf-branch__label', label))
    wrap.append(renderList(arr, depth, vars))
    return wrap
  }

  function renderChoices(row: HTMLElement, label: string, choices: Choice[], depth: number, vars: string[]) {
    choices.forEach((choice, i) => {
      const wrap = elem('div', 'wf-branch')
      const head = elem('div', 'wf-choice__head')
      const name = `${label} ${i + 1}`
      const del = button('wf-act wf-act--danger', '删除选项', `删除${name}及其积木`)
      del.disabled = choices.length === 1
      del.onclick = () => {
        choices.splice(i, 1)
        commitNow()
        renderCanvas()
      }
      head.append(elem('span', 'wf-branch__label', name), textInput('wf-choice__label', name, choice.label, text => { choice.label = text }, 120), del)
      wrap.append(head, renderList(choice.body, depth, vars))
      row.append(wrap)
    })
    const add = button('wf-choice__add', '＋ 添加选项', '最多 8 个选项')
    add.disabled = choices.length >= 8
    add.onclick = () => {
      const next: Choice = { label: `选项 ${choices.length + 1}`, body: [] }
      choices.push(next)
      commitStructure(() => choices.pop(), next.body)
    }
    row.append(add)
  }

  function packItems(type: 'uid' | 'zid') {
    return type === 'uid'
      ? opts.pack.units.map(u => ({ group: '单位', value: String(u.uid), label: `UID ${u.uid} · ${u.name}` }))
      : opts.pack.cards.map(c => ({ group: '战术牌', value: String(c.zid), label: `ZID ${c.zid} · ${c.name}` }))
  }

  function renderExtension(row: HTMLElement, sentence: HTMLElement, block: Block, depth: number, vars: string[]) {
    const meta = extensions[block.op]
    const fields: Record<string, unknown> = block
    sentence.append(elem('span', 'wf-block__lead', meta.label))
    for (const [key, [label, type]] of Object.entries(meta.params)) {
      const value = fields[key]
      if (type === 'body') {
        row.append(branch(label, value as Block[], depth + 1, vars))
        continue
      }
      if (type === 'options') {
        renderChoices(row, label, value as Choice[], depth + 1, vars)
        continue
      }
      const param = elem('div', 'wf-param')
      param.dataset.param = key
      param.append(elem('span', 'wf-block__word', label))
      const update = (next: unknown) => { fields[key] = next }
      if (type === 'value') param.append(renderValue(value as Value, update, vars))
      else if (type === 'number') param.append(numberInput(value as number, update, label, true))
      else if (type === 'text') param.append(textInput('wf-param__text', label, value as string, update, 120))
      else if (type === 'target') {
        const select = targetSelect(value as Target, update)
        select.setAttribute('aria-label', label)
        param.append(select)
      } else {
        const id = type === 'uid' || type === 'zid'
        const items = id ? packItems(type) : Object.entries(enums[type]).map(([v, name]) => ({ group: label, value: v, label: name }))
        if (id && !items.some(it => it.value === String(value))) {
          items.unshift({ group: '当前编号', value: String(value), label: `${type.toUpperCase()} ${value} · 规则包中不存在` })
          param.classList.add('is-missing')
        }
        param.append(groupedSelect(items, String(value), next => {
          update(id ? Number(next) : next)
          param.classList.remove('is-missing')
          commitNow()
        }, label))
      }
      sentence.append(param)
    }
    if (meta.group === '规则' && ruleKind(block.op) !== kind) {
      sentence.append(elem('span', 'wf-block__warning', `仅用于${KIND_LABEL[ruleKind(block.op)]}，在本${KIND_LABEL[kind]}上不生效。`))
    }
    sentence.append(elem('span', 'wf-block__hint', meta.desc))
  }

  function renderBlock(block: Block, depth: number, vars: string[]): HTMLElement {
    const row = elem('div', 'wf-block wf-block--' + GROUP_KEY[byOp.get(block.op)!.group])
    row.dataset.block = String(idOf(block))
    row.dataset.op = block.op

    const head = elem('div', 'wf-block__head')
    const grip = elem('span', 'wf-block__grip', '⋮⋮')
    grip.title = '拖动以移动此积木'
    grip.draggable = true
    grip.addEventListener('dragstart', (ev) => startBlockDrag(ev, block))
    grip.addEventListener('dragend', endDrag)
    const sentence = elem('div', 'wf-block__sentence')
    const actions = elem('div', 'wf-block__actions')
    blockActions(actions, block)
    head.append(grip, sentence, actions)
    row.append(head)

    switch (block.op) {
      case 'cancel': {
        sentence.append(elem('span', 'wf-block__tag', '阻止默认行为'), elem('span', 'wf-block__hint', '仅「之前」事件有效'))
        break
      }
      case 'fee':
      case 'free':
      case 'hide':
      case 'draw':
      case 'give': {
        const b = block as ValueOpBlock
        const labels: Record<string, string> = {
          fee: '费用增减',
          free: '免费部署次数',
          hide: '隐匿',
          draw: '抽牌',
          give: '给予战术牌',
        }
        sentence.append(elem('span', 'wf-block__lead', labels[b.op]))
        sentence.append(targetSelect(b.target, (t) => (b.target = t)))
        if (b.op === 'hide') sentence.append(elem('span', 'wf-block__word', '持续'))
        else if (b.op === 'give') sentence.append(elem('span', 'wf-block__word', 'ZID'))
        else sentence.append(elem('span', 'wf-block__word', '为'))
        sentence.append(renderValue(b.value, v => { b.value = v }, vars))
        if (b.op === 'hide') sentence.append(elem('span', 'wf-block__word', '回合'))
        if (b.op === 'fee') sentence.append(elem('span', 'wf-block__hint', '负数表示扣费'))
        if (b.op === 'give') {
          const names = opts.pack.cards.slice(0, 6).map((c) => `${c.name}(ZID ${c.zid})`).join('、')
          if (names) sentence.append(elem('span', 'wf-block__hint', '可用：' + names))
        }
        break
      }
      case 'kill':
      case 'remove':
      case 'destroy': {
        const b = block as DeathOpBlock
        const labels: Record<string, string> = { kill: '击杀', remove: '消灭', destroy: '毁灭' }
        sentence.append(elem('span', 'wf-block__lead', '使'), targetSelect(b.target, (t) => (b.target = t)), elem('span', 'wf-block__tag', labels[b.op]))
        break
      }
      case 'set': {
        const b = block as SetBlock
        const nameInput = textInput('wf-set__name', '变量名', b.name, name => { b.name = name })
        sentence.append(elem('span', 'wf-block__lead', '定义变量'), nameInput, elem('span', 'wf-block__word', '='))
        sentence.append(renderValue(b.value, v => { b.value = v }, vars))
        break
      }
      case 'if': {
        const b = block as IfBlock
        sentence.append(elem('span', 'wf-block__lead', '如果'))
        sentence.append(renderValue(b.left, v => { b.left = v }, vars))
        const cmp = groupedSelect(
          CMP_META.map((c) => ({ group: '比较', value: c.id, label: c.label })),
          b.cmp,
          (v) => {
            b.cmp = v as IfBlock['cmp']
            commitNow()
          },
          '比较方式',
        )
        cmp.classList.add('wf-select--cmp')
        sentence.append(cmp)
        sentence.append(renderValue(b.right, v => { b.right = v }, vars))
        row.append(branch('那么', b.then, depth + 1, vars))
        row.append(branch('否则', b.else, depth + 1, vars))
        break
      }
      case 'repeat': {
        const b = block as RepeatBlock
        sentence.append(elem('span', 'wf-block__lead', '重复'))
        sentence.append(renderValue(b.value, v => { b.value = v }, vars))
        sentence.append(elem('span', 'wf-block__word', '次'))
        row.append(branch('循环体', b.body, depth + 1, vars))
        break
      }
      case 'each': {
        const b = block as EachBlock
        sentence.append(elem('span', 'wf-block__lead', '对每个'), targetSelect(b.target, (t) => (b.target = t)), elem('span', 'wf-block__word', '中的每一项'))
        sentence.append(elem('span', 'wf-block__hint', '循环内用「当前循环项」引用'))
        row.append(branch('循环体', b.body, depth + 1, vars))
        break
      }
      default:
        renderExtension(row, sentence, block, depth, vars)
    }

    return row
  }

  /* ================================================================ *
   * 列表与拖放
   * ================================================================ */

  function renderList(arr: Block[], depth: number, vars: string[]): HTMLElement {
    const list = elem('div', 'wf-list')
    listOf.set(list, arr)
    if (arr.length === 0) list.classList.add('is-empty')

    for (const b of arr) {
      parentMap.set(idOf(b), arr)
      list.append(renderBlock(b, depth, vars))
    }

    const rules = ruleLists.has(arr)
    const add = button('wf-list__add', rules ? '＋ 添加规则' : '＋ 添加积木', '在此处插入一个积木')
    add.addEventListener('click', () => openPicker(rules, (block) => insertInto(arr, arr.length, block)))
    list.append(add)

    list.addEventListener('dragover', (ev) => {
      if (!dragPayload || !ownsList(list, ev)) return
      ev.preventDefault()
      ev.stopPropagation()
      if (ev.dataTransfer) ev.dataTransfer.dropEffect = dragPayload.kind === 'new' ? 'copy' : 'move'
      showDropLine(list, pointerIndex(list, ev.clientY))
      list.classList.add('is-dropactive')
    })
    list.addEventListener('dragleave', (ev) => {
      if (ev.target === list) {
        hideDropLine(list)
        list.classList.remove('is-dropactive')
      }
    })
    list.addEventListener('drop', (ev) => {
      if (!dragPayload || !ownsList(list, ev)) return
      ev.preventDefault()
      ev.stopPropagation()
      const idx = pointerIndex(list, ev.clientY)
      hideDropLine(list)
      list.classList.remove('is-dropactive')
      const payload = dragPayload
      dragPayload = null
      if (payload.kind === 'new') insertInto(arr, idx, makeBlock(payload.type))
      else moveBlock(payload.id, arr, idx)
    })
    list.addEventListener('pointerdown', (ev) => {
      const t = ev.target as HTMLElement
      if (t.closest('button') || t.closest('input') || t.closest('select') || t.closest('label')) return
      if (!ownsList(list, ev)) return
      setFocusList(arr)
    })

    if (focusList === arr) list.classList.add('is-focus')
    return list
  }

  function pointerIndex(list: HTMLElement, clientY: number): number {
    const rows = Array.from(list.children).filter((c) => c.classList.contains('wf-block')) as HTMLElement[]
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i].getBoundingClientRect()
      if (clientY < r.top + r.height / 2) return i
    }
    return rows.length
  }

  /** 事件目标是否属于“最近的”这个列表，避免嵌套列表互相冒泡串扰。 */
  function ownsList(list: HTMLElement, ev: Event): boolean {
    const target = ev.target
    if (!(target instanceof Element)) return false
    const nearest = target.closest('.wf-list')
    return nearest === list
  }

  function showDropLine(list: HTMLElement, index: number): void {
    // 清理其他列表上的指示线与悬停态，避免嵌套拖动时残留。
    document.querySelectorAll('.wf-dropline').forEach((n) => {
      if (n.parentElement !== list) n.remove()
    })
    document.querySelectorAll('.wf-list.is-dropactive').forEach((n) => {
      if (n !== list) n.classList.remove('is-dropactive')
    })
    let line = list.querySelector(':scope > .wf-dropline') as HTMLElement | null
    if (!line) {
      line = elem('div', 'wf-dropline')
      list.append(line)
    }
    const rows = Array.from(list.children).filter((c) => c.classList.contains('wf-block')) as HTMLElement[]
    const addBtn = list.querySelector(':scope > .wf-list__add')
    if (index < rows.length) list.insertBefore(line, rows[index])
    else if (addBtn) list.insertBefore(line, addBtn)
    else list.append(line)
  }

  function hideDropLine(list: HTMLElement): void {
    const line = list.querySelector(':scope > .wf-dropline')
    if (line) line.remove()
  }

  function startBlockDrag(ev: DragEvent, block: Block): void {
    dragPayload = { kind: 'move', id: idOf(block) }
    if (ev.dataTransfer) {
      ev.dataTransfer.effectAllowed = 'move'
      ev.dataTransfer.setData('text/plain', 'wf-move:' + idOf(block))
    }
  }
  function startPaletteDrag(ev: DragEvent, type: BlockType): void {
    dragPayload = { kind: 'new', type }
    if (ev.dataTransfer) {
      ev.dataTransfer.effectAllowed = 'copy'
      ev.dataTransfer.setData('text/plain', 'wf-new:' + type)
    }
  }
  function endDrag(): void {
    dragPayload = null
    document.querySelectorAll('.wf-list.is-dropactive').forEach((n) => n.classList.remove('is-dropactive'))
    document.querySelectorAll('.wf-dropline').forEach((n) => n.remove())
  }

  function containsArr(block: Block, target: Block[]): boolean {
    return childLists(block).some(list => list === target || list.some(b => containsArr(b, target)))
  }

  function moveBlock(id: number, targetArr: Block[], index: number): void {
    const src = parentMap.get(id)
    const block = objMap.get(id)
    if (!src || !block) return
    if (containsArr(block, targetArr)) {
      opts.notify('不能把一个积木移动到它自身的子级里。')
      return
    }
    const si = src.indexOf(block)
    if (si < 0) return
    let ti = index
    if (src === targetArr && si < ti) ti -= 1
    src.splice(si, 1)
    ti = Math.max(0, Math.min(ti, targetArr.length))
    targetArr.splice(ti, 0, block)
    commitStructure(() => {
      targetArr.splice(ti, 1)
      src.splice(si, 0, block)
    }, targetArr)
  }

  function insertInto(arr: Block[], index: number, block: Block): void {
    const at = Math.max(0, Math.min(index, arr.length))
    arr.splice(at, 0, block)
    commitStructure(() => arr.splice(at, 1), arr)
  }

  function setFocusList(arr: Block[] | null): void {
    focusList = arr
    document.querySelectorAll('.wf-blocks .wf-list.is-focus').forEach((n) => n.classList.remove('is-focus'))
    if (arr) {
      root.querySelectorAll('.wf-list').forEach((n) => {
        if (listOf.get(n) === arr) n.classList.add('is-focus')
      })
    }
    if (focusHintEl) focusHintEl.textContent = arr ? '插入点：已选中的积木串末尾' : '插入点：默认第一个事件末尾'
  }

  /* ================================================================ *
   * 积木选择面板
   * ================================================================ */

  function openPicker(rules: boolean, onPick: (block: Block) => void): void {
    const backdrop = elem('dialog', 'wf-picker')
    const title = rules ? '添加规则' : '添加积木'
    backdrop.setAttribute('aria-label', title)
    const panel = elem('div', 'wf-picker__panel')
    const head = elem('div', 'wf-picker__head')
    head.append(elem('span', 'wf-picker__title', title))
    const close = button('wf-picker__close', '关闭')
    head.append(close)
    const search = elem('input', 'wf-picker__search')
    search.type = 'text'
    search.placeholder = '搜索积木…'
    search.setAttribute('aria-label', '搜索积木')
    const body = elem('div', 'wf-picker__body')
    panel.append(head, search, body)
    backdrop.append(panel)

    const items = paletteMeta.filter(m => isRule(m.type) === rules).map((m) => {
      const b = button('wf-picker__item wf-picker__item--' + GROUP_KEY[m.group], '')
      b.dataset.op = m.type
      b.append(elem('span', 'wf-picker__item-label', m.label), elem('span', 'wf-picker__item-desc', m.desc))
      b.addEventListener('click', () => {
        teardown()
        onPick(makeBlock(m.type))
      })
      return { meta: m, el: b }
    })
    for (const g of BLOCK_GROUPS) {
      if (!items.some(it => it.meta.group === g)) continue
      const sec = elem('div', 'wf-picker__group')
      sec.append(elem('div', 'wf-picker__group-title', g))
      for (const it of items) if (it.meta.group === g) sec.append(it.el)
      body.append(sec)
    }
    const empty = elem('div', 'wf-picker__empty', '没有匹配的积木')
    empty.hidden = true
    body.append(empty)

    const filter = (): void => {
      const q = search.value.trim().toLowerCase()
      let any = false
      for (const it of items) {
        const hit = !q || `${it.meta.type} ${it.meta.label} ${it.meta.desc}`.toLowerCase().includes(q)
        it.el.hidden = !hit
        if (hit) any = true
      }
      body.querySelectorAll('.wf-picker__group').forEach((sec) => {
        const el = sec as HTMLElement
        el.hidden = !Array.from(el.querySelectorAll('.wf-picker__item')).some((n) => !(n as HTMLElement).hidden)
      })
      empty.hidden = any
    }
    search.addEventListener('input', filter)

    function teardown(): void {
      backdrop.close()
    }
    backdrop.addEventListener('close', () => backdrop.remove(), { once: true })
    close.addEventListener('click', teardown)
    backdrop.addEventListener('click', (ev) => {
      if (ev.target === backdrop) teardown()
    })
    root.append(backdrop)
    backdrop.showModal()
    search.focus()
  }

  function makeBlock(type: BlockType): Block {
    switch (type) {
      case 'cancel':
        return { op: 'cancel' }
      case 'fee':
        return { op: 'fee', target: 'self', value: 1 }
      case 'free':
        return { op: 'free', target: 'self', value: 1 }
      case 'hide':
        return { op: 'hide', target: 'unit', value: 1 }
      case 'draw':
        return { op: 'draw', target: 'self', value: 1 }
      case 'give':
        return { op: 'give', target: 'self', value: 0 }
      case 'kill':
        return { op: 'kill', target: 'enemies' }
      case 'remove':
        return { op: 'remove', target: 'unit' }
      case 'destroy':
        return { op: 'destroy', target: 'unit' }
      case 'set':
        return { op: 'set', name: '变量1', value: 0 }
      case 'if':
        return { op: 'if', left: 0, cmp: '==', right: 0, then: [], else: [] }
      case 'repeat':
        return { op: 'repeat', value: 1, body: [] }
      case 'each':
        return { op: 'each', target: 'all', body: [] }
      default: {
        const block: Record<string, unknown> = { op: type }
        for (const [key, [, param, initial]] of Object.entries(extensions[type].params)) {
          if (param === 'uid') block[key] = opts.pack.units[0]?.uid ?? initial
          else if (param === 'zid') block[key] = opts.pack.cards[0]?.zid ?? initial
          else block[key] = clone(initial)
        }
        return block as Block
      }
    }
  }

  /* ================================================================ *
   * 事件卡片
   * ================================================================ */

  function defaultEvent(): Hook['event'] {
    return kind === 'unit' ? 'deploy' : kind === 'country' ? 'turnStart' : 'play'
  }
  function defaultScope(): Hook['scope'] {
    return kind === 'unit' ? 'unit' : 'self'
  }
  function makeHook(rules = false): Hook {
    return { event: rules ? 'rules' : defaultEvent(), when: 'after', scope: defaultScope(), blocks: [] }
  }

  function renderHook(hook: Hook, index: number): HTMLElement {
    const card = elem('article', 'wf-hook')
    card.dataset.hook = String(index)
    const rules = hook.event === 'rules'
    if (rules) ruleLists.add(hook.blocks)
    else ruleLists.delete(hook.blocks)

    const hat = elem('div', 'wf-hook__hat')
    hat.append(elem('span', 'wf-hook__badge', rules ? '声明' : '当'))

    const available = events.some(e => e.id === hook.event) ? events : [...events, EVENT_BY_ID[hook.event]]
    const recommended = available.filter((e) => e.kinds.includes(kind))
    const rest = available.filter((e) => !e.kinds.includes(kind))
    const evSel = groupedSelect(
      [
        ...recommended.map((e) => ({ group: '推荐事件', value: e.id, label: e.label, title: e.desc })),
        ...rest.map((e) => ({ group: '其他事件', value: e.id, label: e.label, title: e.desc })),
      ],
      hook.event,
      (v) => {
        if ((v === 'rules') !== rules && hook.blocks.length) {
          evSel.value = hook.event
          opts.notify('常驻规则与触发积木不能混用。请新建一组，或先清空本组积木。')
          return
        }
        hook.event = v as Hook['event']
        if (v === 'rules') {
          hook.when = 'after'
          hook.scope = defaultScope()
        }
        commitNow()
        renderCanvas()
      },
      '事件',
    )
    evSel.classList.add('wf-hook__event')
    hat.append(evSel)

    const whenSel = groupedSelect(
      WHEN_META.map((w) => ({ group: '时机', value: w.id, label: w.label, title: w.desc })),
      hook.when,
      (v) => {
        hook.when = v as Hook['when']
        commitNow()
        renderCanvas()
      },
      '时机',
    )
    whenSel.classList.add('wf-hook__when')
    if (!rules) hat.append(whenSel)

    const actions = elem('div', 'wf-hook__actions')
    const up = button('wf-act', '↑', '上移事件')
    up.addEventListener('click', () => {
      if (index > 0) {
        ;[model[index - 1], model[index]] = [model[index], model[index - 1]]
        commitNow()
        renderCanvas()
      }
    })
    const down = button('wf-act', '↓', '下移事件')
    down.addEventListener('click', () => {
      if (index < model.length - 1) {
        ;[model[index + 1], model[index]] = [model[index], model[index + 1]]
        commitNow()
        renderCanvas()
      }
    })
    const dup = button('wf-act', '复制', '复制此事件')
    dup.addEventListener('click', () => {
      model.splice(index + 1, 0, clone(hook))
      commitStructure(() => model.splice(index + 1, 1))
    })
    const del = button('wf-act wf-act--danger', '删除', '删除此事件')
    del.addEventListener('click', () => {
      model.splice(index, 1)
      commitNow()
      renderCanvas()
    })
    actions.append(up, down, dup, del)
    hat.append(actions)
    card.append(hat)

    const meta = EVENT_BY_ID[hook.event]
    card.append(elem('div', 'wf-hook__desc', meta ? meta.desc : ''))

    const scopeRow = elem('div', 'wf-hook__scope')
    if (rules) {
      scopeRow.append(elem('span', 'wf-hook__scope-note', `作用域：本${KIND_LABEL[kind]}`))
    } else if (kind === 'card') {
      scopeRow.append(elem('span', 'wf-hook__scope-note', '作用域：本战术牌自身，无需设置。'))
    } else {
      scopeRow.append(elem('span', 'wf-hook__scope-label', '作用域'))
      const scopeOptions = SCOPE_META[kind].map((s) => ({ group: '作用域', value: s.id, label: s.label, title: s.desc }))
      if (!SCOPE_META[kind].some((s) => s.id === hook.scope)) {
        scopeOptions.unshift({ group: '当前（不适用于本类型）', value: hook.scope, label: hook.scope, title: '该作用域来自其他类型的效果，建议改为本类型可用的作用域。' })
      }
      scopeRow.append(
        groupedSelect(
          scopeOptions,
          hook.scope,
          (v) => {
            hook.scope = v as Hook['scope']
            commitNow()
            renderCanvas()
          },
          '作用域',
        ),
      )
      const sc = SCOPE_META[kind].find((s) => s.id === hook.scope)
      if (sc) scopeRow.append(elem('span', 'wf-hook__scope-hint', sc.desc))
    }
    card.append(scopeRow)

    const vars = collectVars(hook.blocks)
    const body = elem('div', 'wf-hook__body')
    body.append(renderList(hook.blocks, 1, vars))
    card.append(body)

    return card
  }

  /* ================================================================ *
   * 外壳
   * ================================================================ */

  const inner = elem('div', 'wf-blocks__inner')

  const bar = elem('div', 'wf-blocks__bar')
  const titles = elem('div', 'wf-blocks__titles')
  titles.append(elem('div', 'wf-blocks__title', '效果积木'), elem('div', 'wf-blocks__subtitle', KIND_LABEL[kind] + ' · 拖拽或点选搭出触发效果'))
  const barActions = elem('div', 'wf-blocks__bar-actions')

  const newBtn = button('wf-btn wf-btn--primary', '＋ 新建事件', '新增一个事件积木组')
  const rulesBtn = button('wf-btn', '＋ 常驻规则', '新增一组不依赖触发时机的规则')
  const importBtn = button('wf-btn', '导入', '从 .json 文件导入效果积木')
  const exportBtn = button('wf-btn', '导出', '把当前效果积木导出为 .json 文件')
  const aiBtn = button('wf-btn wf-ai-open', 'AI 生成', '用一句话生成效果积木')
  const helpBtn = button('wf-btn', '说明', '查看积木与事件说明')
  barActions.append(newBtn, rulesBtn, aiBtn, importBtn, exportBtn, helpBtn)
  bar.append(titles, barActions)
  inner.append(bar, invalid)

  const help = elem('div', 'wf-blocks__help')
  help.hidden = true
  for (const section of buildHelp()) help.append(section)
  inner.append(help)

  const layout = elem('div', 'wf-blocks__layout')
  const palette = elem('aside', 'wf-blocks__palette')
  const paletteTabs = elem('div', 'wf-palette__tabs')
  paletteTabs.append(elem('div', 'wf-palette__title', '积木库'))
  palette.append(paletteTabs)
  for (const g of BLOCK_GROUPS) {
    const sec = elem('div', 'wf-palette__group')
    const tab = button('wf-palette__tab', g)
    tab.dataset.group = GROUP_KEY[g]
    tab.setAttribute('aria-pressed', String(g === '效果'))
    sec.hidden = g !== '效果'
    tab.onclick = () => {
      paletteTabs.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b === tab)))
      palette.querySelectorAll<HTMLElement>('.wf-palette__group').forEach(group => { group.hidden = group !== sec })
    }
    paletteTabs.append(tab)
    for (const m of paletteMeta.filter((x) => x.group === g)) {
      const chip = button('wf-chip wf-chip--' + GROUP_KEY[g], '')
      chip.dataset.op = m.type
      chip.title = m.desc
      chip.draggable = true
      chip.append(elem('span', 'wf-chip__dot'), elem('span', 'wf-chip__label', m.label))
      chip.addEventListener('dragstart', (ev) => startPaletteDrag(ev, m.type))
      chip.addEventListener('dragend', endDrag)
      chip.addEventListener('click', () => {
        insertFromPalette(m.type)
      })
      sec.append(chip)
    }
    palette.append(sec)
  }
  layout.append(palette)

  const canvasWrap = elem('div', 'wf-blocks__canvas-wrap')
  const canvasHead = elem('div', 'wf-canvas__head')
  const countLabel = elem('span', 'wf-canvas__count', '')
  focusHintEl = elem('span', 'wf-canvas__focus', '插入点：默认第一个事件末尾')
  canvasHead.append(countLabel, focusHintEl)
  const canvas = elem('div', 'wf-blocks__canvas')
  canvasWrap.append(canvasHead, canvas)
  layout.append(canvasWrap)
  inner.append(layout)

  const fileInput = elem('input', 'wf-file')
  fileInput.type = 'file'
  fileInput.accept = '.json,application/json'
  fileInput.hidden = true
  inner.append(fileInput)

  root.append(inner)

  /* ---- AI 编译：仅在用户主动请求时连接模型；确认前不写入草稿。 ---- */
  const ai = elem('div', 'wf-ai')
  ai.hidden = true
  inner.append(ai)
  const settings = elem('div', 'wf-ai__settings')
  ai.append(settings)
  function input(label: string, hint: string, type = 'text') {
    const field = elem('label', 'wf-ai__field', label)
    const control = elem('input')
    control.type = type
    control.placeholder = hint
    control.autocomplete = 'off'
    control.spellcheck = false
    field.append(control)
    settings.append(field)
    return control
  }
  const base = input('BaseURL', 'https://api.example.com/v1', 'url')
  const modelId = input('modelId', '模型编号')
  const key = input('API Key', '无需密钥时留空', 'password')
  const prompt = input('效果描述', { unit: '部署后，己方获得 2 费用', card: '打出后，己方抽两张牌', country: '己方回合开始时获得一次免费部署' }[kind])
  prompt.maxLength = 2000
  const config = connections.get(opts.pack)
  if (config) { base.value = config.baseURL; modelId.value = config.modelId; key.value = config.apiKey }
  const tools = elem('div', 'wf-ai__tools')
  const generate = button('wf-btn wf-btn--primary', '生成预览')
  const cancel = button('wf-btn', '取消生成')
  const forget = button('wf-btn', '清除密钥')
  cancel.hidden = true
  const feedback = elem('div', 'wf-ai__status')
  feedback.setAttribute('role', 'status')
  const preview = elem('div', 'wf-ai__preview')
  const apply = button('wf-btn wf-btn--primary', '确认追加')
  apply.hidden = true
  tools.append(generate, cancel, forget)
  ai.append(elem('div', 'wf-ai__note', '浏览器直连 OpenAI 兼容接口，发送描述和积木规则。仅使用可信地址，需支持跨域。密钥仅在本次工坊中保留，不随规则包保存。'), tools, feedback, preview, apply)
  let request: AbortController | null = null
  let pending: Hook[] = []
  function resetPreview() {
    pending = []
    preview.replaceChildren()
    apply.hidden = true
    feedback.textContent = ''
  }
  function showSection(section: HTMLElement) {
    layout.hidden = section !== layout || !invalid.hidden
    help.hidden = section !== help
    ai.hidden = section !== ai
    aiBtn.setAttribute('aria-expanded', String(!ai.hidden))
    helpBtn.setAttribute('aria-expanded', String(!help.hidden))
    aiBtn.textContent = ai.hidden ? 'AI 生成' : '返回编辑'
    helpBtn.textContent = help.hidden ? '说明' : '返回编辑'
    if (ai.hidden) request?.abort()
  }
  showSection(layout)
  aiBtn.onclick = () => showSection(ai.hidden ? ai : layout)
  helpBtn.onclick = () => showSection(help.hidden ? help : layout)
  settings.oninput = resetPreview
  base.oninput = () => { key.value = ''; connections.delete(opts.pack) }
  forget.onclick = () => { key.value = ''; connections.delete(opts.pack) }
  cancel.onclick = () => request?.abort()
  prompt.onkeydown = ev => { if (ev.key === 'Enter' && !ev.isComposing) generate.click() }
  generate.onclick = async () => {
    if (request) return
    resetPreview()
    const controller = request = new AbortController()
    const { signal } = controller
    const timeout = window.setTimeout(() => controller.abort('timeout'), 60000)
    const connection = { baseURL: base.value.trim(), apiKey: key.value.trim(), modelId: modelId.value.trim() }
    connections.set(opts.pack, connection)
    const fields = [base, key, modelId, prompt, generate, forget]
    fields.forEach(f => { f.disabled = true })
    cancel.hidden = false
    feedback.textContent = '正在生成效果…'
    try {
      const terms = (rows: { id: string; label: string }[]) => rows.map(r => r.id + '=' + r.label).join('、')
      const target = opts.cardTarget?.()
      const schema = instructions(kind, target, [
        'event：' + terms(events),
        'scope：' + terms(SCOPE_META[kind]),
        'target：' + terms(TARGET_META),
        'field：' + terms(FIELD_META),
      ].join('\n'))
      const raw = await generateEffects(connection, prompt.value.trim(), schema, signal)
      signal.throwIfAborted()
      const hooks = validateHooks(raw, kind)
      checkGenerated(hooks, kind, opts.pack, target)
      feedback.textContent = '正在校验积木…'
      await api('validate-entity', { version: 1, kind: 'hooks', data: hooks }, undefined, signal)
      signal.throwIfAborted()
      pending = hooks
      preview.replaceChildren(...hooks.map(h => previewEffect(h, kind)))
      feedback.textContent = `已校验 ${hooks.length} 个事件。请核对效果，确认后追加，保留已有事件。`
      apply.hidden = false
    } catch (err) {
      feedback.textContent = signal.aborted ? signal.reason === 'timeout' ? '请求超时，请重试。' : '生成已取消。'
        : err instanceof Error ? err.message : '生成失败，请重试。'
    } finally {
      clearTimeout(timeout)
      request = null
      cancel.hidden = true
      fields.forEach(f => { f.disabled = false })
    }
  }
  apply.onclick = () => {
    if (destroyed || !pending.length) return
    try {
      checkGenerated(pending, kind, opts.pack, opts.cardTarget?.())
      validateHooks([...model, ...pending], kind)
    } catch (err) { feedback.textContent = err instanceof Error ? err.message : '追加失败。'; return }
    const first = model.length
    model.push(...pending)
    focusList = pending[0].blocks
    resetPreview()
    showSection(layout)
    commitNow()
    renderCanvas()
    canvas.children[first]?.scrollIntoView({ block: 'nearest' })
  }

  /* ---- 新建 ---- */
  function addHook(rules: boolean) {
    showSection(layout)
    if (rules || paletteTabs.querySelector('[data-group=rule][aria-pressed=true]')) {
      paletteTabs.querySelector<HTMLButtonElement>(rules ? '[data-group=rule]' : '[data-group=effect]')?.click()
    }
    const created = makeHook(rules)
    model.push(created)
    focusList = created.blocks
    commitNow()
    renderCanvas()
    const cards = canvas.querySelectorAll('.wf-hook')
    const last = cards[cards.length - 1] as HTMLElement | undefined
    if (last) last.scrollIntoView({ block: 'nearest' })
  }
  newBtn.onclick = () => addHook(false)
  rulesBtn.onclick = () => addHook(true)

  /* ---- 导入 ---- */
  let importSeq = 0
  importBtn.addEventListener('click', () => {
    fileInput.value = ''
    fileInput.click()
  })
  fileInput.addEventListener('change', () => {
    const file = fileInput.files && fileInput.files[0]
    if (!file) return
    const token = ++importSeq
    const reader = new FileReader()
    reader.onload = () => {
      if (destroyed || token !== importSeq) return
      void handleImport(reader.result, token)
    }
    reader.onerror = () => {
      if (destroyed || token !== importSeq) return
      opts.notify('导入失败：读取文件出错。')
    }
    reader.readAsText(file)
  })

  async function handleImport(result: string | ArrayBuffer | null, token: number): Promise<void> {
    try {
      if (typeof result !== 'string') throw new Error('无法读取文件内容。')
      let parsed: unknown
      try {
        parsed = JSON.parse(result) as unknown
      } catch {
        throw new Error('文件不是合法的 JSON。')
      }
      const loaded = extractHooks(parsed)
      // 本地先做结构校验，再交由服务端做完整校验（含所有约束）。
      const payload = { version: 1 as const, kind: 'hooks' as const, data: loaded }
      let serverOk = true
      try {
        await api<{ ok: true }>('validate-entity', payload)
      } catch (err) {
        const status = (err as { status?: number }).status
        if (status === 0 || status === 404) {
          // 服务端暂未提供该接口时，退回本地结构校验（已通过）。
          serverOk = false
        } else {
          throw err
        }
      }
      if (destroyed || token !== importSeq) return
      invalid.hidden = true
      resetPreview()
      showSection(layout)
      model = loaded
      focusList = null
      commitNow()
      renderCanvas()
      opts.notify(
        `已导入 ${loaded.length} 个事件${serverOk ? '' : '（服务端校验暂不可用，已在本地校验）'}。`,
      )
    } catch (err) {
      if (destroyed || token !== importSeq) return
      opts.notify('导入失败：' + (err instanceof Error ? err.message : String(err)))
    }
  }

  const ENTITY_KINDS = new Set<string>(['unit', 'country', 'card'])
  function extractHooks(parsed: unknown): Hook[] {
    // 兼容直接是 Hook 数组的文件。
    if (Array.isArray(parsed)) return loadHooks(parsed)
    if (!isObj(parsed)) throw new Error('文件格式不是有效的效果积木文件。')
    // 独立效果积木文件的 kind 必须是 hooks，否则视为导错了文件。
    if (parsed.kind !== 'hooks') {
      const raw = parsed.kind
      const label = typeof raw === 'string' && ENTITY_KINDS.has(raw) ? KIND_LABEL[raw as BlocksKind] : String(raw ?? '未知')
      throw new Error(`这不是「效果积木」文件（读到的是「${label}」）。请导入由「导出」生成的效果积木文件。`)
    }
    if (!('data' in parsed)) throw new Error('文件缺少 data 字段。')
    return loadHooks(parsed.data)
  }

  /* ---- 导出 ---- */
  exportBtn.addEventListener('click', () => {
    try {
      const data = { version: 1 as const, kind: 'hooks' as const, data: clone(model) }
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `战棋效果-${KIND_LABEL[kind]}.hooks.json`
      document.body.append(a)
      a.click()
      a.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 2000)
      opts.notify('已导出效果积木文件。')
    } catch {
      opts.notify('导出失败。')
    }
  })

  /* ================================================================ *
   * 渲染画布
   * ================================================================ */

  function isReachable(arr: Block[]): boolean {
    return model.some(h => h.blocks === arr || h.blocks.some(b => containsArr(b, arr)))
  }

  function insertFromPalette(type: BlockType) {
    const rules = isRule(type)
    const target = focusList && ruleLists.has(focusList) === rules ? focusList : model.find(h => (h.event === 'rules') === rules)?.blocks
    const block = makeBlock(type)
    if (target) insertInto(target, target.length, block)
    else {
      const hook = makeHook(rules)
      hook.blocks.push(block)
      model.push(hook)
      commitStructure(() => model.pop(), hook.blocks)
    }
  }

  function renderCanvas(): void {
    document.querySelectorAll('.wf-dropline').forEach((n) => n.remove())
    parentMap.clear()
    objMap.clear()
    canvas.replaceChildren()
    newBtn.disabled = rulesBtn.disabled = aiBtn.disabled = !invalid.hidden
    layout.hidden = !invalid.hidden
    if (!invalid.hidden) return

    if (model.length === 0) {
      const empty = elem('div', 'wf-empty')
      empty.append(elem('div', 'wf-empty__title', '还没有任何效果'))
      empty.append(elem('div', 'wf-empty__text', '用事件触发效果，或声明常驻规则。也可以直接点选积木库，自动创建对应分组。'))
      const b = button('wf-btn wf-btn--primary', '＋ 新建事件')
      b.onclick = () => addHook(false)
      const r = button('wf-btn', '＋ 常驻规则')
      r.onclick = () => addHook(true)
      empty.append(b, r)
      empty.ondragover = ev => {
        if (dragPayload?.kind !== 'new') return
        ev.preventDefault()
        if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'copy'
      }
      empty.ondrop = ev => {
        if (dragPayload?.kind !== 'new') return
        ev.preventDefault()
        insertFromPalette(dragPayload.type)
        endDrag()
      }
      canvas.append(empty)
    } else {
      model.forEach((h, i) => canvas.append(renderHook(h, i)))
    }

    countLabel.textContent = `${model.length} 个事件`
    if (focusList && isReachable(focusList)) {
      canvas.querySelectorAll('.wf-list').forEach((n) => {
        if (listOf.get(n) === focusList) n.classList.add('is-focus')
      })
      if (focusHintEl) focusHintEl.textContent = '插入点：已选中的积木串末尾'
    } else {
      focusList = null
      if (focusHintEl) focusHintEl.textContent = '插入点：默认第一个事件末尾'
    }
  }

  /* ---- 说明 ---- */
  function buildHelp(): HTMLElement[] {
    const mk = (title: string, lines: string[]): HTMLElement => {
      const d = elem('details', 'wf-help__section')
      d.append(elem('summary', 'wf-help__summary', title))
      const ul = elem('ul', 'wf-help__list')
      for (const line of lines) ul.append(elem('li', undefined, line))
      d.append(ul)
      return d
    }
    return [
      mk('事件与时机', [
        '每个触发效果以一个「事件」开头，其他积木接在它后面，从上到下依次执行。',
        '常驻规则单独成组，只能直接添加规则积木，不参与分支和循环。点选积木库时自动查找或新建匹配的分组。',
        '「之前」在默认行为发生前执行，任一处「阻止默认行为」即取消默认行为（已执行的积木不回滚）。',
        '「之后」在默认行为发生后执行，「阻止默认行为」此处无效。',
        '被击杀 / 被消灭 / 被毁灭：「之前」单位仍在场，「之后」单位已被移除。部署「之前」用的是尚未入场的候选单位。',
      ]),
      mk('作用域', [
        '单位积木：本单位为事件主体 / 己方场上有该单位 / 对方场上有该单位 / 任意一方 / 与事件同列。',
        '「己方 / 对方」是相对“挂载这段效果的一方（监听者）”而言，不随事件发起方变化；想表达“谁触发了事件”请用目标里的「事件玩家」。',
        '「任意一方」在使用同一定义的双方都有时会各触发一次；「与事件同列」按列坐标匹配，机场与防空塔不属于任何战线列。',
        '国家积木始终监听所有事件：事件方为本国 / 对手方为本国 / 任意一方为本国。',
        '战术牌积木只监听自身打出或主动弃置，无需设置作用域。',
      ]),
      mk('目标', [
        '玩家类：己方玩家、对方玩家（相对监听者）、事件玩家（事件发起方）、所属玩家。',
        '单位类：此单位（事件主体）、对方单位（攻击来源）、被指定单位。',
        '集合类：所有单位、己方所有单位、敌方所有单位、同列单位、陆地单位、海上单位。',
        '循环类：当前循环项（只在「遍历每个」的循环体内使用）。',
        '当事件缺少对应上下文（如非卡牌事件没有被指定单位）时，目标为空，直接不产生效果，不会报错。',
      ]),
      mk('取值', [
        '数字：直接写一个数，可为负（如费用 -2）。',
        '变量：引用此前「定义变量」定义的变量；变量作用域为本次事件执行，互不影响。',
        '取信息：取某个目标的某项信息，如「对方玩家.费用」「此单位.列坐标」。',
        '未定义的变量、或目标为空时，取值为 0。',
      ]),
      mk('积木效果', [
        '费用增减 / 免费部署 / 抽牌 / 给予战术牌：作用于玩家，负数即扣减，最低为 0。',
        '隐匿：使目标单位在 N 回合内无法被自动攻击。',
        '击杀：使敌方失去单位；消灭：使任意玩家失去单位；毁灭：既不算击杀也不算消灭，只触发「被毁灭」。',
        '如果 / 如果否则：按数值比较走「那么」或「否则」分支。',
        '循环重复：把循环体执行 N 次（0～100）。遍历每个：对目标集合逐个执行循环体。',
        '给予战术牌只会发放与目标国家相符或不限国家的战术牌，专属牌错发会被忽略。',
      ]),
      ...BLOCK_GROUPS.map(g => mk(`${g}积木`, paletteMeta.filter(m => m.group === g).map(m => `${m.label}：${m.desc}`))),
      mk('数值上限', [
        '单次抽牌最多 100 张；费用与免费部署按 ±2000 截断且最低为 0。',
        '循环重复的次数被限制在 0～100；积木嵌套最多 32 层，同一实体最多 4096 个积木。',
        '每次行动内的效果执行有步数与触发次数上限，超出会静默中止并写日志，不会让对局崩溃。',
      ]),
      mk('导入导出与便携', [
        '「导出」会把当前事件保存为可移植文件 {version:1, kind:"hooks", data} ，可在任意同类编辑器或他人的规则中复用。',
        '「导入」会先做本地结构校验，再由服务端做完整校验，通过后才替换当前事件；失败会提示具体原因。',
        '效果的保存随实体草稿自动进行，无需手动保存。',
      ]),
    ]
  }

  /* ---- 键盘：Esc 取消插入点 ---- */
  const rootKey = (ev: KeyboardEvent): void => {
    if (ev.key === 'Escape' && !root.querySelector('.wf-picker')) setFocusList(null)
  }
  root.addEventListener('keydown', rootKey)

  renderCanvas()

  return function cleanup(): void {
    if (destroyed) return
    destroyed = true
    request?.abort()
    root.removeEventListener('keydown', rootKey)
    document.querySelectorAll('.wf-dropline').forEach((n) => n.remove())
    root.classList.remove('wf-blocks')
    root.removeAttribute('data-kind')
    root.replaceChildren()
  }
}
