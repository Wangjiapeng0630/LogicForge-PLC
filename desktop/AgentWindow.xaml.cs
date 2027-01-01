using System;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using Microsoft.Win32;

namespace LogicForge;

public partial class MainWindow
{
    string snapshotIndex = "", snapshotHash = "";
    void OpenAgent(object sender, RoutedEventArgs e)
    {
        if (busy || sampleMode) return;
        new AgentWindow(loaded ? snapshotIndex : "", loaded ? snapshotHash : "",
            loaded ? focusStation : "", Prompt.Text) { Owner = this }.ShowDialog();
    }
}

public partial class AgentWindow : Window
{
    readonly CancellationTokenSource closing = new();
    readonly string boundHash;
    string indexFile = "", observations = "", target = "", term = "", index = "";
    string plan = "", planId = "", output = "", diagnosis = "";
    bool busy;

    public AgentWindow(string source = "", string hash = "", string station = "", string prompt = "")
    {
        InitializeComponent();
        boundHash = hash;
        Width = Math.Min(Width, SystemParameters.WorkArea.Width);
        Height = Math.Min(Height, SystemParameters.WorkArea.Height);
        Station.Text = station;
        Station.IsReadOnly = station.Length != 0;
        Goal.Text = prompt;
        PickIndex.IsEnabled = hash.Length == 0;
        ChangeSource(source);
        Station.TextChanged += (_, _) => InvalidateResult();
        Goal.TextChanged += (_, _) => InvalidateResult();
        Closed += (_, _) => closing.Cancel();
    }

    void InvalidateResult()
    {
        index = boundHash;
        term = target = output = plan = planId = diagnosis = "";
        Design.IsEnabled = Output.IsEnabled = false;
        Verify.Content = "选择已有试验并复核";
        Verify.IsEnabled = true;
        Diagnose.IsEnabled = indexFile.Length > 0;
        Stage.Foreground = (Brush)FindResource("Blue");
        Stage.Text = indexFile.Length == 0 ? "等待选择快照" : "快照已选  ·  尚未诊断";
        Design.ToolTip = "先运行本机诊断，检查能否隔离先读后求和的路径";
        Headline.Text = "从一个可核对的现象开始";
        Details.Text = "例如「良品率更新晚一拍，清零后看不出来」。\n\n诊断会追踪变量和程序块，列出假设与待核对条件。选择观测样本可以逐条检验反例。\n\n若有受支持的调用顺序，设计试验后可打开证据目录，将 design 下的 trial 文件夹交给本机宿主。宿主需逐次审批，在全新 V18 副本与虚拟 CPU 上执行。\n\n已有 V18 历史记录可直接点「选择已有试验并复核」，打开可信本机目录的 plan.json。将读取计划绑定的本机快照、XML、双读表和事件记录。若先选了快照或站点，必须与记录匹配。";
        Rows.Visibility = Visibility.Collapsed;
        Footer.Text = "只分析文件。装载和运行由单独审批的本机仿真宿主执行。";
        ReportScroll.ScrollToTop();
    }

    void ChangeSource(string file)
    {
        indexFile = file;
        SourceName.Text = file.Length == 0 ? "支持已经采集的离线快照" : Path.GetFileName(Path.GetDirectoryName(file));
        SourceName.ToolTip = file;
        PickIndex.Content = file.Length == 0 ? "选择工程快照  ·  index.json" : boundHash.Length > 0 ? "已绑定当前工程快照" : "更换工程快照";
        observations = "";
        Samples.Content = "＋  添加观测样本（可选）";
        InvalidateResult();
    }

    string? Choose(string filter)
    {
        var dialog = new OpenFileDialog { Filter = filter, CheckFileExists = true };
        return dialog.ShowDialog(this) == true ? dialog.FileName : null;
    }
    void ChooseSnapshot(object sender, RoutedEventArgs e)
    {
        if (Choose("快照索引|index.json") is string file) ChangeSource(file);
    }
    void ChooseObservations(object sender, RoutedEventArgs e)
    {
        if (observations.Length > 0) observations = "";
        else if (Choose("观测样本|*.json") is string file) observations = file;
        else return;
        Samples.Content = observations.Length == 0 ? "＋  添加观测样本（可选）" : "移除样本  ·  " + Path.GetFileName(observations);
        InvalidateResult();
    }

    void ShowOutput(object sender, RoutedEventArgs e)
    {
        if (Directory.Exists(output))
            Process.Start(new ProcessStartInfo("explorer.exe") { ArgumentList = { output } });
    }
    void CloseWindow(object sender, RoutedEventArgs e) => Close();
    async void RunDiagnosis(object sender, RoutedEventArgs e) => await Run("diagnose");
    async void DesignTrial(object sender, RoutedEventArgs e) => await Run("design");
    async void VerifyTrial(object sender, RoutedEventArgs e)
    {
        if (plan.Length != 0) await Run("verify", plan);
        else if (Choose("已完成的试验|plan.json") is string file) await Run("verify", file);
    }
    static string Value(JsonElement data, string key) =>
        data.TryGetProperty(key, out var item) ? item.ToString() : "";

    async Task Run(string action, string trial = "")
    {
        if (busy) return;
        if (action == "diagnose") InvalidateResult();
        output = "";
        Output.IsEnabled = false;
        busy = true;
        Inputs.IsEnabled = false;
        Progress.Visibility = Visibility.Visible;
        Stage.Foreground = (Brush)FindResource("Blue");
        Stage.Text = "本机 Agent 运行中";
        Headline.Text = action == "verify" ? "重新核对计划、XML 与两份读数" : "读取快照与网络证据";
        Details.Text = "";
        Rows.Visibility = Visibility.Collapsed;
        ReportScroll.ScrollToTop();
        try
        {
            var data = await InvokeAgent(new {
                action, indexFile, index, observations, term, planId, diagnosis, plan = trial,
                plc = target.Length == 0 ? Station.Text.Trim() : target, goal = Goal.Text.Trim()
            }, closing.Token);
            var state = Value(data, "state");
            if (state == "error") throw new InvalidDataException(Value(data, "detail"));
            output = Value(data, "out");
            if (indexFile.Length > 0) SourceName.Text = Value(data, "sourceName");
            Output.IsEnabled = Directory.Exists(output);
            if (action == "diagnose")
            {
                diagnosis = Value(data, "diagnosis");
                index = Value(data, "index");
                target = Value(data, "plc");
                term = Value(data, "term");
                Design.IsEnabled = data.TryGetProperty("canDesign", out var allowed) && allowed.GetBoolean();
                Design.ToolTip = Design.IsEnabled ? "仅生成离线试验文件" : "需唯一确定先读后求和、百分比与清零路径";
            }
            if (state == "preview")
            {
                plan = Value(data, "plan");
                planId = Value(data, "planId");
                Verify.Content = "核验本轮采集";
                Design.IsEnabled = false;
            }
            Stage.Text = state switch {
                "preview" => "合成预演  ·  未装载，等候宿主审批",
                "matched" => "PLCSIM V18  ·  历史记录复核相符",
                "partial" => "PLCSIM V18  ·  部分复核，缺少审批摘要",
                "conflict" => "PLCSIM V18  ·  记录与预演冲突",
                "needs_input" => "静态分析  ·  还需补充证据",
                "stopped" => "分析中止",
                _ => "本机诊断  ·  仅限现有证据"
            };
            Stage.Foreground = new SolidColorBrush(state switch {
                "partial" or "needs_input" => Color.FromRgb(144, 82, 0),
                "conflict" or "stopped" => Color.FromRgb(166, 49, 48),
                "matched" => Color.FromRgb(5, 111, 89),
                _ => Color.FromRgb(24, 90, 203)
            });
            Headline.Text = Value(data, "title");
            Details.Text = Value(data, "detail");
            if (data.TryGetProperty("scans", out var scans)) ShowScans(scans);
            Footer.Text = action == "verify" ? "核验的是文件记录，不能独立证明读数来源或当前设备状态。" :
                "已读取 " + Value(data, "evidence") + " 项证据  ·  " + (state == "preview" ? "试验文件在 design / trial 中" : "不修改工程");
        }
        catch (Exception ex)
        {
            Stage.Foreground = new SolidColorBrush(Color.FromRgb(166, 49, 48));
            Stage.Text = "没有通过核验";
            Headline.Text = "任务未完成";
            Details.Text = ex is OperationCanceledException ? "已取消或超过 90 秒时限。" : ex.Message;
            Footer.Text = "请核对本机文件、Node.js 22+ 及 Windows PowerShell。";
        }
        finally
        {
            Progress.Visibility = Visibility.Collapsed;
            busy = false;
            Inputs.IsEnabled = true;
        }
    }

    static async Task<JsonElement> InvokeAgent(object request, CancellationToken closing)
    {
        var file = Path.Combine(AppContext.BaseDirectory, "skill", "scripts", "desk-agent.cjs");
        var start = new ProcessStartInfo("node.exe")
        {
            ArgumentList = { file }, CreateNoWindow = true, UseShellExecute = false,
            WorkingDirectory = AppContext.BaseDirectory, RedirectStandardInput = true,
            RedirectStandardOutput = true, RedirectStandardError = true,
            StandardInputEncoding = new UTF8Encoding(false), StandardOutputEncoding = Encoding.UTF8,
            StandardErrorEncoding = Encoding.UTF8
        };
        using var worker = Process.Start(start) ?? throw new IOException("无法启动本机 Agent");
        using var limit = CancellationTokenSource.CreateLinkedTokenSource(closing);
        limit.CancelAfter(TimeSpan.FromSeconds(90));
        using var registration = limit.Token.Register(() => { try { if (!worker.HasExited) worker.Kill(true); } catch (InvalidOperationException) { } });
        var stdout = worker.StandardOutput.ReadToEndAsync();
        var stderr = worker.StandardError.ReadToEndAsync();
        await worker.StandardInput.WriteAsync(JsonSerializer.Serialize(request));
        worker.StandardInput.Close();
        await worker.WaitForExitAsync(limit.Token);
        var raw = await stdout;
        if (raw.Length == 0) throw new IOException(await stderr);
        var result = JsonSerializer.Deserialize<JsonElement>(raw);
        if (worker.ExitCode != 0) throw new InvalidDataException(Value(result, "detail"));
        return result;
    }

    void ShowScans(JsonElement scans)
    {
        Rows.Children.Clear();
        Rows.ColumnDefinitions.Clear();
        Rows.RowDefinitions.Clear();
        void Row(params string[] values)
        {
            int r = Rows.RowDefinitions.Count;
            Rows.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
            for (int i = 0; i < values.Length; i++)
            {
                var cell = new TextBlock {
                    Text = values[i], FontSize = 13, Padding = new Thickness(3, 7, 3, 7),
                    TextAlignment = TextAlignment.Center, FontWeight = r == 0 ? FontWeights.SemiBold : FontWeights.Normal,
                    Background = new SolidColorBrush(r == 0 ? Color.FromRgb(218,232,255) :
                        r % 2 == 1 ? Color.FromRgb(241,247,255) : Colors.White)
                };
                if (r > 0 && i is 4 or 5 && values[i] != "—")
                {
                    if (values[i] != values[i - 2])
                    {
                        cell.Background = new SolidColorBrush(Color.FromRgb(255, 228, 224));
                        cell.Foreground = new SolidColorBrush(Color.FromRgb(153, 43, 32));
                        cell.ToolTip = "记录与该路径预期不一致";
                    }
                    else if (values[4] != values[5])
                    {
                        cell.Background = new SolidColorBrush(Color.FromRgb(213, 242, 238));
                        cell.Foreground = new SolidColorBrush(Color.FromRgb(0, 91, 85));
                        cell.ToolTip = "两条路径读数不同，本项与预期一致";
                    }
                }
                Grid.SetColumn(cell, i); Grid.SetRow(cell, r);
                Rows.Children.Add(cell);
            }
        }
        foreach (double width in new[] { .6, .8, 1, 1, 1, 1, 1.45 })
            Rows.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(width, GridUnitType.Star) });
        bool paired = scans[0].TryGetProperty("normal", out _);
        if (paired) Row("扫描", "输入", "下降预期", "上升预期", "下降记录", "上升记录", "计数 / 总数");
        else Row("扫描", "合计", "先读预期", "先加预期", "先读记录", "先加记录", "对照");
        foreach (var s in scans.EnumerateArray())
        {
            if (paired)
            {
                Row(Value(s,"scan"), s.GetProperty("signal").GetBoolean() ? "1" : "0", Value(s,"expectedNormal"),
                    Value(s,"expectedFault"), Value(s,"normal"), Value(s,"fault"), Value(s,"good") + " / " + Value(s,"total"));
                continue;
            }
            bool seen = s.TryGetProperty("observed", out var pair);
            Row(Value(s,"scan"), seen ? Value(pair,"sum") : Value(s,"expectedSum"), Value(s,"expectedBefore"), Value(s,"expectedAfter"),
                seen ? Value(pair,"before") : "—", seen ? Value(pair,"after") : "—",
                Value(s,"role") switch { "order_witness" => "顺序对照", "unchanged_control" => "合计不变", _ => "清零对照" });
        }
        Rows.Visibility = Visibility.Visible;
    }
}
