import './workshop.css'
import { emblem } from './art'
import { confirmAction, el } from './shell'
import type { CardDef, Cleanup, CountryDef, Pack, UnitDef, WorkshopContext } from './types'
import {
  actionButton, filePicker, field, multiline, note, numberInput, textInput,
} from './workshop/dom'
import {
  BRANCH_LABEL, KIND_LABEL, MODE_LABEL, deepClone, newCard, newCountry, newUnit,
} from './workshop/model'
import type { FormHandle } from './workshop/forms'
import { cardForm, countryForm, sectionBox, unitForm } from './workshop/forms'
import { readEntityFile, readPackFile, saveEntityFile, savePackFile } from './workshop/io'

type Tab = 'overview' | 'unit' | 'card' | 'country'

const ENTITY_KINDS = { unit: 'unit', card: 'card', country: 'country' } as const

interface State {
  draft: Pack
  tab: Tab
  selected: Record<'unit' | 'card' | 'country', number | null>
  dirty: boolean
}

export function mountWorkshop(root: HTMLElement, ctx: WorkshopContext): Cleanup {
  const state: State = {
    // Never re-normalise an opening draft: a valid imported pack must survive
    // byte-for-byte (ids, fees, embedded images, repeated start cards, matrices).
    draft: deepClone(ctx.draft),
    tab: 'overview',
    selected: { unit: null, card: null, country: null },
    dirty: false,
  }

  root.replaceChildren()
  root.classList.add('wf-workshop')

  const bar = el('header', 'wf-ws-bar')
  const back = actionButton('← 规则库', () => leave(), 'quiet')
  const heading = el('div', 'wf-ws-heading')
  const title = el('div', 'wf-ws-kicker', 'WORKSHOP / 规则工坊')
  const packName = el('h1', 'wf-ws-h1')
  heading.append(title, packName)
  const barActions = el('div', 'wf-ws-bar-actions')
  const status = el('span', 'wf-ws-status')
  const validateBtn = actionButton('校验规则', () => void runValidate(), 'primary')
  const importBtn = actionButton('导入规则包', () => packImport.click(), 'quiet')
  const exportBtn = actionButton('导出规则包', () => { exportPack() }, 'quiet')
  const packImport = filePicker('.json,application/json', file => void importPack(file))
  barActions.append(status, validateBtn, importBtn, exportBtn, packImport)
  bar.append(back, heading, barActions)

  const body = el('div', 'wf-ws-body')
  const nav = el('nav', 'wf-ws-tabs')
  const stage = el('div', 'wf-ws-stage')
  const listPanel = el('aside', 'wf-ws-list')
  const editor = el('main', 'wf-ws-editor')
  stage.append(listPanel, editor)
  body.append(nav, stage)
  root.append(bar, body)

  let active: FormHandle | null = null
  let saveTimer = 0

  /* ---------------- persistence ---------------- */
  const exportPack = () => {
    try { savePackFile(state.draft) } catch { ctx.notify('导出失败，请重试。') }
  }
  const setStatus = () => {
    status.textContent = state.dirty ? '有未保存修改' : '已自动保存'
    status.classList.toggle('wf-ws-status-dirty', state.dirty)
  }
  let editVersion = 0
  const flush = async () => {
    if (saveTimer) { window.clearTimeout(saveTimer); saveTimer = 0 }
    if (!state.dirty) return true
    const version = editVersion
    status.textContent = '正在保存…'
    try {
      await ctx.save(deepClone(state.draft))
      if (editVersion !== version) return false
      state.dirty = false
      setStatus()
      return true
    } catch {
      status.textContent = '本地保存失败'
      ctx.notify('本地保存失败，请检查存储空间，并立即导出备份。')
      return false
    }
  }
  const scheduleSave = () => {
    editVersion++
    state.dirty = true
    setStatus()
    if (saveTimer) window.clearTimeout(saveTimer)
    saveTimer = window.setTimeout(() => void flush(), 300)
  }

  /* ---------------- validation ---------------- */
  const localIssues = (): string[] => {
    const issues: string[] = []
    const d = state.draft
    if (!d.countries.length) issues.push('至少需要一个国家。')
    const capturable = d.units.some(u => u.mode === 'normal' && u.capture && u.movement.trim())
    if (!capturable) issues.push('至少需要一个“常规 + 可攻陷 + 可移动”的单位。')
    const uids = new Set(d.units.map(u => u.uid))
    for (const u of d.units) {
      for (const t of u.targets) if (!uids.has(t)) issues.push(`单位「${u.name}」的攻击目标引用了不存在的单位 ${t}。`)
      for (const c of u.cargo) if (!uids.has(c)) issues.push(`单位「${u.name}」的运输清单引用了不存在的单位 ${c}。`)
    }
    const zids = new Set(d.cards.map(c => c.zid))
    const cids = new Set(d.countries.map(c => c.cid))
    for (const c of d.cards) if (c.country !== null && !cids.has(c.country)) issues.push(`战术牌「${c.name}」属于不存在的国家 ${c.country}。`)
    for (const c of d.countries) for (const z of c.cards) if (!zids.has(z)) issues.push(`国家「${c.name}」的起始牌引用了不存在的战术牌 ${z}。`)
    return issues
  }
  const runValidate = async () => {
    validateBtn.disabled = true
    try {
      if (!await flush()) return
      await ctx.validate(deepClone(state.draft))
      ctx.notify('校验通过，可以用于开局。')
    } catch (error) {
      ctx.notify(error instanceof Error ? error.message : '校验失败。')
    } finally {
      validateBtn.disabled = false
    }
  }

  /* ---------------- import / export ---------------- */
  const importPack = async (file: File) => {
    try {
      const pack = await readPackFile(file)
      await ctx.validate(pack)
      if (!bar.isConnected) return
      const hasContent = state.draft.units.length + state.draft.cards.length + state.draft.countries.length > 0
      if (!hasContent) { adopt(pack); ctx.notify('规则包已导入。'); return }
      confirmAction('导入规则包会覆盖当前草稿？', '当前「' + (state.draft.name.trim() || '未命名规则') + '」的内容将被文件中的规则替换，建议先导出备份。', '覆盖导入', () => {
        adopt(pack)
        ctx.notify('规则包已导入。')
      })
    } catch (error) {
      ctx.notify(error instanceof Error ? error.message : '导入失败，请检查文件。')
    }
  }
  const adopt = (pack: Pack) => {
    state.draft = pack
    state.selected = { unit: null, card: null, country: null }
    state.tab = 'overview'
    scheduleSave()
    renderNav()
    renderStage()
  }

  /* ---------------- navigation ---------------- */
  const tabs: ReadonlyArray<{ id: Tab; label: string }> = [
    { id: 'overview', label: '概览' },
    { id: 'unit', label: '单位' },
    { id: 'card', label: '战术牌' },
    { id: 'country', label: '国家' },
  ]
  const countOf = (tab: Tab): number => tab === 'unit' ? state.draft.units.length : tab === 'card' ? state.draft.cards.length : tab === 'country' ? state.draft.countries.length : 0

  const renderNav = () => {
    packName.textContent = state.draft.name.trim() || '未命名规则'
    nav.replaceChildren()
    for (const tab of tabs) {
      const count = tab.id === 'overview' ? 0 : countOf(tab.id)
      const node = el('button', `wf-ws-tab${state.tab === tab.id ? ' wf-ws-tab-on' : ''}`)
      node.type = 'button'
      node.append(el('span', 'wf-ws-tab-label', tab.label))
      if (count) node.append(el('span', 'wf-ws-tab-count', String(count)))
      node.addEventListener('click', () => { if (state.tab !== tab.id) { state.tab = tab.id; renderNav(); renderStage() } })
      nav.append(node)
    }
  }

  const entityName = (kind: 'unit' | 'card' | 'country') => {
    if (kind === 'unit') return state.draft.units.find(u => u.uid === state.selected.unit)?.name
    if (kind === 'card') return state.draft.cards.find(c => c.zid === state.selected.card)?.name
    return state.draft.countries.find(c => c.cid === state.selected.country)?.name
  }

  const renderList = () => {
    listPanel.replaceChildren()
    if (state.tab === 'overview') return
    const kind = state.tab as 'unit' | 'card' | 'country'
    const add = actionButton(`＋ 新建${KIND_LABEL[kind]}`, () => addEntity(kind), 'primary')
    const head = el('div', 'wf-ws-list-head')
    head.append(el('div', 'wf-ws-list-title', KIND_LABEL[kind]), add)
    listPanel.append(head)
    const items = el('div', 'wf-ws-items')
    const list = kind === 'unit' ? state.draft.units : kind === 'card' ? state.draft.cards : state.draft.countries
    if (!list.length) {
      items.append(note(`还没有${KIND_LABEL[kind]}，点击上方按钮新建。`, 'info'))
    }
    for (const item of list) {
      const id = kind === 'unit' ? (item as UnitDef).uid : kind === 'card' ? (item as CardDef).zid : (item as CountryDef).cid
      const on = state.selected[kind] === id
      const node = el('button', `wf-ws-item${on ? ' wf-ws-item-on' : ''}`)
      node.type = 'button'
      const thumb = el('img', 'wf-ws-item-thumb')
      thumb.alt = ''
      const unit = kind === 'unit' ? item as UnitDef : null
      const country = kind === 'country' ? item as CountryDef : null
      const card = kind === 'card' ? item as CardDef : null
      thumb.src = (unit?.icon || card?.art || country?.icon) || emblem(kind === 'unit' ? (unit!.mode === 'normal' ? unit!.branch : unit!.mode) : kind === 'country' ? 'flag' : 'card', id)
      const text = el('div', 'wf-ws-item-text')
      text.append(el('span', 'wf-ws-item-name', item.name || '未命名'))
      let meta = ''
      if (unit) meta = `${MODE_LABEL[unit.mode]} · ${BRANCH_LABEL[unit.branch]} · 费用 ${unit.cost}`
      else if (card) meta = `${card.cost} 费用 · ${card.copies} 张 · ${card.country === null ? '通用' : '专属'}`
      else if (country) meta = `${country.fee} 初始费用 · ${country.lines.map(t => t === 'land' ? '陆' : '海').join('')}`
      text.append(el('span', 'wf-ws-item-meta', meta))
      if (id === undefined) continue
      node.append(thumb, text)
      node.addEventListener('click', () => { state.selected[kind] = id; renderList(); renderEditor() })
      items.append(node)
    }
    listPanel.append(items)
  }

  const addEntity = (kind: 'unit' | 'card' | 'country') => {
    if (kind === 'unit') {
      const unit = newUnit(state.draft)
      state.draft.units.push(unit)
      state.selected.unit = unit.uid
    } else if (kind === 'card') {
      const card = newCard(state.draft)
      state.draft.cards.push(card)
      state.selected.card = card.zid
    } else {
      const country = newCountry(state.draft)
      state.draft.countries.push(country)
      state.selected.country = country.cid
    }
    scheduleSave()
    renderNav(); renderList(); renderEditor()
  }

  const deleteEntity = (kind: 'unit' | 'card' | 'country') => {
    const label = entityName(kind)
    confirmAction(`删除这个${KIND_LABEL[kind]}？`, `「${label || '未命名'}」将被移除，相关引用会自动清理。`, '删除', () => {
      if (kind === 'unit') {
        const id = state.selected.unit
        state.draft.units = state.draft.units.filter(u => u.uid !== id)
        for (const unit of state.draft.units) {
          unit.targets = unit.targets.filter(t => t !== id)
          unit.cargo = unit.cargo.filter(t => t !== id)
        }
        state.selected.unit = null
      } else if (kind === 'card') {
        const id = state.selected.card
        state.draft.cards = state.draft.cards.filter(c => c.zid !== id)
        for (const country of state.draft.countries) country.cards = country.cards.filter(z => z !== id)
        state.selected.card = null
      } else {
        const id = state.selected.country
        state.draft.countries = state.draft.countries.filter(c => c.cid !== id)
        for (const card of state.draft.cards) if (card.country === id) card.country = null
        state.selected.country = null
      }
      scheduleSave()
      renderNav(); renderList(); renderEditor()
      ctx.notify('已删除。')
    })
  }

  /* ---------------- editor ---------------- */
  const renderEditor = () => {
    active?.destroy()
    active = null
    editor.replaceChildren()
    if (state.tab === 'overview') { editor.append(overview()); return }
    const kind = state.tab as 'unit' | 'card' | 'country'
    const list = kind === 'unit' ? state.draft.units : kind === 'card' ? state.draft.cards : state.draft.countries
    const id = state.selected[kind]
    const item = list.find(entry => (kind === 'unit' ? (entry as UnitDef).uid : kind === 'card' ? (entry as CardDef).zid : (entry as CountryDef).cid) === id)
    if (!item) {
      editor.append(el('div', 'wf-ws-empty', `从左侧选择一个${KIND_LABEL[kind]}，或新建一个。`))
      return
    }
    const host = {
      pack: state.draft,
      touch: () => { scheduleSave(); renderList() },
      rerender: () => { scheduleSave(); renderList(); renderEditor() },
    }
    let form: FormHandle
    if (kind === 'unit') form = unitForm(item as UnitDef, host)
    else if (kind === 'card') form = cardForm(item as CardDef, host)
    else form = countryForm(item as CountryDef, host)
    active = form
    const wrap = el('div', 'wf-ws-editor-inner')
    const toolbar = el('div', 'wf-ws-editor-tools')
    const entityLabel = KIND_LABEL[kind]
    toolbar.append(
      actionButton('导出此实体', () => exportEntity(kind), 'quiet'),
      actionButton('导入覆盖', () => importEntity(kind), 'quiet'),
      actionButton('删除', () => deleteEntity(kind), 'danger'),
    )
    const head = el('div', 'wf-ws-editor-head')
    head.append(el('div', 'wf-ws-editor-kind', entityLabel), toolbar)
    wrap.append(head, form.root)
    editor.append(wrap)
    form.activate()
  }

  const exportEntity = (kind: 'unit' | 'card' | 'country') => {
    const id = state.selected[kind]
    const list = kind === 'unit' ? state.draft.units : kind === 'card' ? state.draft.cards : state.draft.countries
    const item = list.find(entry => (kind === 'unit' ? (entry as UnitDef).uid : kind === 'card' ? (entry as CardDef).zid : (entry as CountryDef).cid) === id)
    if (!item) return
    try { saveEntityFile(kind, item, `${item.name || KIND_LABEL[kind]}`) } catch { ctx.notify('导出失败，请重试。') }
  }

  const importEntity = (kind: 'unit' | 'card' | 'country') => {
    const id = state.selected[kind]
    const picker = filePicker('.json,application/json', async file => {
      try {
        const incoming = await readEntityFile(file, kind)
        if (!bar.isConnected || state.tab !== kind || id !== state.selected[kind]) return
        const list = kind === 'unit' ? state.draft.units : kind === 'card' ? state.draft.cards : state.draft.countries
        const index = list.findIndex(entry => (kind === 'unit' ? (entry as UnitDef).uid : kind === 'card' ? (entry as CardDef).zid : (entry as CountryDef).cid) === id)
        if (index < 0) throw new Error('请先选择一个要覆盖的条目。')
        // Preserve the local ID so existing references keep pointing at the same entity.
        if (!incoming) throw new Error('文件内容为空。')
        if (kind === 'unit') { (incoming as UnitDef).uid = id as number; state.draft.units[index] = incoming as UnitDef }
        else if (kind === 'card') { (incoming as CardDef).zid = id as number; state.draft.cards[index] = incoming as CardDef }
        else { (incoming as CountryDef).cid = id as number; state.draft.countries[index] = incoming as CountryDef }
        scheduleSave()
        renderList(); renderEditor()
        ctx.notify('已用文件内容覆盖当前条目。')
      } catch (error) {
        ctx.notify(error instanceof Error ? error.message : '导入失败。')
      } finally {
        picker.remove()
      }
    })
    picker.oncancel = () => picker.remove()
    bar.append(picker)
    picker.click()
  }

  /* ---------------- overview ---------------- */
  const overview = (): HTMLElement => {
    const wrap = el('div', 'wf-ws-form')
    const head = el('div', 'wf-ws-intro')
    const text = el('div')
    text.append(el('div', 'wf-ws-kicker', 'PACK / 规则'), el('h2', 'wf-ws-h2', '规则概览'))
    head.append(text)
    wrap.append(head)

    const meta = el('div', 'wf-ws-grid')
    meta.append(
      field('规则名称', textInput(state.draft.name, value => { state.draft.name = value; packName.textContent = value.trim() || '未命名规则'; scheduleSave() }, { max: 120, placeholder: '例如：我的战棋规则' }), '最多 120 字，可留空'),
      field('作者', textInput(state.draft.author, value => { state.draft.author = value; scheduleSave() }, { max: 200, placeholder: '多位作者用逗号分隔' }), '最多 200 字，可留空'),
    )
    const desc = field('简介', multiline(state.draft.description, value => { state.draft.description = value; scheduleSave() }, { rows: 4, max: 4000, placeholder: '这份规则的玩法与改动说明。' }), '最多 4000 字，可留空')
    desc.classList.add('wf-ws-wide')
    meta.append(desc)
    wrap.append(sectionBox('规则信息', meta))

    const stats = el('div', 'wf-ws-stats')
    const stat = (label: string, value: string) => {
      const cardEl = el('div', 'wf-ws-stat')
      cardEl.append(el('span', 'wf-ws-stat-value', value), el('span', 'wf-ws-stat-label', label))
      return cardEl
    }
    stats.append(stat('国家', String(state.draft.countries.length)), stat('单位', String(state.draft.units.length)), stat('战术牌', String(state.draft.cards.length)))
    wrap.append(sectionBox('规模', stats))

    const checklist = el('div', 'wf-ws-checklist')
    const issues = localIssues()
    if (!issues.length) checklist.append(note('结构检查通过。点击顶部「校验规则」由服务端做最终校验。', 'info'))
    else for (const issue of issues) checklist.append(note(issue, 'warn'))
    const actions = el('div', 'wf-ws-row')
    actions.append(actionButton('校验规则', () => void runValidate(), 'primary'), actionButton('导出规则包', () => exportPack()), actionButton('导入规则包', () => packImport.click()))
    checklist.append(actions)
    wrap.append(sectionBox('发布前检查', checklist))

    wrap.append(note('草稿会自动保存在此浏览器。清除网站数据或换设备前，请先导出备份。规则创建后无法在开局中途修改。', 'info'))
    return wrap
  }

  const renderStage = () => {
    stage.classList.toggle('wf-ws-stage-wide', state.tab === 'overview')
    renderList()
    renderEditor()
  }

  /* ---------------- boot ---------------- */
  const leave = async () => {
    if (await flush() && bar.isConnected) ctx.exit()
  }
  renderNav()
  renderStage()
  setStatus()

  const onKey = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || document.querySelector('dialog[open]')) return
    const target = event.target
    const editable = target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))
    if (editable) { (target as HTMLElement).blur(); return }
    leave()
  }
  const onVisibility = () => { if (document.visibilityState === 'hidden' && state.dirty) void flush() }
  const onUnload = (event: BeforeUnloadEvent) => {
    if (state.dirty) { event.preventDefault(); event.returnValue = true }
  }
  document.addEventListener('keydown', onKey)
  document.addEventListener('visibilitychange', onVisibility)
  window.addEventListener('beforeunload', onUnload)

  return () => {
    if (saveTimer) window.clearTimeout(saveTimer)
    document.removeEventListener('keydown', onKey)
    document.removeEventListener('visibilitychange', onVisibility)
    window.removeEventListener('beforeunload', onUnload)
    active?.destroy()
    root.classList.remove('wf-workshop')
    root.replaceChildren()
  }
}
