/**
 * 自检：node check.mjs [名字里的字]。纯函数部分，几秒跑完；界面、许可和播放在 test/ui.cjs 里走真的 Forsion。
 * 规则里的网站都是编的（.example）。
 */
import { strict as A } from 'node:assert'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parse } from './test/mini-dom.mjs'

const root = import.meta.dirname, SRC = readFileSync(join(root, 'main.js'), 'utf8')
const core = new Function(`${SRC.split('/* @@HOST */')[0]};return core`)()
const only = process.argv[2], all = [], T = (n, f) => all.push([n, f])
const code = (c) => (e) => e.code === c
const BASE = 'https://shows.example/'
const RULE = { api: '5', type: 'anime', name: '青禾放映', version: '1.3', baseURL: BASE, searchURL: `${BASE}search?wd=@keyword`, searchList: "//ul[@class='list']/li", searchName: '//h3/a', searchResult: '//h3/a', chapterRoads: "//div[@class='road']/ul", chapterResult: '//li/a' }
const SEARCH = '<main><ul class="list"><li><img src="x"><h3><a href="/show/1">晨雾邮局</a></h3><p>Fog</p></li><li><h3><a href="http://shows.example/show/2">晨雾邮局 第二季</a></h3></li><li><h3><a href="/show/1">晨雾邮局</a></h3></li></ul></main>'
const texts = (ns) => ns.map((n) => n.textContent.trim())

T('选择器：路径从给它的那一块算起，不回到整页', () => {
  const doc = parse('<div><ul><li><a href="1">一</a></li><li><a href="2">二</a></li></ul></div><p><a href="3">三</a></p>'), [, second] = core.select('//li', doc)
  A.deepEqual(texts(core.select('//a', second)), ['二']); A.deepEqual(texts(core.select('/a', second)), ['二']); A.deepEqual(core.select('', second), [second]); A.deepEqual(core.select('//', second), [second])
  A.deepEqual(texts(core.select("/self::*/preceding-sibling::li/a | //a", second)), ['一', '二'])
})
T('选择器：看不懂的写法当场报错，算不完的停下', () => {
  for (const x of ['//li[', '//li[foo()]', "document('x')", '//li]', '//li[contains(.)]', 'a b', '//li[constructor()]', `//a${'['.repeat(3000)}`]) A.throws(() => core.compile(x), code('bad-xpath'), x)
  const doc = parse(`<div>${'<ul><li><a href="1">x</a></li></ul>'.repeat(1500)}</div>`), t = Date.now()
  A.throws(() => core.select('//*[count(//*[count(//*) > 1]) > 1]', doc), code('rule-slow')); A.ok(Date.now() - t < 3000)
})
T('规则：级别太高、网址不对、写法不对，各说各的', () => {
  const r = core.rule(RULE); A.deepEqual([r.name, r.level, r.host, r.version], ['青禾放映', 5, 'shows.example', '1.3'])
  for (const [patch, c] of [[{ api: '11' }, 'too-new'], [{ api: 'x' }, 'not-rule'], [{ baseURL: 'file:///etc/passwd' }, 'bad-url'], [{ baseURL: 'javascript:alert(1)' }, 'bad-url'], [{ searchURL: 'ftp://a.example/@keyword' }, 'bad-url'], [{ searchList: '//li[' }, 'bad-xpath'], [{ searchName: '' }, 'bad-xpath'], [{ type: 'manga' }, 'not-anime'], [{ name: '' }, 'not-rule']]) A.throws(() => core.rule({ ...RULE, ...patch }), code(c), JSON.stringify(patch))
  A.equal(core.rule({ ...RULE, baseURL: 'http://shows.example/' }).base, BASE)
})
T('规则要访问的网站：搜索、接口、播放页不在一处时都列出来', () => {
  A.deepEqual(core.hostsOf(core.rule(RULE)), ['shows.example'])
  const r = core.rule({ ...RULE, searchMode: 'api', chapterMode: 'api', searchApiConfig: { request: { url: 'https://api.example/s' }, listPath: '$[*]', namePath: '$.n', sourcePath: '$.i' }, chapterApiConfig: { request: { url: 'https://api2.example/@source' }, episodePage: { url: 'https://play.example/@source/@episodeUrl' } } })
  A.deepEqual(core.hostsOf(r).sort(), ['api.example', 'api2.example', 'play.example', 'shows.example'])
})
T('粘贴：一条、一组、一行一条、分享链接、网址；同名的取后一条', () => {
  A.equal(core.readRules(JSON.stringify(RULE)).rules.length, 1)
  const many = core.readRules(JSON.stringify([RULE, { ...RULE, name: '云帆剧场' }, { ...RULE, version: '2' }, { ...RULE, name: '新的', api: '99' }, 7])); A.deepEqual(many.rules.map((x) => [x.rule.name, x.rule.version]), [['青禾放映', '2'], ['云帆剧场', '1.3']]); A.deepEqual(many.bad.map((x) => x.code), ['too-new', 'not-rule'])
  A.equal(core.readRules(`${JSON.stringify(RULE)}\n${JSON.stringify({ ...RULE, name: 'b' })}`).rules.length, 2)
  A.equal(core.readRules(`kazumi://${Buffer.from(JSON.stringify(RULE)).toString('base64')}`).rules[0].rule.name, '青禾放映')
  A.deepEqual(core.readRules('https://github.com/someone/rules').links, ['https://raw.githubusercontent.com/someone/rules/HEAD/index.json']); A.deepEqual(core.readRules('随便写的').bad.map((x) => x.code), ['not-rule']); A.deepEqual(core.readRules('  '), { rules: [], bad: [], links: [] })
})
T('规则仓库的目录：名单和整份都认；别的不认', () => {
  const l = core.readIndex([{ name: '甲 乙', version: '1.0' }, { name: '甲 乙' }, {}], 'https://rules.example/r/index.json'); A.deepEqual(l.map((x) => [x.name, x.url]), [['甲 乙', 'https://rules.example/r/%E7%94%B2%20%E4%B9%99.json']])
  A.equal(core.readIndex([RULE], 'https://rules.example/index.json')[0].raw, RULE); for (const x of [{}, [], 'x', null, [1]]) A.throws(() => core.readIndex(x, 'https://a.example/'), code('not-index'))
  A.ok(core.newer('1.10', '1.9')); A.ok(!core.newer('1.9', '1.9')); A.ok(!core.newer('', '1.0')); A.ok(core.newer('2', '1.9.9'))
})
T('请求：GET、POST、接口；番名转义，规则写不进 Cookie', () => {
  A.equal(core.searchRequest(core.rule(RULE), 'a&b 晨').url, `${BASE}search?wd=a%26b%20%E6%99%A8`)
  const post = core.searchRequest(core.rule({ ...RULE, usePost: true }), 'a&b'); A.deepEqual([post.method, post.url, post.body], ['POST', `${BASE}search`, 'wd=a%26b'])
  const api = core.rule({ ...RULE, searchMode: 'api', searchApiConfig: { request: { method: 'POST', url: `${BASE}api/@keyword`, headers: { 'X-App': '1', Cookie: 'a=1' }, query: { n: 30, q: '@keyword' }, bodyType: 'json', body: { k: '@keyword', f: { t: [2] } } }, listPath: '$.d[*]', namePath: '$.n', sourcePath: '$.i' } }), q = core.searchRequest(api, 'x"y')
  A.equal(q.url, `${BASE}api/x%22y?n=30&q=x%22y`); A.deepEqual(JSON.parse(q.body), { k: 'x"y', f: { t: [2] } }); A.equal(q.headers['x-app'], '1'); A.equal(q.headers.cookie, undefined); A.equal(q.headers.referer, BASE)
})
T('搜索结果：去重，地址补全，http 换成 https', () => {
  A.deepEqual(core.readSearch(core.rule(RULE), parse(SEARCH), `${BASE}search`), [{ title: '晨雾邮局', url: `${BASE}show/1` }, { title: '晨雾邮局 第二季', url: `${BASE}show/2` }])
})
T('搜不到和规则过时分得开；要验证的认得出', () => {
  const r = core.rule(RULE), o = { titles: ['晨雾邮局'] }
  A.deepEqual(core.readSearch(r, parse('<main><p>没有结果</p></main>'), BASE, o), [])
  A.throws(() => core.readSearch(r, parse('<div class="new"><a href="/s/1">晨雾邮局 更新至11集</a></div>'), BASE, o), code('stale'))
  A.throws(() => core.readSearch(r, parse('<ul class="list"><li><b>换了样子</b></li></ul>'), BASE, o), code('stale'))
  const g = core.rule({ ...RULE, antiCrawlerConfig: { enabled: true, captchaImage: "//img[@class='verify']" } }); A.throws(() => core.readSearch(g, parse('<img class="verify">'), BASE, o), code('check')); A.equal(core.readSearch(g, parse(SEARCH), BASE, o).length, 2)
})
T('选集：网页里的线路；没有线路算规则过时', () => {
  const r = core.rule(RULE), roads = core.readShow(r, parse('<div class="road"><ul><li><a href="/p/1-1">第01集</a></li><li><a href="/p/1-2">第02集</a></li><li><a href="javascript:;">更多</a></li></ul></div><div class="road"><ul></ul></div><div class="road"><ul><li><a href="/p/2-1">1</a></li></ul></div>'), BASE, {})
  A.deepEqual(roads.map((x) => x.eps.map((e) => [e.label, e.url])), [[['第01集', `${BASE}p/1-1`], ['第02集', `${BASE}p/1-2`]], [['1', `${BASE}p/2-1`]]]); A.throws(() => core.readShow(r, parse('<p>x</p>'), BASE, {}), code('stale'))
})
T('选集：接口的两种写法', () => {
  const api = (c) => core.rule({ ...RULE, chapterMode: 'api', chapterApiConfig: { request: { url: `${BASE}api/@source` }, ...c } })
  const a = api({ format: 'nested', roadsPath: '$.s[*]', roadNamePath: '$.n', episodesPath: '$.e[*]', episodeNamePath: '$.t', episodeUrlPath: '$.i', episodePage: { url: `${BASE}w/@source/@episodeUrl`, query: { r: '@roadIndex', n: '@episodeNumber' } } })
  A.equal(core.showRequest(a, { source: 'a/b' }).url, `${BASE}api/a%2Fb`)
  A.deepEqual(core.readShow(a, { s: [{ n: '主线', e: [{ t: '第1集', i: 9 }] }, { n: '空的', e: [] }] }, BASE, { source: '7' }), [{ name: '主线', eps: [{ label: '第1集', url: `${BASE}w/7/9?r=0&n=1` }] }])
  const d = api({ format: 'delimited', roadNamesPath: '$.f', roadEpisodesPath: '$.u' }); A.deepEqual(core.readShow(d, { f: 'm3u8$$$备用', u: `第1集$${BASE}1.m3u8#第2集$${BASE}2.m3u8$$$第1集$/v/1` }, BASE, {}).map((x) => [x.name, x.eps.map((e) => e.url)]), [['m3u8', [`${BASE}1.m3u8`, `${BASE}2.m3u8`]], ['备用', [`${BASE}v/1`]]])
})
T('名字：一样的排最前，季数对不上的不算包含；搜不到时去掉季数再试', () => {
  A.deepEqual(core.ranked([{ title: '晨雾邮局 第二季' }, { title: '别的' }, { title: '晨雾·邮局！' }], ['晨雾邮局', 'Fog Post']).map((x) => [x.title, x.score]), [['晨雾·邮局！', 3], ['晨雾邮局 第二季', 1], ['别的', 1]])
  A.equal(core.score('晨雾邮局 第2季 完结', ['晨雾邮局 第二季']), 2); A.deepEqual(core.keywords(['晨雾邮局 第二季', 'x']), ['晨雾邮局 第二季', '晨雾邮局'])
})
T('第几集：各种写法；接着上一季数的用集号对；没有的说没有', () => {
  for (const [s, n] of [['第07集', 7], ['EP12', 12], ['12', 12], ['第12话 1080P', 12], ['1080P 第3集', 3], ['全集', 0], ['HD', 0], ['晨雾 05', 5], ['第11.5集', 11]]) A.equal(core.epNumber(s), n, s)
  const road = (...l) => ({ eps: l.map((label) => ({ label })) }); A.equal(core.findEpisode(road('第1集', '第3集', '第2集'), 2, '2'), 2); A.equal(core.findEpisode(road('第1集', '第2集'), 3, '3'), -1)
  A.equal(core.findEpisode(road('13', '14', '15'), 2, '14'), 1); A.equal(core.findEpisode(road('1', '2', '3'), 2, '14'), 1); A.equal(core.findEpisode(road('HD'), 1, '1'), 0); A.equal(core.findEpisode(road('上', '下'), 2, '2'), 1); A.equal(core.findEpisode(road('上', '下'), 3, '3'), -1)
  A.equal(core.findRoad([road('1'), road('1', '2')], 0, 2, '2'), 1); A.equal(core.findRoad([road('1', '2'), road('1', '2')], 1, 2, '2'), 1); A.equal(core.findRoad([road('1')], 0, 9, '9'), -1); A.equal(core.latest(road('第2集', '第10集')), 10)
})
T('记录：读不懂、版本更新的都不当成空的', () => {
  A.deepEqual(core.parse(null), core.blank()); for (const x of ['x', [], {}, { v: 1 }, { ...core.blank(), rules: [{}] }, { ...core.blank(), pos: [] }]) A.throws(() => core.parse(x), code('damaged')); A.throws(() => core.parse({ v: 2 }), code('newer'))
})
T('记录：更新规则不动顺序和开关；排序；删规则、退订仓库', () => {
  const raw = (name, version = '1') => ({ ...RULE, name, version }); let d = core.putRules([{ raw: raw('a') }, { raw: raw('b'), from: 'https://r.example/' }, { raw: raw('c') }], 1)(core.blank())
  d = core.editRule('b', { on: false })(d); d = core.putRules([{ raw: raw('b', '2') }], 2)(d); A.deepEqual(d.rules.map((x) => [core.nameOf(x), x.raw.version, x.on, x.from]), [['a', '1', true, undefined], ['b', '2', false, 'https://r.example/'], ['c', '1', true, undefined]])
  A.deepEqual(core.moveRule('c', 0)(d).rules.map(core.nameOf), ['c', 'a', 'b']); A.equal(core.moveRule('c', 3)(d), null); A.equal(core.dropRule('zz')(d), null)
  const G = core.rule({ ...RULE, antiCrawlerConfig: { enabled: true, captchaDetectType: 2, captchaDetectValue: 'verify-me' } }); A.throws(() => core.readShow(G, parse('<p>verify-me</p>'), BASE, {}, '<p>verify-me</p>'), { code: 'check' }); A.throws(() => core.readShow(G, parse('<p></p>'), BASE, {}, '<p></p>'), { code: 'stale' })
  const R = 'https://r.example/'; A.equal(core.renewRules(R, [{ raw: raw('b', '3'), from: R }], 3)(d).rules[1].raw.version, '3'); A.equal(core.renewRules(R, [{ raw: raw('gone', '3'), from: R }, { raw: raw('a', '9'), from: R }], 3)(d), null); A.equal(core.touchRepo('https://gone.example/', { at: 1 })(d), null)
  A.throws(() => core.rule({ ...RULE, baseURL: 'https://shows.example:8443/' }), { code: 'bad-url' })
  d = core.putRepo('https://r.example/', { at: 5 })(d); d = core.dropRepo('https://r.example/')(d); A.deepEqual([d.repos.length, d.rules.length, d.rules[1].from], [0, 3, undefined])
})
T('播放位置：每集一份，看完清掉，只留最近的；到结尾附近算看完', () => {
  let d = core.putPos(1, 2, 805.4, 1430, 1)(core.blank()); A.deepEqual(core.posOf(d, 1, 2), { t: 805, d: 1430 }); A.equal(core.posOf(d, 1, 3), null); A.equal(core.posOf(core.putPos(1, 2, 0, 0, 2)(d), 1, 2), null)
  d = { ...core.blank(), pos: Object.fromEntries(Array.from({ length: core.MAX_POS }, (_, i) => [`9:${i}`, [1, 2, i + 10]])) }; d = core.putPos(1, 1, 60, 100, 1e9)(d); A.equal(Object.keys(d.pos).length, core.MAX_POS); A.equal(d.pos['9:0'], undefined); A.ok(d.pos['1:1'])
  A.ok(core.watched(1330, 1430)); A.ok(!core.watched(1200, 1430)); A.ok(!core.watched(100, 0)); A.equal(core.clock(805), '13:25'); A.equal(core.clock(3725), '1:02:05')
})
T('包里没有规则、没有网站，清单对得上', () => {
  const m = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8')); A.deepEqual([m.id, m.extends.id, m.apiVersion, m.userSites, m.network, m.syncData], ['filifili-sources', 'filifili', 2, true, undefined, undefined])
  A.equal(m.extends.minVersion, '0.3.0')
  A.match(readFileSync(join(root, 'CHANGELOG.md'), 'utf8'), new RegExp(`^## ${m.version.replaceAll('.', '\\.')} `, 'm'))
  // 代码里只该有 GitHub 仓库页换成直接地址用到的那两个主机名
  A.deepEqual([...new Set([...SRC.matchAll(/https?:\\?\/\\?\/([a-z0-9][\w\\.-]*\.[a-z]{2,})/gi)].map((x) => x[1].replaceAll('\\', '')))].sort(), ['github.com', 'raw.githubusercontent.com']); A.ok(!/\beval\(|new Function|import\(/.test(SRC))
})
// 只搭播放器挂载点和按钮事件，界面的尺寸与图像解码交给窗口台架。
async function playerBench() {
  const win = new EventTarget(), b = { shots: [], notices: [], views: [], mounts: [], refresh: 0, watched: 0 }
  const box = (...children) => ({
    children, get firstChild() { return this.children[0] }, events: {},
    addEventListener(k, fn) { this.events[k] = fn }, removeEventListener(k) { delete this.events[k] },
    contains: (e) => !!e, replaceChildren() { this.children = [] }, prepend(e) { this.children.unshift(e) },
    after() {}, remove() {}, removeAttribute() {}, setAttribute() {}, querySelectorAll: () => [], querySelector: () => null,
    set innerHTML(s) {
      this.html = s
      if (s.includes('fls-cols')) {
        const stage = box(), foot = box()
        this.children = [box(box(box(stage, box()), foot), box(), box())]
        b.foot = foot; stage.querySelector = () => b.video
      }
    },
  })
  const rule = core.rule(RULE), pick = { rule: rule.name, url: BASE + 'show/1', latest: 4, road: 0, count: 1 }
  const doc = { ...core.blank(), rules: [{ raw: RULE }], picks: { 1: pick } }
  const info = { id: 1, title: '晨雾邮局', episodes: [1, 2, 3, 4].map((n) => ({ n, label: String(n), aired: n < 4 })) }
  const roads = [{ eps: [1, 2, 4].map((n) => ({ label: String(n), url: BASE + n + '.mp4' })) }]
  const ctx = {
    base: { view: () => ({ insert() {} }) }, registerView(v) { if (v.id === 'player') b.mount = v.mount }, registerCommand() {},
    openView: (id) => b.views.push(id), notify: (m) => b.notices.push(m), loadData: async () => doc, saveData: async () => {},
    sites: { subscribe() {}, request: async () => { b.allowed = true }, list: async () => [
      { host: 'shows.example', state: 'allowed' }, ...(b.allowed ? [{ host: 'video.example', state: 'allowed' }] : []),
    ] }, net: {},
    ui: { mountVideoPlayer(el, opts) {
      b.video = { readyState: 0, videoWidth: 0 }
      const h = {
        opts, seeks: [], last: { phase: 'opening', position: 0, duration: 0 }, state: () => h.last,
        report(phase, position = 0) { h.last = { phase, position, duration: 24 }; opts.onState(h.last) },
        seek: (t) => h.seeks.push(t), dispose() { h.disposed = true },
        async capture() { b.captures++; if (b.fail) throw Error(); return { position: 8.75, bytes: new Uint8Array([255, 216, 255]), mime: 'image/jpeg', width: 8, height: 6 } },
      }
      if (b.old) delete h.capture
      b.mounts.push(h); return h
    } },
  }
  const on = (name, fn) => win.addEventListener('filifili:' + name, (e) => fn(e.detail))
  on('ask', (d) => { if (d.show === 1) d.answer = info })
  on('refresh', () => b.refresh++)
  on('watched', (d) => { b.watched++; d.heard = true })
  on('shot', (d) => { b.shots.push(d); if (!b.silent) d.done = b.done ?? Promise.resolve(true) })
  const code = SRC.replace('queueMicrotask(paintPanel)', 'ctx.test = { state, boot, chapters, say, publish }; $&')
  const errors = [], log = { error: (...args) => errors.push(args), warn: (...args) => errors.push(args) }
  const stop = new Function('ctx', 'window', 'document', 'navigator', 'setInterval', 'console', code)(ctx, win, { createElement: () => box() }, {}, () => 0, log)
  b.stop = () => { stop(); A.deepEqual(errors, []) }
  await ctx.test.boot
  ctx.test.chapters.set([rule.name, rule.version, pick.url].join('\n'), { at: Date.now(), roads })
  b.captures = 0; b.state = ctx.test.state; b.publish = ctx.test.publish
  b.player = () => ctx.test.say('player', { show: 1 })
  b.open = () => b.mount({ append(el) { b.root = el } })
  b.click = () => b.root.events.click({ target: { closest: () => ({ dataset: { act: 'shot' } }) } })
  b.button = () => b.foot.firstChild.html.match(/data-act="shot"[^>]*/)?.[0]
  return b
}
const tick = () => new Promise((resolve) => setImmediate(resolve))
T('截图：首帧、点击、存好前换集、失败、未接收和旧播放器', async () => {
  const b = await playerBench()
  b.player().play(1); await tick(); let close = b.open(), h = b.mounts.at(-1)
  h.report('opening'); await tick(); A.match(b.button(), /disabled/); A.equal(b.player().now(), null)
  h.report('paused'); await tick(); A.match(b.button(), /disabled/)
  Object.assign(b.video, { readyState: 2, videoWidth: 8, videoHeight: 6 }); h.report('playing', 3); await tick()
  A.doesNotMatch(b.button(), /disabled/)
  const count = b.refresh
  h.report('playing', 4); h.report('playing', 5); await tick(); A.equal(b.refresh, count)
  h.last.position = 5.8; A.deepEqual(b.player().now(), { episode: 1, seconds: 5.8 })
  h.report('paused', 0); A.equal(b.player().now().seconds, 0); A.equal(b.state.play.pos, 0)
  b.click(); b.click(); await tick()
  A.equal(b.captures, 1); A.equal(b.shots[0].seconds, 8.75); A.equal(b.shots[0].image.width, 8); A.doesNotMatch(b.button(), /disabled/)
  let finish
  b.done = new Promise((r) => { finish = r }); b.click(); await tick(); A.match(b.button(), /disabled/)
  b.player().play(2); await tick(); A.ok(h.disposed); h.report('playing', 12)
  h = b.mounts.at(-1); Object.assign(b.video, { readyState: 2, videoWidth: 8, videoHeight: 6 }); h.report('playing', 1); await tick()
  A.ok(b.refresh > count); A.equal(b.player().now().episode, 2)
  b.click(); A.equal(b.captures, 2); finish(false); await tick(); A.equal(b.notices.length, 0)
  for (const kind of ['fail', 'silent']) {
    b[kind] = true; b.click(); await tick(); b[kind] = false; A.doesNotMatch(b.button(), /disabled/)
  }
  A.equal(b.notices.length, 2)
  h.report('ended', 24); await tick(); A.equal(b.player().now(), null)
  close(); b.old = true; close = b.open(); A.equal(b.button(), undefined); close(); b.stop()
})
T('播放事件：同集、重挂、切集和片尾跳转，拒绝越界、未播、缺集和删除的规则', async () => {
  const b = await playerBench(), api = b.player()
  A.deepEqual([0, 1, 2, 3, 4].map(api.has), [false, true, true, false, false])
  api.play(1); await tick(); let close = b.open(), h = b.mounts.at(-1)
  h.report('playing', 4); api.seek(1, 5940); A.equal(b.state.play.pos, 4); A.deepEqual(h.seeks, [])
  api.seek(1, 8); A.equal(b.views.length, 3); A.equal(b.mounts.length, 1); A.deepEqual(h.seeks, [8])
  h.report('paused', 4); A.equal(b.state.play.seekAt, 8); h.report('paused', 8); A.equal(b.state.play.seekAt, null)
  close(); await tick(); A.equal(b.player().now(), null)
  api.seek(1, 22); A.equal(b.views.at(-1), 'player'); close = b.open(); h = b.mounts.at(-1)
  A.equal(h.opts.startAt, 0); h.report('opening'); A.deepEqual(h.seeks, []); h.report('paused'); A.deepEqual(h.seeks, [22])
  h.report('paused', 22); api.seek(2, 23); await tick(); h = b.mounts.at(-1)
  A.equal(h.opts.startAt, 0); h.report('playing', 0); A.deepEqual(h.seeks, [23])
  h.opts.onError({ reason: 'not-allowed', hosts: ['video.example'], position: 2 }); await tick()
  A.ok(b.allowed && h.disposed); h = b.mounts.at(-1); h.report('paused', 2); A.deepEqual(h.seeks, [23])
  h.report('playing', 23); h.report('ended', 24); A.equal(b.watched, 0)
  h.report('playing', 5); for (const t of [6, 7, 8, 9]) h.report('playing', t)
  api.seek(2, 23); h.report('playing', 23); h.report('ended', 24); A.equal(b.watched, 0)
  h.report('playing', 17); for (const t of [18, 19, 20, 21, 22, 23]) h.report('playing', t)
  A.equal(b.watched, 1); await tick()
  b.state.doc.rules = []; b.publish(); await tick(); A.equal(b.player().seek, undefined)
  close(); b.stop()
})

let bad = 0
for (const [n, f] of all.filter(([n]) => !only || n.includes(only))) { try { await f(); console.log('PASS ', n) } catch (e) { bad++; console.log('FAIL ', n, '\n     ', String(e.stack).split('\n').slice(0, 14).join('\n      ')) } }
console.log(`\n${bad ? `${bad} 条没过` : '全部通过'}`)
process.exit(bad ? 1 : 0)
