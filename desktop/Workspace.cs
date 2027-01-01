using System;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Text.Json;
using System.Linq;
using System.Windows.Input;

namespace LogicForge;

public partial class MainWindow
{
    string focusStation = "";

    record Station(string Name, string Device, int Blocks, int Tags, int? Errors, int? Warnings);
    Station[] devices = Array.Empty<Station>();
    void InitializeWorkspace()
    {
        Width = Math.Min(Width, SystemParameters.WorkArea.Width);
        Height = Math.Min(Height, SystemParameters.WorkArea.Height);
        StateChanged += (_, _) =>
        {
            bool full = WindowState == WindowState.Maximized;
            Zoom.Content = full ? "\uE923" : "\uE922";
            Shell.Margin = new Thickness(full ? SystemParameters.WindowResizeBorderThickness.Left + 4 : 0);
        };
        List.Checked += (_, _) => DrawStations();
        Devices.Checked += (_, _) => DrawStations();
        Prompt.GotKeyboardFocus += (_, _) => Composer.BorderBrush = ColorOf("#3276F5");
        Prompt.LostKeyboardFocus += (_, _) => Composer.BorderBrush = ColorOf("#CCDCEF");
        Rack.SizeChanged += (_, _) => SizeStations();
        Shell.SizeChanged += (_, _) => AdaptLayout();
        BuildBadge.Visibility = Visibility.Collapsed;
        ShowView(false);
    }

    void AdaptLayout()
    {
        bool narrow = Shell.ActualWidth < 1170;
        VersionText.Visibility = FolderLabel.Visibility = HealthLabel.Visibility = Shortcut.Visibility =
            narrow ? Visibility.Collapsed : Visibility.Visible;
        HealthIcon.Margin = FolderIconPath.Margin = new Thickness(0, 0, narrow ? 0 : 8, 0);

        // Keep the station rack visible on short displays, even with a multiline draft.
        bool compact = Shell.ActualHeight < 786;
        ContentArea.Margin = compact ? new Thickness(28, 9, 28, 10) : new Thickness(28, 18, 28, 16);
        bool inline = compact && (Output.Visibility != Visibility.Visible || Shell.ActualWidth >= 1240);
        Model.Visibility = compact && Shell.ActualWidth < 1100 ? Visibility.Collapsed : Visibility.Visible;
        Grid.SetRow(QuickActions, inline ? 0 : 1);
        Grid.SetColumn(QuickActions, inline ? 1 : 0);
        Grid.SetColumnSpan(QuickActions, inline ? 1 : 3);
        QuickActions.Margin = inline ? new Thickness(18, 0, 0, 0) : new Thickness(0, 14, 0, 0);
        AssistantPanel.Padding = compact ? new Thickness(18, 10, 18, 12) : new Thickness(22, 15, 22, 19);
        AssistantBar.Margin = new Thickness(0, 0, 0, compact ? 9 : 13);
        Composer.Padding = compact ? new Thickness(12, 7, 12, 7) : new Thickness(14, 12, 12, 12);
        Prompt.MinHeight = compact ? 33 : 45;
        Prompt.MaxHeight = compact ? 56 : 86;
    }

    void MoveIllustration(object sender, MouseEventArgs e)
    {
        if (!Motion.Enabled || Landing.ActualWidth == 0 || Landing.ActualHeight == 0) return;
        var cursor = e.GetPosition(Landing);
        Drift.BeginAnimation(TranslateTransform.XProperty, null);
        Drift.BeginAnimation(TranslateTransform.YProperty, null);
        Drift.X = (cursor.X / Landing.ActualWidth - .5) * 10;
        Drift.Y = (cursor.Y / Landing.ActualHeight - .5) * 8;
    }

    void RestIllustration(object sender, MouseEventArgs e)
    {
        Motion.Move(Drift, TranslateTransform.XProperty, 0, 320);
        Motion.Move(Drift, TranslateTransform.YProperty, 0, 320);
    }

    void Minimize(object sender, RoutedEventArgs e) => SystemCommands.MinimizeWindow(this);
    void Maximize(object sender, RoutedEventArgs e)
    {
        if (WindowState == WindowState.Maximized) SystemCommands.RestoreWindow(this);
        else SystemCommands.MaximizeWindow(this);
    }
    void Quit(object sender, RoutedEventArgs e) => Close();
    void Overview(object sender, RoutedEventArgs e) => ShowView(false);
    void Chat(object sender, RoutedEventArgs e) => ShowView(true);
    void ShowView(bool conversation)
    {
        if (conversation != (Thread.Visibility == Visibility.Visible))
        {
            Motion.Move(TabSlide, TranslateTransform.XProperty, conversation ? OverviewTab.Width : 0, 260, true);
            Motion.Enter(conversation ? Thread : Welcome);
        }
        Thread.Visibility = conversation ? Visibility.Visible : Visibility.Collapsed;
        Welcome.Visibility = conversation ? Visibility.Collapsed : Visibility.Visible;
        BlankChat.Visibility = Feed.Children.Count == 0 ? Visibility.Visible : Visibility.Collapsed;
        QuickActions.Visibility = locked || (offlineRead && !sampleMode) || (conversation && Feed.Children.Count > 0)
            ? Visibility.Collapsed : Visibility.Visible;
        SampleActions.Visibility = sampleMode ? Visibility.Visible : Visibility.Collapsed;
        Presets.Visibility = sampleMode || offlineRead ? Visibility.Collapsed : Visibility.Visible;
        foreach (var tab in new[] { OverviewTab, ChatTab })
        {
            bool active = (tab == ChatTab) == conversation;
            tab.Foreground = active ? (Brush)FindResource("Blue") : ColorOf("#516175");
            tab.FontWeight = active ? FontWeights.DemiBold : FontWeights.Normal;
        }
    }
    void ClearFocus(object sender, RoutedEventArgs e) => SetStation("");
    void SetStation(string name)
    {
        focusStation = name;
        UpdateMemoryBadge();
        FocusChip.Visibility = name.Length > 0 ? Visibility.Visible : Visibility.Collapsed;
        FocusChip.Content = new TextBlock { Text = name + "    ×", TextTrimming = TextTrimming.CharacterEllipsis };
        FocusChip.ToolTip = "清除重点站点 " + name;
        All.Content = name.Length > 0 ? "返回全部站点" : "全部站点";
        All.IsEnabled = !busy && name.Length > 0;
        All.Visibility = name.Length > 0 ? Visibility.Visible : Visibility.Collapsed;
        var chosen = devices.FirstOrDefault(s => s.Name == name);
        StationDetail.Text = chosen != null ? $"{name}    /    {chosen.Device}    ·    {chosen.Blocks} 个程序块    ·    {chosen.Tags} 个变量"
            : devices.Length > 0 ? "点击站点聚焦助手，拖动六点手柄调整显示顺序" : "仅分析离线工程副本";
        StationDetail.ToolTip = StationDetail.Text;
        foreach (Button b in Stations.Children)
        {
            bool active = b.Tag as string == name;
            b.Foreground = active ? ColorOf("#1159CA") : ColorOf("#16293E");
            b.Background = active ? ColorOf("#E1EFFF") : (Brush)FindResource("Glass");
            b.BorderBrush = active ? ColorOf("#3377F2") : ColorOf("#CEDFF1");
            System.Windows.Automation.AutomationProperties.SetHelpText(b, active ? "已聚焦，再次点击取消" : "点击聚焦此站点");
        }
        Mode();
    }
    void SizeStations()
    {
        if (devices.Length == 0 || Rack.ActualWidth <= 0) return;
        bool list = List.IsChecked == true;
        int capacity = Math.Clamp((int)((Rack.ActualWidth - 16) / 142), 1, 8);
        int columns = list ? 1 : Math.Min(capacity, devices.Length);
        Stations.Columns = columns;
        Stations.MaxWidth = list ? double.PositiveInfinity : columns * 232;
        int rows = (devices.Length + columns - 1) / columns;
        double available = Math.Floor(Rack.ActualHeight / rows) - 9;
        foreach (Button button in Stations.Children)
            button.Height = list ? Math.Clamp(available, 35, 47) : Math.Clamp(available, 150, 264);
    }

    static TextBlock Caption(string text, double size, string? tone = null, bool strong = false)
    {
        var label = new TextBlock
        {
            Text = text, FontSize = size, TextTrimming = TextTrimming.CharacterEllipsis,
            VerticalAlignment = VerticalAlignment.Center, TextAlignment = TextAlignment.Center,
            FontWeight = strong ? FontWeights.DemiBold : FontWeights.Normal
        };
        if (tone != null) label.Foreground = ColorOf(tone);
        return label;
    }

    Grid StationListRow(Button button, Station station, string tone)
    {
        var row = new Grid { Margin = new Thickness(10, 0, 7, 0) };
        foreach (var width in new[] { 1.1, 2, 1, 1, 2 })
            row.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(width, GridUnitType.Star) });
        var fields = new[] { station.Name, station.Device, station.Blocks + " 个块", station.Tags + " 个变量", CompileText(station) };
        for (int i = 0; i < fields.Length; i++)
        {
            var label = Caption(fields[i], 13, i == 4 ? tone : null, i == 0);
            label.ToolTip = fields[i];
            Grid.SetColumn(label, i);
            row.Children.Add(label);
        }
        row.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        var grip = Grip(button);
        Grid.SetColumn(grip, fields.Length);
        row.Children.Add(grip);
        return row;
    }

    Grid StationCard(Button button, Station station, string tone)
    {
        var card = new Grid { Margin = new Thickness(11, 8, 11, 12) };
        card.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        card.RowDefinitions.Add(new RowDefinition());
        card.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        card.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });

        var header = new DockPanel();
        var handle = Grip(button);
        DockPanel.SetDock(handle, Dock.Right);
        header.Children.Add(handle);
        header.Children.Add(new System.Windows.Shapes.Ellipse
        {
            Width = 7, Height = 7, Fill = ColorOf(tone), Margin = new Thickness(2, 1, 7, 0), ToolTip = CompileText(station)
        });
        var title = Caption(station.Name, 16, null, true);
        title.TextAlignment = TextAlignment.Left;
        title.FontFamily = new FontFamily("Segoe UI Semibold, Microsoft YaHei UI");
        header.Children.Add(title);
        card.Children.Add(header);

        var image = new ControllerDrawing { Margin = new Thickness(1, 4, 1, 6), MaxHeight = 135 };
        Grid.SetRow(image, 1);
        card.Children.Add(image);
        var device = Caption(station.Device, 12, "#435C77");
        device.ToolTip = station.Device;
        Grid.SetRow(device, 2);
        card.Children.Add(device);
        var meta = Caption($"{station.Blocks} 块   ·   {station.Tags} 变量", 12, "#506985");
        meta.Margin = new Thickness(0, 5, 0, 0);
        Grid.SetRow(meta, 3);
        card.Children.Add(meta);
        return card;
    }

    void DrawStations()
    {
        Stations.Children.Clear();
        bool list = List.IsChecked == true;
        Empty.Visibility = devices.Length == 0 ? Visibility.Visible : Visibility.Collapsed;
        Rack.Visibility = devices.Length > 0 ? Visibility.Visible : Visibility.Collapsed;
        Texture.Visibility = list ? Visibility.Collapsed : Visibility.Visible;
        DiagramNote.Text = list ? "数据来自离线快照" : "设备示意 · 不代表实际接线";
        foreach (var station in displayOrder)
        {
            var button = new Button
            {
                Style = (Style)FindResource("Station"), Tag = station.Name,
                ToolTip = $"{station.Name}   {station.Device}\n{station.Blocks} 个程序块  ·  {station.Tags} 个变量\n" + CompileText(station)
            };
            System.Windows.Automation.AutomationProperties.SetName(button, station.Name);
            button.Click += (_, _) => SetStation(focusStation == station.Name ? "" : station.Name);
            button.PreviewKeyDown += StationKeys;
            string tone = offlineRead || station.Errors == null || station.Warnings == null ? "#647991"
                : station.Errors > 0 ? "#C33939" : station.Warnings > 0 ? "#A15C0A" : "#077D65";
            button.Content = list ? StationListRow(button, station, tone) : StationCard(button, station, tone);
            Stations.Children.Add(button);
        }
        SetStation(focusStation);
        SizeStations();
        if (IsLoaded) Motion.Enter(Stations);
    }

    string CompileText(Station s) => sampleMode ? "虚构示例 · 未编译" : offlineRead ? "只读采集 · 未编译" : s.Errors == null || s.Warnings == null ? "编译结果未知" : $"离线编译   {s.Errors} 错误   {s.Warnings} 警告";

    void Inspect(object sender, RoutedEventArgs e)
    {
        if (sender is Button button && button.Tag is string query) InspectLocal(focusStation, query);
    }
    void InspectLocal(string station, string query)
    {
        if (busy || !loaded || locked) return;
        SetStation(station);
        var draft = Prompt.Text;
        Lookup.IsChecked = true;
        Prompt.Text = query;
        Submit(Send, new RoutedEventArgs());
        Prompt.Text = draft; Prompt.CaretIndex = draft.Length;
    }
    void FillQuestion(string station, string query)
    {
        if (busy || locked) return;
        SetStation(station);
        ReadOnly.IsChecked = true;
        string topic = station.Length > 0 ? station + " " + query : query;
        var draft = "请核对「" + topic + "」的调用路径、主要读写和上游来源，列出证据和仍需确认的地方。";
        if (Prompt.Text.Length > 0) draft = Prompt.Text.TrimEnd() + "\n" + draft;
        Prompt.Text = draft; Prompt.CaretIndex = draft.Length; Prompt.Focus();
    }
    TextBox Section(string label, string text, string color)
    {
        var row = Body(text);
        row.Background = ColorOf(color);
        row.Padding = new Thickness(12, 9, 12, 9);
        row.FontSize = 13;
        row.Text = label.Length == 0 ? text : label + "\n" + text;
        return row;
    }
    Button LinkButton(string name, Action click)
    {
        var button = new Button { Content = name, Style = (Style)FindResource("Chip"), Foreground = ColorOf("#175BCA"), Margin = new Thickness(0, 4, 7, 4) };
        button.Click += (_, _) => click();
        return button;
    }
    void ShowEvidence(JsonElement e)
    {
        if (trace == null || detail == null) return;
        var notes = e.GetProperty("notes").EnumerateArray().Select(n => n.ToString()).ToArray();
        var summary = S(e, "summary");
        trace.AppendText("本机初查 · 仅供核对\n" + summary + "\n\n");
        detail.Header = "查看本机运算和调用路径";
        if (answer?.Parent is StackPanel panel)
        {
            if (notes.Length > 0) panel.Children.Insert(1, Section("本机初查 · 待核对", string.Join("\n", notes), "#FFF6E3"));
            if (answer.Text == "正在读取工程证据…") answer.Text = "MiMoCode 正在核对源码与报修读数…";
        }
    }
    void ShowReferences(JsonElement e)
    {
        if (answer?.Parent is not StackPanel panel) return;
        var title = (TextBlock)panel.Children[0];
        var originalStation = focusStation;
        var originalQuery = lastQuery;
        title.Text = "本机查询    /    " + S(e, "text");
        answer.Visibility = Visibility.Collapsed;
        var notes = e.GetProperty("notes").EnumerateArray().Select(n => n.ToString()).ToArray();
        if (notes.Length > 0) panel.Children.Add(Section("待核对 · 静态线索", string.Join("\n", notes), "#FFF6E3"));
        if (e.TryGetProperty("origins", out var origins) && origins.GetArrayLength() > 0)
            panel.Children.Add(Section("跨站写入候选  /  需核对触发条件与传输结果", string.Join("\n\n", origins.EnumerateArray().Select(x => x.ToString())), "#E7F5EF"));
        var edges = e.GetProperty("edges").EnumerateArray().Select(x =>
            (S(x, "depth") == "0" ? "直接写入" : "上游 " + S(x, "depth")) + "    " + S(x, "line") + (S(x, "route").Length == 0 ? "" : "    ·    " + S(x, "route"))).ToArray();
        if (edges.Length > 0) panel.Children.Add(Section("运算与调用路径", string.Join("\n", edges), "#EDF5FF"));
        var links = new WrapPanel { Margin = new Thickness(0, 7, 0, 0) };
        if (!offlineRead) links.Children.Add(LinkButton("带入 AI 诊断 ↗", () => FillQuestion(originalStation, originalQuery)));
        foreach (var a in e.GetProperty("actions").EnumerateArray())
        {
            string plc = S(a, "plc"), q = S(a, "text");
            var go = LinkButton(plc + "  ·  " + q, () => InspectLocal(plc, q));
            go.ToolTip = "本机继续追踪 " + q;
            links.Children.Add(go);
        }
        panel.Children.Add(links);
        if (e.TryGetProperty("nativeRows", out var native) && native.GetArrayLength() > 0)
        {
            var detailRows = Section("", string.Join("\n\n", native.EnumerateArray().Select(x => x.ToString())), "#F1F6FB");
            panel.Children.Add(new Expander { Header = "博图交叉引用  /  相同位置合并显示", IsExpanded = native.GetArrayLength() <= 5, Content = detailRows, Margin = new Thickness(0, 8, 0, 0) });
        }
        var records = e.GetProperty("rows").EnumerateArray().Select(x => x.ToString()).ToArray();
        var items = e.GetProperty("items").EnumerateArray().ToArray();
        if (items.Length > 0 && items.Length == records.Length)
        {
            foreach (var group in items.Select((item, i) => (plc: S(item, "plc"), query: S(item, "query"), text: records[i])).GroupBy(r => r.plc))
            {
                var list = new StackPanel();
                foreach (var row in group)
                {
                    var go = LinkButton(row.text, () => InspectLocal(row.plc, row.query));
                    go.Margin = new Thickness(0, 2, 0, 2); go.HorizontalContentAlignment = HorizontalAlignment.Left; go.ToolTip = "打开 " + row.plc + " " + row.query;
                    list.Children.Add(go);
                }
                panel.Children.Add(new Expander { Header = group.Key + "   /   " + group.Count() + " 条记录", IsExpanded = originalStation.Length > 0 || items.Length <= 18, Content = list, Margin = new Thickness(0, 8, 0, 0) });
            }
        }
        else if (records.Length > 0)
        {
            var rows = Section("", string.Join("\n", records), "#F7F9FC");
            if (records.Length <= 6 || edges.Length == 0) panel.Children.Add(rows);
            else panel.Children.Add(new Expander { Header = "展开引用清单（" + records.Length + "）", Content = rows, Margin = new Thickness(0, 8, 0, 0) });
        }
        var note = Body(S(e, "limits")); note.Foreground = ColorOf("#64748B"); note.FontSize = 12; note.Margin = new Thickness(0, 10, 0, 4); panel.Children.Add(note);
        foreach (var c in e.GetProperty("cards").EnumerateArray())
        {
            var path = S(c, "where") + "  ·  " + S(c, "title") + "   /   " + S(c, "role") + "    " + S(c, "route");
            var source = Body(S(c, "source")); source.FontFamily = new FontFamily("Cascadia Mono, Consolas, Microsoft YaHei UI");
            source.Background = ColorOf("#F1F5FA"); source.Padding = new Thickness(14); source.FontSize = 13;
            var toggle = new Button { Content = "＋    " + path, Background = ColorOf("#F1F5FA"), Margin = new Thickness(0, 7, 0, 0), HorizontalContentAlignment = HorizontalAlignment.Left, ToolTip = path };
            source.Visibility = Visibility.Collapsed;
            toggle.Click += (_, _) => { bool show = source.Visibility != Visibility.Visible; source.Visibility = show ? Visibility.Visible : Visibility.Collapsed; toggle.Content = (show ? "－    " : "＋    ") + path; };
            panel.Children.Add(toggle); panel.Children.Add(source);
        }
        Dispatcher.BeginInvoke(() => { if (title.IsVisible) Scroll.ScrollToVerticalOffset(Math.Max(0, title.TranslatePoint(new Point(), Feed).Y - 20)); });
    }

    void RenderProject(JsonElement e)
    {
        int? Num(JsonElement p, string key) => int.TryParse(S(p, key), out var n) ? n : null;
        devices = e.GetProperty("plcs").EnumerateArray().Select(p => new Station(S(p, "name"), S(p, "device"), Num(p, "blocks") ?? 0, Num(p, "tags") ?? 0, Num(p, "errors"), Num(p, "warnings"))).ToArray();
        int errors = devices.Sum(s => s.Errors ?? 0), warnings = devices.Sum(s => s.Warnings ?? 0);
        bool unknown = devices.Length == 0 || devices.Any(s => s.Errors == null || s.Warnings == null);
        bool good = !unknown && errors == 0 && warnings == 0;
        ShowProjectState(true);
        ResetRack();
        BuildBadge.Visibility = Visibility.Visible;
        BuildBadge.Background = ColorOf(offlineRead ? "#D5E7FF" : errors > 0 ? "#FFE5E6" : good ? "#DDF4EC" : "#FFF0D7");
        StateDot.Fill = Build.Foreground = ColorOf(offlineRead ? "#185ABD" : errors > 0 ? "#AD243A" : good ? "#087855" : "#885210");
        Build.Text = errors > 0 ? "离线编译有错误" : unknown ? "编译结果不完整" : "离线编译通过";
        BuildDetail.Text = unknown ? "部分站点未核验" : $"{errors} 个错误     {warnings} 个警告";
        bool hasEvidence = e.TryGetProperty("evidence", out var ev) && ev.ValueKind == JsonValueKind.Object;
        if (offlineRead)
        {
            Build.Text = "只读采集 · 未编译";
            BuildDetail.Text = "交叉引用未核验";
            if (hasEvidence && Num(ev, "refs") is int refs)
            {
                string links = Num(ev, "links") is int count ? $"连接 {count} 条" : "连接未核验";
                BuildDetail.Text = $"引用 {refs} 条  ·  " + links;
            }
            if (!sampleMode) QuickActions.Visibility = Visibility.Collapsed;
        }
        Totals.Text = offlineRead ? "TIA Portal V21    ·    只读快照" : "TIA Portal V21    ·    离线副本";
        if (sampleMode)
        {
            Build.Text = "虚构示例 · 未编译";
            BuildDetail.Text = "无现场读数";
            Totals.Text = "本机示例    ·    仅供查询";
        }
        PlcCount.ShowCount(devices.Length);
        BlockCount.ShowCount(devices.Sum(s => s.Blocks));
        TagCount.ShowCount(devices.Sum(s => s.Tags));
        var gaps = e.GetProperty("gaps").EnumerateArray().Select(g => g.ToString()).ToArray();
        Build.ToolTip = (offlineRead && hasEvidence && Num(ev, "read") is int read && Num(ev, "total") is int total ? $"完整交叉引用 {read}/{total} 个块\n" : "") + string.Join("\n", gaps);
        Status.Text = gaps.Length == 0 ? "已加载离线快照" : "已加载离线快照  ·  " + gaps.Length + " 项覆盖提示，悬停查看";
        if (sampleMode) Status.Text = "试试「追踪入库数量」，再点 PLC_5 的入库合计";
        Status.ToolTip = BuildBadge.ToolTip = Build.ToolTip;
        DrawStations();
    }
}
