import type { Point, Segment } from "../contracts/model.js"

interface BasePath {
  start: Point
  end: Point
  length: number
}
interface Straight extends BasePath { kind: "line" }
interface Arc extends BasePath {
  kind: "arc"
  center: Point
  radius: number
  angle: number
  sweep: number
}
export type Path = Straight | Arc
export interface TracedPath {
  id: string
  p: Path
}

const tau = 2 * Math.PI
const mm = (value: number) => Math.round(value * 1e6) / 1e6
const cross = (u: number[], v: number[]) => u[0] * v[1] - u[1] * v[0]
const subtract = (a: Point, b: Point): Point => [a[0] - b[0], a[1] - b[1]]
const distance = (a: Point, b: Point) => Math.hypot(...subtract(a, b))

export function geometryOf(s: Segment): Path {
  const { from: start, to: end, center, sweep } = s
  if (center === undefined && sweep === undefined) {
    const length = distance(start, end)
    if (length < 1e-6) throw new Error("直线端点重合")
    return { kind: "line", start, end, length }
  }
  if (!center || !sweep || Math.abs(sweep) >= 360) throw new Error("圆弧需要圆心和有效的有向圆心角")
  const radius = distance(start, center)
  if (radius < 1e-6) throw new Error("圆弧半径过小")
  const angle = Math.atan2(start[1] - center[1], start[0] - center[0])
  const radians = sweep * Math.PI / 180
  const tip: Point = [center[0] + radius * Math.cos(angle + radians), center[1] + radius * Math.sin(angle + radians)]
  if (distance(tip, end) > 1e-4) throw new Error("圆弧终点与圆心角不一致")
  return { kind: "arc", center, radius, angle, sweep: radians, start, end, length: radius * Math.abs(radians) }
}

function arcOverlap(a: Arc, b: Arc) {
  if (Math.abs(a.radius - b.radius) > 1e-6 || distance(a.center, b.center) > 1e-6) return false
  const start = (item: Arc) => ((item.angle + Math.min(0, item.sweep)) % tau + tau) % tau
  const left = start(a), right = left + Math.abs(a.sweep)
  for (const x of [start(b) - tau, start(b), start(b) + tau]) {
    const overlap = Math.min(right, x + Math.abs(b.sweep)) - Math.max(left, x)
    if (overlap * a.radius > 1e-6) return true
  }
  return false
}

export function assertDistinct(paths: TracedPath[]) {
  const arcs: { id: string; p: Arc }[] = []
  const geometry = new Map<string, string>()
  const segments: { id: string; p: Straight }[] = []
  for (const { id, p } of paths) {
    const ends = [p.start.map(mm), p.end.map(mm)].sort()
    const mid = p.kind === "arc" ? [p.center[0] + p.radius * Math.cos(p.angle + p.sweep / 2),
      p.center[1] + p.radius * Math.sin(p.angle + p.sweep / 2)].map(mm) : null
    const key = JSON.stringify([ends, mid])
    if (geometry.has(key)) throw new Error("发现重复的平面投影，请按不同层或系统拆批：" + geometry.get(key) + "、" + id)
    geometry.set(key, id)
    if (p.kind === "line") segments.push({ id, p })
    if (p.kind === "arc") {
      for (const prior of arcs) if (arcOverlap(prior.p, p))
        throw new Error("同圆弧段投影重叠：" + prior.id + "、" + id + "。")
      arcs.push({ id, p })
    }
  }
  for (const [index, { id, p }] of segments.entries()) {
    const d = subtract(p.end, p.start).map(v => v / p.length)
    for (let i = 0; i < index; i++) {
      const q = segments[i].p
      const a = subtract(q.start, p.start), b = subtract(q.end, p.start)
      if (Math.abs(cross(d, a)) > 1e-6 || Math.abs(cross(d, b)) > 1e-6) continue
      const x = a[0] * d[0] + a[1] * d[1], y = b[0] * d[0] + b[1] * d[1]
      if (Math.min(p.length, Math.max(x, y)) - Math.max(0, Math.min(x, y)) > 1e-6)
        throw new Error("中心线投影重叠：" + segments[i].id + "、" + id + "。请先核对分层、系统和范围。")
    }
  }
}

function part(p: Path, from: number, to: number): Path {
  const length = to - from
  if (p.kind === "line") {
    const at = (d: number): Point => [
      p.start[0] + d / p.length * (p.end[0] - p.start[0]),
      p.start[1] + d / p.length * (p.end[1] - p.start[1]),
    ]
    return { kind: "line", start: at(from), end: at(to), length }
  }
  const at = (a: number): Point => [p.center[0] + p.radius * Math.cos(a), p.center[1] + p.radius * Math.sin(a)]
  const angle = p.angle + p.sweep * from / p.length
  const sweep = p.sweep * length / p.length
  return { ...p, angle, sweep, start: at(angle), end: at(angle + sweep), length }
}

export function splitAtCuts(p: Path, cuts: Point[] = [], allowEmpty = false) {
  const merged: Point[] = []
  for (const [start, end] of [...cuts].sort((a, b) => a[0] - b[0])) {
    if (!(start >= 0 && start < end && end <= p.length + 1e-6 && start < p.length))
      throw new Error("扣除区间须在管段以内，从起点沿中心线量取")
    const last = merged.at(-1)
    if (last && start <= last[1] + 1e-6) last[1] = Math.max(last[1], Math.min(p.length, end))
    else merged.push([start, Math.min(p.length, end)])
  }
  let cursor = 0
  const kept: Path[] = []
  for (const [a, b] of merged) {
    if (a - cursor > 1e-6) kept.push(part(p, cursor, a))
    cursor = b
  }
  if (p.length - cursor > 1e-6) kept.push(part(p, cursor, p.length))
  if (!allowEmpty && !kept.length) throw new Error("全部扣除的管段请单独移除")
  return { kept, removed: merged.map(([a, b]) => part(p, a, b)) }
}
