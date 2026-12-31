import type { ReportEntry, ReportRef, View } from './types'

export type Step = ReportEntry & { message: string }
export interface Order { turn: number; steps: Step[] }

// A response can arrive in another poll. Only the engine can tell which play
// it answers. Never infer a chain from adjacent text, card names or timing.
export function orders({ logs, logMeta = [] }: View): Order[] {
  const result: Order[] = []
  logs.forEach((line, i) => {
    const prefix = /^\[(\d+)\] /.exec(line)
    const turn = prefix ? Number(prefix[1]) : 1
    const event = logMeta[i + logMeta.length - logs.length] ?? { kind: 'legacy', side: null, refs: [] }
    const step = { ...event, message: line.slice(prefix?.[0].length ?? 0) }
    const last = result.at(-1)
    if (last && event.action != null && last.turn === turn && last.steps[0].action === event.action) {
      last.steps.push(step)
    } else result.push({ turn, steps: [step] })
  })
  return result
}

export function subject({ steps }: Order) {
  // A push or a fee trigger can be logged before the actual deployment/move.
  return steps.find(s => !['effect', 'push', 'income', 'decide'].includes(s.kind)) ?? steps[0]
}

// Fill from the live end of each turn. A single new order shouldn't push the
// rest of the current action history off screen. Pages never straddle turns.
export function reportPages(view: View, capacity: number) {
  const pages: Order[][] = []
  for (const order of orders(view).reverse()) {
    const last = pages.at(-1)
    if (last && last.length < capacity && last[0].turn === order.turn) last.unshift(order)
    else pages.push([order])
  }
  return pages.reverse()
}

export function refKey(ref: ReportRef) {
  if ('zid' in ref) return `card:${ref.zid}`
  if ('uid' in ref) return `unit:${ref.side}:${ref.uid}:${ref.id ?? ''}`
  return `player:${ref.side}`
}

export function participants(order: Order) {
  const refs = new Map<string, ReportRef>()
  for (const step of [subject(order), ...order.steps]) {
    for (const ref of step.refs) refs.set(refKey(ref), ref)
  }
  // Keep actionable targets together, then the players whose status can be inspected.
  const seats = [...refs.values()].filter(ref => !('uid' in ref || 'zid' in ref))
  const pieces = [...refs.values()].filter(ref => 'uid' in ref || 'zid' in ref)
  return [...pieces, ...seats]
}
