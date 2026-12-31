import templates from '../warflag/legacy-blocks.json' with { type: 'json' }
import type { Pack } from './types'

type Kind = keyof typeof templates

function hasAbility(item: unknown): item is { ability: unknown; hooks?: unknown; counter?: unknown } {
  return typeof item === 'object' && item !== null && Object.hasOwn(item, 'ability')
}

/** Legacy effects ran before custom hooks. Give each entity its own editable copy. */
export function migrateEntity<T>(kind: Kind | 'hooks', item: T): T {
  if (kind === 'hooks' || !hasAbility(item)) return item
  const { ability, ...entity } = item
  const table: Record<string, unknown[]> = templates[kind]
  if (typeof ability !== 'string' || !Object.hasOwn(table, ability)) throw new Error('无法识别旧版规则中的 ability，请检查文件。')
  if (kind === 'card' && item.counter === true) throw new Error('反制牌不携带效果。')
  if (!Array.isArray(item.hooks)) throw new Error('旧版规则中的 hooks 必须是数组。')
  const added = structuredClone(table[ability])
  return { ...entity, hooks: [...added, ...item.hooks] } as T
}

function migrateList<T>(kind: Kind, list: T[]): T[] {
  // Imports still go through server validation; do not repair malformed collections.
  return Array.isArray(list) && list.some(hasAbility) ? list.map(item => migrateEntity(kind, item)) : list
}

/** Don't normalize, reorder, or rewrite packs already made entirely of blocks. */
export function migratePack(pack: Pack): Pack {
  const units = migrateList('unit', pack.units)
  const cards = migrateList('card', pack.cards)
  const countries = migrateList('country', pack.countries)
  if (units === pack.units && cards === pack.cards && countries === pack.countries) return pack
  return { ...pack, units, cards, countries }
}
