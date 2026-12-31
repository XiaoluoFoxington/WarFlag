/** Match the server's matrix notation without padding rectangular imports. */
export function matrixRows(text: string): string[][] {
  const raw = text.trim().replace(/\.$/, '').toLowerCase()
  if (!raw) return []
  const tokens = (line: string) => line.split(/[,;\s]+/).filter(Boolean)
  if (/[\r\n]/.test(raw)) return raw.split(/[\r\n]+/).filter(line => line.trim()).map(tokens)
  const flat = tokens(raw)
  const n = Math.sqrt(flat.length)
  if (!Number.isInteger(n)) return [flat]
  return Array.from({ length: n }, (_, i) => flat.slice(i * n, (i + 1) * n))
}
