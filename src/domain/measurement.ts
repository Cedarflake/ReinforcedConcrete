import type { Point } from "../contracts/model.js"
import type { Entity, Run } from "../contracts/site.js"
import { pathsOf } from "./drawing.js"
import { assertDistinct, splitAtCuts } from "./geometry.js"
import type { Path, TracedPath } from "./geometry.js"

export type Shape = Path & { id: string; index: number; removed: boolean; specification?: string }
interface Section {
  width: number
  height: number
  perimeterM: number
  evidence: string[]
}
interface Group { specification?: string; lengthM: number; areaM2: number | null; runs: number }

function intersection(line: Path, border: Entity) {
  const walls = pathsOf(border)
  const wall = walls[0]
  if (line.kind !== "line" || walls.length !== 1 || wall.kind !== "line") throw new Error("请用两条直线给直管段扣长")
  const diff = (p: Point, q: Point): Point => [p[0] - q[0], p[1] - q[1]]
  const cross = (p: Point, q: Point) => p[0] * q[1] - p[1] * q[0]
  const a = diff(line.end, line.start), b = diff(wall.end, wall.start), c = diff(wall.start, line.start)
  const den = cross(a, b)
  if (Math.abs(den) <= 1e-10 * line.length * wall.length) throw new Error("扣长边界与中心线平行")
  const t = cross(c, a) / den
  if (t < -1e-9 || t > 1 + 1e-9) throw new Error("扣长边界未穿过中心线")
  return Math.min(line.length, Math.max(0, cross(c, b) / den * line.length))
}

function dimensions(run: Run, get: (id: string) => Entity): Section | undefined {
  const readings = (run.labels ?? []).map(id => {
    const { text, kind } = get(id)
    const match = text?.trim().match(/^(\d+(?:\.\d+)?)\s*[xX×*]\s*(\d+(?:\.\d+)?)\s*(?:mm)?$/i)
    if (!match || !["Text", "MText", "Attribute"].includes(kind)) throw new Error("请核对截面文字 " + id)
    return { id, width: Number(match[1]), height: Number(match[2]) }
  })
  if (run.sectionMm) readings.push({ id: "指定截面", width: run.sectionMm[0], height: run.sectionMm[1] })
  if (!readings.length) return
  const { width, height } = readings[0]
  if (!(width > 0 && height > 0 && width <= 50000 && height <= 50000) ||
    readings.some(row => row.width !== width || row.height !== height)) throw new Error(run.id + " 截面尺寸冲突或无效")
  return { width, height, perimeterM: 2 * (width + height) / 1000, evidence: readings.map(r => r.id) }
}

export function measurePaths(pieces: Run[], entities: Map<string, Entity>, scale: number, details?: boolean) {
  const ids = new Set<string>(), seen = new Set<string>()
  const shapes: Shape[] = [], paths: TracedPath[] = []
  const bySize = new Map<string, Group>()
  function get(id: string) {
    const item = entities.get(id)
    if (!item) throw new Error("图上找不到 " + id)
    return item
  }
  const runs = pieces.map((run, index) => {
    if (ids.has(run.id)) throw new Error("管段名重复")
    ids.add(run.id)
    const section = dimensions(run, get)
    const specification = section && section.width + "×" + section.height
    if (run.cuts?.some(c => !run.segments.includes(c.target))) throw new Error("扣长对象不在本段")
    const segments = run.segments.map(id => {
      if (seen.has(id)) throw new Error("重复计量中心线 " + id)
      seen.add(id)
      const item = get(id)
      const parts = pathsOf(item)
      if (!parts.length || parts.length + paths.length > 2500) throw new Error("请选择完整直线、圆弧或多段线，每批最多 2500 段")
      for (const p of parts) paths.push({ id, p })
      const boundaries = run.cuts?.filter(c => c.target === id).map(c => c.boundaries) ?? []
      if (boundaries.length && parts.length !== 1) throw new Error("请先将扣长管段拆为单一直线")
      const distances = boundaries.map(([a, b]): Point => {
        const x = intersection(parts[0], get(a)), y = intersection(parts[0], get(b))
        return [Math.min(x, y), Math.max(x, y)]
      })
      const trimmed = distances.length ? splitAtCuts(parts[0], distances, true) : { kept: parts, removed: [] }
      const sum = (list: Path[]) => list.reduce((n, item) => n + item.length, 0) * scale
      const grossMm = sum(parts), netMm = sum(trimmed.kept), removedMm = sum(trimmed.removed)
      if (Math.abs(grossMm - netMm - removedMm) > Math.max(1e-6, grossMm * 1e-12)) throw new Error("净长与扣长复算不符")
      for (const p of trimmed.kept) shapes.push({ ...p, id, index, specification, removed: false })
      for (const p of trimmed.removed) shapes.push({ ...p, id, index, specification, removed: true })
      return { id, layer: item.layer, kind: item.kind, grossMm, netMm, removedMm, boundaries, ...(details ? trimmed : {}) }
    })
    const lengthM = segments.reduce((s, p) => s + p.netMm, 0) / 1000
    const deductionM = segments.reduce((s, p) => s + p.removedMm, 0) / 1000
    const grossM = segments.reduce((s, p) => s + p.grossMm, 0) / 1000
    const areaM2 = section ? lengthM * section.perimeterM : null
    const current = bySize.get(specification ?? "") ?? { specification, areaM2: section ? 0 : null, lengthM: 0, runs: 0 }
    current.lengthM += lengthM
    current.runs++
    if (current.areaM2 !== null && areaM2 !== null) current.areaM2 += areaM2
    bySize.set(specification ?? "", current)
    return { id: run.id, section, specification, lengthM, deductionM, grossM, areaM2, segments }
  })
  assertDistinct(paths)
  const totals = { runs: runs.length, segments: seen.size,
    grossM: runs.reduce((s, p) => s + p.grossM, 0), lengthM: runs.reduce((s, p) => s + p.lengthM, 0),
    deductionM: runs.reduce((s, p) => s + p.deductionM, 0),
    areaM2: runs.every(r => r.section) ? runs.reduce((s, r) => s + (r.areaM2 ?? 0), 0) : null }
  return { runs, groups: [...bySize.values()], totals, shapes }
}
