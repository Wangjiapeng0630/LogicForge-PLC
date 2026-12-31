using System;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Media;
using System.Windows.Media.Animation;

namespace LogicForge;

public static class Motion
{
    public static bool Enabled => SystemParameters.ClientAreaAnimation && !SystemParameters.HighContrast;

    public static readonly DependencyProperty FeedbackProperty = DependencyProperty.RegisterAttached(
        "Feedback", typeof(bool), typeof(Motion), new PropertyMetadata(false, ChangeFeedback));
    public static bool GetFeedback(ButtonBase button) => (bool)button.GetValue(FeedbackProperty);
    public static void SetFeedback(ButtonBase button, bool value) => button.SetValue(FeedbackProperty, value);

    static void ChangeFeedback(DependencyObject target, DependencyPropertyChangedEventArgs args)
    {
        var button = (ButtonBase)target;
        if ((bool)args.NewValue)
        {
            button.RenderTransformOrigin = new Point(.5, .5);
            button.RenderTransform = new ScaleTransform();
            button.PreviewMouseLeftButtonDown += Press;
            button.LostMouseCapture += Release;
            button.PreviewMouseLeftButtonUp += Release;
        }
        else
        {
            button.PreviewMouseLeftButtonDown -= Press;
            button.LostMouseCapture -= Release;
            button.PreviewMouseLeftButtonUp -= Release;
            button.ClearValue(UIElement.RenderTransformProperty);
        }
    }

    static void Press(object sender, RoutedEventArgs e) => Scale((ButtonBase)sender, .96);
    static void Release(object sender, RoutedEventArgs e) => Scale((ButtonBase)sender, 1);

    static void Scale(ButtonBase button, double target)
    {
        if (button.RenderTransform is not ScaleTransform scale || (double)scale.GetAnimationBaseValue(ScaleTransform.ScaleXProperty) == target) return;
        var duration = target < 1 ? 80 : 220;
        Move(scale, ScaleTransform.ScaleXProperty, target, duration, target == 1);
        Move(scale, ScaleTransform.ScaleYProperty, target, duration, target == 1);
    }

    public static void Move(Transform transform, DependencyProperty property, double to, int ms, bool spring = false)
    {
        var from = (double)transform.GetValue(property);
        transform.BeginAnimation(property, null);
        transform.SetValue(property, to);
        if (!Enabled || Math.Abs(from - to) < .001) return;
        transform.BeginAnimation(property, new DoubleAnimation(from, to, TimeSpan.FromMilliseconds(ms))
        {
            EasingFunction = spring
                ? new BackEase { Amplitude = .65, EasingMode = EasingMode.EaseOut }
                : new CubicEase { EasingMode = EasingMode.EaseOut },
            FillBehavior = FillBehavior.Stop
        });
    }

    public static void Enter(UIElement element)
    {
        if (!Enabled) return;
        var slide = new TranslateTransform(0, 7);
        element.RenderTransform = slide;
        Move(slide, TranslateTransform.YProperty, 0, 240);
        element.BeginAnimation(UIElement.OpacityProperty, new DoubleAnimation(.4, 1, TimeSpan.FromMilliseconds(180))
        {
            FillBehavior = FillBehavior.Stop
        });
    }
}

// Each digit rolls straight to its final value. No intermediate engineering values are calculated.
public sealed class RollingCount : StackPanel
{
    readonly StackPanel digits = new() { Orientation = Orientation.Horizontal, ClipToBounds = true };
    readonly TextBlock caption = new()
    {
        FontSize = 13, Foreground = new SolidColorBrush(Color.FromRgb(76, 99, 128)),
        Margin = new Thickness(7, 0, 0, 1), VerticalAlignment = VerticalAlignment.Center
    };

    public string Label { get => caption.Text; set => caption.Text = value; }

    public RollingCount()
    {
        Margin = new Thickness(9, 0, 9, 0);
        Orientation = Orientation.Horizontal;
        Children.Add(digits);
        Children.Add(caption);
    }

    public void ShowCount(int number)
    {
        digits.Children.Clear();
        System.Windows.Automation.AutomationProperties.SetName(this, $"{number} {Label}");
        foreach (char digit in number.ToString())
        {
            var shift = new TranslateTransform(0, 23);
            var part = new TextBlock
            {
                Text = digit.ToString(), FontSize = 23, FontFamily = new FontFamily("Segoe UI Semibold"),
                RenderTransform = shift, VerticalAlignment = VerticalAlignment.Center
            };
            digits.Children.Add(part);
            Motion.Move(shift, TranslateTransform.YProperty, 0, 300 + digits.Children.Count * 38);
        }
    }
}
