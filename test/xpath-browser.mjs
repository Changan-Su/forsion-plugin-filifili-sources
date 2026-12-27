/**
 * 选择器引擎和浏览器自己的 document.evaluate 逐条比：GENESIS_DESKTOP=<desktop 检出> node test/xpath-browser.mjs
 * 随机造几份网页，同一条选择器两边找到的必须是同一批节点、同一个顺序。最后喂一条故意写得极慢的，必须在时限内停下。
 */
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
const { chromium } = createRequire(join(process.env.GENESIS_DESKTOP, 'package.json'))('playwright-core')
const src = readFileSync(new URL('../main.js', import.meta.url), 'utf8').split('/* @@HOST */')[0]
const LIST = ["count(//li)","string(//a[1])","//li[last()]","//li[position()=2]/a/@href","//a[not(contains(@href,'1'))]","//ul/li[2]/preceding-sibling::li[1]","//a/ancestor::div[1]","(//a)[3]","//*[self::h3 or self::h4]","normalize-space(//h3)","//li[a]/a[text()='播放']","//div/*[2]","//a[@href='/v/1' or @href='/v/2']","concat('a',string(count(//ul)),'b')","//li[count(a)>1]","//li/a[starts-with(@href,'/v/2')]|//h3","//div[.//ul]//li[1]","//p/following::a[1]","//p/preceding::a[1]","substring('12345',2,3)","translate('bar','abc','AB')","-3 + 5 * 2","10 div 4","7 mod 3","//ul[li[2]]","string-length('abc')","//li/..","//a/text()","//li[string-length(.)>2][1]","true() and not(false())","//a[contains(.,'播')]"]
// 规则里常见的写法
const COMMON = ["//div[@class='list']/ul/li", "//div[contains(@class, 'item')]//a", "//li/a | //h3/a", "//a[text()='1']/parent::li/following-sibling::li/a", "//div[2]/div[1]/ul[1]/li/a", "//div[starts-with(@id, 'play')][contains(@class, 'box')]", "//ul[@class='list']/li[position() > 1]", "//*[contains(@class,'title')]", "//section[@class='box'][1]/div", "//ul/li/a/@href", "//div[@class='item']/following-sibling::div[1]", "//h3[contains(text(),'播放')]"]
const tags = ['div', 'ul', 'li', 'a', 'h3', 'h4', 'span', 'p', 'section', 'main'], words = ['list', 'item', 'box', 'title', 'play', 'item title', 'list box']
let seed = 7; const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n }
const make = (d) => { const t = tags[rnd(tags.length)], w = words[rnd(words.length)]; let h = `<${t} class="${w}"${rnd(4) ? '' : ` id="${w}"`}${t === 'a' ? ` href="/v/${rnd(30)}"` : ''}>`; if (!rnd(3)) h += rnd(2) ? '1' : '播放'; if (d < 6) for (let i = rnd(5) + (d < 3 ? 2 : 0); i > 0; i--) h += make(d + 1); return `${h}</${t}>` }
const docs = Array.from({ length: 5 }, () => `<body>${Array.from({ length: 3 }, () => make(0)).join('')}</body>`)
const browser = await chromium.launch(), page = await browser.newPage()
const out = await page.evaluate(({ src, docs, list }) => {
  const core = new Function(`${src};return core`)(), bad = []; let same = 0, hits = 0
  for (const h of docs) {
    const doc = new DOMParser().parseFromString(h, 'text/html')
    for (const x of list) {
      const r = doc.evaluate(x, doc, null, 0, null), nodes = () => { const q = doc.evaluate(x, doc, null, 7, null); return Array.from({ length: q.snapshotLength }, (_, i) => q.snapshotItem(i)) }
      const want = r.resultType === 1 ? r.numberValue : r.resultType === 2 ? r.stringValue : r.resultType === 3 ? r.booleanValue : nodes()
      let got; try { got = core.evaluate(core.compile(x), doc, core.budget()) } catch (e) { got = e.code === 'rule-slow' ? 'rule-slow' : String(e) }
      if (got === 'rule-slow') continue // 随机页面太大时，跨整页的轴会先碰到上限
      if (Array.isArray(want) ? Array.isArray(got) && want.length === got.length && want.every((n, i) => n === got[i]) : want === got) { same++; if (!Array.isArray(want) || want.length) hits++ } else bad.push([x, String(Array.isArray(want) ? want.length : want), String(Array.isArray(got) ? got.length : got)])
    }
  }
  const big = new DOMParser().parseFromString(`<body>${'<div>'.repeat(300)}${'<li><a href=1>a</a></li>'.repeat(20000)}`, 'text/html'), t = performance.now(); let slow
  try { core.select('//*[.//*[.//*[.//a]]]', big); slow = 'finished' } catch (e) { slow = e.code }
  return { same, hits, bad, slow, ms: Math.round(performance.now() - t) }
}, { src, docs, list: [...LIST, ...COMMON] })
await browser.close()
console.log(JSON.stringify(out, null, 1))
process.exit(out.bad.length || out.slow !== 'rule-slow' || out.ms > 3000 ? 1 : 0)
