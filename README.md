# Page merger

Merge images and PDFs into one PDF, choosing the order and the page size of each document.

The tool is a single HTML file. It opens in a browser, needs no installation or internet connection, and never uploads your files.

![Page merger](docs/screenshot.png)

## Why another PDF tool?

Many online tools merge PDFs. This one was made for files that differ in both format and size, such as an A3 plan, a few phone photos, a scanned TIFF and an A4 report that belong in one PDF.

**Mix formats in one step.** PDFs and images go into the same list, in any order. Many online services split this into separate tools, one to convert images to PDF and one to merge PDFs. Some do accept both together, such as [Smallpdf](https://smallpdf.com/merge-pdf) and [Sejda](https://sejda.com/merge-pdf).

**Choose the size of a specific page.** This is the main difference. Online tools typically keep every page as it is, or bring all pages to one size: Sejda has a "make all pages same size" option, and [PDF24](https://tools.pdf24.org/en/resize-pdf) resizes PDFs in a separate tool. Here, each document in the list has its own page format, scale, margin and rotation, and the preview shows the result in millimetres before you export. For example, in the same PDF:

| Document | Setting | Result |
| --- | --- | --- |
| `plan.pdf` | Same as content | Stays A3 |
| `photo.jpg` | A5, 10 mm margin | One A5 page |
| `label.png` | Custom 100 × 60 mm, actual size | One small page, image not enlarged |
| `report.pdf` | A4 | Every page fitted to A4 |

An image is one page, so its size is set on its own. A multi-page PDF or TIFF has one setting for all its pages. To give one of its pages a different size, split the file first.

**Keep files on your computer.** Online services usually process files on their servers. This tool does everything in the browser, works offline, and has no account, watermark or built-in file limit; very large files are limited only by the browser's memory.

If you only need to join a few PDFs as they are, any of these tools will do.

*Other tools' features checked on their websites in December 2026.*

## Use it

Two ways, with the same features:

- **Online:** open the project's website, linked under *About* on the repository page. Your files are still processed in your browser and are not uploaded.
- **Offline:** download `page_merger.html` from the Releases page, or [build it](#build-it), and open it in your browser.

What it does:

- **Add** PDF, JPG, PNG, BMP, TIFF (including multi-page), GIF, WebP and SVG files. Password-protected PDFs ask for their password.
- **Order** documents by dragging, with the arrows, or by name. Reverse the pages of one document or of the whole PDF.
- **Size** each document separately: page format (A2 to A6, Letter, Legal, Tabloid, custom), fit to page or actual size, scale, margin and rotation. Ctrl-click or Shift-click to change several at once.
- **Create PDF** saves the result.

By default, images go on A4 pages and PDFs keep their own page sizes.

Keyboard, with a document focused: Up/Down selects, Alt+Up/Down moves, Delete removes.

## Limits

- SVGs are converted to images at 300 dpi. Only the first frame of an animated GIF is used.
- PDF text stays selectable and web links are kept. Bookmarks and links between pages are dropped, and form fields become plain content.
- "Actual size" uses the resolution stored in the image, or 96 dpi if there is none.
- Tested in Chromium only.

## Build it

Requires Node.js 20 or later.

```sh
npm ci
npm run build                     # writes dist/page_merger.html
npx playwright install chromium   # once, for the tests
npm test
```

| Path | Contents |
| --- | --- |
| `src/engine.js` | Reading files, page layout, writing the PDF |
| `src/ui.js` | List, settings and preview |
| `src/page.html` | Markup and styles |
| `build.js` | Bundles everything into one file |
| `test/` | Browser tests and their sample files |

## Website

GitHub Actions publishes the tool with GitHub Pages after every push to `main` that passes the tests. To enable it once: **Settings > Pages > Source > GitHub Actions**.

## Release

Push a version tag. GitHub Actions runs the tests, then attaches `page_merger.html` to a new release.

```sh
git tag v1.0.0
git push origin v1.0.0
```

## Licence

Released under the [MIT License](LICENSE).

It includes these libraries under their own licences:

[@cantoo/pdf-lib](https://github.com/cantoo-scribe/pdf-lib) (MIT) writes the PDF, [PDF.js](https://github.com/mozilla/pdf.js) (Apache 2.0) draws the previews and [UTIF](https://github.com/photopea/UTIF.js) (MIT) reads TIFF files. Their licences, and those of their dependencies, are embedded in the built file.
