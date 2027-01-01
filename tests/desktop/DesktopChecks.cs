using System;
using System.Linq;
using System.Reflection;
using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using LogicForge;

// Exercise the actual XAML without showing a window. Loaded never fires, so the
// test cannot start the Node bridge, collect a project or send a model request.
static class DesktopChecks
{
    [STAThread]
    static void Main()
    {
        var app = new Application();
        var window = new MainWindow();
        T Get<T>(string name) => (T)window.FindName(name);
        var shell = Get<Grid>("Shell");
        var stations = Get<UniformGrid>("Stations");
        var rack = Get<ScrollViewer>("Rack");
        Button Card(int i) => (Button)stations.Children[i];
        void Call(string name, params object[] args) => typeof(MainWindow)
            .GetMethod(name, BindingFlags.NonPublic | BindingFlags.Instance)!.Invoke(window, args);
        void Emit(object packet) => Call("Receive", JsonSerializer.SerializeToElement(packet));
        void Click(Button button)
        {
            Check(button.IsEnabled, "Unexpected disabled control " + button.Name);
            button.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
        }
        void Layout(double width, double height)
        {
            shell.Measure(new Size(width, height));
            shell.Arrange(new Rect(0, 0, width, height));
            shell.UpdateLayout();
            var close = Get<Button>("CloseButton");
            Check(close.ActualWidth > 0 && close.TranslatePoint(new Point(close.ActualWidth, 0), shell).X <= width,
                "Window controls clipped at width " + width);
        }
        void Load(int count, bool readOnly)
        {
            Emit(new
            {
                type = "project", readOnly, index = new { total = 12 }, gaps = Array.Empty<string>(),
                plcs = Enumerable.Range(1, count).Select(i => new
                {
                    name = "PLC_" + i, device = "S7-1200", blocks = 2, tags = 6, errors = 0, warnings = 0
                })
            });
            Emit(new { type = "idle", loaded = true });
        }

        var agent = new AgentWindow();
        Check(((Button)agent.FindName("Verify")).IsEnabled &&
            !((Button)agent.FindName("Diagnose")).IsEnabled &&
            !((Button)agent.FindName("Design")).IsEnabled, "Historical review without a live project");
        var pinned = new AgentWindow(@"C:\test\index.json", "digest", "PLC_6", "良品率");
        var station = (TextBox)pinned.FindName("Station");
        Check(station.IsReadOnly && station.Text == "PLC_6" &&
            !((Button)pinned.FindName("PickIndex")).IsEnabled &&
            ((TextBox)pinned.FindName("Goal")).Text == "良品率", "Pinned offline snapshot and station");
        Layout(1200, 805);
        Check(Get<Button>("LaunchAgent").IsEnabled, "Agent unavailable at startup");
        Check(Get<Border>("Landing").Visibility == Visibility.Visible, "Empty project");
        Get<TextBox>("Prompt").Text = "保留首页草稿";
        Emit(new
        {
            type = "project", sample = true, readOnly = true, name = "包装产线", gaps = Array.Empty<string>(),
            plcs = Enumerable.Range(1, 6).Select(i => new { name = "PLC_" + i, device = "示例", blocks = 3, tags = 3 })
        });
        Emit(new { type = "idle", loaded = true });
        Layout(window.MinWidth, window.MinHeight);
        Check(Get<Button>("LaunchAgent").Visibility == Visibility.Collapsed &&
            Get<Button>("LeaveSample").Visibility == Visibility.Visible &&
            Get<Button>("MemoryButton").Visibility == Visibility.Collapsed &&
            Get<Button>("Compare").Visibility == Visibility.Collapsed &&
            Get<StackPanel>("SampleActions").Visibility == Visibility.Visible &&
            Get<RadioButton>("Lookup").IsChecked == true && !Get<RadioButton>("ReadOnly").IsEnabled &&
            !Get<RadioButton>("Develop").IsEnabled && !Get<RadioButton>("Repair").IsEnabled, "Sample isolation");
        Check(Get<TextBox>("Prompt").Text.Length == 0, "Draft leaked into sample");
        Emit(new { type = "sampleClosed" });
        Emit(new { type = "idle", loaded = false });
        Check(Get<TextBox>("Prompt").Text == "保留首页草稿" && stations.Children.Count == 0 &&
            Get<Button>("LeaveSample").Visibility == Visibility.Collapsed, "Clean sample exit");
        Load(6, false);
        Layout(1200, 805);
        Check(stations.Children.Count == 6 && stations.Columns == 6, "Six stations in one row");
        Click(Card(1));
        Call("PreviewOrder", Card(1), 3);
        Check((string)Card(1).Tag == "PLC_2" && (string)Card(3).Tag == "PLC_4", "Preview committed too soon");
        Call("PreviewOrder", null, -1);
        Check((string)Card(1).Tag == "PLC_2", "Cancel should retain original order");
        Call("MoveStation", Card(1), 3);
        Get<TextBox>("Prompt").Text = "one\ntwo\nthree";
        foreach (double height in new[] { 805, 786, 780, 720, 684, window.MinHeight })
        {
            Layout(window.MinWidth, height);
            Check(rack.ScrollableHeight < 1 && Card(3).ActualHeight >= 150, "Station cards clipped at height " + height);
        }
        Get<RadioButton>("List").IsChecked = true;
        Layout(window.MinWidth, window.MinHeight);
        Check((string)Card(3).Tag == "PLC_2", "Order changed in list view");
        Click(Get<Button>("RestoreOrder"));
        Get<RadioButton>("Devices").IsChecked = true;
        Check((string)Card(1).Tag == "PLC_2", "Order reset");
        Get<RadioButton>("Develop").IsChecked = true;
        Check(Get<TextBlock>("Status").Text.Contains("PLC_2"), "Development station changed after reorder");
        Call("SetBusy", false);
        Check(!Get<Button>("LaunchAgent").IsEnabled, "Conflicting Agent action");
        Call("MoveStation", Card(1), 4);
        Check((string)Card(1).Tag == "PLC_2" && !Get<Button>("RestoreOrder").IsEnabled, "Reorder while busy");

        Load(6, true);
        Layout(1200, 805);
        Check(Get<RadioButton>("Lookup").IsChecked == true && !Get<RadioButton>("Repair").IsEnabled &&
            !Get<RadioButton>("ReadOnly").IsEnabled && !Get<RadioButton>("Develop").IsEnabled,
            "Read-only snapshot exposed cloud actions");
        Check(Get<Button>("LaunchAgent").IsEnabled && Get<Button>("LaunchAgent").Visibility == Visibility.Visible, "Offline Agent unavailable");
        Check(Get<TextBlock>("Build").Text.Contains("未编译"), "Missing evidence should never report compilation");
        Check(!window.IsLoaded, "Unexpected desktop startup");
        Console.WriteLine("PASS desktop layout, station ordering, focus and read-only controls");
    }

    static void Check(bool condition, string message)
    {
        if (!condition) throw new InvalidOperationException(message);
    }
}
