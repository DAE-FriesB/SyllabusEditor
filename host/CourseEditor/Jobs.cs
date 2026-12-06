using System.Diagnostics;

namespace CourseEditor;

/// <summary>
/// `python build.py ...` runs, one at a time (dist/ or dist-exercises/). Output is streamed to the UI as
/// "jobLog" events; "job" events report started/done. A background pagination ("pages") that is already
/// queued is not queued twice.
/// </summary>
public sealed class Jobs : IDisposable
{
    readonly MainWindow _win;
    readonly SemaphoreSlim _one = new(1, 1);
    readonly Dictionary<int, Process?> _running = new();
    int _nextId;
    readonly Dictionary<string, int> _queuedPages = new();   // "pages" / "ex-pages" -> queued job id
    public string? CourseRoot { get; set; }

    public Jobs(MainWindow win) => _win = win;

    public int Start(string kind)
    {
        if (CourseRoot == null) throw new InvalidOperationException("no course folder open");
        // "all", "pdf", ... build the syllabus; "ex-all", "ex-pdf", ... the exercises (python build.py exercises all)
        var allowed = new[] { "draft", "web", "pdf", "all", "check", "pages" };
        if (!allowed.Contains(kind.StartsWith("ex-") ? kind[3..] : kind)) throw new ArgumentException("unknown build " + kind);
        lock (_running)
        {
            if (kind.EndsWith("pages") && _queuedPages.TryGetValue(kind, out var queued)) return queued;
            var id = ++_nextId;
            _running[id] = null;
            if (kind.EndsWith("pages")) _queuedPages[kind] = id;
            _ = Run(id, kind, CourseRoot);
            return id;
        }
    }

    async Task Run(int id, string kind, string root)
    {
        _win.Event("job", new { id, kind, state = "queued" });
        await _one.WaitAsync();
        int code = -1;
        try
        {
            lock (_running)
            {
                if (_queuedPages.TryGetValue(kind, out var q) && q == id) _queuedPages.Remove(kind);
                if (!_running.ContainsKey(id)) { _win.Event("job", new { id, kind, state = "done", code = -2 }); return; }   // cancelled while queued
            }
            var ex = kind.StartsWith("ex-");
            var arg = ex ? kind[3..] : kind;
            if (arg == "pages") arg = "web";
            string[] args = ex ? ["build.py", "exercises", arg] : ["build.py", arg];
            var p = new Process { StartInfo = Proc.Info("python", args, root), EnableRaisingEvents = true };
            p.OutputDataReceived += (_, e) => { if (e.Data != null) _win.Event("jobLog", new { id, text = e.Data + "\n" }); };
            p.ErrorDataReceived += (_, e) => { if (e.Data != null) _win.Event("jobLog", new { id, text = e.Data + "\n" }); };
            try { p.Start(); }
            catch (System.ComponentModel.Win32Exception)
            {
                _win.Event("jobLog", new { id, text = "python was not found on the PATH.\n" });
                return;
            }
            p.StandardInput.Close();
            lock (_running) _running[id] = p;
            _win.Event("job", new { id, kind, state = "started" });
            p.BeginOutputReadLine();
            p.BeginErrorReadLine();
            await p.WaitForExitAsync();
            code = p.ExitCode;
        }
        catch (Exception e)
        {
            _win.Event("jobLog", new { id, text = e.Message + "\n" });
        }
        finally
        {
            lock (_running) _running.Remove(id);
            _one.Release();
            _win.Event("job", new { id, kind, state = "done", code });
        }
    }

    public void Cancel(int id)
    {
        lock (_running)
        {
            if (!_running.TryGetValue(id, out var p)) return;
            if (p == null) { _running.Remove(id); return; }        // still queued
            try { p.Kill(entireProcessTree: true); } catch { }
        }
    }

    public void Dispose()
    {
        lock (_running)
            foreach (var p in _running.Values)
                try { p?.Kill(true); } catch { }
    }
}
