import './events.css'
import { emblem } from './art'
import { button, el, image } from './shell'
import type { CardDef, Pack, ReportRef, Side, View } from './types'

type Play = NonNullable<View['plays']>[number]
export interface ReportObject { name: string; art: string; panel: () => HTMLElement }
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
  private logTab = button('战报', () => this.select(false), 'ev-tab')
  private pileTab = button('', () => this.select(true), 'ev-tab')
  private toggle = button('', () => { this.collapsed = !this.collapsed; this.render() }, 'ev-fold')
  private list = el('div', 'ev-list')
  private pager = el('footer', 'ev-pager')
  private newer = button('‹', () => { this.page--; this.render() }, 'ev-page')
  private older = button('›', () => { this.page++; this.render() }, 'ev-page')
  private latest = button('', () => { this.page = 0; this.render() }, 'ev-latest')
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

  constructor(host: HTMLElement, private pack: Pack, initial: View, private lookup: Lookup, started = initial.turn === 1) {
    this.view = initial
    for (const card of pack.cards) this.cards.set(card.zid, card)
    const head = el('header', 'ev-head')
    this.report.setAttribute('aria-label', '对局记录')
    head.append(this.logTab, this.pileTab, this.toggle)
    this.newer.setAttribute('aria-label', '较新一页')
    this.older.setAttribute('aria-label', '较早一页')
    this.latest.title = '回到最新一页'
    this.pager.append(this.newer, this.latest, this.older)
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

    const count = (this.discard ? this.view.discard : this.view.logs).length
    // Reserve room for controls first; hidden portrait sheets remeasure on open.
    const minRow = this.report.clientHeight < 225 ? 45 : 58
    const capacity = Math.max(1, Math.floor(this.list.clientHeight / minRow))
    this.list.style.setProperty('--capacity', String(capacity))
    const pages = Math.max(1, Math.ceil(count / capacity))
    this.page = Math.max(0, Math.min(this.page, pages - 1))
    this.newer.disabled = this.page === 0
    this.older.disabled = this.page === pages - 1
    this.latest.textContent = `${this.page + 1} / ${pages}`
    this.latest.setAttribute('aria-label', `第 ${this.page + 1} 页，共 ${pages} 页，回到最新`)
    this.list.replaceChildren()
    if (!count) {
      this.list.append(el('div', 'ev-empty', this.discard ? '暂无弃牌' : '等待战报'))
      return
    }
    const start = count - 1 - this.page * capacity
    for (let i = start; i > start - capacity && i >= 0; i--) {
      const row = this.discard ? this.discardRow(this.view.discard[i]) : this.logRow(i)
      if (i === count - 1) row.classList.add('ev-current')
      this.list.append(row)
    }
  }

  private object(ref: ReportRef): ReportObject | undefined {
    if (!('zid' in ref)) return this.lookup(ref)
    const card = this.cards.get(ref.zid)
    if (!card) return
    return { name: card.name, art: artwork(card), panel: () => cardFace(card, this.pack) }
  }

  private logRow(index: number) {
    const { logs, logMeta } = this.view
    const line = logs[index]
    const event = logMeta?.[index + logMeta.length - logs.length]
    const turn = /^\[(\d+)\] /.exec(line)
    const message = turn ? line.slice(turn[0].length) : line
    const label = (event && labels[event.kind]) ?? '战报'
    const faction = event?.side == null ? '' : event.side === this.view.you ? '我方' : '敌方'
    const title = [turn && `第 ${turn[1]} 回合`, faction, label].filter(Boolean).join(' · ')
    const objects = event?.refs.map(ref => this.object(ref)).filter(obj => obj !== undefined) ?? []
    const row = el('div', 'ev-row')
    row.dataset.kind = event?.kind ?? 'legacy'
    if (faction) row.dataset.side = event?.side === this.view.you ? 'mine' : 'foe'
    const open = (i: number) => this.detail(title, message, objects, i)
    const action = button('', () => open(0), 'ev-action')
    action.title = `${title} · ${message}`
    action.setAttribute('aria-haspopup', 'dialog')
    const heading = el('span', 'ev-heading')
    heading.append(el('span', 'ev-stamp', turn ? `R${turn[1].padStart(2, '0')}` : '序幕'),
      el('b', '', label), el('span', 'ev-faction', faction))
    action.append(heading, el('span', 'ev-line', message))
    row.append(action)
    // Independent buttons instead of nested interactive elements. The sheet
    // always lists every participant, including those not shown in narrow rows.
    const portraits = el('div', 'ev-portraits')
    const second = event?.refs[1]
    const pair = second && ('zid' in second || 'uid' in second || event?.kind === 'start')
    objects.slice(0, pair ? 2 : 1).forEach((obj, i) => {
      const target = button('', () => open(i), 'ev-target')
      target.setAttribute('aria-label', `查看${obj.name}详情`)
      target.setAttribute('aria-haspopup', 'dialog')
      target.title = obj.name
      target.append(image(obj.art, 'ev-mini'))
      portraits.append(target)
    })
    if (portraits.childElementCount) row.prepend(portraits)
    return row
  }

  private discardRow(zid: number) {
    const card = this.cards.get(zid)
    const obj = this.object({ zid })
    const row = button('', () => this.detail('弃牌档案', '', obj ? [obj] : []), 'ev-row ev-discard')
    if (obj) row.append(image(obj.art, 'ev-mini'))
    row.append(el('span', 'ev-line', card?.name ?? `战术牌 ${zid}`), el('span', 'ev-cost', `${card?.cost ?? 0} 费`))
    return row
  }

  private detail(title: string, message: string, objects: ReportObject[], selected = 0) {
    const sheet = el('dialog', 'bf-dialog ev-sheet')
    sheet.setAttribute('aria-label', title)
    const head = el('header', 'ev-head')
    head.append(el('strong', '', title), button('关闭', () => sheet.close(), 'ev-tab'))
    sheet.append(head)
    if (message) sheet.append(el('p', 'ev-full', message))
    if (objects.length) {
      const panel = el('div', 'ev-detail')
      const display = (index: number) => panel.replaceChildren(objects[index].panel())
      if (objects.length > 4) {
        // Area effects may involve the whole board. Don't bury the detail
        // below dozens of portraits or decode full-size art for every target.
        const select = el('select', 'ev-picker')
        select.setAttribute('aria-label', '战报对象')
        objects.forEach(obj => select.add(new Option(obj.name)))
        select.selectedIndex = selected
        select.onchange = () => display(select.selectedIndex)
        sheet.append(select)
      } else if (objects.length > 1) {
        const nav = el('nav', 'ev-objects')
        nav.setAttribute('aria-label', '战报对象')
        const tabs = objects.map((obj, i) => {
          const tab = button('', () => {
            tabs.forEach(other => other.setAttribute('aria-pressed', String(other === tab)))
            display(i)
          }, 'ev-object')
          tab.setAttribute('aria-pressed', String(i === selected))
          tab.append(image(obj.art, 'ev-thumb'), el('span', '', obj.name))
          return tab
        })
        nav.append(...tabs)
        sheet.append(nav)
      }
      sheet.append(panel)
      display(selected)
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
      const actor = play.side === this.view.you ? '我方' : '敌方'
      reveal.append(el('strong', '', `${actor} · ${card.counter ? '发动反制' : '打出战术牌'}`), cardFace(card))
      this.show(reveal, 2400, play.side)
      return
    }
    if (this.nextTurn && this.view.phase !== 'finished') this.banner(false)
    this.nextTurn = false
  }

  private banner(opening: boolean) {
    const { active, you, turn, players, opener } = this.view
    const side = opening ? opener ?? active : active
    const banner = el('div', 'ev-banner')
    const faction = side === you ? '我方' : '敌方'
    banner.append(el('small', '', opening ? '战斗开始' : `第 ${turn} 回合`),
      el('strong', '', faction + (opening ? '先手' : '回合')), el('span', '', players[side]?.name))
    this.show(banner, opening ? 2050 : 1500, side)
  }
}
