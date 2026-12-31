using System;
using System.Text.Json;
using System.Windows;

namespace LogicForge;

public partial class MainWindow
{
    bool sampleMode;
    string homeDraft = "";

    void OpenSample(object sender, RoutedEventArgs e)
    {
        if (busy || loaded) return;
        SetBusy(false);
        Post(new { type = "sample" });
    }

    void BeginSample(JsonElement packet)
    {
        homeDraft = Prompt.Text;
        Prompt.Clear();
        memory = default;
        Reset();
        Project.Text = S(packet, "name");
        Project.ToolTip = "虚构的包装线，只在本机内存中查询";
        LabelText.Text = "离线示例";
        LabelPanel.Visibility = Visibility.Visible;
        Title = DesktopTitle + "   /   离线示例";
    }

    void SampleQuery(object sender, RoutedEventArgs e)
    {
        if (!sampleMode || busy) return;
        if (sender == TraceLinks) InspectLocal("", "GET/PUT");
        else InspectLocal("PLC_6", sender == TraceInput ? "入库数量" : "剩余任务");
    }

    void CloseSample(object sender, RoutedEventArgs e)
    {
        if (!sampleMode || busy) return;
        SetBusy(false);
        Post(new { type = "closeSample" });
    }

    void ResetSample()
    {
        sampleMode = offlineRead = false;
        devices = Array.Empty<Station>();
        ResetRack();
        Reset();
        DrawStations();
        Project.Text = "";
        Project.ToolTip = Status.ToolTip = null;
        LabelPanel.Visibility = Visibility.Collapsed;
        Title = DesktopTitle;
        Prompt.Text = homeDraft;
        homeDraft = "";
    }
}
