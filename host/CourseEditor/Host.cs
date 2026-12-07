using System.Diagnostics;
using System.IO;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using System.Windows;
using Microsoft.Win32;

namespace CourseEditor;

/// <summary>
/// The API the web UI calls (web/src/bridge.ts). The Vite dev server implements the same methods in
/// web/vite.config.ts, so keep both in step.
/// </summary>
public sealed partial class Host : IDisposable
{
    public static readonly JsonSerializerOptions Json = new() { PropertyNamingPolicy = JsonNamingPolicy.CamelCase };
    const string Reader = "markdown-implicit_figures";

    readonly MainWindow _win;
    readonly Settings _settings = Settings.Load();
    readonly Jobs _jobs;
    FileSystemWatcher? _watcher;
    readonly Dictionary<string, DateTime> _ownWrites = new(StringComparer.OrdinalIgnoreCase);
    readonly Dictionary<string, CancellationTokenSource> _pendingChanges = new(StringComparer.OrdinalIgnoreCase);

    public string? CourseRoot { get; private set; }

    public Host(MainWindow win)
    {
        _win = win;
        _jobs = new Jobs(win);
        var args = Environment.GetCommandLineArgs().Skip(1).FirstOrDefault(a => !a.StartsWith('-'));
        var start = args ?? _settings.LastCourse;
        if (start != null && IsCourse(start)) SetCourse(start);
    }

    static bool IsCourse(string dir) => Directory.Exists(Path.Combine(dir, "chapters"));

    void SetCourse(string dir)
    {
        CourseRoot = Path.GetFullPath(dir).TrimEnd('\\');
        _settings.LastCourse = CourseRoot;
        _settings.RecentCourses.RemoveAll(r => string.Equals(r, CourseRoot, StringComparison.OrdinalIgnoreCase));
        _settings.RecentCourses.Insert(0, CourseRoot);
        if (_settings.RecentCourses.Count > 10) _settings.RecentCourses.RemoveRange(10, _settings.RecentCourses.Count - 10);
        _settings.Save();
        _jobs.CourseRoot = CourseRoot;
        Watch();
    }

    // ------------------------------------------------------------------ message dispatch
    public async void OnMessage(string json)
    {
        int id = -1;
        try
        {
            var msg = JsonNode.Parse(json)!.AsObject();
            id = (int)msg["id"]!;
            var method = (string)msg["method"]!;
            var p = msg["params"] as JsonObject ?? new JsonObject();
            var result = await Task.Run(() => Dispatch(method, p));
            _win.Post(new JsonObject { ["id"] = id, ["result"] = result is JsonNode n ? n : JsonSerializer.SerializeToNode(result, Json) });
        }
        catch (Exception e)
        {
            var inner = e is AggregateException a && a.InnerException != null ? a.InnerException : e;
            _win.Post(new JsonObject { ["id"] = id, ["error"] = inner.Message });
        }
    }

    async Task<object?> Dispatch(string method, JsonObject p)
    {
        string S(string k) => (string?)p[k] ?? "";
        switch (method)
        {
            case "course": return CourseInfo();
            case "openCourse": return OnUi(PickCourse);
            case "appVersion": return Updater.Version;
            case "checkUpdate": return await Updater.CheckAsync();
            case "applyUpdate": return OnUi(() => (object?)Updater.ApplyAndRestart());
            case "recentCourses": return _settings.RecentCourses.Select(r => new { root = r, title = BookTitle(r), exists = IsCourse(r) }).ToList();
            case "switchCourse":
            {
                var dir = S("root");
                if (!IsCourse(dir)) throw new InvalidOperationException($"{dir} is not a course folder (it has no chapters/ folder)");
                SetCourse(dir);
                return CourseInfo();
            }
            case "forgetCourse":
                _settings.RecentCourses.RemoveAll(r => string.Equals(r, S("root"), StringComparison.OrdinalIgnoreCase));
                _settings.Save();
                return null;
            case "readFile": return await File.ReadAllTextAsync(Resolve(S("file")), Encoding.UTF8);
            case "writeFile": WriteFile(S("file"), S("text")); return null;
            case "parse": return await Proc.Run("pandoc", ["-f", Reader, "-t", "json"], Root, S("markdown"));
            case "render": return await Proc.Run("pandoc", ["-f", Reader, "-t", "html5", "--wrap=none"], Root, S("markdown"));
            case "gitStatus": return await GitStatus();
            case "gitDiff": return await Proc.Run("git", ["diff", "--", S("file")], Root);
            case "gitCommit":
            {
                var files = p["files"]!.AsArray().Select(f => (string)f!).ToArray();
                await Proc.Run("git", ["add", "--", .. files], Root);
                return await Proc.Run("git", ["commit", "-m", S("message"), "--", .. files], Root);
            }
            case "gitPush": return await Proc.Run("git", ["push"], Root, timeout: TimeSpan.FromMinutes(3));
            case "gitPull": return await Proc.Run("git", ["pull", "--ff-only"], Root, timeout: TimeSpan.FromMinutes(3));
            case "run": return _jobs.Start(S("kind"));
            case "cancel": _jobs.Cancel((int)p["job"]!); return null;
            case "pageMap": return S("book") == "exercises"
                ? PageMap.ReadJson(Path.Combine(Root, "dist-exercises", "pages.json"))     // one PDF per exercise, no viewer
                : PageMap.Read(Path.Combine(Root, "dist", "index.html"));
            case "chapterPreview": return await ChapterPreview(S("book"), S("file"), S("text"));
            case "pageBreaks":                                                               // where every page starts (build.py)
            {
                var f = Path.Combine(Root, S("book") == "exercises" ? "dist-exercises" : "dist", ".pagebreaks.json");
                return File.Exists(f) ? JsonNode.Parse(File.ReadAllText(f))?["breaks"]?.DeepClone() : null;
            }
            case "openPath":
            {
                var f = S("file");
                ShellOpen(Regex.IsMatch(f, "^[a-z]+:", RegexOptions.IgnoreCase) && !Regex.IsMatch(f, @"^[a-z]:\\", RegexOptions.IgnoreCase) ? f : Resolve(f));
                return null;
            }
            case "saveImage": return SaveImage(S("name"), Convert.FromBase64String(S("base64")));
            case "pickImage": return OnUi(PickImage);
            case "listDiagrams":
                return Directory.Exists(Path.Combine(Root, "assets", "diagrams"))
                    ? Directory.GetDirectories(Path.Combine(Root, "assets", "diagrams")).Select(Path.GetFileName)
                        .Where(n => n != null && !n.StartsWith('_') && File.Exists(Path.Combine(Root, "assets", "diagrams", n, "index.html"))).OrderBy(n => n).ToArray()
                    : Array.Empty<string>();
            case "confirmClose": _win.ConfirmClose((bool)p["ok"]!); return null;
            default: throw new InvalidOperationException("unknown method " + method);
        }
    }

    static T OnUi<T>(Func<T> f) => Application.Current.Dispatcher.Invoke(f);

    string Root => CourseRoot ?? throw new InvalidOperationException("no course folder open");

    string Resolve(string rel)
    {
        var full = Path.GetFullPath(Path.Combine(Root, rel.Replace('/', '\\')));
        if (!full.StartsWith(Root + "\\", StringComparison.OrdinalIgnoreCase)) throw new InvalidOperationException("path outside the course: " + rel);
        return full;
    }

    // ------------------------------------------------------------------ live pagination
    sealed record PreviewCommand(string[] Cmd, string Prefix, string Head, string Out, DateTime Stamp);
    readonly Dictionary<string, PreviewCommand> _previewCmds = new(StringComparer.OrdinalIgnoreCase);

    /// <summary>
    /// One chapter's print HTML (its unsaved text), for the editor's live pagination; returns its path in the course.
    /// build.py says once how to make it (chapter-preview --command: the pandoc command); after that pandoc runs
    /// directly, without starting Python, until build.py, its templates or filters, or a chapter file change.
    /// A course whose build.py doesn't know --command gets the slow way: build.py chapter-preview --stdin.
    /// </summary>
    async Task<string> ChapterPreview(string book, string file, string text)
    {
        var root = Root;
        string[] bookArgs = book == "exercises" ? ["build.py", "exercises"] : ["build.py"];
        var stamp = PreviewStamp(root);
        var key = root + "|" + book + "|" + file;
        PreviewCommand? pc;
        lock (_previewCmds) _previewCmds.TryGetValue(key, out pc);
        if (pc == null || pc.Stamp != stamp)
        {
            pc = null;
            try
            {
                var json = await Proc.Run("python", [.. bookArgs, "chapter-preview", file, "--command"], root, timeout: TimeSpan.FromSeconds(60));
                var j = JsonNode.Parse(json.Trim().Split('\n').Last())!;
                pc = new PreviewCommand(j["cmd"]!.AsArray().Select(a => (string)a!).ToArray(),
                    (string?)j["prefix"] ?? "", (string?)j["head"] ?? "", (string)j["out"]!, stamp);
            }
            catch (Exception) { }                                                   // an older build.py
            if (pc == null)
            {
                var outp = await Proc.Run("python", [.. bookArgs, "chapter-preview", file, "--stdin"], root, text, TimeSpan.FromSeconds(60));
                return outp.Trim().Split('\n').Last().Trim();
            }
            lock (_previewCmds) _previewCmds[key] = pc;
        }
        await Proc.Run(pc.Cmd[0], pc.Cmd.Skip(1), root, pc.Prefix + text, TimeSpan.FromSeconds(60));
        var outFile = Path.Combine(root, pc.Out.Replace('/', '\\'));
        var html = await File.ReadAllTextAsync(outFile, Encoding.UTF8);
        var at = html.IndexOf("</head>", StringComparison.Ordinal);
        if (at >= 0) await File.WriteAllTextAsync(outFile, html.Insert(at, pc.Head + "\n"), new UTF8Encoding(false));
        return pc.Out;
    }

    /// <summary>the newest change to what the pandoc command depends on</summary>
    static DateTime PreviewStamp(string root)
    {
        var t = DateTime.MinValue;
        void Max(string f) { if (File.Exists(f)) { var m = File.GetLastWriteTimeUtc(f); if (m > t) t = m; } }
        Max(Path.Combine(root, "build.py"));
        Max(Path.Combine(root, "book.yaml"));
        foreach (var dir in new[] { "templates", "filters", "chapters", "exercises" })
        {
            var d = Path.Combine(root, dir);
            if (!Directory.Exists(d)) continue;
            var m =Directory.GetLastWriteTimeUtc(d); if (m > t) t = m;       // a file added or removed
            foreach (var f in Directory.EnumerateFiles(d, "*", SearchOption.AllDirectories)) Max(f);
        }
        return t;
    }

    // ------------------------------------------------------------------ course
    /// <summary>the title in a course's book.yaml (or its folder name)</summary>
    static string BookTitle(string dir)
    {
        try
        {
            var yaml = Path.Combine(dir, "book.yaml");
            if (File.Exists(yaml))
            {
                var m = Regex.Match(File.ReadAllText(yaml), @"^title:\s*(.+)$", RegexOptions.Multiline);
                if (m.Success) return m.Groups[1].Value.Trim().Trim('"', '\'');
            }
        }
        catch { /* unreadable: use the folder name */ }
        var name = Path.GetFileName(dir.TrimEnd('\\'));
        return name.Length > 0 ? name : dir;
    }

    object? CourseInfo()
    {
        if (CourseRoot == null) return null;
        var title = BookTitle(Root);
        // the syllabus (chapters/ + frontpage.md), then the exercises (exercises/ + exercises/frontpage.md): every
        // Markdown file, by name; the editor puts them in book order (book.yaml `chapters:`, main.ts orderChapters)
        var chapters = new List<object>();
        foreach (var (dir, book) in new[] { ("chapters", "syllabus"), ("exercises", "exercises") })
        {
            var full = Path.Combine(Root, dir);
            if (!Directory.Exists(full)) continue;
            chapters.AddRange(Directory.GetFiles(full, "*.md").Select(Path.GetFileName)
                .Where(f => !string.Equals(f, "frontpage.md", StringComparison.OrdinalIgnoreCase)).OrderBy(f => f, StringComparer.Ordinal)
                .Select(f => new { file = dir + "/" + f, name = f!, book }));
            var front = book == "syllabus" ? "frontpage.md" : dir + "/frontpage.md";
            if (File.Exists(Path.Combine(Root, front))) chapters.Add(new { file = front, name = front, book });
        }
        return new { root = Root, title, assetBase = "/course/", chapters, git = Directory.Exists(Path.Combine(Root, ".git")) };
    }

    object? PickCourse()
    {
        var dlg = new OpenFolderDialog { Title = "Choose the course repository (the folder with chapters/ and book.yaml)", InitialDirectory = CourseRoot ?? "" };
        if (dlg.ShowDialog(_win) != true) return CourseInfo();
        if (!IsCourse(dlg.FolderName))
        {
            MessageBox.Show(_win, "That folder has no chapters/ folder.", "Not a course folder", MessageBoxButton.OK, MessageBoxImage.Warning);
            return CourseInfo();
        }
        SetCourse(dlg.FolderName);
        return CourseInfo();
    }

    void WriteFile(string rel, string text)
    {
        var path = Resolve(rel);
        lock (_ownWrites) _ownWrites[path] = DateTime.UtcNow;
        var tmp = path + ".tmp-editor";
        File.WriteAllText(tmp, text.Replace("\r\n", "\n"), new UTF8Encoding(false));
        File.Move(tmp, path, overwrite: true);
        lock (_ownWrites) _ownWrites[path] = DateTime.UtcNow;
    }

    // ------------------------------------------------------------------ images
    string SaveImage(string name, byte[] bytes)
    {
        var dir = Path.Combine(Root, "assets", "images");
        Directory.CreateDirectory(dir);
        var ext = Path.GetExtension(name);
        if (string.IsNullOrEmpty(ext)) ext = ".png";
        var stem = Regex.Replace(Path.GetFileNameWithoutExtension(name).ToLowerInvariant(), @"[^\w-]+", "-").Trim('-');
        if (stem.Length == 0 || stem == "image") stem = "image-" + DateTime.Now.ToString("yyyyMMdd-HHmmss");
        var file = stem + ext.ToLowerInvariant();
        for (var n = 1; File.Exists(Path.Combine(dir, file)); n++) file = $"{stem}-{n}{ext.ToLowerInvariant()}";
        File.WriteAllBytes(Path.Combine(dir, file), bytes);
        return "assets/images/" + file;
    }

    object? PickImage()
    {
        var dlg = new OpenFileDialog { Title = "Insert image", Filter = "Images|*.png;*.jpg;*.jpeg;*.gif;*.svg;*.webp|All files|*.*" };
        if (dlg.ShowDialog(_win) != true) return null;
        var full = Path.GetFullPath(dlg.FileName);
        if (full.StartsWith(Root + "\\", StringComparison.OrdinalIgnoreCase))
            return Path.GetRelativePath(Root, full).Replace('\\', '/');
        return SaveImage(Path.GetFileName(full), File.ReadAllBytes(full));
    }

    // ------------------------------------------------------------------ git
    async Task<object> GitStatus()
    {
        var output = await Proc.Run("git", ["status", "--porcelain=v1", "-b", "-uall"], Root);
        var lines = output.Split('\n', StringSplitOptions.RemoveEmptyEntries);
        var head = lines.FirstOrDefault() ?? "";
        var m = Regex.Match(head, @"^## ([^.\s]+)(?:\.\.\.\S+)?(?: \[(?:ahead (\d+))?(?:, )?(?:behind (\d+))?\])?");
        var files = lines.Skip(1).Select(l => new { status = l[..2].Trim(), path = l[3..].Trim('"') }).ToArray();
        return new
        {
            branch = m.Success ? m.Groups[1].Value : "?",
            ahead = m.Groups[2].Success ? int.Parse(m.Groups[2].Value) : 0,
            behind = m.Groups[3].Success ? int.Parse(m.Groups[3].Value) : 0,
            files,
        };
    }

    // ------------------------------------------------------------------ external file changes
    void Watch()
    {
        _watcher?.Dispose();
        _watcher = new FileSystemWatcher(Root, "*.md") { IncludeSubdirectories = true, NotifyFilter = NotifyFilters.LastWrite | NotifyFilters.FileName | NotifyFilters.Size };
        _watcher.Changed += (_, e) => Changed(e.FullPath);
        _watcher.Created += (_, e) => Changed(e.FullPath);
        _watcher.Renamed += (_, e) => Changed(e.FullPath);
        _watcher.EnableRaisingEvents = true;
    }

    void Changed(string full)
    {
        if (full.Contains("\\dist\\") || full.Contains("\\.git\\") || full.EndsWith(".tmp-editor")) return;
        // debounce: editors write files in several steps
        CancellationTokenSource cts;
        lock (_pendingChanges)
        {
            if (_pendingChanges.TryGetValue(full, out var old)) old.Cancel();
            _pendingChanges[full] = cts = new CancellationTokenSource();
        }
        Task.Delay(400, cts.Token).ContinueWith(t =>
        {
            if (t.IsCanceled) return;
            lock (_ownWrites)
                if (_ownWrites.TryGetValue(full, out var when) && DateTime.UtcNow - when < TimeSpan.FromSeconds(3)) return;
            var rel = Path.GetRelativePath(Root, full).Replace('\\', '/');
            _win.Event("fileChanged", new { file = rel });
        }, TaskScheduler.Default);
    }

    public static void ShellOpen(string target)
    {
        try { Process.Start(new ProcessStartInfo(target) { UseShellExecute = true }); }
        catch (Exception e) { MessageBox.Show("Could not open " + target + "\n" + e.Message); }
    }

    public void Dispose()
    {
        _watcher?.Dispose();
        _jobs.Dispose();
    }
}
