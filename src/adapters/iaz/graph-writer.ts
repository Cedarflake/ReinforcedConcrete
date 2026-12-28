import type { Point } from "../../contracts/model.js"
import { ensure, floats, ints, join, newId, span, text, u16, uuidBytes } from "./codec.js"
import type { Graphic } from "./drawing.js"

export interface WindLine {
  path: Graphic
  handle: string
}

function axis({ path, handle }: WindLine) {
  ensure(path.kind === "duct" && path.size && handle && path.edge, "风管缺少图元、截面或双向连接")
  const geometry = span(path.shape, path.included ? 139 : 161, path.center ? 40 : 32)
  const dash = join(u16(0x1ff), ints(4), Buffer.of(2), floats(750), Buffer.of(1), floats(125),
    Buffer.of(2), floats(125), Buffer.of(1), floats(125))
  return join(u16(path.center ? 0x3e83 : 0x3e81), ints(1011), Buffer.alloc(12), text(handle), ints(0),
    text(path.size.join("*")), ints(0), u16(0xffff), floats(path.size[0]), dash, geometry)
}

interface Edge { path: Graphic; to: number; reverse: boolean }
interface Vertex { point: Point; links: Edge[]; component: number; root?: string }

function nodes(lines: WindLine[]) {
  const vertices: Vertex[] = []
  const ids = new Map<string, number>()
  function vertex(point: Point) {
    const key = point.join(",")
    const prior = ids.get(key)
    if (prior !== undefined) return prior
    ids.set(key, vertices.length)
    return vertices.push({ point, links: [], component: 0 }) - 1
  }
  for (const { path } of lines) {
    const a = vertex(path.from), b = vertex(path.to)
    ensure(a !== b, "风管两端重合")
    vertices[a].links.push({ path, to: b, reverse: false })
    vertices[b].links.push({ path, to: a, reverse: true })
  }
  let count = 0
  for (const [id, current] of vertices.entries()) {
    if (current.component) continue
    count++
    const pending = [id]
    let root = id
    while (pending.length) {
      const key = pending.pop()
      if (key === undefined) break
      const v = vertices[key]
      if (v.component) continue
      v.component = count
      const diff = v.links.length - vertices[root].links.length
      if (diff < 0 || !diff && key < root) root = key
      for (const link of v.links) pending.push(link.to)
    }
    const edge = vertices[root].links[0].path.edge
    ensure(edge, "连通分支的管段编号缺失")
    vertices[root].root = newId(edge, "root")
  }
  const data = vertices.map(({ point, root, links, component }, i) => {
    ensure(links.length <= 4, "风管节点超过四个分支")
    const edges = links.map(({ path, to, reverse }) => {
      ensure(path.edge && path.size, "节点缺少尺寸或管段编号")
      const radius = path.radius ?? 0
      return join(ints(to), floats(reverse && radius ? -radius : radius), ints(Number(reverse)),
        floats(...path.size), ints(path.included ? 0 : 4), Buffer.alloc(14), text("默认高度"), text(path.edge))
    })
    return join(ints(1014, i, 0), u16(Number(!!root)), root ? uuidBytes(root) : Buffer.alloc(0),
      floats(...point), ints(0, links.length), ...edges, ints(root ? 11 : 0, 0, component, 0, 0),
      floats(...point, 0, 1), Buffer.alloc(20))
  })
  return { count, data: join(ints(vertices.length), ...data) }
}

export function writeSystem(template: Buffer, start: number, end: number, stop: number, lines: WindLine[]) {
  ensure(lines.length > 0 && lines.length <= 2500, "一个系统需要 1 至 2500 个图元")
  const graph = nodes(lines)
  return join(span(template, start, 56), ints(lines.length), ...lines.map(axis),
    ints(1000), Buffer.alloc(14), graph.data, span(template, end, 209),
    ints(graph.count), span(template, end + 213, stop - end - 213))
}
