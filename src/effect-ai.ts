import type { Block, CardDef, Hook, Pack, Target, Value } from './types'
import type { BlocksKind } from './blocks'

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

export function instructions(kind: BlocksKind, target: CardDef['target'] | undefined, vocabulary: string): string {
  const defaults = { unit: ['deploy', 'unit'], card: ['play', 'self'], country: ['turnStart', 'self'] }[kind]
  return `你是 WarFlag 规则编译器。将用户的一句话严格翻译成可执行效果，只返回 JSON，不输出代码、注释或 Markdown。无法实现时返回 {"hooks":[]}，不要编造机制。
当前类型 ${kind}。${kind === 'card' ? `只允许 event=play、scope=self。卡牌选取目标为 ${target ?? 'any'}，none 无法使用 chosen。` : ''}
示例（己方增加 1 费用）：{"hooks":[{"event":"${defaults[0]}","scope":"${defaults[1]}","when":"after","blocks":[{"op":"fee","target":"self","value":1}]}]}
${vocabulary}
when=before 之前或 after 之后。unit 作用域仅限以单位为主体的事件；单位监听回合时用 self 或 enemy。play 选中的单位是 chosen，不是 unit。
每条积木的键必须严格为以下形式，op 从对应组中选一个：
{op,target,value}：fee 费用增减、free 免费部署次数增减、draw 抽牌数量、give 给予一张指定 ZID 的牌，以上目标为玩家；hide 隐匿若干回合，目标为单位。
{op,target}：kill 击杀、remove 消灭、destroy 毁灭，目标为单位或集合。
{op:"cancel"} 仅 before 阻止默认行为。{op:"set",name,value} 定义变量。
{op:"if",left,cmp,right,then,else}，cmp 为 == != > < >= <= 之一；then 和 else 都必须是积木数组，可为空。
{op:"repeat",value,body} 重复若干次，{op:"each",target,body} 遍历，每个 body 是积木数组，只有遍历内可引用 each。
value、left、right 只能是整数、{"variable":"变量名"} 或 {"target":"目标ID","field":"字段ID"}。不要引入额外键。`
}

/** Applied after the same strict structural checks used for file imports. */
export function checkGenerated(hooks: Hook[], kind: BlocksKind, pack: Pack, cardTarget?: CardDef['target']): void {
  if (!hooks.length) throw new Error('这条描述无法转换为现有积木，请明确触发时机、目标和数值。')
  if (hooks.length > 12) throw new Error('单次生成事件过多，请拆分描述。')
  for (const hook of hooks) {
    const hasUnit = ['deploy', 'move', 'attack', 'ram', 'auto', 'kill', 'remove', 'destroy', 'capture'].includes(hook.event)
    if (!hook.blocks.length) throw new Error('模型返回了空事件。')
    if (kind === 'card' && (hook.event !== 'play' || hook.scope !== 'self')) throw new Error('战术牌只能监听自身打出。')
    if (kind === 'country' && !['self', 'enemy', 'any'].includes(hook.scope)) throw new Error('该作用域不适用于国家。')
    if (hook.scope === 'unit' && !hasUnit) throw new Error('该事件没有主体单位，请指定己方或对方监听。')
    function check(blocks: Block[], eachIsPlayer?: boolean) {
      const player = (target: Target) => {
        if (target === 'each') {
          if (eachIsPlayer === undefined) throw new Error('当前循环项只能用于遍历内部。')
          return eachIsPlayer
        }
        if (target === 'unit' && !hasUnit) throw new Error('该事件没有主体单位。')
        if (target === 'chosen' && hook.event !== 'play') throw new Error('只有打出战术牌时才能指定单位。')
        if (kind === 'card' && cardTarget === 'none' && ['chosen', 'line', 'owner'].includes(target)) {
          throw new Error('这张牌没有指定目标。请先在基础信息中设置目标，再生成效果。')
        }
        return ['self', 'enemy', 'actor', 'owner'].includes(target)
      }
      const value = (v: Value) => { if (typeof v === 'object' && 'target' in v) player(v.target) }
      for (const b of blocks) {
        if ('value' in b) value(b.value)
        if (b.op === 'if') {
          value(b.left); value(b.right)
          check(b.then, eachIsPlayer); check(b.else, eachIsPlayer)
        } else if (b.op === 'repeat') check(b.body, eachIsPlayer)
        else if (b.op === 'each') check(b.body, player(b.target))
        else if (b.op === 'cancel' && hook.when !== 'before') throw new Error('只能在事件之前阻止默认行为。')
        else if ('target' in b && player(b.target) !== ['fee', 'free', 'draw', 'give'].includes(b.op)) {
          throw new Error('模型混用了玩家与单位目标，请明确描述对象。')
        }
        if (b.op === 'give' && typeof b.value === 'number' && !pack.cards.some(c => c.zid === b.value)) {
          throw new Error(`规则包中没有 ZID ${b.value} 的战术牌，请明确指定编号。`)
        }
      }
    }
    check(hook.blocks)
  }
}
