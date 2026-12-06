using System.Collections.Generic;
using System.IO;
using System.Text.Json;

namespace CourseEditor;

/// <summary>%APPDATA%\CourseEditor\settings.json</summary>
public sealed class Settings
{
    public string? LastCourse { get; set; }
    /// <summary>course folders opened before, most recent first</summary>
    public List<string> RecentCourses { get; set; } = new();

    static string FilePath => Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "CourseEditor", "settings.json");

    public static Settings Load()
    {
        try { return JsonSerializer.Deserialize<Settings>(File.ReadAllText(FilePath)) ?? new Settings(); }
        catch { return new Settings(); }
    }

    public void Save()
    {
        try
        {
            Directory.CreateDirectory(Path.GetDirectoryName(FilePath)!);
            File.WriteAllText(FilePath, JsonSerializer.Serialize(this, new JsonSerializerOptions { WriteIndented = true }));
        }
        catch { /* settings are a convenience */ }
    }
}
