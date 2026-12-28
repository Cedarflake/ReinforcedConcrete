import { checked } from "../contracts/model.js"
import type { LineKind, Point, Segment } from "../contracts/model.js"
import type { Calibration, ProjectLine, ProjectSnapshot } from "../contracts/ports.js"
import { calibration } from "../contracts/site.js"
import type { Route, Source } from "../contracts/site.js"
import { expressionKey } from "../domain/expressions.js"
import { geometryOf, splitAtCuts } from "../domain/geometry.js"
import type { Shape } from "../domain/measurement.js"
import { canonical } from "../domain/revisions.js"
import { normalize, takeoff } from "../domain/takeoff.js"
import { distinct, parseJson, requireValue } from "./site.js"
import type { OpenProject, Site } from "./site.js"

export interface Selection {
  sheet?: string
  ids?: string[]
  category?: string
  floors?: string[]
  preset?: string
  handles?: string[]
  handle?: string
  rowNumber?: number
}
export function routeSource(site: Site, source: Source) {
  return source.kind === "project" && source.drawing ? site.get(source.drawing, "drawing") : source
}
export function routes(site: Site, source: Source, kind?: LineKind) {
  const registered = source.routes.length ? source : routeSource(site, source)
  const all = registered.routes
  for (const route of all) {
    if (!route.segments.every(s => s.kind === route.segments[0].kind)) throw new Error("请按管线类型拆分位置号")
  }
  distinct(all.flatMap(r => r.segments), s => s.id, "管段编号")
  return all.filter(r => !kind || r.segments[0].kind === kind)
}

export function selection(site: Site, source: Source, args: Selection, kind?: LineKind) {
  const all = routes(site, source, kind)
  const presets = source.presets ?? routeSource(site, source).presets
  const preset = args.preset ? requireValue(presets?.[args.preset], "管线预设未登记") : undefined
  const handles = args.handle ? [args.handle] : args.handles
  const result = all.filter(route => (!args.sheet || args.sheet === route.sheet) &&
    (!args.category || args.category === route.category) && (!args.ids || args.ids.includes(route.id)) &&
    (!preset || preset.includes(route.id)) && (!handles || route.handle && handles.includes(route.handle)) &&
    (!args.floors || args.floors.includes(route.floor)))
  function check(requested: string[] | undefined, found: (string | undefined)[], label: string) {
    if (requested && (new Set(requested).size !== requested.length || requested.some(k => !found.includes(k))))
      throw new Error(label + "重复或不在所选范围")
  }
  check(args.ids, result.map(r => r.id), "位置号")
  check(args.floors, result.map(r => r.floor), "楼层")
  check(handles, result.map(r => r.handle), "中心线句柄")
  check(preset, all.map(r => r.id), "预设位置号")
  return result
}

export function routeAmounts(group: Route[]) {
  const all = group.flatMap(r => r.segments)
  const { totals, groups, lines } = takeoff({ title: "管线", segments: all })
  const ids = new Map(lines.map(row => [row.id, row]))
  const items = group.map(({ segments, ...route }) => {
    const rows = segments.map(s => requireValue(ids.get(s.id), "管段编号未找到"))
    const sum = (value: (line: typeof rows[number]) => number) => normalize(rows.reduce((n, row) => n + value(row), 0))
    return { ...route, lengthM: sum(row => row.netMm * row.repeat / 1000), storedM: sum(row => row.storedM * row.repeat),
      segments: rows }
  })
  return { items, totals, groups, segments: lines.length }
}

function offset(source: Source): Point {
  if (source.kind === "drawing" || !source.drawing) return [0, 0]
  return requireValue(source.offset, "请先登记工程相对底图的毫米平移量")
}

export function translate(s: Segment, source: Source, sign: number, factor = 1): Segment {
  const delta = offset(source)
  const move = (p: Point): Point => [(p[0] + sign * delta[0]) / factor, (p[1] + sign * delta[1]) / factor]
  return { ...s, from: move(s.from), to: move(s.to), center: s.center && move(s.center),
    cuts: s.cuts?.map(([a, b]): Point => [a / factor, b / factor]) }
}

export function projectId(project: OpenProject, id: string) {
  if (!project.adapter.lineId) return id
  const tables = project.model.tables.filter(t => t.title !== "零星项目")
  if (tables.length !== 1) throw new Error("无法唯一确定管线图纸表")
  return project.adapter.lineId(tables[0].id, id)
}

export function overlayLines(segments: Segment[], source: Source, scale: number, saved: boolean) {
  const shapes: Shape[] = []
  const ids = new Map<string, number>()
  for (const s of segments) {
    const local = translate(s, source, saved ? -1 : 0, scale)
    const path = geometryOf(local)
    const { kept, removed } = splitAtCuts(path, local.cuts)
    const specification = s.size?.join("×") ?? "DN" + s.diameter
    if (!ids.has(specification)) ids.set(specification, ids.size)
    const index = requireValue(ids.get(specification), "管线规格未找到")
    for (const p of kept) shapes.push({ ...p, id: s.id, index, removed: false, specification })
    for (const p of removed) shapes.push({ ...p, id: s.id, index, removed: true, specification })
  }
  return shapes
}

function lineKey(s: Segment) {
  const point = (p?: Point) => p?.map(n => Math.round(n * 1e5))
  return JSON.stringify([s.kind, s.sheet, s.group, s.diameter, s.size, s.repeat ?? 1,
    point(s.from), point(s.to), point(s.center), s.sweep, s.cuts ?? []])
}
export function sameLine(actual: ProjectLine, s: Segment) {
  return lineKey(actual) === lineKey(s)
}

export function checkNative(site: Site, doc: OpenProject) {
  const links = site.profile.nativeCopies.filter(item => item.source === doc.source.id && item.revision === doc.revision)
  if (links.length !== 1) throw new Error("当前版本没有唯一的原生重存件")
  const asset = links[0]
  const data = site.ports.read(asset, doc.adapter.maxBytes)
  const second = doc.adapter.read(data)
  if (!doc.model.capabilities.readLines || !second.capabilities.readLines) throw new Error("原生图形关联未完整读取")
  const compare = (model: ProjectSnapshot) => {
    const rowKeys = model.rows.map(row => JSON.stringify(canonical({ ...row, expression: expressionKey(row.expression),
      rowNumber: undefined, editable: undefined }))).sort()
    const lines = model.lines.map(l => JSON.stringify([l.id, l.rowId, lineKey(l), l.storedM, l.includeInSummary])).sort()
    return { rowKeys, lines }
  }
  const a = compare(doc.model), b = compare(second)
  const rowsMatch = JSON.stringify(a.rowKeys) === JSON.stringify(b.rowKeys)
  const linesMatch = JSON.stringify(a.lines) === JSON.stringify(b.lines)
  return { sha256: site.digest(data), rows: second.rows.length, lines: second.lines.length,
    rowsMatch, linesMatch, verified: rowsMatch && linesMatch }
}

export function readCalibration(site: Site, source: Source, chosen: Route[]): Calibration | undefined {
  if (!source.calibration) return
  const bytes = site.ports.read({ file: source.calibration }, 1024 * 1024)
  const spec = checked(calibration, parseJson(bytes))
  const handles = new Map<string, string>()
  for (const r of chosen) if (r.handle) for (const s of r.segments) handles.set(s.id, r.handle)
  distinct(spec.clips, clip => clip.area, "分区")
  distinct(spec.clips, clip => clip.stream, "图层数据流")
  return { clips: spec.clips, handles, baseline: site.ports.read(spec.baseline, 128 * 1024 * 1024),
    template: site.ports.read(spec.template, 128 * 1024 * 1024) }
}
