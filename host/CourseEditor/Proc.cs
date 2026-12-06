using System.Diagnostics;
using System.Text;

namespace CourseEditor;

/// <summary>Runs command-line tools (pandoc, git, python) with UTF-8 in and out, no console window.</summary>
public static class Proc
{
    static readonly UTF8Encoding Utf8 = new(false);

    public static ProcessStartInfo Info(string exe, IEnumerable<string> args, string cwd)
    {
        var psi = new ProcessStartInfo(exe)
        {
            WorkingDirectory = cwd,
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            RedirectStandardInput = true,
            StandardOutputEncoding = Utf8,
            StandardErrorEncoding = Utf8,
            StandardInputEncoding = Utf8,
        };
        foreach (var a in args) psi.ArgumentList.Add(a);
        psi.Environment["PYTHONUNBUFFERED"] = "1";
        psi.Environment["PYTHONIOENCODING"] = "utf-8";
        psi.Environment["GIT_TERMINAL_PROMPT"] = "0";      // never hang waiting for a password on a hidden console
        return psi;
    }

    public static async Task<string> Run(string exe, IEnumerable<string> args, string cwd, string? input = null, TimeSpan? timeout = null)
    {
        using var p = new Process { StartInfo = Info(exe, args, cwd) };
        try { p.Start(); }
        catch (System.ComponentModel.Win32Exception)
        {
            throw new InvalidOperationException($"'{exe}' was not found. Install it and make sure it is on the PATH.");
        }
        var stdout = p.StandardOutput.ReadToEndAsync();
        var stderr = p.StandardError.ReadToEndAsync();
        if (input != null) await p.StandardInput.WriteAsync(input);
        p.StandardInput.Close();
        using var cts = new CancellationTokenSource(timeout ?? TimeSpan.FromSeconds(60));
        try { await p.WaitForExitAsync(cts.Token); }
        catch (OperationCanceledException)
        {
            try { p.Kill(true); } catch { }
            throw new TimeoutException($"{exe} took too long");
        }
        var output = await stdout;
        var err = await stderr;
        if (p.ExitCode != 0) throw new InvalidOperationException((err + "\n" + output).Trim());
        return output;
    }
}
