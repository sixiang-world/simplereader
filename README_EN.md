
> 2026-11-11 重构：Web 为主线；本地设置文件替代 textdb，单一离线 OpenCC 开关。新导入书籍使用独立 ID，同名书不覆盖，缓存保留原文。更改转换开关后重新打开书籍生效。构建不再自动打包 books/；`pnpm run preprocess-books` 仅为显式离线工具。实施与限制见 [重构记录](docs/DEV-REFACTOR-PLAN-2026-11-11.md)。
<!-- markdownlint-disable MD033 MD041 -->
<div align="center">

<a href="https://reader.yijian.app" target="_blank">
    <img width="200" src="assets/0_logo.png" alt="SimpleTextReader Logo" />
</a>

<br/>

<a href="https://opensource.org/licenses/MIT" target="_blank">
    <img src="https://img.shields.io/badge/License-MIT-yellow.svg" alt="License: MIT">
</a>

<br/><br/>

<a href="README.md">中文</a> | <a href="README_EN.md">English</a>

</div>

SimpleTextReader is a clean, elegant TXT/EPUB reader that enhances plain text books with a refined reading experience.

This project is based on [henryxrl/SimpleTextReader](https://github.com/henryxrl/SimpleTextReader) (original) and [cataerogong/SimpleTextReader](https://github.com/cataerogong/SimpleTextReader) (enhanced fork), combining features from both and adding EPUB support.

![Main UI](assets/0_intro_en.png)

### Publisher layout and reader layout for EPUB

In **Settings → Reader UI → Main Content**, choose **Use publisher layout for EPUB**. Reopen the EPUB to apply the change. There is no need to import it again.

- **Publisher layout** uses the book’s styles and bundled assets to preserve its typography, illustration sizes, and layout. Fixed pages scale to the author’s canvas. Facing pages appear together when both the book and the window allow it; otherwise the reader shows a single page. Book scripts do not run, remote assets are not fetched automatically, and encrypted text is not supported.
- **Reader layout** uses SimpleReader’s theme, font sizing, paragraph settings, and character conversion. With publisher layout off, **Open EPUB chapter by chapter** loads only the current chapter instead of the whole book. Switch back to reader layout for footnote pop-ups or if publisher layout cannot open a book.
- **See a larger illustration**: use the magnifying-glass button where it appears on the image. Choose **Fit to screen** or **Actual size**, or zoom manually. Press Enter on a focused image to open it, and Esc to return to reading. To zoom an entire fixed-layout page, focus the page and press `+` or `-`. Press `0` to fit it again.

### TXT and log resume

TXT and log books save a source line rather than relying on the current page number. Reopening after a font or pagination change returns to the same text. Old cached books rebuild their derived position data from the untouched original and keep legacy progress. Logs preserve indentation and blank physical lines.

### Offline web reading

Wait for **Ready for offline reading** before disconnecting. Reopen the same URL in the same browser profile to continue reading stored TXT and EPUB books. Updates wait until all reader tabs for that path are closed. See [offline deployment and retirement](docs/WEB-OFFLINE.md) for build, rollback and verification instructions.

### Open EPUB files from Windows

Install the HTTPS version of the reader as an app in Edge or Chrome. In File Explorer, right-click an `.epub` file, choose **Open with → Choose another app**, select the installed reader, and select **Just once** to try it. Make it the default only if you want double-click to open it. Allow file access if prompted. TXT associations are unchanged. See [installation, offline checks, and undo](docs/WEB-OFFLINE.md#windows-双击打开-epub) (Chinese).

### Local bookmarks

Open **Bookmarks** at the bottom right and choose **Bookmark this position** to save the visible passage. TXT bookmarks survive pagination changes and EPUB bookmarks can jump between chapters. Same-name books keep separate bookmarks. Use Tab and Enter or Space to operate the controls. Anonymous reading does not expose or save bookmarks; library ZIP restore brings them back only when adding a missing book.

### Web library backup and restore

Open **Settings → General → Library management**, choose **Export library ZIP** and download every ZIP volume. A volume holds up to 256 originals and 128 MiB of original bytes. An individual original larger than 128 MiB blocks export before the first download; save it separately. On the destination browser, return to the same panel and choose **Restore library from ZIP**, import each volume, and open a restored book. The unencrypted archive contains originals and any saved reading progress, source positions and bookmarks, not global settings or custom fonts.

Restore adds missing books only. Across separate v2 exports a book keeps its identity; distinct imports remain distinct even if their names and bytes match. An existing identical original keeps all local progress and bookmarks (including cleared state). Different content under the same identity is reported without overwriting anything. To open the progress saved in a newer archive without changing your current shelf, restore that volume in a fresh browser profile. V1 ZIPs still restore, but separately generated v1 exports have no common book identity and cannot safely be deduplicated.


## Feature Origins

Features in this project come from three sources:

### Original Features (henryxrl)

Core features from [henryxrl/SimpleTextReader](https://github.com/henryxrl/SimpleTextReader):

1. Instant large file opening with automatic encoding detection
2. Auto detection of book title and author name (`《书名》作者：作者名.txt`, `Bookname by author.txt`, etc.)
3. Automatic chapter title detection via regex; manual marking with `[::]`
4. Auto extraction of footnotes (① to ㊿)
5. UI language auto-switches based on file content (Chinese/English)
6. Automatic ad removal from text
7. Auto-generated title page with book seal stamp
8. Reading progress saved automatically (per-line precision)
9. Bookshelf with auto-generated cover art
10. Up to 3 custom fonts (TTF/OTF)
11. Twelve web fonts (requires internet)
12. Dark mode, PWA support
13. Infinite scroll mode (scroll past top/bottom edge to turn page)
14. Settings menu (font size, line height, theme color, etc.)
15. Browser history navigation

**Browser extensions** (Chrome / Firefox / Edge) are published by henryxrl, version v1.6.9.5:

This fork publishes the Web reader. Legacy extension tooling remains available for local compatibility checks.

- [Chrome Extension](https://chrome.google.com/webstore/detail/%E6%98%93%E7%AC%BA/dbanahlbopbjpgdkecmclbbonhpohcaf)
- [Firefox Extension](https://addons.mozilla.org/en-US/firefox/addon/yijian/)
- [Edge Extension](https://microsoftedge.microsoft.com/addons/detail/pabihehbdhldbdliffaddllmjlknmpak)

### Enhanced Features (cataerogong)

Enhancements from [cataerogong/SimpleTextReader](https://github.com/cataerogong/SimpleTextReader):

1. **分页阅读 / Paginated reading**：保留滚轮翻页；实验性自动拼接已退役。
2. **Full-Text Search**: Press `F` to search literal text by default. Turn on **Regular expression** for pattern matching. Next and Previous wrap around; `Esc` cancels and closes search.
3. **Quick Jump (Go to Line)**: Jump by line number or percentage. Shortcut: `G`.
4. **Log Mode**: Simplified rendering for `.log` files — preserves blank lines and indentation, skips title detection and text optimization, and renders at most 500 physical lines per page.
5. **Progress Bar**: Vertical slider in the sidebar for quick navigation. Works with paginated reading.
6. **Line Number Display**: `data-line-num` attribute on all content elements, toggled via settings.
7. **Reader Mode Setting**: Auto / Book / Log modes.

### New Features in This Project

Added by this repository (sixiang-world):

1. **EPUB Format Support**: Publisher layout uses documents, styles, and assets bundled in the book; reader layout adapts its content to SimpleReader’s reading settings. Both preserve the original file.
2. **EPUB Reading Order**: Follows the book’s declared reading order. Reader layout can open the whole book or one chapter at a time.
3. **EPUB TOC Mapping**: NCX/TOC entries mapped to line numbers for sidebar chapter navigation.
4. **EPUB Bookshelf Persistence**: EPUB files saved to bookshelf with progress restore on reopen.
5. **EPUB Language Detection**: Automatic language detection with UI language switching.
6. **Infinite Scroll Fix**: Original `isActivelyScrolling` check required `deltaY < 20` for 3 consecutive events — impossible with normal mouse wheels. Replaced with a 300ms idle timeout: page turns automatically after the user stops scrolling.
7. **Easier Infinite Scrolling**: Reduces the page-turn threshold (1200 → 400). **Recommended for use together with Infinite Scroll** for smoother page turns.
8. **Anonymous Mode**: When enabled, opened books won't appear on the bookshelf — useful for quick one-off reads.
9. **Show Book Title Toggle**: Hides the book name from the browser tab title, always showing "易笺" instead.

### Recommended Page-Turn Settings

> **Recommended: Enable both "Infinite Scroll" and "Easier Infinite Scrolling"** — the combination provides the smoothest page-turn experience.
> Auto-Join 已退役；滚轮翻页仍保留。

## Usage

### Add Books

Drag and drop **TXT or EPUB files** into the interface, or double-click to select files. A single book opens immediately. Selecting multiple files saves the books to the bookshelf for later reading. Batch import requires the bookshelf to be enabled and Anonymous Mode to be off.

### Bookshelf Management

- Click a cover to open a book
- **Alt/Option + click** to force reprocess
- Filter bar at top for filtering; supports batch or individual deletion

### Reading Features

- Left sidebar TOC for chapter navigation
- **Arrow keys** to turn pages, or enable Infinite Scroll mode (recommended: also enable Easier Infinite Scrolling for smoother turns)
- **Page Up / Page Down** moves one screen in publisher-layout EPUBs. Press again at a chapter edge to cross it. Fixed layouts turn by page or spread; TXT and reader-layout EPUBs still jump by chapter.
- **F** for full-text search, **G** for quick jump
- **Esc** to return to bookshelf

### Advanced Usage (Modifying TXT Source File)

#### Manually Marking Titles

Add `[::]` at the beginning of a line to designate it as a title:

```txt
[::] I am a chapter title!
```

#### Using Footnotes

Insert ① to ㊿ to reference footnotes. Footnote lines start with the corresponding symbol:

```txt
In the Northern Ocean①, there is a fish called Kun②.
① Northern Ocean: A vast sea, named for its deep and dark waters.
② Kun (kūn): Originally meant "fish fry," here used to mean a giant fish.
```

## Docker

```bash
# Basic
docker run -d --name simpletextreader \
-p 8866:8866 \
--restart unless-stopped \
henryxrl/simpletextreader:latest

# With library directory
docker run -d --name simpletextreader \
-p 8866:8866 \
-v /path/to/your/books:/app/books \
--restart unless-stopped \
henryxrl/simpletextreader:latest
```

## URL Parameters (Debug)

Append `?param` to the URL; use `&` for multiple parameters:

| Parameter | Description |
|---|---|
| `no-bookshelf` | Disable bookshelf |
| `no-settings` | Disable settings menu |
| `no-fast-open` | Disable fast open (wait for full processing) |
| `no-pagebreak-on-title` | Page break by line count instead of chapters |
| `always-process` | Force reprocess on every open |
| `print-db` | Print database contents |
| `upgrade-db` | Manually upgrade database |

---

## Development

This project uses **Vite** for building and **pnpm** as the package manager.

```bash
# Install dependencies
pnpm install

# Start dev server (default port 3000)
pnpm run dev

# Production build (outputs to dist/)
pnpm run build

# Run all unit tests (22 test files)
pnpm run test
```

### Project Structure (v2 Refactor)

```
client/
  src/                      # Source code (ES modules)
    app.js                  # Application entry point
    init-webpage.js         # Page initialization (language/theme/SVG icons)
    config/                 # Constants, runtime variables, Schema
    core/                   # Presets, settings files, and other core logic
    components/             # Reusable UI components
    modules/
      reader/               # Reader core (pagination, footnotes, search, navigation)
      bookshelf/            # Bookshelf management
      settings/             # Settings (state management + Schema + font baseline)
      font/                 # Font pool
      file/                 # File handling & encoding detection
      text/                 # Text processing
      database/             # IndexedDB storage
      epub/                 # EPUB parsing & conversion
    utils/                  # Utility functions
      base/                 # Core utilities (color, DOM, format, path, etc.)
      helpers/              # Feature-specific helpers
    styles/                 # CSS (variables.css, main.css, reader.css, etc.)
  lib/                      # Third-party libraries (jQuery, tippy, JSZip, jschardet…)
  fonts/                    # Font files
  images/                   # Image assets
  manifests/                # Extension manifests (Chrome / Firefox / PWA)
shared/                     # Shared core logic (client/server-agnostic)
archive/                    # Historical code archives (server/, debug/, etc.)
test/                       # Unit tests (22 test files, Node-native assert)
```

## v1 → v2 migration guide (breaking changes)

This release line (since v2.0.0) is a major refactor and is **not backward compatible with v1**. Read the following before upgrading:

1. **Server-side is deprecated**: the old `server/` (Node + Express + Prisma, including `/api/library/*`, `/api/auth/*`, login and the bookshelf database) is archived under `archive/server/`. **The v2 image is a static frontend only** (Vite build output), served by Caddy or any static server. There is **no migration script** for server-stored bookshelves — re-import your books after upgrading.
2. **Local settings files**: export/import JSON preferences. The retired textdb service is no longer contacted. Files do not contain books, fonts or old sync tokens.
3. **Sync data format v2 (not backward compatible)**: the format is now `{_meta:{v:2}, key:{v,ts}}` with field-level timestamps, incompatible with the flat 1.x format. **Upgrade all devices to ≥2.0.0**, otherwise old clients fail to read v2 data.
4. **`isOnServer` is deprecated**: the client no longer has the concept of "book stored on server"; legacy data fields remain for compatibility; the current application has no server library.

Upgrade tip: rebuild the image (don't blindly overwrite an incompatible environment with the old `:latest`), and back up local books before upgrading.

---

### This project is only for personal use and learning purposes, not for commercial use.
