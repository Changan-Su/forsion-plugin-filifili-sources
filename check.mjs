/**
 * 自检：node check.mjs [名字里的字]。用假宿主测规则、播放和连接测试。真窗口在 test/ui.cjs 里走。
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
  A.equal(m.extends.minVersion, '0.4.0')
  A.equal(m.version, '0.3.0')
  A.equal(new Function(`${SRC.split('/* @@HOST */')[0]};return APP.version`)(), m.version)
  A.match(readFileSync(join(root, 'CHANGELOG.md'), 'utf8'), new RegExp(`^## ${m.version.replaceAll('.', '\\.')} `, 'm'))
  // 代码里只该有 GitHub 仓库页换成直接地址用到的那两个主机名
  A.deepEqual([...new Set([...SRC.matchAll(/https?:\\?\/\\?\/([a-z0-9][\w\\.-]*\.[a-z]{2,})/gi)].map((x) => x[1].replaceAll('\\', '')))].sort(), ['github.com', 'raw.githubusercontent.com']); A.ok(!/\beval\(|new Function|import\(/.test(SRC))
})
// 只搭播放器挂载点和按钮事件，界面的尺寸与图像解码交给窗口台架。
async function playerBench(ls = new Map()) {
  const win = new EventTarget(), b = { shots: [], notices: [], views: [], mounts: [], refresh: 0, watched: 0 }
  const box = (...children) => ({
    children, dataset: {}, classList: { add() {} }, get firstChild() { return this.children[0] }, events: {},
    addEventListener(k, fn) { this.events[k] = fn }, removeEventListener(k) { delete this.events[k] },
    contains: (e) => !!e, replaceChildren(...els) { this.children = els }, prepend(e) { this.children.unshift(e) },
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
    openView: (id) => b.views.push(id), closeView: (id) => b.views.push('close:' + id),
    notify: (m) => b.notices.push(m), loadData: async () => doc, saveData: async (d) => { b.saved = d },
    sites: { subscribe() {}, request: async () => { b.allowed = true }, list: async () => [
      { host: 'shows.example', state: 'allowed' }, ...(b.allowed ? [{ host: 'video.example', state: 'allowed' }] : []),
    ] }, net: {},
    ui: {
      mountEmptyState(el, opts) { b.empty = opts; return { dispose() {} } },
      openDialog(opts) {
        const el = box(), nodes = new Map()
        const node = (key) => { if (!nodes.has(key)) nodes.set(key, box()); return nodes.get(key) }
        el.querySelector = node
        const copy = node('[data-act="copy"]')
        copy.querySelector = () => copy
        const close = opts.mount(el)
        b.dialog = { node, close, blocks: () => node('.fls-tests').children, click: (act) => el.events.click({ target: { closest: () => ({ dataset: { act } }) } }) }
        return { close }
      },
      mountVideoPlayer(el, opts) {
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
  on('open', (d) => { b.views.push(d) })
  on('watched', (d) => { b.watched++; d.heard = true })
  on('shot', (d) => { b.shots.push(d); if (!b.silent) d.done = b.done ?? Promise.resolve(true) })
  const code = SRC.replace('queueMicrotask(paintPanel)', 'ctx.test = { state, boot, chapters, say, publish, adopt, edit, testDialog, videosIn, lookup, passCheck, job: () => job, connectionTests, previewVideo, testText, testReason, lastTest, ruleState, recentShow, returnToShow, note, rulesParts, rowOf, coverParts }; $&')
  const errors = [], log = { error: (...args) => errors.push(args), warn: (...args) => errors.push(args) }
  b.ls = ls
  const stop = new Function('ctx', 'window', 'document', 'navigator', 'setInterval', 'console', 'DOMParser', 'localStorage', 'setTimeout', code)(
    ctx, win, { createElement: () => box() }, { clipboard: { writeText: async (s) => { b.copied = s } } }, () => 0, log, class { parseFromString(s) { return parse(s) } },
    { getItem: (k) => ls.get(k), setItem: (k, v) => ls.set(k, v) },
    (fn, ms) => { b.delay = ms; return setTimeout(fn, ms === 20_000 && b.fault === 'play-timeout' ? 0 : ms === 1500 && b.fast ? 0 : ms) })
  b.ctx = ctx
  b.stop = () => { stop(); A.deepEqual(errors, []) }
  await ctx.test.boot
  ctx.test.chapters.set([rule.name, rule.version, pick.url].join('\n'), { at: Date.now(), roads })
  b.captures = 0; b.state = ctx.test.state; b.publish = ctx.test.publish
  b.player = () => ctx.test.say('player', { show: 1 })
  b.open = () => b.mount({ append(el) { b.root = el } })
  b.click = (act = 'shot') => b.root.events.click({ target: { closest: () => ({ dataset: { act } }) } })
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

T('返回：先记播放位置，打开原来的番再关页；没有 closeView 也能切回主页面', async () => {
  const b = await playerBench()
  b.player().play(1); await tick()
  const close = b.open(), h = b.mounts.at(-1)
  h.report('playing', 2); h.report('playing', 8); await tick()
  A.match(b.root.firstChild.html, /返回晨雾邮局/)
  b.click('return'); await tick()
  A.equal(b.saved.pos['1:1'][0], 8)
  A.deepEqual(b.views.slice(-2), [{ show: 1, returning: true }, 'close:player'])
  b.ctx.test.returnToShow('rules', 1)
  A.deepEqual(b.views.slice(-2), [{ show: 1, returning: true }, 'close:rules'])
  delete b.ctx.closeView
  b.ctx.test.returnToShow('rules')
  A.deepEqual(b.views.at(-1), { show: null, returning: true })
  close(); b.stop()
})

const CHAPTER = '<div class="road"><ul><li><a href="/watch/one?secret=page">第一集</a></li></ul></div>'
const waitFor = async (check) => {
  for (let i = 0; i < 200; i++) { if (check()) return; await tick() }
  A.fail('没有收到测试结果')
}
async function connections(fault = '', count = 1, title = '晨雾邮局') {
  const b = await playerBench(), { ctx } = b
  const items = b.state.doc.rules = Array.from({ length: count }, (_, i) => ({ raw: { ...RULE, name: '规则' + i, baseURL: BASE + 'home?secret=base' } }))
  const calls = [], states = [], metrics = { requests: 0, max: 0, video: 0, maxVideo: 0, disposed: 0 }
  const raise = (code, extra) => { throw Object.assign(Error(code), { code, ...extra }) }
  b.fault = fault
  if (fault === 'denied') {
    b.state.sites.clear()
    ctx.sites.list = async () => [{ host: 'shows.example', state: 'refused' }]
  }
  ctx.net.request = async (url) => {
    const path = new URL(url).pathname
    calls.push(path)
    metrics.max = Math.max(++metrics.requests, metrics.max)
    await tick(); metrics.requests--
    if (b.fault === 'offline') raise('net_failed')
    if (b.fault === 'timeout') raise('net_timeout')
    let body = '<p>主页</p>', status = b.fault === 'http' ? 404 : 200
    if (path === '/home' && b.fault.startsWith('home-')) status = Number(b.fault.slice(5))
    if (path === '/search') {
      body = b.fault === 'not-found' ? '<p>空</p>' : SEARCH
      if (b.fault === 'weak' && new URL(url).searchParams.get('wd').includes('：')) body = SEARCH.replaceAll('晨雾邮局', '海风')
      if (b.fault === 'second-offline') {
        if (calls.filter((x) => x === path).length > 1) raise('net_failed')
        body = '<p>空</p>'
      }
      if (b.fault === 'check') status = 403
    }
    if (path === '/show/1') body = b.fault === 'stale' ? '<p>换版了</p>' : CHAPTER
    if (path === '/show/1' && b.fault === 'reverse') body = CHAPTER.replace('<ul>', '<ul><li><a href="/watch/two">第 2 集</a></li>').replace('第一集', '第 1 集')
    if (path === '/show/1' && b.fault === 'direct') body = CHAPTER.replace('/watch/one', '/file.mp4')
    return { url, headers: {}, bytes: new TextEncoder().encode(body), status }
  }
  ctx.sites.openCheck = async (url) => { b.checked = url; b.fault = '' }
  ctx.sites.findVideo = async (url, { signal }) => {
    calls.push('video'); b.signal = signal
    metrics.maxVideo = Math.max(++metrics.video, metrics.maxVideo)
    await tick()
    if (b.fault === 'no-video') raise('sites_no_video')
    if (b.fault === 'check-video') raise('sites_check_needed', { status: 429 })
    if (b.fault === 'denied-page') raise('sites_not_allowed', { hosts: ['forbidden.example'] })
    return [{ id: 'found-id', url: 'https://video.example/p/a.mp4?secret=token#id', referer: url }]
  }
  const mount = (opts) => {
    b.opts = opts
    setImmediate(() => {
      if (b.fault === 'hold' || b.fault === 'play-timeout') return
      if (['unsupported', 'network', 'expired'].includes(b.fault)) return opts.onError({ reason: b.fault, status: b.fault === 'expired' ? 410 : 502 })
      if (b.fault === 'video-denied' || (b.fault === 'ask' && !b.allowed)) return opts.onError({ reason: 'not-allowed', hosts: [b.fault === 'ask' ? 'video.example' : 'forbidden.example'] })
      opts.onState({ duration: 24, position: 0 })
      opts.onState({ phase: 'playing', duration: 24, position: 0.25 })
    })
    return { dispose() { metrics.disposed++; metrics.video-- } }
  }
  let settled
  const batch = ctx.test.connectionTests(items, [title], mount, (r) => {
    states.push(r.steps.map((s) => s.state).join(' '))
    if (!batch.busy()) settled?.()
  })
  const done = () => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('连接测试没有结束')), 2000)
    settled = () => { clearTimeout(timer); resolve() }
    if (!batch.busy()) settled()
  })
  batch.start()
  if (fault !== 'hold') await done()
  return Object.assign(b, { batch, row: batch.rows[0], calls, states, metrics, done })
}
T('连接测试：五步按顺序通过，状态和时间留在规则列表，不记进度、位置或片源', async () => {
  const b = await connections(), { test } = b.ctx
  A.deepEqual(b.calls, ['/home', '/search', '/show/1', 'video'])
  A.deepEqual(b.row.steps.map((s) => s.state), Array(5).fill('pass'))
  for (let i = 0; i < 5; i++) A.ok(b.states.includes([...Array(i).fill('pass'), 'running', ...Array(4 - i).fill('skip')].join(' ')))
  A.ok(b.row.steps.every((s) => s.ms >= 0))
  A.deepEqual(b.opts.source, { found: 'found-id' }); A.equal(b.metrics.disposed, 1)
  A.equal(b.saved, undefined); A.equal(b.watched, 0); A.equal(b.state.play, null); A.equal(test.chapters.size, 1)
  A.match(test.lastTest(b.row.item), /能播 · 今天/)
  A.match(test.rulesParts().map((x) => x.html).join(''), /能播/)
  test.note(b.row.name, 'offline')
  A.equal(JSON.parse(b.ls.get('plugin.filifili-sources.status'))[b.row.name].test.step, 0)
  A.match(test.rowOf(null, '规则0', { phase: 'err', err: { code: 'offline' } }).html, /测试这个网站/)
  A.match(test.coverParts({ phase: 'error', err: { code: 'no-video' }, rule: '规则0' })[0].html, /测试这个网站/)
  A.equal(test.recentShow(), undefined)
  b.ls.set('plugin.filifili-sources.last', JSON.stringify({ show: 1, n: 1 }))
  A.equal(test.recentShow().title, '晨雾邮局')
  b.stop()
})
for (const [fault, index, code, text] of [
  ['denied', 0, 'need-site', /没有允许访问/], ['http', 1, 'http', /404/],
  ['offline', 0, 'offline', /连不上/], ['timeout', 0, 'timeout', /没有结果/], ['check', 1, 'check', /验证/],
  ['not-found', 1, 'not-found', /换个番名/], ['stale', 2, 'stale', /更新规则/],
  ['no-video', 3, 'no-video', /没找到能播放的视频/], ['denied-page', 3, 'need-site', /没有允许访问/],
  ['check-video', 3, 'check', /验证/], ['unsupported', 4, 'unsupported', /格式/],
  ['network', 4, 'network', /中途断了/], ['video-denied', 4, 'video-denied', /没有允许从 forbidden.example 取视频/],
  ['expired', 4, 'expired', /过期/], ['play-timeout', 4, 'play-timeout', /20 秒/],
]) T(`连接测试：${fault} 停在第 ${index + 1} 步，后面没试到`, async () => {
  const b = await connections(fault), { steps, item } = b.row, { test } = b.ctx
  A.deepEqual(steps.map((s) => s.state), [...Array(index).fill('pass'), 'fail', ...Array(4 - index).fill('skip')])
  A.equal(steps[index].code, code); A.match(test.testReason(steps[index]), text)
  if (fault === 'denied') A.deepEqual(b.calls, [])
  if (fault === 'play-timeout') A.equal(b.metrics.disposed, 1)
  A.match(test.lastTest(item), new RegExp('第 ' + (index + 1) + ' 步'))
  if (fault === 'not-found') A.notEqual(test.ruleState(item)[1], 'bad')
  if (code === 'check') {
    b.batch.verify(b.row); await b.done()
    A.equal(b.row.next, 5); A.equal(b.calls.filter((x) => x === '/home').length, 1)
    A.equal(new URL(b.checked).pathname, index === 3 ? '/watch/one' : '/search')
    A.equal(b.calls.filter((x) => x === '/search').length, index === 3 ? 1 : 2)
  }
  A.equal(b.watched, 0); A.equal(b.saved, undefined); b.stop()
})
T('连接测试：报告只有主机名，含版本、每步的状态、错误码和 Forsion 的状态码', async () => {
  const b = await connections('check-video')
  b.row.name = BASE + 'private?a=b'
  const text = b.ctx.test.testText([b.row])
  A.match(text, /0\.3\.0/); A.match(text, /shows\.example/); A.match(text, /错误码 check · Forsion sites_check_needed · HTTP 429/)
  A.equal(text.match(/通过|失败|没试到/g).length, 5); A.doesNotMatch(text, /[\/?=#]secret|[\/?=]|private|晨雾邮局/)
  b.stop()
})
T('连接测试：两条并排、找视频和播放串行，许可通过后只重试视频', async () => {
  const b = await connections('', 6)
  A.equal(b.metrics.max, 2); A.equal(b.metrics.maxVideo, 1); A.equal(b.metrics.disposed, 6)
  A.ok(b.batch.rows.every((r) => r.next === 5)); b.stop()
  const p = await connections('ask')
  A.equal(p.row.next, 5); A.ok(p.allowed); A.equal(p.metrics.disposed, 2); A.equal(p.calls.length, 4); p.stop()
})
T('连接测试：停止后释放播放器，排队的规则不再访问，忽略迟到的结果', async () => {
  const b = await connections('hold', 5)
  await waitFor(() => b.opts)
  b.batch.cancel()
  A.ok(b.signal.aborted); A.equal(b.metrics.disposed, 1); A.ok(!b.batch.busy())
  b.opts.onState({ duration: 30, position: 1 }); await tick()
  A.equal(b.calls.filter((x) => x === '/home').length, 2); A.equal(b.calls.filter((x) => x === 'video').length, 1)
  A.equal(b.state.status.size, 0); A.equal(b.saved, undefined); b.stop()
})
T('连接测试：无时长但位置前进算通过，超时或关闭收掉画面', async () => {
  const b = await playerBench(), run = b.ctx.test.previewVideo, c = new AbortController()
  let disposed = 0
  const mount = (o) => { b.opts = o; return { dispose() { disposed++ } } }
  const start = (t) => run({ id: 'video' }, c.signal, mount, t)
  const first = start(); b.opts.onState({ position: 0, duration: null }); A.equal(disposed, 0)
  b.opts.onState({ position: 1, duration: null }); await first
  await A.rejects(start(5), code('play-timeout'))
  const last = start(); c.abort(); await A.rejects(last, code('stopped')); A.equal(disposed, 3); b.stop()
})

T('01 返回后宿主保留空页，旧播放器断开，切标签不影响任务', async () => {
  const b = await playerBench()
  delete b.ctx.closeView
  b.player().play(1); await tick()
  const unmount = b.open(), j = b.ctx.test.job()
  unmount(); A.equal(j.stop.signal.aborted, false)
  const close = b.open(), h = b.mounts.at(-1)
  h.report('paused', 7); b.click('return'); await tick()
  A.ok(j.stop.signal.aborted && h.disposed); A.equal(b.state.play, null); A.equal(b.empty.title, '还没有在放的')
  h.report('ended', 24); A.equal(b.watched, 0); close(); b.stop()
})
for (const step of ['选集', '视频']) T('01 返回后忽略迟到的' + step, async () => {
  const b = await playerBench(), { test } = b.ctx
  let release
  if (step === '选集') {
    test.chapters.clear()
    b.ctx.net.request = (url) => new Promise((r) => { release = () => r({ url, status: 200, headers: {}, bytes: new TextEncoder().encode(CHAPTER) }) })
  } else {
    test.chapters.values().next().value.roads[0].eps[0].url = BASE + 'watch'
    b.ctx.sites.findVideo = () => new Promise((r) => { release = () => r([{ id: 'late' }]) })
  }
  b.player().play(1); await waitFor(() => release)
  const j = test.job(), old = b.state.play, before = JSON.stringify(old)
  test.returnToShow('player', 1); release(); await tick()
  A.deepEqual([test.chapters.size, j.found, JSON.stringify(old), b.saved, b.state.play], [step === '选集' ? 0 : 1, [], before, undefined, null])
  b.stop()
})
for (const field of ['rule', 'url', 'source', '相同']) T('02 回写时核对锁内读到的片源 ' + field, async () => {
  const b = await playerBench(), doc = b.state.doc
  doc.picks[1].latest = 1
  const other = structuredClone(doc)
  if (field !== '相同') other.picks[1][field] = 'changed'
  b.ctx.loadData = async () => other
  b.player().play(1); await tick()
  if (field === '相同') A.equal(b.saved.picks[1].latest, 4)
  else { A.equal(b.saved, undefined); A.deepEqual(b.state.doc.picks[1], other.picks[1]) }
  b.stop()
})
for (const t of [9, 3, 'seek']) T('03 返回强制保存，回到开头清旧位置，跳转未确认不存 ' + t, async () => {
  const b = await playerBench()
  b.state.doc.pos['1:1'] = [7, 24, 1]
  b.player().play(1); await tick()
  const close = b.open(), h = b.mounts.at(-1)
  if (t === 'seek') { b.player().seek(1, 15); h.report('paused', 8) }
  else { h.report('paused', 7); await tick(); h.report('playing', t) }
  b.click('return'); await tick()
  if (t === 'seek') A.equal(b.saved, undefined)
  else A.equal(b.saved.pos['1:1']?.[0], t < 5 ? undefined : t)
  close(); b.stop()
})
for (const end of ['play-timeout', 'network']) T('04 只有时长和零秒不能通过 ' + end, async () => {
  const b = await playerBench()
  const run = b.ctx.test.previewVideo({}, new AbortController().signal, (o) => {
    o.onState({ duration: 24, position: 0, phase: 'playing' })
    if (end === 'network') o.onError({ reason: end })
    return { dispose() {} }
  }, 5)
  await A.rejects(run, code(end)); b.stop()
})
for (const status of [403, 404]) T('05 首页有回应就通过，并显示 HTTP ' + status, async () => {
  const b = await connections('home-' + status)
  A.equal(b.row.next, 5); A.equal(b.row.steps[0].status, status)
  b.ctx.test.testDialog('规则0', { title: '晨雾邮局' })
  await waitFor(() => b.dialog.blocks()[0].html.includes('data-state="pass"'))
  A.match(b.dialog.blocks()[0].html, new RegExp('打开网站[^<]*' + status))
  b.stop()
})
T('06 弱匹配接着搜，普通搜索仍返回弱匹配', async () => {
  const title = '晨雾邮局：春天', b = await connections('weak', 1, title)
  A.equal(b.row.next, 5); A.equal(b.calls.filter((v) => v === '/search').length, 2)
  const hits = await b.ctx.test.lookup(b.row.rule, [title], '', new AbortController().signal, {})
  A.equal(hits[0].score, 1); A.equal(b.calls.filter((v) => v === '/search').length, 3)
  const miss = await connections('weak', 1, '月面菜园：春天')
  A.equal(miss.row.steps[1].code, 'not-found'); A.equal(miss.calls.length, 3)
  miss.stop(); b.stop()
})
T('07 倒序的选集也从第 1 集试播', async () => {
  const b = await connections('reverse')
  A.equal(new URL(b.row.url).pathname, '/watch/one'); b.stop()
})
T('08 直给视频通过第 4 步，说明来源并跳过找视频', async () => {
  const b = await connections('direct')
  A.equal(b.row.next, 5); A.ok(!b.calls.includes('video'))
  A.match(b.ctx.test.testText([b.row]), /4\. 在播放页找到视频.*规则直接给了视频地址/)
  b.ctx.test.testDialog('规则0', { title: '晨雾邮局' })
  await waitFor(() => b.dialog.blocks()[0].html.includes('规则直接给了视频地址'))
  b.stop()
})
T('09 全部测试排除停用项，单条仍能测', async () => {
  const b = await connections('', 2)
  b.state.doc.rules[1].on = false
  b.ctx.test.testDialog(null, { title: '晨雾邮局' })
  A.equal(b.dialog.blocks().length, 1); A.match(b.dialog.blocks()[0].html, /规则0/)
  b.dialog.close(); b.ctx.test.testDialog('规则1', { title: '晨雾邮局' })
  A.match(b.dialog.blocks()[0].html, /规则1/); b.stop()
})
T('10 验证窗口互斥，当前行等用户，其他按钮禁用，关窗后恢复', async () => {
  const b = await connections('check', 2)
  let opens = 0, release
  b.ctx.sites.openCheck = () => new Promise((r) => { opens++; release = r })
  b.ctx.test.testDialog(null, { title: '晨雾邮局' })
  const d = b.dialog
  await waitFor(() => d.blocks().every((x) => x.html.includes('去验证')))
  d.click('verify:0'); d.click('verify:1')
  A.equal(opens, 1); A.match(d.blocks()[0].html, /等你验证/); A.match(d.blocks()[1].html, /verify:1" disabled/)
  release(); await tick()
  A.doesNotMatch(d.blocks()[1].html, /verify:1" disabled/); b.stop()
})
T('10 验证窗和找视频的 sites_busy 单独提示', async () => {
  const b = await playerBench(), busy = async () => { throw { code: 'sites_busy' } }
  b.ctx.sites.openCheck = b.ctx.sites.findVideo = busy
  b.fast = true
  await b.ctx.test.passCheck(BASE)
  A.match(b.notices.at(-1), /忙|正在验证/)
  await A.rejects(b.ctx.test.videosIn(BASE, {}, new AbortController().signal, new Set()), (e) => e.code === 'sites_busy' && /忙/.test(b.ctx.test.testReason(e)))
  b.stop()
})
T('11 中止立即结束 sites_busy 的 1.5 秒等待', async () => {
  const b = await playerBench(), c = new AbortController()
  b.ctx.sites.findVideo = async () => { throw { code: 'sites_busy' } }
  let result
  const end = b.ctx.test.videosIn(BASE, {}, c.signal, new Set()).catch((e) => { result = e.code })
  await tick(); A.equal(b.delay, 1500); c.abort(); await tick()
  A.equal(result, 'stopped'); await end; b.stop()
})

for (const outcome of ['ok', 'offline']) T('12 规则行只显示较新的搜索或试播结论 ' + outcome, async () => {
  const b = await connections(), { test } = b.ctx
  const s = b.state.status.get(b.row.name)
  const html = () => test.rulesParts().find((r) => r.k === 'r:规则0').html
  Object.assign(s, { s: outcome, at: s.test.at + 1 })
  A.doesNotMatch(html(), /能播/); A.match(html(), outcome === 'ok' ? /能用/ : /上次没连上/)
  s.at -= 2; A.match(html(), /能播/); A.doesNotMatch(html(), /能用|上次没连上/); b.stop()
})
for (const field of ['删除', 'version', 'baseURL']) T('12 规则变化后再装回原规则和重启也没有旧结论 ' + field, async () => {
  const b = await playerBench(), { test } = b.ctx, doc = b.state.doc
  test.note(RULE.name, 'offline')
  const key = 'plugin.filifili-sources.status'
  A.ok(JSON.parse(b.ls.get(key))[RULE.name])
  const rules = field === '删除' ? [] : [{ raw: { ...RULE, [field]: field === 'version' ? '2' : BASE + 'new' } }]
  test.adopt({ ...doc, rules }); test.adopt(doc)
  const restart = await playerBench(b.ls)
  A.equal(restart.state.status.has(RULE.name), false)
  A.equal(b.state.status.has(RULE.name), false)
  restart.stop(); b.stop()
})
T('12 同名同版本换地址不能继承试播结果', async () => {
  const b = await connections()
  const it = { raw: { ...b.row.item.raw, baseURL: BASE + 'new' } }
  b.ctx.test.adopt({ ...b.state.doc, rules: [it] })
  A.equal(b.ctx.test.lastTest(it), ''); b.stop()
})
T('13 显示本次番名，编辑输入框不改变已经开始的测试', async () => {
  const b = await connections()
  b.ctx.test.testDialog(null, { title: '晨雾<邮局>' })
  b.dialog.node('input').value = '新词'
  A.equal(b.dialog.node('[role=status]').textContent, '测的是《晨雾<邮局>》')
  b.stop()
})
T('13 第二次请求断网不带第一次的 HTTP 200', async () => {
  const b = await connections('second-offline', 1, '晨雾邮局：春天')
  A.equal(b.row.steps[1].code, 'offline'); A.equal(b.row.steps[1].status, undefined)
  A.match(b.ctx.test.testText([b.row]), /2\. .*HTTP —/); b.stop()
})
T('14 正在运行和排队的规则停止后各自显示已停止', async () => {
  const b = await connections('hold', 4)
  b.ctx.test.testDialog(null, { title: '晨雾邮局' })
  const d = b.dialog
  d.click('stop')
  A.equal(d.blocks().length, 4)
  for (const block of d.blocks()) A.match(block.html, /已停止/)
  d.click('copy'); await tick()
  A.equal(b.copied.match(/已停止/g)?.length, 4); b.stop()
})
T('14 复制后新结果让按钮恢复为复制结果', async () => {
  const b = await connections('hold')
  b.ctx.test.testDialog(null, { title: '晨雾邮局' })
  const d = b.dialog, copy = d.node('[data-act="copy"]')
  await waitFor(() => b.mounts.length)
  d.click('copy'); await tick(); A.equal(copy.textContent, '已复制')
  b.mounts.at(-1).report('playing', 1); await tick()
  A.equal(copy.textContent, '复制结果'); b.stop()
})
T('15 规则标题与返回按钮间距等于播放区上内边距', () => {
  const gap = /\.fls-cols\{[^}]*padding:(\d+px)/.exec(SRC)[1]
  A.equal(/\.fls-rules \.fls-back\{margin-bottom:(\d+px)/.exec(SRC)?.[1], gap)
})
T('22 第 N 步失败和没找到番分别提示，中英双语', async () => {
  const b = await connections('no-video'), c = await connections('not-found')
  A.match(b.ctx.test.lastTest(b.row.item), /第 4 步失败/)
  A.match(c.ctx.test.lastTest(c.row.item), /第 2 步没找到这部番/)
  b.ctx.getLocale = () => 'en'
  A.match(b.ctx.test.lastTest(b.row.item), /Step 4 failed/)
  b.stop(); c.stop()
})
T('22 自述写明启动、许可、停止，日志说明入口', () => {
  const doc = readFileSync(join(root, 'README.md'), 'utf8'), log = readFileSync(join(root, 'CHANGELOG.md'), 'utf8')
  for (const pattern of [/只测启用/, /打开.*开始测/, /许可.*保存/, /已经发出的请求.*结束/, /enabled rules/, /permissions.*saved/, /requests.*finish/]) A.ok(pattern.test(doc), String(pattern))
  A.ok(log.includes('在片源规则页点「测试」或「全部测试」') && log.includes('Source rules') && !log.includes('卡在'))
})
T('23 真窗口覆盖未看完返回再放、全部测试停止、第 4 步失败', () => {
  const ui = readFileSync(join(root, 'test/ui.cjs'), 'utf8')
  A.ok(/act\(player, 'return'\)[\s\S]{0,550}act\(main, 'play:3'\)[\s\S]{0,120}plays\(/.test(ui))
  A.ok(/act\(rules, 'testAll'\)[\s\S]{0,350}act\(dlg, 'stop'\)[\s\S]{0,200}已停止/.test(ui))
  A.ok(ui.includes('第 4 步失败 · 今天') && !ui.includes('卡在第'))
})

T('03 片头缓冲时返回清掉旧位置，未接通时保留', async () => {
  const b = await playerBench()
  b.state.doc.pos['1:1'] = [10, 24, 1]
  b.player().play(1); await tick()
  const close = b.open()
  b.mounts.at(-1).report('opening', 0); b.click('return'); await tick()
  A.equal(b.saved, undefined)
  b.player().play(1); await tick()
  b.mounts.at(-1).report('buffering', 2); b.click('return'); await tick()
  A.equal(b.saved?.pos['1:1'] ?? b.state.doc.pos['1:1'], undefined)
  close(); b.stop()
})
T('04 首次上报非零暂停位置不算前进，同位置进入播放才算', async () => {
  const b = await playerBench()
  let disposed = false
  const run = b.ctx.test.previewVideo({}, new AbortController().signal, (o) => {
    b.opts = o
    return { dispose() { disposed = true } }
  })
  for (const position of [4, 4, 3]) b.opts.onState({ phase: 'paused', position })
  A.equal(disposed, false)
  b.opts.onState({ phase: 'playing', position: 3 })
  await run; A.ok(disposed); b.stop()
})

let bad = 0
for (const [n, f] of all.filter(([n]) => !only || n.includes(only))) { try { await f(); console.log('PASS ', n) } catch (e) { bad++; console.log('FAIL ', n, '\n     ', String(e.stack).split('\n').slice(0, 14).join('\n      ')) } }
console.log(`\n${bad ? `${bad} 条没过` : '全部通过'}`)
process.exit(bad ? 1 : 0)
