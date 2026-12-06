using System.IO;
using System.Text.RegularExpressions;

namespace CourseEditor;

/// <summary>
/// Page number of every numbered section, read from the paginated viewer (dist/index.html, written by
/// `build.py web`). Same logic as web/src/pagemap.ts.
/// </summary>
public static partial class PageMap
{
    [GeneratedRegex("data-page-number=\"(\\d+)\"|<h[1-6][^>]*\\sdata-number=\"([^\"]+)\"")]
    private static partial Regex Marker();

    /// <summary>The exercises' page map, written by `build.py exercises`: {"pages": {"3.1": 2, ...}}.</summary>
    public static object? ReadJson(string file)
    {
        if (!File.Exists(file)) return null;
        var pages = System.Text.Json.Nodes.JsonNode.Parse(File.ReadAllText(file))?["pages"]?.AsObject();
        var map = pages?.ToDictionary(kv => kv.Key, kv => (int)kv.Value!) ?? new Dictionary<string, int>();
        return new { stamp = File.GetLastWriteTimeUtc(file).ToString("o"), pages = map, total = map.Count == 0 ? 0 : map.Values.Max() };
    }

    public static object? Read(string file)
    {
        if (!File.Exists(file)) return null;
        var html = File.ReadAllText(file);
        var pages = new Dictionary<string, int>();
        int page = 0, total = 0;
        foreach (Match m in Marker().Matches(html))
        {
            if (m.Groups[1].Success) { page = int.Parse(m.Groups[1].Value); total = Math.Max(total, page); }
            else if (!pages.ContainsKey(m.Groups[2].Value)) pages[m.Groups[2].Value] = page;
        }
        return new { stamp = File.GetLastWriteTimeUtc(file).ToString("o"), pages, total };
    }
}
