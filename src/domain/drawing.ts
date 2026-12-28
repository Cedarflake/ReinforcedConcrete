import type { Point } from "../contracts/model.js"
import type { Bounds, Entity } from "../contracts/site.js"
import { geometryOf } from "./geometry.js"
import type { Path } from "./geometry.js"

export const inside = ([x, y]: Point, [x0, y0, x1, y1]: Bounds) => x0 <= x && x <= x1 && y0 <= y && y <= y1
const distance = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1])

export function pathsOf(entity: Entity): Path[] {
  const { at: from, end, points, path: id } = entity
  const line = (a: Point, b: Point, arc = false) => geometryOf({
    id, kind: "pipe", group: "", sheet: "", from: a, to: b,
    ...(arc ? { center: entity.center, sweep: entity.sweep } : {}),
  })
  if (entity.kind === "Arc" && end && entity.center && entity.sweep) return [line(from, end, true)]
  if (["Segment", "Line"].includes(entity.kind) && end) return [line(from, end)]
  if (points?.length) {
    const edges = points.slice(1).map((p, i) => line(points[i], p))
    if (entity.closed && distance(points[points.length - 1], points[0]) > 1e-6) edges.push(line(points[points.length - 1], points[0]))
    return edges
  }
  return []
}

export function vertices(path: Path): Point[] {
  if (path.kind === "line") return [path.start, path.end]
  const n = Math.max(4, Math.ceil(Math.abs(path.sweep) * 24))
  return Array.from({ length: n + 1 }, (_, i): Point => {
    const angle = path.angle + path.sweep * i / n
    return [path.center[0] + path.radius * Math.cos(angle), path.center[1] + path.radius * Math.sin(angle)]
  })
}

export function crosses(p: Path, box: Bounds) {
  if (inside(p.start, box) || inside(p.end, box)) return true
  if (p.kind === "line") {
    let start = 0, end = 1
    for (const i of [0, 1]) {
      const d = p.end[i] - p.start[i]
      if (!d) {
        if (p.start[i] < box[i] || p.start[i] > box[i + 2]) return false
      } else {
        const a = (box[i] - p.start[i]) / d, b = (box[i + 2] - p.start[i]) / d
        start = Math.max(start, Math.min(a, b))
        end = Math.min(end, Math.max(a, b))
      }
    }
    return start <= end
  }
  const tau = 2 * Math.PI
  for (const axis of [0, 1]) {
    for (const edge of [box[axis], box[axis + 2]]) {
      const delta = edge - p.center[axis]
      if (Math.abs(delta) > p.radius) continue
      const offset = Math.sqrt(Math.max(0, p.radius ** 2 - delta ** 2))
      for (const other of [offset, -offset]) {
        const x = p.center[1 - axis] + other
        if (x < box[1 - axis] || x > box[3 - axis]) continue
        const angle = axis ? Math.atan2(delta, other) : Math.atan2(other, delta)
        const sweep = (Math.sign(p.sweep) * (angle - p.angle) % tau + tau) % tau
        if (sweep <= Math.abs(p.sweep) + 1e-9) return true
      }
    }
  }
  return false
}

interface Node {
  at: Point
  points: Point[]
  gap: number
  edges: Edge[]
}
interface Edge { id: string; start: Node; end: Node; length: number; path: string }

export function trace(items: Entity[], seed: string, tolerance: number, bounds: Bounds) {
  const nodes: Node[] = []
  function locate(p: Point) {
    const matches = nodes.filter(node => node.points.some(q => distance(p, q) <= tolerance))
    if (matches.length > 1) throw new Error("端点同时接近多个节点，请缩小容差")
    const node = matches[0]
    if (!node) {
      const created: Node = { at: p, points: [p], gap: 0, edges: [] }
      nodes.push(created)
      return created
    }
    node.gap = Math.max(node.gap, ...node.points.map(q => distance(p, q)))
    if (node.gap > tolerance) throw new Error("端点存在串联间隙，请缩小容差")
    node.points.push(p)
    return node
  }
  const edges: Edge[] = []
  for (const item of items) {
    if (!item.visible || !item.plottable) continue
    const segments = pathsOf(item)
    for (const [i, p] of segments.entries()) {
      if (edges.length >= 1500) throw new Error("候选线段过多，请缩小视口")
      const start = locate(p.start), end = locate(p.end)
      if (start === end) throw new Error("连接容差合并了同一段的两端")
      const edge = { id: item.path + (segments.length > 1 ? "#" + (i + 1) : ""), path: item.path, start, end, length: p.length }
      edges.push(edge)
      start.edges.push(edge)
      end.edges.push(edge)
    }
  }
  const active = new Set(edges.filter(edge => edge.path === seed))
  if (!active.size) throw new Error("没有找到可打印的起始中心线")
  for (const edge of active) for (const n of [edge.start, edge.end]) for (const neighbor of n.edges) active.add(neighbor)
  const seen = new Set<Edge>()
  const branches: { from: Point; to: Point; segments: string[]; rawLength: number }[] = []
  function branch(start: Node, first: Edge) {
    let node = start, edge = first, length = 0
    const ids: string[] = []
    while (!seen.has(edge)) {
      seen.add(edge)
      ids.push(edge.id)
      length += edge.length
      node = node === edge.start ? edge.end : edge.start
      if (node.edges.length !== 2) break
      edge = node.edges[0] === edge ? node.edges[1] : node.edges[0]
    }
    branches.push({ from: start.at, to: node.at, segments: ids, rawLength: length })
  }
  const used = nodes.filter(n => n.edges.some(e => active.has(e)))
  for (const n of used) if (n.edges.length !== 2) for (const e of n.edges) if (!seen.has(e)) branch(n, e)
  for (const edge of active) if (!seen.has(edge)) branch(edge.start, edge)
  const refs = (n: Node) => ({ at: n.at, paths: n.edges.map(e => e.id) })
  return {
    segments: [...active].map(e => ({ id: e.id, start: e.start.at, end: e.end.at, length: e.length })),
    branches, junctions: used.filter(n => n.edges.length > 2).map(refs), terminals: used.filter(n => n.edges.length === 1).map(refs),
    gaps: used.filter(n => n.gap > 1e-7).map(n => ({ ...refs(n), distance: n.gap, points: n.points })),
    outside: used.filter(n => !inside(n.at, bounds)).map(refs),
    rawLength: [...active].reduce((sum, edge) => sum + edge.length, 0),
  }
}
