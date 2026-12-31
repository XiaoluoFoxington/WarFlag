import type { Block, CardDef, ExtendedBlock, Hook, Pack, Target, Value } from './types'
import type { BlocksKind } from './blocks'
import spec from '../warflag/block-spec.json' with { type: 'json' }

export interface Connection { baseURL: string; apiKey: string; modelId: string }

// Only the live workshop draft holds this lookup key. Nothing is attached to the
// pack, written to browser storage or forwarded through the game server.
export const connections = new WeakMap<Pack, Connection>()

function endpoint(baseURL: string): URL {
  let url: URL
  try { url = new URL(baseURL) } catch { throw new Error('请填写完整的 BaseURL，包括 https://。') }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) {
    throw new Error('请使用 HTTPS 地址；仅本机模型可使用 HTTP。')
  }
  if (url.username || url.password || url.search || url.hash) throw new Error('BaseURL 不能包含账号、密码、查询参数或锚点。')
  url.pathname = url.pathname.replace(/\/+$/, '')
  if (!url.pathname.endsWith('/chat/completions')) {
    url.pathname = (url.pathname === '/' ? '/v1' : url.pathname) + '/chat/completions'
  }
  return url
}

/** The browser talks to an explicitly selected OpenAI-compatible API, not a proxy. */
export async function generateEffects(config: Connection, prompt: string, schema: string, signal: AbortSignal): Promise<unknown> {
  const { baseURL, apiKey, modelId } = config
  const url = endpoint(baseURL)
  if (!modelId || !prompt) throw new Error('请填写 modelId 和效果描述。')
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`
  let response: Response
  try {
    response = await fetch(url, {
      method: 'POST', headers, signal, credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
      body: JSON.stringify({ model: modelId, stream: false, messages: [
        { role: 'system', content: schema },
        { role: 'user', content: prompt },
      ] }),
    })
  } catch {
    throw new Error('无法连接模型。请确认 BaseURL、网络及服务商是否允许浏览器跨域请求（CORS）。')
  }
  // Do not echo provider errors or raw output; they may contain private data.
  if (!response.ok) {
    const hint = [401, 403].includes(response.status) ? '请检查 API Key 与模型权限。'
      : response.status === 429 ? '调用受限，请稍后重试或检查额度。' : '请检查 BaseURL 和 modelId。'
    throw new Error(`模型请求失败（${response.status}）。${hint}`)
  }
  const data = await response.json().catch(() => null)
  const content = data?.choices?.[0]?.message?.content
  if (typeof content !== 'string' || !content.trim()) throw new Error('未收到模型回复，请确认服务兼容 Chat Completions。')
  if (content.length > 32768 || (apiKey.length >= 8 && content.includes(apiKey))) throw new Error('模型回复异常，已丢弃。')
  const text = content.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, '$1')
  let result: unknown
  try { result = JSON.parse(text) } catch { throw new Error('模型未返回完整的 JSON 积木，请换一种描述重试。') }
  if (Array.isArray(result)) return result
  if (result && typeof result === 'object' && 'hooks' in result) return result.hooks
  throw new Error('这条描述无法转换为现有积木，请明确触发时机、目标与数值。')
}

const unitEvents = ['deploy', 'move', 'attack', 'ram', 'auto', 'kill', 'remove', 'destroy', 'capture', 'loss']
const sourceEvents = ['attack', 'ram', 'auto', 'kill', 'remove', 'destroy', 'loss']
const playerFields = ['fee', 'cards', 'lost', 'free', 'deployed', 'kills', 'dead', 'lastIncome', 'spent', 'lastLineSafe', 'idleRounds', 'grace']
const unitFields = ['uid', 'baseUid', 'cost', 'moves', 'x', 'y', 'air', 'back', 'distance', 'moved']
const unitChanges = ['bonusMove', 'freeMoves', 'rest', 'nextRest']

export function ruleKind(op: string): BlocksKind {
  if (op === 'actions') return 'country'
  return op === 'unitRule' || op === 'upgradeOf' ? 'unit' : 'card'
}

function unitTarget(op: string, stat?: unknown): boolean {
  return op === 'pickUnit' || op === 'relocate' || (op === 'change' && unitChanges.includes(stat as string))
}

/** Send only the public block vocabulary, never the draft or its ID tables. */
function extensionGuide(kind: BlocksKind): string {
  const enums = new Set<string>()
  const lines: string[] = []
  for (const [op, def] of Object.entries(spec.ops)) {
    if (def.group === '规则' && ruleKind(op) !== kind) continue
    if (kind === 'card' && op === 'pickUnit') continue
    const params = Object.entries(def.params).map(([key, [label, type]]) => {
      if (Object.hasOwn(spec.enums, type)) enums.add(type)
      if (type === 'target' && op !== 'change') return `${key}:target(${unitTarget(op) ? '单位或集合' : '玩家'})`
      return `${key}:${type}(${label})`
    })
    lines.push(`[${def.group}] {op:"${op}",${params.join(',')}} ${def.label}：${def.desc}`)
  }
  for (const [type, values] of Object.entries(spec.enums)) {
    if (enums.has(type)) lines.push(`${type}：` + Object.entries(values).map(([id, label]) => `${id}=${label}`).join('、'))
  }
  return lines.join('\n')
}

export function instructions(kind: BlocksKind, target: CardDef['target'] | undefined, vocabulary: string): string {
  const defaults = { unit: ['deploy', 'unit'], card: ['play', 'self'], country: ['turnStart', 'self'] }[kind]
  return `你是 WarFlag 规则编译器。将用户的一句话严格翻译成可执行效果，只返回 JSON，不输出代码、注释或 Markdown。无法实现时返回 {"hooks":[]}，不要编造机制。
当前类型 ${kind}。最多 12 个事件，每个 blocks 非空。${kind === 'card' ? `仅允许 play、discard 或 rules，scope=self。打出目标为 ${target ?? 'any'}，none 无法使用 chosen、line、owner。` : kind === 'unit' ? '单位不能监听 discard。' : ''}
示例（己方增加 1 费用）：{"hooks":[{"event":"${defaults[0]}","scope":"${defaults[1]}","when":"after","blocks":[{"op":"fee","target":"self","value":1}]}]}
${vocabulary}
常驻声明必须单独放在 event=rules、when=after、scope=${defaults[1]} 的事件中。该事件只能包含 [规则] 积木，[规则] 积木不能嵌套或用于其他事件。
其余事件 when=before 之前或 after 之后。unit 作用域和目标仅限 ${unitEvents.join('/')}，source 仅限 ${sourceEvents.join('/')}。单位监听回合时用 self 或 enemy。只有 play 有卡牌目标 chosen；discard 无指定单位。玩家目标为 self、enemy、actor、owner；owner 和 line 需要主体或指定单位。
每条积木的键必须严格为以下形式，op 从对应组中选一个：
{op,target,value}：fee 费用增减、free 免费部署次数增减、draw 抽牌数量、give 给予一张指定 ZID 的牌，以上目标为玩家；hide 隐匿若干回合，目标为单位。
{op,target}：kill 击杀、remove 消灭、destroy 毁灭，目标为单位或集合。
{op:"cancel"} 仅 before 阻止默认行为。{op:"set",name,value} 定义变量。
{op:"if",left,cmp,right,then,else}，cmp 为 == != > < >= <= 之一；then 和 else 都必须是积木数组，可为空。
{op:"repeat",value,body} 重复若干次，{op:"each",target,body} 遍历，每个 body 是积木数组，只有遍历内可引用 each。
扩展积木格式为 参数名:类型(含义)，所有参数必填，枚举只填英文 ID。text 和选项 label 为 1–120 字的非空文本。body 是积木数组，options 是 1–8 个 {"label":"选项名","body":[]} 组成的数组。
uid 和 zid 是规则包内已有单位和战术牌的非负整数编号，必须由用户明确提供，不要猜测。number 只用整数常量。value 类型（含基础积木的 value、left、right）只能是整数、{"variable":"变量名"} 或 {"target":"目标ID","field":"字段ID"}。
玩家字段：${playerFields.join('/')}；单位字段：${unitFields.join('/')}。change 的 ${unitChanges.join('/')} 作用于单位，其他属性作用于玩家。bid 仅用于直接打出战术牌时。${kind === 'card' ? '' : 'pickUnit 需要事件主体单位，子积木中 chosen 指新选中的单位。'}定时或选择后执行的子积木不能 cancel、读取事件 zid 或引用外层 each。不要引入额外键。
${extensionGuide(kind)}`
}

function isExtended(block: Block): block is ExtendedBlock {
  return Object.hasOwn(spec.ops, block.op)
}

interface BlockContext { eachIsPlayer?: boolean; chosen: boolean; deferred?: boolean }

/** Applied after the same strict structural checks used for file imports. */
export function checkGenerated(hooks: Hook[], kind: BlocksKind, pack: Pack, cardTarget?: CardDef['target']): void {
  if (!hooks.length) throw new Error('这条描述无法转换为现有积木，请明确触发时机、目标和数值。')
  if (hooks.length > 12) throw new Error('单次生成事件过多，请拆分描述。')
  const checkZid = (zid: unknown) => {
    if (!pack.cards.some(c => c.zid === zid)) throw new Error(`规则包中没有 ZID ${zid} 的战术牌，请明确指定编号。`)
  }
  for (const hook of hooks) {
    const rules = hook.event === 'rules'
    const hasUnit = unitEvents.includes(hook.event)
    if (!hook.blocks.length) throw new Error('模型返回了空事件。')
    if (rules && (hook.when !== 'after' || hook.scope !== (kind === 'unit' ? 'unit' : 'self'))) {
      throw new Error('常驻规则必须使用「之后」，且作用域为本单位或自身。')
    }
    if (kind === 'card' && (!['play', 'discard', 'rules'].includes(hook.event) || hook.scope !== 'self')) {
      throw new Error('战术牌只支持自身打出、主动弃置或常驻规则。')
    }
    if (kind === 'unit' && hook.event === 'discard') throw new Error('单位不能监听弃置战术牌。')
    if (kind === 'country' && !['self', 'enemy', 'any'].includes(hook.scope)) throw new Error('该作用域不适用于国家。')
    if (!rules && hook.scope === 'unit' && !hasUnit) throw new Error('该事件没有主体单位，请指定己方或对方监听。')
    if (hook.scope === 'line' && !hasUnit && hook.event !== 'play') throw new Error('该事件没有对应战线。')
    function check(blocks: Block[], ctx: BlockContext) {
      const player = (target: Target) => {
        if (target === 'each') {
          if (ctx.eachIsPlayer === undefined) throw new Error('当前循环项只能用于遍历内部，不能跨越定时或选择。')
          return ctx.eachIsPlayer
        }
        if (target === 'unit' && !hasUnit) throw new Error('该事件没有主体单位。')
        if (target === 'source' && !sourceEvents.includes(hook.event)) throw new Error('该事件没有来源单位。')
        if (target === 'chosen' && !ctx.chosen) throw new Error('只有打出战术牌或选择附近单位后才能引用指定单位。')
        if ((target === 'owner' || target === 'line') && !hasUnit && !ctx.chosen) throw new Error('该事件没有可确定所属方或战线的单位。')
        if (kind === 'card' && cardTarget === 'none' && ['chosen', 'line', 'owner'].includes(target)) {
          throw new Error('这张牌没有指定目标。请先在基础信息中设置目标，再生成效果。')
        }
        return ['self', 'enemy', 'actor', 'owner'].includes(target)
      }
      const value = (v: Value) => {
        if (typeof v !== 'object' || !('target' in v)) return
        const isPlayer = player(v.target)
        if (isPlayer ? unitFields.includes(v.field) : playerFields.includes(v.field)) throw new Error('模型混用了玩家与单位字段。')
        if (v.field === 'distance' && !hasUnit) throw new Error('计算距离需要事件主体单位。')
        if (v.field === 'zid' && (ctx.deferred || !['play', 'discard'].includes(hook.event))) throw new Error('该事件没有可读取的战术牌编号。')
      }
      const target = (id: Target, needsPlayer: boolean) => {
        if (player(id) !== needsPlayer) throw new Error('模型混用了玩家与单位目标，请明确描述对象。')
      }
      for (const b of blocks) {
        if (isExtended(b)) {
          const def = spec.ops[b.op]
          if (def.group === '规则') {
            if (!rules || ruleKind(b.op) !== kind) throw new Error(`「${def.label}」只能用于对应类型的常驻规则。`)
          } else if (rules) throw new Error('常驻规则中不能包含执行积木。')
          if (b.op === 'pickUnit' && !hasUnit) throw new Error('选择附近单位需要事件主体单位。')
          if (b.op === 'bid' && (hook.event !== 'play' || ctx.deferred)) throw new Error('只能在打出战术牌时选择支付费用。')
          for (const [key, [, type]] of Object.entries(def.params)) {
            const arg = b[key]
            if (type === 'uid' && !pack.units.some(u => u.uid === arg)) throw new Error(`规则包中没有 UID ${arg} 的单位，请明确指定编号。`)
            if (type === 'zid') checkZid(arg)
            if (type === 'value') value(arg as Value)
            if (type === 'target') target(arg as Target, !unitTarget(b.op, b.stat))
            // Deferred blocks start a new execution: no loop item or cancellable event.
            if (type === 'body') check(arg as Block[], { deferred: true, chosen: ctx.chosen || b.op === 'pickUnit' })
            if (type === 'options') {
              for (const option of arg as { body: Block[] }[]) check(option.body, { deferred: true, chosen: ctx.chosen })
            }
          }
          continue
        }
        if (rules) throw new Error('常驻规则中不能包含执行积木。')
        if ('value' in b) value(b.value)
        if (b.op === 'if') {
          value(b.left); value(b.right)
          check(b.then, ctx); check(b.else, ctx)
        } else if (b.op === 'repeat') check(b.body, ctx)
        else if (b.op === 'each') check(b.body, { ...ctx, eachIsPlayer: player(b.target) })
        else if (b.op === 'cancel' && (hook.when !== 'before' || ctx.deferred)) throw new Error('只能在事件之前立即阻止默认行为。')
        else if ('target' in b) target(b.target, ['fee', 'free', 'draw', 'give'].includes(b.op))
        if (b.op === 'give' && typeof b.value === 'number') checkZid(b.value)
      }
    }
    check(hook.blocks, { chosen: hook.event === 'play' })
  }
}
