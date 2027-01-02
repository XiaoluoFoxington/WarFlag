import './events.css'
import { emblem } from './art'
import { button, el, image } from './shell'
import { reportPages, participants, refKey, subject, type Order, type Step } from './report'
import type { CardDef, Pack, ReportRef, Side, View } from './types'

type Play = NonNullable<View['plays']>[number]
export function factionName(view: View, side: Side) {
  if (view.spectator) return side === 0 ? '房主' : '客方'
  return side === view.you ? '我方' : '敌方'
}
export interface ReportObject { name: string; short: string; art: string; panel: () => HTMLElement }
type Lookup = (ref: Exclude<ReportRef, { zid: number }>) => ReportObject | undefined

const labels: Record<string, string> = {
  start: '对局开始', opener: '先手', turnStart: '回合开始', turnEnd: '回合结束', income: '补给', draw: '抽牌',
  deploy: '部署', push: '前推', move: '移动', load: '登舰', disembark: '离舰', return: '返航', retreat: '撤退',
  attack: '攻击', ram: '突击', bomber: '轰炸', auto: '自动攻击', intercept: '拦截', capture: '攻陷',
  kill: '被击杀', destroy: '被毁灭', remove: '被消灭', win: '获胜', resign: '认输',
  play: '发动战术', counter: '发动反制', negate: '反制成功', pass: '放弃反制', resolve: '结算',
  cancel: '取消', discard: '弃置', effect: '效果', decide: '抉择',
}

function artwork(card: CardDef) {
  return card.art || emblem('card', card.zid)
}

function cardFace(card: CardDef, pack?: Pack) {
  const face = el('article', 'ev-card')
  const header = el('header')
  header.append(el('b', '', `${pack ? '基础 ' : ''}${card.cost} 费`), el('strong', '', card.name))
  const owner = pack?.countries.find(c => c.cid === card.country)
  const kind = card.counter ? '反制牌' : card.country === null ? '通用战术' : `${owner?.name ?? ''}专属战术`
  const scope = { none: '无需目标', friend: '友军', enemy: '敌军', any: '任意单位' }[card.target]
  face.append(header, image(artwork(card), 'ev-art'), el('small', '', `${kind}  /  ${scope}`))
  if (card.description) face.append(el('p', '', card.description))
  if (pack) face.append(el('small', '', `#${card.zid}　${card.copies ? `初始牌堆 ${card.copies} 张` : '不入牌堆'}`))
  return face
}

/** Report and animations are driven by accepted public events, never by optimistic local clicks. */
export class BattleEvents {
  private view: View
  private cards = new Map<number, CardDef>()
  private report = el('section', 'ev-report')
  private logTab = button('战报', () => this.select(false), 'bf-tab ev-tab')
  private pileTab = button('', () => this.select(true), 'bf-tab ev-tab')
  private toggle = button('', () => { this.collapsed = !this.collapsed; this.render() }, 'bf-page ev-fold')
  private list = el('div', 'ev-list')
  private pager = el('footer', 'ev-pager')
  private turn = el('select', 'ev-turn')
  private newer = button('›', () => this.go(1), 'bf-page ev-page')
  private older = button('‹', () => this.go(-1), 'bf-page ev-page')
  private latest = button('最新', () => { this.cursor = null; this.render() }, 'ev-latest')
  private count = el('small')
  private pages: Order[][] = []
  private cursor: { turn: number; page: number } | null = null
  private sheet?: HTMLDialogElement
  private resize = new ResizeObserver(() => this.render())
  private collapsed = false
  private discard = false
  private page = 0

  private layer = el('div', 'ev-layer')
  private timer = 0
  private queue: Play[] = []
  private nextTurn = false
  private playing = false

  constructor(host: HTMLElement, private pack: Pack, initial: View, private lookup: Lookup,
              private preview: (target: HTMLElement, ref: ReportRef) => void, started = initial.turn === 1) {
    this.view = initial
    for (const card of pack.cards) this.cards.set(card.zid, card)
    const head = el('header', 'bf-tabs ev-head')
    this.report.setAttribute('aria-label', '对局记录')
    head.append(this.logTab, this.pileTab, this.toggle)
    this.newer.setAttribute('aria-label', '较新一页')
    this.older.setAttribute('aria-label', '较早一页')
    this.turn.setAttribute('aria-label', '跳转到回合开始')
    this.turn.onchange = () => {
      this.cursor = { turn: Number(this.turn.value), page: 0 }
      this.render()
    }
    this.latest.title = '回到最新一页'
    this.pager.append(this.turn, this.older, this.count, this.newer, this.latest)
    this.report.append(head, this.list, this.pager)
    host.append(this.report)
    this.resize.observe(this.report)
    this.render()
    this.layer.setAttribute('role', 'status')
    this.layer.setAttribute('aria-atomic', 'true')
    document.body.append(this.layer)
    if (started && initial.phase !== 'finished') {
      this.banner(true)
      this.queue.push(...initial.plays ?? [])
      this.nextTurn = initial.turn > 1
    }
  }

  get inspecting() { return !!this.sheet?.open }

  update(view: View) {
    const previous = this.view
    this.view = view
    if (view.rev === previous.rev) return // presence update
    this.render()
    const seq = previous.plays?.at(-1)?.seq ?? 0
    const plays = view.plays?.filter(p => p.seq > seq) ?? []
    if (!plays.length && previous.turn === view.turn) return
    // If several revisions arrive together, preserve the play → counter order
    // without keeping a returning player stuck watching an old match history.
    this.queue.push(...plays)
    this.queue = this.queue.slice(-3)
    if (view.turn !== previous.turn) this.nextTurn = true
    if (!this.playing) this.advance()
  }

  destroy() {
    this.resize.disconnect()
    this.report.remove()
    this.sheet?.close()
    clearTimeout(this.timer)
    this.layer.remove()
  }

  private select(discard: boolean) {
    this.discard = discard
    this.collapsed = false
    this.page = 0
    this.cursor = null
    this.render()
  }

  private go(delta: number) {
    this.page += delta
    if (!this.discard) {
      const turn = this.pages[this.page][0].turn
      this.cursor = this.page === this.pages.length - 1 ? null : {
        turn, page: this.page - this.pages.findIndex(p => p[0].turn === turn),
      }
    }
    this.render()
  }

  private render() {
    this.pileTab.textContent = `弃牌堆 ${this.view.discard.length}`
    this.logTab.setAttribute('aria-pressed', String(!this.discard))
    this.pileTab.setAttribute('aria-pressed', String(this.discard))
    this.toggle.textContent = this.collapsed ? '＋' : '−'
    this.toggle.setAttribute('aria-expanded', String(!this.collapsed))
    this.toggle.setAttribute('aria-label', this.collapsed ? '展开战报' : '收起战报')
    this.report.classList.toggle('ev-folded', this.collapsed)
    this.list.hidden = this.pager.hidden = this.collapsed
    if (this.collapsed) return

    const capacity = Math.max(1, Math.floor(this.list.clientHeight / (this.report.clientHeight < 225 ? 43 : 54)))
    this.list.style.setProperty('--capacity', String(capacity))
    this.list.replaceChildren()
    this.turn.hidden = this.latest.hidden = this.discard
    let total: number
    if (this.discard) {
      const pile = this.view.discard
      total = Math.max(1, Math.ceil(pile.length / capacity))
      this.page = Math.min(this.page, total - 1)
      const end = pile.length - this.page * capacity
      for (const zid of pile.slice(Math.max(0, end - capacity), end).reverse()) this.list.append(this.discardRow(zid))
    } else {
      this.pages = reportPages(this.view, capacity)
      const turns = new Map<number, { first: number; last: number }>()
      this.pages.forEach(([order], i) => {
        const range = turns.get(order.turn)
        if (range) range.last = i
        else turns.set(order.turn, { first: i, last: i })
      })
      total = Math.max(1, this.pages.length)
      const range = this.cursor && turns.get(this.cursor.turn)
      if (!range) this.cursor = null
      this.page = range && this.cursor ? Math.min(range.first + this.cursor.page, range.last) : total - 1
      this.turn.replaceChildren(...[...turns.keys()].map(t => new Option(`第 ${t} 回合`, String(t))))
      const page = this.pages[this.page] ?? []
      const turn = page[0]?.turn
      if (turn && this.page !== turns.get(turn)?.first) {
        // A select doesn't fire change for the already selected option.
        const current = new Option(`第 ${turn} 回合`, '')
        current.hidden = true
        this.turn.add(current)
        this.turn.value = ''
      } else this.turn.value = String(turn)
      this.latest.disabled = !this.cursor
      for (const order of page) {
        const current = this.page === total - 1 && order === page.at(-1)
        const row = this.logRow(order, current)
        row.classList.toggle('ev-current', current)
        this.list.append(row)
      }
    }
    this.older.disabled = this.page === 0
    this.newer.disabled = this.page === total - 1
    this.count.textContent = `${this.page + 1} / ${total}`
    if (!this.list.childElementCount) {
      this.list.append(el('div', 'ev-empty', this.discard ? '暂无弃牌' : '等待战报'))
    }
  }

  private object(ref: ReportRef): ReportObject | undefined {
    if (!('zid' in ref)) return this.lookup(ref)
    const card = this.cards.get(ref.zid)
    if (!card) return
    return { name: card.name, short: card.name, art: artwork(card), panel: () => cardFace(card, this.pack) }
  }

  private logRow(order: Order, current: boolean) {
    const event = subject(order)
    const { steps } = order
    const label = labels[event.kind] ?? '战报'
    const faction = event.side == null ? '' : factionName(this.view, event.side)
    const title = [`第 ${order.turn} 回合`, faction, label].filter(Boolean).join(' · ')
    const refs: ReportRef[] = []
    const objects: ReportObject[] = []
    for (const ref of participants(order)) {
      const obj = this.object(ref)
      if (obj) { refs.push(ref); objects.push(obj) }
    }
    const row = el('div', 'ev-row')
    row.dataset.kind = event.kind
    if (faction) row.dataset.side = event.side === this.view.you ? 'mine' : 'foe'
    const open = (i: number) => this.detail(title, steps, objects, i, refs)
    const action = button('', () => open(0), 'ev-action')
    action.title = steps.map(s => s.message).join('\n')
    action.setAttribute('aria-haspopup', 'dialog')
    const heading = el('span', 'ev-heading')
    const main = event.refs[0] && this.object(event.refs[0])
    heading.append(el('b', '', label), el('strong', '', main?.short ?? ''))
    if (event.cost != null) heading.append(el('span', 'ev-cost', `${event.cost} 费`))
    if (steps.length > 1) heading.append(el('small', 'ev-steps', `${steps.length} 步 ›`))
    const route = event.route?.join(' → ')
    const target = event.refs[1]
    const aim = target && 'uid' in target ? this.lookup(target)?.short : ''
    const result = this.outcome(order, current)
    const line = [route || (event.kind === 'turnStart' && result ? '' : event.message), aim, result].filter(Boolean).join(' · ')
    action.append(heading, el('span', 'ev-line', line))
    row.append(action)
    // Independent buttons instead of nested interactive elements. The sheet
    // always lists every participant, including those not shown in narrow rows.
    const portraits = el('div', 'ev-portraits')
    const second = refs[1]
    const pair = second && ('zid' in second || 'uid' in second || event.kind === 'start')
    objects.slice(0, pair ? 2 : 1).forEach((obj, i) => {
      const target = button('', () => open(i), 'ev-target')
      target.setAttribute('aria-label', `查看${obj.name}详情`)
      target.setAttribute('aria-haspopup', 'dialog')
      target.title = obj.name
      target.append(image(obj.art, 'ev-mini'))
      this.preview(target, refs[i])
      portraits.append(target)
    })
    if (portraits.childElementCount) row.prepend(portraits)
    return row
  }

  private outcome(order: Order, current: boolean) {
    const { steps } = order
    const event = subject(order)
    if (current && this.view.phase === 'reaction') return '等待反制'
    if (current && this.view.decision) return '等待选择'
    // A counter can itself be negated. Only report the original card's fate.
    const original = event.refs[0]
    if (event.kind === 'play' && original && 'zid' in original) {
      const affectsOriginal = (ref?: ReportRef) => ref && 'zid' in ref && ref.zid === original.zid
      const counter = steps.find(s => s.kind === 'negate' && affectsOriginal(s.refs[1]))?.refs[0]
      if (counter) return `被「${this.object(counter)?.name ?? '反制牌'}」反制`
      if (steps.some(s => s.kind === 'counter')) {
        if (steps.some(s => s.kind === 'resolve' && affectsOriginal(s.refs[0]))) return '反制失效 · 已结算'
        if (steps.some(s => s.kind === 'cancel' && affectsOriginal(s.refs[0]))) return '效果被阻止'
      }
    }
    if (event.kind === 'turnStart') {
      const income = steps.find(s => s.kind === 'income')?.route?.[0]
      const draws = steps.filter(s => s.kind === 'draw' && s.route?.[1] === '手牌').length
      const more = steps.some(s => !['turnStart', 'income', 'draw'].includes(s.kind))
      return [income, draws && `牌堆 → 手牌 ×${draws}`, more && '触发效果'].filter(Boolean).join(' · ')
    }
    const results = steps.filter(s => s !== event && s.kind !== 'resolve' && !(s.kind === 'decide' && s === steps[0]))
    if (!results.length) return steps.some(s => s.kind === 'resolve' && s !== event) ? '已结算' : ''
    return results.map(s => {
      if (['kill', 'destroy', 'remove'].includes(s.kind) && s.refs[0]) {
        return `${this.object(s.refs[0])?.short ?? '单位'}${labels[s.kind]}`
      }
      if (s.kind === 'draw' && s.route?.length === 1) return s.route[0]
      return labels[s.kind]
    }).filter(Boolean).slice(0, 3).join(' → ')
  }

  private discardRow(zid: number) {
    const card = this.cards.get(zid)
    const obj = this.object({ zid })
    const row = button('', () => this.detail('弃牌档案', [], obj ? [obj] : []), 'ev-row ev-discard')
    if (obj) row.append(image(obj.art, 'ev-mini'))
    this.preview(row, { zid })
    row.append(el('span', 'ev-line', card?.name ?? `战术牌 ${zid}`), el('span', 'ev-cost', `${card?.cost ?? 0} 费`))
    return row
  }

  private detail(title: string, steps: Step[], objects: ReportObject[], selected = 0, refs: ReportRef[] = []) {
    const sheet = el('dialog', 'bf-dialog ev-sheet')
    sheet.setAttribute('aria-label', title)
    const head = el('header', 'bf-dialog-head')
    head.append(el('h2', '', title), button('关闭', () => sheet.close(), 'bf-btn bf-ghost'))
    sheet.append(head)
    const chain = el('ol', 'ev-chain')
    const panel = el('div', 'ev-detail')
    const choose = (index: number) => {
      panel.replaceChildren(objects[index].panel())
      sheet.querySelectorAll('.ev-object').forEach((tab, i) => tab.setAttribute('aria-pressed', String(i === index)))
      const picker = sheet.querySelector('select')
      if (picker) picker.selectedIndex = index
    }
    for (const step of steps) {
      const item = el('li')
      const first = step.refs[0]
      const index = first ? refs.findIndex(r => refKey(r) === refKey(first)) : -1
      if (step.side != null) item.dataset.side = step.side === this.view.you ? 'mine' : 'foe'
      const entry = index < 0 ? el('span') : button('', () => choose(index), 'ev-step')
      entry.append(el('b', '', labels[step.kind] ?? '记录'), el('span', '', step.message))
      item.append(entry)
      chain.append(item)
    }
    if (steps.length) sheet.append(chain)
    if (objects.length) {
      if (objects.length > 4) {
        // Area effects may involve the whole board. Don't bury the detail
        // below dozens of portraits or decode full-size art for every target.
        const select = el('select', 'ev-picker')
        select.setAttribute('aria-label', '战报对象')
        objects.forEach(obj => select.add(new Option(obj.name)))
        select.selectedIndex = selected
        select.onchange = () => choose(select.selectedIndex)
        sheet.append(select)
      } else if (objects.length > 1) {
        const nav = el('nav', 'ev-objects')
        nav.setAttribute('aria-label', '战报对象')
        const tabs = objects.map((obj, i) => {
          const tab = button('', () => choose(i), 'bf-btn ev-object')
          tab.append(image(obj.art, 'ev-thumb'), el('span', '', obj.name))
          return tab
        })
        nav.append(...tabs)
        sheet.append(nav)
      }
      sheet.append(panel)
      choose(selected)
    }
    sheet.onclose = () => { sheet.remove(); if (this.sheet === sheet) this.sheet = undefined }
    this.sheet = sheet
    document.body.append(sheet)
    sheet.showModal()
  }

  private show(node: HTMLElement, duration: number, side: Side) {
    clearTimeout(this.timer)
    this.layer.classList.toggle('ev-hostile', side !== this.view.you)
    this.layer.style.setProperty('--ev-duration', `${duration}ms`)
    this.layer.replaceChildren(node)
    this.timer = window.setTimeout(() => this.advance(), duration)
  }

  private advance() {
    this.playing = false
    this.layer.replaceChildren()
    while (this.queue.length) {
      const play = this.queue.shift()!
      const card = this.cards.get(play.zid)
      if (!card) continue
      this.playing = true
      const reveal = el('div', 'ev-reveal')
      const actor = factionName(this.view, play.side)
      reveal.append(el('strong', '', `${actor} · ${card.counter ? '发动反制' : '打出战术牌'}`), cardFace(card))
      this.show(reveal, 2400, play.side)
      return
    }
    if (this.nextTurn && this.view.phase !== 'finished') this.banner(false)
    this.nextTurn = false
  }

  private banner(opening: boolean) {
    const { active, turn, players, opener } = this.view
    const side = opening ? opener ?? active : active
    const banner = el('div', 'ev-banner')
    const faction = factionName(this.view, side)
    banner.append(el('small', '', opening ? '战斗开始' : `第 ${turn} 回合`),
      el('strong', '', faction + (opening ? '先手' : '回合')), el('span', '', players[side]?.name))
    this.show(banner, opening ? 2050 : 1500, side)
  }
}
