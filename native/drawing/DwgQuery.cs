using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using ACadSharp;
using ACadSharp.Entities;
using ACadSharp.IO;
using ACadSharp.Tables;
using CSMath;

internal sealed partial class DwgQuery
{
    private const StringComparison CI = StringComparison.OrdinalIgnoreCase;

    private sealed class Edit
    {
        public string handle { get; init; }
        public string before { get; init; }
        public string after { get; init; }
    }

    private sealed class Query
    {
        public string path { get; init; }
        public string digest { get; init; }
        public string action { get; init; }
        public string block { get; init; }
        public string layer { get; init; }
        public string kind { get; init; }
        public string handle { get; init; }
        public string contains { get; init; }
        public string[] handles { get; init; }
        public string[] paths { get; init; }
        public bool crossing { get; init; }
        public bool includeSymbols { get; init; }
        public bool discover { get; init; }
        public bool includeReadOnly { get; init; }
        public bool trial { get; init; }
        public string rootHandle { get; init; }
        public int offset { get; init; }
        public int limit { get; init; }
        public bool placed { get; init; }
        public bool visibleOnly { get; init; }
        public double[] bounds { get; set; }
        public OverlayRequest equipment { get; init; }
        public RunShape[] shapes { get; init; }
        public double mmPerUnit { get; init; }
        public int width { get; init; } = 1600;
        public string[] layers { get; init; }
        public Edit[] edits { get; init; } = Array.Empty<Edit>();
    }

    private readonly List<Insert> ancestors = new();
    private readonly List<object> items = new();
    private HashSet<string> selectedHandles;
    private HashSet<string> selectedPaths;
    private readonly Dictionary<string,int> skipped = new();
    private readonly Dictionary<string,int> notifications = new();
    private int matched;
    private int visited;
    private Query request;

    private static void Require(bool ok, string message)
    {
        if (!ok) throw new InvalidDataException(message);
    }

    private static string Hash(Stream s)
    {
        s.Position = 0;
        var hash = Convert.ToHexString(SHA256.HashData(s));
        s.Position = 0;
        return hash;
    }

    private static int Main()
    {
        Console.InputEncoding = new UTF8Encoding(false);
        Console.OutputEncoding = new UTF8Encoding(false);
        Encoding.RegisterProvider(CodePagesEncodingProvider.Instance);
        var stdout = Console.Out;
        Console.SetOut(TextWriter.Null);
        try
        {
            var line = Console.ReadLine();
            if (line == null || line.Length > 4194304) throw new ArgumentException("读图请求无效。");
            var job = new DwgQuery { request = JsonSerializer.Deserialize<Query>(line) };
            var data = job.Run();
            stdout.WriteLine(JsonSerializer.Serialize(new { data }));
            return 0;
        }
        catch (Exception error)
        {
            stdout.WriteLine(JsonSerializer.Serialize(new { error = error.GetBaseException().Message }));
            return 1;
        }
    }

    private object Run()
    {
        var q = request;
        if (q.action == "assist") return AssistDrawing();
        var evidence = q.action == "evidence";
        if (!q.path.EndsWith(".dwg", CI) || (q.action != "inspect" && q.action != "query" && q.action != "preview" && q.action != "catalog" && !evidence))
            throw new ArgumentException("独立读图库仅支持查询 DWG。");
        var maxItems = evidence ? 1500 : 100;
        if (evidence) Require(q.visibleOnly && q.paths != null && q.limit == q.paths.Length && q.offset == 0, "批量核量须提供完整的可见对象路径。");
        if (q.offset < 0 || q.limit < 1 || q.limit > maxItems) throw new ArgumentException("分页参数无效。");
        if (q.paths != null)
        {
            Require(q.placed && q.paths.Length >= 1 && q.paths.Length <= maxItems && q.handles == null && q.handle == null, "请仅按完整句柄链选择已放置的对象。");
            selectedPaths = new HashSet<string>(q.paths, StringComparer.OrdinalIgnoreCase);
            Require(selectedPaths.Count == q.paths.Length, "完整句柄链重复。");
            selectedHandles = new HashSet<string>(q.paths.Select(p => p.Split('/').Last()), StringComparer.OrdinalIgnoreCase);
        }
        if (q.handles != null)
        {
            if (q.handle != null || q.handles.Length < 1 || q.handles.Length > 100)
                throw new ArgumentException("单句柄与批量句柄请择一使用。");
            selectedHandles = new HashSet<string>(q.handles, StringComparer.OrdinalIgnoreCase);
        }
        if (q.bounds != null && (q.bounds.Length != 4 || !q.bounds.All(double.IsFinite) ||
            q.bounds[0] > q.bounds[2] || q.bounds[1] > q.bounds[3]))
            throw new ArgumentException("坐标范围须为 [最小X,最小Y,最大X,最大Y]。");
        using var file = new FileStream(q.path, FileMode.Open, FileAccess.Read, FileShare.Read);
        if (file.Length > 67108864 || Hash(file) != q.digest)
            throw new InvalidDataException("图纸大小或指纹与登记值不符。");
        using var reader = new DwgReader(file, (_, e) => Count(notifications, e.NotificationType.ToString()));
        reader.Configuration.KeepUnknownEntities = true;
        var doc = reader.Read();
        if (Hash(file) != q.digest) throw new InvalidDataException("源图读取前后不一致。");
        var model = doc.ModelSpace;
        if (q.edits.Length != 0)
        {
            if (q.edits.Length > 100) throw new ArgumentException("一个副本最多修改 100 条标注。");
            // 两个引擎枚举图元的次序不同，跨引擎重放只按原图句柄与完整原文匹配。
            var texts = model.Entities.Where(e => e.GetType() == typeof(TextEntity)).Cast<TextEntity>()
                .ToDictionary(t => t.Handle.ToString("X"), StringComparer.OrdinalIgnoreCase);
            foreach (var edit in q.edits)
            {
                if (!texts.Remove(edit.handle, out var t) || t.Value != edit.before ||
                    string.IsNullOrWhiteSpace(edit.after) || edit.after == edit.before || edit.after.Length > 512)
                    throw new InvalidDataException("原图句柄或文字与修改记录不匹配，未重放。");
                t.Value = edit.after;
            }
        }
        var block = q.block == null ? model : doc.BlockRecords.FirstOrDefault(b => String.Equals(b.Name, q.block, CI));
        if (block == null) throw new ArgumentException("未找到指定块定义。");
        if (q.placed && block != model) throw new ArgumentException("展开实际放置位置时请从模型空间开始。");
        if (!q.placed && q.rootHandle != null) throw new ArgumentException("限定根插入句柄时请启用 placed。");
        object result;
        if (q.action == "catalog")
        {
            Require(q.placed && q.visibleOnly && q.block == null, "索引须在模型空间展开可见图元。");
            Visit(model, null, true, true);
            result = new { items, visited, skipped, layerCounts, frames = frameIds.Where(id => boxByRoot.ContainsKey(id))
                .ToDictionary(id => id, id => boxByRoot[id]) };
        }
        else if (q.action == "inspect")
        {
            result = new {
                kinds = model.Entities.GroupBy(Kind).ToDictionary(g => g.Key, g => g.Count()),
                layers = doc.Layers.Select(l => l.Name).Take(150).ToArray(),
                blocks = doc.BlockRecords.Select(b => b.Name).Take(100).ToArray(),
                layersTruncated = doc.Layers.Count > 150, blocksTruncated = doc.BlockRecords.Count > 100
            };
        }
        else if (q.action == "preview")
        {
            result = Render(model);
        }
        else
        {
            Visit(block, null, true, true);
            int next = q.offset + items.Count;
            result = new {
                block = block.Name, matched, nextOffset = next < matched ? (int?)next : null, items,
                visited, skipped, placed = q.placed,
                coordinateSpace = block == model ? "Model WCS" : "Block definition",
                scope = q.crossing ? "按直线、圆弧、圆、轻量多段线与窗口相交筛选，其他对象按锚点。非等比变换的弧段见 skipped。"
                    : "位置为原图坐标，范围按锚点筛选。图形尺寸与角度保留定义值，未换算工程量。"
            };
        }
        return new {
            engine = "ACadSharp", dwgVersion = doc.Header.Version.ToString(), replayedEdits = q.edits.Length,
            modelEntities = model.Entities.Count, layers = doc.Layers.Count, blocks = doc.BlockRecords.Count,
            unknownRootEntities = model.Entities.Count(e => e is UnknownEntity), notifications, result
        };
    }

    private static void Count(Dictionary<string,int> map, string reason) =>
        map[reason] = map.GetValueOrDefault(reason) + 1;

    private static string Kind(Entity e) => e switch {
        Insert => "BlockReference", Line => "Segment", LwPolyline => "CADPolyLine",
        AttributeDefinition => "AttributeDefinition", AttributeEntity => "Attribute",
        TextEntity => "Text", Dimension => "Dimension", UnknownEntity => "Unknown",
        _ => e.GetType().Name
    };

    private static string Label(Entity e) => e switch {
        Insert b => b.Block?.Name, MText m => m.PlainText, TextEntity t => t.Value,
        Dimension d => d.Text, _ => null
    };

    private static bool Planar(XYZ n) =>
        Math.Abs(n.X) < 1e-10 && Math.Abs(n.Y) < 1e-10 && Math.Abs(Math.Abs(n.Z) - 1) < 1e-10;

    private static XYZ InParent(XYZ point, XYZ normal) =>
        normal.Z < 0 ? new XYZ(-point.X, point.Y, -point.Z) : point;

    private static XYZ? Anchor(Entity e) => e switch {
        Insert b when Planar(b.Normal) => InParent(b.InsertPoint, b.Normal),
        TextEntity t when Planar(t.Normal) => InParent(t.InsertPoint, t.Normal),
        MText m => m.InsertPoint, Line l => l.StartPoint,
        Circle c when Planar(c.Normal) => InParent(c.Center, c.Normal),
        DimensionAligned d => d.FirstPoint,
        LwPolyline p when p.Vertices.Count > 0 && Planar(p.Normal) =>
            InParent(new XYZ(p.Vertices[0].Location.X, p.Vertices[0].Location.Y, p.Elevation), p.Normal),
        _ => null
    };

    // 依次从最内层块定义换算到父图。非平面法向和阵列另计为未展开。
    private double[] Position(XYZ point)
    {
        for (int i = ancestors.Count - 1; i >= 0; i--)
        {
            var insert = ancestors[i];
            var basePoint = insert.Block.BlockEntity.BasePoint;
            var x = (point.X - basePoint.X) * insert.XScale;
            var y = (point.Y - basePoint.Y) * insert.YScale;
            var z = (point.Z - basePoint.Z) * insert.ZScale;
            var cos = Math.Cos(insert.Rotation);
            var sin = Math.Sin(insert.Rotation);
            var origin = insert.InsertPoint;
            point = InParent(new XYZ(origin.X + x * cos - y * sin, origin.Y + x * sin + y * cos, origin.Z + z), insert.Normal);
        }
        return new[] { point.X, point.Y, point.Z };
    }

    private void Visit(BlockRecord block, Layer inheritedLayer, bool parentVisible, bool parentPlottable)
    {
        var q = request;
        foreach (var entity in block.Entities)
        {
            if (++visited > 1500000) throw new InvalidDataException("嵌套实例过多，请用 rootHandle 限定图块。");
            var handle = entity.Handle.ToString("X");
            if (ancestors.Count == 0 && q.rootHandle != null && !String.Equals(q.rootHandle, handle, CI)) continue;
            var layer = entity.Layer.Name == "0" && inheritedLayer != null ? inheritedLayer : entity.Layer;
            bool visible = parentVisible && !entity.IsInvisible && layer.IsOn && !layer.Flags.HasFlag(LayerFlags.Frozen)
                && !(entity is AttributeBase attr && attr.Flags.HasFlag(AttributeFlags.Hidden));
            bool plottable = parentPlottable && layer.PlotFlag;
            if (q.visibleOnly && !visible) continue;
            if (q.equipment != null && !plottable) { Count(skipped, "nonPlot"); continue; }
            if (entity is not AttributeDefinition || !q.placed)
                Collect(entity, layer, visible, plottable);
            if (!q.placed || entity is not Insert child) continue;
            if (child.Block?.BlockEntity == null || child.Block.IsUnloaded) { Count(skipped, "unloadedBlock"); continue; }
            if (child.IsMultiple) { Count(skipped, "arrayInsert"); continue; }
            if (!Planar(child.Normal)) { Count(skipped, "nonPlanarInsert"); continue; }
            if (ancestors.Count >= 32 || ancestors.Any(a => a.Block == child.Block)) { Count(skipped, "recursiveBlock"); continue; }
            foreach (var att in child.Attributes)
            {
                bool attVisible = visible && !att.IsInvisible && !att.Flags.HasFlag(AttributeFlags.Hidden);
                var attLayer = att.Layer.Name == "0" ? layer : att.Layer;
                attVisible &= attLayer.IsOn && !attLayer.Flags.HasFlag(LayerFlags.Frozen);
                if (!q.visibleOnly || attVisible) Collect(att, attLayer, attVisible, plottable && attLayer.PlotFlag, child);
            }
            ancestors.Add(child);
            Visit(child.Block, layer, visible, plottable);
            ancestors.RemoveAt(ancestors.Count - 1);
        }
    }

    private double[] PointOnPlane(XYZ pt, XYZ normal, double dx, double dy) =>
        Position(InParent(new XYZ(pt.X + dx, pt.Y + dy, pt.Z), normal));

    private (double Scale, int Sign, double Rotation) CirclePlane(XYZ pt, XYZ normal)
    {
        if (!Planar(normal)) return default;
        var origin = PointOnPlane(pt, normal, 0, 0);
        var x = PointOnPlane(pt, normal, 1000, 0);
        var y = PointOnPlane(pt, normal, 0, 1000);
        double xx = x[0] - origin[0], xy = x[1] - origin[1], yx = y[0] - origin[0], yy = y[1] - origin[1];
        double a = xx * xx + xy * xy, b = yx * yx + yy * yy;
        if (a < 1e-20 || Math.Abs(a - b) > a * 1e-8 || Math.Abs(xx * yx + xy * yy) > a * 1e-8)
            return default;
        return (Math.Sqrt(a) / 1000, Math.Sign(xx * yy - xy * yx), Math.Atan2(xy, xx));
    }

    private object WorldArc(Arc arc)
    {
        var (scale, sign, rotation) = CirclePlane(arc.Center, arc.Normal);
        if (sign == 0) return null;
        double sweep = (arc.EndAngle - arc.StartAngle + Math.Tau) % Math.Tau;
        return new { radius = scale * arc.Radius, angle = rotation + sign * arc.StartAngle, sweep = sign * sweep };
    }

    private static bool InsideWindow(double[] point, double[] b) =>
        point != null && point[0] >= b[0] && point[0] <= b[2] && point[1] >= b[1] && point[1] <= b[3];

    private static bool SegmentHits(double[] p, double[] q, double[] b)
    {
        double t0 = 0, t1 = 1;
        for (int i = 0; i < 2; i++)
        {
            double delta = q[i] - p[i];
            if (Math.Abs(delta) < 1e-12)
            {
                if (p[i] < b[i] || p[i] > b[i+2]) return false;
                continue;
            }
            double a = (b[i] - p[i]) / delta, z = (b[i+2] - p[i]) / delta;
            t0 = Math.Max(t0, Math.Min(a, z));
            t1 = Math.Min(t1, Math.Max(a, z));
            if (t0 > t1) return false;
        }
        return true;
    }

    private static bool CurveHits(double[] center, double radius, double start, double sweep, double[] b)
    {
        if (!(radius > 0)) return false;
        bool Hits(double theta)
        {
            double angle = (Math.Sign(sweep) * (theta - start) % Math.Tau + Math.Tau) % Math.Tau;
            if (angle > Math.Abs(sweep) + 1e-9 && angle < Math.Tau - 1e-9) return false;
            double x = center[0] + radius * Math.Cos(theta), y = center[1] + radius * Math.Sin(theta);
            return x >= b[0] - 1e-7 && x <= b[2] + 1e-7 && y >= b[1] - 1e-7 && y <= b[3] + 1e-7;
        }
        if (Hits(start) || Hits(start + sweep)) return true;
        for (int i = 0; i < 4; i++)
        {
            double value = (b[i] - center[i % 2]) / radius;
            if (Math.Abs(value) > 1) continue;
            double a = i % 2 == 0 ? Math.Acos(value) : Math.Asin(value);
            if (Hits(a) || Hits(i % 2 == 0 ? -a : Math.PI - a)) return true;
        }
        return false;
    }

    private bool CrossesWindow(Entity entity, double[] at, double[] b)
    {
        if (at == null) return false;
        if (entity is Line line) return SegmentHits(at, Position(line.EndPoint), b);
        if (entity is Circle circle)
        {
            var (scale, sign, rotation) = CirclePlane(circle.Center, circle.Normal);
            if (sign == 0) { Count(skipped, "nonCircularWindowTest"); return false; }
            if (circle is Arc a)
                return CurveHits(at, scale * a.Radius, rotation + sign * a.StartAngle,
                    sign * ((a.EndAngle - a.StartAngle + Math.Tau) % Math.Tau), b);
            return CurveHits(at, scale * circle.Radius, 0, Math.Tau, b);
        }
        if (entity is LwPolyline poly && poly.Vertices.Count > 1)
        {
            var points = poly.Vertices;
            var sign = CirclePlane(XYZ.Zero, poly.Normal).Sign;
            var p = at;
            for (int i = 0; i < points.Count - (poly.IsClosed ? 0 : 1); i++)
            {
                var next = points[(i + 1) % points.Count].Location;
                var q = Position(InParent(new XYZ(next.X, next.Y, poly.Elevation), poly.Normal));
                double bulge = points[i].Bulge;
                if (Math.Abs(bulge) < 1e-12)
                {
                    if (SegmentHits(p, q, b)) return true;
                }
                else if (sign == 0) Count(skipped, "nonCircularWindowTest");
                else
                {
                    bulge *= sign;
                    double k = (1 - bulge * bulge) / (4 * bulge);
                    var c = new[] { (p[0]+q[0])/2 - (q[1]-p[1])*k, (p[1]+q[1])/2 + (q[0]-p[0])*k };
                    double dx = p[0] - c[0], dy = p[1] - c[1];
                    if (CurveHits(c, Math.Sqrt(dx*dx + dy*dy), Math.Atan2(dy, dx), 4 * Math.Atan(bulge), b)) return true;
                }
                p = q;
            }
            return false;
        }
        return InsideWindow(at, b);
    }

    private readonly Dictionary<string, double[]> boxByRoot = new();
    private readonly HashSet<string> frameIds = new();
    private readonly Dictionary<string,int> layerCounts = new();

    private void ExtendFrame(string key, XYZ pt)
    {
        var p = Position(pt);
        if (boxByRoot.TryGetValue(key, out var box))
        {
            box[0] = Math.Min(box[0], p[0]); box[1] = Math.Min(box[1], p[1]);
            box[2] = Math.Max(box[2], p[0]); box[3] = Math.Max(box[3], p[1]);
        }
        else boxByRoot.Add(key, new[] { p[0], p[1], p[0], p[1] });
    }

    private void CollectCatalog(Entity entity, Layer layer, bool plottable, Insert owner)
    {
        if (ancestors.Count > 0)
        {
            string key = ancestors[0].Handle.ToString("X");
            if (entity is Line line)
            {
                ExtendFrame(key, line.StartPoint);
                ExtendFrame(key, line.EndPoint);
            }
            else if (entity is LwPolyline poly && Planar(poly.Normal))
            {
                foreach (var v in poly.Vertices)
                    ExtendFrame(key, InParent(new XYZ(v.Location.X, v.Location.Y, poly.Elevation), poly.Normal));
            }
            else if (plottable && Label(entity)?.TrimStart().StartsWith("图号") == true) frameIds.Add(key);
        }
        if (!plottable) return;
        if (request.discover)
        {
            Require(layerCounts.Count < 8192 || layerCounts.ContainsKey(layer.Name), "图层过多，请按专业分图。");
            Count(layerCounts, layer.Name);
        }
        var root = entity as Insert;
        string value = Label(entity)?.Trim();
        if (string.IsNullOrEmpty(value)) return;
        if (root != null)
        {
            if (!request.includeSymbols || ancestors.Count != 0) return;
            if (root.IsMultiple || !Planar(root.Normal) || root.Block?.BlockEntity == null || root.Block.IsUnloaded)
            {
                Count(skipped, "unsupportedRoot");
                return;
            }
        }
        else
        {
            if (entity is not (TextEntity or MText) || value.Length > 180) return;
            if (!(request.discover && ancestors.Count == 0 && owner == null) &&
                !layer.Name.Contains("PUB_", CI) && !layer.Name.Contains("签名", CI) && !layer.Name.Contains("图签", CI) &&
                !value.Contains("图号") && !value.Contains("号楼") && !value.Contains("#楼")) return;
        }
        var anchor = Anchor(entity);
        if (!anchor.HasValue) return;
        var chain = ancestors.Select(a => a.Handle.ToString("X"));
        if (owner != null) chain = chain.Append(owner.Handle.ToString("X"));
        var id = string.Join("/", chain.Append(entity.Handle.ToString("X")));
        Require(items.Count < 35000, "图签与图块索引过大，请缩小图源。");
        var attributes = root?.Attributes
            .Where(a => !a.IsInvisible && !a.Flags.HasFlag(AttributeFlags.Hidden) && a.Layer.IsOn &&
                !a.Layer.Flags.HasFlag(LayerFlags.Frozen) && a.Layer.PlotFlag && a.Value?.Length is > 0 and <= 128)
            .Select(a => new { path = id + "/" + a.Handle.ToString("X"), value = a.Value.Trim() }).ToArray();
        items.Add(new { path = id, value, layer = layer.Name, at = Position(anchor.Value), insert = root != null, attributes });
    }

    private void Collect(Entity entity, Layer layer, bool visible, bool plottable, Insert attributeOwner = null)
    {
        var q = request;
        if (q.action == "catalog")
        {
            CollectCatalog(entity, layer, plottable, attributeOwner);
            return;
        }
        if (q.action == "preview")
        {
            Draw(entity, layer);
            return;
        }
        string handle = entity.Handle.ToString("X");
        if (q.handle != null && !String.Equals(q.handle, handle, CI)) return;
        if (selectedHandles != null && !selectedHandles.Contains(handle)) return;
        if (selectedPaths != null)
        {
            var path = ancestors.Select(a => a.Handle.ToString("X"));
            if (attributeOwner != null) path = path.Append(attributeOwner.Handle.ToString("X"));
            if (!selectedPaths.Contains(string.Join("/", path.Append(handle)))) return;
        }
        if (q.layer != null && !String.Equals(q.layer, layer.Name, CI)) return;
        var kind = Kind(entity);
        if (q.kind != null && !String.Equals(q.kind, kind, CI) && !String.Equals(q.kind, entity.ObjectName, CI)) return;
        var label = Label(entity);
        if (q.contains != null && !(label ?? "").Contains(q.contains, CI)) return;
        var anchor = Anchor(entity);
        var at = anchor.HasValue ? Position(anchor.Value) : null;
        var box = q.bounds;
        if (box != null && !(q.crossing ? CrossesWindow(entity, at, box) : InsideWindow(at, box))) return;
        if (matched++ < q.offset || items.Count >= q.limit) return;
        var chain = ancestors.Select(a => a.Handle.ToString("X")).ToList();
        if (attributeOwner != null) chain.Add(attributeOwner.Handle.ToString("X"));
        object geometry = entity switch {
            Line line => new { start = at, end = Position(line.EndPoint) },
            DimensionAligned d => new { start = at, end = Position(d.SecondPoint), definitionMeasurement = d.Measurement },
            TextEntity t => new { at, height = t.Height, rotation = t.Rotation, widthFactor = t.WidthFactor, style = t.Style?.Name, font = t.Style?.Filename, bigFont = t.Style?.BigFontFilename },
            MText m => new { at, height = m.Height, rotation = m.Rotation, style = m.Style?.Name, font = m.Style?.Filename, bigFont = m.Style?.BigFontFilename },
            Insert insert => new { at, rotation = insert.Rotation, insert.XScale, insert.YScale },
            Arc arc => new { center = at, arc.Radius, arc.StartAngle, arc.EndAngle, worldArc = WorldArc(arc) },
            Circle circle => new { center = at, circle.Radius },
            LwPolyline poly => new {
                at, vertices = poly.Vertices.Count, closed = poly.IsClosed,
                orientation = CirclePlane(XYZ.Zero, poly.Normal).Sign,
                points = Planar(poly.Normal) ? poly.Vertices.Take(64).Select(v => new {
                    at = Position(InParent(new XYZ(v.Location.X, v.Location.Y, poly.Elevation), poly.Normal)),
                    definitionBulge = v.Bulge
                }).ToArray() : null,
                pointsTruncated = poly.Vertices.Count > 64
            },
            _ => null
        };
        int textLimit = q.action == "evidence" ? 65536 : 1024;
        bool truncated = label?.Length > textLimit;
        items.Add(new {
            handle, kind, type = entity.ObjectName, layer = layer.Name, rawLayer = entity.Layer.Name, chain,
            value = truncated ? label.Substring(0, textLimit) : label, truncated, geometry, visible, plottable,
            owner = (entity.Owner as BlockRecord)?.Name
        });
    }
}
