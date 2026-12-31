import type { CardDef, CountryDef, Death, EventName, Hook, Pack, Terrain, UnitDef } from '../types'
import { migrateEntity } from '../legacy'
import spec from '../../warflag/block-spec.json'
import { IMAGE_LIMIT, sniffImage } from './image'

export type HookKind = 'unit' | 'country' | 'card'

export const KINDS = ['unit', 'country', 'card'] as const
export const KIND_LABEL: Record<HookKind, string> = { unit: '单位', country: '国家', card: '战术牌' }
export const BRANCH_LABEL: Record<UnitDef['branch'], string> = { land: '陆军', sea: '海军', air: '空军' }
export const MODE_LABEL: Record<UnitDef['mode'], string> = { normal: '常规', tower: '防空塔', bomber: '轰炸机', transport: '运输舰' }
export const DAMAGE_LABEL: Record<Death, string> = { kill: '击杀', remove: '消灭', destroy: '毁灭' }
export const TARGET_LABEL: Record<CardDef['target'], string> = { none: '无需目标', friend: '己方单位', enemy: '敌方单位', any: '任意单位' }
export const TERRAIN_LABEL: Record<Terrain, string> = { land: '陆战线', sea: '海战线' }

export const EVENT_LABEL: Record<EventName, string> = {
  ...spec.events,
  deploy: '被部署', move: '移动', auto: '自动攻击', attack: '主动攻击', ram: '移动攻击',
  kill: '被击杀', remove: '被消灭', destroy: '被毁灭', capture: '被攻陷', defeat: '被战败',
  play: '打出战术牌', turnStart: '回合开始', income: '获取费用', draw: '抽牌', turnEnd: '回合结束',
}
export const SCOPE_LABEL: Record<Hook['scope'], string> = { unit: '此单位', self: '己方', enemy: '敌方', any: '任意', line: '同战线' }

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function text(value: unknown, max: number): string {
  return typeof value === 'string' ? value.slice(0, max) : ''
}

function integer(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(n)))
}

function idList(value: unknown, unique = true): number[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<number>()
  const result: number[] = []
  for (const entry of value) {
    const n = typeof entry === 'number' ? entry : Number(entry)
    if (!Number.isFinite(n) || n < 0 || !Number.isInteger(n)) continue
    if (unique && seen.has(n)) continue
    seen.add(n)
    result.push(n)
    if (result.length >= 200) break
  }
  return result
}

function image(value: unknown): string {
  if (typeof value !== 'string' || !value) return ''
  return value.length > IMAGE_LIMIT * 3 + 64 || !sniffImage(value) ? '' : value
}

function matrix(value: unknown): string {
  const raw = text(value, 4000)
  return raw.replace(/[^xof0-9,.;\s\-\n]/gi, '')
}

export function normalizeHooks(value: unknown): Hook[] {
  if (!Array.isArray(value)) return []
  return value.filter(isRecord).map(entry => {
    const event = (typeof entry.event === 'string' && entry.event in EVENT_LABEL ? entry.event : 'deploy') as EventName
    const when = entry.when === 'after' ? 'after' : 'before'
    const scope = (typeof entry.scope === 'string' && entry.scope in SCOPE_LABEL ? entry.scope : 'unit') as Hook['scope']
    const blocks = Array.isArray(entry.blocks) ? entry.blocks.filter(isRecord) as Hook['blocks'] : []
    return { event, when, scope, blocks }
  })
}

function entityHooks(kind: HookKind, raw: Record<string, unknown>): Hook[] {
  return migrateEntity(kind, { ...raw, hooks: normalizeHooks(raw.hooks) }).hooks
}

export function applyUnitLocks(unit: UnitDef): UnitDef {
  const locked = { ...unit }
  if (locked.mode === 'tower') {
    locked.branch = 'land'
    locked.movement = ''
    locked.attack = ''
    locked.targets = []
    locked.damage = 'destroy'
    locked.capture = false
    locked.moves = 0
    locked.cross = false
    locked.machine = false
    locked.cargo = []
    locked.capacity = 0
  } else if (locked.mode === 'bomber') {
    locked.branch = 'air'
    locked.attack = CENTER_ATTACK
    if (!/^\s*\d+\s*\.?\s*$/.test(locked.movement)) locked.movement = '4.'
    locked.capture = false
    locked.cargo = []
    locked.capacity = 0
    locked.moves = Math.max(1, locked.moves)
  } else if (locked.mode === 'transport') {
    locked.branch = 'sea'
    locked.attack = ''
    locked.targets = []
    locked.damage = 'kill'
    locked.capture = false
    locked.capacity = Math.max(1, locked.capacity)
    locked.moves = Math.max(1, locked.moves)
    locked.cargo = idList(locked.cargo)
  } else {
    locked.cargo = []
    locked.capacity = 0
  }
  return locked
}

export const CENTER_ATTACK = 'x, x, x,\nx, f, x,\nx, x, x.'

export function normalizeUnit(raw: unknown, fallbackUid = 0): UnitDef {
  const r = isRecord(raw) ? raw : {}
  const modes = ['normal', 'tower', 'bomber', 'transport'] as const
  const mode = (typeof r.mode === 'string' && (modes as readonly string[]).includes(r.mode) ? r.mode : 'normal') as UnitDef['mode']
  const branches = ['land', 'sea', 'air'] as const
  const branch = (typeof r.branch === 'string' && (branches as readonly string[]).includes(r.branch)
    ? r.branch
    : mode === 'tower' ? 'land' : mode === 'bomber' ? 'air' : mode === 'transport' ? 'sea' : 'land') as UnitDef['branch']
  const damages = ['kill', 'remove', 'destroy'] as const
  const damage = (typeof r.damage === 'string' && (damages as readonly string[]).includes(r.damage) ? r.damage : 'kill') as Death
  const unit: UnitDef = {
    uid: integer(r.uid, fallbackUid, 0, 999999),
    country: typeof r.country === 'number' && Number.isInteger(r.country) && r.country >= 0 ? r.country : null,
    name: text(r.name, 60) || '新单位',
    description: text(r.description, 4000),
    hooks: entityHooks('unit', r),
    branch,
    cost: integer(r.cost, 1, 0, 9999),
    moves: integer(r.moves, 1, 0, 99),
    movement: matrix(r.movement),
    attack: matrix(r.attack),
    damage,
    targets: idList(r.targets),
    cross: r.cross === true,
    machine: r.machine === true,
    capture: r.capture === true,
    mode,
    cargo: idList(r.cargo),
    capacity: integer(r.capacity, 0, 0, 99),
    icon: image(r.icon),
  }
  return applyUnitLocks(unit)
}

export function normalizeCard(raw: unknown, fallbackZid = 0): CardDef {
  const r = isRecord(raw) ? raw : {}
  const targets = ['none', 'friend', 'enemy', 'any'] as const
  const target = (typeof r.target === 'string' && (targets as readonly string[]).includes(r.target) ? r.target : 'none') as CardDef['target']
  const counter = r.counter === true
  const country = typeof r.country === 'number' && Number.isInteger(r.country) && r.country >= 0 ? r.country : null
  return {
    zid: integer(r.zid, fallbackZid, 0, 999999),
    name: text(r.name, 60) || '新战术牌',
    description: text(r.description, 4000),
    hooks: counter ? [] : entityHooks('card', r),
    cost: integer(r.cost, 1, 0, 9999),
    copies: integer(r.copies, 1, country === null ? 1 : 0, 999),
    country,
    art: image(r.art),
    target: counter ? 'none' : target,
    counter,
  }
}

export function normalizeCountry(raw: unknown, fallbackCid = 0): CountryDef {
  const r = isRecord(raw) ? raw : {}
  const lines: Terrain[] = []
  const source = Array.isArray(r.lines) ? r.lines : []
  for (let i = 0; i < 5; i++) lines.push(source[i] === 'sea' ? 'sea' : 'land')
  return {
    cid: integer(r.cid, fallbackCid, 0, 999999),
    name: text(r.name, 60) || '新国家',
    description: text(r.description, 4000),
    hooks: entityHooks('country', r),
    fee: integer(r.fee, 0, 0, 999),
    cards: idList(r.cards, false),
    lines,
    icon: image(r.icon),
    back: image(r.back),
  }
}

export function normalizePack(raw: unknown): Pack {
  const r = isRecord(raw) ? raw : {}
  const units = (Array.isArray(r.units) ? r.units : []).map((item, index) => normalizeUnit(item, index))
  const cards = (Array.isArray(r.cards) ? r.cards : []).map((item, index) => normalizeCard(item, index))
  const countries = (Array.isArray(r.countries) ? r.countries : []).map((item, index) => normalizeCountry(item, index))
  return {
    version: 1,
    name: text(r.name, 120),
    description: text(r.description, 4000),
    author: text(r.author, 200),
    units,
    cards,
    countries,
  }
}

export function deepClone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

export function nextId(list: ReadonlyArray<{ uid?: number; zid?: number; cid?: number }>, key: 'uid' | 'zid' | 'cid'): number {
  let max = -1
  for (const item of list) {
    const value = item[key]
    if (typeof value === 'number' && Number.isInteger(value) && value > max) max = value
  }
  return max + 1
}

export function fingerprint(value: unknown): string {
  return JSON.stringify(value)
}

export function newUnit(pack: Pack): UnitDef {
  return normalizeUnit({
    uid: nextId(pack.units, 'uid'),
    name: '新单位',
    description: '',
    movement: 'x, 2, x,\n2, o, 2,\nx, 2, x.',
    attack: 'x, f, x,\nf, o, f,\nx, f, x.',
  })
}

export function newCard(pack: Pack): CardDef {
  return normalizeCard({ zid: nextId(pack.cards, 'zid'), name: '新战术牌', cost: 1, copies: 1 })
}

export function newCountry(pack: Pack): CountryDef {
  return normalizeCountry({
    cid: nextId(pack.countries, 'cid'),
    name: '新国家',
    lines: ['land', 'sea', 'land', 'sea', 'land'],
  })
}

export function hookSummary(hooks: Hook[]): string {
  if (!hooks.length) return '无事件'
  const events = Array.from(new Set(hooks.map(hook => EVENT_LABEL[hook.event])))
  const shown = events.slice(0, 3).join('、')
  return `事件 ${hooks.length} 条 · ${shown}${events.length > 3 ? '…' : ''}`
}

export const LINE_OPTIONS: ReadonlyArray<{ value: Terrain; label: string }> = [
  { value: 'land', label: '陆' },
  { value: 'sea', label: '海' },
]
