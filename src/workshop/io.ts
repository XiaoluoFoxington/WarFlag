import { migrateEntity, migratePack } from '../legacy'
import { api } from '../net'
import type { Pack } from '../types'
import { download, readText } from './dom'
import { deepClone } from './model'

export type EntityKind = 'unit' | 'card' | 'country' | 'hooks'

export interface EntityFile {
  version: 1
  kind: EntityKind
  data: unknown
}

export function entityFile(kind: EntityKind, data: unknown): EntityFile {
  return { version: 1, kind, data: deepClone(migrateEntity(kind, data)) }
}

export async function validateEntity(file: EntityFile): Promise<void> {
  await api('validate-entity', file)
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    throw new Error('不是有效的 JSON 文件。')
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function saveEntityFile(kind: EntityKind, data: unknown, title: string): void {
  download(`${title || 'warflag'}.${kind}.json`, JSON.stringify(entityFile(kind, data), null, 2))
}

/** Read and validate a standalone entity file; throws a Chinese Error on failure. */
export async function readEntityFile(file: File, expected: EntityKind): Promise<unknown> {
  const text = await readText(file)
  const parsed = parseJson(text)
  if (!isRecord(parsed)) throw new Error('实体文件必须是 JSON 对象。')
  if (parsed.version !== 1) throw new Error('暂不支持此文件版本，请导入第 1 版文件。')
  if (parsed.kind !== expected) throw new Error(`这不是「${expected}」类型的实体文件。`)
  parsed.data = migrateEntity(expected, parsed.data)
  await api('validate-entity', parsed)
  return parsed.data
}

export function savePackFile(pack: Pack): void {
  const name = pack.name.trim() || 'warflag-规则'
  download(`${name}.pack.json`, JSON.stringify(migratePack(pack)))
}

/** Parse a full rule pack file without validating cross references (caller validates). */
export async function readPackFile(file: File): Promise<Pack> {
  const text = await readText(file)
  const parsed = parseJson(text)
  if (!isRecord(parsed)) throw new Error('规则包必须是 JSON 对象。')
  return migratePack(parsed as unknown as Pack)
}
