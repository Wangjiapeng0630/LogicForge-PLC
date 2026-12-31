using System;
using System.Globalization;
using System.Windows;
using System.Windows.Media;

namespace LogicForge;

// A generic, unpowered controller. The illustration has no live I/O bindings.
public sealed class ControllerDrawing : FrameworkElement
{
    public bool IsScene { get; set; }
    static Color Tint(string hex) => (Color)ColorConverter.ConvertFromString("#" + hex);
    static Brush Paint(string hex) => new SolidColorBrush(Tint(hex));
    static LinearGradientBrush Fade(string a, string b, double angle = 90) => new(Tint(a), Tint(b), angle);

    // Share one frozen vector drawing across stations and window resizes.
    static readonly DrawingGroup Controller = CreateController();
    static DrawingGroup CreateController()
    {
        var drawing = new DrawingGroup();
        using (var context = drawing.Open()) DrawDevice(context);
        drawing.Freeze();
        return drawing;
    }

    protected override void OnRender(DrawingContext d)
    {
        double width = IsScene ? 600 : 366, height = IsScene ? 400 : 282;
        double k = Math.Min(ActualWidth / width, ActualHeight / height);
        if (k <= 0) return;
        d.PushTransform(new TranslateTransform((ActualWidth - width * k) / 2, (ActualHeight - height * k) / 2));
        d.PushTransform(new ScaleTransform(k, k));
        if (IsScene) DrawBase(d);
        else d.PushTransform(new TranslateTransform(-112, -15));
        d.DrawDrawing(Controller);
        if (!IsScene) d.Pop();
        d.Pop();
        d.Pop();
    }

    static void Glow(DrawingContext d, Point center, double x, double y, string color)
    {
        var brush = new RadialGradientBrush(Tint(color), Colors.Transparent);
        d.DrawEllipse(brush, null, center, x, y);
    }

    static void DrawBase(DrawingContext d)
    {
        Glow(d, new Point(305, 245), 290, 170, "56448FF9");
        var line = new Pen(Paint("806292ED"), 1.3);
        // Thin circuit traces on the background plane.
        void Trace(string path, double x, double y)
        {
            d.DrawGeometry(null, line, Geometry.Parse(path));
            d.DrawEllipse(Brushes.White, line, new Point(x, y), 4, 4);
        }
        Trace("M135 205 L56 170 56 121 14 103", 14, 103);
        Trace("M137 220 L33 173 33 150", 33, 150);
        Trace("M112 276 L42 306 -60 306", 42, 306);
        Trace("M183 300 L117 330 117 365", 117, 365);
        Trace("M410 149 L512 104 512 78 580 48", 580, 48);
        Trace("M436 164 L559 111 665 111", 559, 111);
        Trace("M464 202 L521 178 565 197 673 149", 565, 197);
        Trace("M476 267 L561 307 705 307", 561, 307);
        Trace("M420 289 L509 330 509 353", 509, 353);
        Trace("M380 307 L440 335 440 400", 440, 335);
        var edge = new Pen(Paint("D4FFFFFF"), 1.5);
        var tile = Geometry.Parse("M77 218 L278 130 Q293 123 310 130 L517 210 Q539 220 517 230 L318 326 Q302 334 284 326 L77 239 Q54 229 77 218Z");
        var lip = Geometry.Parse("M66 229 Q66 235 77 239 L284 326 Q302 334 318 326 L517 230 Q528 225 528 220 V231 Q528 237 517 242 L318 338 Q302 346 284 338 L77 251 Q66 246 66 241 Z");
        foreach (var depth in new[] { 32, 16, 0 })
        {
            d.PushTransform(new TranslateTransform(0, depth));
            d.DrawGeometry(Fade("9A7ACBFF","A03066E3",12), edge, lip);
            d.DrawGeometry(depth == 0 ? Fade("F2FFFFFF","B192C7FF",65) : Fade("82BCEAFF","754887FF",42), edge, tile);
            d.Pop();
        }
        d.DrawGeometry(null, new Pen(Paint("A4FFFFFF"), 1.3),
            Geometry.Parse("M99 224 L292 143 497 220 301 313 Z"));
        Glow(d, new Point(306, 228), 193, 70, "9F4770C5");
        Glow(d, new Point(325, 263), 79, 17, "864B75B1");
    }

    static void DrawDevice(DrawingContext d)
    {
        // The front occupies 124 x 86 design units. The return faces use the same edges.
        d.DrawGeometry(Fade("8398AF","354E69",75), null,
            Geometry.Parse("M140 74 L246 24 456.8 86 350.8 136Z"));
        d.PushTransform(new MatrixTransform(1.7, .5, -1.06, .5, 246, 24));
        for (int i = 0; i < 30; i++)
        {
            double x = 3 + 4 * i;
            d.DrawRoundedRectangle(Paint("20384F"), null, new Rect(x, 8, 2.25, 65), .6, .6);
            d.DrawRectangle(Paint("BDCDDB"), null, new Rect(x + 2.2, 8, .38, 65));
        }
        d.DrawRectangle(Paint("BED0E2"), null, new Rect(1, 84, 122, 1.4));
        d.Pop();
        d.PushTransform(new MatrixTransform(1.06, -.5, 0, 1.7, 350.8, 136));
        d.DrawRectangle(Fade("192C44","3C5269",0), null, new Rect(0, 0, 100, 86));
        d.DrawRectangle(Paint("48627A"), null, new Rect(9, 3, 90, 79));
        for (int y = 6; y <= 78; y += 4)
        {
            d.DrawRectangle(Paint("142A40"), null, new Rect(14, y, 78, 2.3));
            d.DrawRectangle(Paint("8598A7"), null, new Rect(14, y + 2.3, 78, .4));
        }
        d.DrawRectangle(Paint("334960"), null, new Rect(49, 3, 6, 80));
        d.Pop();
        d.PushTransform(new MatrixTransform(1.7, .5, 0, 1.7, 116, 45.2));
        void Box(double x, double y, double w, double h, string c, double r = 0) =>
            d.DrawRoundedRectangle(Paint(c), null, new Rect(x, y, w, h), r, r);
        void Label(string t, double x, double y, double size, string color)
        {
            var a = new FormattedText(t, CultureInfo.InvariantCulture, FlowDirection.LeftToRight, new Typeface("Segoe UI Semibold"), size, Paint(color), 1.0);
            d.DrawGeometry(Paint(color), null, a.BuildGeometry(new Point(x, y)));
        }
        Box(10, 14, 124, 86, "1B2F3B", 2);
        Box(11, 15, 122, 83, "485C69", 1);
        Box(12, 15, 120, 1, "83949D");
        Box(11, 24, 122, 66, "263A46");
        Box(12, 25, 120, 63, "384C59");
        for (int i = 0; i < 18; i++)
        {
            double x = 16 + 6.3 * i;
            Box(x, 17, 4.8, 5.6, "293D48", .8); Box(x + .7, 17.8, 3.6, 1.4, "172935");
            Box(x, 91, 4.8, 5.6, "273A44", .8); Box(x + .7, 95, 3.6, 1, "6A7C85");
        }
        Box(12, 25, 120, 2, "7A9098");
        d.DrawRectangle(Fade("74899F","445870"), null, new Rect(12, 27, 120, 14));
        Box(12, 40, 120, 1, "172D3B");
        d.DrawRectangle(Fade("415673","21374D",25), null, new Rect(13, 42, 117, 31));
        Box(12, 74, 120, 1, "1B2E39");
        d.DrawRectangle(Fade("647F99","415872"), null, new Rect(12, 75, 120, 13)); Box(12, 75, 120, 1, "687E89");
        Box(12, 88, 120, 1, "20333C");
        Box(14, 28, 29, 9, "009CBA"); Label("PLC", 22, 28, 6.5, "FFFFFF");
        Label("CPU", 108, 29, 5.5, "E6F6FC");
        for (int i = 0; i < 3; i++)
        {
            Box(16, 46 + 6 * i, 3.5, 2.4, "102832", .5);
            Box(21, 46 + 6 * i, 9 + i * 2, 1.3, "93A5AC");
        }
        Box(15, 66, 24, 3, "1F3441", 1); Box(18, 66, 9, 2, "83939D");
        Box(45, 43, 31, 28, "203541", 1); Box(46, 44, 29, 26, "415765", 1);
        Box(53, 48, 16, 13, "1B303C", .5); Box(54, 49, 14, 11, "78919D");
        Box(55, 50, 12, 9, "112D3B"); Box(58, 57, 6, 3, "152935");
        for (int j = 0; j < 6; j++) Box(56 + j * 1.8, 51, .7, 2.8, "D3B77A");
        Box(54, 64, 14, 1, "92A4AA");
        for (int row = 0; row < 2; row++)
        {
            var y = 46 + 14 * row;
            for (int col = 0; col < (row == 0 ? 10 : 8); col++)
            {
                double x = 81 + 4.7 * col;
                Box(x, y, 3, 3, "172D39", .4); Box(x + .5, y + .4, 2, .8, "76939F");
                Box(x, y + 5, 2, .75, "ACBEC5");
            }
        }
        Box(15, 79, 15, 4, "273E4A", 1); Box(17, 80, 11, 1, "627886");
        Box(112, 79, 15, 4, "273E4A", 1); Box(114, 80, 11, 1, "627886");
        Box(11, 98, 122, 1, "132F3A");
        d.Pop();
    }
}
