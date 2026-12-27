// 只够测选择器用的小文档树：认写得规整的标签、属性和文字。真的网页由 test/ui.cjs 和 test/xpath-browser.mjs 在浏览器里过。
class N {
  constructor(type, name, value = '') { this.nodeType = type; this.nodeName = name; this.nodeValue = value; this.parentNode = null; this.kids = []; this.attributes = [] }
  get firstChild() { return this.kids[0] ?? null } get lastChild() { return this.kids.at(-1) ?? null }
  get nextSibling() { return this.parentNode?.kids[this.parentNode.kids.indexOf(this) + 1] ?? null } get previousSibling() { return this.parentNode?.kids[this.parentNode.kids.indexOf(this) - 1] ?? null }
  get textContent() { return this.nodeType === 3 ? this.nodeValue : this.kids.filter((k) => k.nodeType !== 8).map((k) => k.textContent).join('') }
  get parentElement() { return this.parentNode?.nodeType === 1 ? this.parentNode : null }
  getAttribute(n) { return this.attributes.find((a) => a.nodeName === n)?.nodeValue ?? null }
  all() { return this.kids.flatMap((k) => [k, ...k.all()]) }
  querySelectorAll(q) { if (q !== 'a[href]') throw new Error(q); return this.all().filter((n) => n.nodeName === 'A' && n.getAttribute('href') !== null) }
  querySelector(q) { return this.querySelectorAll(q)[0] ?? null }
  closest() { for (let n = this; n; n = n.parentElement) if (n.nodeName === 'A' && n.getAttribute('href') !== null) return n; return null }
  path() { const p = []; for (let n = this; n; n = n.ownerElement ?? n.parentNode) p.unshift(n); return p }
  compareDocumentPosition(o) {
    const a = this.path(), b = o.path(); let i = 0; while (a[i] && a[i] === b[i]) i++
    if (!a[i]) return 4; if (!b[i]) return 2
    const rank = (n) => (n.nodeType === 2 ? n.ownerElement.attributes.indexOf(n) - 1000 : n.parentNode.kids.indexOf(n)); return rank(a[i]) < rank(b[i]) ? 4 : 2
  }
}
const VOID = new Set(['img', 'br', 'input', 'meta', 'link', 'hr'])
const un = (s) => s.replace(/&(amp|lt|gt|quot|#39);/g, (_, k) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" })[k])
export function parse(html) {
  const doc = new N(9, '#document'); let at = doc
  const add = (n) => { n.parentNode = at; at.kids.push(n); return n }
  for (const m of html.matchAll(/<!--([\s\S]*?)-->|<\/([\w-]+)>|<([\w-]+)((?:\s+[\w-]+(?:="[^"]*")?)*)\s*\/?>|([^<]+)/g)) {
    if (m[1] !== undefined) add(new N(8, '#comment', m[1])); else if (m[2]) at = at.parentNode; else if (m[5]) add(new N(3, '#text', un(m[5])))
    else { const e = add(new N(1, m[3].toUpperCase())); for (const a of m[4].matchAll(/([\w-]+)(?:="([^"]*)")?/g)) { const x = new N(2, a[1], un(a[2] ?? '')); x.ownerElement = e; e.attributes.push(x) } if (!VOID.has(m[3])) at = e }
  }
  return doc
}
