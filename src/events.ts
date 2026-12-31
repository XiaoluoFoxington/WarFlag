import './events.css'
import { emblem } from './art'
import { button, el, image } from './shell'
import type { CardDef, Pack, Side, View } from './types'

type Play = NonNullable<View['plays']>[number]

function artwork(card: CardDef) {
  return card.art || emblem('card', card.zid)
}

function cardFace(card: CardDef) {
  const face = el('article', 'ev-card')
  const header = el('header')
  header.append(el('b', '', `${card.cost} 费`), el('strong', '', card.name))
  const kind = card.counter ? '反制牌' : card.country === null ? '通用战术' : '专属战术'
  const scope = { none: '无需目标', friend: '友军', enemy: '敌军', any: '任意单位' }[card.target]
  face.append(header, image(artwork(card), 'ev-art'), el('small', '', `${kind}  /  ${scope}`))
  if (card.description) face.append(el('p', '', card.description))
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

  constructor(host: HTMLElement, pack: Pack, initial: View, started = initial.turn === 1) {
    this.view = initial
    for (const card of pack.cards) this.cards.set(card.zid, card)
    const head = el('header', 'ev-head')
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
    const minRow = this.discard || this.report.clientWidth < 290 ? 42 : 34
    const capacity = Math.max(1, Math.floor(this.list.clientHeight / minRow))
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
      const row = this.discard ? this.discardRow(this.view.discard[i]) : this.logRow(this.view.logs[i])
      if (i === count - 1) row.classList.add('ev-current')
      this.list.append(row)
    }
  }

  private logRow(line: string) {
    const turn = /^\[(\d+)\] /.exec(line)
    const message = turn ? line.slice(turn[0].length) : line
    const title = turn ? `第 ${turn[1]} 回合` : '战报'
    const row = button('', () => this.detail(title, el('p', 'ev-full', message)), 'ev-row')
    row.title = `${title} · ${message}`
    row.append(el('span', 'ev-stamp', turn ? `R${turn[1].padStart(2, '0')}` : '—'), el('span', 'ev-line', message))
    return row
  }

  private discardRow(zid: number) {
    const card = this.cards.get(zid)
    const row = button('', () => { if (card) this.detail('弃牌档案', cardFace(card)) }, 'ev-row')
    if (card) row.append(image(artwork(card), 'ev-mini'))
    row.append(el('span', 'ev-line', card?.name ?? `战术牌 ${zid}`), el('span', 'ev-cost', `${card?.cost ?? 0} 费`))
    return row
  }

  private detail(title: string, content: HTMLElement) {
    const sheet = el('dialog', 'ev-sheet')
    sheet.setAttribute('aria-label', title)
    const head = el('header', 'ev-head')
    head.append(el('strong', '', title), button('关闭', () => sheet.close(), 'ev-tab'))
    sheet.append(head, content)
    sheet.onclose = () => sheet.remove()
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
