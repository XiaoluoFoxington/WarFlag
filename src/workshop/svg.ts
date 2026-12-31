import policy from '../../warflag/svg-policy.json'

const attributes = new Map<string, RegExp>()
for (const { names, pattern } of policy.attributes) {
  const check = new RegExp(`^${pattern}$`)
  for (const name of names) attributes.set(name, check)
}

/** Match the server's static subset. Never attach parsed nodes to the page. */
export function isStaticSvg(bytes: Uint8Array): boolean {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  if (/\0|<[!?]/.test(text) || text.split('<', 2 * policy.maxElements + 2).length > 2 * policy.maxElements + 1) return false
  const root = new DOMParser().parseFromString(text, 'image/svg+xml').documentElement
  let count = 0
  function check(element: Element, depth: number): boolean {
    if (++count > policy.maxElements || depth > policy.maxDepth) return false
    if (element.namespaceURI !== policy.namespace) return false
    if (element === root ? element.localName !== 'svg' : !policy.elements.includes(element.localName)) return false
    for (const attr of element.attributes) {
      if (attr.namespaceURI === 'http://www.w3.org/2000/xmlns/') continue
      if (!attributes.get(attr.name)?.test(attr.value.trim())) return false
    }
    for (const child of element.children) if (!check(child, depth + 1)) return false
    return true
  }
  return check(root, 1)
}
