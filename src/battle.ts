import './battle.css'
import { BattleEvents } from './events'
import { emblem } from './art'
import type {
  Action, BattleContext, CardDef, CountryDef, Death, Hook, Legal, Piece, Player, Side, Terrain, UnitDef, View,
} from './types'

/* ------------------------------------------------------------------ *
 * 文案表
 * ------------------------------------------------------------------ */

const BRANCH: Record<UnitDef['branch'], string> = { land: '陆军', sea: '海军', air: '空军' }
const MODE: Record<UnitDef['mode'], string> = { normal: '常规单位', tower: '防空塔', bomber: '轰炸机', transport: '运输舰' }
const DEATH: Record<Death, string> = { kill: '击杀', remove: '消灭', destroy: '毁灭' }
const EVENT: Record<string, string> = {
  deploy: '部署', move: '移动', auto: '自动攻击', attack: '主动攻击', ram: '移动攻击',
  kill: '被击杀', remove: '被消灭', destroy: '被毁灭', capture: '攻陷', defeat: '战败',
  play: '打出战术牌', turnStart: '回合开始', income: '获得费用', draw: '抽牌', turnEnd: '回合结束',
}
const SCOPE: Record<Hook['scope'], string> = { unit: '单位自身', self: '己方', enemy: '敌方', any: '全场', line: '同战线' }
const PHASE: Record<View['phase'], string> = {
  lobby: '准备室', command: '指挥阶段', reaction: '反制窗口', finished: '对局结束', closed: '房间关闭',
}
const COLS = ['A', 'B', 'C', 'D', 'E']

/* ------------------------------------------------------------------ *
 * 小型 DOM 工具（全部使用 textContent，绝不拼接字符串为 HTML）
 * ------------------------------------------------------------------ */

type Sel = { kind: 'unit'; id: number } | { kind: 'deploy'; uid: number } | { kind: 'hand'; zid: number } | null
type MoveL = Extract<Legal, { type: 'move' }>
type AttackL = Extract<Legal, { type: 'attack' }>
type DeployL = Extract<Legal, { type: 'deploy' }>
type PlayL = Extract<Legal, { type: 'play' }>
type CounterL = Extract<Legal, { type: 'counter' }>

function node<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = ''): HTMLElementTagNameMap[K] {
  const item = document.createElement(tag)
  if (cls) item.className = cls
  if (text) item.textContent = text
  return item
}

function btn(label: string, run: () => unknown, cls = 'bf-btn'): HTMLButtonElement {
  const el = node('button', cls, label)
  el.type = 'button'
  el.addEventListener('click', (event) => { event.stopPropagation(); void run() })
  return el
}

function img(src: string, cls: string): HTMLImageElement {
  const el = node('img', cls)
  el.alt = ''
  el.decoding = 'async'
  el.src = src
  return el
}

const isData = (src: string | undefined): src is string => !!src && /^data:image\/(png|jpeg|webp);base64,/i.test(src.trim())

function artOf(src: string | undefined, kind: Parameters<typeof emblem>[0], id = 0): string {
  return isData(src) ? src : emblem(kind, id)
}

function branchEmblem(unit: UnitDef): Parameters<typeof emblem>[0] {
  if (unit.mode === 'tower') return 'tower'
  if (unit.mode === 'bomber') return 'bomber'
  if (unit.mode === 'transport') return 'transport'
  return unit.branch
}

const clampPiece = (list: Piece[], id: number) => list.find((p) => p.id === id)

/* ------------------------------------------------------------------ *
 * 矩阵解析：步进 / 攻击 的方块字符网
 * ------------------------------------------------------------------ */

type Cell = { off: boolean; origin: boolean; hit: boolean; cost: number }
type Grid = { rows: number; cols: number; cells: Cell[][] }

function parseGrid(text: string, attack: boolean): Grid | null {
  if (!text) return null
  const clean = text.trim().replace(/[.]\s*$/, '')
  if (!clean) return null
  const lines = clean.split(/\r?\n/).map((line) => line.split(',').map((t) => t.trim()))
  while (lines.length && lines[lines.length - 1].every((t) => t === '')) lines.pop()
  const rows = lines.length
  if (!rows) return null
  const cols = Math.max(...lines.map((line) => line.length))
  const cells: Cell[][] = []
  for (const line of lines) {
    const row: Cell[] = []
    for (let i = 0; i < cols; i += 1) {
      const token = (line[i] ?? 'x').toLowerCase()
      if (token === 'o') row.push({ off: false, origin: true, hit: false, cost: 0 })
      else if (token === 'f') row.push({ off: false, origin: false, hit: true, cost: 1 })
      else if (token === 'x' || token === '') row.push({ off: true, origin: false, hit: false, cost: 0 })
      else {
        const cost = Number(token)
        if (!Number.isFinite(cost)) row.push({ off: true, origin: false, hit: false, cost: 0 })
        else row.push({ off: false, origin: false, hit: attack, cost: attack ? 1 : cost })
      }
    }
    cells.push(row)
  }
  return { rows, cols, cells }
}

function rotate(grid: Grid): Grid {
  const cells = grid.cells.map((row) => row.slice()).reverse().map((row) => row.reverse())
  return { rows: grid.rows, cols: grid.cols, cells }
}

function matrixView(grid: Grid, cls: string): HTMLElement {
  const wrap = node('div', `bf-matrix ${cls}`)
  wrap.style.gridTemplateColumns = `repeat(${grid.cols}, minmax(0, 1fr))`
  for (const row of grid.cells) {
    for (const cell of row) {
      if (cell.off) wrap.append(node('i', 'bf-mx-off'))
      else if (cell.origin) wrap.append(node('i', 'bf-mx-origin', 'o'))
      else if (cell.hit) wrap.append(node('i', 'bf-mx-hit', 'f'))
      else wrap.append(node('i', 'bf-mx-step', String(cell.cost)))
    }
  }
  return wrap
}

/* ------------------------------------------------------------------ *
 * 主组件
 * ------------------------------------------------------------------ */

interface Index {
  moves: Map<number, Map<number, MoveL>>
  attacks: Map<number, Map<number, AttackL>>
  deploys: Map<number, Map<number, DeployL>>
  playAny: Map<number, PlayL>
  playTargets: Map<number, Map<number, PlayL>>
  counters: Map<number, CounterL>
  passLegal: Legal | null
  resignLegal: Legal | null
}

class Battle {
  private view: View
  private sel: Sel = null
  private idx: Index = Battle.blankIndex()
  private busy = false
  private units = new Map<number, UnitDef>()
  private cards = new Map<number, CardDef>()
  private countries = new Map<number, CountryDef>()
  private dialogs = new Set<HTMLDialogElement>()
  private frame: HTMLElement
  private headMeta: HTMLElement
  private boardWrap: HTMLElement
  private stripsFoe: HTMLElement
  private stripsMine: HTMLElement
  private actionBar: HTMLElement
  private handTray: HTMLElement
  private deployTray: HTMLElement
  private seatMine: HTMLElement
  private seatFoe: HTMLElement
  private info: HTMLElement
  private floating = node('aside', 'bf-floating')
  private tapInTopHalf = false
  private events: BattleEvents
  private tabs = node('div', 'bf-tabs')
  private reserves = node('section', 'bf-reserves')
  private foeHand = node('div', 'bf-foe-hand')
  private deck = node('div', 'bf-deck')
  private overlay = node('div', 'bf-overlay')
  private ctx: BattleContext
  private onKey: (event: KeyboardEvent) => void
  private ro: ResizeObserver
  private resultDismissed = false
  private tab: 'hand' | 'units' = 'units'
  private page = 0
  private columns = 3
  private rows = 2
  private hover: Sel = null
  private compact = matchMedia('(orientation:portrait), (max-width:550px)')

  constructor(root: HTMLElement, ctx: BattleContext, initial: View) {
    this.ctx = ctx
    this.view = initial
    if (initial.active !== initial.you || initial.phase === 'reaction') this.tab = 'hand'
    for (const unit of ctx.pack.units) this.units.set(unit.uid, unit)
    for (const card of ctx.pack.cards) this.cards.set(card.zid, card)
    for (const country of ctx.pack.countries) this.countries.set(country.cid, country)

    this.frame = node('div', 'bf-frame')
    this.frame.dataset.side = String(initial.you)

    const head = node('header', 'bf-head')
    this.headMeta = node('div', 'bf-head-meta')
    const exit = btn('退出', () => this.confirmExit(), 'bf-btn bf-ghost')
    const report = node('aside', 'bf-report')
    const reportButton = btn('战报', () => this.frame.classList.toggle('bf-report-open'), 'bf-btn bf-mobile')
    const room = btn('席位', () => this.showRecovery(), 'bf-btn bf-ghost')
    head.append(exit, this.headMeta, room, reportButton)
    const intel = node('aside', 'bf-intel')
    this.info = node('section', 'bf-panel-info')
    const deckArea = node('div', 'bf-deck-area')
    deckArea.append(this.deck, this.info)
    intel.append(this.foeHand, deckArea)
    const boardArea = node('section', 'bf-boardarea')
    this.seatFoe = node('div', 'bf-seat bf-seat-foe')
    this.seatMine = node('div', 'bf-seat bf-seat-me')
    this.stripsFoe = node('div', 'bf-strips bf-strips-foe')
    this.stripsMine = node('div', 'bf-strips bf-strips-mine')
    this.boardWrap = node('div', 'bf-boardwrap')
    boardArea.append(this.seatFoe, this.stripsFoe, this.boardWrap, this.stripsMine, this.seatMine)
    this.actionBar = node('div', 'bf-actionbar')
    this.actionBar.setAttribute('aria-live', 'polite')
    this.handTray = node('div', 'bf-tray bf-hand')
    this.deployTray = node('div', 'bf-tray bf-deploy')
    this.reserves.append(this.tabs, this.handTray, this.deployTray)
    this.floating.hidden = true
    this.floating.setAttribute('aria-label', '作战情报')
    this.frame.append(head, intel, boardArea, report, this.reserves, this.actionBar, this.floating, this.overlay)
    // Capture before selection replaces the clicked DOM node. No backdrop: a
    // valid destination outside the panel should act on the very first tap.
    this.frame.addEventListener('click', event => {
      if (!(event.target instanceof Element) || this.floating.contains(event.target)) return
      if (!event.target.closest('.bf-tray button')) this.floating.hidden = true
      const rect = event.target.getBoundingClientRect()
      const y = event.detail ? event.clientY : rect.top + rect.height / 2
      this.tapInTopHalf = y < window.innerHeight / 2
    }, true)
    root.append(this.frame)
    this.events = new BattleEvents(report, ctx.pack, initial, ctx.started)
    this.onKey = (event) => {
      if (event.key === 'Escape' && !this.dialogs.size) { this.sel = null; this.closeDock(); this.render() }
    }
    document.addEventListener('keydown', this.onKey)
    this.ro = new ResizeObserver(() => {
      if (!this.floating.hidden) this.floatDetails()
      const { width, height } = this.reserves.getBoundingClientRect()
      const cols = Math.max(2, Math.min(5, Math.floor((width - 6) / 70)))
      const rows = height >= 166 ? 2 : 1
      if (this.columns !== cols || this.rows !== rows) {
        this.columns = cols
        this.rows = rows
        this.page = 0
        this.renderTools()
      }
    })
    this.ro.observe(this.reserves)
    this.ro.observe(this.frame)
    this.render()
  }

  private static blankIndex(): Index {
    return {
      moves: new Map(), attacks: new Map(), deploys: new Map(),
      playAny: new Map(), playTargets: new Map(), counters: new Map(),
      passLegal: null, resignLegal: null,
    }
  }

  /* ------------------------------ 数据查询 ------------------------------ */

  private get me(): Player | null { return this.view.players[this.view.you] }
  private get foe(): Player | null { return this.view.players[(1 - this.view.you) as Side] }
  private get foeSide(): Side { return (1 - this.view.you) as Side }

  private unit(uid: number): UnitDef | undefined { return this.units.get(uid) }
  private card(zid: number): CardDef | undefined { return this.cards.get(zid) }
  private countryOf(side: Side): CountryDef | undefined {
    const player = this.view.players[side]
    return player?.cid === null || player?.cid === undefined ? undefined : this.countries.get(player.cid)
  }

  private pieceUnit(piece: Piece): UnitDef | undefined { return this.unit(piece.uid) }

  private piecesAt(pos: number): Piece[] {
    return this.view.pieces.filter((p) => p.pos === pos)
  }

  private terrainFor(x: number, zone: number): Terrain {
    if (zone < 0) return 'land'
    const country = this.countryOf(zone as Side) ?? this.countryOf(this.view.you)
    const fallback: Terrain[] = ['land', 'sea', 'land', 'sea', 'land']
    return country?.lines[x] ?? fallback[x] ?? 'land'
  }

  private lostSet(side: Side): Set<number> {
    return new Set(this.view.players[side]?.lost ?? [])
  }

  private index(): Index {
    const index = Battle.blankIndex()
    for (const legal of this.view.legal) {
      if (legal.type === 'move') {
        if (!index.moves.has(legal.id)) index.moves.set(legal.id, new Map())
        index.moves.get(legal.id)!.set(legal.pos, legal)
      } else if (legal.type === 'attack') {
        if (!index.attacks.has(legal.id)) index.attacks.set(legal.id, new Map())
        index.attacks.get(legal.id)!.set(legal.target, legal)
      } else if (legal.type === 'deploy') {
        if (!index.deploys.has(legal.uid)) index.deploys.set(legal.uid, new Map())
        index.deploys.get(legal.uid)!.set(legal.pos, legal)
      } else if (legal.type === 'play') {
        if (legal.target === undefined) index.playAny.set(legal.zid, legal)
        else {
          if (!index.playTargets.has(legal.zid)) index.playTargets.set(legal.zid, new Map())
          index.playTargets.get(legal.zid)!.set(legal.target, legal)
        }
      } else if (legal.type === 'counter') {
        index.counters.set(legal.zid, legal)
      } else if (legal.type === 'pass') {
        index.passLegal = legal
      } else if (legal.type === 'resign') {
        index.resignLegal = legal
      }
    }
    return index
  }

  /* ------------------------------ 生命周期 ------------------------------ */

  update(view: View) {
    if (view.turn !== this.view.turn || view.phase !== this.view.phase) {
      this.sel = null
      this.closeDock()
      for (const dialog of this.dialogs) dialog.close()
      this.page = 0
      this.tab = view.phase === 'reaction' || view.active !== view.you ? 'hand' : 'units'
    }
    this.events.update(view)
    this.view = view
    const sel = this.sel
    if (sel?.kind === 'unit' && !clampPiece(view.pieces, sel.id)) this.sel = null
    if (sel?.kind === 'hand' && !view.hand.includes(sel.zid)) this.sel = null
    this.render()
  }

  destroy() {
    document.removeEventListener('keydown', this.onKey)
    this.events.destroy()
    this.ro?.disconnect()
    for (const dialog of this.dialogs) if (dialog.open) dialog.close()
    this.dialogs.clear()
    this.frame.remove()
  }

  /* ------------------------------ 动作发送 ------------------------------ */

  private async act(action: Action) {
    if (this.busy) return
    this.busy = true
    this.frame.classList.add('bf-busy')
    try {
      await this.ctx.send(action)
      // 成功后立即清空选择，避免旧选择（尤其部署）串到下一步动作
      this.sel = null
      this.closeDock()
    } catch {
      /* 错误已由 main 统一 toast，这里只负责解除忙碌 */
    } finally {
      this.busy = false
      this.frame.classList.remove('bf-busy')
      this.render()
    }
  }

  private sendLegal(legal: Legal) {
    const { cost: _cost, ...action } = legal
    void this.act(action as Action)
  }

  /* ------------------------------ 弹窗 ------------------------------ */

  private openDialog(title: string, build: (body: HTMLElement, close: () => void) => void): HTMLDialogElement {
    const dialog = node('dialog', 'bf-dialog')
    const head = node('header', 'bf-dialog-head')
    const heading = node('h2', '', title)
    heading.id = `bf-dialog-${++dialogSeq}`
    dialog.setAttribute('aria-labelledby', heading.id)
    const close = btn('关闭', () => dialog.close(), 'bf-btn bf-ghost')
    head.append(heading, close)
    const body = node('div', 'bf-dialog-body')
    dialog.append(head, body)
    build(body, () => dialog.close())
    dialog.addEventListener('close', () => { dialog.remove(); this.dialogs.delete(dialog) })
    document.body.append(dialog)
    this.dialogs.add(dialog)
    dialog.showModal()
    return dialog
  }

  private showRecovery() {
    this.openDialog('席位与恢复码', (body) => {
      body.append(node('p', 'bf-hint', '退出对局只会断开连接，不会放弃席位。请妥善保存下方信息以便换设备或断线后回到本房间。'))
      const room = node('div', 'bf-recover-row')
      room.append(node('span', 'bf-meta', '房间号'))
      const code = node('code', 'bf-code', this.view.code || '—')
      room.append(code, btn('复制房间号', () => this.copyText(this.view.code), 'bf-btn bf-ghost bf-small'))
      const secret = node('div', 'bf-recover-row')
      secret.append(node('span', 'bf-meta', '个人恢复码'))
      const token = node('code', 'bf-code bf-code-secret', '•••• •••• •••• ••••')
      let shown = false
      const reveal = btn('显示', () => {
        shown = !shown
        token.textContent = shown ? this.ctx.token : '•••• •••• •••• ••••'
        reveal.textContent = shown ? '隐藏' : '显示'
      }, 'bf-btn bf-ghost bf-small')
      secret.append(token, reveal, btn('复制', () => this.copyText(this.ctx.token), 'bf-btn bf-ghost bf-small'))
      body.append(room, secret, node('p', 'bf-hint bf-warn', '恢复码等同于你的座位，请勿发送给对手。'))
    })
  }

  private async copyText(value: string) {
    try {
      if (navigator.clipboard) await navigator.clipboard.writeText(value)
      else throw new Error()
      this.ctx.notify('已复制')
    } catch {
      this.openDialog('请手动复制', (body) => {
        const area = node('textarea', 'bf-textarea')
        area.value = value
        area.readOnly = true
        body.append(area)
        window.setTimeout(() => { area.focus(); area.select() }, 30)
      })
    }
  }

  private confirmExit() {
    this.openDialog('退出对局？', (body) => {
      body.append(node('p', 'bf-hint', '退出只会断开连接，并返回主菜单；席位会保留，可凭恢复码回到本房间。若想判定为认输，请使用「投降」。'))
      const row = node('div', 'bf-row')
      row.append(
        btn('取消', () => this.dialogs.forEach((d) => d.close()), 'bf-btn'),
        btn('退出', () => { this.dialogs.forEach((d) => d.close()); this.ctx.exit() }, 'bf-btn bf-primary'),
      )
      body.append(row)
    })
  }

  private confirmResign() {
    this.openDialog('确认投降？', (body) => {
      body.append(node('p', 'bf-hint', '投降将立即结束本局，由对方获胜，且不可撤销。'))
      const row = node('div', 'bf-row')
      row.append(
        btn('再想想', () => this.dialogs.forEach((d) => d.close()), 'bf-btn'),
        btn('确认投降', () => {
          this.dialogs.forEach((d) => d.close())
          const legal = this.idx.resignLegal
          if (legal) this.sendLegal(legal)
          else void this.act({ type: 'resign' })
        }, 'bf-btn bf-danger'),
      )
      body.append(row)
    })
  }

  private closeDock() {
    this.frame.classList.remove('bf-report-open')
    this.floating.hidden = true
    this.hover = null
  }

  private render() {
    this.hover = null
    this.idx = this.index()
    this.renderHead()
    this.renderSeat(this.seatFoe, this.foeSide)
    this.renderSeat(this.seatMine, this.view.you)
    this.renderStrips(this.stripsFoe, this.foeSide)
    this.renderStrips(this.stripsMine, this.view.you)
    this.renderBoard()
    this.renderTools()
    this.renderInfo()
    this.renderActions()
    this.renderOverlay()
    if (!this.sel) this.floating.hidden = true
  }

  private renderHead() {
    this.headMeta.replaceChildren()
    const whose = this.view.phase === 'command'
      ? (this.view.active === this.view.you ? '你的回合' : '对方回合')
      : PHASE[this.view.phase]
    this.headMeta.append(
      node('span', 'bf-chip bf-chip-turn', `第 ${this.view.turn} 回合`),
      node('span', `bf-chip${this.view.active === this.view.you ? ' bf-chip-live' : ''}`, whose),
    )
    const count = this.foe?.handCount ?? 0
    const fan = node('div', 'bf-fan')
    for (let i = 0; i < Math.min(count, 6); i++) fan.append(this.opponentBack())
    this.foeHand.replaceChildren(node('div', 'bf-sector', `敌方手牌  /  ${count}`), fan)
    this.deck.replaceChildren(img(emblem('back', 0), 'bf-back'), node('strong', '', `牌堆  /  ${this.view.deckCount}`))
    this.headMeta.title = this.ctx.pack.name
  }

  // Deliberately independent of the local hand, card definitions and discards.
  private opponentBack() {
    const country = this.countryOf(this.foeSide)
    const back = img(artOf(country?.back, 'back', country?.cid ?? this.foeSide), 'bf-back')
    back.alt = `${country?.name ?? '对方'}牌背`
    back.draggable = false
    return back
  }

  private renderSeat(seat: HTMLElement, side: Side) {
    seat.replaceChildren()
    const player = this.view.players[side]
    const country = this.countryOf(side)
    const isMe = side === this.view.you
    seat.classList.toggle('bf-seat-me', isMe)
    seat.classList.toggle('bf-seat-foe', !isMe)

    const head = node('div', 'bf-seat-head')

    const portrait = node('div', 'bf-portrait')
    portrait.append(img(artOf(country?.icon, 'flag', country?.cid ?? side), 'bf-portrait-img'))
    const vitals = node('div', 'bf-vitals')
    const nameRow = node('div', 'bf-name-row')
    nameRow.append(node('strong', 'bf-name', player?.name || (isMe ? '你' : '对手')))
    if (this.view.online[side]) nameRow.append(node('span', 'bf-online', '在线'))
    else nameRow.append(node('span', 'bf-online bf-offline', '离线'))
    const active = this.view.phase === 'reaction' ? this.view.pending?.side === side
      : this.view.phase === 'command' && this.view.active === side
    seat.classList.toggle('bf-seat-active', active)
    if (active) {
      nameRow.append(node('span', 'bf-active-tag', '行动中'))
    }
    vitals.append(nameRow, node('span', 'bf-country', country?.name || '未选择国家'))

    const fee = node('div', 'bf-fee')
    fee.append(node('span', 'bf-fee-num', String(player?.fee ?? 0)), node('span', 'bf-fee-cap', '费用'))
    if ((player?.free ?? 0) > 0) fee.append(node('span', 'bf-free', `免费×${player?.free}`))

    const lost = this.lostSet(side)
    const pips = node('div', 'bf-pips')
    pips.title = '被攻陷战线'
    for (let i = 0; i < 4; i += 1) {
      const pip = node('i', `bf-pip${i < lost.size ? ' bf-pip-hit' : ''}`)
      pips.append(pip)
    }
    const lostWrap = node('div', 'bf-lostcount')
    lostWrap.append(node('span', 'bf-meta', '战败度'), pips)

    const right = node('div', 'bf-seat-right')
    right.append(fee, lostWrap)
    if (!isMe) {
      const count = player?.handCount ?? 0
      const backs = node('span', 'bf-mobile bf-mobile-backs')
      if (count) backs.append(this.opponentBack())
      backs.append(node('span', '', `手牌 ${count}`))
      right.append(backs)
    }
    else right.append(node('span', 'bf-mobile', `牌堆 ${this.view.deckCount}`))
    head.append(portrait, vitals, right)
    seat.append(head)
  }

  /** Only the two airfield slots sit outside the map. */
  private renderStrips(host: HTMLElement, side: Side) {
    host.replaceChildren()
    host.classList.toggle('bf-strips-me', side === this.view.you)
    const air = node('div', 'bf-strip')
    air.append(node('span', 'bf-strip-label', '机场'))
    for (let slot = 0; slot < 2; slot += 1) {
      const pos = 40 + 2 * side + slot
      const box = node('div', 'bf-airslot')
      this.fillSlot(box, pos, 'air')
      air.append(box)
    }
    host.append(air)
  }

  private towerLine(side: Side) {
    const towers = node('div', `bf-towerline ${side === this.view.you ? 'bf-home-line' : 'bf-away-line'}`)
    for (let column = 0; column < 5; column++) {
      const x = this.view.you === 0 ? column : 4 - column
      const pos = 44 + 5 * side + x
      const occupied = this.piecesAt(pos).length > 0
      if (!occupied && (this.terrainFor(x, side) !== 'land' || this.lostSet(side).has(x))) continue
      const box = node('div', 'bf-towerslot')
      box.style.gridColumn = String(column + 1)
      this.fillSlot(box, pos, 'tower')
      if (!occupied && !this.selectedDeployAt(pos)) {
        box.tabIndex = -1
        box.setAttribute('aria-hidden','true')
      }
      towers.append(box)
    }
    return towers
  }

  private fillSlot(host: HTMLElement, pos: number, kind: 'air' | 'tower') {
    host.dataset.pos = String(pos)
    const pieces = this.piecesAt(pos)
    if (this.sel?.kind === 'hand') {
      const targets = this.idx.playTargets.get(this.sel.zid)
      if (pieces.some(p => targets?.has(p.id))) host.classList.add('bf-slot-deploy')
    }
    if (this.sel?.kind === 'unit' && this.idx.moves.get(this.sel.id)?.has(pos)) {
      host.classList.add('bf-slot-deploy')
    }
    host.classList.toggle('bf-slot-filled', pieces.length > 0)
    if (pieces.length) {
      for (const piece of pieces) host.append(this.pieceChip(piece, 'bf-chip-slot'))
    } else {
      host.append(img(emblem(kind, 0), 'bf-slot-ghost'))
    }
    const deploy = this.selectedDeployAt(pos)
    if (deploy) {
      host.classList.add('bf-slot-deploy')
      host.append(node('span', 'bf-cost', this.costLabel(deploy.cost)))
    }
    if (this.isDeployQueue(pos)) host.classList.add('bf-slot-queued')
    host.tabIndex = 0
    host.setAttribute('role', 'button')
    host.setAttribute('aria-label', `${kind === 'air' ? '机场' : '防空塔'}格 ${this.posLabel(pos)}`)
    host.onclick = () => this.cellClick(pos)
    host.onkeydown = (event) => {
      if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); this.cellClick(pos) }
    }
  }

  private costLabel(cost: number): string {
    return cost === 0 ? '免费' : `${cost}费`
  }

  private posLabel(pos: number): string {
    if (pos >= 44) {
      const side = Math.floor((pos - 44) / 5)
      return `防空塔 ${side === this.view.you ? '己' : '敌'}${COLS[(pos - 44) % 5]}`
    }
    if (pos >= 40) {
      const side = Math.floor((pos - 40) / 2)
      return `机场 ${side === this.view.you ? '己' : '敌'}${((pos - 40) % 2) + 1}`
    }
    return `${COLS[pos % 5]}${Math.floor(pos / 5) + 1}`
  }

  private selectedDeployAt(pos: number): DeployL | undefined {
    if (this.sel?.kind !== 'deploy') return undefined
    return this.idx.deploys.get(this.sel.uid)?.get(pos)
  }

  /** 是否属于“部署候选”提示（尚未选择部署单位时，不提示） */
  private isDeployQueue(pos: number): boolean {
    if (this.sel?.kind !== 'deploy') return false
    return !!this.selectedDeployAt(pos)
  }

  private pieceChip(piece: Piece, extra = ''): HTMLElement {
    const unit = this.pieceUnit(piece)
    const side = piece.side
    const chip = node('div', `bf-piece bf-piece-${side === this.view.you ? 'me' : 'foe'}${extra ? ` ${extra}` : ''}`)
    chip.dataset.piece = String(piece.id)
    this.preview(chip, { kind: 'unit', id: piece.id })
    // 点击棋子应交给所在格处理（既可选择，也能在部署/移动时落到该格）
    chip.addEventListener('click', (event) => { event.stopPropagation(); this.cellClick(piece.pos) })
    const icon = node('span', 'bf-piece-icon')
    icon.append(img(artOf(unit?.icon, unit ? branchEmblem(unit) : 'flag', piece.uid), 'bf-piece-img'))
    const labels = node('span', 'bf-piece-labels')
    labels.append(node('span', 'bf-piece-name', unit?.name ?? `单位${piece.uid}`))
    const meta = node('span', 'bf-piece-meta', unit ? `${BRANCH[unit.branch]} · ${this.costLabel(unit.cost)}` : '未知单位')
    labels.append(meta)
    chip.append(icon, labels)
    if (unit && unit.moves > 0 && piece.moved >= unit.moves) chip.append(node('i', 'bf-dot bf-dot-dim', '动'))
    if (piece.attacked) chip.append(node('i', 'bf-dot bf-dot-att', '攻'))
    if (piece.hiddenUntil >= this.view.turn) chip.append(node('i', 'bf-dot bf-dot-hide', '隐'))
    if (this.sel?.kind === 'unit' && this.sel.id === piece.id) chip.classList.add('bf-piece-sel')
    if (unit?.mode === 'tower') chip.classList.add('bf-piece-tower')
    return chip
  }

  private renderBoard() {
    const board = node('div', 'bf-board')
    board.setAttribute('role', 'grid')
    board.setAttribute('aria-label', '5×8 战场')
    const sel = this.sel
    const order: number[] = []
    if (this.view.you === 0) for (let y = 0; y < 8; y += 1) order.push(y)
    else for (let y = 7; y >= 0; y -= 1) order.push(y)

    const myLost = this.lostSet(this.view.you)
    const foeLost = this.lostSet(this.foeSide)

    const selectedUnit = sel?.kind === 'unit' ? clampPiece(this.view.pieces, sel.id) : undefined
    const moveMap = sel?.kind === 'unit' ? this.idx.moves.get(sel.id) : undefined
    const attackMap = sel?.kind === 'unit' ? this.idx.attacks.get(sel.id) : undefined
    const playTargets = sel?.kind === 'hand' ? this.idx.playTargets.get(sel.zid) : undefined

    for (const y of order) {
      for (let column = 0; column < 5; column++) {
        const x = this.view.you === 0 ? column : 4 - column
        const pos = y * 5 + x
        const zone = y <= 1 ? 1 : y >= 6 ? 0 : -1
        const terrain = this.terrainFor(x, zone)
        const cell = node('div', `bf-cell bf-${zone < 0 ? 'front' : terrain}`)
        cell.dataset.pos = String(pos)
        cell.dataset.zone = String(zone)
        cell.setAttribute('role', 'gridcell')
        if (zone < 0) cell.classList.add('bf-frontline')
        if (zone >= 0) cell.classList.add(zone === this.view.you ? 'bf-zone-mine' : 'bf-zone-foe')

        const captured = zone === this.view.you ? myLost.has(x) : zone === this.foeSide ? foeLost.has(x) : false
        if (captured) cell.classList.add('bf-captured')

        const pieces = this.piecesAt(pos)
        if (pieces.length) {
          const stack = node('div', 'bf-stack')
          const carriers = pieces.filter((p) => p.carrier === null)
          const cargo = pieces.filter((p) => p.carrier !== null)
          for (const piece of carriers) stack.append(this.pieceChip(piece))
          if (cargo.length) stack.append(node('span', 'bf-cargo-tag', `载 ${cargo.length}`))
          cell.append(stack)
        } else {
          cell.append(node('span', 'bf-cell-mark', captured ? '陷' : this.posLabel(pos)))
        }

        // 高亮
        const move = moveMap?.get(pos)
        if (move) {
          cell.classList.add('bf-can-move')
          cell.append(node('span', 'bf-cost', this.costLabel(move.cost)))
        }
        if (playTargets) {
          for (const piece of pieces) {
            if (playTargets.get(piece.id)) { cell.classList.add('bf-can-cast'); break }
          }
        }
        if (attackMap) {
          for (const piece of pieces) {
            if (attackMap.get(piece.id)) { cell.classList.add('bf-can-hit'); break }
          }
        }
        const deploy = this.selectedDeployAt(pos)
        if (deploy) {
          cell.classList.add('bf-can-deploy')
          const label = deploy.carrier !== undefined ? '登舰' : pieces.length ? '前推' : this.costLabel(deploy.cost)
          cell.append(node('span', 'bf-cost bf-cost-deploy', label))
        }
        if (selectedUnit && selectedUnit.pos === pos) cell.classList.add('bf-cell-focus')

        const labelParts = [this.posLabel(pos)]
        if (zone < 0) labelParts.push('前线')
        else labelParts.push(zone === this.view.you ? '己方' : '敌方', terrain === 'sea' ? '海域' : '陆地')
        if (captured) labelParts.push('已攻陷')
        for (const piece of pieces) labelParts.push(this.pieceUnit(piece)?.name ?? '单位')
        cell.setAttribute('aria-label', labelParts.join(' '))
        cell.tabIndex = 0
        cell.onclick = () => this.cellClick(pos)
        cell.onkeydown = (event) => {
          if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); this.cellClick(pos) }
        }
        board.append(cell)
      }
    }
    this.boardWrap.replaceChildren(board, this.towerLine(this.foeSide), this.towerLine(this.view.you))
  }

  private preview(el: HTMLElement, choice: Sel) {
    el.onpointerenter = e => {
      if (e.pointerType !== 'mouse') return
      this.hover = choice
      this.renderInfo()
    }
    el.onpointerleave = () => { this.hover = null; this.renderInfo() }
  }

  private renderTools() {
    const hand = this.tab === 'hand'
    const tray = hand ? this.handTray : this.deployTray
    this.handTray.hidden = !hand
    this.deployTray.hidden = hand
    const ids = hand ? [...this.view.hand] : [...this.idx.deploys.keys()]
    if (hand && this.view.phase === 'reaction') {
      ids.sort((a,b) => Number(this.idx.counters.has(b)) - Number(this.idx.counters.has(a)))
    }
    const capacity = this.columns * this.rows
    const pages = Math.max(1, Math.ceil(ids.length / capacity))
    this.page = Math.min(this.page, pages - 1)
    this.tabs.replaceChildren()
    for (const key of ['hand','units'] as const) {
      const label = key === 'hand' ? `我的手牌 ${this.view.hand.length}` : `单位 ${this.idx.deploys.size}`
      const tab = btn(label, () => {
        this.tab = key; this.page = 0; this.sel = null; this.closeDock(); this.render()
      }, 'bf-tab')
      tab.dataset.tab = key
      tab.setAttribute('aria-pressed', String(this.tab === key))
      this.tabs.append(tab)
    }
    if (pages > 1) {
      const turn = (by: number) => { this.page = (this.page + by + pages) % pages; this.hover = null; this.renderTools(); this.renderInfo() }
      const prev = btn('‹', () => turn(-1), 'bf-page'), next = btn('›', () => turn(1), 'bf-page')
      prev.setAttribute('aria-label', '上一页'); next.setAttribute('aria-label', '下一页')
      this.tabs.append(prev, node('small', '', `${this.page+1}/${pages}`), next)
    }
    tray.replaceChildren()
    const visible = ids.slice(this.page * capacity, (this.page+1) * capacity)
    const columns = visible.length > this.columns ? Math.ceil(visible.length / 2) : Math.min(this.columns, Math.max(visible.length, this.rows === 2 ? 3 : 4))
    tray.style.setProperty('--cols', String(columns))
    if (!visible.length) {
      const empty = hand ? '暂无手牌' : this.view.active === this.view.you ? '当前费用或部署位置不足' : '等待己方指挥阶段'
      tray.append(node('span', 'bf-empty', empty))
    }
    for (const id of visible) {
      const card = hand ? this.card(id) : undefined
      const unit = hand ? undefined : this.unit(id)
      const selected = hand ? this.sel?.kind === 'hand' && this.sel.zid === id : this.sel?.kind === 'deploy' && this.sel.uid === id
      const choice: Sel = hand ? { kind:'hand', zid:id } : { kind:'deploy', uid:id }
      const chip = btn('', () => {
        const reopen = this.compact.matches && this.floating.hidden
        this.sel = selected && !reopen ? null : choice
        this.closeDock(); this.render(); this.floatDetails()
      }, hand ? 'bf-card' : 'bf-unitcard')
      chip.setAttribute('aria-pressed', String(selected))
      this.preview(chip, choice)
      if (card) {
        chip.dataset.zid = String(id)
        if (!this.idx.playAny.has(id) && !this.idx.playTargets.has(id) && !this.idx.counters.has(id)) chip.classList.add('bf-inactive')
        chip.append(img(artOf(card.art, 'card', id), 'bf-card-img'))
      } else if (unit) {
        chip.dataset.uid = String(id)
        chip.append(img(artOf(unit.icon, branchEmblem(unit), id), 'bf-unitcard-img'))
      }
      const cost = card ? card.cost : Math.min(...[...this.idx.deploys.get(id)!.values()].map(l=>l.cost))
      const name = card?.name ?? unit?.name ?? String(id)
      chip.append(node('strong', '', name), node('span', 'bf-price', this.costLabel(cost)))
      chip.title = name
      tray.append(chip)
    }
  }

  private details(choice: Sel) {
    if (choice?.kind === 'unit') {
      const piece = clampPiece(this.view.pieces, choice.id)
      if (piece) return this.unitPanel(piece)
    }
    if (choice?.kind === 'deploy') {
      const unit = this.unit(choice.uid)
      if (unit) return this.unitDefPanel(unit, null)
    }
    if (choice?.kind === 'hand') return this.cardPanel(choice.zid, this.card(choice.zid))
    return this.legendPanel()
  }

  private showInfo() {
    this.openDialog(this.sel ? '作战情报' : '地图图例', body => body.append(this.details(this.sel)))
  }

  private floatDetails() {
    if (!this.sel || !this.compact.matches) { this.floating.hidden = true; return }
    const close = btn('×', () => { this.floating.hidden = true }, 'bf-float-btn')
    close.setAttribute('aria-label','关闭作战情报')
    this.floating.dataset.edge = this.tapInTopHalf ? 'bottom' : 'top'
    const content = this.details(this.sel)
    const head = node('header', 'bf-float-head')
    const title = content.querySelector('.bf-info-banner')
    if (title) head.append(title)
    head.append(close)
    const viewport = node('div', 'bf-float-body')
    viewport.append(content)
    this.floating.replaceChildren(head, viewport)
    this.floating.hidden = false
    if (!viewport.clientWidth) return

    // Let long descriptions flow into additional columns. Show just one at a
    // time, with a fixed heading so even the last page can be dismissed.
    const room = Math.floor(this.frame.clientHeight * 0.45) - head.offsetHeight - 28
    if (content.offsetHeight <= room) return
    content.classList.add('bf-pages')
    content.style.height = `${room}px`
    const width = viewport.clientWidth
    const pages = Math.round(content.scrollWidth / width)
    if (pages <= 1) return
    let current = 0
    const counter = node('small')
    const show = (page: number) => {
      current = (page + pages) % pages
      counter.textContent = `${current+1}/${pages}`
      content.style.transform = `translateX(${-100 * current}%)`
    }
    const prev = btn('‹', () => show(current-1), 'bf-float-btn')
    const next = btn('›', () => show(current+1), 'bf-float-btn')
    prev.setAttribute('aria-label','上一页情报')
    next.setAttribute('aria-label','下一页情报')
    close.before(prev, counter, next)
    show(0)
  }

  private renderInfo() {
    const choice = this.hover ?? this.sel
    this.deck.hidden = !!choice
    this.info.hidden = !choice
    this.info.replaceChildren()
    if (!choice) return
    const piece = choice.kind === 'unit' ? clampPiece(this.view.pieces, choice.id) : undefined
    const unit = choice.kind === 'deploy' ? this.unit(choice.uid) : piece && this.pieceUnit(piece)
    const card = choice.kind === 'hand' ? this.card(choice.zid) : undefined
    const title = unit?.name ?? card?.name ?? ''
    const line = unit ? `${BRANCH[unit.branch]}  /  ${MODE[unit.mode]}  ·  移动 ${unit.moves} 次` : card?.counter ? '反制战术' : '战术指令'
    this.info.append(node('div', 'bf-sector', line), node('strong', '', `${title}  ·  ${this.costLabel(unit?.cost ?? card?.cost ?? 0)}`),
      node('p', '', unit?.description || card?.description || '选择后点击「属性」查看详情'))
  }

  private legendPanel(): HTMLElement {
    const wrap = node('div', 'bf-legend')
    wrap.append(node('p', 'bf-hint', '未选中目标。点击棋盘上的单位或手牌查看详情；点击高亮格执行移动 / 部署 / 攻击。'))
    const grid = node('div', 'bf-legend-grid')
    const items: Array<[string, string]> = [
      ['bf-land', '陆地战线'], ['bf-sea', '海域战线'], ['bf-front', '前线（禁部署）'],
      ['bf-captured', '已攻陷'], ['bf-can-move', '可移动'], ['bf-can-hit', '可攻击'],
    ]
    for (const [cls, label] of items) {
      const item = node('div', 'bf-legend-item')
      item.append(node('i', `bf-swatch ${cls}`), node('span', '', label))
      grid.append(item)
    }
    wrap.append(grid, node('p', 'bf-meta bf-legend-note', '金色数字为行动费用；「免费」表示本次不消耗费用。'))
    return wrap
  }

  private unitPanel(piece: Piece): HTMLElement {
    const unit = this.pieceUnit(piece)
    if (!unit) return node('p', 'bf-hint', '未知单位。')
    const wrap = node('div', 'bf-info')
    const banner = node('div', 'bf-info-banner')
    banner.append(img(artOf(unit.icon, branchEmblem(unit), piece.uid), 'bf-info-img'))
    const title = node('div', 'bf-info-title')
    title.append(node('h3', '', unit.name), node('span', 'bf-meta', `${BRANCH[unit.branch]} · ${MODE[unit.mode]}`))
    banner.append(title)
    wrap.append(banner)

    if (piece.side !== this.view.you) wrap.append(node('p', 'bf-tag bf-tag-foe', '敌方单位'))

    const stats = node('div', 'bf-stats')
    stats.append(
      this.stat('部署费用', this.costLabel(unit.cost)),
      this.stat('移动次数', String(unit.moves)),
      this.stat('攻击类型', DEATH[unit.damage]),
      this.stat('可攻击单位', unit.targets.length ? unit.targets.join(' / ') : '任意敌方'),
    )
    if (unit.mode === 'transport') stats.append(this.stat('载客容量', String(unit.capacity)))
    wrap.append(stats)

    const flags = node('div', 'bf-flags')
    if (unit.cross) flags.append(node('span', 'bf-tag', '跨战线'))
    if (unit.machine) flags.append(node('span', 'bf-tag', '机械单位'))
    if (unit.capture) flags.append(node('span', 'bf-tag bf-tag-gold', '可攻陷'))
    if (unit.mode === 'tower') flags.append(node('span', 'bf-tag', '防空塔模式'))
    if (unit.mode === 'bomber') flags.append(node('span', 'bf-tag', '轰炸机'))
    if (unit.mode === 'transport') flags.append(node('span', 'bf-tag', '运输舰'))
    if (flags.childNodes.length) wrap.append(flags)

    // 矩阵：以观察者视角（敌方单位旋转 180°）
    const flip = piece.side !== this.view.you
    const moveGrid = parseGrid(unit.movement, false)
    const attackGrid = parseGrid(unit.attack, true)
    const matrices = node('div', 'bf-matrices')
    if (moveGrid) {
      const box = node('div', 'bf-matrix-box')
      box.append(node('span', 'bf-meta', '移动范围与费用'), matrixView(flip ? rotate(moveGrid) : moveGrid, 'bf-matrix-move'))
      matrices.append(box)
    }
    if (attackGrid) {
      const box = node('div', 'bf-matrix-box')
      box.append(node('span', 'bf-meta', '攻击范围'), matrixView(flip ? rotate(attackGrid) : attackGrid, 'bf-matrix-attack'))
      matrices.append(box)
    }

    const state = node('div', 'bf-flags')
    const movesLeft = piece.attacked ? 0 : Math.max(0, unit.moves - piece.moved)
    state.append(node('span', `bf-tag${movesLeft ? '' : ' bf-tag-dim'}`, `本回合可移动 ${movesLeft} 次`))
    state.append(node('span', `bf-tag${piece.attacked ? ' bf-tag-dim' : ''}`, piece.attacked ? '本回合已攻击' : '本回合未攻击'))
    if (piece.hiddenUntil >= this.view.turn) state.append(node('span', 'bf-tag bf-tag-gold', '隐匿中'))
    if (piece.carrier !== null) state.append(node('span', 'bf-tag', '乘载中'))
    wrap.append(state)

    const cargo = this.view.pieces.filter((p) => p.carrier === piece.id)
    if (cargo.length) {
      const box = node('div', 'bf-cargo-box')
      box.append(node('span', 'bf-meta', '搭载单位'))
      for (const item of cargo) {
        const row = btn('', () => this.selectPiece(item), 'bf-btn bf-cargo-item')
        const cunit = this.pieceUnit(item)
        row.append(img(artOf(cunit?.icon, cunit ? branchEmblem(cunit) : 'flag', item.uid), 'bf-mini'))
        row.append(node('span', '', cunit?.name ?? `单位${item.uid}`))
        box.append(row)
      }
      wrap.append(box)
    }

    if (unit.hooks.length) {
      wrap.append(node('span', 'bf-meta', '触发效果'))
      const hooks = node('div', 'bf-hooks')
      for (const hook of unit.hooks) hooks.append(node('span', 'bf-tag', `${EVENT[hook.event] ?? hook.event}${hook.when === 'before' ? '前' : '后'} · ${SCOPE[hook.scope]}`))
      wrap.append(hooks)
    }

    if (unit.description) wrap.append(node('p', 'bf-desc', unit.description))

    // 行动提示
    if (piece.side === this.view.you && this.view.active === this.view.you && this.view.phase === 'command') {
      const moves = this.idx.moves.get(piece.id)
      const attacks = this.idx.attacks.get(piece.id)
      const hint = node('div', 'bf-actions')
      hint.append(node('span', 'bf-hint', moves?.size || attacks?.size
        ? `可移动 ${moves?.size ?? 0} 处 · 可攻击 ${attacks?.size ?? 0} 个目标`
        : '该单位本回合已无法行动（或不在攻击范围）'))
      wrap.append(hint)
    }
    if (matrices.childNodes.length) wrap.append(matrices)
    return wrap
  }

  private unitDefPanel(unit: UnitDef, piece: Piece | null): HTMLElement {
    const wrap = node('div', 'bf-info')
    const banner = node('div', 'bf-info-banner')
    banner.append(img(artOf(unit.icon, branchEmblem(unit), unit.uid), 'bf-info-img'))
    const title = node('div', 'bf-info-title')
    title.append(node('h3', '', unit.name), node('span', 'bf-meta', `${BRANCH[unit.branch]} · ${MODE[unit.mode]}`))
    banner.append(title)
    const hint = unit.mode === 'tower' ? '点己方陆地战线与前线交界处的高亮塔位部署。'
      : unit.branch === 'air' ? '点击己方机场的高亮格部署。'
        : '点击高亮格部署。「前推」会向前推友军；「登舰」表示部署到运输舰内。'
    wrap.append(banner, node('p', 'bf-desc', unit.description), node('p', 'bf-hint', hint))
    if (piece) wrap.append(node('p', 'bf-meta', `位于 ${this.posLabel(piece.pos)}`))
    return wrap
  }

  private cardPanel(zid: number, card: CardDef | undefined): HTMLElement {
    const wrap = node('div', 'bf-info')
    const banner = node('div', 'bf-info-banner')
    banner.append(img(artOf(card?.art, 'card', zid), 'bf-info-img bf-info-img-card'))
    const title = node('div', 'bf-info-title')
    title.append(node('h3', '', card?.name ?? `战术牌${zid}`), node('span', 'bf-meta', card ? this.costLabel(card.cost) : ''))
    banner.append(title)
    wrap.append(banner)
    if (!card) { wrap.append(node('p', 'bf-hint', '未知战术牌。')); return wrap }
    const flags = node('div', 'bf-flags')
    flags.append(node('span', 'bf-tag', `牌堆数量 ${card.copies}`))
    if (card.counter) flags.append(node('span', 'bf-tag bf-tag-gold', '可反制'))
    if (card.country !== null) flags.append(node('span', 'bf-tag', '国家专属'))
    flags.append(node('span', 'bf-tag', `目标：${{ none: '无需目标', friend: '己方单位', enemy: '敌方单位', any: '任意单位' }[card.target]}`))
    wrap.append(flags)
    if (card.description) wrap.append(node('p', 'bf-desc', card.description))

    return wrap
  }

  private stat(label: string, value: string): HTMLElement {
    const box = node('div', 'bf-stat')
    box.append(node('span', 'bf-meta', label), node('strong', '', value))
    return box
  }

  private rematchButton() {
    return btn('再来一局', () => this.ctx.send({type:'rematch'}).catch(() => {}), 'bf-btn bf-primary')
  }

  private renderActions() {
    const { phase, active, you, pending } = this.view
    const mine = active === you
    const selected = this.sel
    const zid = selected?.kind === 'hand' ? selected.zid : undefined
    const play = zid === undefined ? undefined : this.idx.playAny.get(zid) ?? this.idx.counters.get(zid)
    let hint = mine ? '选择单位部署，或切换手牌' : '等待对方行动'
    if (selected?.kind === 'deploy') hint = `部署 ${this.unit(selected.uid)?.name} · 点击高亮格`
    if (selected?.kind === 'unit') hint = '绿色移动 · 红色攻击'
    if (zid !== undefined) hint = this.idx.playTargets.has(zid) ? '点选高亮目标' : play ? '确认打出战术牌' : '此时无法使用'
    if (phase === 'reaction' && pending) hint = `${this.idx.passLegal ? '选择反制牌' : '等待反制'} · ${this.card(pending.zid)?.name}`
    if (phase === 'finished') hint = you === 0 ? '本局结束' : '等待房主开启下一局'
    const buttons = node('div', 'bf-action-buttons')
    buttons.append(btn(selected ? '属性' : '图例', () => this.showInfo(), `bf-btn bf-ghost${selected ? ' bf-inspect' : ''}`))
    if (phase !== 'finished') buttons.append(btn('投降', () => this.confirmResign(), 'bf-btn bf-ghost bf-resign'))
    else if (you === 0 && this.resultDismissed) buttons.append(this.rematchButton())
    if (play) buttons.append(btn(`${play.type === 'counter' ? '反制' : '打出'}（${this.costLabel(play.cost)}）`, () => this.sendLegal(play), 'bf-btn bf-primary'))
    const pass = this.idx.passLegal
    if (pass) buttons.append(btn('放弃反制', () => this.sendLegal(pass), 'bf-btn bf-pass'))
    if (mine && phase === 'command' && !play) buttons.append(btn('结束回合', () => this.act({type:'end'}), 'bf-btn bf-primary bf-end'))
    this.actionBar.replaceChildren(node('span', 'bf-action-hint', hint), buttons)
  }

  private renderOverlay() {
    this.overlay.replaceChildren()
    const finished = this.view.phase === 'finished' || this.view.winner !== null
    this.overlay.hidden = !finished || this.resultDismissed
    if (this.overlay.hidden) return
    const you = this.view.you
    const won = this.view.winner === you
    const draw = this.view.winner === null
    const myLost = this.me?.lost.length ?? 0
    const foeLost = this.foe?.lost.length ?? 0
    // 区分胜负原因：对方投降 / 我方四条战线被攻陷 / 攻陷对方四条战线
    let reason: string
    if (draw) reason = '双方未能决出胜负。'
    else if (won) {
      reason = foeLost >= 4 ? '你攻陷了对方四条战线，战局已定。' : '对方已投降，你赢得了本局。'
    } else {
      reason = myLost >= 4 ? '你的四条战线被攻陷，本局告负。' : '你已投降，本局告负。'
    }
    const card = node('div', `bf-result${won ? ' bf-result-win' : draw ? '' : ' bf-result-loss'}`)
    const crest = node('div', 'bf-result-crest')
    crest.append(img(emblem('flag', won ? 0 : 1), 'bf-result-flag'))
    const title = node('h2', 'bf-result-title', draw ? '对局结束' : won ? '胜利' : '战败')
    const sub = node('p', 'bf-result-sub', reason)
    const stats = node('div', 'bf-result-stats')
    stats.append(
      this.stat('回合', String(this.view.turn)),
      this.stat('我方陷落', `${myLost} / 4`),
      this.stat('敌方陷落', `${foeLost} / 4`),
    )
    const actions = node('div', 'bf-result-actions')
    actions.append(
      btn('查看战场', () => { this.resultDismissed = true; this.overlay.hidden = true; this.renderActions() }, 'bf-btn bf-ghost'),
      btn('返回主菜单', () => this.ctx.exit(), 'bf-btn bf-ghost'),
    )
    if (you === 0) actions.append(this.rematchButton())
    else actions.append(node('span', 'bf-hint', '等待房主开启下一局'))
    card.append(crest, title, sub, stats, actions)
    this.overlay.append(card)
  }

  /* ------------------------------ 交互 ------------------------------ */

  private cellClick(pos: number) {
    if (this.busy) return
    const sel = this.sel
    const pieces = this.piecesAt(pos)

    if (sel?.kind === 'unit') {
      const attacks = this.idx.attacks.get(sel.id)
      const hitLegal = attacks ? pieces.map((p) => attacks.get(p.id)).find((l) => !!l) : undefined
      const move = this.idx.moves.get(sel.id)?.get(pos)
      // 同一格既可移动攻击（机械单位进入目标格）又可主动攻击时，让玩家选择
      if (hitLegal && move) {
        const target = pieces.find((p) => attacks?.get(p.id))!
        this.askChoice(target)
        return
      }
      if (hitLegal) { this.sendLegal(hitLegal); return }
      if (move) { this.sendLegal(move); return }
    }

    if (sel?.kind === 'deploy') {
      const deploy = this.idx.deploys.get(sel.uid)?.get(pos)
      if (deploy) { this.sendLegal(deploy); return }
    }

    if (sel?.kind === 'hand') {
      const targets = this.idx.playTargets.get(sel.zid)
      if (targets) {
        for (const piece of pieces) {
          const legal = targets.get(piece.id)
          if (legal) { this.sendLegal(legal); return }
        }
      }
    }

    // 未触发动作：选取棋子查看详情
    if (pieces.length > 1) {
      this.openDialog('选择舰船或载员', (body, close) => {
        for (const piece of pieces) {
          const label = piece.carrier === null ? '舰船' : '载员'
          const choice = btn(`${label} · ${this.pieceUnit(piece)?.name} #${piece.id}`, () => {
            close(); this.selectPiece(piece)
          }, 'bf-btn bf-block')
          choice.dataset.piece = String(piece.id)
          body.append(choice)
        }
      })
    } else if (pieces.length) {
      this.selectPiece(pieces[0])
    } else if (this.sel) {
      this.sel = null
      this.render()
    }
  }

  private selectPiece(piece: Piece) {
    this.sel = { kind: 'unit', id: piece.id }
    this.closeDock()
    for (const dialog of this.dialogs) dialog.close()
    this.render()
    this.floatDetails()
  }

  /** 同一目标格存在“移动攻击 / 主动攻击”两种合法动作时的选择弹窗。 */
  private askChoice(target: Piece) {
    const sel = this.sel
    if (sel?.kind !== 'unit') return
    const unit = this.pieceUnit(target)
    this.openDialog('选择行动方式', (body) => {
      body.append(node('p', 'bf-hint', `对 ${this.posLabel(target.pos)} 的【${unit?.name ?? '单位'}】可执行两种行动，请选择：`))
      const row = node('div', 'bf-row')
      const attacks = this.idx.attacks.get(sel.id) ?? new Map<number, AttackL>()
      const move = this.idx.moves.get(sel.id)?.get(target.pos)
      const atk = attacks.get(target.id)
      if (atk) row.append(btn(`主动攻击`, () => { this.dialogs.forEach((d) => d.close()); this.sendLegal(atk) }, 'bf-btn bf-danger'))
      if (move) row.append(btn(`移动进入（移动攻击）`, () => { this.dialogs.forEach((d) => d.close()); this.sendLegal(move) }, 'bf-btn bf-primary'))
      row.append(btn('取消', () => this.dialogs.forEach((d) => d.close()), 'bf-btn bf-ghost'))
      body.append(row)
    })
  }
}

let dialogSeq = 0

/* ------------------------------------------------------------------ *
 * 出口
 * ------------------------------------------------------------------ */

export function mountBattle(root: HTMLElement, ctx: BattleContext, initial: View): { update: (view: View) => void; destroy: () => void } {
  const battle = new Battle(root, ctx, initial)
  return { update: (view) => battle.update(view), destroy: () => battle.destroy() }
}
