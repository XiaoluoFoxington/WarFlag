import { el } from '../shell'
import type { Cleanup } from './dom'
import { isStaticSvg } from './svg'

/** Accepted raster formats and their decoded magic numbers. */
const MAGIC: ReadonlyArray<{ type: string; test: (bytes: Uint8Array) => boolean }> = [
  { type: 'image/png', test: b => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a },
  { type: 'image/jpeg', test: b => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { type: 'image/webp', test: b => b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50 },
]

export const IMAGE_LIMIT = 1024 * 1024
const SVG_TYPE = 'image/svg+xml'
const SUPPORTED = [...MAGIC.map(entry => entry.type), SVG_TYPE]

function bytesOf(dataUrl: string): Uint8Array {
  const comma = dataUrl.indexOf(',')
  const binary = atob(dataUrl.slice(comma + 1))
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

export function sniffImage(dataUrl: string): string | null {
  if (!dataUrl) return null
  const match = /^data:(image\/(?:png|jpeg|webp|svg\+xml));base64,/.exec(dataUrl)
  if (!match) return null
  try {
    const bytes = bytesOf(dataUrl)
    if (bytes.length > IMAGE_LIMIT) return null
    if (match[1] === SVG_TYPE) return isStaticSvg(bytes) ? SVG_TYPE : null
    return MAGIC.some(entry => entry.type === match[1] && entry.test(bytes)) ? match[1] : null
  } catch {
    return null
  }
}

export function imageBytes(dataUrl: string): number {
  try { return bytesOf(dataUrl).length } catch { return 0 }
}

export function formatBytes(size: number): string {
  if (!size) return '未设置'
  if (size < 1024) return `${size} B`
  if (size < IMAGE_LIMIT) return `${(size / 1024).toFixed(1)} KB`
  return `${(size / IMAGE_LIMIT).toFixed(2)} MB`
}

async function loadBitmap(file: File): Promise<HTMLImageElement> {
  const url = URL.createObjectURL(file)
  try {
    const image = new Image()
    image.decoding = 'async'
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve()
      image.onerror = () => reject(new Error('无法读取这张图片，请更换文件。'))
      image.src = url
    })
    return image
  } finally {
    URL.revokeObjectURL(url)
  }
}

function encodeCanvas(canvas: HTMLCanvasElement, type: string, quality: number): string {
  try { return canvas.toDataURL(type, quality) } catch { return '' }
}

async function shrink(image: HTMLImageElement, target: { width: number; height: number }): Promise<string> {
  let width = image.naturalWidth || image.width
  let height = image.naturalHeight || image.height
  if (!width || !height) throw new Error('图片尺寸异常。')
  const scale = Math.min(1, target.width / width, target.height / height)
  width = Math.max(1, Math.round(width * scale))
  height = Math.max(1, Math.round(height * scale))
  const canvas = el('canvas')
  const context = canvas.getContext('2d')
  if (!context) throw new Error('浏览器不支持图片缩放。')
  const types = ['image/webp', 'image/jpeg']
  for (let attempt = 0; attempt < 6; attempt++) {
    canvas.width = width
    canvas.height = height
    context.clearRect(0, 0, width, height)
    context.drawImage(image, 0, 0, width, height)
    for (const type of types) {
      for (const quality of [0.92, 0.8, 0.66, 0.52]) {
        const data = encodeCanvas(canvas, type, quality)
        if (data.startsWith(`data:${type};`) && imageBytes(data) <= IMAGE_LIMIT) return data
      }
    }
    width = Math.max(1, Math.round(width * 0.72))
    height = Math.max(1, Math.round(height * 0.72))
  }
  throw new Error('图片过大，压缩后仍超过 1 MiB，请换一张更小的图片。')
}

export interface ArtTarget { width: number; height: number; label: string }

function dataUri(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result ?? ''))
    reader.onerror = () => reject(new Error('读取图片失败。'))
    reader.readAsDataURL(file)
  })
}

/** Keep vector art intact; only raster uploads may need resizing. */
export async function prepareImage(file: File, target: ArtTarget): Promise<string> {
  if (file.type === SVG_TYPE || /\.svg$/i.test(file.name)) {
    if (file.size > IMAGE_LIMIT) throw new Error('SVG 图片不能超过 1 MiB。')
    const data = await dataUri(file.slice(0, file.size, SVG_TYPE))
    if (!sniffImage(data)) throw new Error('请使用 UTF-8 静态 SVG，仅支持基本图形、文字和渐变，不含 XML 声明、脚本、样式或外部资源。')
    return data
  }
  if (!SUPPORTED.includes(file.type)) throw new Error(`${target.label}只支持 PNG / JPEG / WebP / 静态 SVG 图片。`)
  const image = await loadBitmap(file)
  const downscale = file.size > IMAGE_LIMIT || image.naturalWidth > target.width || image.naturalHeight > target.height
  const dataUrl = downscale ? await shrink(image, target) : await dataUri(file)
  if (!sniffImage(dataUrl)) throw new Error(`${target.label}必须是不超过 1 MiB 的 PNG / JPEG / WebP 图片。`)
  return dataUrl
}

export interface ArtFieldOptions {
  label: string
  hint: string
  target: ArtTarget
  placeholder: string
  onChange: (value: string) => void
}

export interface ArtField {
  root: HTMLElement
  refresh: (value: string) => void
}

export function artField(value: string, options: ArtFieldOptions): ArtField {
  const root = el('div', 'wf-ws-art')
  const preview = el('div', 'wf-ws-art-preview')
  const img = el('img', 'wf-ws-art-img')
  img.alt = ''
  preview.append(img)
  const side = el('div', 'wf-ws-art-side')
  const info = el('p', 'wf-ws-hint')
  const actions = el('div', 'wf-ws-row')
  const pick = el('input')
  pick.type = 'file'
  pick.accept = SUPPORTED.join(',')
  pick.hidden = true
  const choose = el('button', 'wf-ws-btn', '选择图片')
  choose.type = 'button'
  const clear = el('button', 'wf-ws-btn wf-ws-btn-quiet', '清除')
  clear.type = 'button'
  actions.append(choose, clear)
  side.append(el('span', 'wf-ws-label', options.label), info, actions)
  root.append(preview, side)

  let current = value
  const render = () => {
    const type = current ? sniffImage(current) : null
    if (current && !type) {
      img.removeAttribute('src')
      preview.classList.add('wf-ws-art-bad')
      info.textContent = '当前图片格式无法识别，请重新上传 PNG / JPEG / WebP / 静态 SVG。'
    } else {
      preview.classList.toggle('wf-ws-art-bad', false)
      if (current) img.src = current
      else img.removeAttribute('src')
      preview.classList.toggle('wf-ws-art-empty', !current)
      info.textContent = current ? `${formatBytes(imageBytes(current))} · 已内嵌到规则文件` : `未上传，将使用占位图（${options.hint}）`
    }
    img.hidden = !current
  }

  choose.addEventListener('click', () => pick.click())
  pick.addEventListener('change', async () => {
    const file = pick.files?.[0]
    pick.value = ''
    if (!file) return
    choose.disabled = true
    info.textContent = '正在处理图片…'
    try {
      const dataUrl = await prepareImage(file, options.target)
      current = dataUrl
      options.onChange(current)
      render()
    } catch (error) {
      info.textContent = error instanceof Error ? error.message : '图片处理失败。'
    } finally {
      choose.disabled = false
    }
  })
  clear.addEventListener('click', () => {
    current = ''
    options.onChange('')
    render()
  })

  render()
  return {
    root,
    refresh(next: string) { current = next; render() },
  }
}

export type { Cleanup }
