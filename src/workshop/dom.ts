import { el } from '../shell'

export type Cleanup = () => void

/** A labeled control row. */
export function field(label: string, control: HTMLElement, hint?: string, cls = ''): HTMLElement {
  const wrap = el('div', `wf-ws-field ${cls}`.trim())
  wrap.append(el('span', 'wf-ws-label', label), control)
  if (hint) wrap.append(el('span', 'wf-ws-hint', hint))
  return wrap
}

/** A named group of controls that is not a single labelable element. */
export function groupField(label: string, control: HTMLElement, hint?: string, cls = ''): HTMLElement {
  const wrap = el('div', `wf-ws-field wf-ws-group ${cls}`.trim())
  const legend = el('div', 'wf-ws-label', label)
  wrap.append(legend, control)
  if (hint) wrap.append(el('span', 'wf-ws-hint', hint))
  return wrap
}

export interface TextOptions {
  max?: number
  placeholder?: string
  mono?: boolean
  disabled?: boolean
}

export function textInput(value: string, onInput: (value: string) => void, options: TextOptions = {}): HTMLInputElement {
  const input = el('input', 'wf-ws-input')
  input.type = 'text'
  input.autocomplete = 'off'
  input.spellcheck = false
  input.value = value
  if (options.max !== undefined) input.maxLength = options.max
  if (options.placeholder) input.placeholder = options.placeholder
  if (options.mono) input.classList.add('wf-ws-mono')
  if (options.disabled) input.disabled = true
  input.addEventListener('input', () => onInput(input.value))
  return input
}

export function multiline(
  value: string,
  onInput: (value: string) => void,
  options: { rows?: number; max?: number; placeholder?: string; mono?: boolean; disabled?: boolean } = {},
): HTMLTextAreaElement {
  const input = el('textarea', 'wf-ws-input wf-ws-area')
  input.rows = options.rows ?? 4
  input.value = value
  input.spellcheck = false
  if (options.max !== undefined) input.maxLength = options.max
  if (options.placeholder) input.placeholder = options.placeholder
  if (options.mono) input.classList.add('wf-ws-mono')
  if (options.disabled) input.disabled = true
  input.addEventListener('input', () => onInput(input.value))
  return input
}

export interface NumberOptions { min?: number; max?: number; step?: number; disabled?: boolean; suffix?: string }

export function numberInput(value: number, onInput: (value: number) => void, options: NumberOptions = {}): HTMLElement {
  const wrap = el('span', 'wf-ws-numwrap')
  const input = el('input', 'wf-ws-input wf-ws-num')
  input.type = 'text'
  input.inputMode = 'numeric'
  input.autocomplete = 'off'
  input.value = String(value)
  if (options.disabled) input.disabled = true
  const lo = options.min ?? 0
  const hi = options.max ?? 9999
  let current = value
  const commit = (normalize: boolean) => {
    const raw = input.value.trim()
    if (!raw) { if (normalize) input.value = String(current); return }
    const parsed = Number(raw)
    if (!Number.isFinite(parsed) || !Number.isInteger(parsed)) { if (normalize) input.value = String(current); return }
    const next = Math.min(hi, Math.max(lo, parsed))
    current = next
    if (normalize) input.value = String(next)
    else if (next !== parsed) input.value = String(next)
    onInput(next)
  }
  input.addEventListener('input', () => commit(false))
  input.addEventListener('blur', () => commit(true))
  wrap.append(input)
  if (options.suffix) wrap.append(el('span', 'wf-ws-suffix', options.suffix))
  return wrap
}

export function toggle(label: string, checked: boolean, onChange: (value: boolean) => void, note?: string): HTMLElement {
  const wrap = el('label', 'wf-ws-toggle')
  const input = el('input')
  input.type = 'checkbox'
  input.checked = checked
  input.addEventListener('change', () => onChange(input.checked))
  const text = el('span', 'wf-ws-toggle-text')
  text.append(el('span', 'wf-ws-toggle-title', label))
  if (note) text.append(el('span', 'wf-ws-hint', note))
  wrap.append(input, text)
  return wrap
}

export function selectBox<T extends string>(
  value: T,
  options: ReadonlyArray<{ value: T; label: string }>,
  onChange: (value: T) => void,
): HTMLSelectElement {
  const select = el('select', 'wf-ws-input wf-ws-select')
  for (const option of options) {
    const item = el('option')
    item.value = option.value
    item.textContent = option.label
    select.append(item)
  }
  select.value = value
  select.addEventListener('change', () => onChange(select.value as T))
  return select
}

export function chip(label: string, active: boolean, onClick: () => void, extra = ''): HTMLButtonElement {
  const node = el('button', `wf-ws-chip${active ? ' wf-ws-chip-on' : ''}${extra ? ' ' + extra : ''}`, label)
  node.type = 'button'
  node.setAttribute('aria-pressed', String(active))
  node.addEventListener('click', onClick)
  return node
}

export function actionButton(label: string, onClick: () => void, kind: 'primary' | 'danger' | 'quiet' | '' = ''): HTMLButtonElement {
  const node = el('button', `wf-ws-btn${kind ? ' wf-ws-btn-' + kind : ''}`, label)
  node.type = 'button'
  node.addEventListener('click', onClick)
  return node
}

export function section(title: string, body: HTMLElement, subtitle?: string, open = true): HTMLDetailsElement {
  const details = el('details', 'wf-ws-section')
  details.open = open
  const summary = el('summary', 'wf-ws-summary')
  summary.append(el('span', 'wf-ws-section-title', title))
  if (subtitle) summary.append(el('span', 'wf-ws-section-sub', subtitle))
  const content = el('div', 'wf-ws-section-body')
  content.append(body)
  details.append(summary, content)
  return details
}

export function row(...children: HTMLElement[]): HTMLElement {
  const node = el('div', 'wf-ws-row')
  node.append(...children)
  return node
}

export function note(text: string, kind: 'info' | 'warn' | 'error' | 'lock' = 'info'): HTMLElement {
  const node = el('p', `wf-ws-note wf-ws-note-${kind}`)
  node.textContent = text
  return node
}

export function slug(value: string, fallback = 'warflag'): string {
  const trimmed = value.trim().replace(/[\\/:*?"<>|\s]+/g, '-').replace(/^-+|-+$/g, '')
  return trimmed.slice(0, 60) || fallback
}

export function download(filename: string, text: string): void {
  const blob = new Blob([text], { type: 'application/json;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const anchor = el('a')
  anchor.href = url
  anchor.download = filename
  anchor.rel = 'noopener'
  document.body.append(anchor)
  anchor.click()
  anchor.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 5000)
}

export function filePicker(accept: string, onFile: (file: File) => void): HTMLInputElement {
  const input = el('input')
  input.type = 'file'
  input.accept = accept
  input.hidden = true
  input.addEventListener('change', () => {
    const file = input.files?.[0]
    input.value = ''
    if (file) onFile(file)
  })
  return input
}

export async function readText(file: File): Promise<string> {
  if (file.size > 16*1024*1024) throw new Error('导入文件不能超过 16 MiB。')
  if (typeof file.text === 'function') return file.text()
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result ?? ''))
    reader.onerror = () => reject(new Error('读取文件失败。'))
    reader.readAsText(file)
  })
}

export function formatCount(list: readonly unknown[]): string {
  return `${list.length} 项`
}
