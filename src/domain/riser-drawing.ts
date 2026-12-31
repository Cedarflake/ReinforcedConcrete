import type { Point } from "../contracts/model.js"
import type { Entity, Riser } from "../contracts/site.js"
import type { riserQuantities } from "./risers.js"

export function riserPaths(r: Riser) {
  return [...new Set([
    ...r.paths ?? [],
    ...r.levels.flatMap(l => [l.elevationText, l.floorLine]),
    ...(r.trace?.lines ?? []).flatMap(line => [line.path, line.diameterText]),
    ...(r.changes ?? []).flatMap(({ evidence: e }) =>
      e ? [e.after, e.dimensionText, e.lowerGuide, e.upperGuide, e.dimensionLine, e.branch] : []),
  ].filter((id): id is string => typeof id === "string"))]
}

const tolerance = 0.001
const close = (a: number, b: number) => Math.abs(a - b) <= tolerance
const same = (p: Point, q: Point) => close(p[0], q[0]) && close(p[1], q[1])

export function checkRiserDrawing(r: Riser, entities: Map<string, Entity>, changes: ReturnType<typeof riserQuantities>["changes"]) {
  function entity(id: string) {
    const value = entities.get(id)
    if (!value) throw new Error("立管缺少图纸依据 " + id)
    return value
  }
  function label(id: string, pattern: RegExp) {
    const item = entity(id)
    const text = item.text?.trim()
    if (!text || item.block || !pattern.test(text)) throw new Error("立管标注未识别 " + id)
    return text
  }
  function line(id: string, vertical: boolean) {
    const item = entity(id)
    const points = item.points ?? (item.end ? [item.at, item.end] : [])
    if (points.length !== 2 || item.closed || item.sweep || item.block || item.center)
      throw new Error("立管核对只支持直线或两点直多段线 " + id)
    const axis = vertical ? 1 : 0
    const [a, b] = points[0][axis] < points[1][axis] ? points : [points[1], points[0]]
    if (!close(a[1 - axis], b[1 - axis]) || close(a[axis], b[axis])) throw new Error("图线方向不符 " + id)
    return { a, b }
  }
  function crosses(path: string, p: Point) {
    const { a, b } = line(path, false)
    if (!close(a[1], p[1]) || p[0] < a[0] - tolerance || p[0] > b[0] + tolerance)
      throw new Error("尺寸界线或楼面未通过对应节点 " + path)
  }
  for (const l of r.levels) {
    if (l.elevationText) {
      const raw = label(l.elevationText, /^[+±-]?\d+(?:\.\d+)?$/)
      if (raw.startsWith("±") && Number(raw.slice(1)) !== 0 ||
        Math.abs(Number(raw.replace("±", "")) * 1000 - l.elevationMm) > 1e-6)
        throw new Error("原图楼层标高不符 " + l.elevationText)
    }
  }
  if (!r.trace) {
    if (changes.some(c => c.evidence) || r.levels.some(l => l.floorLine)) throw new Error("请为变径或楼面依据登记立管中心线 " + r.id)
    return
  }
  const chain = r.trace.lines.map(s => ({ ...s, ...line(s.path, true) }))
  const first = chain[0].a, last = chain[chain.length - 1].b
  const levels = [...r.levels].sort((a, b) => a.floor - b.floor)
  const floors = new Map<number, Point>()
  let previous = -Infinity
  for (const l of levels) {
    if (!l.floorLine) continue
    const y = line(l.floorLine, false).a[1]
    const p: Point = [first[0], y]
    crosses(l.floorLine, p)
    if (y <= previous || y < first[1] - tolerance || y > last[1] + tolerance)
      throw new Error("楼面顺序或竖管覆盖范围不符 " + l.floorLine)
    floors.set(l.floor, p)
    previous = y
  }
  const segments = []
  let size = r.diameter, next = 0, hasLabel = false
  for (const [i, s] of chain.entries()) {
    if (entity(s.path).layer !== r.trace.layer || !close(s.a[0], first[0]) || !close(s.b[0], first[0]) ||
      i > 0 && !same(chain[i - 1].b, s.a)) throw new Error("立管图层错误、断开或不在同一轴线 " + s.path)
    if (s.anchor && !s.diameterText) throw new Error("登记标注位置时须指定管径文字 " + s.path)
    if (s.diameterText) {
      const mark = entity(s.diameterText)
      const dn = label(s.diameterText, /^DN\s*\d+$/i)
      if (s.anchor && !same(mark.at, s.anchor)) throw new Error("管径文字位置已变化 " + s.diameterText)
      if (r.trace.labelAxis) {
        const target = r.trace.labelAxis === "vertical" ? Math.PI / 2 : 0
        if (mark.rotation === undefined || Math.abs(Math.sin(mark.rotation - target)) > 1e-6)
          throw new Error("管径文字方向与登记不符 " + s.diameterText)
      }
      if (Number(dn.replace(/^DN\s*/i, "")) !== size || mark.layer !== r.trace.layer ||
        mark.at[1] < s.a[1] - tolerance || mark.at[1] > s.b[1] + tolerance)
        throw new Error("管径标注与所选竖向区段不符 " + s.diameterText)
      hasLabel = true
    }
    segments.push({ path: s.path, diameter: size, diameterText: s.diameterText })
    const change = changes[next]
    const e = change?.evidence
    if (!e || e.after !== s.path) continue
    const floor = floors.get(change.floor)
    const upper = floors.get(levels[levels.findIndex(l => l.floor === change.floor) + 1].floor)
    if (!hasLabel || !chain[i + 1] || !floor || !upper || change.offsetMm <= 0 ||
      s.b[1] <= floor[1] || s.b[1] >= upper[1]) throw new Error("变径位置缺少上下楼面或管径依据 " + s.path)
    const dimension = line(e.dimensionLine, true)
    crosses(e.lowerGuide, floor)
    crosses(e.lowerGuide, dimension.a)
    crosses(e.upperGuide, s.b)
    crosses(e.upperGuide, dimension.b)
    if (Number(label(e.dimensionText, /^\d+(?:\.\d+)?$/)) !== change.offsetMm)
      throw new Error("变径偏移与原图尺寸文字不符 " + e.dimensionText)
    if (e.dimensionAnchor && !same(entity(e.dimensionText).at, e.dimensionAnchor))
      throw new Error("变径尺寸文字位置已变化 " + e.dimensionText)
    if (e.branch) {
      const branch = line(e.branch, false)
      if (entity(e.branch).layer !== r.trace.layer || !same(s.b, branch.a) && !same(s.b, branch.b))
        throw new Error("变径支管未接至共同节点 " + e.branch)
    }
    size = change.diameter
    hasLabel = false
    next++
  }
  if (next !== changes.length || !hasLabel) throw new Error("立管缺少管径文字或变径节点与图元顺序不符 " + r.id)
  return { lines: chain.length, transitions: next, floors: floors.size, axis: first[0], segments }
}
