import './battle.css'
import { BattleEvents, factionName, type ReportObject } from './events'
import { emblem } from './art'
import { matrixRows } from './matrix'
import spec from '../warflag/block-spec.json'
import type {
  Action, BattleContext, CardDef, CountryDef, Death, Hook, Legal, Piece, Player, ReportRef, Side, Terrain, UnitDef, View,
} from './types'

/* ------------------------------------------------------------------ *
 * 文案表
 * ------------------------------------------------------------------ */

const BRANCH: Record<UnitDef['branch'], string> = { land: '陆军', sea: '海军', air: '空军' }
const MODE: Record<UnitDef['mode'], string> = { normal: '常规单位', tower: '防空塔', bomber: '轰炸机', transport: '运输舰' }
const DEATH: Record<Death, string> = { kill: '击杀', remove: '消灭', destroy: '毁灭' }
const EVENT: Record<Hook['event'], string> = {
  ...spec.events,
  deploy: '部署', move: '移动', auto: '自动攻击', attack: '主动攻击', ram: '移动攻击',
  kill: '被击杀', remove: '被消灭', destroy: '被毁灭', capture: '攻陷', defeat: '战败',
  play: '打出战术牌', turnStart: '回合开始', income: '获得费用', draw: '抽牌', turnEnd: '回合结束',
}
const SCOPE: Record<Hook['scope'], string> = { unit: '单位自身', self: '己方', enemy: '敌方', any: '全场', line: '同战线' }
const PHASE: Record<View['phase'], string> = {
  lobby: '准备室', command: '指挥阶段', reaction: '反制窗口', finished: '对局结束', closed: '房间关闭',
}
const COLS = ['A', 'B', 'C', 'D', 'E']
const BOARD_ROWS = 8
const HOME_ROWS = 2

function hookLabel(hook: Hook): string {
  const timing = hook.event === 'rules' ? '' : hook.when === 'before' ? '前' : '后'
  return `${EVENT[hook.event] ?? hook.event}${timing}`
}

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

const isData = (src: string | undefined): src is string => !!src && /^data:image\/(png|jpeg|webp|svg\+xml);base64,/i.test(src.trim())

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

function rangeRules(unit: UnitDef) {
  const rules = { blast: 0, flak: 0 }
  for (const hook of unit.hooks) {
    if (hook.event !== 'rules' || hook.when !== 'after' || hook.scope !== 'unit') continue
    for (const block of hook.blocks) {
      if (block.op !== 'unitRule' || typeof block.value !== 'number') continue
      if (block.rule === 'blast' || block.rule === 'flak') rules[block.rule] = Math.max(0, block.value)
    }
  }
  return {
    blast: unit.mode === 'bomber' ? rules.blast : 0,
    flak: unit.mode === 'tower' ? Math.min(rules.flak, BOARD_ROWS - 2 * HOME_ROWS) : 0,
  }
}

function rangeMaps(unit: UnitDef, flip: boolean, rules = rangeRules(unit)): HTMLElement {
  const maps = node('div', 'bf-matrices')
  const tower = unit.mode === 'tower'
  const bomber = unit.mode === 'bomber'
  for (const attack of [false, true]) {
    const box = node('div', 'bf-matrix-box')
    const blast = attack && rules.blast > 0
    const heading = blast ? '轰炸范围' : attack ? tower ? '拦截范围' : '攻击范围' : '移动范围与费用'
    const caption = node('span', 'bf-meta', heading)
    box.append(caption)
    maps.append(box)
    let rows = matrixRows(attack ? unit.attack : unit.movement)
    if (blast) {
      const diameter = 2 * rules.blast + 1
      rows = Array.from({ length: Math.min(BOARD_ROWS, diameter) }, () => Array<string>(Math.min(COLS.length, diameter)).fill('f'))
    }
    if (tower && attack) {
      rows = Array.from({ length: rules.flak + 1 + HOME_ROWS }, (_, i) => ['x', i === rules.flak ? 'o' : 'f', 'x'])
    }
    const global = !attack && rows.length === 1 && rows[0].length === 1 && /^\d+$/.test(rows[0][0])
    if (global) {
      caption.textContent = `全图${bomber ? '往返' : '移动'} · ${Number(rows[0][0])}费`
      rows = Array.from({ length: BOARD_ROWS }, () => Array<string>(COLS.length).fill('all'))
    }
    const cells = rows.flat()
    const width = rows[0]?.length ?? 0
    const origin = global ? -1 : cells.includes('o') ? cells.indexOf('o') : Math.floor(cells.length / 2)
    const ram = attack && !tower && unit.mode !== 'transport' && (unit.machine || cells[origin] === 'f')
    if ((!attack && !unit.moves) || (!ram && !cells.some((t, i) => i !== origin && t !== 'x'))) {
      box.append(node('span','bf-range-empty', attack ? '不可攻击' : '不可移动'))
      continue
    }
    const grid = node('div', `bf-matrix bf-matrix-${attack ? 'attack' : 'move'}`)
    grid.style.setProperty('--cols', String(width || 1))
    grid.style.setProperty('--rows', String(rows.length || 1))
    if (ram && !cells.length) cells.push('o')
    const tiles = cells.map((token, i) => {
      if (i === origin && !blast) return node('i', ram ? 'bf-mx-hit bf-mx-ram' : 'bf-mx-origin', ram ? '撞' : '◎')
      if (token === 'x') return node('i', 'bf-mx-off')
      if (token === 'f') return node('i', 'bf-mx-hit', '✕')
      if (global) return node('i', 'bf-mx-step')
      const value = String(Number(token))
      const tile = node('i', 'bf-mx-step')
      if (value.length > 2) {
        // Let touch users read dense custom prices at the caption's full size.
        const price = btn(value, () => { caption.textContent = `移动费用 · ${value}` }, 'bf-mx-long')
        price.setAttribute('aria-label', `移动费用 ${value}`)
        tile.append(price)
      } else tile.textContent = value
      tile.title = `${value}费`
      return tile
    })
    grid.append(...(flip ? tiles.reverse() : tiles))
    box.append(grid)
  }
  return maps
}

/* ------------------------------------------------------------------ *
 * 主组件
 * ------------------------------------------------------------------ */

interface Index {
  decisions: Map<number, Extract<Legal, { type: 'decide' }>>
  skills: Map<number, Extract<Legal, { type: 'skill' }>>
  discards: Map<number, Extract<Legal, { type: 'discard' }>>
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
  private flights = new Map<number, HTMLElement>()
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
  private decision = node('section', 'bf-decision')
  private choicePage = 0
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
    const exit = btn('退出', () => initial.spectator ? ctx.exit() : this.confirmExit(), 'bf-btn bf-ghost')
    const report = node('aside', 'bf-report')
    const reportButton = btn('战报', () => this.frame.classList.toggle('bf-report-open'), 'bf-btn bf-mobile')
    const room = btn('席位', () => this.showRecovery(), 'bf-btn bf-ghost')
    room.hidden = !!initial.spectator
    head.append(exit, this.headMeta, room, reportButton)
    const intel = node('aside', 'bf-intel')
    this.info = node('section', 'bf-panel-info')
    const deckArea = node('div', 'bf-deck-area')
    deckArea.append(this.deck, this.info)
    intel.append(this.foeHand, deckArea)
    const boardArea = node('section', 'bf-boardarea')
    this.seatFoe = btn('', () => this.showStatus(this.foeSide), 'bf-seat bf-seat-foe')
    this.seatMine = btn('', () => this.showStatus(this.view.you), 'bf-seat bf-seat-me')
    this.stripsFoe = node('div', 'bf-strips bf-strips-foe')
    this.stripsMine = node('div', 'bf-strips bf-strips-mine')
    this.boardWrap = node('div', 'bf-boardwrap')
    boardArea.append(this.seatFoe, this.stripsFoe, this.boardWrap, this.stripsMine, this.seatMine)
    this.actionBar = node('div', 'bf-actionbar')
    this.actionBar.setAttribute('aria-live', 'polite')
    this.handTray = node('div', 'bf-tray bf-hand')
    this.deployTray = node('div', 'bf-tray bf-deploy')
    this.decision.setAttribute('aria-labelledby', 'bf-decision-title')
    this.reserves.append(this.decision, this.tabs, this.handTray, this.deployTray)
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
    this.events = new BattleEvents(report, ctx.pack, initial, ref => this.reportObject(ref),
      (target, ref) => this.previewReport(target, ref), ctx.started)
    this.onKey = (event) => {
      if (event.key === 'Escape' && !this.dialogs.size && !this.events.inspecting) { this.sel = null; this.closeDock(); this.render() }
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
      } else if (this.view.decision && !this.view.spectator) this.renderDecision()
    })
    this.ro.observe(this.reserves)
    this.ro.observe(this.frame)
    this.render()
    this.promptCounter()
  }

  private static blankIndex(): Index {
    return {
      decisions: new Map(), skills: new Map(), discards: new Map(),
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
  private cardPrice(card: CardDef): number { return this.view.prices?.[card.zid] ?? card.cost }
  private deployPrice(unit: UnitDef): number {
    const deploys = this.idx.deploys.get(unit.uid)
    return deploys?.size ? Math.min(...[...deploys.values()].map(l => l.cost)) : unit.cost
  }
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
    return this.view.players[zone as Side]?.lines?.[x] ?? country?.lines[x] ?? fallback[x] ?? 'land'
  }

  private lostSet(side: Side): Set<number> {
    return new Set(this.view.players[side]?.lost ?? [])
  }

  private index(): Index {
    const index = Battle.blankIndex()
    for (const legal of this.view.legal) {
      if (legal.type === 'decide') index.decisions.set(legal.index, legal)
      else if (legal.type === 'skill') index.skills.set(legal.id, legal)
      else if (legal.type === 'discard') index.discards.set(legal.zid, legal)
      else if (legal.type === 'move') {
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
    // A decision can start or chain into another without changing turn or phase.
    const newDecision = view.decision?.side !== this.view.decision?.side || (view.decision && view.rev !== this.view.rev)
    const newReaction = view.pending?.side !== this.view.pending?.side || view.pending?.depth !== this.view.pending?.depth
    if (view.turn !== this.view.turn || view.phase !== this.view.phase || newDecision || newReaction) {
      this.sel = null
      this.closeDock()
      this.decision.replaceChildren()
      for (const dialog of this.dialogs) dialog.close()
      this.page = 0
      this.choicePage = 0
      this.tab = view.phase === 'reaction' || view.active !== view.you ? 'hand' : 'units'
    }
    const previous = this.view
    this.view = view
    this.events.update(view)
    const sel = this.sel
    if (sel?.kind === 'unit' && !clampPiece(view.pieces, sel.id)) this.sel = null
    if (sel?.kind === 'hand' && !view.hand.includes(sel.zid)) this.sel = null
    this.render()
    if (newReaction) this.promptCounter()
    this.animateMoves(previous)
    if (!this.floating.hidden) this.floatDetails()
  }

  // Keep the overlay outside the rebuilt cells: send() and polling can both
  // cause a render before the animation has reached its destination.
  private animateMoves(previous: View) {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const last = this.view.lastMove
    const waypoint = last && last.seq !== previous.lastMove?.seq ? last : null
    const area = this.boardWrap.parentElement!
    const rect = (pos: number) => area.querySelector(`[data-pos="${pos}"]`)?.getBoundingClientRect()
    for (const before of previous.pieces) {
      const after = clampPiece(this.view.pieces, before.id)
      const target = waypoint?.id === before.id ? waypoint.pos : after?.pos
      if (target === undefined || target === before.pos || (before.carrier !== null && after?.carrier != null)) continue
      const from = rect(before.pos), to = rect(target)
      if (!from || !to) continue
      const bounds = area.getBoundingClientRect()
      const dx = to.left - from.left + (to.width - from.width) / 2
      const dy = to.top - from.top + (to.height - from.height) / 2
      const ghost = this.pieceChip(before, 'bf-flight')
      ghost.classList.remove('bf-in-transit')
      ghost.removeAttribute('data-piece')
      ghost.setAttribute('aria-hidden', 'true')
      Object.assign(ghost.style, {
        left: `${from.left - bounds.left + 3}px`, top: `${from.top - bounds.top + 3}px`,
        width: `${from.width - 6}px`, height: `${from.height - 6}px`,
      })
      this.flights.get(before.id)?.remove()
      this.flights.set(before.id, ghost)
      area.append(ghost)
      const chip = () => area.querySelector(`[data-piece="${before.id}"]`)
      chip()?.classList.add('bf-in-transit')
      const home = { transform: 'translate(0,0)' }
      const away = { transform: `translate(${dx}px,${dy}px) scale(${(to.width - 6)/(from.width - 6)},${(to.height - 6)/(from.height - 6)})` }
      const returns = after?.pos === before.pos
      const frames: Keyframe[] = returns ? [home, away, home] : [home, away]
      if (!after || after.carrier !== null) frames.push({ transform: `${away.transform} scale(.35)`, opacity: 0 })
      const duration = Math.min(450, 200 + Math.hypot(dx, dy) * .55) * (returns ? 1.8 : 1)
      const motion = ghost.animate(frames, { duration, easing: 'ease-in-out' })
      motion.onfinish = motion.oncancel = () => {
        ghost.remove()
        if (this.flights.get(before.id) !== ghost) return
        this.flights.delete(before.id)
        chip()?.classList.remove('bf-in-transit')
      }
    }
  }

  destroy() {
    for (const ghost of this.flights.values()) ghost.getAnimations().forEach(motion => motion.cancel())
    this.flights.clear()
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

  private promptCounter() {
    const { pending, pieces } = this.view
    const pass = this.idx.passLegal
    if (!pass || !pending) return
    const original = this.card(pending.original ?? pending.zid)
    const target = pending.target === undefined ? undefined : clampPiece(pieces, pending.target)
    const depth = pending.depth ?? 0
    const dialog = this.openDialog(depth ? '是否反制对方的反制牌？' : '是否反制？', body => {
      body.append(node('h3', '', `对方打出「${this.card(pending.zid)?.name}」`))
      if (depth) body.append(node('p', 'bf-meta', `已反制 ${depth} 次 · 原战术「${original?.name}」`))
      if (original?.description) body.append(node('p', 'bf-desc', original.description))
      if (target) body.append(node('p', 'bf-meta', `目标：${this.pieceUnit(target)?.name} #${target.id}`))
      body.append(node('p', 'bf-effect', `若放弃反制，「${original?.name}」${depth % 2 ? '将被抵消' : '将进入结算'}。`))
      for (const legal of this.idx.counters.values()) {
        body.append(btn(`打出「${this.card(legal.zid)?.name}」（${this.costLabel(legal.cost)}）`,
          () => this.sendLegal(legal), 'bf-btn bf-primary'))
      }
      body.append(btn('放弃反制', () => this.sendLegal(pass), 'bf-btn bf-ghost'))
    })
    dialog.classList.add('bf-reaction')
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
    const { decision, active, you, phase } = this.view
    const acting = (decision?.side ?? active) === you
    const whose = this.view.spectator ? '观战中' : decision ? (acting ? '请你选择' : '对方选择中')
      : phase === 'command' ? (acting ? '你的回合' : '对方回合') : PHASE[phase]
    this.headMeta.append(
      node('span', 'bf-chip bf-chip-turn', `第 ${this.view.turn} 回合`),
      node('span', `bf-chip${acting ? ' bf-chip-live' : ''}`, whose),
    )
    const count = this.foe?.handCount ?? 0
    const fan = node('div', 'bf-fan')
    for (let i = 0; i < Math.min(count, 6); i++) fan.append(this.opponentBack())
    this.foeHand.replaceChildren(node('div', 'bf-sector', `${factionName(this.view, this.foeSide)}手牌  /  ${count}`), fan)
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

    const status = player?.status?.length ?? 0
    seat.title = `查看${factionName(this.view, side)}状态`
    seat.setAttribute('aria-haspopup', 'dialog')
    const head = node('span', 'bf-seat-head')

    const portrait = node('span', 'bf-portrait')
    portrait.append(img(artOf(country?.icon, 'flag', country?.cid ?? side), 'bf-portrait-img'))
    const vitals = node('span', 'bf-vitals')
    const nameRow = node('span', 'bf-name-row')
    nameRow.append(node('strong', 'bf-name', player?.name || (isMe ? '你' : '对手')))
    if (this.view.online[side]) nameRow.append(node('span', 'bf-online', '在线'))
    else nameRow.append(node('span', 'bf-online bf-offline', '离线'))
    const active = this.view.phase === 'reaction' ? this.view.pending?.side === side
      : this.view.phase === 'command' && (this.view.decision?.side ?? this.view.active) === side
    seat.classList.toggle('bf-seat-active', active)
    if (active) {
      nameRow.append(node('span', 'bf-active-tag', '行动中'))
    }
    nameRow.append(node('span', `bf-status-link${status ? ' bf-has-status' : ''}`, status ? `状态 ${status}` : '状态 ›'))
    vitals.append(nameRow, node('span', 'bf-country', country?.name || '未选择国家'))

    const fee = node('span', 'bf-fee')
    fee.append(node('span', 'bf-fee-num', String(player?.fee ?? 0)), node('span', 'bf-fee-cap', '费用'))
    if ((player?.free ?? 0) > 0) fee.append(node('span', 'bf-free', `免费×${player?.free}`))

    const lost = this.lostSet(side)
    const pips = node('span', 'bf-pips')
    pips.title = '被攻陷战线'
    for (let i = 0; i < 4; i += 1) {
      const pip = node('i', `bf-pip${i < lost.size ? ' bf-pip-hit' : ''}`)
      pips.append(pip)
    }
    const lostWrap = node('span', 'bf-lostcount')
    lostWrap.append(node('span', 'bf-meta', '战败度'), pips)

    const right = node('span', 'bf-seat-right')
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

  private showStatus(side: Side) {
    const player = this.view.players[side]
    if (!player) return
    this.openDialog(`${factionName(this.view, side)}状态 · ${player.name}`,
      body => body.append(this.statusPanel(side, player)))
  }

  private statusPanel(side: Side, player: Player) {
    const country = this.countryOf(side)
    const body = node('div', 'bf-info')
    const banner = node('div', 'bf-info-banner')
    banner.append(img(artOf(country?.icon, 'flag', country?.cid ?? side), 'bf-info-img'), node('h3', '', country?.name))
    const stats = node('div', 'bf-stats')
    stats.append(this.stat('当前费用', String(player.fee)), this.stat('免费部署', `${player.free} 次`))
    const lines = node('div', 'bf-flags')
    for (let i = 0; i < COLS.length; ++i) {
      const x = this.view.you === 0 ? i : 4 - i
      const terrain = this.terrainFor(x, side) === 'sea' ? '海' : '陆'
      const lost = player.lost.includes(x)
      lines.append(node('span', `bf-tag${lost ? ' bf-tag-foe' : ''}`, `${COLS[x]} · ${terrain}${lost ? ' 已陷落' : ''}`))
    }
    body.append(banner, stats, lines, node('h3', '', '当前效果'))
    if (player.status?.length) {
      for (const effect of player.status) body.append(node('p', 'bf-effect', effect))
    } else body.append(node('p', 'bf-hint', '暂无额外效果'))
    if (country?.description) body.append(node('h3', '', '国家特性'), node('p', 'bf-desc', country.description))
    return body
  }

  private reportObject(ref: Exclude<ReportRef, { zid: number }>): ReportObject | undefined {
    const faction = factionName(this.view, ref.side)
    if ('uid' in ref) {
      const unit = this.unit(ref.uid)
      if (!unit) return
      return {
        name: `${faction} · ${unit.name}${ref.id == null ? '' : ` #${ref.id}`}`, short: unit.name,
        art: artOf(unit.icon, branchEmblem(unit), unit.uid),
        panel: () => {
          const piece = this.view.pieces.find(p => p.id === ref.id && p.uid === ref.uid && p.side === ref.side)
          return this.unitPanel(unit, piece, ref)
        },
      }
    }
    const player = this.view.players[ref.side], country = this.countryOf(ref.side)
    if (!player) return
    return {
      name: `${faction} · ${player.name}`, short: player.name, art: artOf(country?.icon, 'flag', country?.cid ?? ref.side),
      panel: () => this.statusPanel(ref.side, player),
    }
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
      if (!this.piecesAt(pos).length && !this.selectedDeployAt(pos)) continue
      const box = node('div', 'bf-towerslot')
      box.style.gridColumn = String(column + 1)
      this.fillSlot(box, pos, 'tower')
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
    if (this.sel?.kind === 'unit') {
      if (this.idx.moves.get(this.sel.id)?.has(pos)) host.classList.add('bf-slot-deploy')
      const attacks = this.idx.attacks.get(this.sel.id)
      if (pieces.some(p => attacks?.has(p.id))) host.classList.add('bf-can-hit')
    }
    host.classList.toggle('bf-slot-filled', pieces.length > 0)
    if (pieces.length) {
      for (const piece of pieces) host.append(this.pieceChip(piece, 'bf-chip-slot'))
    } else if (kind === 'air') {
      host.append(img(emblem(kind, 0), 'bf-slot-ghost'))
    } else {
      host.append(node('span', 'bf-tower-add', '+'))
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
    if (this.flights.has(piece.id)) chip.classList.add('bf-in-transit')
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
    const limit = piece.moveLimit ?? unit?.moves ?? 0
    if (piece.resting) chip.append(node('i', 'bf-dot bf-dot-rest', '休'))
    else if (limit > 0 && piece.moved >= limit) chip.append(node('i', 'bf-dot bf-dot-dim', '动'))
    if (piece.attacked) chip.append(node('i', 'bf-dot bf-dot-att', '攻'))
    if (piece.hiddenUntil >= this.view.turn) chip.append(node('i', 'bf-dot bf-dot-hide', '隐'))
    if (this.sel?.kind === 'unit' && this.sel.id === piece.id) chip.classList.add('bf-piece-sel')
    if (unit?.mode === 'tower') chip.classList.add('bf-piece-tower')
    return chip
  }

  private dropAt(pos: number) {
    const index = this.view.decision?.dropCells?.indexOf(pos) ?? -1
    return this.idx.decisions.get(index)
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
        if (this.dropAt(pos)) {
          cell.classList.add('bf-can-cast')
          cell.append(node('span', 'bf-cost bf-cost-deploy', '空降'))
          labelParts.push('可空降')
        }
        if (zone < 0) labelParts.push('前线')
        else labelParts.push(factionName(this.view, zone as Side), terrain === 'sea' ? '海域' : '陆地')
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

  private previewReport(target: HTMLElement, ref: ReportRef) {
    // Inspect a historical object without changing the pending board order.
    const show = () => {
      if (this.compact.matches) return
      const card = 'zid' in ref ? this.card(ref.zid) : undefined
      const unit = 'uid' in ref ? this.unit(ref.uid) : undefined
      const country = 'side' in ref ? this.countryOf(ref.side) : undefined
      const item = card ?? unit ?? country
      if (!item) return
      const label = card ? `战术牌 · 基础 ${card.cost} 费` : unit ? `${BRANCH[unit.branch]} · ${MODE[unit.mode]}` : '国家特性'
      this.deck.hidden = true
      this.info.hidden = false
      this.info.replaceChildren(node('div', 'bf-sector', label), node('strong', '', item.name))
      if (unit && 'uid' in ref) this.info.append(rangeMaps(unit, ref.side !== this.view.you))
      this.info.append(node('p', '', item.description || '点击图标查看详细属性'))
    }
    target.onpointerenter = e => { if (e.pointerType === 'mouse') show() }
    target.onfocus = show
    target.onpointerleave = target.onblur = () => this.renderInfo()
  }

  private preview(el: HTMLElement, choice: Sel) {
    el.onpointerenter = e => {
      if (e.pointerType !== 'mouse') return
      this.hover = choice
      this.renderInfo()
    }
    el.onpointerleave = () => { this.hover = null; this.renderInfo() }
  }

  // Replace orders, not the board, so positions, status, exit and resign stay accessible.
  private renderDecision() {
    const { decision, you } = this.view
    if (!decision) return
    const { title, side, options } = decision
    const mine = side === you
    const first = !this.decision.childElementCount
    const focus = this.decision.contains(document.activeElement) ? document.activeElement?.getAttribute('data-key') : null
    const head = node('header', 'bf-choice-head')
    const heading = node('h2', '', decision.dropCells ? '点击地图高亮格空降' : title)
    heading.id = 'bf-decision-title'
    heading.tabIndex = -1
    heading.dataset.key = 'heading'
    head.append(heading)
    const list = node('div', 'bf-options')
    this.decision.replaceChildren(head, list)
    if (!mine) {
      list.append(node('p', 'bf-waiting', '等待对方选择…'))
      return
    }
    const nav = node('div', 'bf-choice-nav')
    const turn = (by: number) => { this.choicePage += by; this.renderDecision() }
    const prev = btn('‹', () => turn(-1), 'bf-page'), next = btn('›', () => turn(1), 'bf-page')
    prev.dataset.key = 'prev'; next.dataset.key = 'next'
    prev.setAttribute('aria-label', '上一页选项'); next.setAttribute('aria-label', '下一页选项')
    const count = node('small')
    count.setAttribute('aria-live', 'polite')
    nav.append(prev, count, next)
    head.append(nav)

    // Compact coordinates (e.g. all 40 air-drop cells) fit five across on phones.
    const compact = options.every(label => label.length <= 3)
    const columns = Math.max(1, Math.min(compact ? 5 : 3, Math.floor(list.clientWidth / (compact ? 54 : 145)), options.length))
    const capacity = columns * Math.max(1, Math.floor((list.clientHeight + 5) / 48))
    const pages = Math.max(1, Math.ceil(options.length / capacity))
    this.choicePage = (this.choicePage + pages) % pages
    nav.hidden = pages === 1
    count.textContent = `${this.choicePage + 1}/${pages}`
    list.style.setProperty('--cols', String(columns))
    const start = this.choicePage * capacity
    options.slice(start, start + capacity).forEach((label, offset) => {
      const index = start + offset
      const legal = this.idx.decisions.get(index)
      const option = btn(label, () => { if (legal) this.sendLegal(legal) }, 'bf-option')
      option.disabled = !legal
      option.dataset.key = String(index)
      option.title = label
      list.append(option)
    })
    if (first || focus) {
      const target = focus ? this.decision.querySelector<HTMLElement>(`[data-key="${focus}"]`) : null
      const nextFocus = target && target.offsetWidth ? target : heading
      nextFocus.focus({ preventScroll: true })
    }
  }

  private renderTools() {
    if (this.view.spectator) {
      this.decision.hidden = this.deployTray.hidden = true
      this.tabs.replaceChildren(node('span', 'bf-tab', `房主手牌 ${this.me?.handCount ?? 0}`),
        node('span', 'bf-tab', `客方手牌 ${this.foe?.handCount ?? 0}`))
      const { decision, pending, active, phase } = this.view
      const status = phase === 'finished' ? '等待房主开启下一局'
        : decision ? `${factionName(this.view, decision.side)}选择中`
        : pending ? `等待反制 · ${this.card(pending.zid)?.name}` : `${factionName(this.view, active)}回合`
      this.handTray.replaceChildren(node('span', 'bf-empty', status))
      return
    }
    this.decision.hidden = !this.view.decision
    this.tabs.hidden = !!this.view.decision
    if (this.view.decision) {
      this.handTray.hidden = this.deployTray.hidden = true
      this.renderDecision()
      return
    }
    this.decision.replaceChildren()
    const hand = this.tab === 'hand'
    const tray = hand ? this.handTray : this.deployTray
    this.handTray.hidden = !hand
    this.deployTray.hidden = hand
    const counts = new Map<number, number>()
    if (hand) for (const zid of this.view.hand) counts.set(zid, (counts.get(zid) ?? 0) + 1)
    const ids = hand ? [...counts.keys()] : [...this.idx.deploys.keys()]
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
        if (!this.idx.playAny.has(id) && !this.idx.playTargets.has(id) && !this.idx.counters.has(id) && !this.idx.discards.has(id)) chip.classList.add('bf-inactive')
        chip.append(img(artOf(card.art, 'card', id), 'bf-card-img'))
        const count = counts.get(id)!
        if (count > 1) chip.append(node('span', 'bf-card-count', `×${count}`))
      } else if (unit) {
        chip.dataset.uid = String(id)
        chip.append(img(artOf(unit.icon, branchEmblem(unit), id), 'bf-unitcard-img'))
      }
      const cost = card ? this.cardPrice(card) : unit ? this.deployPrice(unit) : 0
      const name = card?.name ?? unit?.name ?? String(id)
      chip.append(node('strong', '', name), node('span', 'bf-price', this.costLabel(cost)))
      chip.title = name
      tray.append(chip)
    }
  }

  private details(choice: Sel) {
    if (choice?.kind === 'unit') {
      const piece = clampPiece(this.view.pieces, choice.id)
      const unit = piece && this.pieceUnit(piece)
      if (unit) return this.unitPanel(unit, piece)
    }
    if (choice?.kind === 'deploy') {
      const unit = this.unit(choice.uid)
      if (unit) return this.unitPanel(unit)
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
    const movement = piece?.resting ? '休养中' : `移动 ${piece?.moveLimit ?? unit?.moves} 次`
    const line = unit ? `${BRANCH[unit.branch]}  /  ${MODE[unit.mode]}  ·  ${movement}` : card?.counter ? '反制战术' : '战术指令'
    const price = card ? this.cardPrice(card) : piece && unit ? unit.cost : unit ? this.deployPrice(unit) : 0
    this.info.append(node('div', 'bf-sector', line), node('strong', '', `${title}  ·  ${this.costLabel(price)}`))
    if (unit) this.info.append(rangeMaps(unit, !!piece && piece.side !== this.view.you))
    this.info.append(node('p', '', unit?.description || card?.description || '选择后点击「属性」查看详情'))
  }

  private legendPanel(): HTMLElement {
    const wrap = node('div', 'bf-legend')
    wrap.append(node('p', 'bf-hint', this.view.spectator ? '房主在下方，客方在上方。点击棋子、玩家或战报查看详情。' : '未选中目标。点击棋盘上的单位或手牌查看详情；点击高亮格执行移动 / 部署 / 攻击。'))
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

  private unitPanel(unit: UnitDef, piece?: Piece, report?: Extract<ReportRef, { uid: number }>): HTMLElement {
    const wrap = node('div', 'bf-info')
    const banner = node('div', 'bf-info-banner')
    banner.append(img(artOf(unit.icon, branchEmblem(unit), unit.uid), 'bf-info-img'))
    const title = node('div', 'bf-info-title')
    const flip = (piece?.side ?? report?.side ?? this.view.you) !== this.view.you
    const position = piece ? `${factionName(this.view, piece.side)} · ${report ? '当前 ' : ''}${this.posLabel(piece.pos)}`
      : !report ? '待部署' : report.id == null ? '单位档案' : '已离场'
    title.append(node('h3', '', unit.name), node('span', 'bf-meta', `${position} · ${BRANCH[unit.branch]} · ${MODE[unit.mode]}`))
    banner.append(title)
    wrap.append(banner)

    const tower = unit.mode === 'tower', ship = unit.mode === 'transport'
    const names = (ids: number[]) => ids.map(id => this.unit(id)?.name ?? `单位${id}`).join(' / ')
    const cargo = piece ? this.view.pieces.filter(p => p.carrier === piece.id) : []
    const limit = piece?.moveLimit ?? unit.moves
    const stats = node('div', 'bf-stats')
    stats.append(
      this.stat(report ? '基础部署费' : '部署费用', this.costLabel(piece || report ? unit.cost : this.deployPrice(unit))),
      this.stat(piece ? '本回合移动' : '每回合移动', `${limit} 次`),
      this.stat(ship ? '载员容量' : '攻击类型', ship ? `${piece ? `${cargo.length} / ` : ''}${unit.capacity}` : tower ? '自动毁灭' : DEATH[unit.damage]),
      this.stat(ship ? '可搭载' : '可攻击单位', ship ? names(unit.cargo) || '常规陆军' : tower ? '敌方空军' : names(unit.targets) || '任意敌方'),
    )
    wrap.append(stats)

    const flags = node('div', 'bf-flags')
    if (unit.country != null) flags.append(node('span', 'bf-tag bf-tag-gold', `${this.countries.get(unit.country)?.name ?? '国家'}专属`))
    if (unit.cross) flags.append(node('span', 'bf-tag', '跨战线'))
    if (unit.machine) flags.append(node('span', 'bf-tag', '机械单位'))
    if (unit.capture) flags.append(node('span', 'bf-tag bf-tag-gold', '可攻陷'))
    if (piece) {
      const movesLeft = piece.resting || (piece.moveLimit == null && piece.attacked) ? 0 : Math.max(0, limit - piece.moved)
      if (piece.resting) flags.append(node('span', 'bf-tag bf-tag-foe', '休养中，不能移动'))
      flags.append(node('span', `bf-tag${movesLeft ? '' : ' bf-tag-dim'}`, `剩余移动 ${movesLeft} 次`))
      if (piece.attacked) flags.append(node('span', 'bf-tag', '已主动攻击'))
      if (piece.moved) flags.append(node('span', 'bf-tag', `已移动 ${piece.moved} 次`))
      if (piece.hiddenUntil >= this.view.turn) flags.append(node('span', 'bf-tag bf-tag-gold', `隐匿至第 ${piece.hiddenUntil} 回合`))
      if (piece.carrier !== null) flags.append(node('span', 'bf-tag', '乘载中'))
    }
    if (flags.childNodes.length) wrap.append(flags)
    const rules = rangeRules(unit)
    const maps = rangeMaps(unit, flip, rules)
    wrap.append(maps)
    const legend = tower ? `自动拦截进入同列本方两格${rules.flak ? `及前方 ${rules.flak} 格` : ''}的敌机。`
      : rules.blast ? `选择任意格为中心，毁灭半径 ${rules.blast} 格的方形范围内的敌我单位。`
      : unit.mode === 'bomber' ? '飞往敌军所在格进行移动攻击，往返只付一次费用。'
      : `◎ 自身 · 数字为移动费用（0 免费）${ship ? '' : ' · ✕ 攻击格'}${maps.querySelector('.bf-mx-ram') ? ' · 撞 移动攻击' : ''}`
    wrap.append(node('p', 'bf-hint', `${flip ? '↓' : '↑'} ${factionName(this.view, flip ? this.foeSide : this.view.you)}朝向　${legend}`))
    if (!piece && !report) {
      const hint = tower ? '点己方陆地战线与前线交界处的「+」部署。'
        : unit.branch === 'air' ? '点击己方机场的高亮格部署。'
          : '点击高亮格部署。「前推」会向前推友军；「登舰」表示部署到运输舰内。'
      wrap.append(node('p', 'bf-hint', hint))
    }
    if (unit.branch === 'air' && unit.mode === 'normal') wrap.append(node('p','bf-hint','从机场起飞可免费降落在本方战线或前线的空格。'))
    if (cargo.length) {
      const box = node('div', 'bf-cargo-box')
      box.append(node('span', 'bf-meta', '搭载单位'))
      for (const item of cargo) {
        const row = report ? node('div', 'bf-cargo-item') : btn('', () => this.selectPiece(item), 'bf-btn bf-cargo-item')
        const cunit = this.pieceUnit(item)
        row.append(img(artOf(cunit?.icon, cunit ? branchEmblem(cunit) : 'flag', item.uid), 'bf-mini'))
        row.append(node('span', '', cunit?.name ?? `单位${item.uid}`))
        box.append(row)
      }
      wrap.append(box)
    }

    if (unit.hooks.length) {
      wrap.append(node('span', 'bf-meta', '单位效果'))
      const hooks = node('div', 'bf-hooks')
      for (const hook of unit.hooks) hooks.append(node('span', 'bf-tag', `${hookLabel(hook)} · ${SCOPE[hook.scope]}`))
      wrap.append(hooks)
    }

    if (unit.description) wrap.append(node('p', 'bf-desc', unit.description))

    // 行动提示
    if (!this.view.spectator && !report && piece && piece.side === this.view.you && this.view.active === this.view.you && this.view.phase === 'command' && !this.view.decision) {
      const moves = this.idx.moves.get(piece.id)
      const attacks = this.idx.attacks.get(piece.id)
      const hint = node('div', 'bf-actions')
      const skill = this.idx.skills.has(piece.id)
      hint.append(node('span', 'bf-hint', moves?.size || attacks?.size || skill
        ? `可移动 ${moves?.size ?? 0} 处 · 可攻击 ${attacks?.size ?? 0} 个目标${skill ? ' · 可免费前进' : ''}`
        : '该单位本回合已无法行动（或不在攻击范围）'))
      wrap.append(hint)
    }
    return wrap
  }

  private cardPanel(zid: number, card: CardDef | undefined): HTMLElement {
    const wrap = node('div', 'bf-info')
    const banner = node('div', 'bf-info-banner')
    banner.append(img(artOf(card?.art, 'card', zid), 'bf-info-img bf-info-img-card'))
    const title = node('div', 'bf-info-title')
    title.append(node('h3', '', card?.name ?? `战术牌${zid}`), node('span', 'bf-meta', card ? this.costLabel(this.cardPrice(card)) : ''))
    banner.append(title)
    wrap.append(banner)
    if (!card) { wrap.append(node('p', 'bf-hint', '未知战术牌。')); return wrap }
    const flags = node('div', 'bf-flags')
    flags.append(node('span', 'bf-tag bf-tag-gold', `手中 ${this.view.hand.filter(id => id === zid).length} 张`),
      node('span', 'bf-tag', card.copies ? `牌堆初始 ${card.copies} 张` : '不入牌堆'))
    if (card.counter) flags.append(node('span', 'bf-tag bf-tag-gold', '可反制'))
    if (card.country !== null) flags.append(node('span', 'bf-tag', `${this.countries.get(card.country)?.name ?? '国家'}专属`))
    flags.append(node('span', 'bf-tag', `目标：${{ none: '无需目标', friend: '己方单位', enemy: '敌方单位', any: '任意单位' }[card.target]}`))
    for (const label of new Set(card.hooks.map(hookLabel))) flags.append(node('span', 'bf-tag', label))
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
    const { phase, active, you, pending, decision } = this.view
    const mine = active === you
    const selected = this.sel
    const zid = selected?.kind === 'hand' ? selected.zid : undefined
    const play = zid === undefined ? undefined : this.idx.playAny.get(zid) ?? this.idx.counters.get(zid)
    const discard = zid === undefined ? undefined : this.idx.discards.get(zid)
    const skill = selected?.kind === 'unit' ? this.idx.skills.get(selected.id) : undefined
    let hint = mine ? '选择单位部署，或切换手牌' : '等待对方行动'
    if (selected?.kind === 'deploy') hint = `部署 ${this.unit(selected.uid)?.name} · 点击高亮格`
    if (selected?.kind === 'unit') hint = skill ? '可免费前进' : '绿色移动 · 红色攻击'
    if (zid !== undefined) hint = this.idx.playTargets.has(zid) ? '点选高亮目标' : play ? '确认打出战术牌' : discard ? '可主动弃置' : '此时无法使用'
    if (phase === 'reaction' && pending) hint = `${this.idx.passLegal ? '选择反制牌' : '等待反制'} · ${this.card(pending.zid)?.name}`
    if (decision) hint = decision.side === you ? `请选择一项 · 共 ${decision.options.length} 项` : '等待对方选择'
    if (phase === 'finished') hint = you === 0 ? '本局结束' : '等待房主开启下一局'
    const buttons = node('div', 'bf-action-buttons')
    buttons.append(btn(selected ? '属性' : '图例', () => this.showInfo(), `bf-btn bf-ghost${selected ? ' bf-inspect' : ''}`))
    if (this.view.spectator) {
      this.actionBar.replaceChildren(node('span', 'bf-action-hint', `观战 · ${this.view.code} · 房主在下方`), buttons)
      return
    }
    if (phase !== 'finished') buttons.append(btn('投降', () => this.confirmResign(), 'bf-btn bf-ghost bf-resign'))
    else if (you === 0 && this.resultDismissed) buttons.append(this.rematchButton())
    if (skill) {
      const advance = btn('免费前进', () => this.sendLegal(skill), 'bf-btn bf-primary bf-skill')
      advance.title = '免费向前移动一格'
      buttons.append(advance)
    }
    if (discard) buttons.append(btn('主动弃置', () => this.sendLegal(discard), 'bf-btn bf-discard'))
    if (play) {
      const price = play.type === 'counter' ? play.cost : this.view.prices?.[play.zid] ?? play.cost
      buttons.append(btn(`${play.type === 'counter' ? '反制' : '打出'}（${this.costLabel(price)}）`, () => this.sendLegal(play), 'bf-btn bf-primary'))
    }
    const pass = this.idx.passLegal
    if (pass) buttons.append(btn('放弃反制', () => this.sendLegal(pass), 'bf-btn bf-pass'))
    if (mine && phase === 'command' && !decision && !play) buttons.append(btn('结束回合', () => this.act({type:'end'}), 'bf-btn bf-primary bf-end'))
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
    else if (this.view.spectator) reason = `${this.view.players[this.view.winner!]?.name} 获胜。`
    else if (won) {
      reason = foeLost >= 4 ? '你攻陷了对方四条战线，战局已定。' : '对方已投降，你赢得了本局。'
    } else {
      reason = myLost >= 4 ? '你的四条战线被攻陷，本局告负。' : '你已投降，本局告负。'
    }
    const card = node('div', `bf-result${won ? ' bf-result-win' : draw ? '' : ' bf-result-loss'}`)
    const crest = node('div', 'bf-result-crest')
    crest.append(img(emblem('flag', won ? 0 : 1), 'bf-result-flag'))
    const title = node('h2', 'bf-result-title', draw || this.view.spectator ? '对局结束' : won ? '胜利' : '战败')
    const sub = node('p', 'bf-result-sub', reason)
    const stats = node('div', 'bf-result-stats')
    stats.append(
      this.stat('回合', String(this.view.turn)),
      this.stat(`${factionName(this.view, you)}陷落`, `${myLost} / 4`),
      this.stat(`${factionName(this.view, this.foeSide)}陷落`, `${foeLost} / 4`),
    )
    const actions = node('div', 'bf-result-actions')
    actions.append(
      btn('查看战场', () => { this.resultDismissed = true; this.overlay.hidden = true; this.renderActions() }, 'bf-btn bf-ghost'),
      btn('返回主菜单', () => this.ctx.exit(), 'bf-btn bf-ghost'),
    )
    if (you === 0 && !this.view.spectator) actions.append(this.rematchButton())
    else actions.append(node('span', 'bf-hint', '等待房主开启下一局'))
    card.append(crest, title, sub, stats, actions)
    this.overlay.append(card)
  }

  /* ------------------------------ 交互 ------------------------------ */

  private cellClick(pos: number) {
    if (this.busy) return
    const drop = this.dropAt(pos)
    if (drop) { this.sendLegal(drop); return }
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
