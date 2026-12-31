// Read-only LF_Chain/v1 adapter for the tested TIA V18 accessibility grid.
// Does not start software, change focus, click, connect, load or operate a CPU.
// Caller supplies the isolated .ap18 and a new TSV file for one raw sample.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using Accessibility;

internal static class ChainTableReader
{
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point p);
    [DllImport("user32.dll")] static extern int GetWindowThreadProcessId(IntPtr h, out int id);
    [DllImport("oleacc.dll")] static extern int AccessibleObjectFromPoint(Point pt, [MarshalAs(UnmanagedType.Interface)] out IAccessible acc, [MarshalAs(UnmanagedType.Struct)] out object child);
    static int Owner(IntPtr h) { int id; GetWindowThreadProcessId(h, out id); return id; }
    static void Need(bool ok, string message) { if (!ok) throw new InvalidOperationException(message); }
    static void Sample(IntPtr main, int pid, string rawFile)
    {
        // No focus changes. The pointer must be over LF_Stamp in row one.
        var pt = System.Windows.Forms.Cursor.Position;
        IAccessible grid = null; object child = null;
        Need(Owner(WindowFromPoint(pt)) == pid && AccessibleObjectFromPoint(pt, out grid, out child) == 0, "Place the pointer over LF_Stamp in the active V18 monitor table");
        Need(grid.get_accName(0) == "Grid-Control" && grid.accChildCount == 338 && grid.get_accValue(0) == "27:11" && grid.get_accValue(child) == "IndentLevel=1;Text=LF_Stamp", "Wrong grid");
        var lines = new List<string>(); var raw = new List<string>();
        for (int r = 1; r <= 26; r++)
        {
            foreach (int c in new[] { 2, 4, 9 })
            {
                int i = r * 12 + c + 1; string n = grid.get_accName(i), v = grid.get_accValue(i), d = grid.get_accDescription(i);
                string col = c == 2 ? "TagName" : c == 4 ? "Address" : "MonitorValue";
                Need(n == r + ":" + col && d.Contains(";ColumnID=" + col + ";") && !String.IsNullOrEmpty(v) && !v.Contains("\t") && !v.Contains("\n") && !v.Contains("\r"), "Missing or mismatched cell " + i);
                // Boolean cells can include a multi-line icon in their description.
                raw.Add(i + "\t" + n + "\t" + v + "\t" + d.Replace("\\", "\\\\").Replace("\r", "\\r").Replace("\n", "\\n").Replace("\t", "\\t"));
                lines.Add("MSAA " + i + " " + n + " Description: " + r + ":" + c + " Value: " + v);
            }
        }
        Need(GetForegroundWindow() == main, "Window changed");
        using (var stream = new FileStream(rawFile, FileMode.CreateNew, FileAccess.Write, FileShare.None))
        using (var writer = new StreamWriter(stream, new UTF8Encoding(false)))
            foreach (var line in raw) writer.WriteLine(line);
        Console.WriteLine(String.Join("\n", lines));
    }

    static int Main(string[] args)
    {
        try
        {
            SetProcessDPIAware();
            Console.OutputEncoding = new UTF8Encoding(false);
            Need(args.Length == 2, "usage: ChainTableReader.exe <bench.ap18> <new-raw.tsv>");
            var project = new FileInfo(args[0]);
            Need(project.Exists && project.Extension.Equals(".ap18", StringComparison.OrdinalIgnoreCase), "Expected .ap18");
            string title = "Siemens  -  " + Path.Combine(project.DirectoryName, Path.GetFileNameWithoutExtension(project.Name));
            string exe = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), @"Siemens\Automation\Portal V18\bin\Siemens.Automation.Portal.exe");
            var window = GetForegroundWindow();
            using (var p = Process.GetProcessById(Owner(window)))
            {
                Need(p.MainWindowHandle == window && p.MainWindowTitle.Equals(title, StringComparison.OrdinalIgnoreCase)
                  && p.MainModule.FileName.Equals(exe, StringComparison.OrdinalIgnoreCase), "Wrong V18 window or project");
                Sample(window, p.Id, args[1]);
            }
            return 0;
        }
        catch (Exception e) { Console.Error.WriteLine(e.Message); return 1; }
    }
}
