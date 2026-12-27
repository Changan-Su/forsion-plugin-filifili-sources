/**
 * 整条流程的真界面台架：隔离的 Forsion 里装 Filifili 和片源拓展，对着本机的假网站，从加规则走到看完记进度，再各坏一遍。
 *   GENESIS_DESKTOP=<已构建的 desktop 检出> node test/ui.cjs
 * 网站、番名、视频都是自己造的（<desktop>/scripts/lib/video-site.cjs，要有 ffmpeg 和 openssl），Bangumi 用 Filifili 的假接口。
 * 截图写进 .raw/。要占界面锁：在 Forsion 仓里用 .claude/hooks/devlock.cjs run --vehicle=e2e 跑。
 */
const fs = require('fs'), os = require('os'), path = require('path')
if (process.env.NODE_TEST_CONTEXT) process.exit(0)
const REPO = path.join(__dirname, '..'), BASE = path.join(REPO, '../forsion-plugin-filifili'), DESK = process.env.GENESIS_DESKTOP
if (!DESK) { console.error('要给 GENESIS_DESKTOP。'); process.exit(2) }
const lib = (n) => require(path.join(DESK, 'scripts/lib', n))
const electron = lib('launch-electron.cjs'), { startStubEngine } = lib('stub-engine.cjs'), { skipOnboarding } = lib('skip-onboarding.cjs'), { startVideoSite, siteQuestion, pressInQuestion, shootQuestion } = lib('video-site.cjs')
const makeBangumi = new Function(`${fs.readFileSync(path.join(BASE, 'test/fake-bangumi.js'), 'utf8')};return makeBangumi`)()
const RAW = path.join(REPO, '.raw'); fs.mkdirSync(RAW, { recursive: true })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms)), p2 = (n) => String(n).padStart(2, '0'), now = new Date(), TODAY = `${now.getFullYear()}-${p2(now.getMonth() + 1)}-${p2(now.getDate())}`
let failed = 0
const check = (n, ok, d = '') => { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${d === '' || ok ? '' : `  | ${typeof d === 'string' ? d : JSON.stringify(d)}`}`) }
const until = async (f, ms = 12000) => { for (const end = Date.now() + ms; ;) { try { const v = await f(); if (v) return v } catch { /* 还没好 */ } if (Date.now() > end) return false; await sleep(100) } }
const must = async (what, f, ms) => { const v = await until(f, ms); if (!v) throw new Error(`等不到：${what}`); return v }

const b = makeBangumi(TODAY)
b.add(101, '晨雾邮局', '朝霧郵便局', { eps: 12, last: 11, offset: 0, sum: '山谷里的邮局只在有雾的早晨开门。' }); b.add(102, '纸鸢航线', '紙鳶航路', { eps: 13, last: 9, offset: -2 })
for (let i = 0; i < 20; i++) b.add(300 + i, `测试番 ${i + 1}`, `テスト ${i + 1}`, { last: 5, offset: (i % 7) - 3 })
const TITLES = ['雾里的第一封信', '没有门牌的街', '夜班车', '寄给十年前', '湿掉的邮票', '分拣室', '退信', '桥上的人', '两个地址', '停电那天', '最后一班邮车', '']
b.eps.get(101).forEach((e, i) => { e.name_cn = TITLES[i] })
const answer = async (u, method, body) => { const x = await b.fetch(u, { method, body }); return { status: x.status, text: await x.text() } }
const patch = () => {
  if (window.__bgmOn) return
  window.__bgmOn = true; const real = window.fetch.bind(window)
  window.fetch = async (u, i = {}) => { const s = String(u?.url || u); if (s.startsWith('https://lain.bgm.tv/')) return new Response('', { status: 404 }); if (!s.startsWith('https://api.bgm.tv/')) return real(u, i); const x = await window.__bgm(s, i.method || 'GET', i.body); return new Response(x.text, { status: x.status, headers: { 'Content-Type': 'application/json' } }) }
}

async function main() {
  const site = await startVideoSite({ seconds: 24 }), { at } = site, h = (n) => `${n}.sites.test`
  const web = (name, sub, more = {}) => ({ api: '5', type: 'anime', name, version: '1.3', baseURL: `${at(sub)}/plain`, searchURL: `${at(sub)}/search?wd=@keyword`, searchList: "//ul[@class='list']/li", searchName: '//h3/a', searchResult: '//h3/a', chapterRoads: "//div[@class='road']/ul", chapterResult: '//li/a', ...more })
  const RULES = [web('青禾放映', 'shows'), web('云帆剧场', 'api', { api: '8', version: '2.0', searchMode: 'api', chapterMode: 'api', searchApiConfig: { request: { method: 'GET', url: `${at('api')}/api/search`, query: { q: '@keyword' } }, listPath: '$.list[*]', namePath: '$.vod_name', sourcePath: '$.vod_id' }, chapterApiConfig: { request: { method: 'GET', url: `${at('api')}/api/show/@source` }, format: 'delimited', roadNamesPath: '$.list[0].vod_play_from', roadEpisodesPath: '$.list[0].vod_play_url' } }), web('白塔影库', 'guard', { version: '1.1' }), web('小溪', 'old', { version: '0.9' })]
  // /plain 能打开但不加载视频。接口规则的播放页指向它，选集仍由假网站提供。
  RULES[1].chapterApiConfig.episodePage = { url: `${at('api')}/plain` }
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'filifili-sources-')), userData = path.join(home, 'user-data'), vault = path.join(home, 'vault'), dataFile = path.join(home, 'plugins-data/filifili-sources.json')
  const disk = (id = 'filifili-sources') => JSON.parse(fs.readFileSync(path.join(home, 'plugins-data', `${id}.json`), 'utf8'))
  let app, stub, win
  const logs = [], T0 = Date.now()
  try {
    for (const d of [vault, `${userData}-dev`]) fs.mkdirSync(d, { recursive: true })
    fs.writeFileSync(path.join(`${userData}-dev`, 'amadeus-config.dev.json'), JSON.stringify({ lastVault: vault, localVault: vault }))
    for (const [from, id] of [[BASE, 'filifili'], [REPO, 'filifili-sources']]) { const d = path.join(home, 'plugins', id); fs.mkdirSync(d, { recursive: true }); for (const f of ['manifest.json', 'main.js', 'icon.png', 'icon.svg', 'spaces', 'README.md', 'CHANGELOG.md']) if (fs.existsSync(path.join(from, f))) fs.cpSync(path.join(from, f), path.join(d, f), { recursive: true }) }
    stub = await startStubEngine()
    app = await electron.launch({ args: [`--user-data-dir=${userData}`, '--lang=zh-CN', DESK], cwd: DESK, env: { ...process.env, ...site.env, TANGU_HARNESS_QUIET: '1', TANGU_HOME: home, TANGU_BACKEND_URL: stub.url } })
    win = await app.firstWindow()
    const c = app.context(); await c.exposeFunction('__bgm', answer); await c.addInitScript(patch); await win.evaluate(patch)
    win.on('console', (m) => { if (m.type() === 'error') logs.push(m.text().slice(0, 300)) }); win.on('pageerror', (e) => logs.push(`pageerror ${String(e.stack || e).slice(0, 300)}`))
    await win.waitForSelector('#root', { timeout: 40000 }); await skipOnboarding(win); win.setDefaultTimeout(9000)
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900))
    await flow()
  } catch (e) { failed++; console.log('FAIL  台架中断', String(e.stack).slice(0, 900)); await win?.screenshot({ path: path.join(RAW, 'stopped.png') }).catch(() => {}) } finally {
    const odd = logs.filter((x) => /sources|filifili|fls-|pageerror|plugin/i.test(x)); check('控制台没有插件报错', !odd.length, odd.slice(0, 4))
    await app?.close().catch(() => {}); await stub?.close?.(); await site.close(); fs.rmSync(home, { recursive: true, force: true })
    console.log(`NOTE ${((Date.now() - T0) / 1000).toFixed(0)} 秒\n${failed ? `${failed} 条没过` : '全部通过'}`); process.exitCode = failed ? 1 : 0
  }

  async function flow() {
    const main = win.locator('.ffl-main'), panel = win.locator('.fls-panel'), player = win.locator('.fls-play'), dlg = win.locator('.fls-dlg'), rules = win.locator('.fls-rules')
    const shot = async (n) => { await win.mouse.move(700, 10); await sleep(450); await win.screenshot({ path: path.join(RAW, `${n}.png`) }) }
    const act = (box, a) => box.locator(`[data-act="${a}"]`).first().click(), button = (t) => win.getByRole('button', { name: t, exact: true }).last().click()
    const rowOf = (n) => panel.locator('.fls-row', { hasText: n }), menu = (t) => win.locator('.ctx-menu').getByText(t, { exact: true }).last().click()
    const go = async () => { await win.locator('.rb-slot[data-id*="filifili"] .rb-space, button[aria-label="Filifili"]').first().click(); await win.waitForSelector('.ffl-main') }
    const left = (t) => win.locator('.t2sw').filter({ visible: true }).getByText(t, { exact: true }).first()
    const question = () => must('许可窗口', () => siteQuestion(app)), gone = () => must('许可窗口关掉', async () => !(await siteQuestion(app)))
    const press = async (...sel) => { await sleep(600); for (const x of sel) { if (!await pressInQuestion(app, x)) throw new Error(`按不到 ${x}`); await sleep(80) } await gone() }
    const video = () => win.evaluate(() => { const v = document.querySelector('.fls-play video'); return v && { t: v.currentTime, d: v.duration, paused: v.paused, w: v.videoWidth } })
    const plays = (past, ms = 25000) => must(`放过 ${past} 秒`, async () => { const v = await video(); return v && !v.paused && v.t > past && v }, ms)
    const seek = (t) => win.evaluate((t) => { document.querySelector('.fls-play video').currentTime = t }, t)
    const fits = async (n) => { const v = await win.evaluate(() => [...document.querySelectorAll('.fls-panel,.fls-rules,.fls-cols')].filter((e) => e.offsetParent && e.scrollWidth > e.clientWidth + 1).map((e) => [e.className, e.scrollWidth, e.clientWidth])); check(`${n}：不横着溢出`, !v.length, v) }

    // ── 首屏和没有规则 ──
    await go()
    check('一部都没加时，时间表直接显示全部', await until(async () => (await main.locator('.ffl-card').count()) > 5)); check('留着从 Bangumi 导入', (await main.locator('[data-act=import]').count()) === 1); await shot('01-week-empty')
    await main.locator('.ffl-card, .ffl-line').filter({ hasText: '晨雾邮局' }).first().click()
    await must('片源那一块', () => panel.getByText('还没有规则').count()); check('没有规则时没有播放键', !(await main.locator('.ffl-ep [data-act^=play]').count())); await shot('02-no-rules')

    // ── 添加规则 ──
    await act(panel, 'add'); await dlg.locator('textarea').fill('这不是规则'); check('认不出就说认不出', await until(() => dlg.getByText('认不出这是规则').count()))
    await dlg.locator('textarea').fill(JSON.stringify([...RULES, { ...RULES[0], name: '未来的', api: '42' }], null, 1)); check('认出几条、几个网站，太新的说明', await until(async () => /认出 4 条规则，涉及 4 个网站.*规则级别 42/.test(await dlg.locator('.fls-note').innerText())), await dlg.locator('.fls-note').innerText())
    check('写明版权由用户自己判断', /没有授权/.test(await dlg.innerText())); await shot('03-add'); const before = site.log.length; await button('下一步')
    let q = await question(); check('许可窗口列出四个网站', ['shows', 'api', 'guard', 'old'].every((x) => q.text.includes(h(x))) && q.text.includes('片源'), q.text); await sleep(300); await shootQuestion(app, path.join(RAW, '04-allow.png'))
    check('允许之前没有访问过任何网站', site.log.length === before); await press('li:nth-child(4) input', 'button[value=yes]')

    // ── 搜 ──
    await must('四行都有结论', async () => (await panel.locator('.fls-spin').count()) === 0 && (await panel.locator('.fls-row').count()) === 4 && /网站要先验证/.test(await panel.innerText()))
    const text = await panel.innerText(); check('一模一样的直接能用，写明线路和集数', /青禾放映\s*《晨雾邮局》 · 2 条线路 · 更新到第 12 集/.test(text), text); check('接口规则也搜到', /云帆剧场\s*《晨雾邮局》 · 2 条线路/.test(text), text)
    check('要验证的说要验证', /白塔影库\s*网站要先验证/.test(text), text); check('没允许的网站不访问，说清楚', new RegExp(`小溪\\s*你没有允许访问 ${h('old')}`).test(text) && !site.hits('old').length, text); await shot('05-results'); await fits('搜索结果')
    await rowOf('白塔影库').getByRole('button', { name: '去验证' }).click(); const cw = await must('验证窗口', async () => { for (const w of app.windows()) if (await w.locator('#human').count().catch(() => 0)) return w }); await cw.locator('#human').click(); await must('网站放行', () => cw.locator('.list').count()); await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.getTitle().includes('guard.sites.test')).close())
    check('自己做完验证后接着搜到了', await until(() => rowOf('白塔影库').getByText('《晨雾邮局》').count()), await panel.innerText())
    await rowOf('小溪').getByRole('button', { name: '去设置里改' }).click(); const sp = await must('设置窗停在片源的详情', async () => { for (const w of app.windows()) if (await w.locator('[data-plugin-sites]').count().catch(() => 0)) return w }, 20000); sp.setDefaultTimeout(9000); const grant = (x) => sp.locator(`[data-plugin-site="${h(x)}"]`)
    check('设置里列出答过的网站', (await sp.locator('[data-plugin-site]').count()) === 4 && (await grant('old').getAttribute('data-state')) === 'refused'); await sleep(400); await sp.screenshot({ path: path.join(RAW, '12-settings.png') })
    await grant('old').getByRole('button').click(); await must('那一行没了', async () => !(await grant('old').count())); await rowOf('小溪').getByRole('button', { name: '再试一次' }).or(rowOf('小溪').getByRole('button')).first().click(); check('改成下次再问之后能重新问', !!(await until(() => siteQuestion(app)))); await press('button[value=yes]')
    check('过时的规则说对不上，不说没搜到', await until(() => rowOf('小溪').getByText('规则对不上').count()), await rowOf('小溪').innerText()); await rowOf('小溪').getByRole('button', { name: '看看怎么办' }).click(); await must('怎么办', () => win.getByText('「小溪」现在用不了').count()); await shot('06-stale'); await button('先停用'); check('停用后不再出现', await until(async () => !(await rowOf('小溪').count())))

    // ── 选片源、播放 ──
    await rowOf('青禾放映').getByRole('button', { name: '用这个' }).click(); await must('选好了', () => panel.getByRole('button', { name: '播放第 1 集' }).count()); check('每一集后面多了播放键，没播的没有', (await main.locator('.ffl-ep [data-act^="play:"]').count()) === 11); check('选好的记下来了', disk().picks[101].rule === '青禾放映'); await shot('07-chosen'); await fits('选好片源')
    await act(panel, 'play:1'); q = await question(); check('第一次播放问视频网址，写明是哪个网站的', q.text.includes(h('cdn')) && q.text.includes(h('shows')) && q.text.includes('晨雾邮局'), q.text); await sleep(300); await shootQuestion(app, path.join(RAW, '08-allow-video.png')); await shot('08-asking'); await press('input[name=follow]', 'button[value=yes]')
    const v = await plays(1.5); check('放出来了，有画面', v.w === 640, v); check('右边有选集和线路，最新的在上面', (await player.locator('.fls-ep').first().innerText()).startsWith('11') && (await player.locator('.fls-roads').count()) === 1); check('当前这集标出来', /雾里的第一封信/.test(await player.locator('.fls-on').innerText())); await shot('09-player'); await fits('播放页')
    const notes = win.locator('.ffl-notes'), capture = player.locator('[data-act=shot]')
    const allNotes = () => disk('filifili').notes, pause = () => player.locator('video').evaluate((v) => v.pause())
    await must('画面就绪可以截图', () => capture.isEnabled())
    await capture.evaluate((el) => { el.click(); el.click() })
    await must('截图笔记右栏', () => notes.locator('.ffl-shot').count())
    await must('存好后按钮可再用', () => capture.isEnabled())
    check('连点只截一张，不暂停', allNotes().length === 1 && !(await video()).paused)
    await pause()
    const first = allNotes()[0], saved = () => allNotes().find((x) => x.id === first.id)
    const row = notes.locator(`[data-note="${first.id}"]`), img = row.locator('.ffl-shot img'), shotText = '第一封信的画面'
    const rendered = () => img.evaluate((el, p) => {
      const box = el.getBoundingClientRect(), width = el.closest('.ffl-note').getBoundingClientRect().width
      return el.naturalWidth === p.w && el.naturalHeight === p.h && p.w > 0 && box.width > 0 && Math.abs(box.width - width) < 2 && Math.abs(box.height - width * p.h / p.w) < 2
    }, first.p)
    check('右栏跟着截图所在的番', first.show === 101 && first.ep === 1 && (await notes.locator('h3').innerText()) === '晨雾邮局')
    await must('截图解码、尺寸、比例和栏宽', rendered)
    await row.locator('.ffl-shot').focus(); await win.keyboard.press('Enter')
    const large = win.locator('img').filter({ visible: true }).and(win.getByAltText(await img.getAttribute('alt')))
    await must('按回车放大截图', async () => (await large.count()) === 2 && await large.evaluateAll((xs) => xs.every((x) => x.naturalWidth > 0)))
    await sleep(300); await shot('09-shot-large')
    check('截图按钮有图标', await capture.locator('svg').count() === 1)
    await win.keyboard.press('Escape'); await must('退出放大', async () => (await large.count()) === 1)
    await row.getByRole('button', { name: '写点什么', exact: true }).click()
    const field = row.locator('[data-in=etext]')
    await field.fill(shotText); await field.evaluate((el) => el.setSelectionRange(2, 2))
    await capture.click(); await must('可以再次截图', () => allNotes().length === 2)
    await must('截图不打断编辑', async () => (await field.inputValue()) === shotText && await field.evaluate((el) => el === document.activeElement && el.selectionStart === 2))
    await row.getByRole('button', { name: '存下', exact: true }).click(); await must('截图文字存好', () => saved()?.x === shotText)
    const t = first.t.split(':').reduce((n, x) => n * 60 + Number(x), 0)
    await seek(14); await must('先暂停在别处', async () => { const v = await video(); return v.paused && Math.abs(v.t - t) > 5 && Math.abs(v.t - 14) < 0.3 })
    const requests = site.hits('shows').length
    await row.locator('.ffl-note-time').click()
    await must('时间确实跳回截图处', async () => Math.abs((await video()).t - t) < 0.3)
    check('同一集不再找片源', await player.locator('[data-act="ep:1"].fls-on').count() === 1 && site.hits('shows').length === requests)
    await row.locator('[data-act^="nmenu:"]').click(); await menu('删除')
    await must('原笔记已删除', async () => !saved() && !(await row.count()))
    await win.getByRole('button', { name: '撤销', exact: true }).last().click()
    const restored = async () => saved()?.x === shotText && saved().t === first.t && (await row.innerText()).includes(shotText) && await rendered()
    await must('撤销找回原图和文字', restored); await shot('09-shot-notes')
    await player.locator('video').evaluate((v) => v.play()); await plays(t + 5)
    check('没看完不记进度', !disk('filifili').shows[101]?.p); await seek(21.5); check('放到结尾附近，Filifili 自己记上第 1 集', await until(() => disk('filifili').shows[101]?.p === 1, 15000)); check('播放页也打上勾', await until(() => player.getByText('看过了').count())); await shot('10-watched')
    await win.getByRole('button', { name: '撤销' }).last().click(); check('能撤销', await until(() => !disk('filifili').shows[101]?.p)); await act(player, 'ep:2'); await plays(1); await seek(2); await plays(2.5); await player.locator('.fls-video').getByRole('button', { name: '下一集' }).click().catch(async () => { await player.getByRole('button', { name: '下一集' }).click() }); check('播放器上的下一集', await until(() => player.locator('.fls-on').innerText().then((t) => t.startsWith('3'))))

    // ── 换线路、接着放、只进不退 ──
    await plays(1); await player.locator('.fls-roads').getByText('线路 2').click(); await must('换到 HLS', () => site.hits('seg').length); await plays(1); check('换线路后接着放同一集', (await player.locator('.fls-on').innerText()).startsWith('3') && site.hits('seg').length > 0)
    await seek(9); await plays(9.5); await win.evaluate(() => document.querySelector('.fls-play video').pause()); check('暂停时记下位置', await until(() => (disk().pos['101:3']?.[0] ?? 0) >= 9), disk().pos)
    await act(player, 'ep:4'); await plays(1); await act(player, 'ep:3'); const back = await plays(9); check('回来接着上次的位置放', back.t >= 9 && back.t < 16, back); check('线路也记住了', disk().picks[101].road === 1)
    await seek(13); const leaving = await plays(13.4)
    await act(player, 'return')
    await must('没看完时返回番剧页并记住当前位置', async () => await main.locator('h2').isVisible() && !await player.isVisible() && Math.abs((disk().pos['101:3']?.[0] || 0) - leaving.t) < 2)
    const savedAt = disk().pos['101:3'][0]
    await act(main, 'play:3')
    const resumed = await plays(0.5)
    check('返回后再播放从上次位置开始', Math.abs(resumed.t - savedAt) < 2, { savedAt, resumed })
    await act(player, 'done'); check('按「看完了」记到第 3 集', await until(() => disk('filifili').shows[101]?.p === 3)); await act(player, 'ep:1'); await plays(1); await seek(21.5); await must('第 1 集又看完', () => player.getByText('看过了').count()); await sleep(600); check('重看前面的不会倒退', disk('filifili').shows[101].p === 3)

    // ── 从播放页返回，再从规则页试播。测试不碰两边的播放记录。 ──
    await act(player, 'return')
    await must('回到晨雾邮局', async () => await main.locator('h2').isVisible() && (await main.locator('h2').innerText()) === '晨雾邮局' && !await player.isVisible())
    check('从播放页回来仍能回到时间表', (await main.locator('[data-act=back]').innerText()) === '时间表')
    await act(main, 'back'); await main.locator('.ffl-head').waitFor()
    await left('晨雾邮局').click(); await act(panel, 'rules')
    await rules.locator('[data-act=testAll]').waitFor()
    const records = () => JSON.stringify([disk().picks, disk().pos, disk('filifili').shows])
    const initial = records()
    const steps = dlg.locator('.fls-step')
    await act(rules, 'test:青禾放映')
    check('用刚才的番名测试', (await dlg.locator('input').inputValue()) === '晨雾邮局' && (await dlg.innerText()).includes('测的是《晨雾邮局》'))
    await must('五步全过', async () => (await steps.evaluateAll((xs) => xs.filter((x) => x.dataset.state === 'pass').length)) === 5, 55000)
    await shot('test-passed'); await button('关闭')
    await must('能播和时间留在规则行', () => rules.locator('.fls-row', { hasText: '青禾放映' }).getByText(/能播 · 今天/).count())
    await act(rules, 'test:云帆剧场')
    await must('第 4 步失败，没试第 5 步', async () => (await steps.evaluateAll((xs) => xs.map((x) => x.dataset.state).join(','))) === 'pass,pass,pass,fail,skip', 55000)
    check('写明失败的步骤和原因', /第 4 步失败/.test(await dlg.innerText()) && /没找到|很久没有结果/.test(await dlg.innerText()))
    await shot('test-failed'); await button('关闭')
    await must('失败步骤和时间留在规则行', () => rules.locator('.fls-row', { hasText: '云帆剧场' }).getByText(/第 4 步失败 · 今天/).count())
    await act(rules, 'testAll')
    await dlg.locator('[data-state=running]').first().waitFor()
    await act(dlg, 'stop')
    await must('全部测试停止后没有正在运行的步骤', async () => (await dlg.innerText()).includes('已停止') && !(await dlg.locator('[data-state=running], video').count()))
    check('只测启用的规则', (await steps.count()) === 15 && !(await dlg.innerText()).includes('小溪'))
    await button('关闭')
    check('测试不改播放记录和片源', records() === initial)
    await act(rules, 'return'); await must('规则页返回原来的番', async () => await panel.isVisible() && !await rules.isVisible() && (await main.locator('h2').innerText()) === '晨雾邮局')
    await act(main, 'play:1'); await plays(1)

    // ── 收回许可、地址过期、断网 ──
    const says = async (re, ms = 30000) => until(async () => re.test(await player.locator('.fls-cover').innerText()), ms), err = () => player.locator('.fls-cover').innerText().catch(() => '')
    await act(player, 'ep:5'); await plays(1); await grant('cdn').getByRole('button').click(); await must('收回了', async () => (await grant('cdn').getAttribute('data-state')) === 'refused'); check('收回许可，正在放的当场断，写明原因', await says(/没有允许从 cdn\.sites\.test 取视频/), await err()); check('给在浏览器打开', (await player.locator('.fls-cover [data-act=web]').count()) === 1); check('播不了时能测试这个网站', await player.locator('.fls-cover [data-act^="test:"]').isVisible()); await shot('13-taken-back')
    await grant('cdn').getByRole('button').click(); await must('那一行没了', async () => !(await grant('cdn').count())); await act(player.locator('.fls-cover'), 'again'); await question(); await press('input[name=follow]', 'button[value=yes]'); check('重新允许后接着放', !!(await until(async () => (await video())?.t > 0.5, 25000)))
    site.state.ttlMs = 2500; await act(player, 'ep:6'); await plays(0.3); await sleep(2600); site.state.ttlMs = 60000; await seek(15); check('地址过期后自己重新找，接着放', !!(await until(async () => { const x = await video(); return x && !x.paused && x.t > 14.5 }, 40000)), await err())
    site.state.down = true; await act(player, 'ep:7'); check('网站连不上时说清楚', await says(/连不上|没有结果|没找到|断了/), await err()); await shot('14-offline'); site.state.down = false; await act(player.locator('.fls-cover'), 'again'); check('连上后再试一次就好', !!(await until(async () => (await video())?.t > 0.5, 30000)), await err())
    await grant('shows').getByRole('button').click(); check('放着时收回网站：停下说明，不接着弹窗问', await says(/还没有允许访问 shows\.sites\.test/) && !(await siteQuestion(app)), await err()); await act(player, 'ep:8'); check('网站本身被收回，不再访问', await says(/还没有允许访问 shows\.sites\.test/), await err()); await grant('shows').getByRole('button').click(); await must('那一行没了', async () => !(await grant('shows').count()))

    // ── 规则仓库和规则页 ──
    await go(); await left('晨雾邮局').click(); await act(panel, 'rules'); await must('规则页', () => rules.getByText('片源规则').count()); check('每条写明状态', /小溪[\s\S]*停用/.test(await rules.innerText()) && /还没允许/.test(await rules.innerText()), await rules.innerText()); await fits('规则页')
    site.state.files = { '/r/index.json': [{ name: '小溪', version: '1.0' }, { name: '别的', version: '3' }], '/r/%E5%B0%8F%E6%BA%AA.json': web('小溪', 'shows', { version: '1.0' }), '/r/%E5%88%AB%E7%9A%84.json': web('别的', 'api', { version: '3' }) }
    await act(rules, 'add'); await dlg.locator('[data-act=repo]').click(); await dlg.locator('input[type=url]').fill(`${at('repo')}/r/index.json`); await button('看看有什么'); await question(); await press('button[value=yes]'); await must('列出规则', async () => (await dlg.locator('.fls-ck').count()) === 2); await dlg.getByText('小溪').click(); await shot('15-repo'); await button('加入 1 条'); await question(); await press('button[value=yes]')
    check('仓库里的换掉同名的，开关和顺序不动', await until(() => disk().rules[3]?.raw.version === '1.0' && disk().rules[3].on === false && disk().rules[3].from?.includes('repo.sites.test')), disk().rules.map((x) => [x.raw.name, x.raw.version, x.on]))
    site.state.files['/r/index.json'][0].version = '1.1'; site.state.files['/r/%E5%B0%8F%E6%BA%AA.json'] = web('小溪', 'api', { version: '1.1' }); await act(rules, 'check'); check('检查更新会换上新的', await until(() => disk().rules[3].raw.version === '1.1')); await shot('16-rules')
    await act(rules, 'menu:青禾放映'); await menu('下移'); check('能排序', await until(() => disk().rules[1].raw.name === '青禾放映')); const sw = rules.locator('.fls-sw'); await sw.click(); check('能关掉自动检查', await until(() => disk().repos[0].on === false)); await sw.click()

    // ── 换个样子看 ──
    const theme = (t) => win.evaluate((t) => { const x = document.documentElement; x.dataset.mode = t; x.classList.toggle('dark', t === 'dark') }, t)
    await theme('dark'); await shot('17-rules-dark'); await go(); await left('晨雾邮局').click(); await shot('18-detail-dark'); await theme('light')
    await main.locator('[data-act=menu]').click(); await menu('观看笔记'); await must('右栏', () => win.locator('.ffl-notes').count()); await sleep(700); await shot('19-notes-open'); await fits('右栏开着的详情页')
    const compare = async (lang) => {
      await must('同一张截图和文字', restored)
      await row.scrollIntoViewIfNeeded()
      for (const mode of ['light', 'dark']) { await theme(mode); await shot(`notes-${lang}-${mode}`) }
      await theme('light')
    }
    await compare('zh')
    const folder = path.join(vault, 'Plugins', 'filifili'), md = path.join(folder, '晨雾邮局.md')
    await act(notes, 'tonote')
    await must('智库笔记引用同一张截图', () => {
      const rel = `晨雾邮局%20截图/${first.id}.jpg`
      return fs.readFileSync(md, 'utf8').includes(`![](${rel})\n\n**${first.t}** ${shotText}`) && fs.statSync(path.join(folder, decodeURIComponent(rel))).size > 0
    })
    await must('打开的正文里图片已解码', () => win.evaluate((id) => [...document.images].some((im) => !im.closest('.ffl') && im.getBoundingClientRect().width > 0 && im.naturalWidth > 0 && (im.src.includes(id) || im.closest('[contenteditable=true]')?.innerText.includes('第一封信的画面'))), first.id))
    await shot('09-shot-vault')
    await win.evaluate(() => localStorage.setItem('tangu_locale', 'en')); await win.reload(); await win.waitForSelector('.rb-space'); await go(); await win.locator('.t2sw').filter({ visible: true }).getByText('朝霧郵便局', { exact: true }).first().click(); await must('英文的片源', () => panel.getByText('Sources').count()); check('重启后选好的片源还在', await until(() => panel.getByText('青禾放映').count())); check('英文界面没有中文文案', !/[\u4e00-\u9fff]/.test((await panel.innerText()).replaceAll('青禾放映', '')), await panel.innerText()); await shot('20-en-detail')
    await act(main, 'menu'); await menu('Watch notes')
    await must('重启后找回同一条截图笔记', restored); await compare('en')
    await panel.locator('[data-act^="play:"]').click(); await question(); await sleep(300); await shootQuestion(app, path.join(RAW, '21-allow-en.png')); await press('button[value=yes]'); await plays(1, 30000); await shot('22-en-player'); await fits('右栏开着的播放页')

    // ── 记录坏了 ──
    await sleep(500); const bad = '{"v":1,"rul'; fs.writeFileSync(dataFile, bad); await win.evaluate(() => localStorage.setItem('tangu_locale', 'zh')); await win.reload(); await win.waitForSelector('.rb-space'); await go(); await left('晨雾邮局').click(); check('记录读不出来：停下说明，不画成没有规则', await until(() => panel.getByText('读不出来，所以先停住').count()) && !(await panel.getByText('还没有规则').count())); await sleep(500); check('坏文件一个字没动', fs.readFileSync(dataFile, 'utf8') === bad)
  }
}
main()
