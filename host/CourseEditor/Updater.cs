using Velopack;
using Velopack.Sources;

namespace CourseEditor;

/// <summary>
/// Updates from the GitHub releases of this (public) repository, which the release workflow publishes
/// when a version tag is pushed. Only an installed app updates itself: a build run from Visual Studio
/// or publish/ does nothing here.
/// </summary>
public static class Updater
{
    public const string ReleasesRepo = "https://github.com/DAE-FriesB/SyllabusEditor";

    static UpdateManager? _mgr;
    static UpdateInfo? _ready;

    static UpdateManager Manager => _mgr ??= new UpdateManager(new GithubSource(ReleasesRepo, null, false));

    /// <summary>version of the running app ("dev" when it is not installed)</summary>
    public static string Version
    {
        get
        {
            try { return Manager.IsInstalled ? Manager.CurrentVersion?.ToString() ?? "?" : "dev"; }
            catch { return "dev"; }
        }
    }

    /// <summary>
    /// checks for a newer release and downloads it; returns its version, or null when there is none.
    /// A downloaded update is also installed on the next start if you don't restart now.
    /// </summary>
    public static async Task<string?> CheckAsync()
    {
        if (_ready != null) return _ready.TargetFullRelease.Version.ToString();
        try
        {
            if (!Manager.IsInstalled) return null;
            var info = await Manager.CheckForUpdatesAsync();
            if (info == null) return null;
            await Manager.DownloadUpdatesAsync(info);
            _ready = info;
            return info.TargetFullRelease.Version.ToString();
        }
        catch { return null; }   // offline, GitHub unreachable...: try again later
    }

    /// <summary>installs the downloaded update and restarts the app (exits this process)</summary>
    public static bool ApplyAndRestart()
    {
        if (_ready == null) return false;
        Manager.ApplyUpdatesAndRestart(_ready.TargetFullRelease);
        return true;
    }
}
