import { confirmAction, el } from '../shell'
import type { CardDef, CountryDef, Hook, Pack, Terrain, UnitDef } from '../types'
import { mountBlocks } from '../blocks'
import type { Cleanup } from './dom'
import {
  actionButton, chip, field, groupField, multiline, note, numberInput, row, selectBox, textInput, toggle,
} from './dom'
import { artField } from './image'
import { matrixEditor } from './matrix'
import {
  applyUnitLocks, BRANCH_LABEL, DAMAGE_LABEL, EVENT_LABEL, KIND_LABEL, MODE_LABEL, SCOPE_LABEL, TARGET_LABEL, TERRAIN_LABEL,
} from './model'

export interface FormHost {
  /** Live working pack (same object graph the editor mutates). */
  pack: Pack
  /** Debounced autosave; keeps focus where it is. */
  touch: () => void
  /** Rebuild the current editor from scratch (structural change). */
  rerender: () => void
  notify: (message: string) => void
  section: string
  selectSection: (name: string) => void
}

export interface FormHandle {
  root: HTMLElement
  tabs: HTMLElement
  /** Called once the root is attached; mounts the block editor. */
  activate: () => void
  destroy: () => void
}

const DEFAULT_MOVE = 'x, 2, x,\n2, o, 2,\nx, 2, x.'
const DEFAULT_ATTACK = 'x, f, x,\nf, o, f,\nx, f, x.'

interface Page { name: string; body: HTMLElement; mount?: () => Cleanup }

function countryField(entity: UnitDef | CardDef, host: FormHost, onChange?: () => void) {
  const options = [{ value: '', label: '通用（所有国家可用）' }]
  for (const { cid, name } of host.pack.countries) options.push({ value: String(cid), label: `${name} · ${cid}` })
  const current = String(entity.country ?? '')
  // Single-entity imports preserve references, even when a country is not in this pack yet.
  if (!options.some(option => option.value === current)) options.push({ value: current, label: `缺少国家 #${current}，请重新选择` })
  return field('属于', selectBox(current, options, value => {
    entity.country = value === '' ? null : Number(value)
    onChange?.()
    host.touch()
  }), 'uid' in entity ? '专属单位只能由对应国家部署' : '专属牌只能由对应国家使用')
}

/** Keep form controls alive across tabs (including in-progress AI drafts). */
function tabbedForm(host: FormHost, pages: Page[]): FormHandle {
  const root = el('div', 'wf-ws-form')
  const nav = el('nav', 'wf-ws-subtabs')
  nav.setAttribute('aria-label', '编辑分组')
  const cleanups: Cleanup[] = []
  root.append(nav)
  const show = (page: Page) => {
    pages.forEach((entry, i) => {
      entry.body.hidden = entry !== page
      nav.children[i].setAttribute('aria-pressed', String(entry === page))
    })
    if (page.mount) {
      cleanups.push(page.mount())
      page.mount = undefined
    }
  }
  for (const page of pages) {
    const button = el('button', 'wf-ws-subtab', page.name)
    button.type = 'button'
    button.onclick = () => { show(page); host.selectSection(page.name) }
    nav.append(button)
    page.body.classList.add('wf-ws-section')
    root.append(page.body)
  }
  return {
    root, tabs: nav,
    activate() { show(pages.find(page => page.name === host.section) ?? pages[0]) },
    destroy() { cleanups.forEach(cleanup => cleanup()) },
  }
}

function effects(kind: 'unit' | 'country' | 'card', entity: { hooks: Hook[] }, host: FormHost, cardTarget?: () => CardDef['target']): Page {
  const body = el('div', 'wf-ws-hooks')
  const inner = el('div', 'wf-hooks-host')
  body.append(inner, actionButton('清空效果积木', () => {
    confirmAction(`清空此${KIND_LABEL[kind]}的效果积木？`, '全部常驻规则、触发事件和积木将被删除。', '清空', () => {
      entity.hooks = []
      host.rerender()
    })
  }, 'danger'))

  const jump = el('select', 'wf-ws-input wf-ws-select wf-ws-jump')
  jump.setAttribute('aria-label', '跳转到效果组')
  jump.onchange = () => {
    const group = inner.querySelector<HTMLElement>(`.wf-hook[data-hook="${jump.value}"]`)
    jump.selectedIndex = 0
    group?.scrollIntoView({ block: 'start' })
    group?.querySelector<HTMLElement>('.wf-hook__event')?.focus({ preventScroll: true })
  }
  const refreshJump = () => {
    jump.hidden = entity.hooks.length < 3
    if (jump.hidden) return
    const options = entity.hooks.map(({ event, when, scope }, i) => {
      const timing = event === 'rules' ? '' : `${when === 'before' ? '前' : '后'} · ${SCOPE_LABEL[scope]}`
      return new Option(`${i + 1}. ${EVENT_LABEL[event]}${timing}`, String(i))
    })
    jump.replaceChildren(new Option(`跳转到效果组（共 ${options.length} 组）`, ''), ...options)
  }
  return {
    name: '效果积木', body,
    mount: () => {
      const cleanup = mountBlocks(inner, entity.hooks, {
        kind, pack: host.pack, cardTarget, notify: host.notify,
        change: hooks => { entity.hooks = hooks; refreshJump(); host.touch() },
      })
      inner.querySelector('.wf-blocks__canvas')?.before(jump)
      refreshJump()
      return cleanup
    },
  }
}

/* ------------------------------------------------------------------ */
/* Unit                                                                */
/* ------------------------------------------------------------------ */

export function unitForm(unit: UnitDef, host: FormHost): FormHandle {
  const pack = host.pack
  const pages: Page[] = []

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
    countryField(unit, host),
  )
  const descField = field('单位说明', multiline(unit.description, value => { unit.description = value; host.touch() }, {
    rows: 3, max: 4000, placeholder: '向玩家说明此单位的行动规则和触发效果。',
  }), '可空，最多 4000 字')
  descField.classList.add('wf-ws-wide')
  basics.append(descField)
  pages.push({ name: '基础信息', body: basics })

  /* 移动与攻击 */
  const combat = el('div', 'wf-ws-grid')
  const movementEditor = matrixEditor({
    kind: 'move', value: unit.movement, locked: isTower, globalOnly: isBomber,
    onChange: text => { unit.movement = text; host.touch() },
  })
  pages.push({ name: '移动范围', body: groupField('每次移动范围与费用', movementEditor.root) })
  const attackEditor = matrixEditor({
    kind: 'attack', value: unit.attack, locked: isTower || isTransport,
    readonly: isBomber, readonlyNote: '轰炸机只能进行移动攻击，攻击范围锁定为所在格（中心 f）。',
    onChange: text => { unit.attack = text; host.touch() },
  })
  combat.append(groupField('攻击范围', attackEditor.root,
    isNormal ? 'f 为可攻击，o 为自身；点击中心格可切换撞击。' : '', 'wf-ws-wide'))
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
  if (!isTower && !isTransport) pages.push({ name: '攻击配置', body: combat })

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
  pages.push({ name: '属性标记', body: flags })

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
    pages.push({ name: '运输配置', body: cargoWrap })
  }

  /* 图标 */
  const icon = artField(unit.icon, {
    label: '图标', hint: '建议 128×128，SVG/PNG/JPEG/WebP，≤1 MiB', target: { width: 128, height: 128, label: '图标' },
    placeholder: '占位图标', onChange: value => { unit.icon = value; host.touch() },
  })
  pages.push({ name: '单位图标', body: icon.root }, effects('unit', unit, host))
  return tabbedForm(host, pages)
}

/* ------------------------------------------------------------------ */
/* Card                                                                */
/* ------------------------------------------------------------------ */

export function cardForm(card: CardDef, host: FormHost): FormHandle {
  const grid = el('div', 'wf-ws-grid')
  const copiesField = () => field('牌堆数量', numberInput(card.copies, value => {
    card.copies = value
    host.touch()
  }, { min: card.country === null ? 1 : 0, max: 999 }), card.country === null
    ? '通用牌至少 1 张。设为国家专属后可填 0。'
    : '填 0 则不入牌堆，仅可作为起始牌或通过效果获得。')
  let copies = copiesField()
  grid.append(
    field('名称', textInput(card.name, value => { card.name = value; host.touch() }, { max: 60, placeholder: '例如：发展' }), '必填'),
    field('费用', numberInput(card.cost, value => { card.cost = value; host.touch() }, { min: 0, max: 9999 })),
    copies,
    countryField(card, host, () => {
      if (card.country === null && card.copies === 0) {
        card.copies = 1
        host.notify('通用牌必须入牌堆，已将数量改为 1 张。')
      }
      const next = copiesField()
      copies.replaceWith(next)
      copies = next
    }),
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
  }, '用于响应敌方通用战术牌。勾选后会清除效果积木。'))
  grid.append(counterRow)
  const descField = field('战术说明', multiline(card.description, value => { card.description = value; host.touch() }, { rows: 3, max: 4000 }), '可空')
  descField.classList.add('wf-ws-wide')
  grid.append(descField)

  const art = artField(card.art, {
    label: '卡面', hint: '建议 540×856，SVG/PNG/JPEG/WebP，≤1 MiB', target: { width: 540, height: 856, label: '卡面' },
    placeholder: '占位卡面', onChange: value => { card.art = value; host.touch() },
  })
  return tabbedForm(host, [
    { name: '基础信息', body: grid }, { name: '战术卡面', body: art.root },
    card.counter
      ? { name: '效果积木', body: note('反制牌不携带效果。取消勾选「反制牌」后可编辑。', 'warn') }
      : effects('card', card, host, () => card.target),
  ])
}

/* ------------------------------------------------------------------ */
/* Country                                                             */
/* ------------------------------------------------------------------ */

export function countryForm(country: CountryDef, host: FormHost): FormHandle {
  const pack = host.pack

  const grid = el('div', 'wf-ws-grid')
  grid.append(
    field('名称', textInput(country.name, value => { country.name = value; host.touch() }, { max: 60, placeholder: '例如：中国' }), '必填'),
    field('初始费用', numberInput(country.fee, value => { country.fee = value; host.touch() }, { min: 0, max: 999 })),
  )
  const descField = field('国家特性', multiline(country.description, value => { country.description = value; host.touch() }, {
    rows: 3, max: 4000, placeholder: '以“特征：描述”的形式说明国家特性。',
  }), '可空')
  descField.classList.add('wf-ws-wide')
  grid.append(descField)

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

  const icon = artField(country.icon, {
    label: '图标', hint: '建议 128×128，SVG/PNG/JPEG/WebP，≤1 MiB', target: { width: 128, height: 128, label: '图标' },
    placeholder: '占位徽章', onChange: value => { country.icon = value; host.touch() },
  })
  const back = artField(country.back, {
    label: '卡背面', hint: '建议 540×856，SVG/PNG/JPEG/WebP，≤1 MiB', target: { width: 540, height: 856, label: '卡背面' },
    placeholder: '占位卡背', onChange: value => { country.back = value; host.touch() },
  })
  return tabbedForm(host, [
    { name: '基础信息', body: grid }, { name: '战线分布', body: lineBox },
    { name: '初始牌组', body: cardWrap }, { name: '图标卡背', body: row(icon.root, back.root) },
    effects('country', country, host),
  ])
}
