using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Linq;
using ACadSharp;
using ACadSharp.Entities;
using ACadSharp.IO;
using ACadSharp.Tables;
using CSMath;
using Color = System.Drawing.Color;
using Font = System.Drawing.Font;
using Pen = System.Drawing.Pen;

internal sealed partial class DwgQuery
{
    private sealed class RunShape
    {
        public string kind { get; init; }
        public string id { get; init; }
        public string specification { get; init; }
        public double[] start { get; init; }
        public double[] end { get; init; }
        public double[] center { get; init; }
        public double radius { get; init; }
        public double angle { get; init; }
        public double sweep { get; init; }
        public bool removed { get; init; }
        public int index { get; init; }
        public double length { get; init; }
        public string value { get; init; }
        public double height { get; init; }
        public double rotation { get; init; }

        public double[] Point(double t) => kind == "arc"
            ? new[] { center[0] + radius * Math.Cos(angle + sweep*t), center[1] + radius * Math.Sin(angle + sweep*t) }
            : new[] { start[0] + (end[0]-start[0])*t, start[1] + (end[1]-start[1])*t };
    }

    private static void CheckShapes(RunShape[] shapes)
    {
        Require(shapes != null && shapes.Length is >= 1 and <= 2500, "请分批选取 1 至 2500 个图元。");
        static bool PointOK(double[] p) => p != null && p.Length >= 2 &&
            p.Take(2).All(x => double.IsFinite(x) && Math.Abs(x) < 1e12);
        foreach (var s in shapes)
        {
            Require(s.index is >= 0 and < 100 && !string.IsNullOrWhiteSpace(s.id) && PointOK(s.start), "核量图的定位无效。");
            if (s.kind == "text")
            {
                Require(!string.IsNullOrWhiteSpace(s.value) && s.value.Length <= 80 && s.height > 0 && double.IsFinite(s.rotation),
                    "辅助图规格文字无效。");
                continue;
            }
            Require(s.kind is "line" or "arc" && PointOK(s.end) && s.length > 0, "管段参数无效。");
            if (s.kind == "arc") Require(PointOK(s.center) && s.radius > 0 && Math.Abs(s.sweep) is > 0 and < Math.Tau,
                "圆弧参数无效。");
        }
    }

    private void DrawTakeoff()
    {
        var shapes = request.shapes;
        CheckShapes(shapes);
        PointF Project(double[] p) => new((float)((p[0] - request.bounds[0]) * scale), (float)((request.bounds[3] - p[1]) * scale));
        using var veil = new SolidBrush(Color.FromArgb(130, 255, 255, 255));
        graphics.FillRectangle(veil, 0, 0, pixelsX, pixelsY);
        var palette = new[] { Color.FromArgb(0,91,183), Color.FromArgb(0,125,104), Color.FromArgb(113,60,165), Color.FromArgb(10,95,121) };
        var cut = Color.FromArgb(206,66,21);
        Color InkFor(RunShape s) => s.removed ? cut : palette[s.index % palette.Length];
        foreach (var s in shapes.Where(s => s.kind != "text").OrderBy(s => s.removed))
        {
            using var pen = new Pen(InkFor(s), s.removed ? 5f : 4f) { LineJoin = LineJoin.Round };
            if (s.removed) pen.DashStyle = DashStyle.Dash;
            int steps = s.kind == "line" ? 1 : Math.Clamp((int)Math.Ceiling(Math.Abs(s.sweep) * 48), 4, 304);
            var poly = Enumerable.Range(0, steps+1).Select(i => Project(s.Point((double)i / steps))).ToArray();
            graphics.DrawLines(pen, poly);
        }
        using var font = new Font("Microsoft YaHei", 13, FontStyle.Bold, GraphicsUnit.Pixel);
        var placed = new List<RectangleF>();
        foreach (var group in shapes.Where(s => !s.removed && s.kind != "text").GroupBy(s => s.index))
        {
            var s = group.OrderByDescending(x => x.length).First();
            var center = Project(s.Point(0.5));
            var tag = (s.index+1).ToString() + (s.specification == null ? "" : "  " + s.specification);
            var size = graphics.MeasureString(tag, font);
            var color = InkFor(s);
            using var leader = new Pen(color, 1.25f);
            using var fill = new SolidBrush(color);
            foreach (var (dx, dy) in new (float, float)[] {
                (12, -33), (-size.Width - 25, -33), (12, 10), (-size.Width - 25, 10), (12, -61), (-size.Width - 25, 38) })
            {
                var box = new RectangleF(center.X+dx, center.Y+dy, size.Width+12, size.Height+6);
                if (box.Left < 1 || box.Right > pixelsX-1 || box.Top < 1 || box.Bottom > pixelsY-1 ||
                    placed.Any(r => r.IntersectsWith(box))) continue;
                graphics.DrawLine(leader, center, new PointF(box.X + box.Width/2, box.Y + box.Height/2));
                graphics.FillRectangle(fill, box);
                graphics.DrawString(tag, font, Brushes.White, box.X+6, box.Y+3);
                placed.Add(box);
                break;
            }
        }
    }

    private object AssistDrawing()
    {
        var q = request;
        CheckShapes(q.shapes);
        Require(q.mmPerUnit is > 0 and <= 1000000, "辅助图比例无效。");
        var doc = new CadDocument(ACadVersion.AC1027);
        doc.Header.InsUnits = ACadSharp.Types.Units.UnitsType.Millimeters;
        var layers = new Dictionary<string, Layer>();
        var originals = new Dictionary<ulong, (RunShape Source, string Layer)>();
        XYZ Point(double[] p) => new XYZ(p[0]*q.mmPerUnit, p[1]*q.mmPerUnit, 0);
        foreach (var s in q.shapes)
        {
            Require(!s.removed, "扣减部分不能导出为净管段。");
            string name = s.kind == "text" ? "QTY-LABEL" : "QTY-" + (s.specification?.Replace('×','x') ?? "LINE");
            if (!layers.TryGetValue(name, out var layer))
            {
                layer = new Layer(name);
                doc.Layers.Add(layer);
                layers.Add(name, layer);
            }
            Entity entity;
            if (s.kind == "arc")
            {
                double a = s.angle, b = s.angle + s.sweep;
                if (s.sweep < 0) (a, b) = (b, a);
                entity = new Arc(Point(s.center), s.radius*q.mmPerUnit,
                    (a % Math.Tau + Math.Tau) % Math.Tau, (b % Math.Tau + Math.Tau) % Math.Tau);
            }
            else if (s.kind == "line") entity = new Line(Point(s.start), Point(s.end));
            else entity = new TextEntity { Value = s.value, InsertPoint = Point(s.start), Height = s.height*q.mmPerUnit, Rotation = s.rotation };
            entity.Layer = layer;
            doc.Entities.Add(entity);
            originals.Add(entity.Handle, (s, name));
        }
        using var output = new MemoryStream();
        DwgWriter.Write(output, doc, null, null);
        var bytes = output.ToArray();
        using var file = new MemoryStream(bytes, false);
        using var reader = new DwgReader(file, null);
        var back = reader.Read();
        Require(back.Entities.Count == originals.Count && back.Header.Version == ACadVersion.AC1027 &&
            back.Header.InsUnits == ACadSharp.Types.Units.UnitsType.Millimeters, "辅助图图元数、版本或单位校验失败。");
        var mapping = new List<object>();
        static bool Near(double a, double b) => Math.Abs(a-b) < 1e-6;
        static bool Equal(XYZ a, XYZ b) => Near(a.X,b.X) && Near(a.Y,b.Y) && Near(a.Z,b.Z);
        static bool SameAngle(double a, double b) => Math.Abs(Math.IEEERemainder(a-b, Math.Tau)) < 1e-9;
        foreach (var e in back.Entities)
        {
            Require(originals.Remove(e.Handle, out var m) && e.Layer.Name == m.Layer, "辅助图图层或编号校验失败。");
            var s = m.Source;
            double a = s.angle, b = s.angle + s.sweep;
            if (s.sweep < 0) (a, b) = (b, a);
            bool valid = e switch {
                Line l when s.kind == "line" => Equal(l.StartPoint, Point(s.start)) && Equal(l.EndPoint, Point(s.end)),
                Arc arc when s.kind == "arc" => Equal(arc.Center, Point(s.center)) && Near(arc.Radius, s.radius*q.mmPerUnit) &&
                    SameAngle(arc.StartAngle, a) && SameAngle(arc.EndAngle, b),
                TextEntity t when s.kind == "text" => Equal(t.InsertPoint, Point(s.start)) && t.Value == s.value &&
                    Near(t.Height, s.height*q.mmPerUnit) && SameAngle(t.Rotation, s.rotation),
                _ => false
            };
            Require(valid, "辅助图回读不一致，源图元 " + s.id);
            mapping.Add(new { path = s.id, target = e.Handle.ToString("X"), layer = m.Layer, s.kind, s.index });
        }
        Require(originals.Count == 0, "辅助图存在未匹配对象。");
        return new { engine = "ACadSharp", result = new { drawing = Convert.ToBase64String(bytes),
            version = "AC1027", unit = "mm", verified = true, mapping } };
    }
}
