/** npm run test:ui after building. Uses a separate SQLite file and a loopback-only server. */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright'

const root = resolve(process.env.WARFLAG_ROOT || '.')
const exe = process.env.WARFLAG_PYTHON || 'python'
const channel = process.env.WARFLAG_CHANNEL || (process.platform==='win32'?'msedge':undefined)
await mkdir('artifacts',{recursive:true})
const work = await mkdtemp(resolve('artifacts','play-'))
const db = resolve(work,'sessions.sqlite3')
const probe = createServer()
probe.listen(0,'127.0.0.1'); await once(probe,'listening')
const port = probe.address().port
await new Promise(resolve=>probe.close(resolve))
const url = `http://127.0.0.1:${port}`
let child, browser
const errors = []
async function launch() {
  child = spawn(exe,['-X','utf8','-B','launch.py','--no-browser','--db',db,'--host','127.0.0.1','--port',String(port)],{cwd:root,stdio:'inherit'})
  for(let attempt=0;attempt<80;attempt++) {
    if(child.exitCode!==null) throw new Error(`Game server exited: ${child.exitCode}`)
    try { if((await fetch(url+'/api/info')).ok) return } catch { /* Wait for the local socket. */ }
    await delay(175)
  }
  throw new Error('Game server did not become ready')
}
async function stop() {
  if(child?.exitCode===null && child.signalCode===null) {
    const closed=once(child,'exit'); child.kill(); await closed
  }
}
async function page(width,height,touch=false) {
  const ctx = await browser.newContext({viewport:{width,height},hasTouch:touch,isMobile:touch,acceptDownloads:true,locale:'zh-CN'})
  const p = await ctx.newPage()
  p.setDefaultTimeout(7000)
  p.on('pageerror',e=>errors.push(e.message))
  return p
}
const btn=(p,name)=>p.getByRole('button',{name,exact:true})
const shot=async(p,name)=>{
  await p.screenshot({path:resolve(work,`${name}.png`),animations:'disabled'})
  const spill=await p.evaluate(()=>document.documentElement.scrollWidth - window.innerWidth)
  assert.ok(spill<=1,`Unexpected ${spill}px horizontal scroll on ${name}`)
  const issues=await p.evaluate(()=>{
    const scrollable=el=>el.clientHeight && el.scrollHeight>el.clientHeight+1 && /auto|scroll/.test(getComputedStyle(el).overflowY)
    const errors=[]
    for(const el of document.querySelectorAll('#app *')) {
      if(!scrollable(el)) continue
      for(let parent=el.parentElement;parent;parent=parent.parentElement) {
        if(scrollable(parent)) errors.push(`Nested scroll: ${parent.className} > ${el.className}`)
      }
      if(el.closest('.bf-frame')) errors.push(`Scrolling battle region: ${el.className}`)
    }
    for(const el of document.querySelectorAll('.bf-cell,.bf-tray button,.bf-tab,.bf-action-buttons button')) {
      const r=el.getBoundingClientRect()
      if(r.width && (r.left < -1 || r.right > innerWidth+1 || r.top < -1 || r.bottom > innerHeight+1)) errors.push(`Clipped: ${el.className}`)
    }
    return errors
  })
  assert.deepEqual(issues,[],name)
}
const seat=async p=>p.evaluate(()=>JSON.parse(localStorage.getItem('warflag.seats.v1'))[0])
async function blankWorkshop() {
  const p=await page(390,844,true)
  await p.goto(url)
  await btn(p,'规则工坊').tap(); await btn(p,'＋ 新建规则').tap()
  await p.getByPlaceholder('例如：我的战棋规则').fill('触摸屏自制包')
  await shot(p,'blank-phone')
  const tab=async label=>p.locator('.wf-ws-tab').filter({hasText:label}).tap()
  await tab('单位'); await btn(p,'＋ 新建单位').tap()
  await p.getByPlaceholder('例如：步兵').fill('轻骑兵')
  await shot(p,'unit-phone')
  await p.locator('.wf-ws-subtab').filter({hasText:'移动范围'}).tap()
  const cell = col => p.locator(`.wf-ws-cell[data-row="0"][data-col="${col}"]:visible`)
  await p.locator('[data-brush="0"]').tap()
  await cell(1).tap()
  await p.getByLabel('自定义费用').fill('1234')
  await cell(2).tap()
  const global = p.getByRole('checkbox',{name:'全图任意位置'})
  await global.check()
  await p.getByRole('textbox',{name:'全图移动费用'}).fill('0')
  await global.uncheck()
  assert.equal(await cell(1).textContent(),'0')
  assert.equal(await cell(2).textContent(),'1234')
  await shot(p,'movement-costs')
  await p.locator('.wf-ws-subtab').filter({hasText:'属性标记'}).tap()
  const canCapture=p.getByRole('checkbox',{name:/可攻陷单位/})
  if(!(await canCapture.isChecked())) await canCapture.check()
  await p.locator('.wf-ws-subtab').filter({hasText:'效果积木'}).tap()
  await p.locator('.wf-blocks__bar-actions').getByText('＋ 新建事件').tap()
  await p.locator('.wf-blocks__palette').getByText('费用增减',{exact:true}).tap()
  await p.locator('.wf-block').first().scrollIntoViewIfNeeded()
  await shot(p,'blocks-phone')
  await btn(p,'AI 生成').tap()
  await p.getByLabel('BaseURL').fill('https://model.example/v1')
  await p.getByLabel('modelId').fill('demo-model')
  await p.getByLabel('API Key').fill('mock-only-token')
  await p.getByLabel('效果描述').fill('部署后己方抽两张牌')
  let responseBody = 'not JSON'
  await p.route('https://model.example/v1/chat/completions', async route=>{
    const req=route.request()
    assert.equal(req.headers().authorization,'Bearer mock-only-token')
    assert.equal(req.postDataJSON().model,'demo-model')
    assert.equal(req.postDataJSON().messages.at(-1).content,'部署后己方抽两张牌')
    await route.fulfill({json:{choices:[{message:{content:responseBody}}]}})
  })
  await btn(p,'生成预览').tap()
  await p.getByText(/未返回完整的 JSON/).waitFor()
  assert.ok(!(await btn(p,'确认追加').isVisible()))
  responseBody=JSON.stringify({hooks:[{event:'deploy',when:'after',scope:'unit',blocks:[{op:'draw',target:'self',value:2}]}]})
  await btn(p,'生成预览').tap()
  await btn(p,'确认追加').waitFor()
  await shot(p,'ai-preview')
  await btn(p,'确认追加').tap()
  await tab('战术牌');await btn(p,'＋ 新建战术牌').tap()
  await p.getByPlaceholder('例如：发展').fill('战术演习')
  await tab('国家');await btn(p,'＋ 新建国家').tap()
  await p.getByPlaceholder('例如：中国').fill('测试联邦')
  await shot(p,'country-phone')
  await tab('单位')
  await p.getByLabel('属于').selectOption('0')
  await p.locator('.wf-ws-choose').tap()
  const drawer=p.locator('.wf-ws-drawer[open]')
  assert.match(await drawer.locator('.wf-ws-item[aria-pressed=true]').textContent(),/测试联邦专属/)
  await shot(p,'unit-drawer-phone')
  await btn(p,'＋ 新建单位').tap()
  await p.getByPlaceholder('例如：步兵').fill('通用侦察兵')
  await p.locator('.wf-ws-choose').tap()
  await drawer.locator('.wf-ws-item').filter({hasText:'轻骑兵'}).tap()
  assert.equal(await p.getByLabel('属于').inputValue(),'0')
  const [response] = await Promise.all([
    p.waitForResponse(r=>r.url().endsWith('/validate')),
    btn(p,'校验规则').first().tap(),
  ])
  assert.ok(response.ok(),await response.text())
  const pack=await downloaded(p,btn(p,'导出规则包').first(),'blank-edited.json')
  assert.equal(pack.units[0].hooks[0].blocks[0].op,'fee')
  assert.equal(pack.units[0].hooks[1].blocks[0].op,'draw')
  assert.ok(!JSON.stringify(pack).includes('mock-only-token'))
  assert.equal(pack.units[0].name,'轻骑兵')
  assert.equal(pack.units[0].country,0)
  assert.equal(pack.units[1].country,null)
  assert.match(pack.units[0].movement,/^x, 0, 1234/)
  assert.equal(pack.countries[0].name,'测试联邦')
  assert.equal(pack.cards[0].name,'战术演习')
  await tab('国家'); await btn(p,'删除').tap()
  await btn(p.locator('dialog[open]'),'删除').tap()
  await tab('单位')
  assert.equal(await p.getByLabel('属于').inputValue(),'')
  const cleared=await downloaded(p,btn(p,'导出此实体'),'unit-unlinked.json')
  assert.equal(cleared.data.country,null)
  await p.context().close()
}
async function downloaded(p, locator, name) {
  const waiting=p.waitForEvent('download')
  await locator.click()
  const file=await waiting
  await file.saveAs(resolve(work,name))
  return JSON.parse(await readFile(resolve(work,name),'utf8'))
}
async function defaultEffects(p,pack) {
  const block=op=>p.locator(`.wf-block[data-op="${op}"]`)
  const values=controls=>controls.evaluateAll(nodes=>nodes.map(node=>node.value))
  const effects=()=>p.locator('.wf-ws-subtab').filter({hasText:'效果积木'}).click()
  const actions=p.locator('.wf-blocks__bar-actions')
  const exportHooks=name=>downloaded(p,btn(actions,'导出'),name)
  const importHooks=async name=>{
    const [picker]=await Promise.all([p.waitForEvent('filechooser'),btn(actions,'导入').click()])
    const [validation]=await Promise.all([
      p.waitForResponse(r=>r.url().endsWith('/validate-entity')),
      picker.setFiles(resolve(work,name)),
    ])
    assert.ok(validation.ok(),await validation.text())
  }
  const edited=structuredClone(pack)
  const plan=edited.cards.find(c=>c.zid===17)
  const recruit=edited.cards.find(c=>c.zid===9)
  assert.equal(plan.name,'五年计划')
  assert.equal(recruit.name,'关东募兵')
  await p.locator('.wf-ws-tab').filter({hasText:'战术牌'}).click()
  await p.locator('.wf-ws-item').filter({hasText:plan.name}).click()
  assert.equal(await p.getByLabel('特殊机制',{exact:true}).count(),0)
  await shot(p,'default-editor')
  await effects()
  const [income,choice]=plan.hooks[0].blocks
  assert.deepEqual([income.op,income.stat,income.mode,income.value,choice.op],['change','income','add',1,'choose'])
  assert.equal(await p.locator('select.wf-hook__event').inputValue(),'play')
  assert.equal(await block('change').locator('[data-param="stat"] select').inputValue(),'income')
  const amount=block('change').locator('[data-param="value"] input[type=number]')
  assert.equal(await amount.inputValue(),'1')
  const options=block('choose').locator(':scope > .wf-branch')
  assert.equal(await options.count(),3)
  assert.ok(await options.first().locator('input.wf-choice__label').isEditable())
  assert.deepEqual(await values(options.locator('input.wf-choice__label')),choice.options.map(o=>o.label))
  for(const [i,{body}] of choice.options.entries()) {
    const credits=options.nth(i).locator('.wf-block[data-op="credit"]')
    assert.equal(await credits.count(),[2,1,2][i])
    assert.deepEqual(await values(credits.locator('[data-param="uid"] select')),body.map(b=>String(b.uid)))
    assert.deepEqual(await values(credits.locator('[data-param="value"] input[type=number]')),body.map(b=>String(b.value)))
  }
  await amount.fill('2')
  income.value=2
  assert.deepEqual(await downloaded(p,btn(p,'导出规则包').first(),'default-edited.json'),edited)
  await block('change').scrollIntoViewIfNeeded()
  await shot(p,'default-plan')
  const planFile=await exportHooks('plan.hooks.json')
  assert.deepEqual(planFile,{version:1,kind:'hooks',data:plan.hooks})

  await p.locator('.wf-ws-item').filter({hasText:recruit.name}).click()
  await effects()
  assert.deepEqual(await values(p.locator('select.wf-hook__event')),['rules','play'])
  const price=p.locator('.wf-hook').first().locator('.wf-block[data-op="price"]')
  assert.equal(await price.locator('[data-param="basis"] select').inputValue(),'deployed')
  assert.equal(await price.locator('[data-param="factor"] input[type=number]').inputValue(),'1')
  assert.deepEqual((await values(block('quota').locator('[data-param="branch"] select'))).sort(),['air','land','sea'])
  assert.deepEqual(await values(block('quota').locator('input[type=number]')),['2','2','2'])
  assert.equal(await block('schedule').locator('[data-param="timing"] select').inputValue(),'everyStart')
  assert.equal(await block('schedule').locator('.wf-block[data-op="give"] input[type=number]').inputValue(),'3')
  assert.deepEqual(await exportHooks('recruit.hooks.json'),{version:1,kind:'hooks',data:recruit.hooks})

  // Replace visibly different hooks so a no-op import cannot pass the round trip.
  await importHooks('plan.hooks.json')
  await block('choose').waitFor()
  assert.equal(await amount.inputValue(),'2')
  assert.deepEqual(await exportHooks('plan-restored.hooks.json'),planFile)
  await importHooks('recruit.hooks.json')
  await price.waitFor()
  assert.deepEqual(await downloaded(p,btn(p,'导出规则包').first(),'default-restored.json'),edited)
}
async function defaultRules() {
  const p=await page(1280,800)
  await p.goto(url)
  await btn(p,'规则工坊').click()
  await btn(p,'复制默认规则').click()
  const pack=await downloaded(p,btn(p,'导出规则包').first(),'default.json')
  const source=new URL('../docs/other/默认规则.pack.json',import.meta.url)
  assert.deepEqual(pack,JSON.parse(await readFile(source,'utf8')))
  await defaultEffects(p,pack)
  await p.locator('.wf-ws-tab').filter({hasText:'概览'}).click()
  await p.getByPlaceholder('例如：我的战棋规则').fill('我的默认规则副本')
  await btn(p,'← 规则库').click()
  await p.getByRole('heading',{name:'我的默认规则副本'}).waitFor()
  await btn(p,'复制默认规则').click()
  assert.deepEqual(await downloaded(p,btn(p,'导出规则包').first(),'default-fresh.json'),pack)
  await btn(p,'← 规则库').click()
  await btn(p,'← 返回').click()
  await btn(p,'创建房间').click()
  assert.equal(await p.getByLabel('本局规则').inputValue(),'default')
  await p.getByPlaceholder('输入玩家名').fill('默认规则房主')
  await btn(p,'创建并选国家').click()
  await p.locator('.wf-country').first().waitFor()
  assert.equal((await seat(p)).title,pack.name)
  await btn(p,'查看规则').click()
  const images=p.locator('.wf-entry-icon')
  for(const [label,items] of [['国家',pack.countries],['单位',pack.units],['战术牌',pack.cards]]) {
    await btn(p,`${label} ${items.length}`).click()
    const sources=items.map(item=>item.icon ?? item.art)
    assert.ok(sources.length && sources.every(src=>src.startsWith('data:image/svg+xml')))
    assert.deepEqual(await images.evaluateAll(async imgs=>Promise.all(imgs.map(async img=>{
      await img.decode(); return img.src
    }))),sources)
    if(label==='单位') {
      const info=await p.locator('.wf-entry .wf-meta').allTextContents()
      assert.ok(items.some(u=>u.country!=null))
      for(const [i,unit] of items.entries()) {
        const restriction=unit.country==null?'通用':pack.countries.find(c=>c.cid===unit.country).name+'专属'
        assert.ok(info[i].includes(restriction),unit.name)
      }
      await shot(p,'default-units')
    }
  }
  for(const {back} of pack.countries) {
    assert.match(back,/^data:image\/svg\+xml/)
    await p.evaluate(async src=>{ const img=new Image(); img.src=src; await img.decode() },back)
  }
  await p.keyboard.press('Escape')
  const ticket = await seat(p)
  const guest = await page(390,844,true)
  await guest.goto(`${url}/?join=${ticket.code}`)
  await guest.getByPlaceholder('输入玩家名').fill('美国测试')
  await btn(guest,'加入房间').tap()
  await guest.locator('.wf-country').last().tap()
  await p.locator('.wf-seat').last().getByText('美国',{exact:true}).waitFor()
  await p.locator('.wf-country').first().click()
  await p.locator('.wf-opener select').selectOption('0')
  await btn(p,'开始对局').click()
  await guest.locator('.bf-option').first().waitFor()
  assert.deepEqual((await api(ticket)).decision.options,[])
  await guest.reload()
  await guest.locator('.bf-option').filter({hasText:'协助'}).tap()
  await guest.locator('.bf-decision').getByText(/剩 2 张/).waitFor()
  await shot(guest,'default-policy')
  await guest.locator('.bf-option').filter({hasText:'弃置'}).tap()
  await guest.locator('.bf-decision').getByText(/剩 1 张/).waitFor()
  await guest.locator('.bf-option').filter({hasText:'打出'}).tap()
  await p.locator('.bf-end').waitFor()
  await p.locator('.bf-tab[data-tab="hand"]').click()
  await p.locator('.bf-card[data-zid="10"]').click()
  await p.locator('.bf-action-buttons button').filter({hasText:'打出'}).click()
  await p.locator('.bf-option').filter({hasText:'剑'}).click()
  await p.locator('.bf-tab[data-tab="units"]').click()
  await p.locator('.bf-unitcard[data-uid="0"]').click()
  await p.locator('.bf-cell[data-pos="35"]').click()
  await p.locator('.bf-cell[data-pos="35"] .bf-piece').waitFor()
  await p.locator('.bf-cell[data-pos="35"]').click()
  await p.locator('.bf-skill').click()
  await p.locator('.bf-cell[data-pos="30"] .bf-piece').waitFor()
  assert.equal((await api(ticket)).players[0].fee,7)
  await shot(p,'default-battle')
  await guest.context().close()
  await p.context().close()
}
async function workshop(p) {
  await btn(p,'规则工坊').click()
  await btn(p,'复制机制演示').click()
  await p.locator('.wf-ws-bar').waitFor()
  await shot(p,'editor')
  const original=await (await fetch(url+'/api/demo')).json()
  const data=await downloaded(p,btn(p,'导出规则包').first(),'demo.json')
  for (const key of Object.keys(original)) {
    assert.ok(JSON.stringify(data[key]) === JSON.stringify(original[key]) ||
      (await import('node:util')).isDeepStrictEqual(data[key],original[key]), `Lossy editor round trip: ${key}`)
  }
  for(const label of ['国家','战术牌','单位']) {
    await p.locator('.wf-ws-tab').filter({hasText:label}).click()
    const sidebar=await p.locator('.wf-ws-list').boundingBox()
    const editor=await p.locator('.wf-ws-editor').boundingBox()
    assert.ok(sidebar && editor && sidebar.x+sidebar.width<=editor.x,`${label} sidebar must be beside the editor`)
    assert.equal(await p.locator('.wf-ws-item[aria-pressed=true]').count(),1)
  }
  const search=p.getByLabel('搜索名称或编号')
  await search.fill('#003')
  assert.equal(await p.locator('.wf-ws-item:visible').count(),1)
  await p.locator('.wf-ws-item').filter({hasText:'战斗机'}).click()
  await search.fill('')
  assert.equal(await p.locator('.wf-ws-item[aria-pressed=true] .wf-ws-item-name').textContent(),'战斗机')
  await shot(p,'unit')
  await p.locator('.wf-ws-subtab').filter({hasText:'效果积木'}).click()
  await p.locator('.wf-blocks').first().scrollIntoViewIfNeeded()
  assert.ok(await p.locator('.wf-block').count()>=3)
  await shot(p,'blocks')
  const entity = await downloaded(p,btn(p,'导出此实体'),'unit.json')
  assert.equal(entity.kind,'unit');assert.equal(entity.data.uid,3)
  await p.locator('.wf-blocks__bar-actions').getByText('＋ 新建事件').click()
  const updated=await downloaded(p,btn(p,'导出规则包').first(),'edited.json')
  assert.equal(updated.units.find(u=>u.uid===3).hooks.length,3)
  await btn(p,'← 规则库').click()
  await btn(p,'开房').waitFor()
  await p.reload(); await btn(p,'规则工坊').click()
  await btn(p,'编辑').click()
  const restored=await downloaded(p,btn(p,'导出规则包').first(),'restored.json')
  assert.deepEqual(restored.units[3].hooks,updated.units[3].hooks)
  await btn(p,'← 规则库').click()
  // Make the stack and asymmetric free move deterministic despite random draws.
  data.countries.at(-1).cards.push(6)
  data.units[0].movement=data.units[0].movement.replace('2','0').replace('2','1234')
  await p.locator('input[type=file]').first().setInputFiles({name:'demo.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(data))})
  await p.locator('.wf-ws-bar').waitFor()
  await btn(p,'← 规则库').click()
  await btn(p,'开房').nth(1).waitFor()
}
async function api(ticket,action) {
  const endpoint = `${url}/api/rooms/${ticket.code}`
  const headers = {Authorization:`Bearer ${ticket.token}`,'Content-Type':'application/json'}
  let res = await fetch(`${endpoint}/session`,{headers})
  assert.ok(res.ok,`session ${res.status}`)
  const {view} = await res.json()
  if(!action) return view
  const {cost:_,...command} = action
  res = await fetch(`${endpoint}/action`,{method:'POST',headers,body:JSON.stringify({rev:view.rev,action:command})})
  const data = await res.json()
  assert.ok(res.ok, `action ${action.type} failed: ${data.detail}`)
  return data
}
async function run() {
  await launch()
  browser = await chromium.launch({channel,headless:true})
  await defaultRules()
  await blankWorkshop()
  const a=await page(1440,900), b=await page(390,844,true)
  await a.goto(url)
  await btn(a,'创建房间').waitFor(); await shot(a,'home')
  await b.goto(url); await btn(b,'创建房间').waitFor(); await shot(b,'home-phone')
  await workshop(a)
  await btn(a,'开房').first().click()
  await a.getByPlaceholder('输入玩家名').fill('青方')
  await a.getByRole('checkbox',{name:/公开房间/}).check()
  await btn(a,'创建并选国家').click()
  await a.locator('.wf-country').first().waitFor()
  const ta=await seat(a)
  await btn(a,'公开中 · 改为私密').click()
  await btn(a,'私密 · 设为公开').waitFor()
  await b.goto(`${url}/?join=${ta.code}`)
  await b.getByPlaceholder('输入房主分享的房间码').waitFor()
  assert.equal(await b.getByPlaceholder('输入房主分享的房间码').inputValue(), ta.code)
  await btn(b,'← 返回').tap()
  await btn(b,'加入房间').tap()
  await b.getByText(/暂无公开房间/).waitFor()
  await btn(a,'私密 · 设为公开').click()
  await btn(a,'公开中 · 改为私密').waitFor()
  await btn(b,'刷新').tap()
  await b.locator('.wf-public-entry').getByText(ta.code).waitFor()
  await b.getByPlaceholder('输入玩家名').fill('赤方')
  await shot(b,'public-list')
  await b.locator('.wf-public-entry').tap()
  await b.locator('.wf-country').last().tap()
  await a.locator('.wf-seat').last().getByText('青空自治领').waitFor()
  await a.locator('.wf-country').first().click()
  const tb=await seat(b)
  assert.equal(tb.code,ta.code); assert.notEqual(tb.token,ta.token)
  await btn(a,'开始对局').waitFor(); await shot(a,'room'); await shot(b,'room-phone')
  await a.locator('.wf-opener select').selectOption('0')
  await btn(a,'开始对局').click()
  for (const p of [a,b]) await p.locator('#app > :not(.wf-shell)').waitFor()
  await a.locator('.ev-banner').getByText('我方先手').waitFor()
  await b.locator('.ev-banner').getByText('敌方先手').waitFor()
  await a.locator('.ev-banner').waitFor({state:'detached'})
  await shot(a,'board'); await shot(b,'board-phone')
  const [host,guest]=await Promise.all([api(ta),api(tb)])
  assert.equal(host.phase,'command'); assert.equal(host.rev,guest.rev)
  assert.equal(host.active,0)
  assert.equal(host.you,0); assert.equal(guest.you,1)
  assert.ok(!('hand' in host.players[1]) && !('deck' in guest))
  const demo = await (await fetch(url+'/api/demo')).json()
  for (const [p,view] of [[a,host],[b,guest]]) {
    assert.equal(await p.locator('.bf-towerslot').count(),0)
    const foe = view.players[1-view.you]
    const back = demo.countries.find(c=>c.cid===foe.cid).back
    assert.ok(back && await p.locator('.bf-back:visible:not(.bf-deck .bf-back)').evaluateAll((images,src)=>
      images.length>0 && images.every(img=>img.src===src && getComputedStyle(img).filter==='none'), back))
  }
  const [active,idle] = host.active ? [tb,ta]:[ta,tb]
  const before = await api(active)
  const deploy = before.legal.find(cmd=>cmd.type==='deploy' && cmd.uid===0 && cmd.pos<40)
  assert.ok(deploy,'The demo must allow first turn deployment')
  let playing=host.active?b:a
  const click=async loc=>playing===b?loc.tap():loc.click()
  const action=async (type,loc)=>{
    const [resp]=await Promise.all([
      playing.waitForResponse(r=>r.url().endsWith('/action') && r.request().postDataJSON().action.type===type),
      click(loc),
    ])
    assert.ok(resp.ok(),`UI: ${type} failed with ${resp.status()}`)
    const view = await resp.json()
    await playing.locator('.bf-frame:not(.bf-busy)').waitFor()
    return view
  }
  const choose = async selector=>{
    const tab = playing.locator(`.bf-tab[data-tab="${selector.startsWith('.bf-card')?'hand':'units'}"]`)
    if (await tab.getAttribute('aria-pressed') !== 'true') await click(tab)
    const target = playing.locator(selector).first()
    for(let i=0;i<10 && !(await target.isVisible());i++) await click(btn(playing,'下一页'))
    await click(target)
  }
  await choose('.bf-unitcard[data-uid="0"]')
  await shot(playing,'deploy')
  await btn(a,'属性').click()
  assert.equal(await a.locator('dialog .bf-matrix-move i').count(),25)
  assert.equal(await a.locator('dialog .bf-matrix-move i').nth(2).textContent(),'0')
  assert.equal(await a.locator('dialog .bf-matrix-attack .bf-mx-hit').count(),4)
  await shot(a,'deployment-details')
  await a.locator('dialog .bf-mx-long').click()
  await a.locator('dialog').getByText('移动费用 · 1234').waitFor()
  await btn(a,'关闭').click()
  let v = await action('deploy',playing.locator(`.bf-can-deploy[data-pos="${deploy.pos}"]`))
  assert.equal(v.pieces.length,1)
  const deployment=a.locator('.ev-current[data-kind="deploy"][data-side="mine"]')
  await deployment.locator('.ev-target').click()
  await a.locator('.ev-sheet .bf-matrix-move').waitFor()
  await a.locator('.ev-sheet .ev-object').last().click()
  await a.locator('.ev-sheet').getByText('当前费用').waitFor()
  await a.keyboard.press('Escape')
  await a.locator('.ev-sheet').waitFor({state:'detached'})
  const move = v.legal.find(cmd=>cmd.type==='move' && cmd.cost===0)
  assert.ok(move)
  await click(playing.locator(`[data-piece="${move.id}"]`).first())
  await shot(playing,'moving')
  const animations = [a,b].map(p=>p.waitForFunction(()=>document.querySelector('.bf-flight')?.getAnimations().some(anim=>anim.playState==='running')))
  v=await action('move',playing.locator(`.bf-can-move[data-pos="${move.pos}"]`))
  assert.equal(v.pieces[0].pos,move.pos)
  await Promise.all(animations)
  for (const p of [a,b]) await p.locator('.bf-flight,.bf-in-transit').first().waitFor({state:'detached'})
  v = await action('end',btn(playing,'结束回合'))
  await a.locator('.ev-banner').getByText('敌方回合').waitFor()
  assert.equal(v.turn,before.turn+1)
  assert.equal((await api(idle)).active,1-before.active)
  // Exercise the other input mode on the same board. Neither seat is scripted
  // to go first, so derive absolute positions from the current seat.
  playing=playing===a?b:a
  await playing.locator('.bf-end').waitFor()
  const sea=v.active===0?38:4, forward=v.active===0?-5:5
  const shore=sea+forward+(v.active===0?1:-1)
  const cell=pos=>playing.locator(`.bf-cell[data-pos="${pos}"]`)
  await b.locator(`[data-piece="${move.id}"]`).first().tap()
  const float = b.locator('.bf-floating')
  await float.waitFor()
  assert.equal(await float.locator('.bf-matrix-move i').nth(22).textContent(),'0')
  assert.ok(await float.evaluate(el=>el.getBoundingClientRect().top>=innerHeight/2))
  await shot(b,'portrait-enemy')
  await b.setViewportSize({width:320,height:568})
  await btn(b,'下一页情报').tap()
  await shot(b,'portrait-page-two')
  await float.locator('.bf-mx-long').tap()
  await float.getByText('移动费用 · 1234').waitFor()
  assert.ok(await float.evaluate(el=>{
    const panel=el.getBoundingClientRect(), matrix=el.querySelector('.bf-matrices').getBoundingClientRect()
    return panel.top>=innerHeight/2 && matrix.left>=panel.left && matrix.right<=panel.right && matrix.bottom<=panel.bottom
  }))
  await btn(b,'上一页情报').tap()
  await b.setViewportSize({width:390,height:844})
  await b.locator('.bf-head-meta').tap()
  await float.waitFor({state:'hidden'})
  await choose('.bf-unitcard[data-uid="5"]')
  assert.ok(await float.evaluate(el=>el.getBoundingClientRect().bottom<=innerHeight/2))
  assert.equal(await btn(b,'属性').count(),0)
  await btn(b,'关闭作战情报').tap()
  await float.waitFor({state:'hidden'})
  const fleet=await action('deploy',cell(sea))
  const ship=fleet.pieces.find(pc=>pc.pos===sea)
  await choose('.bf-unitcard[data-uid="0"]')
  await cell(sea).getByText('登舰').waitFor()
  const loaded=await action('deploy',cell(sea))
  const passenger=loaded.pieces.find(pc=>pc.carrier===ship.id)
  assert.ok(passenger)
  await click(cell(sea)); await click(playing.locator(`dialog [data-piece="${ship.id}"]`))
  const sailed=await action('move',cell(sea+forward))
  assert.equal(sailed.pieces.find(pc=>pc.id===passenger.id).pos,sea+forward)
  await click(cell(sea+forward))
  await click(playing.locator(`dialog [data-piece="${passenger.id}"]`))
  const landed=await action('move',cell(shore))
  assert.equal(landed.pieces.find(pc=>pc.id===passenger.id).carrier,null)
  assert.equal(landed.pieces.find(pc=>pc.id===passenger.id).pos,shore)
  const zid=landed.you===0?4:6
  await choose(`.bf-card[data-zid="${zid}"]`)
  const stack=playing.locator(`.bf-card[data-zid="${zid}"]`)
  const count=view=>view.hand.filter(id=>id===zid).length
  assert.equal(await stack.count(),1)
  assert.ok(count(landed)>=2)
  assert.equal(await stack.locator('.bf-card-count').textContent(),`×${count(landed)}`)
  await shot(playing,'hand-stack')
  const played=await action('play',zid===4?cell(shore):playing.getByRole('button',{name:/^打出（/}))
  assert.deepEqual(await stack.locator('.bf-card-count').allTextContents(),count(played)>1?[`×${count(played)}`]:[])
  await Promise.all([a,b].map(p=>p.locator('.ev-reveal .ev-card').waitFor()))
  await a.screenshot({path:resolve(work,'reveal.png')})
  await a.locator('.ev-reveal').waitFor({state:'detached'})
  await btn(b,'战报').tap()
  await shot(b,'report-phone')
  await b.locator('.ev-row[data-kind="play"] .ev-action').first().tap()
  await b.locator('.ev-sheet .ev-card').getByText(demo.cards.find(c=>c.zid===zid).name,{exact:true}).waitFor()
  await btn(b,'关闭').tap()
  const unload=b.locator('.ev-row[data-kind="disembark"]')
  await unload.locator('.ev-target').nth(1).tap()
  const object=b.locator('.ev-sheet .ev-object[aria-pressed=true]')
  assert.ok((await object.innerText()).endsWith(`#${ship.id}`))
  await b.locator('.ev-sheet .ev-object').first().tap()
  assert.ok((await object.innerText()).endsWith(`#${passenger.id}`))
  await b.locator('.ev-sheet .bf-matrices').waitFor()
  await shot(b,'report-detail')
  await btn(b,'关闭').tap()
  await btn(b,'较早一页').tap()
  await b.locator('.ev-latest').tap()
  await unload.waitFor()
  await b.locator('.ev-tab').filter({hasText:'弃牌堆'}).tap()
  await b.locator('.ev-row').first().tap()
  await b.locator('.ev-sheet .ev-card').waitFor()
  await btn(b,'关闭').tap()
  await b.locator('.bf-head .bf-mobile').tap()
  assert.ok(played.logs.some(line=>line.includes('结算战术牌')))
  if(zid===4) assert.equal(played.pieces.find(pc=>pc.id===passenger.id).hiddenUntil,played.turn+1)
  v=await api(active)
  await a.locator(`[data-piece="${passenger.id}"]`).waitFor()
  await shot(a,'fleet')
  await b.setViewportSize({width:844,height:390}); await shot(b,'board-landscape')
  const bottom=b.locator('.bf-board .bf-cell').last()
  await bottom.tap()
  const bottomVisible=await bottom.evaluate(node=>{
    const rect=node.getBoundingClientRect(), frame=node.closest('.bf-boardwrap').getBoundingClientRect()
    return rect.top>=frame.top-1 && rect.bottom<=frame.bottom+1 && rect.height>=28 && rect.bottom<=innerHeight
  })
  assert.ok(bottomVisible, 'Last row must be tappable in landscape')
  await shot(b,'landscape-bottom')
  await stop(); await launch()
  const after = await api(active)
  assert.equal(v.rev,after.rev); assert.deepEqual(after.pieces,v.pieces); assert.deepEqual(after.hand,v.hand)
  assert.deepEqual(after.logMeta,v.logMeta)
  await a.reload(); await a.locator('#app > :not(.wf-shell)').waitFor()
  const c=await page(1024,700)
  await c.goto(url); await btn(c,'继续对局').click(); await btn(c,'使用恢复码').click()
  await c.getByLabel('房间码').fill(tb.code); await c.getByLabel('个人恢复码').fill(tb.token)
  await btn(c,'恢复对局').click(); await c.locator('#app > :not(.wf-shell)').waitFor()
  assert.equal((await seat(c)).token,tb.token)
  const finished=await api(tb,{type:'resign'})
  assert.equal(finished.phase,'finished'); assert.equal(finished.winner,0)
  await a.getByText(/胜利|获胜|胜出/).first().waitFor()
  await shot(a,'result')
  await btn(a,'再来一局').click()
  await b.locator('.wf-room').waitFor()
  await a.locator('.wf-opener select').selectOption('1')
  await btn(a,'开始对局').click()
  await b.locator('.bf-end').waitFor()
  assert.equal((await api(ta)).pieces.length,0)
  await b.locator('#toast').waitFor({state:'hidden'})
  for(const [width,height] of [[979,555],[844,390],[568,320],[320,568],[390,844]]) {
    await b.setViewportSize({width,height})
    await shot(b,`rematch-${width}`)
    if (width===979 || width===844 || width===390) assert.equal(await b.locator('.bf-unitcard:visible').count(),8)
  }
  await b.locator('.bf-unitcard[data-uid="0"]').tap()
  await shot(b,'touch-deploy')
  await b.locator('.bf-can-deploy').first().tap()
  await b.locator('.bf-piece').first().waitFor()
  assert.equal((await api(tb)).active,1)
  assert.equal((await api(ta)).pieces.length,1)
  assert.equal((await seat(b)).code,ta.code)
  const tower = demo.units.find(unit=>unit.mode==='tower')
  await choose(`.bf-unitcard[data-uid="${tower.uid}"]`)
  assert.equal(await b.locator('.bf-towerslot img').count(),0)
  assert.equal(await b.locator('.bf-floating .bf-mx-hit').count(),2)
  const target = b.locator('.bf-home-line .bf-slot-deploy').first()
  const pos = Number(await target.getAttribute('data-pos'))
  await shot(b,'tower-deploy')
  await action('deploy',target)
  await a.locator('.bf-away-line .bf-slot-filled').waitFor()
  for (const [p,edge] of [[a,0.25],[b,0.75]]) {
    assert.equal(await p.locator('.bf-towerslot').count(),1)
    const box = await p.locator('.bf-board').boundingBox()
    const slot = await p.locator(`.bf-towerslot[data-pos="${pos}"]`).boundingBox()
    const x = (pos-44)%5
    assert.ok(Math.abs(slot.y+slot.height/2-(box.y+box.height*edge))<2)
    assert.ok(Math.abs(slot.x+slot.width/2-(box.x+box.width*((p===a?x:4-x)+0.5)/5))<2)
    assert.equal(await p.locator('.bf-strips .bf-towerslot').count(),0)
  }
  await shot(a,'tower-board')
  assert.deepEqual(errors,[])
  console.log('UI: workshop, mocked AI, invites, public rooms, card backs, portrait details, mirrored towers, gameplay, reports, restart, recovery and rematch passed.')
}
try {await run()}
catch(e) {
  console.error('Screenshots:',work,'Browser errors:',errors)
  for (const [i,ctx] of (browser?.contexts()||[]).entries()) {
    const p=ctx.pages()[0]
    if(p) await p.screenshot({path:resolve(work,`error-${i}.png`)}).catch(()=>{})
  }
  throw e
} finally { await browser?.close(); await stop(); console.log('Test folder:',work) }
