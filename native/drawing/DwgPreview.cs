using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Drawing.Text;
using System.IO;
using System.Linq;
using System.Text.RegularExpressions;
using ACadSharp.Entities;
using ACadSharp.Tables;
using CSMath;
using Font = System.Drawing.Font;
using Color = System.Drawing.Color;
using Pen = System.Drawing.Pen;

internal sealed partial class DwgQuery
{
    private Graphics graphics;
    private Font labelFont;
    private Font heiFont;
    private Font songFont;
    private double scale;
    private int pixelsX;
    private int pixelsY;
    private int linesDrawn;
    private int labelsDrawn;
    private readonly HashSet<BlockRecord> dimensionBlocks = new();
    private readonly Dictionary<string,int> omitted = new();
    private readonly List<(string value, PointF start, PointF along, PointF up, double width, string align, string vertical, Color ink, Font font)> textQueue = new();
    private readonly HashSet<string> sourceFonts = new(StringComparer.OrdinalIgnoreCase);

    private readonly HashSet<string> markedTexts = new(StringComparer.OrdinalIgnoreCase);

    private sealed record OverlayLabel(string Handle, string Text, double Width, double Height, int Degrees = 0);
    private sealed record OverlayFields(bool includeInSummary, int multiplier, string name, string specification, string unit);
    private sealed record OverlayRow(string Id, int Number, string Area, string Quantity, OverlayFields Fields);
    private sealed record LabelPosition(OverlayLabel Label, OverlayRow Row, double X, double Y);
    private sealed record OverlayRequest(string source, string revision, bool sample, string focusHandle,
        string Sha256, double DX, double DY, int Anchors, List<LabelPosition> Points);

    private OverlayRequest LoadOverlay(OverlayRequest input)
    {
        Require(input.Points.Count <= 3000 && input.Sha256.Length == 64, "请核对标记数目和工程版本。");
        foreach (var point in input.Points)
        {
            Require(point.Label.Degrees is 0 or 90 && point.Label.Width > 0 && point.Label.Height > 0 &&
                point.Label.Text?.Length is > 0 and <= 120 &&
                double.IsFinite(point.X) && double.IsFinite(point.Y), "计数标记字段无效。");
            markedTexts.Add(point.Label.Handle);
        }
        return input;
    }

    private object DrawOverlay(OverlayRequest overlay)
    {
        var box = request.bounds;
        var labels = new List<object>();
        var occupied = new List<RectangleF>();
        using var font = new Font(labelFont.Name, pixelsX >= 1000 ? 15 : 13, FontStyle.Bold, GraphicsUnit.Pixel);
        foreach (var mark in overlay.Points.OrderByDescending(p => p.Label.Handle.Equals(overlay.focusHandle, CI)))
        {
            if (mark.X < box[0] || mark.X > box[2] || mark.Y < box[1] || mark.Y > box[3]) continue;
            float x = (float)((mark.X - box[0]) * scale), y = (float)((box[3] - mark.Y) * scale);
            var item = mark.Row;
            bool included = item.Fields.includeInSummary == true;
            var ink = included ? Color.FromArgb(0, 102, 92) : Color.FromArgb(151, 67, 12);
            using var halo = new Pen(Color.White, 5);
            using var border = new Pen(ink, 2.4f);
            using var brush = new SolidBrush(ink);
            if (!included) border.DashStyle = DashStyle.Dash;
            bool vertical = mark.Label.Degrees == 90;
            float length = (float)(mark.Label.Width * scale);
            float height = (float)(mark.Label.Height * scale);
            float w = vertical ? height + 12 : length + 14;
            float h = vertical ? length + 14 : height + 12;
            var bounds = new RectangleF(x - w / 2, y - h / 2, w, h);
            if (length > 13)
            {
                graphics.DrawRectangle(halo, bounds.X, bounds.Y, w, h);
                graphics.DrawRectangle(border, bounds.X, bounds.Y, w, h);
                using var text = new GraphicsPath();
                text.AddString(mark.Label.Text, heiFont.FontFamily, (int)FontStyle.Regular, 64, PointF.Empty, StringFormat.GenericTypographic);
                var glyphs = text.GetBounds();
                float sx = length / glyphs.Width, sy = Math.Max(3, height) / glyphs.Height;
                float cx = (glyphs.X + glyphs.Width / 2) * sx, cy = (glyphs.Y + glyphs.Height / 2) * sy;
                using var position = vertical
                    ? new Matrix(0, -sx, sy, 0, x - cy, y + cx)
                    : new Matrix(sx, 0, 0, sy, x - cx, y - cy);
                text.Transform(position);
                graphics.FillPath(Brushes.MidnightBlue, text);
                labelsDrawn++;
            }
            else
            {
                graphics.DrawEllipse(halo, bounds);
                graphics.DrawEllipse(border, bounds);
            }
            string tag = "#" + item.Number + (included ? "   ×" + item.Fields.multiplier : "   不汇总");
            var size = graphics.MeasureString(tag, font);
            float left = Math.Clamp(x - size.Width / 2 - 5, 1, Math.Max(1, pixelsX - size.Width - 12));
            var badge = new RectangleF(left, bounds.Top - size.Height - 18, size.Width + 10, size.Height + 4);
            if (badge.Top < 1) badge.Y = bounds.Bottom + 14;
            if (badge.Bottom < pixelsY && !occupied.Any(r => r.IntersectsWith(badge)))
            {
                occupied.Add(badge);
                float edge = badge.Y > y ? bounds.Bottom : bounds.Top;
                float tip = badge.Y > y ? badge.Top : badge.Bottom;
                graphics.DrawLine(halo, x, edge, x, tip);
                graphics.DrawLine(border, x, edge, x, tip);
                graphics.FillRectangle(brush, badge);
                graphics.DrawString(tag, font, Brushes.White, badge.X + 5, badge.Y + 2);
            }
            labels.Add(new {
                handle = mark.Label.Handle, rowId = item.Id, rowNumber = item.Number, area = item.Area,
                name = item.Fields.name, specification = item.Fields.specification, quantity = item.Quantity, unit = item.Fields.unit,
                includeInSummary = included, degrees = mark.Label.Degrees, center = new[] { mark.X, mark.Y }
            });
        }
        return new {
            overlay.source, overlay.revision, overlay.sample, sha256 = overlay.Sha256, matchedAnchors = overlay.Anchors,
            importTranslation = new[] { overlay.DX, overlay.DY }, visibleMarks = labels.Count, items = labels
        };
    }

    private object Render(BlockRecord model)
    {
        var q = request;
        var overlay = q.equipment == null ? null : LoadOverlay(q.equipment);
        var box = q.bounds;
        if (box == null || !q.placed || !q.visibleOnly || q.width < 640 || q.width > 2400 ||
            box.Any(v => Math.Abs(v) > 1e12) || q.layers?.Length > 48)
            throw new ArgumentException("请提供有效的预览范围及宽度。");
        double w = box[2] - box[0], h = box[3] - box[1];
        if (w < 0.001 || h < 0.001 || w > h * 30 || h > w * 30)
            throw new ArgumentException("预览区域的宽和高须为正，长宽比须在 1:30 至 30:1 之间。");
        scale = Math.Min(q.width / w, 2400 / h);
        pixelsX = Math.Clamp((int)Math.Ceiling(w * scale), 1, q.width);
        pixelsY = Math.Clamp((int)Math.Ceiling(h * scale), 1, 2400);
        using var bitmap = new Bitmap(pixelsX, pixelsY + 32, PixelFormat.Format24bppRgb);
        using var g = Graphics.FromImage(bitmap);
        graphics = g;
        g.Clear(Color.White);
        g.SetClip(new Rectangle(0, 0, pixelsX, pixelsY));
        g.SmoothingMode = SmoothingMode.AntiAlias;
        g.TextRenderingHint = TextRenderingHint.AntiAlias;
        using var font = new Font("Microsoft YaHei", 64, FontStyle.Regular, GraphicsUnit.Pixel);
        using var hei = new Font("SimHei", 64, FontStyle.Regular, GraphicsUnit.Pixel);
        using var song = new Font("SimSun", 64, FontStyle.Regular, GraphicsUnit.Pixel);
        labelFont = font;
        heiFont = hei;
        songFont = song;
        Visit(model, null, true, true);
        PlaceLabels();
        if (linesDrawn + labelsDrawn == 0) throw new ArgumentException("此范围内没有可绘制的可见图元。请检查坐标和图层。");
        var equipment = overlay == null ? null : DrawOverlay(overlay);
        if (q.shapes != null) DrawTakeoff();
        g.ResetClip();
        using var caption = new Font(font.Name, 13, FontStyle.Regular, GraphicsUnit.Pixel);
        g.FillRectangle(Brushes.WhiteSmoke, 0, pixelsY, pixelsX, 32);
        string summary = request.edits.Length == 0 ? "DWG 局部预览" : "文字修改预览（原图未改）";
        if (overlay != null)
        {
            summary = (q.equipment.sample ? "试验工程" : "工作底稿") + "  /  DWG 与 iAz 计数点核对图  /  绿色计入，棕色不汇总";
            if (pixelsX >= 780) summary += "    /    " + overlay.Sha256[..16].ToLowerInvariant() + "    /    字体及线型经替代";
        }
        else if (q.shapes != null) summary = pixelsX > 500 ? "DWG 核量图   /   彩色实线为已选净段，橙色虚线为扣减段   /   字形与线型经替代" : "DWG 核量图  /  橙色为扣减段";
        else if (pixelsX >= 600) summary += "    /    中文替代字体    /    专业对象及线型请核对原图";
        g.DrawString(summary, caption, Brushes.DimGray, 10, pixelsY + 5);
        using var output = new MemoryStream();
        bitmap.Save(output, ImageFormat.Png);
        return new {
            png = Convert.ToBase64String(output.GetBuffer(), 0, (int)output.Length),
            width = pixelsX, height = bitmap.Height, drawingHeight = pixelsY,
            bounds = box, pixelsPerUnit = scale, layers = q.layers, fallbackFont = font.Name,
            renderedFonts = textQueue.Select(t => t.font.Name).Distinct().OrderBy(n => n).ToArray(),
            sourceFonts = sourceFonts.OrderBy(s => s).Take(32).ToArray(),
            linesDrawn, labelsDrawn, visited, skipped, omitted, equipment,
            scope = "原图模型空间局部预览，底部 32 像素为说明。字体、字距、线型与颜色经替代。省略统计覆盖所遍历的全图，含视口外图元。请用原生窗口核对专业对象。"
        };
    }

    private PointF Pixel(XYZ p)
    {
        var at = Position(p);
        return new PointF((float)((at[0] - request.bounds[0]) * scale), (float)((request.bounds[3] - at[1]) * scale));
    }

    private static Color Ink(Entity entity, Layer layer, bool text = false)
    {
        var color = entity.Color;
        int index = (color.IsByLayer || color.IsByBlock ? layer.Color : color).GetApproxIndex();
        string name = layer.Name;
        if (!text && (name.Contains("$", CI) || name.StartsWith("A-", CI) || name.Contains("轴线", CI)))
            return Color.FromArgb(158, 167, 175);
        if (text && (index > 9 || index == 7)) return Color.FromArgb(31, 43, 57);
        return index switch {
            1 or 10 => Color.FromArgb(189, 52, 59), 2 or 50 => Color.FromArgb(151, 101, 15),
            3 or 80 or 90 => Color.FromArgb(0, 116, 82), 4 or 130 => Color.FromArgb(0, 119, 155),
            5 or 150 or 170 => Color.FromArgb(43, 82, 184), 6 or 210 => Color.FromArgb(151, 53, 140),
            8 or 9 or >= 250 => Color.FromArgb(132, 142, 156),
            _ => Color.FromArgb(47, 61, 78)
        };
    }

    private void Stroke(PointF p, PointF q, Color ink)
    {
        if (Math.Max(p.X, q.X) < 0 || Math.Max(p.Y, q.Y) < 0 ||
            Math.Min(p.X, q.X) > pixelsX || Math.Min(p.Y, q.Y) > pixelsY || p == q) return;
        // 裁剪穿过窗口的长线，避免缩放后把过大的屏幕坐标传给 GDI+。
        double t0 = 0, t1 = 1, dx = (double)q.X - p.X, dy = (double)q.Y - p.Y;
        bool Clip(double a, double b)
        {
            if (a == 0) return b >= 0;
            if (a < 0) t0 = Math.Max(t0, b / a);
            else t1 = Math.Min(t1, b / a);
            return t0 <= t1;
        }
        if (!Clip(-dx, p.X) || !Clip(dx, pixelsX - p.X) || !Clip(-dy, p.Y) || !Clip(dy, pixelsY - p.Y)) return;
        using var pen = new Pen(ink, ink.R == 158 ? 0.95f : 1.45f);
        graphics.DrawLine(pen, (float)(p.X + t0 * dx), (float)(p.Y + t0 * dy), (float)(p.X + t1 * dx), (float)(p.Y + t1 * dy));
        linesDrawn++;
    }

    private void Curve(XYZ center, XYZ normal, double radius, double start, double sweep, Color ink)
    {
        if (radius <= 0 || !double.IsFinite(radius) || !double.IsFinite(sweep)) return;
        var c = Pixel(InParent(center, normal));
        var x = Pixel(InParent(new XYZ(center.X + radius, center.Y, center.Z), normal));
        var y = Pixel(InParent(new XYZ(center.X, center.Y + radius, center.Z), normal));
        double ax = x.X - c.X, ay = x.Y - c.Y, bx = y.X - c.X, by = y.Y - c.Y;
        double rx = Math.Sqrt(ax * ax + bx * bx), ry = Math.Sqrt(ay * ay + by * by);
        if (c.X + rx < 0 || c.X - rx > pixelsX || c.Y + ry < 0 || c.Y - ry > pixelsY) return;
        PointF Sample(double a) => new((float)(c.X + ax * Math.Cos(a) + bx * Math.Sin(a)),
                                      (float)(c.Y + ay * Math.Cos(a) + by * Math.Sin(a)));
        int steps = Math.Clamp((int)Math.Ceiling(Math.Abs(sweep) * Math.Sqrt(Math.Max(rx, ry) + 1)), 6, 512);
        PointF p = Sample(start);
        for (int i = 1; i <= steps; i++)
        {
            var q = Sample(start + sweep * i / steps);
            Stroke(p, q, ink);
            p = q;
        }
    }

    private void Polyline(int count, bool closed, double elevation, XYZ normal,
        Func<int, (double X, double Y, double Bulge)> vertex, Color ink)
    {
        for (int i = 0; i < count - (closed ? 0 : 1); i++)
        {
            var a = vertex(i);
            var b = vertex((i + 1) % count);
            double bulge = a.Bulge;
            if (Math.Abs(bulge) < 1e-7)
            {
                Stroke(Pixel(InParent(new XYZ(a.X, a.Y, elevation), normal)),
                       Pixel(InParent(new XYZ(b.X, b.Y, elevation), normal)), ink);
                continue;
            }
            double f = (1 - bulge * bulge) / (4 * bulge);
            var center = new XYZ((a.X + b.X) / 2 - (b.Y - a.Y) * f, (a.Y + b.Y) / 2 + (b.X - a.X) * f, elevation);
            double dx = a.X - center.X, dy = a.Y - center.Y;
            Curve(center, normal, Math.Sqrt(dx * dx + dy * dy), Math.Atan2(dy, dx), 4 * Math.Atan(bulge), ink);
        }
    }

    private void Trace(IList<XYZ> points, bool closed, Color ink)
    {
        if (points.Count < 2) return;
        PointF start = Pixel(points[0]), p = start;
        for (int i = 1; i < points.Count; i++)
        {
            var q = Pixel(points[i]);
            Stroke(p, q, ink);
            p = q;
        }
        if (closed) Stroke(p, start, ink);
    }

    private void Draw(Entity e, Layer layer)
    {
        if (e is Insert) return;
        if (e is Dimension dimension && dimension.Block != null && dimensionBlocks.Count < 4 && dimensionBlocks.Add(dimension.Block))
        {
            Visit(dimension.Block, layer, true, true);
            dimensionBlocks.Remove(dimension.Block);
            return;
        }
        if (request.layers != null && !request.layers.Contains(layer.Name, StringComparer.OrdinalIgnoreCase)) return;
        var ink = Ink(e, layer);
        switch (e)
        {
            case Line l:
                Stroke(Pixel(l.StartPoint), Pixel(l.EndPoint), ink);
                break;
            case LwPolyline p when Planar(p.Normal):
                Polyline(p.Vertices.Count, p.IsClosed, p.Elevation, p.Normal,
                    i => (p.Vertices[i].Location.X, p.Vertices[i].Location.Y, p.Vertices[i].Bulge), ink);
                break;
            case Polyline2D p when Planar(p.Normal):
                var vertices = p.Vertices.ToArray();
                Polyline(vertices.Length, p.IsClosed, p.Elevation, p.Normal,
                    i => (vertices[i].Location.X, vertices[i].Location.Y, vertices[i].Bulge), ink);
                break;
            case Polyline3D p:
                Trace(p.Vertices.Select(v => v.Location).ToArray(), p.IsClosed, ink);
                break;
            case Ellipse ellipse when Planar(ellipse.Normal):
                Trace(ellipse.PolygonalVertexes(96), ellipse.IsFullEllipse, ink);
                break;
            case Spline spline:
                if (spline.ControlPoints.Count <= 1024 && spline.TryPolygonalVertexes(96, out var points) && points?.Count > 1)
                    Trace(points, spline.IsClosed, ink);
                else Count(omitted, "SPLINE");
                break;
            case Circle c when Planar(c.Normal):
                double start = c is Arc arc ? arc.StartAngle : 0;
                double sweep = c is Arc end ? end.EndAngle - start : Math.Tau;
                Curve(c.Center, c.Normal, c.Radius, start, sweep <= 0 ? sweep + Math.Tau : sweep, ink);
                break;
            case Solid s when Planar(s.Normal):
                var corners = new[] { s.FirstCorner, s.SecondCorner, s.FourthCorner, s.ThirdCorner }
                    .Select(p => Pixel(InParent(p, s.Normal))).ToArray();
                if (corners.All(p => Math.Abs(p.X) < 100000 && Math.Abs(p.Y) < 100000) &&
                    corners.Any(p => p.X >= 0 && p.Y >= 0 && p.X < pixelsX && p.Y < pixelsY))
                {
                    using var fill = new SolidBrush(ink);
                    graphics.FillPolygon(fill, corners);
                    linesDrawn++;
                }
                break;
            case TextEntity t when Planar(t.Normal):
                if (markedTexts.Contains(t.Handle.ToString("X"))) break;
                string align = t.HorizontalAlignment.ToString(), vertical = t.VerticalAlignment.ToString();
                bool hasAlignment = (align != "Left" || vertical != "Baseline") && align != "Fit" && align != "Aligned";
                var anchor = hasAlignment ? t.AlignmentPoint : t.InsertPoint;
                QueueText(t.Value, anchor, t.Normal, t.Rotation, t.Height, t.WidthFactor, t.Mirror,
                    align, vertical, t.Style, Ink(e, layer, true));
                break;
            case MText m when Planar(m.Normal) && m.Normal.Z > 0:
                string point = m.AttachmentPoint.ToString();
                QueueText(m.PlainText, m.InsertPoint, m.Normal, m.Rotation, m.Height, 1, TextMirrorFlag.None,
                    point.EndsWith("Right") ? "Right" : point.EndsWith("Center") ? "Center" : "Left",
                    point.StartsWith("Top") ? "Top" : point.StartsWith("Middle") ? "Middle" : "Bottom",
                    m.Style, Ink(e, layer, true));
                break;
            default:
                Count(omitted, e.ObjectName ?? Kind(e));
                break;
        }
    }

    private void QueueText(string raw, XYZ at, XYZ normal, double angle, double height, double widthFactor,
        TextMirrorFlag mirror, string align, string vertical, TextStyle style, Color ink)
    {
        if (string.IsNullOrWhiteSpace(raw) || height <= 0) return;
        PointF origin = Pixel(InParent(at, normal));
        double x = height * Math.Cos(angle), y = height * Math.Sin(angle);
        var right = Pixel(InParent(new XYZ(at.X + x, at.Y + y, at.Z), normal));
        var top = Pixel(InParent(new XYZ(at.X - y, at.Y + x, at.Z), normal));
        int sx = mirror.HasFlag(TextMirrorFlag.Backward) ? -1 : 1;
        int sy = mirror.HasFlag(TextMirrorFlag.UpsideDown) ? -1 : 1;
        var along = new PointF(sx * (right.X - origin.X), sx * (right.Y - origin.Y));
        var up = new PointF(sy * (top.X - origin.X), sy * (top.Y - origin.Y));
        var size = Math.Sqrt(up.X * up.X + up.Y * up.Y);
        if (size < 2 || size > 4000) { Count(omitted, "textScale"); return; }
        var reach = Math.Max(size, Math.Sqrt(along.X * along.X + along.Y * along.Y)) * (raw.Length + 2) * Math.Max(widthFactor, 1);
        if (origin.X < -reach || origin.X > pixelsX + reach || origin.Y < -reach || origin.Y > pixelsY + reach) return;
        if (raw.Length > 32768 || textQueue.Count > 20000) { Count(omitted, "textLimit"); return; }
        string value = Regex.Replace(raw, @"\\U\+([0-9A-Fa-f]{4})", m => ((char)Convert.ToInt32(m.Groups[1].Value, 16)).ToString());
        value = value.Replace("%%c", "Φ", CI).Replace("%%d", "°", CI).Replace("%%p", "±", CI)
                     .Replace("%%u", "", CI).Replace("%%o", "", CI).Replace(@"\P", "\n").Replace("\r", "");
        string face = style?.Filename, big = style?.BigFontFilename;
        bool chinese = value.Any(ch => ch >= 0x3000) && !value.Any(char.IsAsciiLetter);
        bool shx = !string.IsNullOrEmpty(big) || face?.EndsWith(".shx", CI) == true;
        double width = Math.Clamp(widthFactor, 0.05, 10) * (chinese && shx ? 0.70 : 1);
        if (!string.IsNullOrEmpty(face)) sourceFonts.Add(face);
        if (!string.IsNullOrEmpty(big)) sourceFonts.Add(big);
        var font = string.Equals(face, "simhei.ttf", CI) ? heiFont :
            face?.StartsWith("simsun", CI) == true ? songFont : labelFont;
        textQueue.Add((value, origin, along, up, width, align, vertical, ink, font));
    }

    private void PlaceLabels()
    {
        using var format = StringFormat.GenericTypographic;
        format.FormatFlags |= StringFormatFlags.NoWrap | StringFormatFlags.MeasureTrailingSpaces;
        foreach (var label in textQueue)
        {
            var (value, origin, along, up, width, align, vertical, ink, font) = label;
            bool chinese = value.Any(ch => ch >= 0x3000) && !value.Any(char.IsAsciiLetter);
            double em = font == heiFont ? 1.438 : font == songFont ? 1.36 : chinese ? 1.02 : 1.22;
            var rows = value.Split('\n');
            double dy = (rows.Length - 1) * 1.4;
            double baseLine = vertical == "Top" ? 1 : vertical == "Middle" || align == "Middle" ? (1 - dy) / 2 : -dy;
            using var brush = new SolidBrush(ink);
            for (int i = 0; i < rows.Length; i++)
            {
                string row = rows[i];
                if (string.IsNullOrWhiteSpace(row)) continue;
                float length = graphics.MeasureString(row, font, PointF.Empty, format).Width;
                double advance = length * width * em / font.Size;
                double x = align == "Center" || align == "Middle" ? -advance / 2 : align == "Right" ? -advance : 0;
                double y = baseLine + i * 1.4;
                float ox = (float)(origin.X + along.X * x - up.X * y);
                float oy = (float)(origin.Y + along.Y * x - up.Y * y);
                double dx = advance * along.X, dyRow = advance * along.Y;
                if (Math.Max(ox, ox + dx) + Math.Abs(up.X) * 1.4 < 0 || Math.Min(ox, ox + dx) - Math.Abs(up.X) * 1.4 > pixelsX ||
                    Math.Max(oy, oy + dyRow) + Math.Abs(up.Y) * 1.4 < 0 || Math.Min(oy, oy + dyRow) - Math.Abs(up.Y) * 1.4 > pixelsY) continue;
                float mx = (float)(width * em / font.Size), my = (float)(em / font.Size);
                using var transform = new Matrix(along.X * mx, along.Y * mx, -up.X * my, -up.Y * my, ox, oy);
                if (!transform.IsInvertible) continue;
                graphics.Transform = transform;
                graphics.DrawString(row, font, brush, 0, -font.Size * (font == labelFont ? 1.055f : 0.86f), format);
                graphics.ResetTransform();
                labelsDrawn++;
            }
        }
    }
}
