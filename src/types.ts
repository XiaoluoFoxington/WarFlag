/** Wire format v1. IDs are pack-local non-negative integers. */
import type spec from '../warflag/block-spec.json'
export type Side = 0 | 1
export type Terrain = 'land' | 'sea'
export type Death = 'kill' | 'remove' | 'destroy'
export type EventName = keyof typeof spec.events | 'deploy' | 'move' | 'auto' | 'attack' | 'ram' | Death | 'capture' | 'defeat' | 'play' | 'turnStart' | 'income' | 'draw' | 'turnEnd'
export type Target = 'self' | 'enemy' | 'owner' | 'actor' | 'unit' | 'source' | 'chosen' | 'all' | 'friends' | 'enemies' | 'line' | 'land' | 'sea' | 'each'
export type Field = keyof typeof spec.fields | 'fee' | 'cards' | 'lost' | 'turn' | 'count' | 'uid' | 'cost' | 'moves' | 'x' | 'y' | 'side' | 'cid' | 'free' | 'zid'
export type Value = number | { variable: string } | { target: Target; field: Field }
export type ExtendedBlock = { op: keyof typeof spec.ops; [key: string]: unknown }
export type Block =
  | ExtendedBlock
  | { op: 'cancel' }
  | { op: 'fee' | 'free' | 'hide' | 'draw' | 'give'; target: Target; value: Value }
  | { op: Death; target: Target }
  | { op: 'set'; name: string; value: Value }
  | { op: 'if'; left: Value; cmp: '==' | '!=' | '>' | '<' | '>=' | '<='; right: Value; then: Block[]; else: Block[] }
  | { op: 'repeat'; value: Value; body: Block[] }
  | { op: 'each'; target: Target; body: Block[] }
export interface Hook { event: EventName; when: 'before' | 'after'; scope: 'unit' | 'self' | 'enemy' | 'any' | 'line'; blocks: Block[] }
interface Entity { name: string; description: string; hooks: Hook[] }
export interface UnitDef extends Entity {
  uid: number; country?: number | null; branch: 'land' | 'sea' | 'air'; cost: number; moves: number
  movement: string; attack: string; damage: Death; targets: number[]; cross: boolean; machine: boolean; capture: boolean
  mode: 'normal' | 'tower' | 'bomber' | 'transport'; cargo: number[]; capacity: number; icon: string
}
export interface CardDef extends Entity {
  zid: number; cost: number; copies: number; country: number | null; art: string
  target: 'none' | 'friend' | 'enemy' | 'any'; counter: boolean
}
export interface CountryDef extends Entity {
  cid: number; fee: number; cards: number[]; lines: Terrain[]; icon: string; back: string
}
export interface Pack {
  version: 1; name: string; description: string; author: string
  units: UnitDef[]; cards: CardDef[]; countries: CountryDef[]
}
export interface Piece {
  id: number; uid: number; side: Side; pos: number; carrier: number | null
  moved: number; attacked: boolean; hiddenUntil: number
  moveLimit?: number; resting?: boolean
}
export interface Player {
  name: string; cid: number | null; fee: number; lost: number[]; free: number; handCount: number
  lines?: Terrain[]; status?: string[]
}
export type Action =
  | { type: 'decide'; index: number }
  | { type: 'skill'; id: number }
  | { type: 'discard'; zid: number }
  | { type: 'deploy'; uid: number; pos: number; carrier?: number }
  | { type: 'move'; id: number; pos: number }
  | { type: 'attack'; id: number; target: number }
  | { type: 'play'; zid: number; target?: number }
  | { type: 'counter'; zid: number }
  | { type: 'pass' | 'end' | 'resign' }
export type Legal = Action & { cost: number }
export type Command = Action | { type: 'choose'; cid: number } | { type: 'start'; opener: 'random' | Side } | { type: 'leave' | 'rematch' } | { type: 'visibility'; public: boolean }
export type ReportRef = { side: Side } | { side: Side; uid: number; id?: number } | { zid: number }
export interface ReportEntry {
  kind: string; side: Side | null; refs: ReportRef[]; action?: number; route?: string[]; cost?: number
}
export interface View {
  spectator?: boolean // you is the board orientation only in spectator mode
  public: boolean
  code: string; rev: number; you: Side; phase: 'lobby' | 'command' | 'reaction' | 'finished' | 'closed'
  players: [Player, Player | null]; online: [boolean, boolean]; turn: number; active: Side; winner: Side | null
  pieces: Piece[]; hand: number[]; deckCount: number; discard: number[]; logs: string[]; legal: Legal[]
  pending: { side: Side; zid: number; target?: number; original?: number; depth?: number } | null
  decision?: { side: Side; title: string; options: string[]; dropCells?: number[] }
  prices?: Record<number, number>
  opener?: Side
  matchRev?: number
  plays?: { seq: number; side: Side; zid: number; turn: number }[]
  logMeta?: ReportEntry[]
  lastMove?: { seq: number; id: number; pos: number } | null
}
export interface Session { code: string; token: string; pack: Pack; view: View }
export type Cleanup = () => void
export type Notify = (message: string) => void
export interface BattleContext {
  started: boolean
  pack: Pack; token: string; send: (cmd: Command) => Promise<void>; exit: Cleanup; notify: Notify
}
export interface WorkshopContext {
  draft: Pack; save: (draft: Pack) => Promise<void>; exit: Cleanup; notify: Notify; validate: (pack: Pack) => Promise<void>
}
