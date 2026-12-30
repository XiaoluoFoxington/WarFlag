import './battle.css'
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
const ZONE_NAME: Record<number, string> = { 0: '己方区域', 1: '敌方区域', [-1]: '前线' }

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
  end: boolean
  pass: boolean
  resign: boolean
  endLegal: Legal | null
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
  private boardEl: HTMLElement | null = null
  private stripsFoe: HTMLElement
  private stripsMine: HTMLElement
  private banner: HTMLElement
  private actionBar: HTMLElement
  private handTray: HTMLElement
  private deployTray: HTMLElement
  private seatMine: HTMLElement
  private seatFoe: HTMLElement
  private info: HTMLElement
  private logList: HTMLElement
  private logCount: HTMLElement
  private dock: HTMLElement
  private tabs: HTMLElement
  private overlay: HTMLElement
  private reaction: HTMLElement
  private root: HTMLElement
  private ctx: BattleContext
  private onKey: (event: KeyboardEvent) => void
  private onResize: () => void
  private ro: ResizeObserver | null = null
  private trayRef: { isNarrow: boolean } = { isNarrow: false }
  private lastLog: string[] = []
  private resultDismissed = false
  private tab: string = 'mine'

  constructor(root: HTMLElement, ctx: BattleContext, initial: View) {
    this.root = root
    this.ctx = ctx
    this.view = initial
    for (const unit of ctx.pack.units) this.units.set(unit.uid, unit)
    for (const card of ctx.pack.cards) this.cards.set(card.zid, card)
    for (const country of ctx.pack.countries) this.countries.set(country.cid, country)

    this.frame = node('div', 'bf-frame')
    this.frame.dataset.side = String(initial.you)

    // 顶栏
    const head = node('header', 'bf-head')
    const brand = node('div', 'bf-brand')
    const mark = node('span', 'bf-mark')
    mark.append(img(emblem('flag', 0), 'bf-mark-img'))
    const titles = node('div', 'bf-titles')
    titles.append(node('span', 'bf-title', ctx.pack.name || '战棋'), node('span', 'bf-sub', '局域网实战 · 战棋'))
    brand.append(mark, titles)

    const headActions = node('div', 'bf-head-actions')
    this.headMeta = node('div', 'bf-head-meta')
    const roomBtn = btn('席位信息', () => this.showRecovery(), 'bf-btn bf-ghost')
    const logBtn = btn('战报', () => this.toggleDock('log'), 'bf-btn bf-ghost bf-only-narrow')
    const infoBtn = btn('属性', () => this.toggleDock('info'), 'bf-btn bf-ghost bf-only-narrow')
    const exitBtn = btn('退出', () => this.confirmExit(), 'bf-btn bf-ghost bf-exit')
    headActions.append(this.headMeta, roomBtn, logBtn, infoBtn, exitBtn)
    head.append(brand, headActions)

    // 主区
    const main = node('main', 'bf-main')

    // 左栏：双方状态 + 部署 + 手牌（桌面）；手机端折叠为下拉面板
    const left = node('aside', 'bf-left')
    this.seatFoe = node('div', 'bf-seat bf-seat-foe')
    this.seatMine = node('div', 'bf-seat bf-seat-me')
    const deployBox = node('section', 'bf-box bf-box-deploy')
    const deployHead = node('header', 'bf-box-head')
    deployHead.append(node('span', 'bf-box-title', '部署单位'), node('span', 'bf-box-note', '选择后点击高亮格'))
    this.deployTray = node('div', 'bf-tray')
    deployBox.append(deployHead, this.deployTray)
    const handBox = node('section', 'bf-box bf-box-hand')
    const handHead = node('header', 'bf-box-head')
    handHead.append(node('span', 'bf-box-title', '手牌与牌堆'), node('span', 'bf-box-note', '点击查看 / 使用'))
    this.handTray = node('div', 'bf-tray bf-hand')
    handBox.append(handHead, this.handTray)
    const leftClose = node('div', 'bf-dock-close')
    leftClose.append(node('span', 'bf-dock-title', '我的部署与手牌'), btn('关闭', () => this.closeDock(), 'bf-btn bf-ghost bf-small'))
    left.append(leftClose, this.seatFoe, this.seatMine, deployBox, handBox)

    // 中栏：棋盘
    const boardArea = node('section', 'bf-boardarea')
    this.stripsFoe = node('div', 'bf-strips bf-strips-foe')
    this.stripsMine = node('div', 'bf-strips bf-strips-mine')
    this.boardWrap = node('div', 'bf-boardwrap')
    this.banner = node('div', 'bf-banner')
    this.banner.setAttribute('aria-live', 'polite')
    this.actionBar = node('div', 'bf-actionbar')
    boardArea.append(this.stripsFoe, this.boardWrap, this.stripsMine, this.banner, this.actionBar)

    // 右栏：战报 + 属性
    const right = node('aside', 'bf-right')
    const logPanel = node('section', 'bf-panel bf-panel-log')
    const logHead = node('header', 'bf-panel-head')
    this.logCount = node('span', 'bf-count')
    logHead.append(node('h2', 'bf-panel-title', '战报'), this.logCount)
    this.logList = node('ol', 'bf-log')
    logPanel.append(logHead, this.logList)
    this.info = node('section', 'bf-panel bf-panel-info')
    const rightClose = node('div', 'bf-dock-close')
    rightClose.append(node('span', 'bf-dock-title', '战报与属性'), btn('关闭', () => this.closeDock(), 'bf-btn bf-ghost bf-small'))
    right.append(rightClose, logPanel, this.info)

    // 手机端：左栏移入抽屉，通过底部标签切换
    this.tabs = node('div', 'bf-tabs')
    this.dock = this.tabs
    this.reaction = node('div', 'bf-reaction')
    this.overlay = node('div', 'bf-overlay')
    const scrim = node('div', 'bf-scrim')
    scrim.addEventListener('click', () => this.closeDock())

    this.frame.append(head, main, this.tabs, this.overlay, this.reaction, scrim)
    main.append(left, boardArea, right)
    root.append(this.frame)

    // 手机端：左栏与右栏收起为抽屉（由底部标签打开）
    left.dataset.pane = 'left'
    right.dataset.pane = 'right'

    this.onResize = () => {
      // 跨窄/宽断点时，托盘位置需要从“左栏”搬到“抽屉”，直接整屏重渲染
      const narrow = window.matchMedia('(max-width: 900px)').matches
      if (narrow !== this.trayRef.isNarrow) { this.trayRef.isNarrow = narrow; this.render() }
      else this.fitBoard()
    }
    this.onKey = (event) => {
      if (event.key === 'Escape') { this.sel = null; this.closeDock(); this.render() }
    }
    document.addEventListener('keydown', this.onKey)
    window.addEventListener('resize', this.onResize)
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(() => this.fitBoard())
      ro.observe(main)
      this.ro = ro
    }
    this.render()
  }

  private static blankIndex(): Index {
    return {
      moves: new Map(), attacks: new Map(), deploys: new Map(),
      playAny: new Map(), playTargets: new Map(), counters: new Map(),
      end: false, pass: false, resign: false, endLegal: null, passLegal: null, resignLegal: null,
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

  private carrierOf(piece: Piece): Piece | undefined {
    return piece.carrier === null ? undefined : this.view.pieces.find((p) => p.id === piece.carrier)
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
      } else if (legal.type === 'end') {
        index.end = true; index.endLegal = legal
      } else if (legal.type === 'pass') {
        index.pass = true; index.passLegal = legal
      } else if (legal.type === 'resign') {
        index.resign = true; index.resignLegal = legal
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
    }
    this.view = view
    const sel = this.sel
    if (sel?.kind === 'unit' && !clampPiece(view.pieces, sel.id)) this.sel = null
    if (sel?.kind === 'hand' && !view.hand.includes(sel.zid)) this.sel = null
    this.render()
  }

  destroy() {
    document.removeEventListener('keydown', this.onKey)
    window.removeEventListener('resize', this.onResize)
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

  private openDock(which: string) {
    this.tab = which
    this.frame.dataset.dock = which
    this.frame.classList.add('bf-dock-open')
    this.renderTabs()
  }

  private closeDock() {
    delete this.frame.dataset.dock
    this.frame.classList.remove('bf-dock-open')
    this.renderTabs()
  }

  private toggleDock(which: string) {
    if (this.frame.dataset.dock === which) this.closeDock()
    else this.openDock(which)
  }

  /* ------------------------------ 渲染 ------------------------------ */

  private render() {
    this.idx = this.index()
    this.renderHead()
    this.renderSeat(this.seatFoe, this.foeSide)
    this.renderSeat(this.seatMine, this.view.you)
    this.renderStrips(this.stripsFoe, this.foeSide)
    this.renderStrips(this.stripsMine, this.view.you)
    this.renderBoard()
    this.renderTools()
    this.renderInfo()
    this.renderLog()
    this.renderBanner()
    this.renderActions()
    this.renderTabs()
    this.renderReaction()
    this.renderOverlay()
    this.fitBoard()
  }

  private renderHead() {
    this.headMeta.replaceChildren()
    const whose = this.view.phase === 'command' || this.view.phase === 'reaction'
      ? (this.view.active === this.view.you ? '你的回合' : '对方回合')
      : PHASE[this.view.phase]
    this.headMeta.append(
      node('span', 'bf-chip bf-chip-turn', `第 ${this.view.turn} 回合`),
      node('span', `bf-chip${this.view.active === this.view.you ? ' bf-chip-live' : ''}`, whose),
    )
    // 手机端顶部常驻：费用 + 回合 + 行动方（headMeta 在窄屏被隐藏，这里单独补偿）
    this.headMeta.append(
      node('span', 'bf-chip bf-chip-fee', `费用 ${this.me?.fee ?? 0}`),
    )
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
      const hand = node('div', 'bf-handcount')
      hand.append(img(artOf(country?.back, 'back', country?.cid ?? side), 'bf-mini-card'))
      hand.append(node('span', 'bf-meta', `手牌${player?.handCount ?? 0}`))
      right.append(hand)
    }
    head.append(portrait, vitals, right)
    seat.append(head)
  }

  /** 机场 + 防空塔 条，紧贴棋盘上下沿。 */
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
    const towers = node('div', 'bf-strip bf-strip-tower')
    towers.append(node('span', 'bf-strip-label', '防空塔'))
    for (let column = 0; column < 5; column++) {
      const x = this.view.you === 0 ? column : 4 - column
      const pos = 44 + 5 * side + x
      const box = node('div', 'bf-towerslot')
      this.fillSlot(box, pos, 'tower')
      towers.append(box)
    }
    host.append(air, towers)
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
    this.boardWrap.replaceChildren(board)
    this.boardEl = board
    this.fitBoard()
  }

  /**
   * 精确设定格子尺寸：宽度由容器决定，格宽下限保证触控（桌面 ≥60px，手机 ≥40px）。
   * 容器不足时允许 boardwrap 滚动，而不是压缩格子。
   */
  private fitBoard() {
    const board = this.boardEl
    if (!board) return
    const wrap = this.boardWrap
    const box = wrap.getBoundingClientRect()
    if (box.width < 40 || box.height < 40) return
    const pad = Number.parseFloat(getComputedStyle(board).paddingLeft) || 8
    const gap = Number.parseFloat(getComputedStyle(board).columnGap) || 4
    const availW = box.width - pad * 2 - gap * 4 - 6
    const availH = box.height - pad * 2 - gap * 7 - 6
    const compact = window.matchMedia('(max-width: 900px)').matches
    // 保证触控下限（桌面 ≥60、手机 ≥40）；空间不足时由 boardwrap 滚动，绝不压缩到看不见
    const minCell = compact ? 40 : 60
    let size = Math.min(availW / 5, availH / 8)
    size = Math.max(size, minCell)
    const cellW = size
    const cellH = size
    board.style.setProperty('--bf-cell-w', `${cellW}px`)
    board.style.setProperty('--bf-cell-h', `${cellH}px`)
    board.style.width = `${size * 5 + gap * 4 + pad * 2 + 2}px`
    board.style.height = `${size * 8 + gap * 7 + pad * 2 + 2}px`
    board.dataset.sized = '1'
  }

  private renderTools() {
    // 部署托盘
    this.deployTray.replaceChildren()
    const uids = [...this.idx.deploys.keys()]
    if (!uids.length) {
      this.deployTray.append(node('span', 'bf-empty', this.view.phase === 'command' && this.view.active === this.view.you ? '暂无可部署单位（费用不足或无可放置位置）' : '当前不可部署'))
    } else {
      for (const uid of uids) {
        const unit = this.unit(uid)
        const positions = this.idx.deploys.get(uid)!
        const minCost = Math.min(...[...positions.values()].map((l) => l.cost))
        const chip = btn('', () => { this.sel = { kind: 'deploy', uid }; this.render() }, 'bf-unitcard')
        chip.append(img(artOf(unit?.icon, unit ? branchEmblem(unit) : 'flag', uid), 'bf-unitcard-img'))
        const body = node('span', 'bf-unitcard-body')
        body.append(node('strong', '', unit?.name ?? `单位${uid}`), node('span', 'bf-meta', `${unit ? BRANCH[unit.branch] : ''} · ${this.costLabel(minCost)} · ${positions.size} 处`))
        chip.append(body)
        chip.dataset.uid = String(uid)
        chip.addEventListener('click', () => this.closeDock())
        if (this.sel?.kind === 'deploy' && this.sel.uid === uid) chip.classList.add('bf-picked')
        this.deployTray.append(chip)
      }
    }

    // 手牌 + 牌堆
    this.handTray.replaceChildren()
    if (!this.view.hand.length) this.handTray.append(node('span', 'bf-empty', '手牌为空'))
    for (const zid of this.view.hand) {
      const card = this.card(zid)
      const selectable = this.idx.playAny.has(zid) || this.idx.playTargets.has(zid) || this.idx.counters.has(zid)
      const chip = btn('', () => {
        this.sel = this.sel?.kind === 'hand' && this.sel.zid === zid ? null : { kind: 'hand', zid }
        if (this.sel && !this.idx.playTargets.has(zid) && matchMedia('(max-width: 900px)').matches) this.openDock('info')
        else if (this.sel) this.closeDock()
        this.render()
      }, `bf-card${selectable ? ' bf-card-live' : ''}${this.sel?.kind === 'hand' && this.sel.zid === zid ? ' bf-picked' : ''}`)
      chip.dataset.zid = String(zid)
      chip.append(img(artOf(card?.art, 'card', zid), 'bf-card-img'))
      const body = node('span', 'bf-card-body')
      body.append(node('strong', 'bf-card-name', card?.name ?? `战术牌${zid}`))
      const tags = node('span', 'bf-card-tags')
      tags.append(node('span', 'bf-cost', this.costLabel(card?.cost ?? 0)))
      if (card?.counter) tags.append(node('span', 'bf-tag bf-tag-counter', '反制'))
      if (card?.country !== null && card?.country !== undefined) tags.append(node('span', 'bf-tag', '专属'))
      body.append(tags)
      chip.append(body)
      this.handTray.append(chip)
    }
    const pile = node('div', 'bf-piles')
    pile.append(
      this.pileChip('牌堆', this.view.deckCount, 'back'),
      this.pileChip('弃牌堆', this.view.discard.length, 'discard', () => this.showDiscard()),
    )
    this.handTray.append(pile)
  }

  private pileChip(label: string, count: number, kind: 'back' | 'discard', run?: () => void): HTMLElement {
    const chip = run ? btn('', run, 'bf-pile bf-pile-btn') : node('div', 'bf-pile')
    chip.append(img(emblem(kind === 'back' ? 'back' : 'card', 0), 'bf-pile-img'))
    const body = node('span', 'bf-pile-body')
    body.append(node('strong', '', String(count)), node('span', 'bf-meta', label))
    chip.append(body)
    return chip
  }

  private showDiscard() {
    this.openDialog(`弃牌堆 · ${this.view.discard.length} 张`, (body) => {
      if (!this.view.discard.length) { body.append(node('p', 'bf-hint', '弃牌堆为空。')); return }
      const list = node('div', 'bf-discard-list')
      for (const zid of this.view.discard) {
        const card = this.card(zid)
        const row = node('div', 'bf-discard-row')
        row.append(img(artOf(card?.art, 'card', zid), 'bf-discard-img'))
        const text = node('div', 'bf-discard-text')
        text.append(node('strong', '', card?.name ?? `战术牌${zid}`), node('span', 'bf-meta', card ? `${this.costLabel(card.cost)} · ${card.counter ? '反制牌' : '战术牌'}` : ''))
        row.append(text)
        list.append(row)
      }
      body.append(list)
    })
  }

  private renderInfo() {
    this.info.replaceChildren()
    const head = node('header', 'bf-panel-head')
    head.append(node('h2', 'bf-panel-title', '属性'))
    this.info.append(head)
    const body = node('div', 'bf-info-body')
    this.info.append(body)

    if (this.sel?.kind === 'unit') {
      const piece = clampPiece(this.view.pieces, this.sel.id)
      if (piece) { body.append(this.unitPanel(piece)); return }
    }
    if (this.sel?.kind === 'hand') {
      const card = this.card(this.sel.zid)
      body.append(this.cardPanel(this.sel.zid, card)); return
    }
    if (this.sel?.kind === 'deploy') {
      const unit = this.unit(this.sel.uid)
      if (unit) { body.append(this.unitDefPanel(unit, null)); return }
    }
    body.append(this.legendPanel())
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
    if (matrices.childNodes.length) wrap.append(matrices)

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
    return wrap
  }

  private unitDefPanel(unit: UnitDef, piece: Piece | null): HTMLElement {
    const wrap = node('div', 'bf-info')
    const banner = node('div', 'bf-info-banner')
    banner.append(img(artOf(unit.icon, branchEmblem(unit), unit.uid), 'bf-info-img'))
    const title = node('div', 'bf-info-title')
    title.append(node('h3', '', unit.name), node('span', 'bf-meta', `${BRANCH[unit.branch]} · ${MODE[unit.mode]}`))
    banner.append(title)
    wrap.append(banner, node('p', 'bf-desc', unit.description), node('p', 'bf-hint', '点击高亮格部署。标为「前推」的格子会向前推友军；「登舰」表示部署到运输舰内。'))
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

    const any = this.idx.playAny.get(zid)
    const targets = this.idx.playTargets.get(zid)
    if (any) {
      wrap.append(btn(`打出（${this.costLabel(any.cost)}）`, () => this.sendLegal(any), 'bf-btn bf-primary bf-block'))
    } else if (targets && targets.size) {
      wrap.append(node('p', 'bf-hint', `请点击高亮的单位作为目标（共 ${targets.size} 个可选）。`))
    } else if (this.idx.counters.has(zid)) {
      wrap.append(node('p', 'bf-hint', '该牌可在对方打出战术牌时作为反制使用。'))
    } else {
      wrap.append(node('p', 'bf-hint', '当前无法使用该战术牌。'))
    }
    return wrap
  }

  private stat(label: string, value: string): HTMLElement {
    const box = node('div', 'bf-stat')
    box.append(node('span', 'bf-meta', label), node('strong', '', value))
    return box
  }

  private renderLog() {
    const logs = this.view.logs
    const atBottom = this.logList.scrollTop + this.logList.clientHeight >= this.logList.scrollHeight - 24
    if (logs === undefined) return
    this.logCount.textContent = String(logs.length)
    const changed = logs.length !== this.lastLog.length || logs.some((v,i)=>this.lastLog[i]!==v)
    this.lastLog = logs
    if (changed) {
      this.logList.replaceChildren()
      logs.forEach((line, i) => {
        const item = node('li', `bf-log-line${i === logs.length - 1 ? ' bf-log-last' : ''}`)
        item.append(node('span', 'bf-log-index', String(i + 1)), node('span', 'bf-log-text', line))
        this.logList.append(item)
      })
      if (atBottom) this.logList.scrollTop = this.logList.scrollHeight
    }
  }

  private renderBanner() {
    this.banner.replaceChildren()
    this.banner.className = 'bf-banner'
    this.banner.hidden = false
    const you = this.view.you
    if (this.view.phase === 'finished') {
      this.banner.append(node('span', 'bf-banner-kicker', '对局结束'))
      this.banner.append(node('span', 'bf-banner-text', this.view.winner === you ? '你已取得胜利' : this.view.winner === this.foeSide ? '你已战败' : '对局已结束'))
      return
    }
    if (this.view.phase === 'reaction') {
      const pending = this.view.pending
      const card = pending ? this.card(pending.zid) : undefined
      this.banner.classList.add('bf-banner-alert')
      this.banner.append(node('span', 'bf-banner-kicker', '反制窗口'))
      this.banner.append(node('span', 'bf-banner-text', pending ? `${pending.side === you ? '对方' : '你'}打出【${card?.name ?? `战术牌${pending.zid}`}】，等待反制响应…` : '等待反制响应…'))
      return
    }
    // 指挥阶段：提示并入常驻操作栏，避免重复行；此处仅在对局结束/反制/lobby 时出现
    this.banner.hidden = true
  }

  private statusText(): string {
    if (this.view.phase === 'finished') return '对局已结束，可查看战场或返回主菜单。'
    if (this.view.phase === 'reaction') return this.idx.pass || this.idx.counters.size ? '选择反制牌，或放弃反制。' : '对方正在决定是否反制…'
    if (this.view.phase !== 'command' || this.view.active !== this.view.you) return '对方正在指挥，你可查看战报与手牌。'
    const sel = this.sel
    if (sel?.kind === 'unit') {
      const piece = clampPiece(this.view.pieces, sel.id)
      const unit = piece ? this.pieceUnit(piece) : undefined
      const moves = this.idx.moves.get(sel.id)
      const attacks = this.idx.attacks.get(sel.id)
      if (!moves?.size && !attacks?.size) return `已选择【${unit?.name ?? '单位'}】，本回合暂无可用行动。`
      return `已选择【${unit?.name ?? '单位'}】：点绿色格移动，点红色目标攻击。`
    }
    if (sel?.kind === 'deploy') {
      const unit = this.unit(sel.uid)
      const count = this.idx.deploys.get(sel.uid)?.size ?? 0
      return `准备部署【${unit?.name ?? '单位'}】，点击 ${count} 个高亮格之一放置。`
    }
    if (sel?.kind === 'hand') {
      const card = this.card(sel.zid)
      const targets = this.idx.playTargets.get(sel.zid)
      if (targets?.size) return `已选择战术牌【${card?.name ?? ''}】，点击高亮单位选择目标。`
      return `已选择战术牌【${card?.name ?? ''}】，在右侧属性面板确认打出。`
    }
    return this.view.legal.length ? '选择部署单位、你的单位或手牌开始行动。' : '当前没有可执行的行动，可结束回合。'
  }

  /** 常驻操作栏：结束回合 / 放弃反制 / 投降 —— 始终可见且可点击。 */
  private renderActions() {
    this.actionBar.replaceChildren()
    const mine = this.view.active === this.view.you && this.view.phase === 'command'
    const reaction = this.view.phase === 'reaction'

    const status = node('div', 'bf-action-status')
    status.append(node('span', 'bf-action-name', mine ? '指挥阶段' : reaction ? '反制窗口' : this.view.phase === 'finished' ? '对局结束' : '等待对手'))
    status.append(node('span', 'bf-action-hint', this.statusText()))
    this.actionBar.append(status)

    const buttons = node('div', 'bf-action-buttons')
    if (reaction) {
      for (const counter of this.idx.counters.values()) {
        const card = this.card(counter.zid)
        const chip = btn('', () => this.sendLegal(counter), 'bf-counter-chip')
        chip.append(img(artOf(card?.art, 'card', counter.zid), 'bf-counter-img'))
        const body = node('span', 'bf-counter-body')
        body.append(node('strong', '', card?.name ?? `战术牌${counter.zid}`), node('span', 'bf-meta', `反制 · ${this.costLabel(counter.cost)}`))
        chip.append(body)
        buttons.append(chip)
      }
      const pass = this.idx.passLegal
      if (pass) buttons.append(btn('放弃反制', () => this.sendLegal(pass), 'bf-btn bf-pass'))
    }
    if (this.view.phase !== 'finished') {
      buttons.append(btn('投降', () => this.confirmResign(), 'bf-btn bf-ghost bf-resign'))
    }
    const endLegal = this.idx.endLegal
    if (mine && endLegal) {
      const end = btn('结束回合', () => this.sendLegal(endLegal), 'bf-btn bf-primary bf-end')
      end.dataset.action = 'end'
      buttons.append(end)
    } else if (mine) {
      // 兜底：legal 未显式给出 end 时也允许结束
      const end = btn('结束回合', () => void this.act({ type: 'end' }), 'bf-btn bf-primary bf-end')
      end.dataset.action = 'end'
      buttons.append(end)
    }
    this.actionBar.append(buttons)
  }

  private renderReaction() {
    this.reaction.replaceChildren()
    this.reaction.hidden = true
    // 反制选项统一放在常驻操作栏；这里只在“等待对方反制”时给出提示条。
    if (this.view.phase !== 'reaction') return
    if (this.idx.pass || this.idx.counters.size) return
    this.reaction.hidden = false
    this.reaction.append(node('span', 'bf-reaction-text', '等待对方选择是否反制…'))
  }

  /** 底部标签（仅窄屏显示）：我的手牌 / 战报 / 属性。 */
  private renderTabs() {
    this.tabs.replaceChildren()
    const current = this.frame.dataset.dock ?? ''
    const items: Array<[string, string]> = [
      ['mine', '手牌/部署'],
      ['log', '战报'],
      ['info', '属性'],
    ]
    for (const [key, label] of items) {
      const tab = btn(label, () => this.toggleDock(key), `bf-tab${current === key ? ' bf-tab-on' : ''}`)
      tab.dataset.tab = key
      this.tabs.append(tab)
    }
    this.frame.classList.toggle('bf-dock-open', !!current)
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
      btn('查看战场', () => { this.resultDismissed = true; this.overlay.hidden = true }, 'bf-btn bf-ghost'),
      btn('返回主菜单', () => this.ctx.exit(), 'bf-btn bf-primary'),
    )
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
    this.render()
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
