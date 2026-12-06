# Changelog

All notable changes to this project will be documented in this file.

---

## [2.9.3] — 2026-12-06

- 分卷恢复按书库中仍存在的原件核对。清库或删除一本书后，旧的恢复记录不会再让缺失的分卷显示为齐全。
- 书籍已从数据库删除但浏览器无法清理附属阅读记录时，书架仍会更新，并指出哪一步没完成；真正删除失败时则保留书籍。
- 切换明暗主题不会重新套用链接的初始设置，避免覆盖本页已经编辑或导入的选项。
- 手动切换界面中英文时同步更新网页语言，让读屏使用对应语言。
- 书架详情会保持在窗口内。长文件名可滚动读全，键盘可以关闭并回到原按钮，触屏也有可点的关闭按钮。
- 在窄窗口放大系统文字或改变窗口大小时，书架仍可见，书卡会重新排列，不用刷新才能恢复。
- 复制分享链接失败时不再显示上次的「已复制」。链接会保留并被选中，方便手动复制。
- 单个或批量导入时，易笺会先验证 EPUB 再替换正在阅读的书或写入书库。损坏或误标为 EPUB 的文件会提示失败，不会挤掉当前阅读内容；同一批次里的有效书仍可导入。
- 用键盘打开书架详情时，焦点引起的小幅滚动不会关掉详情。滚出对应书卡后详情才关闭，并在需要时把焦点还给原按钮。
- 主题开关支持键盘和读屏，分享链接输入框有可朗读的名称。
- 打开链接时保留普通页面锚点和查询参数，仅清理旧版的特殊锚点。

**English**

- Multi-volume restore checks the original files that are still in the library. Clearing or deleting books no longer lets old receipts make an incomplete archive appear complete.
- The bookshelf updates after a book is deleted, even if the browser cannot clear related reading data, and tells you which step did not finish. Books remain on the shelf if deletion itself fails.
- Switching between light and dark no longer reapplies settings from the original link over settings you edited or imported on the current page.
- Changing the interface language also updates the page language so screen readers can use the chosen language.
- Book details stay within the visible window. Scroll to read a long filename, close with the keyboard and return to its button, or tap the on-screen close control.
- The bookshelf remains visible and rearranges its cards when text is enlarged or a narrow window is resized, without requiring a refresh.
- When copying a share link fails, the previous success message is cleared and the link stays available and selected for manual copying.
- SimpleReader validates EPUB files before replacing the current book or adding them to the library, whether you open one file or several. Invalid files show an error without interrupting current reading, and valid books in the same batch can still import.
- Opening book details using the keyboard no longer closes them when focus scrolls the shelf slightly. The details close when their book moves out of view, returning focus to its button when needed.
- The theme switch is accessible by keyboard and screen readers, and the share-link field has a readable name.
- Opening a link preserves its ordinary fragment and query parameters, cleaning up only the legacy special fragment.

## [2.9.2] — 2026-12-06

- 打开设置但不改动时，退出不会把链接临时指定的选项或匿名阅读状态设为默认；修改设置只保存你实际改动的选项。
- 删除书籍后，其他标签页里还在处理的旧任务不会把原件加回书库，旧页面的阅读进度和书签也不会混入重新恢复的书。
- 书库恢复可查看进度，也可停止后续导入，保留已恢复的书。导出时取消会显示已发起下载的卷数；新多卷备份可提示缺卷，原有备份仍可读取。
- 窄屏搜索可用键盘连续查看命中，分页控件不再被搜索栏挡住，退出搜索后焦点会回到正文。
- 语言下拉改为浏览器原生控件，支持键盘和读屏。按 Esc 退出设置并回到齿轮后，可以继续用方向键翻页。

**English**

- Closing Settings without making changes no longer saves temporary link options or private-reading state as your defaults. Changing a setting saves only the options you changed.
- After deleting a book, work still running in another tab can no longer bring back its original file. Reading progress and bookmarks from the old tab do not carry over when the book is restored.
- Library restore shows progress and lets you stop importing remaining books without undoing completed imports. Canceling an export reports how many volume downloads had started. New multi-volume backups flag missing volumes, and older backups still work.
- On narrow screens, keyboard focus stays with search as you move between matches, pagination remains unobstructed, and closing search returns focus to the text.
- The language setting uses a native select for keyboard and screen-reader access. After pressing Esc to close Settings and return to the gear, arrow keys can turn pages again.

## [2.9.1] — 2026-12-06

- 修复 EPUB 重排偶尔漏掉强调、链接等行内元素前后文字的问题；兼容 UTF‑16 电子书和 EPUB 2 的旧式目录。
- 空 TXT 会提示而不会卡住；带长英文前言的中文 TXT 编码识别更可靠。全书进度条可以跨分页跳转，键盘也能跳到全书首尾。
- 书库备份支持无扩展名的纯文本书籍，并会指出无法备份的条目。删除真正保存成功后才更新书架，匿名打开 TXT 不再写入带书名的来源记录。
- 修复导入设置在重启后丢失、离线缓存缺项联网后未修复的问题。改善书架键盘操作、读屏标签与书架刷新。

**English**

- Reader layout preserves text around emphasis, links and other inline elements. UTF-16 EPUB files and EPUB 2 tables of contents are handled more reliably.
- Empty TXT files show a message instead of hanging. Chinese TXT books with long English prefaces are detected more reliably. The progress control can seek across pages, including the start and end of the book.
- Library backups accept plain-text books without a filename extension and identify entries that cannot be exported. Bookshelf deletion waits for storage to confirm, and private TXT reading no longer writes filename-based source flags.
- Imported settings persist even when they match a temporary value, and verified resources fetched online can repair missing offline entries. Bookshelf keyboard navigation, accessibility labels and refresh behavior have been improved.

## [2.9.0] — 2026-12-06

- EPUB 原书排版中，PageUp / PageDown 先在当前章节内逐屏移动，到章头或章尾后才跨章；左右方向键仍用于切章，固定版式仍按原书页序翻页。
- 书内搜索把实际命中的文字滚到眼前并高亮，而不是只跳到段首。同一段的多个命中可用「上一处 / 下一处」逐个查看；作者隐藏的内容不会把你带到空白位置。
- 从目录、书内链接或搜索跳到别处后，点阅读工具栏的「返回刚才的阅读位置」可以逐次回到原处。日常翻屏不记入跳转，换书后清空。
- 保留 TXT、易笺排版和 EPUB 原书排版。已在 Chromium 和 Firefox 验证翻屏、查找、返回的连续流程；本版未重新验收 Windows 资源管理器的双击开书。

**English**

- In publisher-layout EPUBs, PageUp and PageDown move one screen at a time within a chapter before crossing to the next or previous chapter. Left and Right still change chapters, and fixed-layout books keep their page order.
- Find scrolls the actual match into view and highlights it instead of stopping at the start of a paragraph. Use Previous or Next to visit repeated matches within the same paragraph. Hidden book text no longer sends you to a blank position.
- After jumping via the contents, an in-book link, or Find, use “Back to previous reading position” in the reading toolbar to retrace your jumps. Ordinary page turns are not recorded, and this history clears when you switch books.
- TXT, reader layout, and EPUB publisher layout remain available. The page, find, and return sequence was verified in Chromium and Firefox. Opening a book by double-clicking in Windows File Explorer was not retested in this release.

## [2.8.0] — 2026-12-06

- EPUB 默认使用原书排版，保留书内样式、字体与图片。想继续用易笺的字号、段落、繁简转换或按章打开，可在「设置 → 阅读界面 → 正文」关闭「EPUB 使用原书排版」后重新打开书籍。
- 固定版式按原书页面等比缩放，书籍与窗口允许时可双页并排。原书排版也保留 EPUB 中的竖排和注音。
- EPUB 插图可单独打开，支持适应屏幕、原始大小和缩放。使用易笺排版时也会保留图组、图注、注音和表格标题。

**English**

- EPUB now uses publisher layout by default, preserving styles, fonts, and images bundled with the book. To use SimpleReader’s font size, paragraph spacing, Chinese conversion, or chapter loading, turn off “Use publisher layout for EPUB” in Settings → Reader UI → Main Content and reopen the book.
- Fixed-layout pages scale proportionally and appear side by side when the book and window allow it. Publisher layout also preserves vertical text and ruby annotations.
- Open EPUB illustrations separately to fit them to the screen, view them at actual size, or zoom in. Reader layout also preserves figures, captions, ruby annotations, and table titles.

## [2.7.0] — 2026-12-06

- Windows 桌面开书：在 Edge 或 Chrome 中把易笺安装为应用后，可从资源管理器的「打开方式」选择易笺。把它设为 EPUB 默认应用后即可双击开书；不会接管 TXT。
- 再打开一本 EPUB 时会优先复用当前窗口，沿用整本或按章设置。新书准备好才切换；如果文件损坏或无法读取，原书仍可继续读。
- 「设置 → 综合设置」最底部显示「离线阅读已就绪」后，断网也能从资源管理器打开一本从未导入过的本地 EPUB，无须先把书加入书库。

**English**

- Open EPUBs from Windows File Explorer: install SimpleReader as an app in Edge or Chrome and choose it under Open with. Set it as your default EPUB app for double-click opening. TXT associations are unchanged.
- Opening another EPUB normally reuses the current window and respects your whole-book or chapter setting. The reader switches only when the new book is ready; if it cannot read the file, the current book stays open.
- Once the bottom of Settings → General says that offline reading is ready, File Explorer can open a local EPUB even offline. The book does not have to be in your library first.

## [2.6.0] — 2026-12-05

- 「设置 → 综合设置」底部新增「备份与迁移」。书库 ZIP 保存原书、阅读进度和书签，恢复只补上缺失的书，不覆盖已有记录；字体、主题等设置通过旁边的 JSON 单独导入和导出。
- EPUB 默认整本打开。在「设置 → 阅读界面」开启「EPUB 按章打开」后，下次打开只加载当前章节；两种模式共用进度和书签，按章模式也支持跨章节文字搜索。
- TXT 和 EPUB 支持收藏并跳回原文位置。TXT 更换字号或重新分页后仍可按原文续读，旧版处理缓存会在打开书籍时更新，保留原书。
- 保留首页选书，把目录和书签收进阅读导航；手机端可直接点开搜索，正文与浮动按钮留出间距，设置支持键盘操作。
- 支持 Web 离线阅读：在支持的浏览器中等「综合设置」最底部显示「离线阅读已就绪」，即可断网重开同一地址，继续阅读已存入书架的 TXT 和 EPUB。

## [2.5.1] — 2026-11-11

- 多选 TXT 和 EPUB 时只存入书架，单选直接打开。拖放时保留当前正文，文件选择器可选 .log。
- 改进中文章回识别，支持「第一〇回」等编号，并从 EPUB 普通段落提取回目用于目录和分页。
- 快速跳转提供中英文提示，支持全角行号和百分比，并拒绝无效输入。

## [2.5.0] — 2026-11-11

- 书库为新导入的书籍分配独立 ID，同名书可共存，阅读进度彼此独立。旧书保留原件并在首次打开时重建旧缓存。
- 设置支持本地 JSON 导入与导出，替代 textdb 同步。繁简转换合并为离线 OpenCC 开关，关闭后重开书籍即可显示原文。
- TXT 改为单次 Worker 解析，优化分页计数。移除实验性自动拼接，保留滚轮翻页。日志保留空白和缩进，每页最多 500 行。
- 简化书架封面，复用同一书籍的大图对象 URL。Web 是本版发布目标，默认构建不再打包内置书。

## [2.4.0] — 2026-10-26

### 新增
- **EPUB 真实封面** — 识别 EPUB3 `properties="cover-image"` 与 EPUB2 `meta cover`，书架直接显示书籍封面图（canvas 生成兜底）
- **EPUB 目录嵌套层级** — nav/NCX 嵌套深度保留为 titles 第 5 元素，目录面板多级缩进
- **EPUB 元数据展示** — 书架详情菜单展示出版方、出版日期、分类、简介（中英文 i18n）
- **大图内存优化** — >2MB data URL 渲染时自动转 blob URL，`resetVars` 时自动释放

### 修复
- 嵌套 figure 内层 figcaption 丢失 — `querySelectorAll` 查找任意深度
- T2S 不转换图片 figcaption/alt 文本 — 新增 `_convertImageBlockText` 提取文本转换
- 搜索不匹配图片 alt/figcaption — 搜索不再跳过 image 块

### 测试
- 新增 5 项单元测试（EPUB3 封面、封面提取、无封面场景、TOC 层级 nav/NCX）

---

## [2.3.1] — 2026-10-25

### 修复（安全）
- **TXT 脚注弹窗 XSS** — TXT 脚注原文不再未转义进入弹窗 HTML；负例已双向验证（`4295252`）
- **EPUB 图片数量预算** — 新增 maxImages=2000（覆盖内联 data: URL 与 SVG），超限明确失败（`4295252`）

### 修复
- 色彩选择器实例与 document/window 监听泄漏（上游 0.12.0 无 teardown，打最小补丁并记录差异）（`b9337b5`）
- `isVariableDefined` 的 `v !== NaN` 恒真比较；字体选择器 getValue 回退死代码；章节导航 async Promise executor 吞没 rejection（`4f37eb0`）
- 跨页搜索高亮回归的固定睡眠在本机 Chrome 稳定误报——改为有界轮询（基线提交已验证非新回归）（`19d6172`）

### 工程与发布
- CNB 流水线加固：凭证经一次性 helper 不落盘、生产入口执行端分支校验、镜像固定 v1.7.3/v2.54.0、dist 记录源码 SHA（`379211c`）
- 新增 Firefox 144 真实引擎 Web 冒烟（无构建时显式 UNVERIFIED 跳过）；Safari/iOS/Android 明确未验收（`e6b4e27`）
- 新增真实双标签存储竞争回归与 removeAll 接口实测；记录 Chromium 强关滞留连接的平台事实（`8004333`）
- 同步协议边界测试固定复现（无 CAS 并发丢更新、时钟偏差获胜路径）（`48b45a6`）
- 分阶段性能基线：量化 TXT 处理超线性（10k 行 1.4s → 50k 行 ~172s，5×输入≈126×耗时；解码/分页可忽略）（`f54fddb`）
- lint 基线 383→184（0 error）；遗留问题台账 T00—T23 全量去向；vendor 文件 sha256 锚定（`4f37eb0`、`49b9af4`、`49a2773`）

## [2.3.0] — 2026-09-04

### 新增
- **EPUB 图片还原** — EPUB 内图片以 base64 data URL 内联渲染（PNG/JPEG/GIF/SVG/WebP/AVIF/BMP），支持独立图、figure+figcaption、段落内嵌图；外部图片 URL 因隐私保护不加载（`74380b8`）
- **EPUB 图片分页精确化** — 图片触发断页时断点前移到图片之前，避免图片被拦腰截断；超大图 max-height:80vh 按比例缩放（`593c8f4`）
- **EPUB 缺失图片容错** — 无法内联的图片显示虚线框占位符（含 alt 文本），不再静默丢失（`593c8f4`）
- **EPUB 样式保真** — 保留受控内联样式（text-align/text-indent/font-style/font-weight/margin），值级正则校验防 CSS 注入（`537a009`）
- **EPUB 脚注还原** — 识别 epub:type="footnote" 脚注与 noteref 引用链接，悬停显示脚注弹窗（`537a009`、`4d300b1`）
- **EPUB 跨章节链接** — 行内内部链接（#fragment / chapter.xhtml#sec）可点击跳转到对应章节位置（`4d300b1`）
- **EPUB 内联 SVG** — 内联 <svg> 序列化为沙箱 data URL 渲染（浏览器强制禁用脚本），超大 SVG 降级占位（`280dd11`）

### 修复
- 列表项 `<li>` 中图片被静默丢弃（`a6901ee`）
- 纯图片段落 `<p><img/></p>` 图片丢失（`a6901ee`）
- figure 中多个 img 只保留最后一个（`a6901ee`）
- `<picture>` 元素中图片完全丢失（`814251d`）
- manifest MIME 按 basename 匹配导致同名不同目录图片类型错误（`814251d`）
- T2S 对图片块 base64 全量转换（`814251d`）
- 搜索功能误匹配 base64 data URL 内容（`814251d`）
- 线性搜索前移断点后图片 charCount 欠计数（`d660981`）
- jump search 缺少短末页校验（`d660981`）
- CI workflow 步骤顺序错误导致 8 秒失败（`2995227`）

### 工程
- 新增 25 项 EPUB 图片单元测试（`test-epub-images.mjs`）
- EPUB_CONVERTER_VERSION 1→2→3（缓存失效）
- 多轮独立代码审查与 Bug 修复闭环

## [2.2.0] — 2026-09-02

### 新增
- **EPUB 排版保真** — 列表（项目符号 / 编号 / 嵌套）、引用块、预格式化与代码块空白、表格结构均按原书保留，不再退化为纯文本
- **EPUB 元数据提取** — 读取出版社、出版日期、语言、简介与封面（`4c870ae`）
- **EPUB 转换进度 UI** — 转换期间显示进度，大型书籍不再表现为界面无响应（`7391d50`）
- **EPUB 转换缓存** — 结果缓存，再次打开同一本书无需重新解析（`2860370`）
- **EPUB 生成封面页与结束页** — 缺失时自动生成（`f9ba927`）
- **EPUB 段落 HTML 安全渲染** — 引入 `source` 标志区分来源，EPUB 走受限 HTML 渲染、TXT 仍保持转义（`2c5ad8c`、`8f2ff47`）

### 变更
- **EPUB 分页改用 `PaginationCalculator`** — 替换原先硬编码的每页 100 行（`8631db3`）
- **EPUB 文件大小限制** — 超出限制时明确提示（`4013e41`）
- **工程工具链** — 引入 ESLint + Prettier，配置为非阻塞（`7a97c8f`）
- **CI** — 新增 EdgeOne Pages 部署工作流与 dev 分支自动同步 GitHub 镜像；重构流水线触发与权限配置；`pnpm install` 改用 corepack prepare（`359813b`、`e4773e0`、`a87edfb`、`130aa7d`、`16d8d1c`）

### 修复
- **EPUB 目录锚点** — 保留 TOC fragment 锚点，收紧 EPUB3 nav 检测（`024fa1a`）
- **EPUB 链接净化** — 净化解析后的 href，限制允许的内联属性（`5c0ce9a`）
- **EPUB 缺失文件** — 报告缺失 spine 文件并允许非 HTML fallback 项；改进缺失文件提示与标题渲染（`1d6e427`、`ac28c1f`）
- **EPUB 误识别** — 错名 `.epub` 在降级为 TXT 前先校验文本特征（`ea95976`）；超大 EPUB 的大小限制原因不再被重复通知覆盖（`31fd0fd`）；合成标题页插入后同步平移 `spineBreaks`（`642d2b8`）
- **EPUB 排版设置** — 段落间距与首行缩进对 EPUB 正文正确生效（`04da676`）
- **PWA icon 404 与 `fzskbxk` 字体加载警告**（`1089db4`）
- **安全：XSS** — 修复换行混淆 href 绕过黑名单（`3b2e627`）；中和 `TextProcessorDOM` 内容渲染中的 XSS（`00c93b1`）
- **分页崩溃** — `#handleLongChapters` 在非标题分页点崩溃（`e849e0f`）
- **`formatBytes_simple`** — 保留 `decimals` 参数并对非有限数值回退（`4e7fc1c`）

### 测试
- 新增 `test-epub-converter.mjs`（353 行）与 `test-epub-rendering.mjs`（227 行），覆盖 EPUB 转换与渲染
- `test-base-submodules.mjs` 补充 `formatBytes_simple` 导出断言

---

## [2.1.0] — 2026-07-27

### 新增
- **配置同步手动按需模式** — 设置面板新增「拉取 / 推送」按钮，显式触发同步；移除启动自动拉取、周期轮询与保存时自动推送
- **同步令牌 UI** — 令牌格式校验（字母 / 数字 / 下划线，4–64 位）+ 拉取 / 推送状态反馈

### 变更
- **自动拼接重写** — 重构为仅累积的连续滚动（accumulate-only continuous scroll）
- **构建与部署加固** — Vite 产物文件名加入内容哈希；依赖统一使用 pnpm（移除 `package-lock.json`）；Docker 改用 Caddy 静态服务并移除失效的 `:8866` 端口
- **OpenCC 本地化** — `client/lib/opencc/full.js` 改为安装时由 `opencc-js` 依赖生成本地副本（不再提交二进制；零运行时网络依赖）

### 修复
- **正则越界** — 广告过滤规则中对书名 / 作者中的正则元字符进行转义

### ⚠️ 升级注意
- **同步数据格式为 v2（字段级时间戳），与 1.x 客户端不兼容** — 多设备请统一升级到 ≥2.0.0，旧客户端读取 v2 数据会失败
- **v1 → v2 破坏性变更** — 服务端已归档（`archive/server/`），镜像从 Node+Express+Prisma 后端变为 Caddy 静态前端；旧版书架数据与登录体系不再可用。详见 README「v1 → v2 迁移说明」

---

## [2.0.1] — 2026-07-01

### 修复
- **T2S Pro 模式设置互斥竞态条件** — `SETTINGS_SCHEMA` 中 `t2s_lite` 排在 `t2s_pro` 之前，导致 `saveSettings()` 遍历时 `t2s_lite` 的 `onApply` 在 `t2s_pro` 持久化之前将其覆盖。新增 `mutualExclusiveWith` 声明式互斥机制 + 预处理阶段自动同步 DOM 状态
- **OpenCC CDN 被浏览器跟踪防护拦截** — Edge/Chromium 的 Tracking Prevention 阻止 jsDelivr CDN 请求。下载 `opencc-js@1.3.2` UMD bundle（~1.15MB）至 `client/lib/opencc/full.js`，切换为本地静态加载，完全消除第三方网络依赖
- **T2S 渲染时序：转换在内容显示之后才执行** — 三个文件打开路径均存在 `showContent()`/`reader.showCurrentPageContent()` 在 T2S Hook 之前调用的问题，用户首次打开书籍看到的是未转换的繁体文本，需要刷新才能看到简体。修复后 Hook 在四个关键点均先于渲染执行（初始块、剩余内容合并、书架重开、EPUB 打开）
- **T2S 剩余内容工作线程覆盖已转换数据** — 大文件处理时，剩余内容工作线程返回后 `CONFIG.VARS.FILE_CONTENT_CHUNKS` 被原始数据覆盖，触发 UI 重渲染显示繁体

### 变更
- **OpenCC 从 CDN 迁移至本地** — `t2s-opencc.js` 移除动态 `import()` 路径和 CDN URL，简化为纯 `<script>` 标签注入本地文件，消除 CDN 可用性、CSP、Tracking Prevention 等外部依赖风险

### 测试
- `test-opencc-cdn.mjs` 从 CDN URL 验证重写为本地文件完整性验证（文件存在、大小 ≥500KB、包含 OpenCC 全局赋值）
- `test-t2s.mjs` 核心 19 个繁简转换测试持续通过

---

## [2.0.0] — 2026-06-30

### 新增
- **繁简转换 (T2S)** — 内置 OpenCC 繁简映射表 2928 对，支持轻型模式（本地映射表，零网络）和重型模式（OpenCC JS 完整版 CDN，覆盖全部异体字）
- **排版预设系统** — 6 种内置预设（默认/阅读/简洁/护眼/杂志/代码），支持 URL 参数 `?scheme=0/1/Name` 切换，先预设后 URL 参数叠加
- **构建预分页** — 构建时自动对 `books/` 目录下的 EPUB/TXT 执行预分页，输出结构化 JSON，浏览器端零开销加载
- **配置同步** — 跨设备配置同步引擎：`pullOnBoot` 非阻塞加载、`mergeSyncedConfig` 自动过滤未知键、`_userInteracted` 防护防止覆盖用户本地修改
- **生产构建优化** — Vite 构建自动将 Worker 依赖复制到 `dist/`，修复 CSS 路径回退和 Worker URL 解析

### 修复
- OpenCC CDN URL 指向 `opencc-js@1.1.7`（HTTP 200 验证通过）
- 锬 等占位映射仅保留 1 个（錟→锬），其余 2927 对均为有效映射
- Auto-detect 模式下正确处理 `processedLines` 对象行的采样和转换
- EPUB 预分页兼容 Node.js（添加 `linkedom` DOMParser polyfill）
- settings 对象从 `settings.js` 模块正确导出
- 配置同步引擎消除未知键反馈回路
- 多轮/重型 T2S 模式下 `getSheet("t2s")` 返回 null 的生产构建回退
- 排版预设键名匹配 schema（`infinite_scroll_mode` 等）

### 测试
- 新增 T2S 转换单元测试 39 个用例，覆盖常见繁体字和边界场景
- 新增排版预设单元测试 36 个用例，覆盖预设工厂、URL 参数覆盖
- 新增预分页单元测试 9 个用例，覆盖 EPUB/TXT 产出格式
- 新增配置同步单元测试 38 个用例
- 新增 Worker 构建解析测试 9 个用例
- 全量测试 285 个断言，11 个测试文件，100% 通过

---

## [1.7.0] — 2026-06-29

### 新增
- **URL 设置覆盖** — 通过 URL query 参数（如 `?light_mainColor_active=%23314874&show_helper_btn=0`）临时覆盖任意设置，不写入 localStorage。支持所有设置类型：checkbox、range、color、select
- **分享配置 URL** — 设置菜单「常规」标签页新增「分享配置」区块，一键复制当前配置的 URL 链接，支持分享给他人或给自己换设备使用
- **CI 自动测试** — 新增 GitHub Actions workflow，push/PR 自动运行单元测试

### 修复
- checkbox URL 参数解析：`0`/`no`/`off` 正确解析为 `false`（此前为 truthy 字符串）
- `ui_language=auto` 语义在 URL 覆盖后保留，分享链路上不丢失
- URL 覆盖后隐藏设置（如 `light_mainColor_inactive`）重新计算派生值
- 颜色/范围/下拉选择 URL 参数经过 schema 校验，拒绝非法值
- 分享 URL 复制按钮在设置菜单内切换语言时实时刷新标签
- 复制按钮快速连点不再卡在「✓ 已复制」状态
- 分享 URL 保留原始 URL 中的 hash 和非设置参数（如 `?book=xxx`）
- 生成 URL 跳过隐藏设置、优化 O(n²) 查找为 O(n)
- 设置菜单关闭时不再刷新分享 URL

### 测试
- 新增 `parseURLSettings` 单元测试 39 个用例，覆盖所有类型分支（checkbox/range/color/select/hidden/边界）
- 新增 `refreshShareButtonLabels` 单元测试 6 个用例
- 测试代码从生产模块直接导入，非 copy-paste

---

## [1.6.12] — 2026-06-29

### 新增
- 匿名模式标识、警告文案优化
