# 片源

[Filifili](https://github.com/Changan-Su/forsion-plugin-filifili) 的拓展。按你自己添加的规则，到你允许的网站搜一部番，选好片源后在 Forsion 里播放，看完自动记进度。

**它不带任何规则，不推荐网站，也不预填网址。** 规则指向别人的网站，上面的视频可能没有授权，能不能看由你自己判断。

## 怎么用

要先装 Filifili 0.4.0 以上，和带有网站许可、视频播放接口的 Forsion 桌面版。只在桌面版能用。

1. 打开 Filifili 里的一部番，中间多一块「片源」，点「添加规则」。
2. 粘贴规则内容，或从文件导入，或填一个规则仓库的网址再挑要用的。认 Kazumi 的规则格式，级别到 10。
3. 点「下一步」，Forsion 弹出一个窗口，列出这些规则要访问的网站。勾上愿意给的，点允许。
4. 每个网站一行搜索结果。名字一样的直接点「用这个」，有好几个的点「看结果」挑。选好会记住。
5. 点「播放第 N 集」，或分集里每一行后面的播放键。视频常放在另一个网址，第一次播放时会再问一次；勾上「以后这个网站的视频放在别的地址，也直接播放」，以后就不再问。
6. 播放页右边选集、换线路。支持截图的版本会在下方显示「截图记一笔」，把当前画面和时间交给 Filifili 的观看笔记。点笔记里的时间，跳到对应集数和时间点。放到 92% 或放完，就告诉 Filifili 记成看过，可以撤销。没放完的下次接着上次的位置放。

点播放页或规则页左上角的返回按钮，回到刚才那部番。播放页会记住没看完的位置。

**连接测试**　播不了或搜片源失败时，点「测试这个网站」。也可以在片源规则页点「测试」或「全部测试」。「全部测试」只测启用的规则。停用的规则可以单独测。能找到当前或最近看过的番名时，打开窗口就开始测。没有番名就先填一个，也可以换个名字再测。试播用第一条线路的第 1 集，没有就用第一项。要人工验证时，点「去验证」，验证后关掉验证窗口就会接着测。

试播不记进度，不改选好的片源和播放位置。测试时给出的网站许可会保存。点「停止」或关掉测试窗口，播放器会关闭，已经发出的请求会等它自己结束。规则列表显示最近一次搜索或测试的结果。「复制结果」会复制各步用时、错误码、状态码和插件版本，网址只留主机名。

**片源规则页**：从「片源」右上角的齿轮进去。顺序就是搜索的顺序，每条能停用、上移下移、删除。打开过片源之后，规则仓库每天自动检查一次更新，可以关掉。规则更新后换了网站，要重新允许才会访问。

**收回许可**：设置 → 插件 → 片源，每个网站后面有「收回」，当场生效，正在放的也会断。

## 做不到的

- 有加密保护（DRM）的视频、要登录才能看的视频。
- 网站的人工验证要你自己在弹出的窗口里做，拓展不代做。验证的结果只在这次运行里有效。
- 规则里的「去广告」不起作用，视频里夹的广告会照放。
- 不下载，没有弹幕，手机上不能用。

## 数据

规则、选好的片源和播放位置都在这台电脑的 `plugins-data/filifili-sources.json`，不同步。网站许可由 Forsion 另外保存，卸载拓展时清掉。

读不出来时停下来提示，不当成空的，也不写回去。每次改动都先重新读一遍，再在上面改。

拓展不写 Filifili 的记录。看完一集只发一个事件，由 Filifili 自己记。事件的约定写在 Filifili 说明的「给拓展的约定」。

## 联网

只访问你允许过的网站，都经 Forsion 的主进程发出，带的是网站自己需要的来源网址，不带你的账号。规则里写的程序不会执行，选择器算太久会停下。

## English

An add-on for Filifili. It uses rules you add yourself to search websites you allow, plays the source you choose inside Forsion, and records what you finished. **It comes with no rules, recommends no websites and fills in no addresses.** Rules point to websites run by others whose videos may not be authorized. Decide for yourself whether to watch.

- Needs Filifili 0.4.0 or later and a Forsion desktop version with website permissions and video playback for plugins.
- Open a show in Filifili and choose **Add rules**. Paste rules, import a file, or enter a repository's address. The Kazumi rule format works up to level 10.
- Forsion asks which websites to allow. Take one back in Settings → Plugins → Sources; it applies at once.
- Choose a source and play. Video is often at another address, so you are asked once more the first time.
- When the player supports capture, choose **Capture a note** below it to send the current frame and time to Filifili watch notes. Select a time in a note to jump to that episode and position.
- An episode counts as watched at 92% or at the end, and you can undo it. Unfinished episodes resume where you stopped.
- Use the back button in the player or the rules view to return to the show. The player saves your position.
- If a search or playback fails, choose **Test this website**. In **Source rules**, choose **Test** or **Test all**. **Test all** checks only enabled rules. You can test a disabled rule on its own. If the current or most recent show has a title, testing starts when the dialog opens. Otherwise, enter a title. You can change it and test again. The preview uses episode 1 on the first line, or the first item if episode 1 is missing. If the site asks for verification, choose **Verify** and close the verification window when done to resume the test.
- Tests leave your progress, source choice and playback position alone. Website permissions you grant during a test are saved. Choose **Stop** or close the dialog to stop playback. Already sent requests finish on their own. Each rule shows the latest search or test result. **Copy results** includes step times, error and status codes, and the plugin version. Only host names are included from URLs.
- It can't play DRM-protected video or video behind a sign-in. You complete a website's own check yourself. No ad removal, downloads or danmaku, and no phone support.
- Rules, chosen sources and positions stay on this computer.

## 开发

`main.js` 直接运行，不用构建：前半是纯函数，`/* @@HOST */` 之后接宿主。

```bash
node check.mjs                                            # 规则引擎和数据，几秒
GENESIS_DESKTOP=<desktop 检出> node test/xpath-browser.mjs  # 选择器和浏览器自己的逐条比
sh install.sh dev                                         # 装进 ~/.forsion-dev
```

`test/ui.cjs` 在隔离的 Forsion 里对着本机的假网站从加规则走到看完，用法写在文件开头。

规则引擎是照规则文件的字段自己写的，没有用 Kazumi 的代码。许可证：Apache-2.0。
