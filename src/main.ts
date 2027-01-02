import './base.css'
import { emblem, tableArt } from './art'
import { api, Channel, pathFor, resume, validate } from './net'
import { addPack, blank, defaultPack, deletePack, forget, listPacks, loadPack, remember, savePack, tickets } from './library'
import { button, catalog, confirmAction, copy, el, help, image, notify, report } from './shell'
import { mountBattle } from './battle'
import { mountWorkshop } from './workshop'
import { readPackFile } from './workshop/io'
import { migratePack } from './legacy'
import type { Cleanup, Command, Pack, Session, View } from './types'

const app = document.querySelector<HTMLElement>('#app')!
let cleanup: Cleanup | undefined
let addresses: string[] = []
let inviteCode = new URL(location.href).searchParams.get('join')?.slice(0,16) || ''
const pending = new Set<Promise<unknown>>()
const seats = 'warflag.current'
const nameKey = 'warflag.name'

function reset() {
  cleanup?.(); cleanup = undefined
  document.querySelectorAll<HTMLDialogElement>('dialog[open]').forEach(d=>d.close())
  app.replaceChildren()
}
function sessionKey(token?: string) {
  try { if (token) sessionStorage.setItem(seats,token); else sessionStorage.removeItem(seats) } catch { /* manually resume */ }
}
const printTime = (n:number) => new Date(n).toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'})

function shell(back?: ()=>unknown) {
  reset()
  const screen = el('div','wf-shell'), bar = el('header','wf-bar'), nav = el('div','wf-row')
  const logo = button('', home, 'wf-logo')
  logo.append(image('/flag.svg','wf-flag'), el('span','wf-brand','WARFLAG'))
  logo.setAttribute('aria-label','战棋 · 返回主菜单')
  if (back) nav.append(button('← 返回',back,'wf-link'))
  else nav.append(button('观战',()=>roomForm('watch'),'wf-link'))
  nav.append(button('玩法说明',help,'wf-link'))
  bar.append(logo,nav); screen.append(bar); app.append(screen)
  return screen
}
function heading(code: string,title:string) {
  const node = el('div','wf-title'); node.append(el('div','wf-kicker',code), el('h1','',title)); return node
}
function home() {
  sessionKey()
  const screen = shell()
  screen.classList.add('wf-home')
  const hero = el('div','wf-hero')
  const intro = el('section','wf-intro')
  intro.append(el('h1','','战棋'), el('p','wf-sub','双人局域网对战'))
  const primary = el('div','wf-actions')
  primary.append(button('创建房间',()=>roomForm('create'),'wf-btn wf-primary wf-create'), button('加入房间',()=>roomForm('join'),'wf-btn wf-join'))
  const menu = el('div','wf-actions')
  const count = tickets().length
  const resume = button('继续对局',historyScreen,'wf-link wf-resume')
  if (count) {
    const badge = el('span','wf-badge',String(count))
    badge.setAttribute('aria-hidden','true'); resume.append(badge)
  }
  menu.append(button('规则工坊',library,'wf-link'),resume)
  intro.append(primary,menu)
  const theatre = el('section','wf-theatre')
  theatre.innerHTML = tableArt()
  theatre.setAttribute('aria-hidden','true')
  hero.append(intro,theatre)
  const foot = el('footer','wf-footer')
  foot.append(el('span','wf-network', addresses.length ? `局域网服务　${addresses[0]}` : `游戏服务　${location.host}`), el('span','wf-meta','WARFLAG   /   1.0'))
  screen.append(hero,foot)
}

function inputField(parent: HTMLElement,label: string, placeholder: string, value = '', max = 64) {
  const field = el('label','wf-field',label)
  const input = el('input','wf-input')
  input.value = value; input.placeholder = placeholder; input.maxLength = max; input.required = true; input.autocomplete = 'off'
  field.append(input); parent.append(field); return input
}

type Mode = 'create'|'join'|'resume'|'watch'
type PublicRoom = { code:string; host:string; title:string }

function publicRooms(parent: HTMLElement, watching: boolean, join: (code:string)=>void) {
  const directory = el('section','wf-directory'), header = el('header','wf-split')
  const list = el('div','wf-room-list'), refresh = button('刷新',()=>load(),'wf-link')
  const controller = new AbortController()
  let previous = '', timer = 0
  header.append(el('h2','','公开房间'),refresh)
  directory.append(header, list)
  parent.append(directory)
  async function load() {
    if (refresh.disabled || controller.signal.aborted) return
    clearTimeout(timer)
    refresh.disabled = true
    try {
      const {rooms} = await api<{rooms:PublicRoom[]}>(watching?'rooms?watch=true':'rooms',undefined,undefined,controller.signal)
      const signature = JSON.stringify(rooms)
      if (signature === previous) return
      previous = signature
      list.replaceChildren()
      if (!rooms.length) list.append(el('p','wf-hint','暂无公开房间。也可以输入房间码加入。'))
      const local = watching ? [] : tickets()
      for (const room of rooms) {
        const seat = local.find(t=>t.code===room.code)
        const item = button('',()=>seat ? historyScreen() : join(room.code),'wf-public-entry')
        const caption = el('span')
        caption.append(el('strong','',room.host),el('small','wf-hint',room.title || '未命名规则'))
        item.append(caption,el('code','',room.code),el('b','',watching ? '观战 →' : seat ? '已入座' : '加入 →'))
        list.append(item)
      }
    } catch {
      previous = ''
      list.replaceChildren(el('p','wf-error','无法获取房间列表，请稍后刷新。'))
    } finally {
      refresh.disabled = false
      if (!controller.signal.aborted) timer = window.setTimeout(load,5000)
    }
  }
  cleanup = () => { controller.abort(); clearTimeout(timer) }
  void load()
}

async function roomForm(mode: Mode, selected?: string) {
  const screen = shell(mode==='resume'?historyScreen:home)
  const form = el('form','wf-form')
  const creating = mode==='create', restoring = mode==='resume', watching = mode==='watch'
  form.append(watching ? heading('05 / WATCH','观战') : heading(creating?'01 / HOST':restoring?'03 / RECOVER':'02 / JOIN',creating?'创建房间':restoring?'使用恢复码':'加入房间'))
  let saved = ''
  try { saved = localStorage.getItem(nameKey) || '' } catch { /* storage denied */ }
  const name = restoring || watching ? null : inputField(form,'指挥官代号','输入玩家名',saved,20)
  const code = creating ? null : inputField(form,'房间码','输入房主分享的房间码',inviteCode,16)
  const token = restoring ? inputField(form,'个人恢复码','仅在自己信任的设备使用','',160) : null
  if (token) token.type = 'password'
  const select = el('select','wf-input')
  const visibility = el('input'); visibility.type = 'checkbox'
  let listedCode = ''
  const submit = el('button','wf-btn wf-primary',creating?'创建并选国家':restoring?'恢复对局':watching?'进入观战':'加入房间')
  submit.type = 'submit'
  const message = el('p','wf-error'); message.setAttribute('role','alert')
  screen.append(form)
  if (creating) {
    const field = el('label','wf-field','本局规则')
    select.required = true
    select.add(new Option('默认规则（内置）','default'))
    try { for (const draft of await listPacks()) select.add(new Option(draft.title,draft.id)) } catch(e) { report(e) }
    if (selected) select.value = selected
    field.append(select)
    const tips = el('div','wf-split')
    tips.append(button('去规则工坊',library,'wf-link'),button('查看选中规则',async()=>{
      if (!select.value) return notify('请先选择一份规则。')
      try { const pack = await selectedPack(select.value); await validate(pack); if (screen.isConnected) catalog(pack) } catch(e){report(e)}
    },'wf-link'))
    const publish = el('label','wf-visibility')
    publish.append(visibility,el('strong','','公开房间'),el('small','','允许本服务上的玩家从列表直接加入'))
    form.append(field,tips,el('p','wf-hint','房间使用当前规则副本，对手无需提前导入。'),publish)
  } else if (watching) form.append(el('p','wf-hint','观战不占席位，可查看棋盘和战报，但看不到双方手牌内容。'))
  else form.append(el('p','wf-hint',restoring?'游戏进度保存在房主电脑上。请使用原房主的游戏地址。':'请确认已连接房主所在的局域网。已有席位？请从「继续对局」进入。'))
  form.append(message,submit)
  if ((mode==='join' || watching) && code) {
    form.append(button(watching?'改为加入对局':'只观战，不占席位',()=>{
      inviteCode = code.value
      void roomForm(watching?'join':'watch')
    },'wf-link'))
    const layout = el('div','wf-join-layout')
    screen.append(layout); layout.append(form)
    code.oninput = () => { listedCode = '' }
    publicRooms(layout, watching, roomCode => {
      if (submit.disabled) return
      code.value = listedCode = roomCode
      if (name && !name.value.trim()) { name.focus(); name.reportValidity(); return }
      form.requestSubmit()
    })
  }
  form.onsubmit = async event => {
    event.preventDefault(); if (submit.disabled) return
    submit.disabled = true; message.textContent = ''
    try {
      const player = name?.value.trim()
      if (name && !player) throw new Error('请输入玩家名。')
      if (code && !/^[a-z0-9]+$/i.test(code.value.trim())) throw new Error('请检查房间码。')
      const session = creating ? await api<Session>('rooms',{name:player,pack:await selectedPack(select.value),public:visibility.checked})
        : restoring ? await resume(code!.value,token!.value)
        : watching ? await api<Session>(`${pathFor(code!.value)}/watch?fromList=${listedCode===code!.value}`)
          : await api<Session>(`${pathFor(code!.value)}/join`,{name:player,fromList:listedCode===code!.value})
      try { if(player) localStorage.setItem(nameKey,player) } catch { /* seat fallback */ }
      inviteCode = ''
      if (screen.isConnected) enter(session)
      else storeTicket(session,session.view)
    } catch(e) {message.textContent = e instanceof Error ? e.message : '无法进入房间。'}
    finally {submit.disabled = false}
  }
}
function selectedPack(id:string) {
  if (id==='default') return defaultPack()
  return loadPack(id)
}

function historyScreen() {
  const screen = shell(home), content = el('section','wf-content')
  const head = el('div','wf-split')
  head.append(heading('03 / RECONNECT','继续对局'),button('使用恢复码',()=>roomForm('resume'),'wf-btn wf-primary'))
  content.append(head,el('p','wf-hint','本机记录仅保存席位。换设备或更换地址时，用房间码和个人恢复码找回。'))
  const list = tickets()
  if(!list.length) content.append(el('div','wf-blank','此浏览器还没有对局记录。'))
  for (const t of list) {
    const row = el('article','wf-list-row'), info = el('div'), actions = el('div','wf-row')
    info.append(el('h3','',`${t.code}  /  ${t.name}`),el('p','wf-hint',`${t.title} · ${t.phase==='finished'?'已结束':t.phase==='lobby'?'准备中':'进行中'} · ${printTime(t.modified)}`))
    const go = button('进入', async()=>{
      go.disabled = true
      try { const s = await resume(t.code,t.token); if(screen.isConnected) enter(s) } catch(e){ report(e) } finally { go.disabled = false }
    }, 'wf-btn wf-primary')
    actions.append(button('移除',()=>confirmAction('移除本机记录？','不会删除服务器存档。移除后需要个人恢复码才能再次进入。','移除',()=>{forget(t.token);historyScreen()}),'wf-link'),button('复制恢复码',()=>copy(t.token)), go)
    row.append(info,actions); content.append(row)
  }
  screen.append(content)
}

async function library() {
  const screen = shell(home), content = el('section','wf-content')
  const head = el('div','wf-split'), actions = el('div','wf-row')
  const openNew = async (pack:Pack) => { const id = await addPack(pack); if (screen.isConnected) workshop(id,pack) }
  const importFile = el('input'); importFile.type = 'file'; importFile.accept = '.json,application/json'; importFile.hidden = true
  importFile.onchange = async () => {
    const file = importFile.files?.[0]; if(!file) return
    try {
      const pack = await readPackFile(file); await validate(pack); await openNew(pack)
    } catch(e){report(e)}
    finally {importFile.value = ''}
  }
  actions.append(importFile,
    button('复制默认规则',()=>selectedPack('default').then(openNew).catch(report)),
    button('导入规则包',()=>importFile.click()),
    button('＋ 新建规则',()=>openNew(blank()).catch(report),'wf-btn wf-primary'))
  head.append(heading('04 / WORKSHOP','规则工坊'),actions)
  content.append(head,el('p','wf-hint','草稿自动保存在此浏览器中。清除网站数据或切换设备前，请先在编辑器导出备份。'))
  screen.append(content)
  try {
    await Promise.allSettled(pending)
    const drafts = await listPacks()
    if(!drafts.length) content.append(el('div','wf-blank','尚无本地草稿。可复制默认规则再编辑，也可新建或导入规则。'))
    for(const draft of drafts) {
      const row = el('article','wf-list-row'), info = el('div'), tools = el('div','wf-row')
      info.append(el('h3','',draft.title),el('p','wf-hint',`本地草稿 · ${printTime(draft.modified)}`))
      tools.append(button('删除',()=>confirmAction('删除本地草稿？',`「${draft.title}」将从此浏览器中删除，已经开局的存档不受影响。`,'删除',()=>deletePack(draft.id).then(library).catch(report)),'wf-link'),
        button('复制',()=>loadPack(draft.id).then(p=>openNew({...p,name:p.name.slice(0,30)+' 副本'})).catch(report)),
        button('开房',()=>roomForm('create',draft.id)),button('编辑',()=>loadPack(draft.id).then(pack=>{if(screen.isConnected) workshop(draft.id,pack)}).catch(report),'wf-btn wf-primary'))
      row.append(info,tools); content.append(row)
    }
  } catch(e){report(e)}
}

function workshop(id:string,draft:Pack) {
  reset()
  cleanup = mountWorkshop(app, {draft,validate,notify,exit:library,save:(pack:Pack)=>{
    const saving = savePack(id,pack).finally(()=>pending.delete(saving))
    pending.add(saving)
    return saving
  }})
}

function storeTicket(session:Session, view:View) {
  if (view.spectator) return
  try {
    remember({code:session.code,token:session.token,name:view.players[view.you]?.name || '',title:session.pack.name,phase:view.phase,modified:Date.now()})
  } catch { notify('浏览器无法记住席位，请手动保存个人恢复码。') }
}

function lobby(screen:HTMLElement, session:Session, view:View, send:(action:Command)=>Promise<void>) {
  const pack = session.pack, host = !view.spectator && view.you===0
  const lastOpener = screen.querySelector<HTMLSelectElement>('.wf-opener select')?.value
  screen.querySelector('.wf-room')?.remove()
  const room = el('div','wf-content wf-room')
  const head = el('div','wf-split'), tools = el('div','wf-row')
  const origin = addresses[0] || location.origin
  const invite = `${origin.replace(/\/$/,'')}/?join=${encodeURIComponent(view.code)}`
  if (host) {
    const toggle = button(view.public?'公开中 · 改为私密':'私密 · 设为公开',()=>send({type:'visibility',public:!view.public}).catch(()=>{}),'wf-btn wf-visibility')
    toggle.setAttribute('aria-pressed', String(view.public))
    tools.append(toggle)
  }
  tools.append(button('查看规则',()=>catalog(pack)),button('复制邀请链接',()=>copy(invite),'wf-btn wf-primary'))
  head.append(heading(view.public?'ROOM / 公开准备室':'ROOM / 私密准备室',`房间 ${view.code}`),tools)
  room.append(head,el('p','wf-hint', `${pack.name}　·　分享 ${origin} 和房间码后，同一局域网内的朋友可加入或观战。`))
  const players = el('div','wf-players')
  view.players.forEach((player,i)=>{
    const country = pack.countries.find(c=>c.cid===player?.cid)
    const mine = !view.spectator && view.you===i
    const panel = el('section',`wf-seat ${mine?'wf-mine':''}`)
    const info = el('div')
    info.append(el('div','wf-meta',`${i===0?'房主':'挑战者'}${mine?' · 你':''}${player ? (view.online[i]?'　在线':'　离线'):''}`),el('h3','',player?.name || '等待对手加入…'),el('span','wf-hint',country?.name || (player?'尚未选择国家':'席位空闲')))
    panel.append(image(country?.icon || emblem('flag',country?.cid ?? i),'wf-seat-flag'),info); players.append(panel)
  })
  room.append(players)
  if (view.spectator) {
    const bottom = el('div','wf-split wf-ready')
    bottom.append(el('strong','','观战模式 · 等待房主开始对局'),button('退出观战', home))
    room.append(bottom); screen.append(room); return
  }
  room.append(el('h2','wf-country-title','选择你的国家'))
  const countries = el('div','wf-countries')
  for (const c of pack.countries) {
    const chosen = view.players[view.you]?.cid===c.cid
    const card = button('',()=>send({type:'choose',cid:c.cid}).catch(()=>{}),`wf-country${chosen?' wf-mine':''}`)
    card.setAttribute('aria-pressed',String(chosen))
    const info = el('div')
    info.append(el('h3','',c.name),el('div','wf-meta',`初始费用 ${c.fee}　·　${c.lines.map(t=>t==='land'?'陆':'海').join(' ')}`),el('p','wf-hint',c.description))
    card.append(image(c.icon||emblem('flag',c.cid),'wf-seat-flag'),info); countries.append(card)
  }
  room.append(countries)
  const bottom = el('div','wf-split wf-ready'), controls = el('div','wf-row')
  controls.append(button(host?'解散房间':'释放席位',()=>confirmAction(host?'解散房间？':'释放席位？',host?'准备室将关闭，双方都无法再进入。':'其他玩家将能加入该房间。','确认',async()=>{
    try { await send({type:'leave'}); forget(session.token); home() } catch { /* already notified */ }
  }),'wf-link'),button('复制个人恢复码',()=>copy(session.token)))
  bottom.append(controls)
  const ready = view.players.every(p=>p && p.cid!==null)
  if(host) {
    const launch = el('div','wf-row'), label = el('label','wf-opener','先手')
    const first = el('select','wf-input')
    first.add(new Option('随机先手','random'))
    view.players.forEach((p,i)=>first.add(new Option(`${i?'挑战者':'房主'}${p?' · '+p.name:''}`,String(i))))
    first.value = lastOpener || 'random'
    label.append(first)
    const start = button(ready?'开始对局':'等待双方选择',()=>send({type:'start',opener:first.value==='random'?'random':first.value==='0'?0:1}).catch(()=>{}),'wf-btn wf-primary')
    start.disabled = !ready; launch.append(label,start); bottom.append(launch)
  } else bottom.append(el('span','wf-hint',ready?'等待房主开始对局':'请双方先选择国家'))
  room.append(bottom,el('p','wf-hint','返回只会断开连接。席位已保存在本机；换设备前请复制个人恢复码，勿发给对手。'))
  screen.append(room)
}

function enter(session:Session) {
  session.pack = migratePack(session.pack)
  const screen = shell(home)
  sessionKey(session.token)
  let battle: ReturnType<typeof mountBattle> | undefined
  let previous = ''
  let matchRev: number | undefined
  const channel = new Channel(session,render,notify)
  const send = (action:Command) => channel.send(action)
  function render(view:View) {
    if (view.phase==='closed') {
      try { if (session.token) forget(session.token) } catch { /* not persisted */ }
      home(); notify('房间已关闭或席位已释放。'); return
    }
    if (previous!==view.phase) storeTicket(session,view)
    const started = previous==='lobby' || (previous!=='' && view.matchRev!==matchRev)
    matchRev = view.matchRev
    if (battle && (view.phase==='lobby' || started)) {
      battle.destroy(); battle = undefined
    }
    previous=view.phase
    if (view.phase==='lobby') {
      if (!screen.isConnected) app.append(screen)
      lobby(screen,session,view,send)
    }
    else if (!battle) {
      screen.remove()
      battle = mountBattle(app,{pack:session.pack,token:session.token,notify,send,exit:home,started},view)
    } else battle.update(view)
  }
  cleanup = ()=>{ channel.close(); battle?.destroy() }
  render(session.view)
  void channel.poll()
}

async function init() {
  try { addresses=(await api<{urls:string[]}>('info')).urls } catch(e){report(e)}
  if (inviteCode) {
    history.replaceState(null,'',location.pathname)
    const existing = tickets().find(t=>t.code===inviteCode)
    if (existing) { historyScreen(); notify('本机已有这个房间的席位，可直接进入。'); return }
    await roomForm('join'); return
  }
  let token = ''
  try { token = sessionStorage.getItem(seats) || '' } catch { /* storage denied */ }
  const seat = tickets().find(t=>t.token===token)
  if(seat) {
    try { enter(await resume(seat.code,seat.token)); return } catch(e){ report(e) }
  }
  home()
}
void init()
