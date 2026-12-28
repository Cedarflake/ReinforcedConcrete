import type { Point } from "../../contracts/model.js"
import { ensure, field, floats, guid, int, point, real, span, text, unique, uuidAt, uuidBytes, word } from "./codec.js"
import type { Patch } from "./codec.js"
import type { Graphic } from "./drawing.js"

interface Binding {
  handle: string
  path: Graphic
  spec: number
  width: number
  ends: Map<number, { source: number; target: number; offset: number }>
}

function centerlines(raw: Buffer, start: number, paths: Graphic[]) {
  const count = int(raw, start + 56)
  ensure(int(raw, start) === 2114 && count > 0 && count === paths.length && count <= 2500,
    "识别线与图上风管未逐段对应")
  const edges = new Map<string, Binding>()
  let pos = start + 60
  for (const path of paths) {
    const arc = !!path.center
    ensure(path.kind === "duct" && path.edge && !edges.has(path.edge) && path.size &&
      word(raw, pos) === (arc ? 0x3e83 : 0x3e81) && int(raw, pos + 2) === 1011, "风管识别线类型不符")
    const [handle, after] = field(raw, pos + 18)
    const [spec, width] = field(raw, after + 4)
    const style = word(raw, width + 14)
    ensure(handle && spec === path.size.join("*") && real(raw, width + 6) === path.size[0] &&
      (style === 0 || (style === 0x1ff && int(raw, width + 16) === 4)), "识别线的截面、句柄或线型不匹配")
    const geo = width + 14 + (style === 0x1ff ? 42 : 2)
    const length = arc ? 40 : 32
    ensure(span(raw, geo, length).equals(span(path.shape, path.included ? 139 : 161, length)),
      "识别线与工程图形的位置不一致")
    edges.set(path.edge, { handle, path, spec: after + 4, width: width + 6, ends: new Map() })
    pos = geo + length
  }
  ensure(int(raw, pos) === 1000, "识别线结束位置异常")
  return { edges, pos: pos + 18 }
}

function checkComponents(raw: Buffer, pos: number, components: number[], roots: Map<number, string>,
  adjacent: number[][]) {
  const found = new Set<number>()
  const visited = new Set<number>()
  for (const [index, key] of components.entries()) {
    if (visited.has(index)) continue
    ensure(!found.has(key) && roots.has(key), "连通分支和根节点登记不一致")
    found.add(key)
    const queue = [index]
    while (queue.length) {
      const next = queue.pop()
      if (next === undefined || visited.has(next)) continue
      visited.add(next)
      ensure(components[next] === key, "风管跨越了不同的连通分支")
      queue.push(...adjacent[next])
    }
  }
  ensure(found.size === roots.size && new Set(roots.values()).size === roots.size &&
    int(raw, pos + 209) === roots.size && [...found].every(n => n >= 1 && n <= roots.size),
    "通风子系统数量或根节点编号异常")
}

// 客户端重存圆弧时可能用圆心角重算端点，仅容许浮点末位差异。
function samePoint(actual: Point, expected: Point, arc: boolean) {
  return actual.every((value, i) => {
    if (value === expected[i]) return true
    const spacing = Math.max(Number.MIN_VALUE, 2 ** (Math.floor(Math.log2(Math.abs(value))) - 52))
    return arc && Math.abs(value - expected[i]) <= 8 * spacing
  })
}

function checkLinks(raw: Buffer, offset: number, edges: Map<string, Binding>) {
  const count = int(raw, offset)
  ensure(count >= 2 && count <= edges.size * 2, "通风节点数量异常")
  const coords: Point[] = [], components: number[] = [], adjacent: number[][] = []
  const roots = new Map<number, string>()
  let pos = offset + 4
  for (let i = 0; i < count; i++) {
    const flag = word(raw, pos + 12)
    ensure(int(raw, pos) === 1014 && int(raw, pos + 4) === i && flag <= 1, "通风节点编号或版本不匹配")
    const root = flag ? uuidAt(raw, pos + 14) : undefined
    pos += 14 + flag * 16
    coords.push(point(raw, pos))
    const degree = int(raw, pos + 20)
    ensure(degree > 0 && degree <= 4, "通风支路数异常")
    adjacent.push([])
    pos += 24
    for (let k = 0; k < degree; k++) {
      const target = int(raw, pos), direction = int(raw, pos + 12)
      const [level, end] = field(raw, pos + 50)
      const [id, after] = field(raw, end)
      const binding = edges.get(guid(id))
      ensure(binding && target >= 0 && target < count && target !== i && (direction === 0 || direction === 1) &&
        !binding.ends.has(direction) && level === "默认高度" && after === pos + 102, "通风管段的节点连接异常")
      const { path } = binding
      ensure(real(raw, pos + 4) === (direction ? -1 : 1) * (path.radius ?? 0) &&
        point(raw, pos + 16).join() === path.size?.join() && int(raw, pos + 32) === (path.included ? 0 : 4),
        "通风连接与图形的半径、截面或计量状态不一致")
      binding.ends.set(direction, { source: i, target, offset: pos + 16 })
      adjacent[i].push(target)
      pos = after
    }
    const component = int(raw, pos + 8)
    ensure(int(raw, pos) === (root ? 11 : 0) && component > 0 &&
      coords[i].join() === point(raw, pos + 20).join(), "通风节点定位不一致")
    if (root) {
      ensure(!roots.has(component), "通风分支登记了多个根节点")
      roots.set(component, root)
    }
    components.push(component)
    pos += 72
  }
  for (const { path, ends } of edges.values()) {
    const a = ends.get(0), b = ends.get(1)
    ensure(a && b && a.source === b.target && a.target === b.source &&
      samePoint(coords[a.source], path.from, !!path.center) && samePoint(coords[a.target], path.to, !!path.center),
      "风管两端的正反向连接与图形不符")
  }
  checkComponents(raw, pos, components, roots, adjacent)
  return pos
}

export function network(raw: Buffer, system: string, area: string, paths: Graphic[]) {
  const start = unique(raw, uuidBytes(system)) - 14
  const { edges, pos } = centerlines(raw, start, paths)
  const end = checkLinks(raw, pos, edges)
  ensure(field(raw, end + 213)[0] === area, "通风节点分区不一致")
  const bindings = new Map([...edges.values()].map(entry => [entry.path.id, entry]))

  function resize(id: string, size: Point): Patch[] {
    const entry = bindings.get(id)
    ensure(entry, "未找到该风管的双向连接")
    const updated = text(size.join("*"))
    return [
      { offset: entry.spec, length: field(raw, entry.spec)[1] - entry.spec, value: updated },
      { offset: entry.width, length: 8, value: floats(size[0]) },
      ...[...entry.ends.values()].map(({ offset }) => ({ offset, length: 16, value: floats(...size) })),
    ]
  }
  return { start, end, resize, handle: (id: string) => bindings.get(id)?.handle }
}
