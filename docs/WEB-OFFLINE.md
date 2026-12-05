# Web 离线阅读与退役

## 日常使用

1. 在支持 Service Worker 的浏览器打开 HTTPS 部署（本机验收可用 localhost）。打开「设置 → 综合设置 → 备份与迁移 → 书库管理」，等状态显示「离线阅读已就绪」。
2. 用「选择文件」导入 TXT 或 EPUB。断网关闭页面/浏览器后，在**同一网址、同一浏览器资料**重新打开，从书架继续读。需要清理资料或换机，先用「导出书库」备份；浏览器可能回收本地存储。匿名阅读不会保存书籍和进度。
3. 「新版本已准备好」表示新版资源已通过校验。正在阅读的标签仍用原版，关闭该安装路径的全部标签后，再打开网页启用新版。更新失败时不丢弃旧缓存。
4. 离线包只含运行必需资源，包括 TXT 解析、EPUB 解包和搜索 Worker、OpenCC、基础文楷子集。可选字体不要求事先下载；失去可选字体时用可用字体回退。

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
