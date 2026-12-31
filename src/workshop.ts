import './workshop.css'
import { emblem } from './art'
import { migratePack } from './legacy'
import { confirmAction, el } from './shell'
import type { CardDef, Cleanup, CountryDef, Pack, UnitDef, WorkshopContext } from './types'
import {
  actionButton, filePicker, field, multiline, note, textInput,
} from './workshop/dom'
import {
  BRANCH_LABEL, KIND_LABEL, MODE_LABEL, deepClone, newCard, newCountry, newUnit,
} from './workshop/model'
import type { FormHandle } from './workshop/forms'
import { cardForm, countryForm, unitForm } from './workshop/forms'
import { readEntityFile, readPackFile, saveEntityFile, savePackFile } from './workshop/io'

type Tab = 'overview' | 'unit' | 'card' | 'country'

const entityId = (item: UnitDef | CardDef | CountryDef) => 'uid' in item ? item.uid : 'zid' in item ? item.zid : item.cid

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
    draft: deepClone(migratePack(ctx.draft)),
    tab: 'overview',
    selected: { unit: null, card: null, country: null },
    dirty: false,
  }

  root.replaceChildren()
  root.classList.add('wf-workshop')

  const bar = el('header', 'wf-ws-bar')
  const back = actionButton('← 规则库', () => leave(), 'quiet')
  const heading = el('div', 'wf-ws-heading')
  const title = el('div', 'wf-ws-kicker', '规则工坊  /  WORKSHOP')
  const packName = el('h1', 'wf-ws-h1')
  heading.append(title, packName)
  const barActions = el('div', 'wf-ws-bar-actions')
  const status = el('span', 'wf-ws-status')
  status.setAttribute('role', 'status')
  const validateBtn = actionButton('校验规则', () => void runValidate(), 'primary')
  const importBtn = actionButton('导入规则包', () => packImport.click(), 'quiet')
  const exportBtn = actionButton('导出规则包', () => { exportPack() }, 'quiet')
  const packImport = filePicker('.json,application/json', file => void importPack(file))
  barActions.append(status, validateBtn, importBtn, exportBtn, packImport)
  bar.append(back, heading, barActions)

  const body = el('div', 'wf-ws-body')
  const nav = el('nav', 'wf-ws-tabs')
  nav.setAttribute('aria-label', '规则分类')
  const stage = el('div', 'wf-ws-stage')
  const listPanel = el('aside', 'wf-ws-list')
  const editor = el('main', 'wf-ws-editor')
  const drawer = el('dialog', 'wf-ws-drawer')
  drawer.id = 'wf-ws-drawer'
  drawer.setAttribute('aria-label', '选择项目')
  drawer.onclose = () => { if (!drawer.open) stage.prepend(listPanel) }
  drawer.onclick = event => { if (event.target === drawer) drawer.close() }
  stage.append(listPanel, editor)
  body.append(nav, stage)
  root.append(bar, body, drawer)

  let active: FormHandle | null = null
  let section = ''
  let saveTimer = 0

  // Grow text fields within the editor rather than nesting scroll surfaces.
  const fitText = () => {
    // Resetting height to measure a long textarea can clamp the scroll range.
    const top = editor.scrollTop
    for (const area of editor.querySelectorAll<HTMLTextAreaElement>('.wf-ws-area')) {
      if (!area.clientWidth) continue
      area.style.height = 'auto'
      area.style.height = `${area.scrollHeight + area.offsetHeight - area.clientHeight}px`
    }
    editor.scrollTop = top
  }
  let contentWidth = 0
  const resize = new ResizeObserver(([entry]) => {
    if (entry.contentRect.width === contentWidth) return
    contentWidth = entry.contentRect.width
    fitText()
  })
  resize.observe(editor)
  // The six unit tabs can wrap on narrow phones. Keep focus targets and the
  // effect-group selector below their actual height without tracking scroll.
  const tabsResize = new ResizeObserver(([entry]) => {
    editor.style.setProperty('--ws-tabs-height', `${entry.borderBoxSize[0].blockSize}px`)
  })
  editor.addEventListener('input', event => { if (event.target instanceof HTMLTextAreaElement) fitText() })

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
    const capturable = d.units.filter(u => u.mode === 'normal' && u.moves > 0 && u.capture && /\d/.test(u.movement))
    if (!capturable.length) issues.push('至少需要一个“常规 + 可攻陷 + 可移动”的单位。')
    else for (const country of d.countries) {
      if (!capturable.some(u => u.country == null || u.country === country.cid)) issues.push(`国家「${country.name}」没有可用的攻陷单位。`)
    }
    const uids = new Set(d.units.map(u => u.uid))
    const cids = new Set(d.countries.map(c => c.cid))
    for (const u of d.units) {
      if (u.country != null && !cids.has(u.country)) issues.push(`单位「${u.name}」属于不存在的国家 ${u.country}。`)
      for (const t of u.targets) if (!uids.has(t)) issues.push(`单位「${u.name}」的攻击目标引用了不存在的单位 ${t}。`)
      for (const c of u.cargo) if (!uids.has(c)) issues.push(`单位「${u.name}」的运输清单引用了不存在的单位 ${c}。`)
    }
    const zids = new Set(d.cards.map(c => c.zid))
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

  const openTab = (tab: Tab) => {
    if (tab === state.tab) {
      const choose = editor.querySelector<HTMLButtonElement>('.wf-ws-choose')
      if (choose?.offsetWidth) choose.click()
      return
    }
    state.tab = tab
    renderNav(); renderStage()
  }

  const renderNav = () => {
    packName.textContent = state.draft.name.trim() || '未命名规则'
    nav.replaceChildren()
    for (const [i, tab] of tabs.entries()) {
      const count = tab.id === 'overview' ? 0 : countOf(tab.id)
      const node = el('button', `wf-ws-tab${state.tab === tab.id ? ' wf-ws-tab-on' : ''}`)
      node.type = 'button'
      node.setAttribute('aria-pressed', String(state.tab === tab.id))
      const index = el('span', 'wf-ws-tab-index', `0${i}`)
      index.setAttribute('aria-hidden', 'true')
      node.append(index)
      node.append(el('span', 'wf-ws-tab-label', tab.label))
      if (count) node.append(el('span', 'wf-ws-tab-count', String(count)))
      node.addEventListener('click', () => openTab(tab.id))
      nav.append(node)
    }
  }

  const entityName = (kind: 'unit' | 'card' | 'country') => {
    if (kind === 'unit') return state.draft.units.find(u => u.uid === state.selected.unit)?.name
    if (kind === 'card') return state.draft.cards.find(c => c.zid === state.selected.card)?.name
    return state.draft.countries.find(c => c.cid === state.selected.country)?.name
  }

  const refreshTiles = new Map<number, () => void>()
  const revealSelected = () => listPanel.querySelector('.wf-ws-item[aria-pressed=true]')?.scrollIntoView({ block: 'nearest' })
  const renderList = () => {
    refreshTiles.clear()
    listPanel.replaceChildren()
    if (state.tab === 'overview') return
    const kind = state.tab
    const list = kind === 'unit' ? state.draft.units : kind === 'card' ? state.draft.cards : state.draft.countries
    if (list.length && state.selected[kind] === null) state.selected[kind] = entityId(list[0])
    listPanel.setAttribute('aria-label', `${KIND_LABEL[kind]}列表`)
    const add = actionButton(`＋ 新建${KIND_LABEL[kind]}`, () => addEntity(kind), 'primary')
    const head = el('div', 'wf-ws-list-head')
    const search = textInput('', () => filter(), { placeholder: '搜索名称或编号' })
    search.type = 'search'
    search.setAttribute('aria-label', '搜索名称或编号')
    const close = actionButton('×', () => drawer.close(), 'quiet')
    close.classList.add('wf-ws-close')
    close.setAttribute('aria-label', '关闭列表')
    head.append(el('h2', 'wf-ws-h2', `${KIND_LABEL[kind]}档案`), add, close)
    if (!list.length) {
      listPanel.append(head, el('p', 'wf-ws-empty', `暂无${KIND_LABEL[kind]}，点击「新建${KIND_LABEL[kind]}」开始编辑。`))
      return
    }
    head.append(search)
    const items = el('div', 'wf-ws-items')
    listPanel.append(head, items)
    const empty = el('p', 'wf-ws-empty', '未找到匹配的档案。')
    const filter = () => {
      const term = search.value.trim().toLowerCase()
      let matches = 0
      list.forEach((item, index) => {
        const id = entityId(item)
        const visible = `${item.name} #${id} #${String(id).padStart(3, '0')}`.toLowerCase().includes(term)
        items.children[index].toggleAttribute('hidden', !visible)
        if (visible) matches++
      })
      empty.hidden = matches !== 0
    }
    for (const item of list) {
      const id = entityId(item)
      const node = el('button', 'wf-ws-item')
      node.type = 'button'
      const thumb = el('img', 'wf-ws-item-thumb')
      thumb.alt = ''
      thumb.loading = 'lazy'
      const text = el('div', 'wf-ws-item-text')
      const name = el('span', 'wf-ws-item-name')
      const meta = el('span', 'wf-ws-item-meta')
      text.append(name, meta)
      node.append(thumb, text, el('span', 'wf-ws-item-code', `#${String(id).padStart(3, '0')}`))
      const refresh = () => {
        node.setAttribute('aria-pressed', String(id === state.selected[kind]))
        const label = item.name || '未命名'
        if (name.textContent !== label) {
          name.textContent = label
          if (search.value) filter()
        }
        const src = 'art' in item ? item.art : item.icon
        const fallback = 'uid' in item ? (item.mode === 'normal' ? item.branch : item.mode) : 'cid' in item ? 'flag' : 'card'
        const icon = src || emblem(fallback, id)
        if (thumb.getAttribute('src') !== icon) thumb.src = icon
        if ('cid' in item) {
          meta.textContent = `${item.fee} 初始费用 · ${item.lines.map(t => t === 'land' ? '陆' : '海').join('')}`
        } else {
          const owner = item.country == null ? '通用' : `${state.draft.countries.find(c => c.cid === item.country)?.name || `#${item.country}`}专属`
          const details = 'uid' in item ? (item.mode === 'normal' ? BRANCH_LABEL[item.branch] : MODE_LABEL[item.mode]) : (item.copies ? `${item.copies} 张` : '不入牌堆')
          meta.textContent = `${details} · ${item.cost} 费 · ${owner}`
        }
        node.title = `${name.textContent} · ${meta.textContent}`
      }
      refresh()
      refreshTiles.set(id, refresh)
      node.addEventListener('click', () => {
        if (drawer.open) drawer.close()
        const previous = state.selected[kind]
        if (previous === id) return
        state.selected[kind] = id
        if (previous !== null) refreshTiles.get(previous)?.()
        refresh()
        section = ''
        editor.scrollTop = 0
        renderEditor(); fitText()
      })
      items.append(node)
    }
    items.append(empty)
    filter()
  }

  const addEntity = (kind: 'unit' | 'card' | 'country') => {
    if (drawer.open) drawer.close()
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
    renderNav(); renderStage()
  }

  const deleteEntity = (kind: 'unit' | 'card' | 'country') => {
    const label = entityName(kind)
    const hint = kind === 'country' ? '该国专属单位与战术牌将变为通用，原本不入牌堆的专属牌将各加入 1 张。' : '相关引用会自动清理。'
    confirmAction(`删除这个${KIND_LABEL[kind]}？`, `「${label || '未命名'}」将被移除。${hint}`, '删除', () => {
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
        for (const unit of state.draft.units) if (unit.country === id) unit.country = null
        for (const card of state.draft.cards) if (card.country === id) {
          card.country = null
          if (card.copies === 0) card.copies = 1
        }
        state.selected.country = null
      }
      scheduleSave()
      renderNav(); renderStage()
      ctx.notify('已删除。')
    })
  }

  /* ---------------- editor ---------------- */
  const renderEditor = () => {
    tabsResize.disconnect()
    editor.style.removeProperty('--ws-tabs-height')
    active?.destroy()
    active = null
    editor.replaceChildren()
    if (state.tab === 'overview') { editor.append(overview()); return }
    const kind = state.tab
    const list = kind === 'unit' ? state.draft.units : kind === 'card' ? state.draft.cards : state.draft.countries
    const id = state.selected[kind]
    const item = list.find(entry => entityId(entry) === id)
    if (!item || id === null) return
    const title = el('h2', 'wf-ws-h2', item.name || '未命名')
    const host = {
      pack: state.draft,
      section, notify: ctx.notify,
      selectSection: (name: string) => {
        section = name
        fitText()
        // Show the start of the new section without moving pinned tabs down.
        editor.scrollTop = Math.min(editor.scrollTop, form.root.offsetTop)
      },
      touch: () => { scheduleSave(); title.textContent = item.name || '未命名'; refreshTiles.get(id)?.() },
      rerender: () => { scheduleSave(); refreshTiles.get(id)?.(); renderEditor(); fitText() },
    }
    let form: FormHandle
    if (kind === 'unit') form = unitForm(item as UnitDef, host)
    else if (kind === 'card') form = cardForm(item as CardDef, host)
    else form = countryForm(item as CountryDef, host)
    active = form
    const wrap = el('div', 'wf-ws-editor-inner')
    const toolbar = el('div', 'wf-ws-editor-tools')
    toolbar.append(
      actionButton('导出此实体', () => exportEntity(kind), 'quiet'),
      actionButton('导入覆盖', () => importEntity(kind), 'quiet'),
      actionButton('删除', () => deleteEntity(kind), 'danger'),
    )
    const head = el('div', 'wf-ws-editor-head')
    const choose = actionButton(`☰ ${KIND_LABEL[kind]}列表`, () => {
      drawer.append(listPanel)
      drawer.showModal()
      revealSelected()
    })
    choose.classList.add('wf-ws-choose')
    choose.setAttribute('aria-haspopup', 'dialog')
    choose.setAttribute('aria-controls', drawer.id)
    head.append(choose, el('span', 'wf-ws-kicker', `${KIND_LABEL[kind]} / ${id}`), title, toolbar)
    wrap.append(head, form.root)
    editor.append(wrap)
    tabsResize.observe(form.tabs, { box: 'border-box' })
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
        renderStage()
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
    const wrap = el('div', 'wf-ws-overview')
    const profile = el('section', 'wf-ws-section')
    profile.append(el('div', 'wf-ws-kicker', '01  /  DOSSIER'), el('h2', 'wf-ws-h2', '规则档案'))
    const meta = el('div', 'wf-ws-grid')
    meta.append(
      field('规则名称', textInput(state.draft.name, value => { state.draft.name = value; packName.textContent = value.trim() || '未命名规则'; scheduleSave() }, { max: 120, placeholder: '例如：我的战棋规则' }), '最多 120 字，可留空'),
      field('作者', textInput(state.draft.author, value => { state.draft.author = value; scheduleSave() }, { max: 200, placeholder: '多位作者用逗号分隔' }), '最多 200 字，可留空'),
    )
    const desc = field('简介', multiline(state.draft.description, value => { state.draft.description = value; scheduleSave() }, { rows: 4, max: 4000, placeholder: '这份规则的玩法与改动说明。' }), '最多 4000 字，可留空')
    desc.classList.add('wf-ws-wide')
    meta.append(desc)
    profile.append(meta, note('草稿仅保存在此浏览器，清理数据或换设备前请先导出。'))

    const summary = el('aside', 'wf-ws-section')
    summary.append(el('div', 'wf-ws-kicker', '02  /  ORDER OF BATTLE'), el('h2', 'wf-ws-h2', '编制清单'))
    const stats = el('div', 'wf-ws-stats')
    for (const kind of ['unit', 'card', 'country'] as const) {
      const cardEl = el('button', 'wf-ws-stat')
      cardEl.type = 'button'
      cardEl.onclick = () => openTab(kind)
      const icon = el('img'); icon.alt = ''
      icon.src = emblem(kind === 'unit' ? 'land' : kind === 'card' ? 'card' : 'flag', 1)
      cardEl.append(icon, el('span', 'wf-ws-stat-value', String(countOf(kind)).padStart(2, '0')), el('span', 'wf-ws-stat-label', KIND_LABEL[kind]))
      stats.append(cardEl)
    }
    summary.append(stats, el('h3', '', '开局检查'))
    const checklist = el('div', 'wf-ws-checklist')
    const issues = localIssues()
    if (!issues.length) checklist.append(note('结构检查通过。点击顶部「校验规则」由服务端做最终校验。', 'info'))
    else for (const issue of issues) checklist.append(note(issue, 'warn'))
    summary.append(checklist)
    wrap.append(profile, summary)
    return wrap
  }

  const renderStage = () => {
    section = ''
    editor.scrollTop = 0
    stage.classList.toggle('wf-ws-split', state.tab !== 'overview')
    renderList()
    renderEditor()
    revealSelected()
    fitText()
  }

  /* ---------------- boot ---------------- */
  const leave = async () => {
    if (await flush() && bar.isConnected) ctx.exit()
  }
  renderNav()
  renderStage()
  setStatus()

  const onKey = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || event.defaultPrevented || document.querySelector('dialog[open], .wf-picker')) return
    const target = event.target
    const editable = target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))
    if (editable) { (target as HTMLElement).blur(); return }
    if (state.tab !== 'overview') openTab('overview')
    else leave()
  }
  const onVisibility = () => { if (document.visibilityState === 'hidden' && state.dirty) void flush() }
  const onUnload = (event: BeforeUnloadEvent) => {
    if (state.dirty) { event.preventDefault(); event.returnValue = true }
  }
  document.addEventListener('keydown', onKey)
  document.addEventListener('visibilitychange', onVisibility)
  window.addEventListener('beforeunload', onUnload)

  return () => {
    resize.disconnect()
    tabsResize.disconnect()
    if (saveTimer) window.clearTimeout(saveTimer)
    document.removeEventListener('keydown', onKey)
    document.removeEventListener('visibilitychange', onVisibility)
    window.removeEventListener('beforeunload', onUnload)
    active?.destroy()
    root.classList.remove('wf-workshop')
    root.replaceChildren()
  }
}
