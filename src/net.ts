import type { Command, Pack, Session, View } from './types'

export class ApiError extends Error {
  constructor(message: string, public status: number) { super(message) }
}

export async function api<T>(path: string, body?: unknown, token?: string, signal?: AbortSignal): Promise<T> {
  const headers: Record<string,string> = {Accept: 'application/json'}
  if (token) headers.Authorization = `Bearer ${token}`
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  const ctrl = new AbortController()
  const timeout = window.setTimeout(() => ctrl.abort(), 30000)
  const stop = () => ctrl.abort()
  signal?.addEventListener('abort', stop)
  try {
    const res = await fetch(`/api/${path}`, {
      method: body === undefined ? 'GET' : 'POST', headers, cache: 'no-store',
      body: body === undefined ? undefined : JSON.stringify(body), signal: ctrl.signal,
    })
    const data = await res.json()
    if (!res.ok) throw new ApiError(typeof data?.detail === 'string' ? data.detail : `请求失败（${res.status}）`, res.status)
    return data as T
  } catch (e) {
    if (e instanceof ApiError) throw e
    throw new ApiError('无法连接房主，请检查网络和服务器。', 0)
  } finally {
    signal?.removeEventListener('abort', stop)
    clearTimeout(timeout)
  }
}

export const validate = async (pack: Pack) => { await api('validate', pack) }
export const pathFor = (code: string) => `rooms/${encodeURIComponent(code.trim().toUpperCase())}`
export function resume(code: string, token: string): Promise<Session> {
  return api(`${pathFor(code)}/session`, undefined, token.trim())
}

/** Ignore delayed replies from earlier revisions or a screen that was closed. */
export class Channel {
  private abort = new AbortController()
  private retry = 0
  private retryTimer = 0
  private sending = false
  private path: string
  private token: string
  private rev: number
  private online: string
  constructor(session: Session, private render: (v:View)=>void, private notify: (message: string)=>void) {
    this.rev = session.view.rev
    this.online = String(session.view.online)
    this.token = session.token
    this.path = pathFor(session.code)
  }
  close() {
    this.abort.abort()
    clearTimeout(this.retryTimer)
  }
  private receive(v: View) {
    if (this.abort.signal.aborted || v.rev < this.rev) return
    if (v.rev === this.rev && this.online === String(v.online)) return
    this.rev = v.rev; this.online = String(v.online)
    this.render(v)
  }
  async poll() {
    if (this.abort.signal.aborted) return
    let view: View
    try {
      const endpoint = this.token ? 'state' : 'watch'
      view = await api<View>(`${this.path}/${endpoint}?after=${this.rev}`, undefined, this.token, this.abort.signal)
    } catch (e) {
      if (this.abort.signal.aborted) return
      if (e instanceof ApiError && [401,403,404,410].includes(e.status)) {
        this.notify(e.message); this.close(); return
      }
      if (!this.retry++) this.notify('连接中断，正在重连…')
      this.retryTimer = window.setTimeout(() => void this.poll(), Math.min(8000, this.retry*1200))
      return
    }
    if (this.retry) this.notify('已重新连接')
    this.retry = 0
    this.receive(view)
    if (view.phase !== 'closed' && !this.abort.signal.aborted) {
      this.retryTimer = window.setTimeout(() => void this.poll(), 80)
    }
  }
  async send(action: Command) {
    if (!this.token) throw new Error('观战模式不能操作对局')
    if (this.sending || this.abort.signal.aborted) throw new Error('正在同步')
    this.sending = true
    try {
      const view = await api<View>(`${this.path}/action`, { rev: this.rev, action }, this.token, this.abort.signal)
      this.receive(view)
    } catch (e) {
      if (!this.abort.signal.aborted) this.notify(e instanceof Error ? e.message : '操作失败')
      throw e
    } finally { this.sending = false }
  }
}
