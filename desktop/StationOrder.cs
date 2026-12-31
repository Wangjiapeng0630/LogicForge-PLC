using System;
using System.Linq;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Input;
using System.Windows.Media;

namespace LogicForge;

public partial class MainWindow
{
    // The snapshot stays in source order. Both views share the current visual order.
    Station[] displayOrder = Array.Empty<Station>();

    void ResetRack()
    {
        displayOrder = devices.ToArray();
        RestoreOrder.Visibility = Visibility.Collapsed;
    }

    void ResetOrder(object sender, RoutedEventArgs e)
    {
        if (busy) return;
        ResetRack();
        DrawStations();
        Rack.ScrollToHome();
    }

    Thumb Grip(Button card)
    {
        var grip = new Thumb { Style = (Style)FindResource("Grip") };
        if (devices.Length <= 1) grip.Visibility = Visibility.Collapsed;
        var move = new TranslateTransform();
        card.RenderTransform = move;
        int preview = -1;
        int DropIndex()
        {
            if (busy || !Stations.Children.Contains(card) || Stations.ActualWidth <= 0 || Stations.ActualHeight <= 0 ||
                !new Rect(Rack.RenderSize).Contains(Mouse.GetPosition(Rack))) return -1;
            var center = card.TranslatePoint(new Point(card.ActualWidth / 2, card.ActualHeight / 2), Stations);
            int columns = Stations.Columns;
            int rows = (displayOrder.Length + columns - 1) / columns;
            int col = Math.Clamp((int)(center.X * columns / Stations.ActualWidth), 0, columns - 1);
            int row = Math.Clamp((int)(center.Y * rows / Stations.ActualHeight), 0, rows - 1);
            return Math.Min(displayOrder.Length - 1, row * columns + col);
        }
        void CancelOnEscape(object sender, KeyEventArgs e)
        {
            if (e.Key != Key.Escape) return;
            grip.CancelDrag();
            e.Handled = true;
        }
        Point origin = default;
        grip.DragStarted += (_, _) =>
        {
            move.BeginAnimation(TranslateTransform.XProperty, null);
            move.BeginAnimation(TranslateTransform.YProperty, null);
            PreviewKeyDown += CancelOnEscape;
            card.Focus();
            preview = Stations.Children.IndexOf(card);
            origin = Mouse.GetPosition(Stations);
            Panel.SetZIndex(card, 1);
            card.Opacity = .83;
        };
        grip.DragDelta += (_, e) =>
        {
            if (busy || !Stations.Children.Contains(card)) { grip.CancelDrag(); return; }
            var delta = Mouse.GetPosition(Stations) - origin;
            move.X = delta.X;
            move.Y = delta.Y;
            int target = DropIndex();
            if (target != preview)
            {
                PreviewOrder(card, target);
                preview = target;
            }
            var y = Mouse.GetPosition(Rack).Y;
            if (y < 18) Rack.LineUp();
            if (y > Rack.ActualHeight - 18) Rack.LineDown();
        };
        grip.DragCompleted += (_, e) =>
        {
            PreviewKeyDown -= CancelOnEscape;
            Panel.SetZIndex(card, 0);
            card.Opacity = 1;
            int target = e.Canceled ? -1 : DropIndex();
            if (target < 0 || Stations.Children.IndexOf(card) == target)
                PreviewOrder(null, -1);
            else
                MoveStation(card, target);
        };
        return grip;
    }

    // Move neighbours into the available slots. Only a completed drop changes displayOrder.
    void PreviewOrder(Button? dragged, int target)
    {
        int from = dragged == null ? -1 : Stations.Children.IndexOf(dragged);
        for (int i = 0; i < Stations.Children.Count; i++)
        {
            var card = (Button)Stations.Children[i];
            if (card == dragged) continue;
            int slot = i;
            if (target >= 0 && from >= 0)
            {
                if (from < i && i <= target) slot--;
                if (target <= i && i < from) slot++;
            }
            var delta = VisualTreeHelper.GetOffset(Stations.Children[slot]) - VisualTreeHelper.GetOffset(card);
            var move = (TranslateTransform)card.RenderTransform;
            Motion.Move(move, TranslateTransform.XProperty, delta.X, 180);
            Motion.Move(move, TranslateTransform.YProperty, delta.Y, 180);
        }
    }

    void StationKeys(object sender, KeyEventArgs e)
    {
        if (busy || Keyboard.Modifiers != ModifierKeys.Alt || sender is not Button card) return;
        int step = (e.Key == Key.System ? e.SystemKey : e.Key) switch
        {
            Key.Left => -1, Key.Right => 1,
            Key.Up => -Stations.Columns, Key.Down => Stations.Columns,
            _ => 0
        };
        if (step == 0) return;
        e.Handled = true;
        MoveStation(card, Stations.Children.IndexOf(card) + step);
    }

    void MoveStation(Button card, int target)
    {
        int from = Stations.Children.IndexOf(card);
        if (from < 0 || target < 0 || target >= displayOrder.Length || from == target || busy) return;
        var positions = Stations.Children.Cast<Button>().ToDictionary(b => b, b => b.TranslatePoint(new Point(), Stations));
        var ordered = displayOrder.ToList();
        var item = ordered[from];
        ordered.RemoveAt(from);
        ordered.Insert(target, item);
        displayOrder = ordered.ToArray();
        Stations.Children.RemoveAt(from);
        Stations.Children.Insert(target, card);
        RestoreOrder.Visibility = displayOrder.SequenceEqual(devices) ? Visibility.Collapsed : Visibility.Visible;
        Stations.UpdateLayout();
        foreach (var (button, previous) in positions)
        {
            var translation = (TranslateTransform)button.RenderTransform;
            translation.BeginAnimation(TranslateTransform.XProperty, null);
            translation.BeginAnimation(TranslateTransform.YProperty, null);
            translation.X = translation.Y = 0;
            var offset = previous - button.TranslatePoint(new Point(), Stations);
            translation.X = offset.X;
            translation.Y = offset.Y;
            Motion.Move(translation, TranslateTransform.XProperty, 0, 240, true);
            Motion.Move(translation, TranslateTransform.YProperty, 0, 240, true);
        }
        card.Focus();
        card.BringIntoView();
    }
}
