import { migratePack } from './legacy'
import type { Pack, View } from './types'

export interface Draft { id: string; title: string; modified: number; pack: Pack }
export type Summary = Omit<Draft, 'pack'>
export interface Ticket { code: string; token: string; name: string; title: string; phase: View['phase']; modified: number }

let db: Promise<IDBDatabase> | undefined
function openDb() {
  if (!db) db = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('warflag-local', 1)
    request.onupgradeneeded = () => {
      request.result.createObjectStore('packs', {keyPath:'id'})
      request.result.createObjectStore('index', {keyPath:'id'})
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => { db = undefined; reject(new Error('无法访问本地规则库，请允许网站存储。')) }
  })
  return db
}

async function transact<T>(mode: IDBTransactionMode, operation: (tx: IDBTransaction) => IDBRequest<T>) {
  const storage = await openDb()
  return new Promise<T>((resolve,reject) => {
    const tx = storage.transaction(['packs','index'], mode)
    const req = operation(tx)
    tx.oncomplete = () => resolve(req.result)
    tx.onabort = () => reject(new Error('规则库读写失败，请检查可用空间并导出备份。'))
  })
}

export async function listPacks(): Promise<Summary[]> {
  const all: Summary[] = await transact('readonly', tx => tx.objectStore('index').getAll())
  return all.sort((a,b) => b.modified - a.modified)
}
export async function loadPack(id: string): Promise<Pack> {
  const draft: Draft = await transact('readonly', tx => tx.objectStore('packs').get(id))
  if (!draft) throw new Error('草稿已不存在，请刷新规则库。')
  return migratePack(draft.pack)
}
export async function savePack(id: string, pack: Pack) {
  const meta = {id, title: pack.name.trim() || '未命名规则', modified: Date.now()}
  const draft = {...meta, pack: migratePack(pack)}
  await transact('readwrite', tx => {
    tx.objectStore('index').put(meta)
    return tx.objectStore('packs').put(draft)
  })
}
export async function deletePack(id: string) {
  await transact('readwrite', tx => {
    tx.objectStore('index').delete(id)
    return tx.objectStore('packs').delete(id)
  })
}
export async function addPack(pack: Pack) {
  const id = [...crypto.getRandomValues(new Uint32Array(4))].join('-')
  await savePack(id, pack)
  return id
}
export const blank = (): Pack => ({version:1, name:'新规则', description:'', author:'', units:[], cards:[], countries:[]})

export async function defaultPack(): Promise<Pack> {
  // Cache only the source text; each workshop copy gets its own editable objects.
  const {default: source} = await import('../docs/other/默认规则.pack.json?raw')
  return migratePack(JSON.parse(source))
}

const seatKey = 'warflag.seats.v1'
export function tickets(): Ticket[] {
  try {
    const items = JSON.parse(localStorage.getItem(seatKey) || '[]')
    return Array.isArray(items) ? items.filter(t => t && typeof t.code === 'string' && typeof t.token === 'string') : []
  } catch { return [] }
}
export function remember(ticket: Ticket) {
  const rest = tickets().filter(t => t.token !== ticket.token)
  localStorage.setItem(seatKey, JSON.stringify([ticket,...rest]))
}
export function forget(token: string) {
  localStorage.setItem(seatKey, JSON.stringify(tickets().filter(t => t.token !== token)))
}
