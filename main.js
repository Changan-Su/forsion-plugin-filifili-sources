/**
 * 片源：Filifili 的拓展。按用户自己添加的规则，到用户允许过的网站搜这部番，选线路和选集，在 Forsion 里播放，看完告诉 Filifili。
 *
 * 前半段 core 是纯函数（check.mjs 单独拿出来测），`@@HOST` 往后接宿主。
 *
 * 几条规矩：
 *  - 不带规则，不推荐网站，也不预填任何网址。
 *  - 规则是外来数据：只当「在页面哪里找」的说明，不执行里面的任何代码；选择器运算有步数和时间上限；写进页面前一律转义。
 *  - 每个网站都要用户在 Forsion 自己的窗口里允许过才会访问。规则更新后换了域名，要重新允许。
 *  - 用户的规则、选好的片源和播放位置只有一份 JSON（ctx.loadData / saveData）。改它只有 change() 一个入口：拿锁，重新读，
 *    只套用这一次操作，再写。读不出来、读不懂、版本比这个插件新，都停下来提示，不当成空的，也不写。
 *  - 不写 Filifili 的数据。和它之间只有几个窗口事件，见 README「和 Filifili 怎么说话」。
 *  - 不绕过网站的验证，不处理加密视频，不下载。
 */
const APP = { id: 'filifili-sources', base: 'filifili', version: '0.3.0' }

const core = (() => {
  const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
  const str = (v) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '')
  const line = (v) => str(v).replace(/\s+/g, ' ').trim()
  /** 带代号的错误，界面按 code 选文案。 */
  const fail = (code, extra) => Object.assign(new Error(code), { code }, extra)

  // ── 选择器：XPath 1.0 里规则用得到的部分 ─────────────────────────────────
  // 自己算，不用 document.evaluate：规则是外来的，浏览器那份没有时间上限，写坏或故意写坏的一条能把整个窗口卡死。
  const STEPS = 400_000, MS = 600, MAX_XPATH = 2000
  /** 一次页面解析共用一份额度，几个选择器加起来算。 */
  const budget = () => { let left = STEPS; const end = Date.now() + MS; return (n = 1) => { left -= n; if (left < 0 || ((left & 1023) < n && Date.now() > end)) throw fail('rule-slow') } }
  const AXES = new Set(['child', 'descendant', 'descendant-or-self', 'self', 'parent', 'ancestor', 'ancestor-or-self', 'following-sibling', 'preceding-sibling', 'following', 'preceding', 'attribute'])
  const TOKEN = /\s*(?:(\.\.|::|\/\/|!=|<=|>=|[()[\]@,./|+=<>*$-])|(\d+(?:\.\d+)?|\.\d+)|"([^"]*)"|'([^']*)'|([A-Za-z_\u0080-\uffff][\w.\u0080-\uffff-]*(?::(?!:)[A-Za-z_][\w.-]*)?))/y
  function tokens(src) {
    if (src.length > MAX_XPATH) throw fail('bad-xpath')
    const out = []
    TOKEN.lastIndex = 0
    for (let at = 0; at < src.length;) {
      if (!src.slice(at).trim()) break
      const m = TOKEN.exec(src)
      if (!m) throw fail('bad-xpath', { at })
      at = TOKEN.lastIndex
      out.push(m[1] !== undefined ? { t: m[1] } : m[2] !== undefined ? { t: 'num', v: Number(m[2]) } : m[5] !== undefined ? { t: 'name', v: m[5] } : { t: 'str', v: m[3] ?? m[4] ?? '' })
    }
    return out
  }
  const FUNCS = {
    last: 0, position: 0, true: 0, false: 0, count: 1, not: 1, boolean: 1, contains: 2, 'starts-with': 2, 'ends-with': 2, 'substring-before': 2, 'substring-after': 2, translate: 3,
    string: [0, 1], number: [0, 1], 'normalize-space': [0, 1], 'string-length': [0, 1], name: [0, 1], 'local-name': [0, 1], substring: [2, 3], concat: [2, 32],
  }
  const TYPES = new Set(['text', 'node', 'comment'])
  function compile(src) {
    const ts = tokens(str(src))
    let i = 0, depth = 0
    const at = (t, k = 0) => ts[i + k]?.t === t, take = (t) => { if (!at(t)) throw fail('bad-xpath'); return ts[i++] }
    const word = (v) => at('name') && ts[i].v === v
    /** 二元运算，左结合。名字形状的运算符只在操作数后面才算。 */
    const chain = (next, ops) => () => { let a = next(); for (;;) { const op = ts[i] && ops.find((o) => (/[a-z]/.test(o) ? word(o) : at(o))); if (!op) return a; i++; a = { k: 'op', op, a, b: next() } } }
    const steps = (first) => {
      const list = first
      for (;;) {
        list.push(step())
        if (at('//')) { i++; list.push({ axis: 'descendant-or-self', test: 'node', preds: [] }) } else if (at('/')) i++; else return list
      }
    }
    function step() {
      if (at('..')) { i++; return { axis: 'parent', test: 'node', preds: [] } }
      if (at('.')) { i++; return { axis: 'self', test: 'node', preds: preds() } }
      let axis = 'child', test
      if (at('@')) { i++; axis = 'attribute' } else if (at('name') && at('::', 1)) { axis = ts[i].v; i += 2; if (!AXES.has(axis)) throw fail('bad-xpath') }
      if (at('*')) { i++; test = '*' } else if (at('name')) {
        const n = ts[i++].v
        if (TYPES.has(n) && at('(')) { i++; take(')'); test = n } else test = { name: n.toLowerCase() }
      } else throw fail('bad-xpath')
      return { axis, test, preds: preds() }
    }
    function preds() { const out = []; while (at('[')) { i++; out.push(or()); take(']') } return out }
    const starts = () => ['.', '..', '@', '*'].some((t) => at(t)) || at('name')
    function path() {
      if (at('//')) { i++; return { k: 'path', root: true, steps: steps([{ axis: 'descendant-or-self', test: 'node', preds: [] }]) } }
      if (at('/')) { i++; return { k: 'path', root: true, steps: starts() ? steps([]) : [] } }
      const call = at('name') && at('(', 1) && !TYPES.has(ts[i].v)
      if (!call && !at('(') && !at('num') && !at('str')) return { k: 'path', steps: steps([]) }
      let from
      if (at('num')) from = { k: 'num', v: ts[i++].v }
      else if (at('str')) from = { k: 'str', v: ts[i++].v }
      else if (at('(')) { i++; from = or(); take(')') } else {
        const fn = ts[i].v, want = FUNCS[fn]; i += 2
        if (want === undefined || !Object.hasOwn(FUNCS, fn)) throw fail('bad-xpath')
        const args = []
        if (!at(')')) for (;;) { args.push(or()); if (at(',')) i++; else break }
        take(')')
        const [min, max] = Array.isArray(want) ? want : [want, want]
        if (args.length < min || args.length > max) throw fail('bad-xpath')
        from = { k: 'fn', fn, args }
      }
      const ps = preds()
      if (!ps.length && !at('/') && !at('//')) return from
      const more = at('//') ? (i++, steps([{ axis: 'descendant-or-self', test: 'node', preds: [] }])) : at('/') ? (i++, steps([])) : []
      return { k: 'path', from, preds: ps, steps: more }
    }
    const union = chain(path, ['|'])
    const unary = () => { let neg = false; while (at('-')) { i++; neg = !neg } const a = union(); return neg ? { k: 'op', op: '-', a: { k: 'num', v: 0 }, b: a } : a }
    const and = chain(chain(chain(chain(unary, ['*', 'div', 'mod']), ['+', '-']), ['<', '<=', '>', '>=']), ['=', '!='])
    const all = chain(and, ['and'])
    const or = () => { if (++depth > 60) throw fail('bad-xpath'); const r = chain(all, ['or'])(); depth--; return r }
    const ast = or()
    if (i < ts.length || !ts.length) throw fail('bad-xpath')
    return ast
  }
  const text = (n, tick) => { const s = n.nodeType === 1 || n.nodeType === 11 || n.nodeType === 9 ? n.textContent || '' : n.nodeValue || ''; tick(1 + (s.length >> 6)); return s }
  function* walk(axis, n, tick) {
    const kids = function* (p) { for (let c = p.firstChild; c; c = c.nextSibling) { tick(); yield c } }
    const deep = function* (p) { for (let c = p.firstChild; c;) { tick(); yield c; if (c.firstChild) { c = c.firstChild; continue } while (c && !c.nextSibling) { c = c.parentNode; if (c === p) return } c = c?.nextSibling } }
    const back = function* (p) { for (let c = p.lastChild; c; c = c.previousSibling) { yield* back(c); tick(); yield c } }
    const up = n.nodeType === 2 ? n.ownerElement : n.parentNode
    if (axis === 'child') yield* kids(n)
    else if (axis === 'descendant') yield* deep(n)
    else if (axis === 'descendant-or-self') { yield n; yield* deep(n) } else if (axis === 'self') yield n
    else if (axis === 'parent') { if (up) yield up } else if (axis === 'ancestor' || axis === 'ancestor-or-self') { if (axis !== 'ancestor') yield n; for (let p = up; p; p = p.parentNode) { tick(); yield p } }
    else if (axis === 'following-sibling') { if (n.nodeType !== 2) for (let c = n.nextSibling; c; c = c.nextSibling) { tick(); yield c } } else if (axis === 'preceding-sibling') { if (n.nodeType !== 2) for (let c = n.previousSibling; c; c = c.previousSibling) { tick(); yield c } }
    else if (axis === 'attribute') { if (n.nodeType === 1) for (const a of n.attributes) { tick(); yield a } } else if (axis === 'following') { for (let p = n.nodeType === 2 ? up : n; p; p = p.parentNode) for (let c = p.nextSibling; c; c = c.nextSibling) { tick(); yield c; yield* deep(c) } } else if (axis === 'preceding') { for (let p = n.nodeType === 2 ? up : n; p; p = p.parentNode) for (let c = p.previousSibling; c; c = c.previousSibling) { yield* back(c); tick(); yield c } }
  }
  const fits = (n, axis, test) => {
    if (test === 'node') return true
    if (test === 'text') return n.nodeType === 3
    if (test === 'comment') return n.nodeType === 8
    return n.nodeType === (axis === 'attribute' ? 2 : 1) && (test === '*' || n.nodeName.toLowerCase() === test.name)
  }
  const BACK = new Set(['ancestor', 'ancestor-or-self', 'preceding', 'preceding-sibling'])
  const sorted = (nodes, tick) => (nodes.length < 2 ? nodes : nodes.sort((a, b) => { tick(); return a === b ? 0 : a.compareDocumentPosition(b) & 4 ? -1 : 1 }))
  /** 从 node 起算。规则里的 `/` 和 `//` 都相对 node，不回到整页的根：搜索结果和选集是在上一步找到的那一块里接着找。 */
  function evaluate(ast, node, tick) {
    const S = (v) => (Array.isArray(v) ? (v.length ? text(v[0], tick) : '') : typeof v === 'number' ? (Object.is(v, -0) ? '0' : String(v)) : String(v))
    const N = (v) => { if (typeof v === 'number') return v; if (typeof v === 'boolean') return Number(v); const s = S(v).trim(); return /^-?(\d+\.?\d*|\.\d+)$/.test(s) ? Number(s) : NaN }
    const B = (v) => (Array.isArray(v) ? v.length > 0 : !!v)
    const set = (v) => { if (!Array.isArray(v)) throw fail('bad-xpath'); return v }
    const filter = (nodes, preds) => { for (const p of preds) { const size = nodes.length; nodes = nodes.filter((n, i) => { tick(); const v = ev(p, { node: n, pos: i + 1, size }); return typeof v === 'number' ? v === i + 1 : B(v) }) } return nodes }
    function compare(op, a, b) {
      const num = (x, y) => (op === '<' ? x < y : op === '<=' ? x <= y : op === '>' ? x > y : x >= y), eq = op === '=' || op === '!='
      const one = (x, y) => { tick(); if (!eq) return num(N(x), N(y)); const same = typeof x === 'boolean' || typeof y === 'boolean' ? B(x) === B(y) : typeof x === 'number' || typeof y === 'number' ? N(x) === N(y) : S(x) === S(y); return same === (op === '=') }
      if (Array.isArray(a) && typeof b === 'boolean') return one(B(a), b)
      if (Array.isArray(b) && typeof a === 'boolean') return one(a, B(b))
      const as = Array.isArray(a) ? a.map((n) => text(n, tick)) : [a], bs = Array.isArray(b) ? b.map((n) => text(n, tick)) : [b]
      return as.some((x) => bs.some((y) => one(x, y)))
    }
    const F = {
      last: (c) => c.size, position: (c) => c.pos, true: () => true, false: () => false, count: (c, a) => set(a).length, not: (c, a) => !B(a), boolean: (c, a) => B(a),
      contains: (c, a, b) => S(a).includes(S(b)), 'starts-with': (c, a, b) => S(a).startsWith(S(b)), 'ends-with': (c, a, b) => S(a).endsWith(S(b)),
      'substring-before': (c, a, b) => { const s = S(a), i = s.indexOf(S(b)); return i < 0 ? '' : s.slice(0, i) }, 'substring-after': (c, a, b) => { const s = S(a), t = S(b), i = s.indexOf(t); return i < 0 ? '' : s.slice(i + t.length) },
      translate: (c, a, b, d) => { const from = [...S(b)], to = [...S(d)]; return [...S(a)].map((x) => { const i = from.indexOf(x); return i < 0 ? x : to[i] ?? '' }).join('') },
      string: (c, a) => S(a ?? [c.node]), number: (c, a) => N(a ?? [c.node]), 'normalize-space': (c, a) => S(a ?? [c.node]).replace(/\s+/g, ' ').trim(), 'string-length': (c, a) => [...S(a ?? [c.node])].length,
      name: (c, a) => (a ? set(a)[0] : c.node)?.nodeName?.toLowerCase() ?? '', 'local-name': (c, a) => (a ? set(a)[0] : c.node)?.nodeName?.toLowerCase() ?? '',
      substring: (c, a, b, d) => { const from = Math.round(N(b)), to = d === undefined ? Infinity : from + Math.round(N(d)); return [...S(a)].filter((x, i) => i + 1 >= from && i + 1 < to).join('') }, concat: (c, ...a) => a.map(S).join(''),
    }
    function ev(e, c) {
      tick()
      if (e.k === 'num' || e.k === 'str') return e.v
      if (e.k === 'fn') return F[e.fn](c, ...e.args.map((x) => ev(x, c)))
      if (e.k === 'op') {
        if (e.op === 'or') return B(ev(e.a, c)) || B(ev(e.b, c))
        if (e.op === 'and') return B(ev(e.a, c)) && B(ev(e.b, c))
        const a = ev(e.a, c), b = ev(e.b, c)
        if (e.op === '|') return sorted([...new Set([...set(a), ...set(b)])], tick)
        if (['=', '!=', '<', '<=', '>', '>='].includes(e.op)) return compare(e.op, a, b)
        const x = N(a), y = N(b)
        return e.op === '+' ? x + y : e.op === '-' ? x - y : e.op === '*' ? x * y : e.op === 'div' ? x / y : x % y
      }
      let nodes = e.from ? filter(set(ev(e.from, c)), e.preds) : [e.root ? node : c.node]
      for (const s of e.steps) {
        const out = new Set()
        for (const n of nodes) { const hit = []; for (const m of walk(s.axis, n, tick)) if (fits(m, s.axis, s.test)) hit.push(m); for (const m of filter(hit, s.preds)) out.add(m) }
        nodes = nodes.length > 1 || BACK.has(s.axis) ? sorted([...out], tick) : [...out]
      }
      return nodes
    }
    return ev(ast, { node, pos: 1, size: 1 })
  }
  /** 规则里留空或只写斜杠，意思是「就是这一块」。 */
  const bare = (v) => (/^\/{0,2}$/.test(str(v).trim()) ? '.' : str(v))
  const select = (expr, node, tick = budget()) => { const v = evaluate(compile(bare(expr)), node, tick); if (!Array.isArray(v)) throw fail('bad-xpath'); return v }

  // ── JSON 里的位置：$、.名字、['名字']、[0]、[*] ──────────────────────────
  function jsonPath(src) {
    const s = str(src).trim(), out = []
    if (!s || s === '$') return out
    const re = /\.([\w\u0080-\uffff-]+)|\[\s*(?:(\d+)|(\*)|'([^']*)'|"([^"]*)")\s*\]|\.(\*)/y
    re.lastIndex = s[0] === '$' ? 1 : 0
    const body = s[0] === '$' ? s : `.${s}`
    while (re.lastIndex < body.length) { const m = re.exec(body); if (!m) throw fail('bad-path'); out.push(m[3] || m[6] ? '*' : m[2] !== undefined ? Number(m[2]) : { key: m[1] ?? m[4] ?? m[5] }) }
    return out
  }
  function pick(json, src) {
    let now = [json]
    for (const p of jsonPath(src)) now = now.flatMap((v) => (p === '*' ? (Array.isArray(v) ? v : isObj(v) ? Object.values(v) : []) : typeof p === 'number' ? (Array.isArray(v) && p < v.length ? [v[p]] : []) : isObj(v) && Object.hasOwn(v, p.key) ? [v[p.key]] : [])).slice(0, 5000)
    return now
  }
  const one = (json, src) => { const v = pick(json, src)[0]; return typeof v === 'string' || typeof v === 'number' ? String(v) : '' }

  // ── 规则 ─────────────────────────────────────────────────────────────────
  /** 引擎认得的最高规则级别。更高的可能带着这里不认识的写法，不硬跑。 */
  const LEVEL = 10
  /** Forsion 只访问缺省端口的 https，别的都算不认识的网址。 */
  const hostOf = (u) => { try { const x = new URL(u); return x.protocol === 'https:' && !x.port ? x.hostname : '' } catch { return '' } }
  /** Forsion 只走 https：规则里写 http 的换成 https 试。 */
  const secure = (u) => str(u).trim().replace(/^http:\/\//i, 'https://')
  const link = (href, base) => { try { const u = new URL(secure(href), base); if (u.protocol === 'http:') u.protocol = 'https:'; return u.protocol === 'https:' ? u.href : '' } catch { return '' } }
  /** 原样的一条规则 → 引擎用的样子。认不出来就报为什么。 */
  function rule(raw) {
    if (!isObj(raw) || !line(raw.name) || !str(raw.baseURL)) throw fail('not-rule')
    const name = line(raw.name).slice(0, 60), version = line(raw.version).slice(0, 20), level = Number(raw.api)
    const no = (code) => { throw fail(code, { name, level }) }
    if (!Number.isFinite(level) || level < 1) no('not-rule')
    if (level > LEVEL) no('too-new')
    if (/^(manga|novel|comic)$/i.test(str(raw.type))) no('not-anime')
    const base = secure(raw.baseURL), host = hostOf(base)
    if (!host) no('bad-url')
    const api = { search: raw.searchMode === 'api', chapters: raw.chapterMode === 'api' }
    const s = isObj(raw.searchApiConfig) ? raw.searchApiConfig : {}, c = isObj(raw.chapterApiConfig) ? raw.chapterApiConfig : {}, guard = isObj(raw.antiCrawlerConfig) && raw.antiCrawlerConfig.enabled ? raw.antiCrawlerConfig : null
    const r = { name, version, level, base, host, api, post: raw.usePost === true, agent: line(raw.userAgent).slice(0, 300), referer: secure(raw.referer), searchURL: secure(raw.searchURL), s, c, x: {}, guard }
    try {
      if (api.search) { for (const k of ['listPath', 'namePath', 'sourcePath']) jsonPath(s[k]); if (!isObj(s.request) || !hostOf(secure(s.request.url).replace(/@\w+/g, 'x'))) no('bad-url') } else {
        if (!hostOf(r.searchURL.replace(/@keyword/g, 'x'))) no('bad-url')
        if (!str(raw.searchList).trim() || !str(raw.searchName).trim()) no('bad-xpath')
        for (const k of ['searchList', 'searchName', 'searchResult']) compile(r.x[k] = bare(raw[k]))
      }
      if (api.chapters) { for (const k of ['roadsPath', 'roadNamePath', 'episodesPath', 'episodeNamePath', 'episodeUrlPath', 'roadNamesPath', 'roadEpisodesPath']) jsonPath(c[k]); if (!isObj(c.request) || !hostOf(secure(c.request.url).replace(/@\w+/g, 'x'))) no('bad-url') } else for (const k of ['chapterRoads', 'chapterResult']) compile(r.x[k] = bare(raw[k]))
    } catch (e) { if (e.code === 'bad-xpath' || e.code === 'bad-path') no('bad-xpath'); throw e }
    return r
  }
  /** 这条规则要访问的网站。 */
  const hostsOf = (r) => [...new Set([r.host, hostOf(r.searchURL.replace(/@keyword/g, 'x')), r.api.search ? hostOf(secure(r.s.request.url).replace(/@\w+/g, 'x')) : '', r.api.chapters ? hostOf(secure(r.c.request.url).replace(/@\w+/g, 'x')) : '', r.api.chapters ? hostOf(secure(r.c.episodePage?.url).replace(/@\w+/g, 'x')) : ''].filter(Boolean))]
  /** 粘进来的东西：一条、一组、一行一条，或分享用的 kazumi:// 链接。返回认出来的和认不出来的；网址单独放。 */
  function readRules(input) {
    const src = str(input).trim(), out = { rules: [], bad: [], links: [] }
    if (!src) return out
    const add = (raw) => { try { const r = rule(raw), i = out.rules.findIndex((x) => x.rule.name === r.name); const it = { raw, rule: r }; if (i < 0) out.rules.push(it); else out.rules[i] = it } catch (e) { out.bad.push({ code: e.code || 'not-rule', name: e.name && e.level ? line(raw?.name) : line(raw?.name), level: e.level }) } }
    const json = (t) => { let v; try { v = JSON.parse(t) } catch { return false } (Array.isArray(v) ? v.slice(0, 500) : [v]).forEach(add); return true }
    if (json(src)) return out
    for (const part of src.split(/\s*\n\s*/).filter(Boolean)) {
      if (/^kazumi:\/\//i.test(part)) { let t = ''; try { t = new TextDecoder().decode(Uint8Array.from(atob(part.slice(9).replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))) } catch { /* 下面报 */ } if (!json(t)) out.bad.push({ code: 'not-rule', name: '' }) } else if (/^https?:\/\/\S+$/i.test(part)) out.links.push(repoUrl(part))
      else if (!json(part)) { out.bad.push({ code: 'not-rule', name: '' }); break }
    }
    return out
  }
  /** GitHub 的仓库页换成能直接读的地址，其余原样。 */
  function repoUrl(raw) {
    const u = secure(raw), m = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:\/(?:tree|blob)\/([^/?#]+)(\/[^?#]*)?)?\/?(?:[?#].*)?$/i.exec(u)
    if (!m) return u
    const rest = (m[4] || '').replace(/\/$/, '')
    return `https://raw.githubusercontent.com/${m[1]}/${m[2]}/${m[3] || 'HEAD'}${/\.json$/i.test(rest) ? rest : `${rest}/index.json`}`
  }
  /** 仓库目录：[{ name, version }]，或者直接是一组完整的规则。 */
  function readIndex(json, url) {
    const list = Array.isArray(json) ? json : isObj(json) && Array.isArray(json.rules) ? json.rules : isObj(json) && json.baseURL ? [json] : null
    if (!list) throw fail('not-index')
    const full = list.some((x) => isObj(x) && x.baseURL), out = [], seen = new Set()
    for (const x of list.slice(0, 2000)) { const name = line(x?.name).slice(0, 60); if (!name || seen.has(name)) continue; seen.add(name); out.push({ name, version: line(x.version).slice(0, 20), at: Number(x.lastUpdate) || 0, ...(full ? { raw: x } : { url: new URL(`${encodeURIComponent(name)}.json`, url).href }) }) }
    if (!out.length) throw fail('not-index')
    return out
  }
  /** '1.10' 比 '1.9' 新。 */
  function newer(a, b) { const f = (v) => str(v).split(/[.\-+]/).map((x) => Number.parseInt(x, 10) || 0), x = f(a), y = f(b); for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); return false }

  // ── 发什么请求 ───────────────────────────────────────────────────────────
  const fill = (t, vars, enc) => str(t).replace(/@(keyword|source|episodeUrl|episodeNumber|roadNumber|roadIndex)/g, (all, k) => (vars[k] === undefined ? all : enc ? encodeURIComponent(vars[k]) : String(vars[k])))
  const deep = (v, vars) => (typeof v === 'string' ? fill(v, vars) : Array.isArray(v) ? v.map((x) => deep(x, vars)) : isObj(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, deep(x, vars)])) : v)
  function headersOf(r, extra) {
    const h = { accept: '*/*', ...(r.agent ? { 'user-agent': r.agent } : {}), referer: r.referer || `${new URL(r.base).origin}/` }
    if (isObj(extra)) for (const [k, v] of Object.entries(extra)) if (/^[\w-]{1,60}$/.test(k) && typeof v === 'string' && v.length < 2000 && !/^cookie$/i.test(k)) h[k.toLowerCase()] = v
    return h
  }
  function withQuery(url, query, vars) {
    const u = new URL(fill(secure(url), vars, true))
    if (isObj(query)) for (const [k, v] of Object.entries(query)) if (v !== null && typeof v !== 'object') u.searchParams.set(k, fill(String(v), vars))
    return u
  }
  function apiRequest(r, q, vars) {
    const url = withQuery(q.url, q.query, vars), method = str(q.method).toUpperCase() === 'POST' ? 'POST' : 'GET', headers = headersOf(r, q.headers), init = { url: url.href, method, headers }
    if (method === 'POST') {
      const body = deep(q.body ?? {}, vars), form = str(q.bodyType).toLowerCase() === 'form'
      headers['content-type'] ||= form ? 'application/x-www-form-urlencoded' : 'application/json'
      init.body = typeof body === 'string' ? body : form ? new URLSearchParams(Object.entries(body).map(([k, v]) => [k, String(v)])).toString() : JSON.stringify(body)
    }
    return init
  }
  function searchRequest(r, keyword) {
    if (r.api.search) return apiRequest(r, r.s.request, { keyword })
    const url = new URL(r.searchURL.replace(/@keyword/g, encodeURIComponent(keyword)))
    if (!r.post) return { url: url.href, method: 'GET', headers: headersOf(r) }
    const body = url.search.slice(1); url.search = ''
    return { url: url.href, method: 'POST', headers: { ...headersOf(r), 'content-type': 'application/x-www-form-urlencoded' }, body }
  }
  const showRequest = (r, hit) => (r.api.chapters ? apiRequest(r, r.c.request, { source: hit.source }) : { url: hit.url, method: 'GET', headers: headersOf(r) })

  // ── 读懂回来的东西。doc = 不执行脚本的文档，或已经解析好的 JSON ───────────
  const MAX_HITS = 60, MAX_ROADS = 40, MAX_EPS = 3000
  const label = (n, tick) => line(n ? text(n, tick) : '').slice(0, 120)
  const hrefOf = (n) => (!n ? '' : n.nodeType === 2 ? n.nodeValue : n.nodeType === 1 ? n.getAttribute('href') || n.querySelector?.('a[href]')?.getAttribute('href') || '' : n.parentElement?.closest?.('a[href]')?.getAttribute('href') || '')
  /** 页面是不是在要验证。只看规则写的那几个位置。 */
  function wantsCheck(r, doc, html) {
    const g = r.guard
    if (!g || !doc) return false
    const has = (x) => { try { return !!str(x) && select(x, doc).length > 0 } catch { return false } }
    return str(g.captchaDetectValue) ? (Number(g.captchaDetectType) === 2 ? str(html).includes(g.captchaDetectValue) : has(g.captchaDetectValue)) : has(g.captchaImage) || has(g.captchaButton)
  }
  function readSearch(r, doc, at, o = {}) {
    const tick = budget(), hits = [], seen = new Set()
    const add = (title, source, url) => { if (title && url && !seen.has(url) && hits.length < MAX_HITS) { seen.add(url); hits.push({ title, url, ...(r.api.chapters ? { source } : {}) }) } }
    let rows = 0
    if (r.api.search) {
      for (const x of pick(doc, r.s.listPath)) { rows++; const source = one(x, r.s.sourcePath); add(line(one(x, r.s.namePath)).slice(0, 120), source, source && (str(r.s.sourceTemplate) ? link(fill(r.s.sourceTemplate, { source }, !/^@source$/.test(str(r.s.sourceTemplate).trim())), r.base) : /^https?:|^\//.test(source) ? link(source, r.base) : `${new URL(r.base).origin}/#${encodeURIComponent(source)}`)) }
    } else for (const x of select(r.x.searchList, doc, tick)) { rows++; const href = hrefOf(select(r.x.searchResult, x, tick)[0]); add(label(select(r.x.searchName, x, tick)[0], tick), href, href && link(href, at)) }
    if (hits.length) return hits
    if (!r.api.search && wantsCheck(r, doc, o.html)) throw fail('check')
    // 有一排东西却读不出名字，或者页面上明明有这部番的链接：是规则过时了，不是没搜到。
    if (rows || (!r.api.search && o.titles?.some((t) => norm(t).length > 1 && [...(doc.querySelectorAll?.('a[href]') || [])].slice(0, 3000).some((a) => norm(a.textContent).includes(norm(t)))))) throw fail('stale')
    return []
  }
  function readShow(r, doc, at, hit, html) {
    const roads = [], tick = budget()
    const push = (name, eps) => { if (eps.length && roads.length < MAX_ROADS) roads.push({ name: line(name).slice(0, 40), eps: eps.slice(0, MAX_EPS) }) }
    if (!r.api.chapters) {
      for (const road of select(r.x.chapterRoads, doc, tick)) { const eps = [], seen = new Set(); for (const n of select(r.x.chapterResult, road, tick)) { const url = link(hrefOf(n), at); if (url && hrefOf(n) && !/^javascript:/i.test(hrefOf(n)) && !seen.has(url)) { seen.add(url); eps.push({ label: label(n, tick) || String(eps.length + 1), url }) } } push('', eps) }
    } else {
      const c = r.c, page = (v, roadIndex, i) => {
        const vars = { source: hit.source, episodeUrl: v, episodeNumber: i + 1, roadIndex, roadNumber: roadIndex + 1 }
        return isObj(c.episodePage) && str(c.episodePage.url) ? (/^\s*@episodeUrl\s*$/.test(c.episodePage.url) ? link(v, r.base) : withQuery(c.episodePage.url, c.episodePage.query, vars).href) : v ? link(v, r.base) : ''
      }
      if (str(c.format) === 'delimited' || (!str(c.format) && str(c.roadEpisodesPath))) {
        const cut = (v, sep, d) => str(v).split(str(sep) || d), names = cut(one(doc, c.roadNamesPath), c.roadSeparator, '$$$')
        cut(one(doc, c.roadEpisodesPath), c.roadSeparator, '$$$').forEach((group, g) => push(names[g] || '', cut(group, c.episodeSeparator, '#').filter((x) => x.trim()).slice(0, MAX_EPS).map((x, i) => { const sep = str(c.fieldSeparator) || '$', k = x.indexOf(sep); return { label: line(k < 0 ? String(i + 1) : x.slice(0, k)).slice(0, 120), url: page(k < 0 ? x : x.slice(k + sep.length), g, i) } }).filter((e) => e.url)))
      } else pick(doc, c.roadsPath).slice(0, MAX_ROADS).forEach((road, g) => push(str(c.roadNamePath) ? one(road, c.roadNamePath) : '', pick(road, str(c.episodesPath) || '$.episodes[*]').slice(0, MAX_EPS).map((e, i) => ({ label: line(one(e, c.episodeNamePath)).slice(0, 120) || String(i + 1), url: page(str(c.episodeUrlPath) ? one(e, c.episodeUrlPath) : '', g, i) })).filter((e) => e.url)))
    }
    if (!roads.length) throw fail(!r.api.chapters && wantsCheck(r, doc, html) ? 'check' : 'stale')
    return roads
  }

  // ── 对上这部番、这一集 ───────────────────────────────────────────────────
  const norm = (v) => str(v).normalize('NFKC').toLowerCase().replace(/第\s*([一二三四五六七八九十])\s*(?=[季期部])/g, (_, x) => `第${'一二三四五六七八九十'.indexOf(x) + 1}`).replace(/[^\p{L}\p{N}]+/gu, '')
  const season = (v) => { const s = str(v).normalize('NFKC'), m = /第\s*([一二三四五六七八九十\d]+)\s*[季期部]|(?:season|s)\s*(\d+)|(\d+)(?:st|nd|rd|th)\s+season/i.exec(s); if (!m) return 1; const x = m[1] ?? m[2] ?? m[3]; return Number(x) || '一二三四五六七八九十'.indexOf(x) + 1 || 1 }
  /** 3 = 名字一样；2 = 一个包含另一个而且季数对得上；1 = 别的。 */
  function score(title, titles) {
    const t = norm(title)
    let best = 1
    for (const own of titles.filter(Boolean)) { const o = norm(own); if (o && o === t) return 3; if (o && t && (t.includes(o) || o.includes(t)) && season(title) === season(own)) best = 2 }
    return best
  }
  const ranked = (hits, titles) => hits.map((h, i) => ({ ...h, score: score(h.title, titles), i })).sort((a, b) => b.score - a.score || a.i - b.i).map(({ i, ...h }) => h)
  /** 一次搜不到时再试的名字：去掉季数和副标题。 */
  function keywords(titles) {
    const out = [], add = (s) => { const k = line(s); if (k && !out.includes(k)) out.push(k) }
    for (const t of titles.filter(Boolean).slice(0, 1)) { add(t); add(str(t).replace(/\s*(第\s*[一二三四五六七八九十\d]+\s*[季期部]|season\s*\d+|\d+(?:st|nd|rd|th)\s+season).*$/i, '')); add(str(t).split(/[\s:：～~\-—]+/)[0].length > 2 ? str(t).split(/[\s:：～~\-—]+/)[0] : '') }
    return out.slice(0, 3)
  }
  function epNumber(v) {
    const s = str(v).normalize('NFKC').replace(/\b\d{3,4}[pi]\b|\b[24]k\b/gi, ' ')
    const m = /第\s*0*(\d+)(?:\.\d+)?\s*[集话話回]/.exec(s) || /(?:^|[^a-z])(?:ep?|episode)\s*[.:#]?\s*0*(\d+)/i.exec(s) || /^\D{0,6}?0*(\d{1,4})(?!\d)/.exec(s)
    return m ? Number(m[1]) : 0
  }
  /**
   * 第 n 集对应线路里的哪一个。网站有的每一季从 1 数起，有的接着上一季数（label）；线路里有第 1 集就按前一种。
   * 认不出数字的按顺序。对不上返回 -1。
   */
  function findEpisode(road, n, epLabel) {
    const nums = road.eps.map((e) => epNumber(e.label)), known = nums.filter(Boolean).length
    if (known * 2 < nums.length || (nums.length === 1 && !known)) return n <= nums.length ? n - 1 : -1
    const want = nums.includes(1) || !(Number(epLabel) > n) ? n : Number(epLabel)
    return nums.indexOf(want)
  }
  const latest = (road) => Math.max(0, ...road.eps.map((e) => epNumber(e.label))) || road.eps.length
  /** 选哪条线路：上次用的那条里有这一集就用它，否则第一条有的。 */
  function findRoad(roads, prefer, n, epLabel) { const ok = (r) => r && findEpisode(r, n, epLabel) >= 0; return ok(roads[prefer]) ? prefer : roads.findIndex(ok) }

  // ── 用户的那一份 ─────────────────────────────────────────────────────────
  /** 放到这个比例就算看完。片尾曲通常从这里开始。 */
  const WATCHED_AT = 0.92
  const MAX_POS = 3000, LIMIT = 900_000
  const blank = () => ({ v: 1, rules: [], repos: [], picks: {}, pos: {} })
  function parse(raw) {
    if (raw === null || raw === undefined) return blank()
    if (!isObj(raw)) throw fail('damaged')
    if (Number(raw.v) > 1) throw fail('newer')
    if (raw.v !== 1 || !Array.isArray(raw.rules) || !Array.isArray(raw.repos) || !isObj(raw.picks) || !isObj(raw.pos) || !raw.rules.every((x) => isObj(x) && line(x.raw?.name)) || !raw.repos.every((x) => isObj(x) && typeof x.url === 'string')) throw fail('damaged')
    return raw
  }
  const sizeOf = (doc) => JSON.stringify(doc).length
  const nameOf = (it) => line(it.raw?.name).slice(0, 60)
  /** 加进来，或按名字更新。更新不动用户排的顺序和开关。 */
  const putRules = (items, now) => (doc) => {
    const rules = [...doc.rules]
    for (const { raw, from } of items) { const name = line(raw.name).slice(0, 60), i = rules.findIndex((x) => nameOf(x) === name), it = { raw, on: true, ...(i < 0 ? {} : { on: rules[i].on !== false }), at: now, ...(from || rules[i]?.from ? { from: from || rules[i].from } : {}) }; if (i < 0) rules.push(it); else rules[i] = it }
    return { ...doc, rules }
  }
  const editRule = (name, patch) => (doc) => (doc.rules.some((x) => nameOf(x) === name) ? { ...doc, rules: doc.rules.map((x) => (nameOf(x) === name ? { ...x, ...patch } : x)) } : null)
  const dropRule = (name) => (doc) => (doc.rules.some((x) => nameOf(x) === name) ? { ...doc, rules: doc.rules.filter((x) => nameOf(x) !== name) } : null)
  /** 换到第 to 位。 */
  const moveRule = (name, to) => (doc) => { const i = doc.rules.findIndex((x) => nameOf(x) === name); if (i < 0 || to < 0 || to >= doc.rules.length || to === i) return null; const rules = [...doc.rules]; const [it] = rules.splice(i, 1); rules.splice(to, 0, it); return { ...doc, rules } }
  const putRepo = (url, patch) => (doc) => ({ ...doc, repos: doc.repos.some((x) => x.url === url) ? doc.repos.map((x) => (x.url === url ? { ...x, ...patch } : x)) : [...doc.repos, { url, on: true, ...patch }] })
  /** 自动更新用的：等网站回话的时候，用户可能已经删了这条规则或取消了订阅，那就不再加回来。 */
  const renewRules = (url, items, now) => (doc) => { const own = items.filter(({ raw }) => doc.rules.some((x) => x.from === url && nameOf(x) === line(raw.name).slice(0, 60))); return own.length ? putRules(own, now)(doc) : null }
  const touchRepo = (url, patch) => (doc) => (doc.repos.some((x) => x.url === url) ? putRepo(url, patch)(doc) : null)
  const dropRepo = (url) => (doc) => (doc.repos.some((x) => x.url === url) ? { ...doc, repos: doc.repos.filter((x) => x.url !== url), rules: doc.rules.map((x) => { if (x.from !== url) return x; const { from, ...rest } = x; return rest }) } : null)
  const putPick = (show, pick) => (doc) => { const picks = { ...doc.picks }; if (pick) picks[show] = pick; else delete picks[show]; return { ...doc, picks } }
  /** t = 放到第几秒；0 = 看完了或从头来，不留。只留最近的几千条。 */
  const putPos = (show, ep, t, d, now) => (doc) => {
    const pos = { ...doc.pos }, k = `${show}:${ep}`
    delete pos[k]
    if (t > 0) pos[k] = [Math.round(t), Math.round(d || 0), now]
    const keys = Object.keys(pos)
    if (keys.length > MAX_POS) for (const x of keys.sort((a, b) => pos[a][2] - pos[b][2]).slice(0, keys.length - MAX_POS)) delete pos[x]
    return { ...doc, pos }
  }
  const posOf = (doc, show, ep) => { const p = doc?.pos?.[`${show}:${ep}`]; return Array.isArray(p) && Number(p[0]) > 0 ? { t: Number(p[0]), d: Number(p[1]) || 0 } : null }
  const watched = (t, d) => d > 0 && t / d >= WATCHED_AT
  const clock = (s) => { const n = Math.max(0, Math.floor(s)), h = Math.floor(n / 3600), m = Math.floor(n / 60) % 60, p = (x) => String(x).padStart(2, '0'); return h ? `${h}:${p(m)}:${p(n % 60)}` : `${p(m)}:${p(n % 60)}` }

  return {
    isObj, line, fail, budget, compile, select, evaluate, jsonPath, pick, LEVEL, rule, hostsOf, hostOf, readRules, repoUrl, readIndex, newer, searchRequest, showRequest, readSearch, readShow, wantsCheck,
    norm, season, score, ranked, keywords, epNumber, findEpisode, findRoad, latest, WATCHED_AT, LIMIT, MAX_POS, blank, parse, sizeOf, nameOf, putRules, editRule, dropRule, moveRule, putRepo, renewRules, touchRepo, dropRepo, putPick, putPos, posOf, watched, clock,
  }
})()

/* @@HOST */
const L = (zh, en) => (ctx.getLocale?.() === 'en' ? en : zh)
const off = new AbortController()
const KEY = (k) => `plugin.${APP.id}.${k}`
const readLs = (k) => { try { return JSON.parse(localStorage.getItem(KEY(k)) || 'null') } catch { return null } }
const writeLs = (k, v) => { try { localStorage.setItem(KEY(k), JSON.stringify(v)) } catch { /* 只影响状态显示和窗口之间的通知 */ } }
const toast = (text, o) => ctx.notify?.(text, o)
const HOUR = 3600e3

const state = {
  doc: null, ready: false, blocked: null,
  sites: new Map(), sitesErr: false, // 主机名 → 'allowed' | 'refused'
  runs: new Map(), // 番 → { at, word, rows: Map(规则名 → 结果) }
  status: new Map(Object.entries(core.isObj(readLs('status')) ? readLs('status') : {})), // 规则名 → 上次搜索和连接测试
  updates: new Map(), checking: false, // 规则名 → 仓库里更新的那条
  play: null,
}
const subs = new Set()
let queued = false
function publish() { if (queued) return; queued = true; queueMicrotask(() => { queued = false; if (!off.signal.aborted) for (const f of [...subs]) f() }) }

// ── 和 Filifili 说话：全是同一个窗口里的事件，见 README ──────────────────
const say = (name, detail) => { const d = { ...detail }; window.dispatchEvent(new CustomEvent(`${APP.base}:${name}`, { detail: d })); return d }
/** 问一部番的情况；不给 id 就是正开着的那部。Filifili 没在跑或版本太旧时是 null。 */
const ask = (id) => say('ask', { show: id ?? null }).answer ?? null
const titlesOf = (show) => [show?.title, show?.original].filter(Boolean)

// ── 用户的那一份 ───────────────────────────────────────────────────────────
let chain = Promise.resolve(), broken = false
/** 同一个窗口里排队，窗口之间用 Web Locks。读和写都在锁里，读到旧的不会盖掉刚写的。 */
function locked(fn) {
  const run = () => (navigator.locks?.request ? navigator.locks.request(`${APP.id}:data`, fn) : fn()), p = chain.then(run, run)
  chain = p.catch(() => {})
  return p
}
async function read() {
  if (!ctx.loadData || !ctx.saveData) throw core.fail('no-storage')
  let raw
  try { raw = await ctx.loadData() } catch (e) { if (e?.code === 'plugin-data-unreadable') { broken = true; throw core.fail('unreadable') } throw core.fail('read-failed') }
  return core.parse(raw)
}
const adopt = (doc) => {
  state.doc = doc; state.ready = true; state.blocked = broken ? 'restart' : null
  // 只在读到完整规则后清理，避免读失败时误删所有结论。
  const rules = new Map(doc.rules.map((it) => [core.nameOf(it), it]))
  const before = state.status.size
  for (const [name, status] of state.status) {
    if (!rules.has(name) || status?.identity !== ruleIdentity(rules.get(name))) state.status.delete(name)
  }
  if (before !== state.status.size) writeLs('status', Object.fromEntries(state.status))
  publish()
}
const block = (e) => { state.ready = true; state.blocked = e.code || 'read-failed'; publish() }
const load = () => locked(async () => { try { adopt(await read()) } catch (e) { block(e) } })
/** 改用户内容的唯一入口。op 收到刚读出来的那份，返回改好的，或 null = 不用写。 */
const change = (op) => locked(async () => {
  if (broken) throw core.fail('restart')
  let doc
  try { doc = await read() } catch (e) { block(e); throw e }
  const next = op(doc)
  if (!next) { adopt(doc); return doc }
  if (core.sizeOf(next) > core.LIMIT && core.sizeOf(next) > core.sizeOf(doc)) { adopt(doc); throw core.fail('too-big') }
  try { await ctx.saveData(next) } catch { throw core.fail('save-failed') }
  adopt(next); writeLs('rev', `${Date.now()}-${Math.random()}`)
  return next
})
const edit = async (op) => { try { await change(op); return true } catch (e) { publish(); toast(errText(e), { level: 'error', key: 'error' }); return false } }

const errText = (e) => ({
  'not-rule': () => L('认不出这是规则。', "This doesn't look like a rule."),
  'too-new': () => L(`这条规则要用更新版本的片源拓展（规则级别 ${e.level}）。`, `This rule needs a newer version of Sources (rule level ${e.level}).`),
  'not-anime': () => L('这条规则不是给动画用的。', 'This rule is not for anime.'),
  'bad-url': () => L('规则里的网址不对。', "The rule's address isn't valid."),
  'bad-xpath': () => L('规则里有看不懂的写法。', 'The rule contains an expression that can\'t be read.'),
  'bad-path': () => L('规则里有看不懂的写法。', 'The rule contains an expression that can\'t be read.'),
  'not-index': () => L('这个网址里没有规则。', 'There are no rules at this address.'),
  offline: () => L('连不上这个网站。', "Can't reach this website."),
  http: () => L(`网站回了 ${e.status}。`, `The website answered ${e.status}.`),
  check: () => L('网站要先验证。', 'The website needs verification.'),
  'not-found': () => L('网站里没找到这部番。换个番名再测。', 'Show not found here. Try a different title.'),
  'video-denied': () => L(`没有允许从 ${e.host} 取视频。`, `Loading video from ${e.host} was not allowed.`),
  sites_busy: () => L('验证或找视频的窗口正忙。', 'Forsion is busy verifying a site or finding a video.'),
  'play-timeout': () => L('等了 20 秒，视频还没开始播放。', 'The video did not start within 20 seconds.'),
  stale: () => L('规则对不上网站现在的页面。', "The rule doesn't match the website any more."),
  'rule-slow': () => L('这条规则算得太久，停下了。', 'This rule took too long and was stopped.'),
  'need-site': () => L(`还没有允许访问 ${e.host}。`, `${e.host} has not been allowed.`),
  'no-episode': () => L('这个片源里还没有这一集。', "This source doesn't have the episode yet."),
  'no-video': () => L('在这个页面里没找到能播放的视频。', 'No playable video was found on this page.'),
  timeout: () => L('等了很久没有结果。', 'It took too long.'),
  expired: () => L('视频地址过期了，重新找也没找到。', 'The video address expired and could not be renewed.'),
  unsupported: () => L('这个视频的格式或加密方式放不了。', "This video's format or protection can't be played."),
  network: () => L('视频中途断了。', 'The video was interrupted.'),
  'no-pick': () => L('这部番还没有选片源。', 'No source chosen for this show yet.'),
  'no-player': () => L('这个版本的 Forsion 不能在里面播放。', "This version of Forsion can't play it here."),
  'rule-gone': () => L('这个片源的规则已经停用或删除。', "This source's rule was turned off or removed."),
  'sites-unreadable': () => L('网站许可的记录读不出来，现在不能访问你添加的网站。', "The saved website permissions can't be read, so the websites you added can't be accessed."),
  unreadable: () => L('你的规则和播放记录读不出来，所以先停住，没有改动它。重启 Forsion 再试。', "Your rules and playback records can't be read, so nothing was changed. Restart Forsion and try again."),
  restart: () => L('规则和播放记录刚才读不出来过。为了不盖掉它，重启 Forsion 之后才能改。', "Your records couldn't be read earlier. To avoid overwriting them, restart Forsion before making changes."),
  damaged: () => L('你的规则和播放记录格式不对，所以先停住，没有改动它。', 'Your rules and playback records are in an unexpected format, so nothing was changed.'),
  newer: () => L('这份记录来自更新版本的片源拓展，更新后再用。', 'These records were saved by a newer version of Sources. Update it first.'),
  'read-failed': () => L('规则暂时读不到，没有改动它。', "Your rules can't be read right now. Nothing was changed."),
  'no-storage': () => L('这个版本的 Forsion 存不了规则。', "This version of Forsion can't store rules."),
  'save-failed': () => L('没有存上，再试一次。', "That wasn't saved. Try again."),
  'too-big': () => L('规则和记录太多了，没有存。先删掉一些规则。', 'There is too much to store, so nothing was saved. Remove some rules first.'),
}[e?.code] || (() => L('没有完成，再试一次。', "That didn't work. Try again.")))()

// ── 规则和许可 ─────────────────────────────────────────────────────────────
const ruleCache = new WeakMap()
const ruleOf = (it) => { let r = ruleCache.get(it.raw); if (!r) { try { r = { rule: core.rule(it.raw) } } catch (e) { r = { err: e } } ruleCache.set(it.raw, r) } return r }
const itemOf = (name) => state.doc?.rules.find((x) => core.nameOf(x) === name)
const active = () => (state.doc?.rules || []).filter((x) => x.on !== false)
const can = (host) => state.sites.get(host) === 'allowed'
async function readSites() {
  if (!ctx.sites || off.signal.aborted) return
  try { state.sites = new Map((await ctx.sites.list()).map((x) => [x.host, x.state])); state.sitesErr = false } catch { state.sites = new Map(); state.sitesErr = true }
  publish()
}
/** 请用户允许这些网站。返回 false = 还有没允许的。答过的不会再问。 */
async function allow(sites, opts) {
  const list = [...new Map(sites.filter((s) => !can(s.host)).map((s) => [s.host, s])).values()]
  for (let i = 0; i < list.length && !off.signal.aborted; i += 20) { try { await ctx.sites.request(list.slice(i, i + 20), opts) } catch (e) { if (e.code !== 'sites_failed') console.warn('[sources]', e) } }
  await readSites()
  return sites.every((s) => can(s.host))
}
const sitesOf = (names) => (state.doc?.rules || []).filter((x) => names.includes(core.nameOf(x))).flatMap((x) => { const { rule } = ruleOf(x); return rule ? core.hostsOf(rule).map((host) => ({ host, reason: L(`规则「${rule.name}」要用`, `Used by the rule "${rule.name}"`) })) : [] })
const allowRules = (names) => allow(sitesOf(names))
/** 这条规则现在能不能用：null = 能；否则是哪个主机没允许。 */
const missing = (rule) => core.hostsOf(rule).find((h) => !can(h)) ?? null
const openSettings = () => ctx.app.openSettings?.(`fplugin:${APP.id}`)
const openOut = (url) => { if (/^https:\/\//.test(url)) window.open(url, '_blank', 'noopener') }

// ── 取网页 ─────────────────────────────────────────────────────────────────
const checked = new Set() // 用户在里面做过验证的网站：之后用同一种浏览器标识去取
/** 网页自己写的编码，国内老站常是 GBK。 */
function decode(res) {
  const head = new TextDecoder('latin1').decode(res.bytes.slice(0, 2048)), name = /charset=["']?([\w-]+)/i.exec(res.headers['content-type'] || '')?.[1] || /<meta[^>]+charset=["']?([\w-]+)/i.exec(head)?.[1] || 'utf-8'
  try { return new TextDecoder(name).decode(res.bytes) } catch { return new TextDecoder().decode(res.bytes) }
}
/** 正常的搜索页和选集页远小于这个。更大的不解析，免得卡住界面。 */
const PAGE_MAX = 4e6
async function get(req, signal, report, reachabilityOnly = false) {
  if (signal?.aborted || off.signal.aborted) throw core.fail('stopped')
  const headers = { ...req.headers }, host = core.hostOf(req.url)
  if (!headers['user-agent'] || checked.has(host)) headers['user-agent'] = navigator.userAgent
  report?.()
  let res
  try { res = await ctx.net.request(req.url, { method: req.method, headers, ...(req.body === undefined ? {} : { body: req.body }), timeoutMs: 20_000 }) } catch (e) {
    if (signal?.aborted || off.signal.aborted) throw core.fail('stopped')
    if (e.code === 'net_domain_not_declared') throw core.fail('need-site', { host: e.host || host, hostCode: e.code })
    throw core.fail(e.code === 'net_timeout' ? 'timeout' : 'offline', { hostCode: e.code, status: e.status })
  }
  if (signal?.aborted || off.signal.aborted) throw core.fail('stopped')
  report?.(res)
  if (reachabilityOnly) return res
  if (res.bytes.length > PAGE_MAX) throw core.fail('stale')
  if ([401, 403, 429, 503].includes(res.status)) throw core.fail('check', { page: res.url, status: res.status })
  if (res.status >= 400) throw core.fail('http', { status: res.status })
  return res
}
async function page(req, json, signal, report) {
  const res = await get(req, signal, report), text = decode(res)
  if (json) { try { return { doc: JSON.parse(text), url: res.url, html: '' } } catch { throw core.fail('stale') } }
  return { doc: new DOMParser().parseFromString(text, 'text/html'), url: res.url, html: text } // 这样得到的文档不跑脚本，也不取图
}
/** 跳到没允许过的网站时问一次，允许了就接着来。 */
async function through(fn, reason) {
  for (let i = 0; ; i++) {
    try { return await fn() } catch (e) { if (e.code !== 'need-site' || i >= 2 || state.sites.get(e.host) === 'refused' || !(await allow([{ host: e.host, reason }]))) throw e }
  }
}

// ── 搜 ─────────────────────────────────────────────────────────────────────
let roadRevision = 0
const chapters = new Map() // 规则名 + 网址 → { at, roads }
async function roadsOf(rule, hit, { fresh, signal, report, cache = true } = {}) {
  const k = `${rule.name}\n${rule.version}\n${hit.url}`, had = chapters.get(k)
  if (cache && had && !fresh && Date.now() - had.at < 20 * 60e3) return had.roads
  const p = await page(core.showRequest(rule, hit), rule.api.chapters, signal, report), roads = core.readShow(rule, p.doc, p.url, hit, p.html)
  if (signal?.aborted) throw core.fail('stopped')
  if (!cache) return roads
  chapters.set(k, { at: Date.now(), roads }); roadRevision++
  if (chapters.size > 200) chapters.delete(chapters.keys().next().value)
  return roads
}
const ruleIdentity = (it) => JSON.stringify([it.raw.version, it.raw.baseURL, it.at])
function saveStatus(name, patch, item = itemOf(name)) {
  const current = itemOf(name)
  if (!current || !item || ruleIdentity(current) !== ruleIdentity(item)) return
  state.status.set(name, { ...state.status.get(name), identity: ruleIdentity(item), ...patch })
  writeLs('status', Object.fromEntries(state.status))
}
function note(name, code, item) { saveStatus(name, { s: code, at: Date.now() }, item) }
async function lookup(rule, titles, word, signal, row, report, minScore = 1) {
  for (const key of word ? [word] : core.keywords(titles)) {
    const req = core.searchRequest(rule, key)
    row.page = req.method === 'GET' && !rule.api.search ? req.url : rule.base
    const p = await through(() => page(req, rule.api.search, signal, report), L('搜索时跳到了这个网站', 'The search was redirected here'))
    const hits = core.readSearch(rule, p.doc, p.url, { titles, html: p.html })
    const ranked = core.ranked(hits, titles)
    if (ranked.length && ranked[0].score >= minScore) return ranked
  }
  return []
}
/** 在一个网站里搜这部番。结果直接写进这一行，别的行不受影响。 */
async function searchOne(run, name) {
  const it = itemOf(name), row = { phase: 'busy' }, put = (x) => { if (run.stop.signal.aborted) return; run.rows.set(name, x); publish() }
  if (!it) return
  put(row)
  const { rule, err } = ruleOf(it)
  if (err) return put({ phase: 'bad', err })
  const host = missing(rule)
  if (host) return put({ phase: 'site', host })
  try {
    const hits = await lookup(rule, run.titles, run.word, run.stop.signal, row)
    note(name, 'ok', it)
    if (!hits.length) return put({ phase: 'none' })
    // 名字一模一样的只有一个时，顺手把它有几条线路、更新到第几集也取来。取不到不影响选。
    if (hits[0].score === 3 && hits[1]?.score !== 3) { put({ phase: 'busy', hits }); try { const roads = await roadsOf(rule, hits[0], { signal: run.stop.signal }); return put({ phase: 'hit', hits, roads }) } catch { /* 选的时候再说 */ } }
    put({ phase: 'hits', hits })
  } catch (e) {
    if (e.code === 'stopped') return
    if (!e.code) console.error('[sources]', e)
    note(name, e.code || 'stale', it); put({ phase: 'err', err: e.code ? e : core.fail('stale'), page: e.page || row.page || rule.base })
  }
}
function newRun(show, word) {
  const old = state.runs.get(show.id); old?.stop.abort()
  const run = { word: word || '', titles: titlesOf(show), rows: new Map(), stop: new AbortController(), again: false }
  state.runs.set(show.id, run)
  return run
}
/** 按规则顺序搜，同时最多 4 个网站，互不等。 */
async function search(show, word) {
  const run = newRun(show, word), names = active().map(core.nameOf)
  if (state.doc.picks[show.id]) run.again = true
  for (const n of names) run.rows.set(n, { phase: 'busy' })
  publish()
  await allowRules(names)
  const line = [...names]
  await Promise.all(Array.from({ length: 4 }, async () => { while (line.length && !run.stop.signal.aborted) await searchOne(run, line.shift()) }))
}
async function choose(show, name, hit, road = 0) {
  const it = itemOf(name), { rule } = ruleOf(it || { raw: {} }); if (!rule) return false
  let roads = null
  try { roads = await through(() => roadsOf(rule, hit), L('打开番剧页时跳到了这个网站', 'The show page was redirected here')) } catch (e) { toast(errText(e), { level: 'warning', key: 'error' }); if (e.code === 'stale') note(name, 'stale', it); return false }
  const ok = await edit(core.putPick(show.id, { rule: name, title: hit.title, url: hit.url, ...(hit.source === undefined ? {} : { source: hit.source }), road, count: roads.length, latest: core.latest(roads[road] || roads[0]), at: Date.now() }))
  if (ok) { state.runs.get(show.id)?.stop.abort(); state.runs.delete(show.id); publish() }
  return ok
}
/** 打开网站让用户自己做验证，关掉窗口后接着用。 */
let verifying = false
async function passCheck(url, signal) {
  if (verifying || signal?.aborted) return false
  verifying = true; publish()
  try {
    while (!signal?.aborted) {
      try { await ctx.sites.openCheck(url); checked.add(core.hostOf(url)); return true } catch (e) {
        if (signal?.aborted) return false
        if (e.code === 'sites_not_allowed' && e.hosts?.length && await allow(e.hosts.map((host) => ({ host, reason: L('验证页面跳到了这个网站', 'The check was redirected here') })))) continue
        toast(e.code === 'sites_busy' ? errText(e) : L('没有打开验证窗口。', "The check window didn't open."), { level: 'warning', key: 'error' })
        return false
      }
    }
  } finally { verifying = false; publish() }
}

// ── 规则仓库 ───────────────────────────────────────────────────────────────
const getIndex = async (url) => { const p = await page({ url, method: 'GET', headers: { accept: 'application/json' } }, true).catch((e) => { throw e.code === 'stale' ? core.fail('not-index') : e }); return core.readIndex(p.doc, url) }
async function getRule(x) { if (x.raw) return x.raw; const p = await page({ url: x.url, method: 'GET', headers: { accept: 'application/json' } }, true); if (core.rule(p.doc).name !== core.line(x.name).slice(0, 60)) throw core.fail('not-rule'); return p.doc }
/** 看仓库里有没有更新的。auto = 每天一次的那种：直接换上；换了域名的照样要用户允许才会访问。 */
async function checkRepos({ auto } = {}) {
  if (state.checking || !state.doc || !ctx.sites) return
  const due = state.doc.repos.filter((x) => x.on !== false && (!auto || Date.now() - (x.at || 0) > 24 * HOUR) && can(core.hostOf(x.url)))
  if (!due.length) return
  state.checking = true; publish()
  let found = 0, failed = 0
  try {
    for (const repo of due) {
      if (off.signal.aborted) return
      try {
        const index = await getIndex(repo.url), fresh = []
        for (const it of state.doc.rules.filter((x) => x.from === repo.url)) {
          const x = index.find((y) => y.name === core.nameOf(it))
          if (!x || !core.newer(x.version, core.line(it.raw.version))) continue
          try { const raw = await getRule(x); core.rule(raw); fresh.push({ raw, from: repo.url }) } catch (e) { state.updates.set(x.name, { version: x.version, err: e }) }
        }
        if (fresh.length) { const now = await change(core.renewRules(repo.url, fresh, Date.now())); found += fresh.filter((f) => now.rules.some((x) => x.raw === f.raw)).length; for (const f of fresh) state.updates.delete(core.line(f.raw.name)) }
        await change(core.touchRepo(repo.url, { at: Date.now() }))
      } catch (e) { if (off.signal.aborted) return; failed++; if (auto) await change(core.touchRepo(repo.url, { at: Date.now() - 20 * HOUR })).catch(() => {}); console.warn('[sources] repo', e.code || e) }
    }
  } finally { state.checking = false; publish() }
  if (!auto) toast(found ? L(`更新了 ${found} 条规则`, `Updated ${found} ${found === 1 ? 'rule' : 'rules'}`) : failed ? L('规则仓库没连上，稍后再试。', "Couldn't reach the rule repository. Try again later.") : L('都是最新的', 'Everything is up to date'), { key: 'repo', ...(failed && !found ? { level: 'warning' } : {}) })
}

// ── 播放 ───────────────────────────────────────────────────────────────────
/** 正在放的这一集。换集、换线路就换一个新的，旧的停掉。 */
let job = null, captureBusy = false
function play(show, n, o = {}) {
  const info = ask(show) || state.play?.info
  if (!info) return
  keepPos(); job?.stop.abort()
  job = { stop: new AbortController(), found: [], turn: 0, tries: { expired: 0, network: 0, asked: new Set() } }
  state.play = { ...(state.play?.show === show ? { roads: state.play.roads } : {}), show, n, info, road: o.road ?? null, phase: 'finding', step: 'page', err: null, source: null, startAt: 0, seekAt: Number.isFinite(o.seekAt) ? o.seekAt : null, told: false, pos: 0, dur: 0, page: '' }
  writeLs('last', { show, n })
  ctx.openView('player')
  const j = job
  publish(); find(j, state.play).catch((e) => { if (e.code !== 'stopped') stopWith(j, e) })
}
const current = (j) => j === job && !j.stop.signal.aborted
function stopWith(j, e) { if (!current(j) || off.signal.aborted) return; if (!e.code) console.error('[sources]', e); Object.assign(state.play, { phase: 'error', err: e.code ? e : core.fail('no-video') }); publish() }
/** 界面上写的番名。title 是搜索用的中文名。 */
const nameIn = (info) => info?.name || info?.title || ''
const epOf = (info, n) => info?.episodes?.find((x) => x.n === n)
async function find(j, p, { again } = {}) {
  const alive = () => { if (!current(j)) throw core.fail('stopped') }
  if (!ctx.sites || !ctx.net) throw core.fail('no-player')
  const pick = state.doc?.picks[p.show]; if (!pick) throw core.fail('no-pick')
  const it = itemOf(pick.rule), { rule, err } = it && it.on !== false ? ruleOf(it) : {}
  if (err) throw err
  if (!rule) throw core.fail('rule-gone')
  p.rule = rule.name; p.page = pick.url
  if (state.sitesErr) { await readSites(); if (state.sitesErr) throw core.fail('sites-unreadable'); alive() }
  if (missing(rule)) { await allowRules([rule.name]); const host = missing(rule); if (host) throw core.fail('need-site', { host }) }
  alive()
  const why = L('打开播放页时跳到了这个网站', 'The page was redirected here'), label = epOf(p.info, p.n)?.label ?? p.n
  let roads = await through(() => roadsOf(rule, pick, { signal: j.stop.signal }), why); alive()
  const want = p.road ?? pick.road ?? 0
  if (core.findRoad(roads, want, p.n, label) < 0) { roads = await through(() => roadsOf(rule, pick, { fresh: true, signal: j.stop.signal }), why); alive() } // 可能刚更新
  p.roads = roads
  // 用户点名的线路里没有这一集就说没有，不悄悄换一条。
  const road = p.road !== null ? (core.findEpisode(roads[p.road] || { eps: [] }, p.n, label) >= 0 ? p.road : -1) : core.findRoad(roads, want, p.n, label)
  if (road < 0) { p.road ??= Math.min(want, roads.length - 1); throw core.fail('no-episode') }
  p.road = road
  const latest = core.latest(roads[road])
  if (road !== pick.road || latest !== pick.latest || roads.length !== pick.count) {
    edit((doc) => {
      const stored = doc.picks[p.show]
      if (!current(j) || !stored || stored.rule !== pick.rule || stored.url !== pick.url || stored.source !== pick.source) return null
      return core.putPick(p.show, { ...stored, road, latest, count: roads.length })(doc)
    })
  }
  const ep = roads[road].eps[core.findEpisode(roads[road], p.n, label)]
  p.page = ep.url; p.step = 'video'; publish()
  const found = await videosIn(ep.url, rule, j.stop.signal, j.tries.asked)
  alive()
  j.found = found; j.turn = 0
  if (!ctx.ui.mountVideoPlayer) throw core.fail('no-player')
  p.startAt = p.seekAt !== null ? 0 : again ? p.pos : core.posOf(state.doc, p.show, p.n)?.t ?? 0
  p.source = j.found[0]; p.phase = 'ready'; p.key = {}; publish()
}
function waitForSite(signal) {
  return new Promise((resolve, reject) => {
    const cancel = () => { clearTimeout(timer); reject(core.fail('stopped')) }
    const timer = setTimeout(() => { signal.removeEventListener('abort', cancel); resolve() }, 1500)
    if (signal.aborted) cancel()
    else signal.addEventListener('abort', cancel, { once: true })
  })
}
const directVideo = (url) => /\.(m3u8|mp4|webm)(\?|$)/i.test(url)
async function videosIn(url, rule, signal, asked) {
  if (directVideo(url)) return [{ url, referer: rule.referer || `${new URL(rule.base).origin}/` }]
  for (let i = 0; ; i++) {
    if (signal.aborted) throw core.fail('stopped')
    try {
      const found = await ctx.sites.findVideo(url, { signal })
      if (!found.length) throw core.fail('sites_no_video')
      return found
    } catch (e) {
      if (signal.aborted) throw core.fail('stopped')
      if (e.code === 'sites_not_allowed' && i < 4 && e.hosts?.length && !asked.has(e.hosts[0])) {
        asked.add(e.hosts[0])
        if (await allow(e.hosts.map((host) => ({ host, reason: L('播放页跳到了这个网站', 'The page was redirected here') })))) continue
      }
      if (e.code === 'sites_busy' && i < 4) { await waitForSite(signal); continue }
      throw core.fail({ sites_busy: 'sites_busy', sites_check_needed: 'check', sites_no_video: 'no-video', sites_timeout: 'timeout', sites_not_allowed: 'need-site' }[e.code] || 'offline', { page: url, host: e.hosts?.[0], hostCode: e.code, status: e.status })
    }
  }
}
/** 问视频网址时顺带问「以后换了地址也允许」。只有在网站的页面里找到的视频能这样问，规则直接给的地址不行。 */
const followOf = (video, page) => { const host = core.hostOf(page); return video?.id && can(host) ? { videosFrom: host } : undefined }
const videoSource = (video) => video.id ? { found: video.id } : video
/** 播放器报错。能自己接着来的接着来，不能的停下来说清楚。 */
async function playerError(j, e) {
  if (!current(j)) return
  const p = state.play
  if (Number.isFinite(e.position) && e.position >= 0) p.pos = e.position
  const retry = () => { p.startAt = p.seekAt === null ? p.pos : 0; p.source = j.found[j.turn]; p.phase = 'ready'; p.key = {}; publish() }
  if (e.reason === 'not-allowed') {
    await readSites()
    if (!current(j)) return
    // 网站本身刚被收回：不再接着问视频网址，停下说明。
    const page = core.hostOf(p.page)
    if (j.found[j.turn]?.id && !can(page)) return stopWith(j, core.fail('need-site', { host: page }))
    const host = e.hosts?.[0] || '', from = followOf(j.found[j.turn], p.page)
    if (!j.tries.asked.has(host)) {
      j.tries.asked.add(host); p.phase = 'asking'; p.host = host; publish()
      const ok = await allow((e.hosts || []).map((h) => ({ host: h, reason: L(`《${nameIn(p.info)}》的视频放在这里`, `"${nameIn(p.info)}" is stored here`) })), from)
      if (!current(j)) return
      if (ok) return retry()
    }
    return stopWith(j, core.fail('need-site', { host, video: true, from }))
  }
  if (e.reason === 'expired' && j.tries.expired++ < 1) { p.phase = 'finding'; p.step = 'video'; publish(); return find(j, p, { again: true }).catch((x) => { if (x.code !== 'stopped') stopWith(j, x) }) }
  if (e.reason === 'network' && j.tries.network++ < 1) { p.phase = 'finding'; p.step = 'video'; publish(); setTimeout(() => { if (current(j)) retry() }, 1500); return }
  if (e.reason === 'unsupported' && j.turn + 1 < j.found.length) { j.turn++; return retry() }
  stopWith(j, core.fail(e.reason))
}
let savedAt = 0
/** 记下放到哪里。隔一会儿记一次，暂停、换集、关页面时也记。看完了就清掉，下次从头放。 */
function keepPos({ force = false } = {}) {
  const p = state.play
  if (!p || p.told || p.seekAt !== null) return
  if (!force && (p.pos < 5 || Math.abs(p.pos - (p.kept ?? -9)) < 3)) return
  // 还没接通时的初始 0 不是用户退回了片头。
  if (p.pos === 0 && !['playing', 'paused'].includes(p.mediaPhase)) return
  p.kept = p.pos; savedAt = Date.now()
  change(core.putPos(p.show, p.n, p.pos < 5 ? 0 : p.pos, p.dur, Date.now())).catch((e) => { if (!p.warned) { p.warned = true; toast(errText(e), { level: 'warning', key: 'error' }) } })
}
/** 看完了：告诉 Filifili，由它记。它只往前记，也能撤销。 */
function finished(p) {
  if (p.told) return
  p.told = true
  if (!say('watched', { show: p.show, episode: p.n }).heard) toast(L('没能记进进度，请更新 Filifili。', "Your progress wasn't recorded. Update Filifili."), { level: 'warning', key: 'error' })
  change(core.putPos(p.show, p.n, 0, 0, Date.now())).catch(() => {})
  publish()
}
// seek 在播放器接通前可能没有效果。续播会忽略最后三秒，笔记跳转要等实际位置确认。
function jump(p, s = p.handle?.state()) {
  clearTimeout(p.seekTimer)
  if (p.seekAt === null || !p.handle || !s || s.phase === 'opening' || !s.duration) return
  if (p.seekAt > s.duration) {
    p.seekAt = null
    toast(L('这个时间超出了视频长度。', 'This time is past the end of the video.'), { level: 'warning', key: 'seek' })
    return
  }
  if (p.video?.seeking) return
  const reported = p.video?.readyState >= 2 && Number.isFinite(p.video.currentTime) ? p.video.currentTime : s.position
  // 跳到之后可能已经接着放了一小段，不能再拉回去。
  if (reported > p.seekAt - 0.25 && reported < p.seekAt + 2) {
    p.pos = reported; p.seekAt = null
    return
  }
  p.handle.seek(p.seekAt)
  if (p.seekAt !== null) p.seekTimer = setTimeout(() => { if (!off.signal.aborted && state.play === p && p.handle) jump(p) }, 350)
}
function playerState(j, s) {
  if (!current(j)) return
  const p = state.play, was = p.mediaPhase, last = p.pos, pending = p.seekAt !== null
  if (Number.isFinite(s.position) && s.position >= 0) p.pos = s.position
  if (s.duration) p.dur = s.duration
  p.phase = 'playing'; p.mediaPhase = s.phase
  if (pending) jump(p, s)
  if (!pending && was === 'playing' && p.pos > last) {
    p.ran = (p.ran || 0) + Math.min(1, p.pos - last)
    if (p.ran > 30) j.tries.expired = j.tries.network = 0
  }
  // 跳到片尾不算看完，跳转后重新累计播放时间。
  if (!pending && (s.phase === 'ended' || (s.phase === 'playing' && core.watched(p.pos, p.dur))) && p.ran >= 3) finished(p)
  if (!pending && (s.phase === 'paused' || Date.now() - savedAt > 15e3)) keepPos()
  if (was !== s.phase) publish()
}
const nextOf = (p) => { const e = epOf(p.info, p.n + 1); return e && e.aired !== false ? e.n : null }

// ── 连接测试。每次只保留这条规则查到的选集和视频，不借用正在播放的 job。 ──
function previewVideo(source, signal, mount, timeout = 20_000) {
  return new Promise((resolve, reject) => {
    let handle, done = false, last
    const finish = (err) => {
      if (done) return
      done = true
      clearTimeout(timer); signal.removeEventListener('abort', cancel)
      if (err) reject(err); else resolve()
      handle?.dispose()
    }
    const cancel = () => finish(core.fail('stopped'))
    const timer = setTimeout(() => finish(core.fail('play-timeout')), timeout)
    if (signal.aborted) return cancel()
    signal.addEventListener('abort', cancel, { once: true })
    try {
      handle = mount({
        source: videoSource(source), autoplay: true,
        onState({ position, phase }) {
          if (!Number.isFinite(position)) return
          if (position > 0 && (phase === 'playing' || (last !== undefined && position > last))) finish()
          last = position
        },
        onError(e) { finish(core.fail(e.reason, { hostCode: e.reason, status: e.status, hosts: e.hosts })) },
      })
      if (done) handle.dispose() // 挂载时就收到了回调
    } catch { finish(core.fail('no-player')) }
  })
}
async function testPlayback(row, signal, mount) {
  for (const video of row.videos) {
    row.steps[4].host = core.hostOf(video.url)
    for (;;) {
      if (signal.aborted) throw core.fail('stopped')
      try { return await previewVideo(video, signal, mount) } catch (e) {
        if (signal.aborted) throw core.fail('stopped')
        if (e.code === 'unsupported' && video !== row.videos.at(-1)) break
        if (e.code !== 'not-allowed') throw e
        await readSites()
        if (signal.aborted) throw core.fail('stopped')
        if (state.sitesErr) throw core.fail('sites-unreadable')
        const from = followOf(video, row.url)
        if (video.id && !from) throw core.fail('need-site', { host: core.hostOf(row.url), hostCode: e.code })
        const sites = (e.hosts || []).map((host) => ({ host, reason: L('测试这个网站的视频', 'Test video from this website') }))
        const host = sites[0]?.host || core.hostOf(video.url)
        if (sites.length && !row.asked.has(host)) {
          for (const s of sites) row.asked.add(s.host)
          if (await allow(sites, from)) continue
        }
        throw core.fail('video-denied', { host: sites.find((s) => !can(s.host))?.host || host, hostCode: e.code })
      }
    }
  }
}
async function testStep(row, i, signal, mount) {
  const { rule, titles } = row, step = row.steps[i]
  const report = (res) => {
    step.status = res?.status
    if (res) { step.host = core.hostOf(res.url); row.page = res.url }
  }
  const why = L('测试时跳到了这个网站', 'The test was redirected here')
  switch (i) {
    case 0: {
      if (!rule) throw row.err
      if (!ctx.net || !ctx.sites) throw core.fail('no-player')
      if (state.sitesErr) throw core.fail('sites-unreadable')
      row.page = rule.base
      if (missing(rule)) {
        await allow(core.hostsOf(rule).map((host) => ({ host, reason: L('测试片源规则', 'Test a source rule') })))
        if (state.sitesErr) throw core.fail('sites-unreadable')
        if (missing(rule)) throw core.fail('need-site', { host: missing(rule) })
      }
      // 首页只测连通性。有些网站没有首页，但可以搜索。
      await through(() => get({ method: 'GET', url: rule.base, headers: rule.agent ? { 'user-agent': rule.agent } : {} }, signal, report, true), why)
      break
    }
    case 1: {
      const hits = await lookup(rule, titles, '', signal, row, report, 2)
      if (!hits.length) throw core.fail('not-found')
      row.hit = hits[0]
      break
    }
    case 2: {
      row.page = row.hit.url
      const roads = await through(() => roadsOf(rule, row.hit, { signal, report, cache: false }), why)
      const first = roads[0]
      row.url = first.eps[Math.max(0, core.findEpisode(first, 1))].url
      break
    }
    case 3:
      row.page = row.url
      step.host = core.hostOf(row.url)
      row.videos = await videosIn(row.url, rule, signal, row.asked)
      step.direct = directVideo(row.url)
      break
    case 4: return testPlayback(row, signal, mount)
  }
}

/** 两条规则并排测。查视频和试播共用一个位置。要人工验证的先让出位置，验证完从失败的那一步接着跑。 */
function connectionTests(items, titles, mount, changed = () => {}) {
  const stop = new AbortController(), { signal } = stop
  const rows = items.map((item, index) => ({
    ...ruleOf(item), item, index, name: core.nameOf(item), titles, asked: new Set(), next: 0,
    steps: Array.from({ length: 5 }, () => ({ state: 'skip' })),
  }))
  const waiting = [...rows]
  let running = 0, videoTail = Promise.resolve()
  const alive = () => !signal.aborted && !off.signal.aborted
  const busy = () => alive() && !!(running || waiting.length)
  function record(row) {
    const current = itemOf(row.name)
    if (!current || JSON.stringify(current.raw) !== JSON.stringify(row.item.raw)) return
    const test = { at: Date.now(), step: row.next === 5 ? 0 : row.next + 1, code: row.steps[row.next]?.code || 'ok', version: row.rule?.version }
    saveStatus(row.name, { test }, row.item)
    publish()
  }
  async function advance(row, end) {
    while (alive() && row.next < end) {
      const i = row.next, started = Date.now()
      const step = row.steps[i] = { state: 'running', started }
      changed(row)
      try {
        await testStep(row, i, signal, mount)
        if (!alive()) return
        step.state = 'pass'; row.next++
      } catch (e) {
        if (!alive()) return
        step.state = 'fail'; step.code = e.code || 'offline'
        step.hostCode = e.hostCode
        step.status = e.status ?? step.status
        step.host = e.host || step.host
        step.level = e.level
        if (step.code === 'check') row.check = e.page || row.page
      }
      step.ms = Date.now() - started
      changed(row)
      if (step.state === 'fail') break
    }
  }
  async function run(row) {
    if (row.check) {
      const passed = await passCheck(row.check, signal)
      row.verifying = false
      if (alive()) for (const other of rows) if (other.check) changed(other)
      if (!passed || !alive()) return
      row.check = null
    }
    await advance(row, 3)
    if (alive() && row.next >= 3) {
      const turn = videoTail.then(() => advance(row, 5))
      videoTail = turn.catch(() => {})
      await turn
    }
    if (alive()) record(row)
  }
  function pump() {
    while (alive() && running < 2 && waiting.length) {
      const row = waiting.shift()
      running++
      run(row).finally(() => { running--; if (alive()) { pump(); changed(row) } }).catch((e) => console.error('[sources]', e))
    }
  }
  function cancel() {
    if (signal.aborted) return
    stop.abort()
    off.signal.removeEventListener('abort', cancel)
    waiting.length = 0
    for (const row of rows) {
      const step = row.steps[row.next]
      if (step && (step.state !== 'fail' || row.check)) {
        if (step.state === 'running') step.ms = Date.now() - step.started
        Object.assign(step, { state: 'stopped', code: 'stopped' })
      }
      row.verifying = false; row.check = null
    }
  }
  off.signal.addEventListener('abort', cancel, { once: true })
  return {
    rows, busy, start: pump, cancel,
    verify(row) {
      if (!alive() || !row.check || verifying || rows.some((r) => r.verifying)) return
      row.verifying = true; waiting.push(row); pump()
      for (const other of rows) if (other.check) changed(other)
    },
  }
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
// 宿主的图标表里没有相机和返回箭头
const CAMERA = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 5h6l2 3h3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1h3z"/><circle cx="12" cy="13" r="3.2"/></svg>'
const BACK = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="m15 5-7 7 7 7"/></svg>'
const ic = (n, size = 14) => (n === 'camera' || n === 'back' ? `<i class="fls-ic">${n === 'back' ? BACK : CAMERA}</i>` : `<i class="fls-ic" data-ic="${n}" data-size="${size}"></i>`)
const btn = (act, label, icon = '', cls = 'ghost', more = '') => `<button type="button" class="btn sm ${cls}" data-act="${esc(act)}"${more}>${icon ? ic(icon) : ''}<span>${esc(label)}</span></button>`
const ib = (act, icon, tip) => `<button type="button" class="fls-ib" data-act="${esc(act)}" aria-label="${esc(tip)}" data-tip="${esc(tip)}">${ic(icon, 16)}</button>`
const SPIN = '<i class="fls-spin" aria-hidden="true"></i>'
const epText = (label) => L(`第 ${label} 集`, `Ep ${label}`)
const roadText = (road, i) => road?.name || L(`线路 ${i + 1}`, `Line ${i + 1}`)
const dayText = (t) => { const d = new Date(t), now = new Date(), hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; return d.toDateString() === now.toDateString() ? L(`今天 ${hm}`, `today ${hm}`) : L(`${d.getMonth() + 1} 月 ${d.getDate()} 日`, d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })) }

/**
 * 按段画：每段的内容没变就不动它，焦点和滚动位置都留得住。段 = { k, html, cls?, sig?, live?, still? }。
 * 页面第一次画出来不动；之后哪一段新出现或内容变了，哪一段进场。still 的只换内容不动。
 */
function pane(root) {
  let page = null, parts = new Map()
  const clear = () => { for (const p of parts.values()) p.off?.(); parts = new Map(); root.replaceChildren() }
  return {
    draw(key, list) {
      const first = key !== page
      if (first) { clear(); page = key }
      const keep = new Set(list.map((s) => s.k))
      for (const [k, p] of parts) if (!keep.has(k)) { p.off?.(); p.el.remove(); parts.delete(k) }
      let prev = null
      for (const s of list) {
        let p = parts.get(s.k)
        if (!p) { p = { el: document.createElement('div'), sig: null }; parts.set(s.k, p) }
        if (prev ? prev.nextSibling !== p.el : root.firstChild !== p.el) prev ? prev.after(p.el) : root.prepend(p.el)
        prev = p.el
        if (p.el.className !== (s.cls || '')) p.el.className = s.cls || ''
        const sig = `${s.html}\n${s.sig ?? ''}`
        if (sig === p.sig) continue
        const had = p.el.contains(document.activeElement) ? document.activeElement.dataset.act : null
        p.off?.(); p.off = null; p.sig = sig; p.el.innerHTML = s.html
        if (!first && !s.still) { p.el.removeAttribute('data-motion'); void p.el.offsetWidth; p.el.setAttribute('data-motion', 'enter') }
        for (const i of p.el.querySelectorAll('[data-ic]')) { const svg = ctx.ui?.icon?.(i.dataset.ic, { size: Number(i.dataset.size) }); if (svg) i.replaceChildren(svg) }
        const offs = [...p.el.querySelectorAll('[data-tip]')].map((e) => ctx.ui?.attachTooltip?.(e, e.dataset.tip)).filter(Boolean).map((h) => () => h.dispose())
        const live = s.live?.(p.el); if (live) offs.push(live)
        p.off = () => offs.forEach((f) => f())
        if (had) p.el.querySelector(`[data-act="${CSS.escape(had)}"]`)?.focus({ preventScroll: true })
      }
    },
    dispose: clear,
  }
}
function listen(root, fn) {
  const on = (e) => { const b = e.target.closest('[data-act]'); if (!b || !root.contains(b) || b.disabled) return; const [k, ...x] = b.dataset.act.split(':'); fn(k, x.join(':'), b) }
  root.addEventListener('click', on); return () => root.removeEventListener('click', on)
}
const guard = (paint) => () => { try { paint() } catch (e) { console.error('[sources]', e) } }

// ── 详情页里的一块 ─────────────────────────────────────────────────────────
const row = (k, title, sub, act = '', tone = '') => ({ k, cls: 'fls-row', html: `<div class="fls-rt"><b>${esc(title)}</b><small${tone ? ` class="fls-${tone}"` : ''}>${esc(sub)}</small></div>${act}` })
const testSiteButton = (name) => btn(`test:${name}`, L('测试这个网站', 'Test this website'))
function rowOf(show, name, r) {
  const part = sourceRow(name, r)
  if (r && ['none', 'site', 'bad', 'err'].includes(r.phase)) {
    part.cls += ' fls-failed'
    part.html += testSiteButton(name)
  }
  return part
}
function sourceRow(name, r) {
  const k = `r:${name}`, first = r?.hits?.[0]
  if (!r || r.phase === 'busy') return row(k, name, L('正在搜…', 'Searching…'), SPIN)
  if (r.phase === 'hit') return row(k, name, [L(`《${first.title}》`, first.title), L(`${r.roads.length} 条线路`, `${r.roads.length} ${r.roads.length === 1 ? 'line' : 'lines'}`), L(`更新到第 ${core.latest(r.roads[0])} 集`, `up to ep ${core.latest(r.roads[0])}`)].join(' · '), `${r.hits.length > 1 ? btn(`hits:${name}`, L('别的结果', 'Others')) : ''}${btn(`use:${name}`, L('用这个', 'Use this'))}`)
  if (r.phase === 'hits') return row(k, name, r.hits.length > 1 ? L(`《${first.title}》等 ${r.hits.length} 个结果`, `${first.title} and ${r.hits.length - 1} more`) : L(`《${first.title}》`, first.title), btn(`hits:${name}`, L('看结果', 'See results')))
  if (r.phase === 'none') return row(k, name, L('没搜到这部番', 'Not found here'), btn(`word:${name}`, L('换个名字搜', 'Try another name'), 'search'))
  if (r.phase === 'site') return state.sites.get(r.host) === 'refused' ? row(k, name, L(`你没有允许访问 ${r.host}`, `You didn't allow ${r.host}`), btn('settings', L('去设置里改', 'Change in settings')), 'warn') : row(k, name, L(`还没有允许访问 ${r.host}`, `${r.host} has not been allowed yet`), btn(`allow:${name}`, L('允许…', 'Allow…')), 'warn')
  if (r.phase === 'bad') return row(k, name, errText(r.err), btn(`fix:${name}`, L('看看怎么办', 'What to do')), 'bad')
  const c = r.err.code
  if (c === 'check') return row(k, name, errText(r.err), btn(`check:${name}`, L('去验证', 'Do the check'), 'external-link', 'ghost', verifying ? ' disabled' : ''), 'warn')
  if (c === 'need-site') return row(k, name, errText(r.err), btn(`again:${name}`, L('再试一次', 'Try again')), 'warn')
  return ['stale', 'rule-slow'].includes(c) ? row(k, name, errText(r.err), btn(`fix:${name}`, L('看看怎么办', 'What to do')), 'bad') : row(k, name, errText(r.err), btn(`again:${name}`, L('再试一次', 'Try again')), 'bad')
}
function panelParts(show) {
  const doc = state.doc, run = state.runs.get(show.id), pick = doc?.picks[show.id], names = active().map(core.nameOf)
  const head = (right) => ({ k: 'head', cls: 'fls-hd', still: true, html: `<h3>${esc(L('片源', 'Sources'))}</h3><span class="fls-sp"></span>${right}${doc?.rules.length ? ib('rules', 'settings', L('管理规则', 'Manage rules')) : ''}` })
  const plain = (text, act = '') => ({ k: 'plain', cls: 'fls-row', html: `<div class="fls-rt"><small>${esc(text)}</small></div>${act}` })
  if (!state.ready) return [head(''), { k: 'plain', cls: 'fls-row', html: `<div class="fls-rt"><small>${esc(L('正在读规则…', 'Reading your rules…'))}</small></div>` }]
  if (state.blocked && !doc) return [head(''), plain(errText({ code: state.blocked }), btn('reload', L('再读一次', 'Read again')))]
  if (!ctx.sites) return [head(''), plain(L('这个版本的 Forsion 还不能搜片源，更新后再用。', "This version of Forsion can't search sources yet. Update it first."))]
  if (state.sitesErr) return [head(''), plain(errText({ code: 'sites-unreadable' }), btn('sites', L('再读一次', 'Read again')))]
  if (!doc.rules.length) return [head(''), plain(L('还没有规则。加一条，就能在这里搜这部番。', 'No rules yet. Add one to search for this show here.'), btn('add', L('添加规则', 'Add rules'), 'plus'))]
  if (pick && !run) {
    const n = show.next, gone = !names.includes(pick.rule), ep = epOf(show, n), pos = core.posOf(doc, show.id, n), wait = ep?.aired === false, label = ep?.label ?? n
    return [head(''), { k: 'pick', cls: 'fls-row', html: `${ic('globe', 18)}<div class="fls-rt"><b>${esc(pick.rule)}</b><small${gone ? ' class="fls-warn"' : ''}>${esc(gone ? errText({ code: 'rule-gone' }) : `${pick.count > 1 ? `${L(`线路 ${pick.road + 1}`, `Line ${pick.road + 1}`)} · ` : ''}${L(`更新到第 ${pick.latest} 集`, `up to ep ${pick.latest}`)}${pos && !wait ? ` · ${L(`上次放到 ${core.clock(pos.t)}`, `stopped at ${core.clock(pos.t)}`)}` : ''}`)}</small></div>${btn('search', L('换片源', 'Change source'))}${gone ? '' : wait ? btn(`play:${Math.max(1, n - 1)}`, L('重看上一集', 'Watch the last one again'), 'play') : btn(`play:${n}`, L(`播放第 ${label} 集`, `Play ep ${label}`), 'play', 'primary')}` }]
  }
  if (!names.length) return [head(''), plain(L('规则都停用了。', 'All rules are turned off.'), btn('rules', L('管理规则', 'Manage rules')))]
  if (!run) return [head(''), plain(L(`${names.length} 个网站可以搜`, `${names.length} ${names.length === 1 ? 'website' : 'websites'} to search`), btn('search', L('搜片源', 'Find sources'), 'search'))]
  const done = names.filter((n) => run.rows.has(n) && run.rows.get(n).phase !== 'busy').length
  return [head(`<small>${esc(done < names.length ? L(`搜了 ${done} / ${names.length}`, `${done} / ${names.length} searched`) : run.word ? L(`搜的是「${run.word}」`, `Searched "${run.word}"`) : L('只搜你加的网站', 'Only websites you added'))}</small>${pick ? btn('back', L('不换了', 'Keep current')) : ''}`), ...names.map((n) => rowOf(show, n, run.rows.get(n)))]
}
function panelAct(show, k, x, el) {
  const run = state.runs.get(show.id), r = run?.rows.get(x)
  ;({
    add: () => addDialog(show), rules: () => openRules(show), test: () => testDialog(x, show), reload: () => load(), sites: () => readSites(), settings: openSettings,
    search: () => search(show, run?.word), back: () => { run?.stop.abort(); state.runs.delete(show.id); publish() },
    play: () => play(show.id, Number(x)), use: () => busy(el, () => choose(show, x, r.hits[0])), hits: () => resultsDialog(show, x, r), word: () => wordDialog(show),
    allow: async () => { await allowRules([x]); if (run) searchOne(run, x) }, again: () => searchOne(run, x), fix: () => fixDialog(show, x, r),
    check: async () => { if (await passCheck(r.page)) searchOne(run, x) },
  })[k]?.()
}
/** 点了要等一下的按钮：转圈，不许连点。 */
async function busy(el, fn) { el.disabled = true; el.classList.add('fls-busy'); try { return await fn() } finally { if (el.isConnected) { el.disabled = false; el.classList.remove('fls-busy') } } }

const panel = document.createElement('div'); panel.className = 'fls fls-panel'
const panelPane = pane(panel)
let shown = null // 详情页上正开着的那部
let woke = false // 第一次真的用到时才去看规则仓库有没有更新，开着 Forsion 不用它就不联网
const wake = () => { if (!woke) { woke = true; boot.then(() => checkRepos({ auto: true })) } }
const paintPanel = guard(() => { shown = ask(); if (shown) wake(); if (shown) panelPane.draw(`s${shown.id}`, panelParts(shown)) })
listen(panel, (k, x, el) => { if (shown) panelAct(shown, k, x, el) })

// ── 对话框 ─────────────────────────────────────────────────────────────────
const dialogs = new Set()
/** draw 返回要画的 HTML 之外还能改按钮。关掉时一起收尾。 */
function dialog(o) {
  const d = ctx.ui.openDialog({ width: 'md', ...o, mount: (el) => { el.classList.add('fls-dlg'); return o.mount?.(el, () => d) }, onClose: () => { dialogs.delete(d); o.onClose?.() } })
  dialogs.add(d); return d
}
const cancel = () => ({ label: L('取消', 'Cancel') })
const icons = (el) => { for (const i of el.querySelectorAll('[data-ic]')) { const svg = ctx.ui?.icon?.(i.dataset.ic, { size: Number(i.dataset.size) }); if (svg) i.replaceChildren(svg) } }

/** 添加规则。规则内容、文件和网址都认；全程不联网，直到用户按「下一步」。 */
function addDialog(show) {
  if (!ctx.sites) return toast(L('这个版本的 Forsion 还不能搜片源，更新后再用。', "This version of Forsion can't search sources yet. Update it first."), { level: 'warning', key: 'rules' })
  let got = { rules: [], bad: [], links: [] }, area, note
  const next = { label: L('下一步', 'Next'), primary: true, disabled: true, run: () => go() }
  const read = () => {
    got = core.readRules(area.value)
    const n = got.rules.length, sites = new Set(got.rules.flatMap((x) => core.hostsOf(x.rule))).size, bad = got.bad[0], old = got.rules.filter((x) => itemOf(x.rule.name)).length
    note.className = `fls-note${!n && !got.links.length && bad ? ' fls-bad' : ''}`
    note.textContent = !area.value.trim() ? '' : [n ? L(`认出 ${n} 条规则，涉及 ${sites} 个网站${old ? `，其中 ${old} 条会换掉同名的` : ''}`, `${n} ${n === 1 ? 'rule' : 'rules'} for ${sites} ${sites === 1 ? 'website' : 'websites'}${old ? `, ${old} replacing one with the same name` : ''}`) : '', got.links.length ? L('一个网址，下一步去看里面有哪些规则', 'An address. Next, see which rules it has') : '', bad ? `${bad.name ? L(`「${bad.name}」：`, `"${bad.name}": `) : ''}${errText(bad)}${got.bad.length > 1 ? L(`（另有 ${got.bad.length - 1} 条）`, ` (and ${got.bad.length - 1} more)`) : ''}` : ''].filter(Boolean).join(L('；', '; '))
    next.disabled = !n && !got.links.length; d.update({ actions: [cancel(), next] })
  }
  const go = async () => {
    if (!got.rules.length) { d.close(); repoDialog(show, got.links[0]); return }
    const names = got.rules.map((x) => x.rule.name)
    if (!(await edit(core.putRules(got.rules.map((x) => ({ raw: x.raw })), Date.now())))) return false
    d.close(); await afterAdd(show, names)
  }
  const d = dialog({
    title: L('添加规则', 'Add rules'), body: L('粘贴规则内容或链接，一次可以放多条。也认 Kazumi 的规则格式。', 'Paste rules or a link. You can add several at once, including rules in the Kazumi format.'),
    mount(el) {
      el.innerHTML = `<textarea class="fls-in" rows="9" spellcheck="false" autocomplete="off" aria-label="${esc(L('规则内容或链接', 'Rules or a link'))}"></textarea><p class="fls-note" role="status"></p><div class="fls-line">${btn('file', L('从文件导入', 'Import a file'), 'file-text')}${btn('repo', L('订阅规则仓库', 'Subscribe to a repository'), 'link')}<input type="file" accept=".json,.txt,application/json,text/plain" multiple hidden></div><p class="fls-tip">${esc(L('规则指向别人的网站，上面的视频可能没有授权，能不能看请你自己判断。规则只写「在页面哪里找」，不能带程序。', 'Rules point to websites run by others. Their videos may not be authorized, so decide for yourself whether to watch. A rule only says where to look on a page. It can’t contain code.'))}</p>`
      icons(el); area = el.querySelector('textarea'); note = el.querySelector('.fls-note'); const file = el.querySelector('input')
      area.addEventListener('input', read)
      file.addEventListener('change', async () => { const list = [...file.files], fit = list.filter((f) => f.size < 2e6).slice(0, 50); let texts; try { texts = await Promise.all(fit.map((f) => f.text())) } catch { file.value = ''; toast(L('这个文件读不出来。', "This file can't be read."), { level: 'error', key: 'rules' }); return } if (fit.length < list.length) toast(L(`有 ${list.length - fit.length} 个文件没读：一次最多 50 个，每个不超过 2 MB。`, `${list.length - fit.length} not read. Up to 50 files at a time, 2 MB each.`), { level: 'warning', key: 'rules' }); const all = texts.flatMap((t) => { try { const j = JSON.parse(t); return Array.isArray(j) ? j : [j] } catch { return [t] } }); area.value = all.every(core.isObj) ? JSON.stringify(all, null, 2) : texts.join('\n'); file.value = ''; read() })
      const un = listen(el, (k) => { if (k === 'file') file.click(); else { d.close(); repoDialog(show, got.links[0]) } })
      setTimeout(() => area.focus(), 60); return un
    },
    actions: [cancel(), next],
  })
}
async function afterAdd(show, names) {
  toast(L(`加了 ${names.length} 条规则`, `Added ${names.length} ${names.length === 1 ? 'rule' : 'rules'}`), { key: 'rules' })
  await allowRules(names)
  if (show) search(show)
}
/** 从一个网址里挑规则。 */
function repoDialog(show, preset = '') {
  let url = preset, index = null, box, note, step = 'url'
  const picked = new Set(), stop = new AbortController()
  const buttons = () => [cancel(), step === 'url' ? { label: L('看看有什么', 'See what it has'), primary: true, run: () => { open(); return false } } : { label: L(`加入 ${picked.size} 条`, `Add ${picked.size}`), primary: true, disabled: !picked.size, run: () => add() }]
  const tell = (text, bad) => { note.textContent = text; note.className = `fls-note${bad ? ' fls-bad' : ''}` }
  async function open() {
    const raw = box.querySelector('input')?.value.trim() || url; url = core.repoUrl(raw)
    const host = core.hostOf(url); if (!host) return tell(L('要一个完整的网址，以 https:// 开头。', 'Enter a full address starting with https://.'), true)
    tell(L('正在读…', 'Reading…'))
    if (!(await allow([{ host, reason: L('读取和更新规则', 'Read and update rules') }]))) return tell(L(`没有允许访问 ${host}，读不了。`, `${host} was not allowed, so it can't be read.`), true)
    try { index = await getIndex(url) } catch (e) { if (!stop.signal.aborted) tell(errText(e), true); return }
    if (stop.signal.aborted) return
    if (index.length === 1) picked.add(index[0].name)
    step = 'pick'; draw(); d.update({ title: L('挑要用的规则', 'Choose rules'), body: L(`这里有 ${index.length} 条规则。勾上要用的，以后每天自动检查一次更新。`, `${index.length} ${index.length === 1 ? 'rule is' : 'rules are'} available. Tick the ones you want. Updates are checked once a day.`), actions: buttons() })
  }
  async function add() {
    tell(L('正在取规则…', 'Getting the rules…'))
    const ok = [], bad = []
    for (const x of index.filter((x) => picked.has(x.name))) { try { const raw = await getRule(x); core.rule(raw); ok.push({ raw, from: url }) } catch (e) { bad.push({ name: x.name, err: e }) } }
    if (stop.signal.aborted) return
    if (bad.length) toast(`${L(`「${bad[0].name}」：`, `"${bad[0].name}": `)}${errText(bad[0].err)}${bad.length > 1 ? L(`另有 ${bad.length - 1} 条也没加上。`, ` ${bad.length - 1} more were not added.`) : ''}`, { level: 'warning', key: 'repo' })
    if (!ok.length) { tell(L('一条都没加上。', 'None were added.'), true); return false }
    if (!(await edit((doc) => core.putRepo(url, { at: Date.now() })(core.putRules(ok, Date.now())(doc))))) return false
    d.close(); await afterAdd(show, ok.map((x) => core.line(x.raw.name)))
  }
  function draw(q = '') {
    if (step === 'url') { box.innerHTML = `<input class="fls-in" type="url" spellcheck="false" autocomplete="off" placeholder="https://" aria-label="${esc(L('规则仓库的网址', 'Repository address'))}">`; const i = box.querySelector('input'); i.value = url; i.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); e.stopPropagation(); open() } }); setTimeout(() => i.focus(), 60); return }
    tell('')
    const show = (list) => list.map((x) => { const had = itemOf(x.name); return `<label class="fls-ck"><input type="checkbox" value="${esc(x.name)}"${picked.has(x.name) ? ' checked' : ''}><span>${esc(x.name)}</span><small>${esc([x.version, had ? L('已经有了', 'already added') : ''].filter(Boolean).join(' · '))}</small></label>` }).join('') || `<p class="fls-tip">${esc(L('没有这个名字的规则。', 'No rule with this name.'))}</p>`
    box.innerHTML = `${index.length > 8 ? `<input class="fls-in" type="search" placeholder="${esc(L('按名字找', 'Find by name'))}" aria-label="${esc(L('按名字找', 'Find by name'))}">` : ''}<div class="fls-list" data-motion="list"></div>`
    const list = box.querySelector('.fls-list'), fill = (v) => { list.innerHTML = show(index.filter((x) => core.norm(x.name).includes(core.norm(v)))) }
    fill(q); box.querySelector('input[type=search]')?.addEventListener('input', (e) => { list.removeAttribute('data-motion'); fill(e.target.value) })
    list.addEventListener('change', (e) => { e.target.checked ? picked.add(e.target.value) : picked.delete(e.target.value); d.update({ actions: buttons() }) })
  }
  const d = dialog({
    title: L('订阅规则仓库', 'Subscribe to a repository'), body: L('填规则仓库的网址。GitHub 仓库的首页地址也行。', "Enter the repository's address. A GitHub repository page works too."),
    mount(el) { el.innerHTML = '<div class="fls-box"></div><p class="fls-note" role="status"></p>'; box = el.firstChild; note = el.lastChild; draw(); if (preset) setTimeout(open, 80) }, onClose: () => stop.abort(), actions: buttons(),
  })
}
function resultsDialog(show, name, r) {
  const d = dialog({
    title: L(`「${name}」搜到的`, `Results from "${name}"`), body: L('选和这部番对得上的那个。', 'Choose the one that matches this show.'),
    mount(el) {
      el.innerHTML = `<div class="fls-list" data-motion="list">${r.hits.map((h, i) => `<button type="button" class="fls-hit" data-act="take:${i}"><span>${esc(h.title)}</span>${h.score === 3 ? `<small>${esc(L('名字一样', 'Same title'))}</small>` : ''}</button>`).join('')}</div>`
      return listen(el, (k, x, b) => busy(b, async () => { if (await choose(show, name, r.hits[Number(x)])) d.close() }))
    },
    actions: [{ label: L('换个名字搜', 'Try another name'), run: () => { setTimeout(() => wordDialog(show), 0) } }, { label: L('关闭', 'Close'), primary: true }],
  })
}
function wordDialog(show) {
  let input
  const go = () => { const v = core.line(input.value); if (!v) return false; search(show, v) }
  const d = dialog({
    title: L('换个名字搜', 'Search by another name'), body: L('有的网站用别的译名。每个网站都会用这个名字重新搜。', 'Some websites use another translation. Every website is searched again with this name.'), width: 'sm',
    mount(el) { el.innerHTML = `<input class="fls-in" autocomplete="off" aria-label="${esc(L('番名', 'Title'))}">`; input = el.firstChild; input.value = state.runs.get(show.id)?.word || show.title; input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); e.stopPropagation(); if (go() !== false) d.close() } }); setTimeout(() => { input.focus(); input.select() }, 60) },
    actions: [cancel(), { label: L('搜', 'Search'), primary: true, run: go }],
  })
}
/** 规则对不上了：有新的就换，没有就停用，或者先去网站看看。 */
async function fixDialog(show, name, r) {
  const it = itemOf(name); if (!it) return
  const url = r?.page || ruleOf(it).rule?.base, has = it.from && state.doc.repos.some((x) => x.url === it.from), mine = core.line(it.raw.version)
  const d = dialog({
    title: L(`「${name}」现在用不了`, `"${name}" doesn't work right now`), width: 'sm', body: `${errText(r?.err || core.fail('stale'))}${L('你的进度和笔记不受影响。', ' Your progress and notes are not affected.')}`,
    mount(el) { el.innerHTML = `<p class="fls-tip">${esc(has ? L(`你现在用的是 ${mine || '未写版本'}，规则仓库里也许有更新的。`, `You have version ${mine || '(none given)'}. The repository may have a newer one.`) : L('这条规则不是从仓库来的。找到新的之后，用「添加规则」粘进来，同名的会换掉。', "This rule didn't come from a repository. When you find a newer one, paste it under Add rules and it replaces this one."))}</p>` },
    actions: [{ label: L('先停用', 'Turn it off'), run: () => { edit(core.editRule(name, { on: false })) } }, ...(url ? [{ label: L('在浏览器打开', 'Open in browser'), run: () => openOut(url) }] : []), has ? { label: L('更新规则', 'Update rule'), primary: true, run: async () => { const v = mine; await checkRepos(); const now = itemOf(name); if (show && now && core.line(now.raw.version) !== v) { await allowRules([name]); const run = state.runs.get(show.id); if (run) searchOne(run, name) } } } : { label: L('好', 'OK'), primary: true }],
  })
  return d
}

// ── 测试窗口 ───────────────────────────────────────────────────────────────
const stepNames = () => [L('打开网站', 'Open website'), L('搜到番', 'Find show'), L('读出选集', 'Read episodes'), L('在播放页找到视频', 'Find video on page'), L('视频能播放', 'Play video')]
function stepName(step, i, withStatus = true) {
  const name = stepNames()[i]
  if (step.direct) return name + ' · ' + L('规则直接给了视频地址', 'The rule provided a direct video URL')
  return withStatus && i === 0 && Number.isInteger(step.status) ? name + ' · HTTP ' + step.status : name
}
const stepState = (step) => ({ stopped: L('已停止', 'Stopped'), running: L('进行中', 'Running'), pass: L('通过', 'Passed'), fail: L('失败', 'Failed'), skip: L('没试到', 'Not tested') })[step.state]
const elapsed = (step) => {
  const ms = step.state === 'running' ? Date.now() - step.started : step.ms
  return ms == null ? '—' : ms < 1000 ? L(`${ms} 毫秒`, `${ms} ms`) : L(`${(ms / 1000).toFixed(1)} 秒`, `${(ms / 1000).toFixed(1)} s`)
}
function testReason(step) {
  const reason = errText(step)
  if (step.code === 'not-found') return reason
  if (step.code === 'expired') return L('视频地址过期了。再测一次。', 'The video address expired. Test again.')
  const hint = {
    check: L('验证完关掉窗口，会接着测。', 'Close the verification window to resume.'),
    stale: L('更新规则再测。', 'Update the rule and try again.'),
    'no-video': L('检查规则，或换个网站。', 'Check the rule or try another website.'),
    unsupported: L('换个网站试试。', 'Try a different website.'),
    'need-site': L('去设置里改许可。', 'Check permissions in settings.'),
    'video-denied': L('去设置里改许可。', 'Check permissions in settings.'),
    'no-player': L('请更新 Forsion。', 'Update Forsion.'),
  }[step.code] || L('稍后再测，或换个网站。', 'Try again later or use another website.')
  return [reason, hint].join(L('', ' '))
}
function testSummary(test) {
  if (!test.step) return L('能播', 'Playable')
  if (test.code === 'not-found') return L('第 2 步没找到这部番', 'Step 2 · Show not found')
  return L(`第 ${test.step} 步失败`, `Step ${test.step} failed`)
}
function lastTest(it) {
  const status = state.status.get(core.nameOf(it)), test = status?.test
  return test && test.at >= (status.at || 0) && status.identity === ruleIdentity(it) ? `${testSummary(test)} · ${dayText(test.at)}` : ''
}
// 报告只取主机名和固定格式的代号。规则名、番名和报错原文都可能带完整网址。
function testText(rows) {
  const lines = [`Filifili ${L('片源', 'Sources')} ${APP.version}`]
  const code = (v) => typeof v === 'string' && /^[a-z0-9_-]{1,64}$/i.test(v) ? v : '—'
  for (const [index, row] of rows.entries()) {
    lines.push('', `#${index + 1} ${core.hostOf(row.rule?.base) || '—'}`)
    row.steps.forEach((step, i) => {
      const host = step.host && core.hostOf('https://' + step.host)
      lines.push([`${i + 1}. ${stepName(step, i, false)}`, stepState(step), elapsed(step), host,
        `${L('错误码', 'Error')} ${code(step.code)}`, `Forsion ${code(step.hostCode)}`, `HTTP ${Number.isInteger(step.status) ? step.status : '—'}`].filter(Boolean).join(' · '))
    })
  }
  return lines.join('\n')
}
function recentShow() {
  const last = readLs('last')?.show
  return ask() || state.play?.info || (last && (ask(last) || state.doc?.picks[last]))
}
function testDialog(name, show) {
  const items = name ? [itemOf(name)].filter(Boolean) : active()
  if (!items.length) return toast(errText({ code: 'rule-gone' }), { level: 'warning' })
  const titles = titlesOf(show || recentShow())
  let batch, timer, un, syncCheck, revision = 0
  const cleanup = () => { batch?.cancel(); clearInterval(timer); un?.(); subs.delete(syncCheck) }
  dialog({
    title: L('连接测试', 'Connection test'), actions: [{ label: L('关闭', 'Close') }],
    mount(el) {
      el.innerHTML = `<label>${esc(L('番名', 'Show title'))}<input class="fls-in" type="text" placeholder="${esc(L('填一个番名', 'Enter a show title'))}"></label>
        <div class="fls-line">${btn('start', L('开始测试', 'Start test'), 'play', 'primary')}${btn('stop', L('停止', 'Stop'), '', 'ghost', ' hidden')}${btn('copy', L('复制结果', 'Copy results'), 'copy', 'ghost', ' disabled')}<small role="status"></small></div>
        <div class="fls-preview" hidden></div><div class="fls-tests"></div>`
      icons(el)
      const input = el.querySelector('input'), list = el.querySelector('.fls-tests'), preview = el.querySelector('.fls-preview')
      const button = (act) => el.querySelector(`[data-act="${act}"]`), note = el.querySelector('[role=status]')
      const copyLabel = button('copy').querySelector('span')
      input.value = titles[0] || ''
      const mount = (opts) => {
        preview.hidden = false
        try {
          const handle = ctx.ui.mountVideoPlayer(preview, opts)
          return { dispose() { handle.dispose(); preview.hidden = true } }
        } catch (e) { preview.hidden = true; throw e }
      }
      const paint = (row) => {
        const busy = batch.busy()
        button('start').hidden = busy; button('stop').hidden = !busy
        button('copy').disabled = false
        revision++; copyLabel.textContent = L('复制结果', 'Copy results')
        const i = row.index, block = list.children[i]
        const step = row.steps[row.next], failed = step?.state === 'fail'
        const result = step?.state === 'stopped' ? stepState(step) : failed || row.next === 5
          ? testSummary({ step: failed ? row.next + 1 : 0, code: row.steps[row.next]?.code }) : ''
        const steps = row.steps.map((s, j) => `<div class="fls-step" data-step="${j + 1}" data-state="${s.state}"><span>${j + 1}. ${esc(stepName(s, j))}</span><span>${esc(stepState(s))}</span><small>${esc(elapsed(s))}</small></div>`).join('')
        block.innerHTML = `<div class="fls-line"><b>${esc(row.name)}</b><small>${esc(result)}</small></div>${steps}
          ${failed ? `<p>${esc(testReason(row.steps[row.next]))}</p>` : ''}
          ${row.check ? btn(`verify:${i}`, row.verifying ? L('等你验证', 'Waiting for you') : L('去验证', 'Verify'), 'external-link', 'ghost', verifying || batch.rows.some((r) => r.verifying) ? ' disabled' : '') : ''}`
        icons(block)
        if (result && !block.dataset.finished) block.dataset.motion = 'enter'
        block.dataset.finished = result
      }
      let wasVerifying = verifying
      syncCheck = () => {
        if (wasVerifying === verifying) return
        wasVerifying = verifying
        for (const row of batch?.rows || []) if (row.check) paint(row)
      }
      subs.add(syncCheck)
      function start() {
        const word = input.value.trim()
        if (!word) { input.focus(); note.textContent = L('先填一个番名。', 'Enter a show title first.'); return }
        batch?.cancel()
        note.textContent = L(`测的是《${word}》`, `Testing “${word}”`)
        list.replaceChildren(...items.map((_, i) => {
          const block = document.createElement('div')
          block.dataset.index = String(i)
          return block
        }))
        batch = connectionTests(items, word === titles[0] ? titles : [word], mount, paint)
        batch.rows.forEach(paint)
        batch.start()
      }
      un = listen(el, async (k, x) => {
        if (k === 'start') start()
        if (k === 'stop') { batch.cancel(); batch.rows.forEach(paint) }
        if (k === 'verify') batch.verify(batch.rows[Number(x)])
        if (k === 'copy') {
          const copied = revision
          try {
            await navigator.clipboard.writeText(testText(batch.rows))
            if (copied === revision) copyLabel.textContent = L('已复制', 'Copied')
          } catch { if (copied === revision) copyLabel.textContent = L('复制失败，重试', 'Copy failed. Retry') }
        }
      })
      input.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' || e.isComposing) return
        e.preventDefault(); e.stopPropagation()
        if (!batch?.busy()) start()
      })
      timer = setInterval(() => {
        if (!batch?.busy()) return
        for (const el of list.querySelectorAll('[data-state="running"]')) {
          const step = batch.rows[Number(el.parentElement.dataset.index)].steps[Number(el.dataset.step) - 1]
          el.lastChild.textContent = elapsed(step)
        }
      }, 500)
      if (input.value) start(); else queueMicrotask(() => input.focus())
      return cleanup
    },
  })
}

// ── 规则页 ─────────────────────────────────────────────────────────────────
let rulesFrom = null
function openRules(show) {
  rulesFrom = show
  ctx.openView('rules'); publish()
}
function backButton(info) {
  const name = nameIn(info) || 'Filifili'
  return btn('return', name, 'back', 'ghost', ` aria-label="${esc(L(`返回${name}`, `Back to ${name}`))}"`)
}
function returnToShow(view, id) {
  if (view === 'player') {
    keepPos({ force: true })
    job?.stop.abort(); job = null
    state.play = null; publish()
  }
  say('open', { show: id ?? null, returning: true })
  ctx.closeView?.(view)
}
function ruleState(it) {
  if (it.on === false) return [L('停用', 'Off'), '']
  const { rule, err } = ruleOf(it)
  if (err) return [err.code === 'too-new' ? L('要新版本的片源拓展', 'Needs a newer version') : L('看不懂', "Can't be read"), 'bad']
  if (state.sitesErr) return ['', '']
  const host = missing(rule)
  if (host) return state.sites.get(host) === 'refused' ? [L('没有允许', 'Not allowed'), 'warn'] : [L('还没允许', 'Not allowed yet'), 'warn']
  const status = state.status.get(rule.name), s = status?.s
  if (lastTest(it)) return ['', '']
  return s === 'check' ? [L('要验证', 'Wants a check'), 'warn'] : ['stale', 'rule-slow'].includes(s) ? [L('失效', "Doesn't match"), 'bad'] : ['offline', 'timeout', 'http'].includes(s) ? [L('上次没连上', 'Unreachable last time'), 'warn'] : s === 'ok' ? [L('能用', 'Works'), ''] : [L('还没用过', 'Not used yet'), '']
}
function rulesParts() {
  const doc = state.doc, top = { k: 'top', cls: 'fls-top', still: true, html: `<div class="fls-rt"><h2>${esc(L('片源规则', 'Source rules'))}</h2><small>${esc(L('搜片源时按这里的顺序。规则只写「在页面哪里找」，不能带程序。', 'Websites are searched in this order. A rule only says where to look on a page. It can’t contain code.'))}</small></div>${active().length && ctx.sites ? btn('testAll', L('全部测试', 'Test all'), 'activity') : ''}${doc?.repos.length ? btn('check', state.checking ? L('正在检查…', 'Checking…') : L('检查更新', 'Check for updates'), 'refresh', 'ghost', state.checking ? ' disabled' : '') : ''}${doc && !state.blocked ? btn('add', L('添加规则', 'Add rules'), 'plus', 'primary') : ''}` }
  if (!state.ready) return [top]
  const bar = state.blocked ? [{ k: 'bar', cls: 'fls-card', html: `<div class="fls-row"><div class="fls-rt"><small>${esc(errText({ code: state.blocked }))}</small></div>${state.blocked === 'restart' ? '' : btn('reload', L('再读一次', 'Read again'))}</div>` }] : []
  if (!ctx.sites) bar.push({ k: 'old', cls: 'fls-card', html: `<div class="fls-row"><div class="fls-rt"><small>${esc(L('这个版本的 Forsion 还不能搜片源，更新后再用。', "This version of Forsion can't search sources yet. Update it first."))}</small></div></div>` })
  else if (state.sitesErr) bar.push({ k: 'sites', cls: 'fls-card', html: `<div class="fls-row"><div class="fls-rt"><small>${esc(errText({ code: 'sites-unreadable' }))}</small></div>${btn('sites', L('再读一次', 'Read again'))}</div>` })
  if (!doc) return [top, ...bar]
  if (!doc.rules.length && !doc.repos.length) return [top, ...bar, { k: 'empty', cls: 'fls-empty', html: '<div></div>', sig: L(1, 2), live: (el) => { const h = ctx.ui.mountEmptyState(el.firstChild, { icon: 'globe', title: L('还没有规则', 'No rules yet'), line: L('规则告诉片源拓展去哪个网站、在页面哪里找番剧。这里不附带任何规则。', 'A rule says which website to search and where to look on its pages. None are included.'), action: { label: L('添加规则', 'Add rules'), run: () => addDialog(null) } }); return () => h.dispose() } }]
  const rows = doc.rules.map((it, i) => { const name = core.nameOf(it), [text, tone] = ruleState(it), host = core.hostOf(String(it.raw.baseURL).replace(/^http:/, 'https:')); return { k: `r:${name}`, cls: `fls-row fls-card${i ? '' : ' fls-first'}${i === doc.rules.length - 1 ? ' fls-last' : ''}${it.on === false ? ' fls-off' : ''}`, html: `<div class="fls-rt"><b>${esc(name)}</b><small>${esc([host, core.line(it.raw.version) ? L(`规则 ${core.line(it.raw.version)}`, `rule ${core.line(it.raw.version)}`) : '', lastTest(it)].filter(Boolean).join(' · '))}</small></div><small${tone ? ` class="fls-${tone}"` : ''}>${esc(text)}</small>${ctx.sites ? btn(`test:${name}`, L('测试', 'Test')) : ''}${ib(`menu:${name}`, 'more', L('更多', 'More'))}` } })
  const repos = doc.repos.flatMap((x, i) => { const n = doc.rules.filter((r) => r.from === x.url).length, on = x.on !== false; return [{ k: `p:${x.url}`, cls: `fls-row fls-card${i ? '' : ' fls-first'}${i === doc.repos.length - 1 ? ' fls-last' : ''}`, still: true, html: `<div class="fls-rt"><b>${esc(x.url)}</b><small>${esc([on ? L('每天自动检查一次', 'Checked once a day') : L('不自动检查', 'Not checked'), x.at ? L(`${dayText(x.at)} 查过`, `last ${dayText(x.at)}`) : '', L(`${n} 条规则来自这里`, `${n} ${n === 1 ? 'rule' : 'rules'} from here`)].filter(Boolean).join(' · '))}</small></div><button type="button" class="fls-sw" role="switch" aria-checked="${on}" aria-label="${esc(L('每天自动检查', 'Check once a day'))}" data-act="repo:${esc(x.url)}"><i></i></button>${ib(`repomenu:${x.url}`, 'more', L('更多', 'More'))}` }] })
  return [top, ...bar, ...rows, ...(repos.length ? [{ k: 'h2', cls: 'fls-h', still: true, html: `<h3>${esc(L('规则仓库', 'Rule repositories'))}</h3>` }, ...repos] : [])]
}
function rulesAct(k, x, el) {
  const doc = state.doc
  if (k === 'return') return returnToShow('rules', rulesFrom?.id)
  if (k === 'test' || k === 'testAll') return testDialog(k === 'test' ? x : null, rulesFrom)
  if (k === 'add') return addDialog(null)
  if (k === 'reload') return load()
  if (k === 'sites') return readSites()
  if (k === 'check') return checkRepos()
  if (k === 'repo') return edit(core.touchRepo(x, { on: !(doc.repos.find((r) => r.url === x)?.on !== false) }))
  if (k === 'repomenu') return ctx.ui.contextMenu({ anchor: el, align: 'end' }, [{ label: L('再加几条', 'Add more from here'), icon: 'plus', run: () => repoDialog(null, x) }, { separator: true }, { label: L('取消订阅', 'Unsubscribe'), icon: 'trash', danger: true, run: () => edit(core.dropRepo(x)) }])
  if (k !== 'menu') return
  const it = itemOf(x), i = doc.rules.indexOf(it), { rule } = ruleOf(it), host = rule && missing(rule), st = rule && state.status.get(x)?.s
  ctx.ui.contextMenu({ anchor: el, align: 'end' }, [
    ...(host ? [{ label: state.sites.get(host) === 'refused' ? L('去设置里改许可', 'Change permission in settings') : L('允许访问…', 'Allow access…'), icon: 'shield', run: () => (state.sites.get(host) === 'refused' ? openSettings() : allowRules([x])) }] : []),
    ...(!host && st === 'check' ? [{ label: L('去验证', 'Do the check'), icon: 'external-link', disabled: verifying, run: async () => { if (await passCheck(rule.base)) { note(x, null, it); publish() } } }] : []),
    ...(rule ? [{ label: L('在浏览器打开网站', 'Open website in browser'), icon: 'external-link', run: () => openOut(rule.base) }] : []),
    { label: L('上移', 'Move up'), disabled: i === 0, run: () => edit(core.moveRule(x, i - 1)) }, { label: L('下移', 'Move down'), disabled: i === doc.rules.length - 1, run: () => edit(core.moveRule(x, i + 1)) },
    { label: it.on === false ? L('启用', 'Turn on') : L('停用', 'Turn off'), run: () => edit(core.editRule(x, { on: it.on === false })) },
    { separator: true }, { label: L('删除规则', 'Delete rule'), icon: 'trash', danger: true, run: () => removeRule(x) },
  ])
}
async function removeRule(name) {
  const it = itemOf(name), { rule } = ruleOf(it), used = Object.values(state.doc.picks).filter((p) => p.rule === name).length
  if (!(await ctx.ui.confirm({ title: L(`删除规则「${name}」？`, `Delete the rule "${name}"?`), body: used ? L(`有 ${used} 部番正在用它，删掉后要重新选片源。看番进度不受影响。`, `${used} ${used === 1 ? 'show uses' : 'shows use'} it and will need another source. Your watch progress is not affected.`) : L('看番进度不受影响。', 'Your watch progress is not affected.'), ok: L('删除', 'Delete'), danger: true }))) return
  if (!(await edit(core.dropRule(name)))) return
  // 别的规则、仓库都用不着的网站，许可一起退掉。
  const left = new Set([...state.doc.rules.flatMap((x) => { const r = ruleOf(x).rule; return r ? core.hostsOf(r) : [] }), ...state.doc.repos.map((x) => core.hostOf(x.url))]), gone = rule ? core.hostsOf(rule).filter((h) => !left.has(h) && can(h)) : []
  if (gone.length) await ctx.sites.forget(gone).catch(() => {})
  toast(L(`删除了「${name}」`, `Deleted "${name}"`), { key: 'rules' })
}

// ── 播放页 ─────────────────────────────────────────────────────────────────
function coverParts(p) {
  if (p.phase === 'error') {
    const c = p.err.code, web = p.page && btn('web', L('在浏览器打开', 'Open in browser'), 'external-link')
    const rule = p.rule || state.doc?.picks[p.show]?.rule
    const first = c === 'check' ? btn('pass', L('去验证', 'Do the check'), 'external-link', 'primary', verifying ? ' disabled' : '') : c === 'need-site' ? (state.sites.get(p.err.host) === 'refused' ? btn('settings', L('去设置里改', 'Change in settings'), '', 'primary') : btn('again', L('允许…', 'Allow…'), '', 'primary')) : ['no-pick', 'rule-gone'].includes(c) ? btn('detail', L('去选片源', 'Choose a source'), '', 'primary') : ['too-new', 'no-player'].includes(c) ? '' : btn('again', L('再试一次', 'Try again'), 'refresh', 'primary')
    return [{ k: 'err', cls: 'fls-msg', html: `<b>${esc(c === 'need-site' && p.err.video ? L(`没有允许从 ${p.err.host} 取视频。`, `Loading video from ${p.err.host} was not allowed.`) : errText(p.err))}</b><small>${esc(c === 'no-episode' ? L('可以换一条线路，或过一会儿再来。', 'Try another line, or come back later.') : ['no-video', 'unsupported', 'network', 'timeout', 'expired'].includes(c) ? L('可以换一条线路，或在浏览器里看。', 'Try another line, or watch it in the browser.') : '')}</small><div class="fls-line">${web || ''}${first}${rule && itemOf(rule) ? testSiteButton(rule) : ''}</div>` }]
  }
  if (p.phase === 'asking') return [{ k: 'wait', cls: 'fls-msg', html: `<b>${esc(L('视频放在另一个网址', 'The video is at another address'))}</b><small>${esc(L(`在弹出的窗口里选要不要允许 ${p.host}`, `Choose in the window whether to allow ${p.host}`))}</small>` }]
  if (p.phase === 'finding') return [{ k: 'wait', cls: 'fls-msg', html: `${SPIN}<small>${esc(p.step === 'page' ? L('正在打开片源…', 'Opening the source…') : L('正在找视频地址…', 'Finding the video…'))}</small>` }]
  return []
}
const canCapture = (p) => !!p.frame && typeof p.handle?.capture === 'function'
async function capture(j, p, button) {
  const handle = p.handle, focused = document.activeElement === button
  if (captureBusy || !current(j) || !canCapture(p)) return
  captureBusy = true; publish()
  try {
    const { position, bytes, mime, width, height } = await handle.capture({ maxWidth: 1280 })
    if (!current(j) || p.handle !== handle) return
    const d = say('shot', { show: p.show, episode: p.n, seconds: position, image: { bytes, mime, width, height } })
    if (!d.done?.then) throw core.fail('no-receiver')
    await d.done
  } catch {
    if (!off.signal.aborted) toast(L('截图没有存上，请再试一次。', 'Could not save the screenshot. Try again.'), { level: 'warning', key: 'shot' })
  } finally {
    captureBusy = false
    if (!off.signal.aborted) publish()
    if (focused && current(j) && document.activeElement === document.body) queueMicrotask(() => {
      if (p.handle === handle && document.activeElement === document.body) p.video?.closest('.fls-main')?.querySelector('[data-act="shot"]')?.focus({ preventScroll: true })
    })
  }
}
function underParts(p) {
  const e = epOf(p.info, p.n), done = p.told || (p.info.watched || 0) >= p.n
  const shot = typeof p.handle?.capture === 'function' ? btn('shot', captureBusy ? L('正在截图…', 'Taking screenshot…') : L('截图记一笔', 'Capture a note'), 'camera', 'ghost', captureBusy || !canCapture(p) ? ' disabled' : '') : ''
  return [{ k: 'under', still: true, cls: 'fls-under', html: `<div class="fls-rt"><b>${esc(nameIn(p.info))}　${esc(epText(e?.label ?? p.n))}</b><small>${esc([e?.title, p.rule, p.road !== null && p.roads?.length > 1 ? roadText(p.roads[p.road], p.road) : ''].filter(Boolean).join(' · '))}</small></div>${p.page && p.phase !== 'error' ? ib('web', 'external-link', L('在浏览器打开', 'Open in browser')) : ''}${shot}${done ? `<small class="fls-done">${ic('check')}${esc(L('看过了', 'Watched'))}</small>` : btn('done', L('看完了', 'Watched it'), 'check')}` }]
}
function sideParts(p) {
  const roads = p.roads || [], road = p.road ?? 0, eps = (p.info.episodes || []).filter((e) => e.aired !== false || e.n === p.n), all = eps.length ? [...eps].reverse() : (roads[road]?.eps || []).map((e, i) => ({ n: i + 1, label: e.label, title: '' }))
  const head = { k: 'head', cls: 'fls-hd', still: true, html: `<h3>${esc(L('选集', 'Episodes'))}</h3><span class="fls-sp"></span><small>${esc(p.rule || '')}</small>` }
  const lines = roads.length > 1 ? [{ k: 'roads', cls: 'fls-roads', still: true, sig: `${roads.map(roadText)}|${road}|${L(1, 2)}`, html: '<span></span>', live: (el) => { const h = ctx.ui.mountControl(el.firstChild, { type: roads.length > 4 || roads.some((r) => (r.name || '').length > 6) ? 'select' : 'segmented', value: String(road), label: L('线路', 'Line'), options: roads.map((r, i) => ({ value: String(i), label: roadText(r, i) })), onChange: (v) => { const now = state.play; if (now) play(now.show, now.n, { road: Number(v) }) } }); return () => h.dispose() } }] : []
  const has = (e) => !roads[road] || core.findEpisode(roads[road], e.n, e.label) >= 0
  return [head, ...lines, { k: 'eps', cls: 'fls-eps', still: true, html: all.map((e) => { const on = e.n === p.n, seen = (p.info.watched || 0) >= e.n, ok = has(e); return `<button type="button" class="fls-ep${on ? ' fls-on' : ''}" data-act="ep:${e.n}"${on ? ' aria-current="true"' : ''}${ok ? '' : ` disabled title="${esc(L('这条线路没有', 'Not on this line'))}"`}><b>${esc(e.label)}</b><span>${esc(e.title || '')}</span>${seen ? ic('check', 13) : ''}</button>` }).join('') }]
}
function mountPlayer(el) {
  const root = document.createElement('div'); root.className = 'fls fls-play'
  root.innerHTML = '<div class="fls-cols"><div class="fls-main"><div class="fls-stage"><div class="fls-video"></div><div class="fls-cover"></div></div><div class="fls-foot"></div></div><aside class="fls-side"></aside><div class="fls-idle"></div></div>'
  el.append(root)
  const [main, side, idle] = root.firstChild.children, [stage, foot] = main.children, [video, cover] = stage.children, panes = [cover, foot, side, idle].map(pane)
  const nav = document.createElement('div'); nav.className = 'fls-back'; root.prepend(nav)
  let handle = null, owner = null, key = null, seen = '', backHtml = ''
  const drop = () => {
    const old = handle
    if (owner && owner.handle === old) {
      clearTimeout(owner.seekTimer)
      Object.assign(owner, { handle: null, mediaPhase: null, video: null, frame: false })
      publish()
    }
    owner = handle = key = null
    old?.dispose()
  }
  const frame = () => {
    if (!owner || owner.handle !== handle) return
    const v = owner.video = video.querySelector('video')
    const ready = !!v && v.readyState >= 2 && v.videoWidth > 0 && v.videoHeight > 0 && !v.seeking && !v.error
    if (owner.frame !== ready) { owner.frame = ready; publish() }
  }
  for (const event of ['loadeddata', 'canplay', 'playing', 'seeking', 'seeked', 'emptied', 'error']) video.addEventListener(event, (e) => {
    if (e.target !== video.querySelector('video')) return
    frame()
    if (owner && ['loadeddata', 'canplay', 'seeked'].includes(event) && owner.seekAt !== null) jump(owner)
  }, true)
  root.addEventListener('mousedown', (e) => { if (e.target.closest('[data-act="shot"]')) e.preventDefault() })
  const paint = guard(() => {
    const p = state.play
    const back = backButton(p?.info)
    if (backHtml !== back) nav.innerHTML = backHtml = back
    main.hidden = side.hidden = !p; idle.hidden = !!p
    if (!p) {
      drop()
      const last = readLs('last'), info = last && ask(last.show)
      return panes[3].draw('idle', [{ k: 'idle', cls: 'fls-empty', html: '<div></div>', sig: `${L(1, 2)}${nameIn(info)}${last?.n}`, live: (x) => { const h = ctx.ui.mountEmptyState(x.firstChild, { icon: 'video', title: L('还没有在放的', 'Nothing is playing'), line: L('在番剧的详情页选好片源，点播放。', 'Choose a source on a show’s page, then play it.'), ...(info && state.doc?.picks[last.show] ? { action: { label: L(`接着看《${nameIn(info)}》${epText(epOf(info, last.n)?.label ?? last.n)}`, `Continue ${nameIn(info)} ${epText(epOf(info, last.n)?.label ?? last.n)}`), run: () => play(last.show, last.n) } } : {}) }); return () => h.dispose() } }])
    }
    const live = p.phase === 'ready' || p.phase === 'playing'
    if (!live || (key && key !== p.key)) drop()
    if (live && !handle && p.source) {
      const j = job, n = nextOf(p); key = p.key
      if (p.phase === 'playing' && p.seekAt === null) p.startAt = p.pos // 视图挪了位置重新挂：从刚才那里接着放
      try {
        let mounted
        const live = () => mounted && current(j) && p.handle === mounted && handle === mounted
        mounted = ctx.ui.mountVideoPlayer(video, {
          source: videoSource(p.source), startAt: p.seekAt === null ? p.startAt : 0,
          ...(n ? { next: { label: L('下一集', 'Next episode'), run: () => play(p.show, n) } } : {}),
          onState: (s) => { if (live()) { frame(); playerState(j, s) } },
          onError: (e) => { if (live()) { p.phase = 'finding'; drop(); playerError(j, e).catch((x) => stopWith(j, x)) } },
        })
        owner = p; p.handle = handle = mounted
        frame(); publish()
        if (p.seekAt !== null) jump(p)
      } catch (e) { console.error('[sources]', e); queueMicrotask(() => stopWith(j, core.fail('no-player'))) }
    }
    panes[0].draw(p.phase === 'error' ? 'error' : 'cover', coverParts(p)); cover.hidden = live
    panes[1].draw('foot', underParts(p)); panes[2].draw(`side${p.show}`, sideParts(p))
    const now = `${p.show}:${p.n}`
    if (now !== seen) { seen = now; side.querySelector('.fls-on')?.scrollIntoView({ block: 'nearest' }) }
  })
  const un = listen(root, (k, x, button) => {
    const p = state.play
    if (k === 'return') return returnToShow('player', p?.show)
    if (!p) return
    ;({
      test: () => testDialog(x, p.info),
      ep: () => play(p.show, Number(x), { road: p.road }), web: () => openOut(p.page), settings: openSettings, done: () => finished(p), detail: () => say('open', { show: p.show }),
      shot: () => capture(job, p, button),
      again: async () => { if (p.err?.code === 'need-site') await allow([{ host: p.err.host, reason: L(`《${nameIn(p.info)}》要用`, `Needed for ${nameIn(p.info)}`) }], p.err.from); if (state.play !== p) return; keepPos(); play(p.show, p.n, { road: p.road, seekAt: p.seekAt }) },
      pass: async () => { if (await passCheck(p.err.page || p.page) && state.play === p) play(p.show, p.n, { road: p.road, seekAt: p.seekAt }) },
    })[k]?.()
  })
  subs.add(paint); paint()
  return () => { subs.delete(paint); un(); keepPos(); drop(); panes.forEach((x) => x.dispose()); root.remove() }
}

const CSS_TEXT = `
.fls,.fls-dlg{box-sizing:border-box;color:var(--text);font:400 var(--ui-font-body)/1.5 var(--font-ui)}.fls *,.fls-dlg *{box-sizing:border-box}.fls h2,.fls h3,.fls p,.fls-dlg p{margin:0;font-weight:inherit}.fls button,.fls-dlg button{font:inherit}.fls [hidden],.fls-dlg [hidden]{display:none}
.fls h2{font-size:var(--ui-font-title);font-weight:650;line-height:1.35}.fls h3{font-size:var(--ui-font-heading);font-weight:600}.fls small,.fls-dlg small{font-size:var(--ui-font-meta);color:var(--text-muted)}.fls-sp{flex:1}
.fls-ic{display:inline-flex;flex:none}.fls .btn,.fls-dlg .btn{white-space:nowrap;flex:none}.fls :focus-visible,.fls-dlg :focus-visible{outline:var(--focus-ring) solid var(--accent-ink);outline-offset:1px}
.fls-ib{display:grid;place-items:center;width:28px;height:28px;flex:none;border:0;background:none;padding:0;border-radius:var(--radius-sm);color:var(--text-muted);cursor:pointer}.fls-ib:hover{background:var(--overlay-medium)}
.fls .fls-warn{color:var(--warning)}.fls .fls-bad,.fls-dlg .fls-bad{color:var(--danger)}
.fls-panel{padding:10px 14px 8px;border-radius:var(--radius-md);background:var(--bg-card)}
.fls-hd{display:flex;align-items:center;gap:8px;min-height:32px}.fls-row{display:flex;align-items:center;gap:10px;min-height:48px;padding:6px 0}.fls-panel .fls-row+.fls-row{border-top:1px solid var(--border)}
.fls-rt{flex:1;min-width:0}.fls-rt>b{display:block;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.fls-rt>small{display:block;overflow-wrap:anywhere}
.fls-spin{display:block;flex:none;width:14px;height:14px;margin:0 8px;border-radius:50%;border:1.5px solid var(--overlay-medium);border-top-color:var(--text-muted);animation:fls-spin .9s linear infinite}@keyframes fls-spin{to{transform:rotate(1turn)}}@media (prefers-reduced-motion:reduce){.fls-spin{animation-duration:2.4s}}
.fls-busy{opacity:.55}
.fls-rules{height:100%;overflow:auto;padding:22px 20px 32px}.fls-rules>div{max-width:760px;margin:0 auto}.fls-top{display:flex;align-items:center;flex-wrap:wrap;gap:8px;padding-bottom:14px}.fls-h{padding:26px 0 8px}
.fls-card{padding:8px 12px;background:var(--bg-card)}.fls-card+.fls-card{border-top:1px solid var(--border)}.fls-first{border-radius:var(--radius-md) var(--radius-md) 0 0}.fls-last{border-radius:0 0 var(--radius-md) var(--radius-md)}.fls-first.fls-last{border-radius:var(--radius-md)}.fls-off .fls-rt{opacity:.55}
.fls-sw{position:relative;width:32px;height:18px;flex:none;border:0;padding:0;border-radius:var(--radius-pill);background:var(--overlay-medium);cursor:pointer;transition:background var(--duration-fast) var(--ease-surface)}.fls-sw i{position:absolute;left:2px;top:2px;width:14px;height:14px;border-radius:50%;background:var(--bg-card);transition:transform var(--duration-fast) var(--ease-surface)}.fls-sw[aria-checked=true]{background:var(--accent-ink)}.fls-sw[aria-checked=true] i{transform:translateX(14px)}
.fls-empty>div{min-height:56vh;display:grid}
.fls-play{height:100%;container:fls/inline-size;overflow:auto}.fls-cols{display:flex;gap:20px;height:calc(100% - 40px);padding:14px 16px}.fls-main{flex:1;min-width:0;display:flex;flex-direction:column;justify-content:center;gap:10px}.fls-idle{flex:1}
.fls-stage{position:relative;width:100%;aspect-ratio:16/9;max-height:calc(100% - 64px);min-height:180px;padding-bottom:0}.fls-video{position:absolute;inset:0}
.fls-cover{position:absolute;inset:0;display:grid;place-items:center;border-radius:var(--radius-md);background:var(--bg-card)}.fls-msg{display:grid;justify-items:center;gap:8px;padding:16px;text-align:center;max-width:420px}.fls-msg b{font-weight:600}.fls-msg small:empty{display:none}.fls-msg .fls-line{margin-top:6px;justify-content:center}
.fls-line{display:flex;align-items:center;gap:8px;flex-wrap:wrap}.fls-under{display:flex;align-items:center;gap:8px;min-height:44px}.fls-done{display:inline-flex;align-items:center;gap:4px;white-space:nowrap}
.fls-side{width:232px;flex:none;display:flex;flex-direction:column;min-height:0;gap:6px}.fls-side>.fls-eps{flex:1;overflow:auto;display:flex;flex-direction:column;gap:2px}.fls-roads{padding-bottom:4px}
.fls-ep{display:flex;align-items:center;gap:10px;min-height:36px;padding:4px 10px;border:0;border-radius:var(--radius-sm);background:none;color:inherit;text-align:left;cursor:pointer;flex:none;transition:background var(--duration-fast) var(--ease-surface)}.fls-ep:hover{background:var(--overlay-light)}.fls-ep.fls-on{background:var(--overlay-medium)}.fls-ep:disabled{opacity:.4;cursor:default;background:none}
.fls-ep>b{min-width:20px;font-weight:600;font-variant-numeric:tabular-nums}.fls-ep>span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.fls-ep .fls-ic{color:var(--text-muted)}
@container fls (max-width:680px){.fls-cols{flex-direction:column;height:auto}.fls-main{flex:none;width:100%;justify-content:flex-start}.fls-stage{max-height:none}.fls-side{width:100%}.fls-side>.fls-eps{overflow:visible}.fls-idle{min-height:60vh}}
.fls-failed,.fls-rules .fls-row{flex-wrap:wrap}.fls-failed .fls-rt,.fls-rules .fls-rt{flex:1 1 160px}
.fls-back{height:40px;display:flex;align-items:center}.fls-play>.fls-back{padding:8px 16px 0}.fls-rules .fls-back{margin-bottom:14px}.fls-back .btn{max-width:100%}.fls-back span{overflow:hidden;text-overflow:ellipsis}
.fls-msg{max-width:min(100%,420px);overflow-wrap:anywhere}.fls-cover{overflow:auto}
.fls-preview{width:min(100%,260px);aspect-ratio:16/9;justify-self:center;position:relative}
.fls-tests{overflow:auto;max-height:42vh;min-width:0}.fls-tests>div{padding:8px 0;overflow-wrap:anywhere}.fls-tests>div+div{border-top:1px solid var(--border)}
.fls-step{display:grid;grid-template-columns:1fr auto minmax(74px,auto);gap:8px;align-items:baseline;padding:3px 0;font-variant-numeric:tabular-nums}.fls-step small{text-align:right}
.fls-step[data-state=running],.fls-step[data-state=pass]>span+span{color:var(--accent-ink)}.fls-step[data-state=fail]{color:var(--danger)}.fls-step[data-state=skip]{color:var(--text-muted)}
.fls-dlg{display:grid;gap:10px;padding:2px 0}.fls-in{width:100%;border:0;border-radius:var(--radius-sm);background:var(--overlay-light);color:var(--text);font:inherit;padding:8px 10px;resize:vertical}textarea.fls-in{font-family:var(--font-mono);font-size:var(--ui-font-meta);line-height:1.6}.fls-in:focus{outline:var(--focus-ring) solid var(--accent-ink)}
.fls-dlg .fls-note{min-height:1.5em;color:var(--text-muted)}.fls-dlg .fls-tip{font-size:var(--ui-font-meta);color:var(--text-muted);line-height:1.6}.fls-box{display:grid;gap:8px}
.fls-list{display:grid;gap:2px;max-height:min(46vh,380px);overflow:auto}.fls-ck,.fls-hit{display:flex;align-items:center;gap:10px;width:100%;min-height:36px;padding:4px 8px;border:0;border-radius:var(--radius-sm);background:none;color:inherit;text-align:left;cursor:pointer}.fls-ck:hover,.fls-hit:hover{background:var(--overlay-light)}.fls-ck span,.fls-hit span{flex:1;min-width:0;overflow-wrap:anywhere}.fls-ck input{margin:0;accent-color:var(--accent-ink)}
`

// ── 装上 ───────────────────────────────────────────────────────────────────
ctx.addStyle?.(CSS_TEXT)
ctx.base.view('main').insert('.ffl-src', panel, { id: 'panel' })
ctx.registerView({ id: 'player', title: { zh: '播放', en: 'Player' }, icon: 'video', singleton: true, mount: mountPlayer })
ctx.registerView({
  id: 'rules', title: { zh: '片源规则', en: 'Source rules' }, icon: 'globe', singleton: true,
  mount(el) {
    const root = document.createElement('div'); root.className = 'fls fls-rules'; const box = document.createElement('div'); root.append(box); el.append(root)
    const p = pane(box), paint = guard(() => p.draw('rules', [{ k: 'back', cls: 'fls-back', still: true, html: backButton(rulesFrom) }, ...rulesParts()])), un = listen(root, rulesAct)
    subs.add(paint); paint(); wake()
    return () => { subs.delete(paint); un(); p.dispose(); root.remove() }
  },
})
ctx.registerCommand({ id: `${APP.id}.rules`, title: () => L('Filifili：片源规则', 'Filifili: Source rules'), run: () => openRules(ask()) })
ctx.registerCommand({ id: `${APP.id}.player`, title: () => L('Filifili：播放页', 'Filifili: Player'), run: () => ctx.openView('player') })
// 不登记设置页：Forsion 的设置里点「片源」就会直接到它的详情，收回网站许可的地方在那里。

const on = (name, fn) => window.addEventListener(`${APP.base}:${name}`, fn, { signal: off.signal })
on('changed', () => { paintPanel(); if (state.play) { const i = ask(state.play.show); if (i) { state.play.info = i; publish() } } })
// 分集列表每一行的播放键由 Filifili 画，选好片源的番才有。
on('player', (e) => {
  const id = e.detail?.show, pick = state.doc?.picks[id]
  const item = pick && itemOf(pick.rule), rule = item && item.on !== false && ruleOf(item).rule
  if (!rule || state.runs.has(id)) return
  const info = ask(id), roads = chapters.get(`${rule.name}\n${rule.version}\n${pick.url}`)?.roads
  e.detail.play = (n) => play(id, n)
  e.detail.has = (n) => {
    const ep = epOf(info, n)
    return Number.isInteger(n) && n > 0 && ep?.aired !== false && (!info?.total || n <= info.total)
      && (roads ? core.findRoad(roads, pick.road, n, ep?.label ?? n) >= 0 : !pick.latest || n <= pick.latest)
  }
  e.detail.seek = (n, seconds) => {
    if (!Number.isFinite(seconds) || seconds < 0 || !e.detail.has(n)) return false
    const p = state.play
    if (p?.show === id && p.n === n && p.phase !== 'error') {
      p.seekAt = seconds; p.ran = 0
      ctx.openView('player')
      if (p.handle && p.mediaPhase) jump(p)
    } else play(id, n, { seekAt: seconds })
    return true
  }
  e.detail.now = () => {
    const p = state.play, s = p?.show === id && p.phase === 'playing' && p.handle?.state()
    return s && ['playing', 'paused'].includes(s.phase) && Number.isFinite(s.position) && s.position >= 0 ? { episode: p.n, seconds: s.position } : null
  }
})
let drawnPick = ''
const tellBase = () => {
  const p = state.play, live = p?.handle && ['playing', 'paused'].includes(p.mediaPhase)
  const k = JSON.stringify([shown?.id, state.doc?.picks, [...state.runs.keys()], active().map(core.nameOf), roadRevision, live ? [p.show, p.n] : null])
  if (k !== drawnPick) { drawnPick = k; say('refresh') }
}
subs.add(paintPanel); subs.add(tellBase)

const offSites = ctx.sites?.subscribe(() => { readSites() })
const daily = setInterval(() => { if (woke) checkRepos({ auto: true }) }, HOUR) // 到没到一天由 checkRepos 自己看
const offLocale = ctx.subscribeLocale?.(() => publish())
const boot = Promise.all([load(), readSites()]).then(publish)
window.addEventListener('storage', (e) => { if (e.key === KEY('rev')) load() }, { signal: off.signal })
window.addEventListener('pagehide', keepPos, { signal: off.signal })
queueMicrotask(paintPanel)

return () => {
  clearInterval(daily); keepPos(); job?.stop.abort(); for (const r of state.runs.values()) r.stop.abort()
  off.abort(); offSites?.(); offLocale?.(); subs.clear(); for (const d of [...dialogs]) d.close()
  panelPane.dispose(); say('refresh') // 我不在了，分集里的播放键该收起来
}
