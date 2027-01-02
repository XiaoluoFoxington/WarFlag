import { emblem } from './art'
import type { Pack } from './types'

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = ''): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (cls) node.className = cls
  if (text) node.textContent = text
  return node
}
export function button(label: string, click: () => unknown, cls = 'wf-btn') {
  const b = el('button', cls, label)
  b.type = 'button'
  b.addEventListener('click', () => { void click() })
  return b
}
export const image = (src: string, cls: string) => {
  const img = el('img', cls); img.alt = ''; img.src = src; return img
}
let timer = 0
export function notify(message: string) {
  const node = document.querySelector<HTMLElement>('#toast')!
  node.textContent = message; node.hidden = false
  clearTimeout(timer)
  timer = window.setTimeout(() => { node.hidden = true }, 4100)
}
export function report(e: unknown) { notify(e instanceof Error ? e.message : '操作失败，请重试。') }

export function dialog(title: string) {
  const modal = el('dialog','wf-modal')
  const head = el('header','wf-modal-head')
  const close = button('×', () => modal.close(), 'wf-x')
  close.setAttribute('aria-label','关闭')
  const heading = el('h2','', title); heading.id = 'wf-dialog-title'
  modal.setAttribute('aria-labelledby', heading.id)
  head.append(heading,close)
  const body = el('div','wf-modal-body')
  modal.append(head,body)
  modal.onclose = () => modal.remove()
  document.body.append(modal); modal.showModal()
  return {modal,body}
}

export function confirmAction(title: string, text: string, label: string, run: () => unknown) {
  const {modal,body} = dialog(title)
  const actions = el('div','wf-row')
  actions.append(button('取消',()=>modal.close()),button(label,()=>{modal.close(); void run()},'wf-btn wf-alert'))
  body.append(el('p','wf-hint',text),actions)
}

export async function copy(value: string) {
  try {
    // LAN HTTP origins may not expose the async clipboard API.
    if (navigator.clipboard) await navigator.clipboard.writeText(value)
    else {
      const temp = el('textarea','wf-copy-source'); temp.value = value
      const parent = document.querySelector('dialog[open]') || document.body
      parent.append(temp); temp.select()
      const ok = document.execCommand('copy'); temp.remove()
      if (!ok) throw new Error()
    }
    notify('已复制')
  } catch {
    const {body} = dialog('请手动复制')
    const area = el('textarea','wf-input'); area.value = value; area.readOnly = true; body.append(area); area.select()
  }
}

export function catalog(pack: Pack) {
  const {body} = dialog(pack.name || '规则详情')
  body.append(el('p','wf-hint',pack.description || '暂无说明'))
  if (pack.author) body.append(el('p','wf-meta',`作者 / ${pack.author}`))
  const tabs = el('div','wf-catalog-tabs'), list = el('div','wf-catalog')
  const group = [pack.countries,pack.units,pack.cards]
  const availability = (cid?: number | null) => cid == null ? '通用' : `${pack.countries.find(c=>c.cid===cid)?.name || `国家 #${cid}`}专属`
  const render = (index: number) => {
    Array.from(tabs.children).forEach((tab,i)=>tab.setAttribute('aria-pressed', String(i===index)))
    list.replaceChildren()
    const entries = group[index]
    if (!entries.length) list.append(el('p','wf-hint','这份规则没有此类条目。'))
    for (const item of entries) {
      const row = el('article','wf-entry')
      const content = el('div')
      content.append(el('strong','',item.name))
      let src: string, info: string
      if ('uid' in item) {
        src = item.icon || emblem(item.mode==='normal'?item.branch:item.mode, item.uid)
        info = `${({land:'陆军',sea:'海军',air:'空军'})[item.branch]} · 部署 ${item.cost} · 移动 ${item.moves} 次${item.capture?' · 可攻陷':''} · ${availability(item.country)}`
      } else if ('cid' in item) {
        src = item.icon || emblem('flag', item.cid)
        info = `初始 ${item.fee} 费用 · ${item.lines.map(l=>l==='land'?'陆':'海').join(' / ')}`
      } else {
        src = item.art || emblem('card', item.zid)
        info = `${item.cost} 费用 · ${item.copies ? `${item.copies} 张` : '不入牌堆'} · ${availability(item.country)}`
      }
      content.append(el('div','wf-meta',info),el('p','wf-hint',item.description))
      row.append(image(src,'wf-entry-icon'),content); list.append(row)
    }
  }
  ;['国家','单位','战术牌'].forEach((name,i)=>tabs.append(button(`${name} ${group[i].length}`,()=>render(i))))
  const panel = el('div','wf-catalog-panel')
  panel.append(tabs,list); body.append(panel); render(0)
}

export function help() {
  const {body} = dialog('快速上手')
  const steps = [
    ['01 / 准备规则','创建房间即可使用「默认规则」。想改规则？在规则工坊复制一份再编辑，或新建、导入自己的规则。'],
    ['02 / 入场与观战','房主把邀请链接发给同一局域网内的朋友。两人选好国家后，房主可随机或指定先手，再开始对局。知道房间码的人也可从首页「观战」查看棋盘与战报，不占席位。个人恢复码只给自己留存。'],
    ['03 / 部署与指挥','每回合获得 8 费用并抽一张牌，余额保留。选单位再点亮起的格子部署。每枚棋子可在当回合移动，或主动攻击一次。移动进入敌军正前方射程会触发自动攻击。'],
    ['04 / 穿过前线','陆军走陆线，海军走海线，空军从机场出发。中央四排是前线，不可部署。战线不能攻击前线，前线可以攻击战线。具体行动由规则包决定。'],
    ['05 / 胜负与存档','让可攻陷单位抵达对方底线。失守的战线不能再部署，通常失守四条战败；默认规则中日本和苏联有特殊坚守条件。对局自动保存在房主电脑；退出界面不算投降，可从「继续对局」恢复。结算后由房主选「再来一局」。'],
  ]
  for (const [name,desc] of steps) body.append(el('h3','wf-step',name),el('p','wf-hint',desc))
}
