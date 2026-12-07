// Vite config. `npm run dev` also starts a Node implementation of the host API (the same methods the
// WPF host offers), so the editor can be developed and tested in a normal browser:
//   set COURSE_ROOT=D:\path\to\course-repo && npm run dev
import { defineConfig, type Plugin } from "vite";
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { readFileSync, writeFileSync, readdirSync, existsSync, statSync, mkdirSync } from "node:fs";
import { join, resolve, extname, basename } from "node:path";
import type { ServerResponse } from "node:http";
import { parsePageMap } from "./src/pagemap";

const READER = "markdown-implicit_figures";

function run(cmd: string, args: string[], cwd: string, input?: string): Promise<string> {
  return new Promise((res, rej) => {
    const p = execFile(cmd, args, { cwd, maxBuffer: 1 << 28, encoding: "utf8" }, (err, stdout, stderr) =>
      err ? rej(new Error((stderr || err.message).trim())) : res(stdout));
    if (input !== undefined) { p.stdin!.write(input); p.stdin!.end(); }
  });
}

function devHost(): Plugin {
  let root = resolve(process.env.COURSE_ROOT || "../../PD4_Syllabus/repository");
  const recent = [root, ...(process.env.COURSE_RECENT || "").split(";").filter(Boolean).map(r => resolve(r))];
  const isCourse = (d: string) => existsSync(join(d, "chapters"));
  const titleOf = (d: string) => { try { return (readFileSync(join(d, "book.yaml"), "utf8").match(/^title:\s*(.+)$/m)?.[1] || "").trim().replace(/^["']|["']$/g, "") || basename(d); } catch { return basename(d); } };
  const clients = new Set<ServerResponse>();
  const send = (event: string, data: any) => { for (const c of clients) c.write(`data: ${JSON.stringify({ event, data })}\n\n`); };
  const jobs = new Map<number, ChildProcess>();
  let jobId = 0;
  // live pagination: build.py's pandoc command per chapter, until what it depends on changes (Host.cs PreviewStamp)
  const previewCmds = new Map<string, { cmd: string[]; prefix: string; head: string; out: string; stamp: number }>();
  const previewStamp = () => {
    let t = 0;
    const max = (p: string) => { if (existsSync(p)) t = Math.max(t, statSync(p).mtimeMs); };
    max(join(root, "build.py")); max(join(root, "book.yaml"));
    const walk = (d: string) => { if (!existsSync(d)) return; max(d);
      for (const e of readdirSync(d, { withFileTypes: true })) e.isDirectory() ? walk(join(d, e.name)) : max(join(d, e.name)); };
    for (const d of ["templates", "filters", "chapters", "exercises"]) walk(join(root, d));
    return t;
  };
  const safe = (f: string) => { const p = resolve(root, f); if (!p.startsWith(root)) throw new Error("outside course"); return p; };

  const api: Record<string, (p: any) => any> = {
    course: () => ({
      root, title: titleOf(root),
      assetBase: "/__course/",
      chapters: ([["chapters", "syllabus", "frontpage.md"], ["exercises", "exercises", "exercises/frontpage.md"]] as const).flatMap(([dir, book, front]) => !existsSync(join(root, dir)) ? [] : [
        ...readdirSync(join(root, dir)).filter(f => f.endsWith(".md") && f !== "frontpage.md").sort().map(f => ({ file: `${dir}/${f}`, name: f, book })),
        ...(existsSync(join(root, front)) ? [{ file: front, name: front, book }] : []),
      ]),
      git: existsSync(join(root, ".git")),
    }),
    openCourse: () => api.course({}),
    recentCourses: () => recent.map(r => ({ root: r, title: titleOf(r), exists: isCourse(r) })),
    switchCourse: ({ root: r }) => {
      if (!isCourse(r)) throw new Error(`${r} is not a course folder (it has no chapters/ folder)`);
      root = resolve(r);
      const i = recent.indexOf(root);
      if (i >= 0) recent.splice(i, 1);
      recent.unshift(root);
      return api.course({});
    },
    forgetCourse: ({ root: r }) => { const i = recent.indexOf(r); if (i >= 0) recent.splice(i, 1); },
    readFile: ({ file }) => readFileSync(safe(file), "utf8"),
    writeFile: ({ file, text }) => { writeFileSync(safe(file), text.replace(/\r\n/g, "\n"), "utf8"); },
    parse: ({ markdown }) => run("pandoc", ["-f", READER, "-t", "json"], root, markdown),
    render: ({ markdown }) => run("pandoc", ["-f", READER, "-t", "html5", "--wrap=none"], root, markdown),
    gitStatus: async () => {
      const out = await run("git", ["status", "--porcelain=v1", "-b", "-uall"], root);
      const lines = out.split("\n").filter(Boolean);
      const head = lines.shift() || "";
      const m = head.match(/^## ([^.\s]+)(?:\.\.\.\S+)?(?: \[(?:ahead (\d+))?(?:, )?(?:behind (\d+))?\])?/);
      return { branch: m?.[1] || "?", ahead: +(m?.[2] || 0), behind: +(m?.[3] || 0),
        files: lines.map(l => ({ status: l.slice(0, 2).trim(), path: l.slice(3).replace(/^"|"$/g, "") })) };
    },
    gitDiff: ({ file }) => run("git", ["diff", "--", file], root),
    gitCommit: async ({ message, files }) => {
      await run("git", ["add", "--", ...files], root);
      return run("git", ["commit", "-m", message, "--", ...files], root);
    },
    gitPush: () => run("git", ["push"], root),
    gitPull: () => run("git", ["pull", "--ff-only"], root),
    run: ({ kind }) => {
      const id = ++jobId;
      const ex = kind.startsWith("ex-"), base = ex ? kind.slice(3) : kind;
      const args = ["build.py", ...(ex ? ["exercises"] : []), base === "pages" ? "web" : base];
      const p = spawn("python", args, { cwd: root, env: { ...process.env, PYTHONUNBUFFERED: "1", PYTHONIOENCODING: "utf-8" } });
      jobs.set(id, p);
      send("job", { id, kind, state: "started" });
      const line = (s: Buffer) => send("jobLog", { id, text: s.toString("utf8") });
      p.stdout.on("data", line); p.stderr.on("data", line);
      p.on("close", code => { jobs.delete(id); send("job", { id, kind, state: "done", code }); });
      return id;
    },
    cancel: ({ job }) => { jobs.get(job)?.kill(); },
    pageMap: ({ book }) => {
      if (book === "exercises") {          // one PDF per exercise, no viewer: build.py writes pages.json
        const j = join(root, "dist-exercises", "pages.json");
        if (!existsSync(j)) return null;
        const pages: Record<string, number> = JSON.parse(readFileSync(j, "utf8")).pages || {};
        return { stamp: statSync(j).mtime.toISOString(), pages, total: Math.max(0, ...Object.values(pages)) };
      }
      const f = join(root, "dist", "index.html");
      if (!existsSync(f)) return null;
      return parsePageMap(readFileSync(f, "utf8"), statSync(f).mtime.toISOString());
    },
    chapterPreview: async ({ book, file, text }) => {   // one chapter's print HTML (as ChapterPreview in Host.cs)
      const bookArgs = book === "exercises" ? ["build.py", "exercises"] : ["build.py"];
      const stamp = previewStamp(), key = `${root}|${book}|${file}`;
      let pc = previewCmds.get(key);
      if (!pc || pc.stamp !== stamp) {
        try {
          const j = JSON.parse((await run("python", [...bookArgs, "chapter-preview", file, "--command"], root)).trim().split("\n").pop()!);
          pc = { cmd: j.cmd, prefix: j.prefix || "", head: j.head || "", out: j.out, stamp };
          previewCmds.set(key, pc);
        } catch {                                         // an older build.py
          const out = await run("python", [...bookArgs, "chapter-preview", file, "--stdin"], root, text);
          return out.trim().split("\n").pop()!.trim();
        }
      }
      await run(pc.cmd[0], pc.cmd.slice(1), root, pc.prefix + text);
      const f = join(root, pc.out), html = readFileSync(f, "utf8"), at = html.indexOf("</head>");
      if (at >= 0) writeFileSync(f, html.slice(0, at) + pc.head + "\n" + html.slice(at), "utf8");
      return pc.out;
    },
    pageBreaks: ({ book }) => {          // where every page starts (build.py writes .pagebreaks.json)
      const f = join(root, book === "exercises" ? "dist-exercises" : "dist", ".pagebreaks.json");
      return existsSync(f) ? JSON.parse(readFileSync(f, "utf8")).breaks || null : null;
    },
    openPath: () => undefined,
    saveImage: ({ name, base64 }) => {
      const dir = join(root, "assets", "images"); mkdirSync(dir, { recursive: true });
      const ext = extname(name) || ".png", stem = basename(name, ext).replace(/[^\w-]+/g, "-").toLowerCase() || "image";
      let n = 0, file = stem + ext;
      while (existsSync(join(dir, file))) file = `${stem}-${++n}${ext}`;
      writeFileSync(join(dir, file), Buffer.from(base64, "base64"));
      return "assets/images/" + file;
    },
    pickImage: () => null,
    listDiagrams: () => readdirSync(join(root, "assets", "diagrams")).filter(d => !d.startsWith("_") && existsSync(join(root, "assets", "diagrams", d, "index.html"))),
    confirmClose: () => undefined,
  };

  return {
    name: "dev-host",
    configureServer(server) {
      server.middlewares.use("/__events", (_req, res) => {
        res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
        res.write(": hi\n\n");
        clients.add(res);
        res.on("close", () => clients.delete(res));
      });
      server.middlewares.use("/__rpc", (req, res) => {
        let body = "";
        req.on("data", c => (body += c));
        req.on("end", async () => {
          const { method, params } = JSON.parse(body);
          try {
            if (!api[method]) throw new Error("unknown method " + method);
            const result = await api[method](params || {});
            res.end(JSON.stringify({ result: result ?? null }));
          } catch (e: any) { res.end(JSON.stringify({ error: String(e.message || e) })); }
        });
      });
      server.middlewares.use("/__course", (req, res, next) => {
        try {
          const p = safe(decodeURIComponent((req.url || "/").split("?")[0]).replace(/^\/+/, ""));
          if (!existsSync(p) || statSync(p).isDirectory()) return next();
          const types: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".svg": "image/svg+xml",
            ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".ttf": "font/ttf", ".woff": "font/woff", ".woff2": "font/woff2", ".pdf": "application/pdf" };
          res.setHeader("content-type", types[extname(p).toLowerCase()] || "application/octet-stream");
          res.end(readFileSync(p));
        } catch { next(); }
      });
    },
  };
}

export default defineConfig({
  base: "./",
  plugins: [devHost()],
  build: { outDir: "dist", emptyOutDir: true, target: "es2022", chunkSizeWarningLimit: 2000 },
  server: { port: 5178, strictPort: true },
});
