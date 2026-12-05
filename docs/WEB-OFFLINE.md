# Web 离线阅读与退役

## 日常使用

1. 在支持 Service Worker 的浏览器打开 HTTPS 部署（本机验收可用 localhost）。打开「设置 → 综合设置」，滚动到页面最底部，等状态显示「离线阅读已就绪」。
2. 用「选择文件」导入 TXT 或 EPUB。断网关闭页面/浏览器后，在**同一网址、同一浏览器资料**重新打开，从书架继续读。需要清理资料或换机，先用「导出书库」备份；浏览器可能回收本地存储。匿名阅读不会保存书籍和进度。
3. 「新版本已准备好」表示新版资源已通过校验。正在阅读的标签仍用原版，关闭该安装路径的全部标签后，再打开网页启用新版。更新失败时不丢弃旧缓存。
4. 离线包只含运行必需资源，包括 TXT 解析、EPUB 解包和搜索 Worker、OpenCC、基础文楷子集。可选字体不要求事先下载；失去可选字体时用可用字体回退。

## Windows 双击打开 EPUB

易笺可以作为网页应用装到 Windows，有独立窗口，但仍由安装它的浏览器运行。页面样式、书架、设置与该浏览器资料内同一站点的网页版共用。换浏览器、换资料或换域名不会搬过去。

1. **安装：**在平时阅读的 Edge 或 Chrome 浏览器资料中，访问已用新版 `dist/` 部署的 HTTPS 地址。Edge 点地址栏「可安装应用」图标；Chrome 点地址栏的「安装」图标，或打开「更多 → 投放、保存和分享 → 将网页安装为应用」。在本机开发时，要验证离线应先运行 `pnpm run build`，再通过 `pnpm run preview --host localhost` 打开终端显示的地址；不要用 `pnpm run dev` 判断离线功能。
2. **先试，不改默认：**在资源管理器右键一个本地 `.epub` 文件，选「打开方式 → 选择其他应用 → 易笺 → 仅一次」。如果浏览器提示权限，选「允许」才会打开这本书；易笺只把用户选中的文件交给现有本地阅读入口，不需要访问整个文件夹，也不会修改原文件。浏览器更新文件关联声明后，可能再次询问权限。未显示易笺时，先重新在线打开已装应用，确认该站已是新版本，再到浏览器的应用管理页确认安装；也可以直接拖书打开。
3. **设为默认：**试读通过后，在同一对话框选「始终」；也可以在「Windows 设置 → 应用 → 默认应用」搜索 `.epub`，仅把该扩展名设为易笺。确认后，关闭易笺再双击 EPUB 可测试冷启动；让易笺保持打开，再打开第二本，核对是否沿用原窗口。不会接管 `.txt`，TXT 仍可在易笺内手动打开。
4. **验证离线：**先在「设置 → 综合设置」底部等到「离线阅读已就绪」。让一个未导入过的 EPUB 已经实际保存在电脑上（不要用仅联网可取的云盘占位文件），然后关闭易笺、断网、再用资源管理器打开这本书。正文和书内插图可读，才算通过。首次装应用、缓存未准备好，或浏览器数据被清除时，需先联网。断网后可选网络字体可能回退。
5. **撤回：**在 Windows「默认应用」把 `.epub` 改回原阅读器；也可以只在浏览器应用管理页（`edge://apps` 或 `chrome://apps`）卸载易笺。卸载时不要同时清除站点数据；需要清理浏览器资料前先导出书库和配置。

系统选项参见 [微软的打开方式说明](https://support.microsoft.com/en-us/accessibility/windows/use-a-screen-reader-to-explore-and-navigate-file-explorer-in-windows)、[Edge 安装](https://learn.microsoft.com/en-us/microsoft-edge/progressive-web-apps/ux)、[Chrome 安装](https://support.google.com/chrome/answer/9658361?hl=zh-Hans)及 [浏览器文件权限](https://developer.chrome.com/docs/capabilities/web-apis/file-handling#permissions_permissions_persistence_and_file_handler_updates)。

### 在 Windows 本地用候选构建验收

如果暂时访问不到预发，把完整的候选 `dist/` 目录解压到本机，用已有的 Python 3 在 PowerShell 中运行：

```powershell
Set-Location .\dist
py -3 -c "import mimetypes; from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer; mimetypes.add_type('application/manifest+json', '.webmanifest'); ThreadingHTTPServer(('127.0.0.1', 4173), SimpleHTTPRequestHandler).serve_forever()"
```

浏览器打开 `http://127.0.0.1:4173/` 并按上面步骤安装、准备离线缓存，用「仅一次」验证，避免改掉默认阅读器。等待离线就绪后，按 `Ctrl+C` 停掉服务，再验本地离线开书。这个临时站的数据与线上分开；结束后卸载临时版，不需要清线上站点数据。

## 静态站部署约定（不是线上变更）

- 用 `pnpm run build` 得到一次完整的 `dist/`，原样整体发布。根路径和诸如 `/reader/` 的子路径须带结尾斜杠；各自以对应目录作为作用域。避免在已发布目录里逐个替换文件，避免 CDN 修改 JS/CSS/HTML 字节；传输压缩可以正常使用。
- 哈希命名的 `assets/` 可长期缓存（`Cache-Control: public, max-age=31536000, immutable`）。`index.html`、`reader-sw.js`、`manifest.webmanifest` 与原路径未带哈希的 JS/JSON 等用 `Cache-Control: no-cache`，不要当成不可变文件。为 `.webmanifest` 返回 `application/manifest+json`，为脚本返回 JavaScript MIME。
- 活跃 Service Worker 用已校验的版本快照，避免页面、无哈希 Worker 和新服务器混用。它不处理未列入清单的 API、账户、书库请求或外站资源。生成的 `reader-offline-assets.json` 列出构建 ID、资源摘要和所需总字节，可用于部署核验。
- 保留 Vite 构建对旧路径 `client/src/` 中 DB/TXT Worker 的复制与 `shared/` 依赖，以及 `assets/` 中打包后的 EPUB、搜索 Worker。

## 回退到不提供离线的版本

仅在你决定退役离线功能时使用：

1. 取当前构建的 `dist/reader-sw-rollback.js`。同步准备旧版完整静态文件，并把退役脚本按**原来的 Service Worker URL**发布为 `reader-sw.js`。例如此前部署在 `/reader/`，就用 `/reader/reader-sw.js`，不要把脚本放错路径或更换作用域。
2. 等待浏览器下载退役脚本。保留正在读的标签，完成操作后关闭该路径的所有标签，再访问旧版确认已无对应注册。脚本只删除该路径属于易笺这一代 SW 的版本缓存并注销；不触碰 IndexedDB、localStorage、原件、设置、书签或同源其他路径的缓存。
3. 有些设备不会马上再次访问，保留原 URL 的退役脚本，让它们仍有机会完成注销。再次启用时用完整的新 `dist/` 及其正常 `reader-sw.js` 重新发布；不要指示读者清整站数据来回退。

## 可重跑的验收

```powershell
pnpm run build
node test/test-build-integration.mjs
$env:SIMPLE_READER_PRE_PWA_DIST = '你的旧版 dist 绝对路径'
node test/browser-offline-pwa.mjs
```

省略旧版路径时，用无离线标记的静态测试页验证注销流程；要验证真实旧版兼容，传入离线功能前的独立构建。用例以合成书、临时持久 Chrome 资料和本机服务测试根/子路径、冷断网、两标签、失败更新、退役后重新升级。移动设备和部署后的响应头仍应另验。
