import type { Point } from "../../contracts/model.js"
import type { BlockPoint, Marker } from "../../contracts/site.js"
import { ensure, field, int, ints, join, point, real, span, text, u16 } from "./codec.js"
import { within } from "./drawing.js"
import type { Drawing } from "./drawing.js"

const header = join(ints(1011), Buffer.alloc(5), Buffer.of(1), Buffer.alloc(6))
const top = join(u16(0x3e8c), header)
const child = join(u16(0x3e8c), ints(1011), Buffer.alloc(12))
const line = join(u16(0x3e81), ints(1011), Buffer.alloc(12))
const tolerance = 0.001

function locate(data: Buffer, roots: Set<string>) {
  const positions = new Map<string, Buffer>()
  let cursor = 0
  while (cursor < data.length) {
    const start = data.indexOf(top, cursor)
    if (start < 0) break
    cursor = start + top.length
    const [id, after] = field(data, cursor)
    if (!roots.has(id)) continue
    const [space] = field(data, after + 4)
    const next = data.indexOf(header, after)
    ensure(!positions.has(id) && int(data, after) === 0 && space === "*Model_Space" && next > after + 2,
      "底图中的设备根图块不唯一或边界不明 " + id)
    positions.set(id, data.subarray(start, next - 2))
  }
  return positions
}

function visibleBlock(root: Buffer, path: string, rule: BlockPoint) {
  const [parent, nested] = path.split("/")
  const owner = rule.owner ?? "*Model_Space"
  let data = root
  if (nested) {
    ensure(rule.owner && owner !== "*Model_Space", "嵌套计数需要指定父图块")
    const tail = root.length - 46
    const expected = text(owner)
    ensure(span(root, tail - expected.length, expected.length).equals(expected) && int(root, tail + 24) === 1000,
      "嵌套图块所属的根实例不符 " + path)
    const marker = join(child, text(nested))
    const start = root.indexOf(marker)
    ensure(start > 0 && root.indexOf(marker, start + marker.length) < 0, "子块未找到或在同一实例中重复 " + path)
    data = root.subarray(start)
  } else ensure(!rule.owner, "顶层计数不能指定父图块")

  const [id, a] = field(data, top.length)
  const [space, b] = field(data, a + 4)
  const [layer, c] = field(data, b)
  const count = int(data, c + 14)
  ensure(id === (nested ?? parent) && int(data, a) === 0 && space === owner && layer === rule.layer &&
    count >= 4 && count <= 256, "图块图层、归属或图元数不符 " + path)
  const edges: { from: Point; to: Point }[] = []
  let cursor = c + 18
  for (let n = 0; n < count; n++) {
    ensure(span(data, cursor, line.length).equals(line), "仅支持直线组成的矩形图例 " + path)
    const [, start] = field(data, cursor + line.length)
    const [name, pos] = field(data, start + 4)
    const [subLayer, at] = field(data, pos)
    ensure(!int(data, start) && name === rule.block && subLayer === "0", "图例组成或块名不符 " + path)
    edges.push({ from: point(data, at + 14), to: point(data, at + 30) })
    cursor = at + 46
  }
  const [block, end] = field(data, cursor + 16)
  ensure(block === rule.block && end + 46 <= data.length && (nested || end + 46 === data.length) &&
    int(data, end + 24) === 1000, "矩形图例尾部不符 " + path)
  const size = [Math.abs(real(data, end + 8)), Math.abs(real(data, end + 16))]
  ensure(size.every((v, i) => Math.abs(v - rule.sizeMm[i]) <= tolerance), "图例比例与登记尺寸不符 " + path)
  return { edges, insert: point(data, cursor), nested: !!nested }
}

export function blockLabels(data: Buffer, drawing: Drawing, rules: BlockPoint[], rowId: (path: string) => string) {
  const paths = rules.flatMap(r => r.paths)
  ensure(paths.length <= 2000 && new Set(paths).size === paths.length, "图块登记超过上限或放置路径重复")
  const roots = locate(data, new Set(paths.map(p => p.split("/")[0])))
  const centers: Point[] = []
  const result: Marker[] = []
  for (const rule of rules) for (const path of rule.paths) {
    const root = roots.get(path.split("/")[0])
    ensure(root, "缺少已登记的底图块 " + path)
    const { edges, insert, nested } = visibleBlock(root, path, rule)
    const frame = edges.slice(0, 4)
    const corners = frame.map(s => s.from)
    const xs = corners.map(p => p[0]), ys = corners.map(p => p[1])
    const low: Point = [Math.min(...xs), Math.min(...ys)]
    const high: Point = [Math.max(...xs), Math.max(...ys)]
    const width = high[0] - low[0], height = high[1] - low[1]
    const distance = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1])
    const sizes = [width, height].sort((a, b) => a - b)
    const target = [...rule.sizeMm].sort((a, b) => a - b)
    const contained = (p: Point) => p.every((v, i) => v >= low[i] - tolerance && v <= high[i] + tolerance)
    const cornersFound = new Set(corners.map(p => p.map((v, i) => Math.abs(v - low[i]) < tolerance ? 0 : 1).join()))
    ensure(cornersFound.size === 4 && sizes.every((v, i) => v > tolerance && Math.abs(v - target[i]) <= tolerance) &&
      frame.every(({ from, to }, i) => distance(to, corners[(i + 1) % 4]) <= tolerance &&
        from.some((v, axis) => Math.abs(v - to[axis]) <= tolerance) &&
        from.every((v, axis) => Math.min(Math.abs(v - low[axis]), Math.abs(v - high[axis])) <= tolerance)) &&
      edges.every(s => contained(s.from) && contained(s.to)), "外框未闭合、尺寸不符或图元越界 " + path)
    // Child insertion coordinates are local. The visible edges already use the drawing coordinate system.
    const center: Point = [low[0] + width / 2, low[1] + height / 2]
    ensure(nested || distance(insert, center) <= tolerance, "图块插入点和中心不符 " + path)
    const areas = drawing.areas.filter(area => within(area, low) && within(area, high))
    ensure(areas.length === 1 && areas[0].name === rule.area, "图例未处于唯一登记分区 " + path)
    ensure(!centers.some(p => distance(p, center) <= tolerance), "多个登记图块的中心重合 " + path)
    centers.push(center)
    result.push({ handle: path, area: rule.area, position: center, anchor: center, width, height,
      text: rule.specification, canMark: true, symbol: { block: rule.block, layer: rule.layer,
        binding: nested ? "center" : "block", rowId: rowId(path) } })
  }
  return result
}
