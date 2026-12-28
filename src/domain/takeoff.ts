import { assertDistinct, geometryOf, splitAtCuts } from "./geometry.js"
import type { LineKind, Model, ReportRow, Segment } from "../contracts/model.js"
import type { TracedPath } from "./geometry.js"

interface Bucket extends Pick<ReportRow, "sheet" | "spec" | "kind" | "unit"> {
  repeat: number
  count: number
  units: number
  raw: number
}
interface Total {
  unit: string
  segments: number
  repeated: number
  quantity: number
  geometry: number
}

export const keyOf = (row: Pick<ReportRow, "sheet" | "kind" | "spec">) => JSON.stringify([row.sheet, row.kind, row.spec])
export const normalize = (value: number) => Number(value.toFixed(8))

function parameters(line: Segment): { spec: string; unit: "m" | "m²"; factor: number } {
  if (line.kind === "pipe" && line.diameter && !line.size)
    return { spec: "DN" + line.diameter, unit: "m", factor: 1000 }
  if (line.kind === "duct" && line.size && !line.diameter)
    return { spec: line.size.join("×"), unit: "m²", factor: 2 * (line.size[0] + line.size[1]) }
  throw new Error("圆管请给公称直径 diameter，矩形风管请给宽高 size")
}

function measure(line: Segment) {
  const p = geometryOf(line)
  const { kept, removed } = splitAtCuts(p, line.cuts)
  const { spec, unit, factor } = parameters(line)
  // 每个净段独立取至厘米。毫米浮点数先保留六位，消除旋转端点的表示误差。
  const pieces = kept.map(k => Math.round(Math.round(k.length * 1e6) / 1e7))
  if (pieces.some(n => n <= 0)) throw new Error("净段取至厘米后为零，请核对扣长位置")
  const length = kept.reduce((n, k) => n + k.length, 0)
  const cm = pieces.reduce((a, b) => a + b, 0)
  const units = cm * factor
  if (!Number.isSafeInteger(units)) throw new Error("单段超出计算精度，请按区域分开处理")
  const entry = {
    ...line, spec, unit, repeat: line.repeat ?? 1, grossMm: normalize(p.length),
    deductedMm: normalize(p.length - length), netMm: normalize(length), storedM: cm / 100,
    single: units / 100000, piecesM: pieces.map(n => n / 100),
  }
  return { entry, units, geometry: length * factor / 1e6, kept, removed }
}

export function takeoff(model: Model) {
  const seen = new Set<string>(), planes = new Map<string, TracedPath[]>()
  const rows = new Map<string, Bucket>(), levels = new Map<string, number>()
  const lines: ReturnType<typeof measure>["entry"][] = []
  let pieces = 0
  for (const line of model.segments) {
    if (seen.has(line.id)) throw new Error("管段编号重复 " + line.id)
    seen.add(line.id)
    const { entry, units, geometry, kept } = measure(line)
    const { sheet, kind, spec, unit, repeat } = entry
    if (levels.has(sheet) && levels.get(sheet) !== repeat) throw new Error("同张图的楼层倍数不一致")
    levels.set(sheet, repeat)
    const plane = JSON.stringify([sheet, kind])
    const paths = planes.get(plane) ?? []
    planes.set(plane, paths)
    pieces += kept.length
    if (pieces > 2500) throw new Error("扣除后净段过多，请分批处理")
    paths.push(...kept.map(p => ({ id: line.id, p })))
    const key = keyOf(entry)
    const row = rows.get(key) ?? { sheet, kind, spec, unit, repeat, count: 0, units: 0, raw: 0 }
    row.count++
    row.units += units
    row.raw += geometry * repeat
    if (!Number.isSafeInteger(row.units * repeat)) throw new Error("分组合计超出计算精度")
    rows.set(key, row)
    lines.push(entry)
  }
  for (const segments of planes.values()) assertDistinct(segments)
  const groups = [...rows.values()].map(({ units, raw, ...row }) => ({
    ...row,
    geometry: normalize(raw),
    singleUnrounded: units / 100000,
    single: Math.round(units / 1000) / 100,
    quantity: Math.round(units * row.repeat / 1000) / 100,
  }))
  const totals: Partial<Record<LineKind, Total>> = {}
  for (const row of groups) {
    const t = totals[row.kind] ?? { unit: row.unit, segments: 0, repeated: 0, quantity: 0, geometry: 0 }
    t.segments += row.count
    t.repeated += row.count * row.repeat
    t.quantity = Math.round((t.quantity + row.quantity) * 100) / 100
    t.geometry = normalize(t.geometry + row.geometry)
    totals[row.kind] = t
  }
  return { title: model.title, segments: lines.length, lines, groups, totals }
}

export type Takeoff = ReturnType<typeof takeoff>
export type MeasuredLine = Takeoff["lines"][number]
