import { el } from '../shell'
import { actionButton, chip } from './dom'

export type MatrixKind = 'move' | 'attack'

const SIZES = [1, 3, 5, 7, 9]
const CENTER_ATTACK = 'x, x, x,\nx, f, x,\nx, x, x.'

export function oddSize(n: number): number {
  const clamped = Math.min(9, Math.max(1, Math.round(n)))
  return clamped % 2 === 0 ? clamped + 1 : clamped
}

function blank(size: number, attack: boolean): string[][] {
  const cells: string[][] = []
  const center = (size - 1) / 2
  for (let r = 0; r < size; r++) {
    const line: string[] = []
    for (let c = 0; c < size; c++) line.push(r === center && c === center ? 'o' : 'x')
    cells.push(line)
  }
  return cells
}

/** Split the brief's comma / newline / semicolon notation into equal-length rows. */
function rowsOf(text: string): string[][] {
  const trimmed = text.trim().replace(/\.\s*$/, '')
  if (!trimmed) return []
  if (/[\n\r;]/.test(trimmed)) {
    return trimmed.split(/[\n\r;]+/).map(line => line.trim()).filter(Boolean).map(line => line.split(',').map(cell => cell.trim()).filter(Boolean))
  }
  const flat = trimmed.split(/[,\s]+/).filter(Boolean)
  const side = Math.round(Math.sqrt(flat.length))
  if (flat.length > 1 && side * side === flat.length) {
    const grid: string[][] = []
    for (let i = 0; i < side; i++) grid.push(flat.slice(i * side, (i + 1) * side))
    return grid
  }
  return [flat]
}

export interface MatrixModel {
  kind: MatrixKind
  /** Whole-board reach at one cost; movement only. */
  global: number | null
  cells: string[][]
}

export function parseMatrix(text: string, kind: MatrixKind): MatrixModel {
  const raw = text.trim()
  if (!raw) return { kind, global: null, cells: blank(5, kind === 'attack') }
  const rows = rowsOf(raw)
  const flat = rows.flat()
  if (kind === 'move' && flat.length === 1 && /^\d+$/.test(flat[0])) {
    return { kind, global: Number(flat[0]), cells: blank(5, false) }
  }
  const height = rows.length
  const width = Math.max(1, ...rows.map(line => line.length))
  const size = oddSize(Math.max(width, height))
  const cells = blank(size, kind === 'attack')
  const originRow = Math.floor((size - height) / 2)
  const originCol = Math.floor((size - width) / 2)
  rows.forEach((line, r) => line.forEach((token, c) => {
    const top = originRow + r
    const col = originCol + c
    if (top < 0 || col < 0 || top >= size || col >= size) return
    cells[top][col] = normalizeToken(token, kind)
  }))
  return { kind, global: null, cells }
}

function normalizeToken(token: string, kind: MatrixKind): string {
  if (token === 'f' || token === 'F') return 'f'
  if (token === 'o' || token === 'O') return 'o'
  if (kind === 'move' && /^\d+$/.test(token)) return String(Math.min(9999, Number(token)))
  return 'x'
}

export function serialize(model: MatrixModel): string {
  if (model.global !== null) return `${model.global}.`
  return model.cells.map(line => line.join(', ')).join('\n') + '.'
}

export function matrixSummary(text: string, kind: MatrixKind): string {
  const model = parseMatrix(text, kind)
  if (model.global !== null) return `全图 · 费用 ${model.global}`
  const center = (model.cells.length - 1) / 2
  let count = 0
  let ram = false
  model.cells.forEach((line, r) => line.forEach((cell, c) => {
    if (kind === 'move' && /^\d+$/.test(cell)) count++
    if (kind === 'attack' && cell === 'f') { count++; if (r === center && c === center) ram = true }
  }))
  if (!count) return kind === 'move' ? '不可移动' : '不可攻击'
  return kind === 'move' ? `${count} 格可达` : `${count} 格可攻击${ram ? ' · 含撞击' : ''}`
}

export interface MatrixEditorOptions {
  kind: MatrixKind
  value: string
  onChange: (text: string) => void
  /** Tower / transport lock the matrix off entirely. */
  locked?: boolean
  /** Bomber: whole-board cost only, no grid editing. */
  globalOnly?: boolean
  lockSize?: boolean
  /** Fixed, non-editable display (e.g. bomber's centre-only attack). */
  readonly?: boolean
  readonlyNote?: string
}

export interface MatrixEditor {
  root: HTMLElement
  refresh: (value: string) => void
}

export function matrixEditor(options: MatrixEditorOptions): MatrixEditor {
  const { kind } = options
  let model = parseMatrix(options.value, kind)
  let brush = kind === 'attack' ? 'f' : '1'

  const root = el('div', 'wf-ws-matrix')
  const head = el('div', 'wf-ws-matrix-head')
  const sizeRow = el('div', 'wf-ws-row wf-ws-matrix-sizes')
  const palette = el('div', 'wf-ws-palette')
  const grid = el('div', 'wf-ws-cells-grid')
  const side = el('div', 'wf-ws-matrix-side')
  const summary = el('p', 'wf-ws-summary-line')
  const body = el('div', 'wf-ws-matrix-body')
  const tools = el('div', 'wf-ws-row')
  const globalRow = el('div', 'wf-ws-row wf-ws-global')
  const globalBox = el('input')
  globalBox.type = 'checkbox'
  const globalLabel = el('label', 'wf-ws-toggle')
  const globalText = el('span', 'wf-ws-toggle-text')
  globalText.append(el('span', 'wf-ws-toggle-title', '全图任意位置'))
  const globalCost = el('input', 'wf-ws-input wf-ws-num')
  globalCost.type = 'text'
  globalCost.inputMode = 'numeric'
  globalCost.maxLength = 4
  globalLabel.append(globalBox, globalText)
  globalRow.append(globalLabel, globalCost, el('span', 'wf-ws-suffix', '费用'))

  if (options.locked) {
    const note = el('p', 'wf-ws-note wf-ws-note-lock', kind === 'move' ? '此模式下无法移动，锁定为不可移动。' : '此模式下无法攻击，锁定为不可攻击。')
    root.append(note)
    return { root, refresh() { /* locked */ } }
  }

  if (options.readonly) {
    const cells = parseMatrix(options.value, kind).cells
    const preview = el('div', 'wf-ws-cells-grid')
    preview.style.setProperty('--wf-ws-cells', String(cells.length))
    const center = (cells.length - 1) / 2
    cells.forEach((line, r) => line.forEach((value, c) => {
      const origin = r === center && c === center
      const cell = el('div', `wf-ws-cell${origin ? ' wf-ws-cell-origin' : ''}${value === 'f' || origin ? ' wf-ws-cell-hit' : ''}`)
      cell.textContent = origin ? 'f' : value === 'f' ? 'f' : '·'
      preview.append(cell)
    }))
    root.append(el('p', 'wf-ws-note wf-ws-note-lock', options.readonlyNote ?? '此模式下攻击范围固定。'), preview)
    return { root, refresh() { /* fixed */ } }
  }

  if (kind === 'move') {
    globalBox.checked = model.global !== null
    globalCost.value = String(model.global ?? 4)
  } else {
    globalRow.hidden = true
  }

  if (options.globalOnly) {
    // Movement is locked to a single whole-board cost.
    if (model.global === null) { model = { kind, global: 4, cells: blank(5, false) } }
    globalBox.checked = true
    globalBox.disabled = true
    globalCost.value = String(model.global ?? 4)
    grid.hidden = true
    palette.hidden = true
    tools.hidden = true
    sizeRow.hidden = true
    head.hidden = true
    side.replaceChildren(globalRow, summary)
    const summaryText = summary
    const paintGlobal = () => {
      const cost = Math.min(9999, Math.max(0, Math.trunc(Number(globalCost.value.trim()) || 0)))
      model = { kind, global: cost, cells: blank(5, false) }
      globalCost.value = String(cost)
      options.onChange(serialize(model))
      summaryText.textContent = `全图任意位置 · 费用 ${cost}（往返只消耗一次移动费用）`
    }
    globalCost.hidden = false
    globalCost.addEventListener('input', paintGlobal)
    body.append(side)
    root.append(head, sizeRow, body)
    summaryText.textContent = `全图任意位置 · 费用 ${model.global}（往返只消耗一次移动费用）`
    return {
      root,
      refresh(next: string) {
        model = parseMatrix(next, kind)
        if (model.global === null) model = { kind, global: 4, cells: blank(5, false) }
        globalCost.value = String(model.global ?? 4)
        summaryText.textContent = `全图任意位置 · 费用 ${model.global}（往返只消耗一次移动费用）`
      },
    }
  }

  const push = () => {
    const text = serialize(model)
    options.onChange(text)
    paint()
  }

  const pushGlobal = () => {
    const cost = Math.min(9999, Math.max(0, Math.trunc(Number(globalCost.value.trim()) || 0)))
    model = { kind, global: cost, cells: blank(5, false) }
    globalBox.checked = true
    globalCost.value = String(cost)
    options.onChange(serialize(model))
    paint()
  }

  globalBox.addEventListener('change', () => {
    if (globalBox.checked) pushGlobal()
    else { model = { kind, global: null, cells: blank(5, false) }; push(); paintPalette() }
  })
  globalCost.addEventListener('input', () => { if (globalBox.checked) pushGlobal() })

  const paintPalette = () => {
    palette.replaceChildren()
    if (model.global !== null) { palette.hidden = true; return }
    palette.hidden = false
    const brushes = kind === 'move' ? ['x', '1', '2', '3', '4', '5', '6', '7', '8', '9'] : ['x', 'f']
    for (const value of brushes) {
      const label = value === 'x' ? (kind === 'move' ? '不可达' : '不可攻击') : value === 'f' ? '可攻击' : `费用 ${value}`
      const node = chip(label, brush === value, () => { brush = value; paint() })
      node.dataset.brush = value
      palette.append(node)
    }
  }

  const paint = () => {
    grid.replaceChildren()
    grid.style.setProperty('--wf-ws-cells', String(model.cells.length))
    grid.hidden = model.global !== null
    palette.hidden = grid.hidden
    tools.hidden = grid.hidden
    sizeRow.hidden = grid.hidden || Boolean(options.lockSize)
    globalCost.disabled = model.global === null
    const center = (model.cells.length - 1) / 2
    model.cells.forEach((line, r) => line.forEach((value, c) => {
      const origin = r === center && c === center
      const label = origin ? (value === 'f' ? '撞' : 'o') : value === 'x' ? '·' : value === 'f' ? 'f' : value
      const cell = el('button', `wf-ws-cell${origin ? ' wf-ws-cell-origin' : ''}${value === 'x' ? '' : value === 'f' ? ' wf-ws-cell-hit' : ' wf-ws-cell-on'}`)
      cell.type = 'button'
      cell.textContent = label
      cell.dataset.row = String(r)
      cell.dataset.col = String(c)
      cell.setAttribute('aria-label', `第 ${r + 1} 行第 ${c + 1} 列`)
      cell.addEventListener('click', () => {
        if (origin && model.global === null) {
          if (kind === 'attack') {
            // Center click toggles the ram attack.
            model.cells[r][c] = value === 'f' ? 'o' : 'f'
            push()
          }
          return
        }
        const next = brush === 'x' ? 'x' : kind === 'attack' ? 'f' : brush
        model.cells[r][c] = model.cells[r][c] === next ? 'x' : next
        push()
      })
      grid.append(cell)
    }))
    let enabled = 0
    let ram = false
    model.cells.forEach((line, r) => line.forEach((value, c) => {
      if (kind === 'move' && /^\d+$/.test(value)) enabled++
      if (kind === 'attack' && value === 'f') { enabled++; if (r === center && c === center) ram = true }
    }))
    summary.textContent = model.global !== null
      ? `全图任意位置 · 费用 ${model.global}（往返只消耗一次移动费用）`
      : enabled
        ? `${kind === 'move' ? '可达' : '可攻击'} ${enabled} 格${kind === 'move' ? '，数字为移动到该格的费用' : ''}${ram ? '，中心为移动攻击' : ''}。点击格子切换，再点一次取消。`
        : kind === 'move' ? '当前不可移动。' : '当前不可攻击。'
    palette.querySelectorAll('.wf-ws-chip').forEach(node => {
      const on = node instanceof HTMLElement && node.dataset.brush === brush
      node.classList.toggle('wf-ws-chip-on', Boolean(on))
      node.setAttribute('aria-pressed', String(Boolean(on)))
    })
  }

  const resize = (size: number) => {
    const previous = model.cells
    const next = blank(size, kind === 'attack')
    const offset = (size - previous.length) / 2
    previous.forEach((line, r) => line.forEach((value, c) => {
      const nr = r + offset
      const nc = c + offset
      if (nr < 0 || nc < 0 || nr >= size || nc >= size) return
      if (next[nr][nc] === 'o') return
      next[nr][nc] = value
    }))
    model = { kind, global: null, cells: next }
    globalBox.checked = false
    push()
    paintPalette()
    renderSizes()
  }

  const renderSizes = () => {
    sizeRow.replaceChildren()
    if (options.lockSize) { sizeRow.hidden = true; return }
    sizeRow.append(el('span', 'wf-ws-label', '范围'))
    for (const size of SIZES) {
      sizeRow.append(chip(`${size}×${size}`, model.cells.length === size, () => { if (model.cells.length !== size) resize(size) }))
    }
  }

  tools.append(
    chip('清空', false, () => { model = { kind, global: null, cells: blank(model.cells.length, kind === 'attack') }; globalBox.checked = false; push(); paintPalette() }),
    chip(kind === 'move' ? '全部填 1' : '全部可攻击', false, () => {
      const size = model.cells.length
      const center = (size - 1) / 2
      model = {
        kind,
        global: null,
        cells: model.cells.map((line, r) => line.map((cell, c) => r === center && c === center ? 'o' : kind === 'move' ? '1' : 'f')),
      }
      push()
    }),
    chip('仅中心', false, () => {
      model = parseMatrix(kind === 'attack' ? CENTER_ATTACK : 'x, x, x,\nx, o, x,\nx, x, x.', kind)
      push(); paintPalette(); renderSizes()
    }),
  )

  head.append(el('p', 'wf-ws-hint', '↑ 上侧为敌方方向；中心 o 为自身所在格。'))
  side.append(palette, globalRow, tools, summary)
  body.append(grid, side)
  root.append(head, sizeRow, body)

  paintPalette()
  renderSizes()
  paint()
  return {
    root,
    refresh(next: string) {
      model = parseMatrix(next, kind)
      globalBox.checked = model.global !== null
      globalCost.value = String(model.global ?? 4)
      paintPalette()
      renderSizes()
      paint()
    },
  }
}

export { CENTER_ATTACK }
