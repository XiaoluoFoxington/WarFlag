import { el } from '../shell'
import type { CardDef, CountryDef, Hook, Pack, Terrain, UnitDef } from '../types'
import { mountBlocks } from '../blocks'
import type { Cleanup } from './dom'
import {
  actionButton, chip, field, groupField, multiline, note, numberInput, row, selectBox, textInput, toggle,
} from './dom'
import { artField } from './image'
import { matrixEditor } from './matrix'
import {
  applyUnitLocks, BRANCH_LABEL, DAMAGE_LABEL, MODE_LABEL, TARGET_LABEL, TERRAIN_LABEL,
} from './model'

export interface FormHost {
  /** Live working pack (same object graph the editor mutates). */
  pack: Pack
  /** Debounced autosave + sidebar refresh; keeps focus where it is. */
  touch: () => void
  /** Rebuild the current editor from scratch (structural change). */
  rerender: () => void
}

export interface FormHandle {
  root: HTMLElement
  /** Called once the root is attached; mounts the block editor. */
  activate: () => void
  destroy: () => void
}

const DEFAULT_MOVE = 'x, 2, x,\n2, o, 2,\nx, 2, x.'
const DEFAULT_ATTACK = 'x, f, x,\nf, o, f,\nx, f, x.'

export function sectionBox(title: string, body: HTMLElement, subtitle?: string, open = true): HTMLDetailsElement {
  const details = el('details', 'wf-ws-section')
  details.open = open
  const summary = el('summary', 'wf-ws-summary')
  summary.append(el('span', 'wf-ws-section-title', title))
  if (subtitle) summary.append(el('span', 'wf-ws-section-sub', subtitle))
  const content = el('div', 'wf-ws-section-body')
  content.append(body)
  details.append(summary, content)
  return details
}

function intro(title: string, subtitle: string, actions: HTMLElement[] = []): HTMLElement {
  const head = el('div', 'wf-ws-intro')
  const text = el('div')
  text.append(el('div', 'wf-ws-kicker', subtitle), el('h2', 'wf-ws-h2', title))
  const tools = el('div', 'wf-ws-row')
  tools.append(...actions)
  head.append(text, tools)
  return head
}

/** Mount a hooks editor inside a section body and return its cleanup. */
function mountHooks(kind: 'unit' | 'country' | 'card', host: HTMLElement, pack: Pack, get: () => Hook[], apply: (hooks: Hook[]) => void, notifyHost: FormHost): Cleanup {
  return mountBlocks(host, get(), {
    kind,
    pack,
    change: hooks => { apply(hooks); notifyHost.touch() },
    notify: notification => { host.append(note(notification, 'info')) },
  })
}

function hooksSection(kind: 'unit' | 'country' | 'card', pack: Pack, get: () => Hook[], apply: (hooks: Hook[]) => void, host: FormHost, noteText: string): { body: HTMLElement; activate: () => { destroy: Cleanup } } {
  const body = el('div', 'wf-ws-hooks')
  body.append(note(noteText, 'info'))
  const inner = el('div', 'wf-hooks-host')
  body.append(inner)
  return {
    body,
    activate() {
      const destroy = mountHooks(kind, inner, pack, get, apply, host)
      return { destroy }
    },
  }
}

/* ------------------------------------------------------------------ */
/* Unit                                                                */
/* ------------------------------------------------------------------ */

export function unitForm(unit: UnitDef, host: FormHost): FormHandle {
  const pack = host.pack
  const root = el('div', 'wf-ws-form')
  const cleanups: Cleanup[] = []

  root.append(intro('单位', `UID ${unit.uid} · ${MODE_LABEL[unit.mode]}`, [
    actionButton('清空效果', () => { unit.hooks = []; host.rerender() }, 'quiet'),
  ]))

  const isTower = unit.mode === 'tower'
  const isBomber = unit.mode === 'bomber'
  const isTransport = unit.mode === 'transport'
  const isNormal = unit.mode === 'normal'

  /* 基础信息 */
  const basics = el('div', 'wf-ws-grid')
  basics.append(
    field('名称', textInput(unit.name, value => { unit.name = value; host.touch() }, { max: 60, placeholder: '例如：步兵' }), '必填'),
    field('兵种', isNormal
      ? selectBox(unit.branch, [
        { value: 'land', label: '陆军' }, { value: 'sea', label: '海军' }, { value: 'air', label: '空军' },
      ], value => { unit.branch = value; host.touch() })
      : el('div', 'wf-ws-locked', `${BRANCH_LABEL[unit.branch]}（${MODE_LABEL[unit.mode]}固定）`)),
    field('部署费用', numberInput(unit.cost, value => { unit.cost = value; host.touch() }, { min: 0, max: 9999 })),
    field('每回合移动次数', isTower
      ? el('div', 'wf-ws-locked', '0（防空塔不可移动）')
      : numberInput(unit.moves, value => { unit.moves = value; host.touch() }, { min: 1, max: 99 })),
    groupField('特殊模式', (() => {
      const wrap = el('div', 'wf-ws-chips')
      for (const mode of ['normal', 'tower', 'bomber', 'transport'] as const) {
        wrap.append(chip(MODE_LABEL[mode], unit.mode === mode, () => {
          unit.mode = mode
          Object.assign(unit, applyUnitLocks(unit))
          if (mode === 'normal') {
            // Coming back from a locked mode leaves empty matrices; seed usable defaults.
            if (!unit.movement.trim()) unit.movement = DEFAULT_MOVE
            if (!unit.attack.trim()) unit.attack = DEFAULT_ATTACK
          }
          host.rerender()
        }))
      }
      return wrap
    })(), '切换模式会按玩法规则锁定并修正相关字段'),
  )
  const descField = field('人类可读描述', multiline(unit.description, value => { unit.description = value; host.touch() }, {
    rows: 3, max: 4000, placeholder: '给玩家看的机制说明，建议覆盖每个特殊机制。',
  }), '可空，最多 4000 字')
  descField.classList.add('wf-ws-wide')
  basics.append(descField)
  root.append(sectionBox('基础信息', basics))

  /* 移动与攻击 */
  const combat = el('div', 'wf-ws-grid')
  const movementEditor = matrixEditor({
    kind: 'move', value: unit.movement, locked: isTower, globalOnly: isBomber,
    onChange: text => { unit.movement = text; host.touch() },
  })
  combat.append(groupField('每次移动范围与费用', movementEditor.root,
    isTower ? '防空塔不可移动' : isBomber ? '轰炸机可在全图任意位置移动，只需填写单次往返费用' : '数字为移动到该格的费用，x 为不可达，o 为自身'))
  const attackEditor = matrixEditor({
    kind: 'attack', value: unit.attack, locked: isTower || isTransport,
    readonly: isBomber, readonlyNote: '轰炸机只能进行移动攻击，攻击范围锁定为所在格（中心 f）。',
    onChange: text => { unit.attack = text; host.touch() },
  })
  combat.append(groupField('攻击范围', attackEditor.root,
    isTower ? '防空塔不进行攻击' : isTransport ? '运输舰无法攻击' : isBomber ? '轰炸机只能进行移动攻击，锁定为中心 f' : 'f 为可攻击，o 为自身；中心 f 表示可撞击'))
  combat.append(field('攻击类型', isTower || isTransport
    ? el('div', 'wf-ws-locked', '此模式不进行攻击')
    : selectBox(unit.damage, [
      { value: 'kill', label: DAMAGE_LABEL.kill }, { value: 'remove', label: DAMAGE_LABEL.remove }, { value: 'destroy', label: DAMAGE_LABEL.destroy },
    ], value => { unit.damage = value; host.touch() }), isTower || isTransport ? '被攻击时按默认规则处理' : '攻击命中后造成的失去方式'))
  if (isTower || isTransport) {
    combat.append(groupField('可攻击单位', el('div', 'wf-ws-locked', '此模式无可攻击单位'), ''))
  } else {
    const targetWrap = el('div', 'wf-ws-chips')
    if (!pack.units.length) targetWrap.append(el('span', 'wf-ws-hint', '还没有任何单位。'))
    for (const item of pack.units) {
      const on = unit.targets.includes(item.uid)
      targetWrap.append(chip(`${item.name} · ${item.uid}`, on, () => {
        unit.targets = on ? unit.targets.filter(id => id !== item.uid) : [...unit.targets, item.uid].sort((a, b) => a - b)
        host.rerender()
      }))
    }
    combat.append(groupField('可攻击单位', targetWrap, '留空表示可攻击任意敌方单位'))
  }
  root.append(sectionBox('移动与攻击', combat))

  /* 属性标记 */
  const flags = el('div', 'wf-ws-grid wf-ws-flags')
  const flagToggle = (label: string, value: boolean, locked: boolean, lockedText: string, set: (v: boolean) => void, hint?: string) => {
    const wrap = el('div', 'wf-ws-flag')
    if (locked) wrap.append(el('span', 'wf-ws-flag-title', label), el('span', 'wf-ws-locked', lockedText))
    else wrap.append(toggle(label, value, v => { set(v); host.touch() }, hint))
    return wrap
  }
  flags.append(
    flagToggle('跨战线作战单位', unit.cross, isTower || isTransport, '锁定：否', v => { unit.cross = v }, '可在不同战线间移动与攻击'),
    flagToggle('机械单位', unit.machine, isTower, '锁定：否', v => { unit.machine = v }, '移动时可撞击敌方陆军'),
    flagToggle('可攻陷单位', unit.capture, !isNormal, isNormal ? '' : '锁定：否', v => { unit.capture = v }, isNormal ? '移动到对方战线底即攻陷' : '仅常规单位可攻陷'),
  )
  root.append(sectionBox('属性标记', flags))

  /* 运输 */
  if (isTransport) {
    const cargoWrap = el('div', 'wf-ws-grid')
    cargoWrap.append(field('容积', numberInput(unit.capacity, value => { unit.capacity = value; host.touch() }, { min: 1, max: 99 }), '至少 1'))
    const chips = el('div', 'wf-ws-chips')
    const carriers = pack.units.filter(item => item.mode === 'normal' && item.branch === 'land')
    if (!carriers.length) chips.append(el('span', 'wf-ws-hint', '没有可运输的普通陆军单位。'))
    for (const item of carriers) {
      const on = unit.cargo.includes(item.uid)
      chips.append(chip(`${item.name} · ${item.uid}`, on, () => {
        unit.cargo = on ? unit.cargo.filter(id => id !== item.uid) : [...unit.cargo, item.uid].sort((a, b) => a - b)
        host.rerender()
      }))
    }
    cargoWrap.append(groupField('可运输单位', chips, '留空表示可运输任意普通陆军单位'))
    root.append(sectionBox('运输配置', cargoWrap))
  }

  /* 图标 */
  const icon = artField(unit.icon, {
    label: '图标', hint: '建议 128×128，PNG/JPEG/WebP，≤1 MiB', target: { width: 128, height: 128, label: '图标' },
    placeholder: '占位图标', onChange: value => { unit.icon = value; host.touch() },
  })
  root.append(sectionBox('图标', icon.root))

  /* 效果 */
  const hooks = hooksSection('unit', pack, () => unit.hooks, value => { unit.hooks = value }, host, '用积木组合这个单位在各类事件发生时触发的效果。')
  root.append(sectionBox('效果（积木）', hooks.body))

  return {
    root,
    activate() { cleanups.push(hooks.activate().destroy) },
    destroy() { cleanups.forEach(fn => fn()) },
  }
}

/* ------------------------------------------------------------------ */
/* Card                                                                */
/* ------------------------------------------------------------------ */

export function cardForm(card: CardDef, host: FormHost): FormHandle {
  const pack = host.pack
  const root = el('div', 'wf-ws-form')
  const cleanups: Cleanup[] = []
  root.append(intro('战术牌', `ZID ${card.zid}`, []))

  const grid = el('div', 'wf-ws-grid')
  grid.append(
    field('名称', textInput(card.name, value => { card.name = value; host.touch() }, { max: 60, placeholder: '例如：发展' }), '必填'),
    field('费用', numberInput(card.cost, value => { card.cost = value; host.touch() }, { min: 0, max: 9999 })),
    field('牌堆数量', numberInput(card.copies, value => { card.copies = value; host.touch() }, { min: 1, max: 999 })),
    field('属于', (() => {
      const select = el('select', 'wf-ws-input wf-ws-select')
      const generic = el('option'); generic.value = ''; generic.textContent = '通用（所有国家可用）'
      select.append(generic)
      for (const country of pack.countries) {
        const option = el('option'); option.value = String(country.cid); option.textContent = `${country.name} · ${country.cid}`
        select.append(option)
      }
      select.value = card.country === null ? '' : String(card.country)
      select.addEventListener('change', () => { card.country = select.value === '' ? null : Number(select.value); host.touch() })
      return select
    })(), '专属牌只能由对应国家使用'),
    field('目标', card.counter
      ? el('div', 'wf-ws-locked', '反制牌无目标')
      : selectBox(card.target, [
        { value: 'none', label: TARGET_LABEL.none }, { value: 'friend', label: TARGET_LABEL.friend },
        { value: 'enemy', label: TARGET_LABEL.enemy }, { value: 'any', label: TARGET_LABEL.any },
      ], value => { card.target = value; host.touch() }), card.counter ? '反制牌不能指定目标' : '打出时需要选择目标类型'),
  )
  const counterRow = el('div', 'wf-ws-wide')
  counterRow.append(toggle('反制牌', card.counter, value => {
    card.counter = value
    card.target = value ? 'none' : 'any'
    if (value) card.hooks = []
    host.rerender()
  }, '反制牌用于响应敌方通用战术牌，自身不携带其他效果'))
  grid.append(counterRow)
  const descField = field('人类可读描述', multiline(card.description, value => { card.description = value; host.touch() }, { rows: 3, max: 4000 }), '可空')
  descField.classList.add('wf-ws-wide')
  grid.append(descField)
  root.append(sectionBox('基础信息', grid))

  const art = artField(card.art, {
    label: '卡面', hint: '建议 540×856，PNG/JPEG/WebP，≤1 MiB', target: { width: 540, height: 856, label: '卡面' },
    placeholder: '占位卡面', onChange: value => { card.art = value; host.touch() },
  })
  root.append(sectionBox('卡面', art.root))

  if (card.counter) {
    root.append(sectionBox('效果（积木）', note('反制牌不携带效果。取消勾选「反制牌」后可编辑。', 'warn')))
  } else {
    const hooks = hooksSection('card', pack, () => card.hooks, value => { card.hooks = value }, host, '战术牌被打出时触发的效果（作用对象为打出者一侧）。')
    root.append(sectionBox('效果（积木）', hooks.body))
    return { root, activate() { cleanups.push(hooks.activate().destroy) }, destroy() { cleanups.forEach(fn => fn()) } }
  }
  return { root, activate() {}, destroy() {} }
}

/* ------------------------------------------------------------------ */
/* Country                                                             */
/* ------------------------------------------------------------------ */

export function countryForm(country: CountryDef, host: FormHost): FormHandle {
  const pack = host.pack
  const root = el('div', 'wf-ws-form')
  const cleanups: Cleanup[] = []
  root.append(intro('国家', `CID ${country.cid}`, []))

  const grid = el('div', 'wf-ws-grid')
  grid.append(
    field('名称', textInput(country.name, value => { country.name = value; host.touch() }, { max: 60, placeholder: '例如：中国' }), '必填'),
    field('初始费用', numberInput(country.fee, value => { country.fee = value; host.touch() }, { min: 0, max: 999 })),
  )
  const descField = field('人类可读描述', multiline(country.description, value => { country.description = value; host.touch() }, {
    rows: 3, max: 4000, placeholder: '以“特征：描述”的形式说明国家特性。',
  }), '可空')
  descField.classList.add('wf-ws-wide')
  grid.append(descField)
  root.append(sectionBox('基础信息', grid))

  /* 战线分布 */
  const lines = el('div', 'wf-ws-lines')
  for (let index = 0; index < 5; index++) {
    const cell = el('div', 'wf-ws-line')
    cell.append(el('span', 'wf-ws-line-index', `第 ${index + 1} 列`))
    const select = el('select', 'wf-ws-input wf-ws-select')
    for (const terrain of ['land', 'sea'] as Terrain[]) {
      const option = el('option'); option.value = terrain; option.textContent = TERRAIN_LABEL[terrain]
      select.append(option)
    }
    select.value = country.lines[index] ?? 'land'
    select.addEventListener('change', () => {
      country.lines[index] = select.value === 'sea' ? 'sea' : 'land'
      host.touch()
    })
    cell.append(select)
    lines.append(cell)
  }
  const lineBox = el('div')
  lineBox.append(el('p', 'wf-ws-hint', '从左到右共五条战线（主机视角）。'), lines)
  root.append(sectionBox('战线分布', lineBox))

  /* 起始战术牌 */
  const cardBox = el('div', 'wf-ws-chips')
  const eligible = pack.cards.filter(card => card.country === null || card.country === country.cid)
  if (!eligible.length) cardBox.append(el('span', 'wf-ws-hint', '还没有可作为起始牌的战术牌（通用牌或本国专属牌）。'))
  for (const card of eligible) {
    const on = country.cards.includes(card.zid)
    cardBox.append(chip(`${card.name} · ${card.zid}`, on, () => {
      country.cards = on ? country.cards.filter(zid => zid !== card.zid) : [...country.cards, card.zid]
      host.rerender()
    }))
  }
  const cardWrap = el('div')
  cardWrap.append(el('p', 'wf-ws-hint', '开局加入手牌；只能选择通用牌或本国专属牌。'), cardBox)
  root.append(sectionBox('初始战术牌', cardWrap))

  const icon = artField(country.icon, {
    label: '图标', hint: '建议 128×128，PNG/JPEG/WebP，≤1 MiB', target: { width: 128, height: 128, label: '图标' },
    placeholder: '占位徽章', onChange: value => { country.icon = value; host.touch() },
  })
  const back = artField(country.back, {
    label: '卡背面', hint: '建议 540×856，PNG/JPEG/WebP，≤1 MiB', target: { width: 540, height: 856, label: '卡背面' },
    placeholder: '占位卡背', onChange: value => { country.back = value; host.touch() },
  })
  root.append(sectionBox('图标与卡背', row(icon.root, back.root)))

  const hooks = hooksSection('country', pack, () => country.hooks, value => { country.hooks = value }, host, '国家始终监听对局事件，用积木描述这个国家的专属效果。')
  root.append(sectionBox('效果（积木）', hooks.body))

  return { root, activate() { cleanups.push(hooks.activate().destroy) }, destroy() { cleanups.forEach(fn => fn()) } }
}
