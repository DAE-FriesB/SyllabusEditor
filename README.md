# Course Editor

A Windows app to write the PD4 course (or any course repository with the same layout: `chapters/NN-*.md`,
`book.yaml`, `build.py`) in its final look: the A4 page with the book's own fonts, colours, heading bars,
note boxes, code boxes, tables and live diagrams. You type on the page; the editor writes pandoc Markdown.

## Build and run

Needs .NET 10 desktop runtime, Node.js (to build), and on the machine you edit on the same tools the
course build needs: `pandoc`, `python` (with the course's requirements) and `git` on the PATH.

```powershell
.\build.ps1
.\publish\CourseEditor\CourseEditor.exe D:\DAE\PD4\PD4_Syllabus\repository
```

The folder argument is optional: the app remembers the last course (`%APPDATA%\CourseEditor\settings.json`)
and asks for one on first start.

## What it does

* **Visual editing in the final styling.** The page uses the course's own `assets/css/book.css` +
  `print.css` (loaded live, so CSS changes show up in the editor too). `::: note`, `::: callout`,
  `::: caption`, diagrams (live iframe), images, HTML and pipe tables all render as in the PDF.
* **Numbers are generated.** Section numbers are computed like `pandoc --number-sections` over the whole
  book. Page numbers per section come from the last pagination (`dist/index.html`); tick
  *auto page numbers* to re-paginate in the background (`python build.py web`, about 1.5 min) after every save.
* **Book outline** of all chapters with numbers and page numbers; search across all chapters (Ctrl+Shift+F).
* **Toolbar:** Save (Ctrl+S, Ctrl+Shift+S = all), formatting, lists, note/callout/caption, image (also paste
  or drop: saved into `assets/images/`), diagram, table; **Source** (Ctrl+/) switches to the Markdown;
  **Pages** shows the paginated book; **Build** runs `build.py all/pdf/web/draft/check` with a live log;
  **Commit** (pick files, see diffs, write a message) and **Publish** (= `git push`; GitHub Actions builds
  and deploys to Firebase).
* Files changed outside the editor (VS Code, git pull) reload automatically, or you are asked if you have
  unsaved edits there.

Shortcuts: Ctrl+B/I/E (bold/italic/code), Ctrl+K link, Ctrl+Alt+0..4 text/headings, Tab/Shift+Tab list
level, Shift+Enter line break, Ctrl+click follows a link (`#section-id` links jump to the section).
Typing `# `, `## `, `- `, `1. `, `> `, ```` ``` ```` at the start of a line converts the block.

## How saving works (and the one-time normalisation)

Chapters are read with pandoc (`pandoc -f markdown-implicit_figures -t json`) and written by the editor's own
serialiser (pandoc's Markdown writer takes ~25 s per chapter). `npm run roundtrip` checks every chapter:
Markdown → editor → Markdown → editor must give the identical document, and saving twice changes nothing.
The first save of a chapter rewrites it in one consistent style (`- ` / `1. ` lists, plain `"`/`'` quotes,
heading ids pandoc would generate anyway dropped). The rendered HTML stays the same, except that empty bold
"spacer" paragraphs and invisible trailing line breaks left over from the Word import are removed.
Hand-written HTML tables and pipe tables are kept byte for byte.

## Layout

```
web/                 the editor UI (TypeScript, ProseMirror, Vite)
  src/core/          pandoc AST <-> editor document, Markdown serialiser (the part that must be exact)
  src/editor/        node views, commands, section/page numbering
  test/roundtrip.ts  npm run roundtrip -- <course repo>
  vite.config.ts     `npm run dev`: same host API in Node, to work on the UI in a browser (COURSE_ROOT=...)
host/CourseEditor/   WPF + WebView2 window, files/pandoc/git/build jobs (Host.cs, Jobs.cs)
tools/IconGen/       renders host/CourseEditor/Assets/AppIcon.xaml into app.ico (same tool as DemoDeck)
```

The UI uses DemoDeck's dark palette (`web/src/styles/app.css`, variables at the top); toolbar icons are in
`web/src/ui/icons.ts`. After editing the icon drawing (also mirrored in `web/public/app-icon.svg`):

```powershell
dotnet run --project tools/IconGen -- host/CourseEditor/Assets/AppIcon.xaml host/CourseEditor/Assets/app.ico
```
