
> 2026-11-11 重构：Web 为主线；本地设置文件替代 textdb，单一离线 OpenCC 开关。新导入书籍使用独立 ID，同名书不覆盖，缓存保留原文。更改转换开关后重新打开书籍生效。构建不再自动打包 books/；`pnpm run preprocess-books` 仅为显式离线工具。实施与限制见 [重构记录](docs/DEV-REFACTOR-PLAN-2026-11-11.md)。
<!-- markdownlint-disable MD033 MD041 -->
<div align="center">

<a href="https://reader.yijian.app" target="_blank">
    <img height="150" src="assets/0_logo.png" alt="易笺 Logo" />
</a>

<br>

<a href="https://opensource.org/licenses/MIT" target="_blank">
    <img src="https://img.shields.io/badge/License-MIT-yellow.svg" alt="License: MIT">
</a>

<br/><br/>

<a href="README.md">中文</a> | <a href="README_EN.md">English</a>

</div>

易笺是一款简单纯粹的 TXT/EPUB 阅读器，让朴素的纯文本书籍拥有精致优雅的阅读体验。

本项目基于 [henryxrl/SimpleTextReader](https://github.com/henryxrl/SimpleTextReader)（原版）和 [cataerogong/SimpleTextReader](https://github.com/cataerogong/SimpleTextReader)（增强版）开发，整合了两者的功能并新增了 EPUB 支持、无限滚动易触发模式、匿名模式等特性。

![主界面](assets/0_intro_zh.png)

### EPUB 原书排版与易笺排版

在「设置 → 阅读界面 → 正文」找到 **EPUB 使用原书排版**。更改后重新打开 EPUB 即可切换，不需要重新导入。

- **原书排版**：希望保留书里的字体、插图大小、图文布局时使用。优先使用 EPUB 自带的样式和本地资源；固定版式按作者画布等比缩放；书籍的左右页设置和窗口空间允许时自动并排，否则显示单页。书内脚本不会运行，外部资源不会自动加载，不支持加密正文。
- **易笺排版**：关闭此开关，用易笺的主题、字号、段落和繁简转换设置阅读。也可以在同一位置启用 **EPUB 按章打开**，只加载当前章节，而不是整本加载。想弹出脚注、或者原书排版打开失败时，切回这种排版再打开。
- **插图太小**：看到图片上的放大镜时，点击可看大图，切换「适应屏幕」和「原始大小」，也可继续缩放。键盘聚焦图片按 Enter 打开，Esc 关闭后回到阅读处。要放大整个固定版式页面，先聚焦页面，再按 `+` 或 `-` 缩放，按 `0` 恢复适应窗口。

### TXT 与日志续读（本地 Web）

TXT 与日志续读保存原文行位置，不依赖当时是第几页。改字号或更换分页方式后，重新打开仍回到同一正文位置。旧版记录保留；旧缓存第一次打开会从原件生成新位置，书架和原件都不必搬迁。日志仍保留空行与缩进，按物理行续读。

### Web 离线阅读

在支持的浏览器里等「设置 → 综合设置」最底部显示「离线阅读已就绪」，然后可断网打开同一网址，继续读已放入书架的 TXT、EPUB。新版下载后不打断正在阅读的标签。静态部署、保留数据的回退与实际验收见 [离线阅读文档](docs/WEB-OFFLINE.md)。

### Windows 双击打开 EPUB

用 Edge 或 Chrome 安装 HTTPS 版易笺后，在资源管理器右键一本 `.epub`，选「打开方式 → 选择其他应用 → 易笺 → 仅一次」试读。确认后再设为默认，即可双击打开。首次可能需要允许读取你打开的文件；不会接管 TXT。安装、断网验证和撤回步骤见 [Windows 双击打开 EPUB](docs/WEB-OFFLINE.md#windows-双击打开-epub)。

### 本地书签

阅读时用右下角「书签 → 添加当前位置」记住当前可见的正文。TXT 改字号、分页后可跳回原段；EPUB 可跨章跳转。同名的两本书各有自己的书签。用 Tab、Enter 或空格也能操作；匿名阅读不显示、不保存书签。书库 ZIP 可将书签随缺失的新书恢复，但不覆盖仍在书架上已修改或清空的书签。

### 书库备份与恢复（本地 Web）

1. 在「设置 → 综合设置 → 备份与迁移 → 书库管理」选「导出书库」，逐卷下载所有 ZIP。每卷最多 256 本、原件合计不超过 128 MiB。单本超过 128 MiB 时会在提供第一卷前停止，列出文件名；请另外保存该原件，不要把部分下载当成完整备份。
2. 在目标浏览器打开同一设置页，选「导入书库备份」，逐卷选择 ZIP，然后从书架打开一本书核对。ZIP 包含原始文件和已有的阅读进度、位置、书签数据；不含全局设置、自定义字体。ZIP 未加密，里面的书和阅读记录属于个人资料。
3. 重复恢复同一包、先后恢复不同日期的新格式备份，均按书的持久身份处理，不按文件名或内容合并。同名、甚至内容也相同的两本独立导入仍是两本。相同身份及内容跳过，不覆盖本机较新进度、已清空的记录或书签；身份相同但内容不同则报告失败，原件和记录原样保留。恢复是补充缺书，不是用备份覆盖现状。只想取出另一份较新的进度时，用新的浏览器资料单独恢复该卷，避免修改日常书库。
4. 兼容旧 v1 ZIP。旧格式没有跨导出的持久身份，只能识别同一份旧包的重复恢复；两份独立生成的旧包不能可靠互认，不会按名字猜测合并。同一组内的「配置文件」导入和导出界面与阅读偏好的 JSON，不包含书籍、进度和书签；字体请保留原始字体文件。


## 功能来源说明

本项目的功能来自三个部分，下面逐一标注来源：

### 原版功能（henryxrl）

原版 [henryxrl/SimpleTextReader](https://github.com/henryxrl/SimpleTextReader) 提供的核心功能：

1. 支持自动识别文件编码，以单次 Worker 解析完成导入；耗时取决于内容和设备
2. 中英文小说名、作者名自动识别（`《书名》作者：作者名.txt`、`书名.[作者].txt`、`Bookname by author.txt`）
3. 中英文标题正则自动识别，支持 `[::]` 手动标记标题行
4. 自动抓取脚注（① 到 ㊿）
5. 界面语言随文件自动切换（中/英）
6. 自动去除文字广告
7. 自动制作扉页与藏书章
8. 自动储存阅读进度（精确到行）
9. 书架功能，自动生成书籍封面
10. 最多 3 种自定义字体（TTF/OTF）
11. 十二款网络字体（需联网）
12. 暗黑模式、PWA 支持
13. 无限滚动模式（滚到底/顶后继续滚动翻页）
14. 设置菜单（字体大小、行高、主题颜色等）
15. 浏览器历史导航

**浏览器插件**（Chrome / Firefox / Edge）为 henryxrl 原版发布，版本号 v1.6.9.5：

本 fork 的主线只发布 Web。旧扩展构建工具保留供本地兼容排查，不随 Web 发版。

- [Chrome 插件](https://chrome.google.com/webstore/detail/%E6%98%93%E7%AC%BA/dbanahlbopbjpgdkecmclbbonhpohcaf)
- [Firefox 插件](https://addons.mozilla.org/zh-CN/firefox/addon/yijian/)
- [Edge 插件](https://microsoftedge.microsoft.com/addons/detail/pabihehbdhldbdliffaddllmjlknmpak)

### 增强版功能（cataerogong）

来自 [cataerogong/SimpleTextReader](https://github.com/cataerogong/SimpleTextReader) 的增强特性：

1. **分页阅读 / Paginated reading**：保留滚轮翻页；实验性自动拼接已退役。
2. **全文搜索**：按 `F` 打开，默认按输入的文字原样查找；需要利用表达式时勾选「正则表达式」。向前/向后搜索会回绕，`Esc` 取消并关闭。
3. **快速跳转**：按行号或百分比跳转。快捷键 `G`
4. **日志模式（Log Mode）**：为 `.log` 文件提供简化渲染——跳过标题检测和文本优化，保留空行及缩进，每页最多 500 个物理行
5. **进度条**：侧边栏垂直滑块，支持快速导航，用于分页阅读
6. **行号显示**：所有内容元素带 `data-line-num` 属性，通过设置开关切换
7. **阅读器模式设置**：自动/书本/日志三种模式可选

### 本项目新增功能

本仓库（sixiang-world）在上述基础上新增：

1. **EPUB 格式支持**：原书排版读取书内的文档、样式和资源；易笺排版将内容转换后使用易笺的阅读设置。两种排版都保留原始文件
2. **EPUB 阅读顺序**：按书籍声明的顺序阅读；易笺排版可选择整本或按章打开
3. **EPUB 目录映射**：NCX/TOC 条目映射到行号，侧边栏可点击跳转
4. **EPUB 书架持久化**：EPUB 文件可保存到书架，支持重新打开时恢复进度
5. **EPUB 语言检测**：自动识别 EPUB 语言并切换界面
6. **EPUB 图片**：从书内读取图片，不自动加载外部图片。易笺排版保留安全的作者图片尺寸、常见 SVG 图组与图注，缺失图片显示占位提示
7. **EPUB 样式保真**：保留受控内联样式（text-align/text-indent/font-style/font-weight/margin），值级正则校验防 CSS 注入
8. **EPUB 脚注还原**：易笺排版识别 `epub:type="footnote"` 脚注与 `noteref` 引用链接，可弹出注释
9. **EPUB 跨章节链接**：行内内部链接（`#fragment` / `chapter.xhtml#sec`）可点击跳转到对应章节位置
10. **EPUB 内联 SVG**：内联 `<svg>` 元素序列化为沙箱 data URL 渲染（浏览器强制禁用脚本），超大 SVG 降级占位
11. **无限滚动修复**：原版 `isActivelyScrolling` 判断条件过严（deltaY < 20），实际鼠标滚轮无法触发翻页。改为超时机制——阈值达到后 300ms 无新滚动事件即自动翻页
12. **无限滚动易触发模式**：降低翻页阈值（1200 → 400），配合无限滚动使用，翻页更丝滑。**推荐与无限滚动同时开启**
13. **匿名模式**：开启后打开的书籍不会出现在书架上，适合临时查看文件
14. **显示书名开关**：可关闭浏览器标签页中的书名显示，始终显示「易笺」

### 推荐翻页设置

> **推荐使用「无限滚动」+「让无限滚动更容易触发」**，两功能配合翻页更丝滑。
> Auto-Join 已退役；滚轮翻页仍保留。

### 界面优化

- 移除设置面板中「排版模式」「自动拼接」「显示行号」三项的冗长描述文字，界面更简洁
- 「连续滚动」更名为「自动拼接」
- 设置面板新增「让无限滚动更容易触发」「显示书名」「匿名模式」等开关
- 无限滚动下方新增功能说明文字

## 使用

### 添加书籍

将 **TXT 或 EPUB 文件**拖入界面，或双击界面选择文件。单选直接打开，多选只存入书架，可稍后逐本打开。批量导入需要启用书架并关闭匿名模式。

### 书架管理

- 点击封面打开书籍
- **Alt/Option + 点击** 强制重新处理
- 顶部筛选栏过滤书籍，支持批量或单本删除

### 阅读功能

- 左侧目录跳转章节
- **← → 方向键** 翻页，或开启无限滚动模式（推荐同时开启「让无限滚动更容易触发」，翻页更丝滑）
- **Page Up / Page Down**：原书排版 EPUB 中逐屏阅读，在章首或章末再按一次才跨章；固定版式按页或跨页翻阅。TXT 和易笺排版仍跳转上/下一章。
- **F 键** 全文搜索，**G 键** 快速跳转
- **Esc** 返回书架

### 进阶使用（修改 TXT 源文件）

#### 手动标记标题

在任意行首添加 `[]` 标记，指定为标题行：

```txt
[::] 写在故事的最后
```

#### 使用脚注

插入 ① 到 ㊿ 引用脚注，脚注行以对应数字符号开头：

```txt
北冥①有鱼，其名为鲲②。
①北冥：北海，因海水深黑而得名。
②鲲（kūn）：本义鱼子，小鱼。
```

## Docker 部署

v2 镜像仅含静态前端（Vite 构建产物 `dist/`），由 Caddy 静态服务，暴露 `:80`。先从仓库根构建镜像：

```bash
docker build -t simplereader .
```

基础运行（映射到宿主 8866）：

```bash
docker run -d --name simpletextreader \
-p 8866:80 \
--restart unless-stopped \
simplereader:latest
```

挂载本地图书库目录（`books/` 是 Caddy 静态服务的卷）：

```bash
docker run -d --name simpletextreader \
-p 8866:80 \
-v /path/to/your/books:/srv/books \
--restart unless-stopped \
simplereader:latest
```

> 注：原版 `henryxrl/simpletextreader` 镜像基于 v1（Node + Express + Prisma 后端，`:8866`），**与本 fork 的 v2 静态镜像不兼容**，请使用上述自建镜像。

## URL 参数（调试用）

在 URL 末尾添加 `?param`，多个参数用 `&` 连接：

| 参数 | 说明 |
|---|---|
| `no-bookshelf` | 禁用书架 |
| `no-settings` | 禁用设置菜单 |
| `no-fast-open` | 禁用快速打开（等处理完再显示） |
| `no-pagebreak-on-title` | 按行数分页而非按章节 |
| `always-process` | 强制每次打开都重新处理 |
| `print-db` | 打印数据库内容 |
| `upgrade-db` | 手动升级数据库 |

---

## 开发

本项目使用 **Vite** 作为构建工具，**pnpm** 作为包管理器。

```bash
# 安装依赖
pnpm install

# 启动开发服务器（默认端口 3000）
pnpm run dev

# 生产构建（输出到 dist/）
pnpm run build

# 运行自动发现的 Node 行为回归
pnpm run test
```

### 完整验证与修复说明

需要 Node 22+、项目锁定的 pnpm 9.12.0、Python 3 和 Chromium。
`pnpm exec playwright-core install --with-deps chromium` 可安装测试浏览器，
也可通过 `CHROMIUM_EXECUTABLE_PATH` 使用环境已有的 Chromium。

```bash
pnpm run validate        # lint + 增量语义检查 + build + Node/浏览器/Python回归
```

审查修复记录、兼容风险与已知限制见 [实施记录](docs/REFACTOR_PROGRESS.md)，
各审查问题的最终去向与遗留开放项见 [遗留问题台账](docs/ISSUE-LEDGER.md)。
[性能基准](docs/PERFORMANCE_BASELINE.md) 区分实测与未承诺的流式/内存优化；
[扩展验收](docs/EXTENSION_TESTING.md) 仅供旧扩展兼容排查；
[Docker 构建](docs/DOCKER_BUILD.md) 保留 TLS 校验并支持可选可信代理 CA。

### 项目结构（v2 重构）

```
client/
  src/                      # 源码（ES modules）
    app.js                  # 应用入口
    init-webpage.js         # 页面初始化（语言/主题/SVG 图标）
    config/                 # 配置常量、运行时变量、Schema
    core/                   # 预设、配置文件及其他核心逻辑
    components/             # 可复用 UI 组件
    modules/
      reader/               # 阅读器核心（分页、脚注、搜索、跳转）
      bookshelf/            # 书架管理
      settings/             # 设置（状态管理 + Schema + 字体基线）
      font/                 # 字体池
      file/                 # 文件处理与编码检测
      text/                 # 文本处理
      database/             # IndexedDB 存储
      epub/                 # EPUB 解析与转换
    utils/                  # 工具函数
      base/                 # 基础工具（颜色、DOM、格式、路径等）
      helpers/              # 功能模块帮助函数
    styles/                 # CSS（variables.css, main.css, reader.css 等）
  lib/                      # 第三方库（jQuery, tippy, JSZip, jschardet…）
  fonts/                    # 字体文件
  images/                   # 图片资源
  manifests/                # 浏览器扩展清单（Chrome / Firefox / PWA）
shared/                     # 前后端共享的核心逻辑
archive/                    # 历史存档（server/, debug/ 等）
test/                       # Node/浏览器行为回归（自动发现）
```

## v1 → v2 迁移说明（破坏性变更）

本版本（v2.0.0 起）是一次重大重构，**不向后兼容 v1**。升级前请阅读以下要点：

1. **服务端已废弃**：原 `server/`（Node + Express + Prisma，含 `/api/library/*`、`/api/auth/*`、登录体系与书架数据库）已归档至 `archive/server/`。**v2 镜像仅为静态前端**（Vite 构建产物），由 Caddy 或任意静态服务器托管。旧版部署在服务器端的书架数据**没有迁移脚本**，升级后需重新导入书籍。
2. **本地配置文件**：在设置中导出或导入 JSON，可将阅读偏好带到另一台设备。旧 textdb 配置不会自动下载，也不会被删除；配置文件不包含书籍、字体文件或旧同步令牌。
4. **`isOnServer` 已废弃**：客户端不再有「书籍在服务器上」的概念，旧数据兼容字段仍保留，当前不提供服务端书库。

升级建议：重新构建镜像（不要对旧 `:latest` 直接覆盖到不兼容环境），导出本地书籍备份后再升级。

---

### 本项目仅用于学习交流使用，请勿用于商业用途
