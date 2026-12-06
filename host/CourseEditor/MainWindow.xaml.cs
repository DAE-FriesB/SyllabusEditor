using System.ComponentModel;
using System.IO;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Interop;
using Microsoft.Web.WebView2.Core;

namespace CourseEditor;

/// <summary>
/// The window is only a frame around the web UI (wwwroot/, built from web/). Everything the UI cannot do
/// in a browser (files, pandoc, git, python build.py) goes through <see cref="Host"/> as JSON messages.
/// Files are served from one origin, https://editor.local/: /app/ = the UI, /course/ = the course repository.
/// </summary>
public partial class MainWindow : Window
{
    public const string Origin = "https://editor.local";
    readonly Host _host;
    bool _allowClose;
    bool _uiReady;

    public MainWindow()
    {
        InitializeComponent();
        _host = new Host(this);
        Loaded += async (_, _) => await InitAsync();
        Closing += OnClosing;
        SourceInitialized += (_, _) => DarkTitleBar();
        WindowState = WindowState.Maximized;
    }

    [DllImport("dwmapi.dll")]
    static extern int DwmSetWindowAttribute(IntPtr hwnd, int attribute, ref int value, int size);

    /// <summary>Title bar in the UI's navy (Windows 11; older versions ignore the colours).</summary>
    void DarkTitleBar()
    {
        var hwnd = new WindowInteropHelper(this).Handle;
        int on = 1, caption = 0x30_19_16, text = 0xF7_F0_EE;   // COLORREF = 0x00BBGGRR
        DwmSetWindowAttribute(hwnd, 20, ref on, sizeof(int));        // DWMWA_USE_IMMERSIVE_DARK_MODE
        DwmSetWindowAttribute(hwnd, 35, ref caption, sizeof(int));   // DWMWA_CAPTION_COLOR
        DwmSetWindowAttribute(hwnd, 36, ref text, sizeof(int));      // DWMWA_TEXT_COLOR
    }

    async Task InitAsync()
    {
        try
        {
            var dataDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "CourseEditor", "WebView2");
            var env = await CoreWebView2Environment.CreateAsync(null, dataDir);
            await Web.EnsureCoreWebView2Async(env);
        }
        catch (Exception e)
        {
            ShowError("Could not start WebView2 (the Edge runtime). Install it from https://go.microsoft.com/fwlink/p/?LinkId=2124703\n\n" + e.Message);
            return;
        }
        var core = Web.CoreWebView2;
        core.Settings.AreDevToolsEnabled = true;
        core.Settings.IsStatusBarEnabled = false;
        core.Settings.IsZoomControlEnabled = true;
        core.AddWebResourceRequestedFilter(Origin + "/*", CoreWebView2WebResourceContext.All);
        core.WebResourceRequested += OnResource;
        core.WebMessageReceived += (_, e) => _host.OnMessage(e.TryGetWebMessageAsString());
        core.DocumentTitleChanged += (_, _) => Title = core.DocumentTitle;
        core.NavigationCompleted += (_, _) => _uiReady = true;
        core.NewWindowRequested += (_, e) =>
        {
            // links and "open diagram" buttons open in the normal browser (course files via a file path)
            e.Handled = true;
            var uri = e.Uri;
            if (uri.StartsWith(Origin + "/course/")) uri = Path.Combine(_host.CourseRoot ?? "", Uri.UnescapeDataString(uri[(Origin.Length + 8)..].Split('?')[0]).Replace('/', '\\'));
            Host.ShellOpen(uri);
        };
        var index = Path.Combine(AppContext.BaseDirectory, "wwwroot", "index.html");
        if (!File.Exists(index)) { ShowError("wwwroot/index.html is missing: build the web UI first (cd web && npm run build)."); return; }
        core.Navigate(Origin + "/app/index.html");
    }

    void ShowError(string text)
    {
        StartupError.Text = text;
        StartupError.Visibility = Visibility.Visible;
        Web.Visibility = Visibility.Collapsed;
    }

    // ------------------------------------------------------------------ files for the web view
    void OnResource(object? sender, CoreWebView2WebResourceRequestedEventArgs e)
    {
        var uri = new Uri(e.Request.Uri);
        var path = Uri.UnescapeDataString(uri.AbsolutePath);
        string? file = null;
        if (path.StartsWith("/app/")) file = SafeJoin(Path.Combine(AppContext.BaseDirectory, "wwwroot"), path[5..]);
        else if (path.StartsWith("/course/") && _host.CourseRoot != null) file = SafeJoin(_host.CourseRoot, path[8..]);
        var core = Web.CoreWebView2;
        if (file == null || !File.Exists(file))
        {
            e.Response = core.Environment.CreateWebResourceResponse(null, 404, "Not Found", "Content-Type: text/plain");
            return;
        }
        try
        {
            var stream = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
            var headers = $"Content-Type: {MimeType(file)}\r\nCache-Control: no-store\r\nAccess-Control-Allow-Origin: *";
            e.Response = core.Environment.CreateWebResourceResponse(stream, 200, "OK", headers);
        }
        catch (IOException)
        {
            e.Response = core.Environment.CreateWebResourceResponse(null, 503, "Busy", "Content-Type: text/plain");
        }
    }

    static string? SafeJoin(string root, string rel)
    {
        var full = Path.GetFullPath(Path.Combine(root, rel.TrimStart('/').Replace('/', Path.DirectorySeparatorChar)));
        var r = Path.GetFullPath(root).TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;
        return full.StartsWith(r, StringComparison.OrdinalIgnoreCase) ? full : null;
    }

    static string MimeType(string file) => Path.GetExtension(file).ToLowerInvariant() switch
    {
        ".html" or ".htm" => "text/html; charset=utf-8",
        ".js" or ".mjs" => "text/javascript; charset=utf-8",
        ".css" => "text/css; charset=utf-8",
        ".json" => "application/json",
        ".svg" => "image/svg+xml",
        ".png" => "image/png",
        ".jpg" or ".jpeg" => "image/jpeg",
        ".gif" => "image/gif",
        ".webp" => "image/webp",
        ".emf" => "image/emf",
        ".ttf" => "font/ttf",
        ".woff" => "font/woff",
        ".woff2" => "font/woff2",
        ".pdf" => "application/pdf",
        ".md" or ".txt" or ".yaml" or ".yml" => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    };

    // ------------------------------------------------------------------ messages to the web view
    public void Post(JsonObject message)
    {
        void Send() { if (Web.CoreWebView2 != null) Web.CoreWebView2.PostWebMessageAsJson(message.ToJsonString()); }
        if (Dispatcher.CheckAccess()) Send(); else Dispatcher.InvokeAsync(Send);
    }

    public void Event(string name, object? data) =>
        Post(new JsonObject { ["event"] = name, ["data"] = JsonSerializer.SerializeToNode(data, Host.Json) });

    // ------------------------------------------------------------------ closing: ask the UI about unsaved work
    void OnClosing(object? sender, CancelEventArgs e)
    {
        if (_allowClose || !_uiReady) { _host.Dispose(); return; }
        e.Cancel = true;
        Event("closing", null);
    }

    public void ConfirmClose(bool ok)
    {
        if (!ok) return;
        _allowClose = true;
        Dispatcher.InvokeAsync(Close);
    }
}
