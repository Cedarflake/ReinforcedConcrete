import type { Point } from "../contracts/model.js"
import type { ProjectLine } from "../contracts/ports.js"
import type { Entity, Route, Run, Source } from "../contracts/site.js"
import { pathsOf } from "./drawing.js"
import { geometryOf, splitAtCuts } from "./geometry.js"
import type { Path } from "./geometry.js"
import { measurePaths } from "./measurement.js"

export function binding(route: Route, drawing: Source) {
  const { handle, runPreset, sheet } = route
  if (!handle || route.segments[0].kind !== "duct") return
  const candidates = drawing.runs.flatMap(group => {
    if (runPreset && group.preset !== runPreset || group.sheet && group.sheet !== sheet) return []
    return group.runs.filter(r => r.segments.includes(handle)).map(r => {
      const run: Run = { ...r, segments: [handle], cuts: r.cuts?.filter(c => c.target === handle) }
      return { preset: group.preset, run }
    })
  })
  if (candidates.length > 1) throw new Error("中心线对应多个核量预设，请在位置号中指定 runPreset " + route.id)
  if (runPreset && !candidates.length) throw new Error("指定的核量预设缺少该中心线 " + route.id)
  return candidates[0]
}

function matches(a: Path, b: Path, scale: number) {
  const near = (x: Point, y: Point) => Math.hypot(x[0] - y[0], x[1] - y[1]) * scale <= 0.001
  if (a.kind !== b.kind || Math.abs(a.length - b.length) * scale > 0.001) return false
  const forward = near(a.start, b.start) && near(a.end, b.end)
  const reverse = near(a.start, b.end) && near(a.end, b.start)
  if (a.kind === "arc" && b.kind === "arc") {
    const deviation = Math.abs(a.sweep - (forward ? b.sweep : -b.sweep)) * a.radius
    return (forward || reverse) && near(a.center, b.center) && deviation * scale <= 0.001
  }
  return forward || reverse
}

export function drawingEvidence(route: Route, link: ReturnType<typeof binding>) {
  const run = link?.run
  return [...new Set([
    ...route.sourcePaths ?? [], ...Object.values(route.pipeEvidence ?? {}), ...route.centerlines ?? [], ...run?.segments ?? [],
    ...run?.labels ?? [], ...run?.cuts?.flatMap(cut => cut.boundaries) ?? [],
  ])]
}

function onLine(at: Point, path: Path, scale: number) {
  if (path.kind !== "line") return false
  const dx = (path.end[0] - path.start[0]) / path.length
  const dy = (path.end[1] - path.start[1]) / path.length
  const x = at[0] - path.start[0], y = at[1] - path.start[1]
  const along = x * dx + y * dy
  return Math.abs(x * dy - y * dx) * scale <= 0.001 && along * scale >= -0.001 && (along - path.length) * scale <= 0.001
}

function checkPipe(route: Route, segment: ProjectLine, entities: Map<string, Entity>, scale: number, net: Path[]) {
  const data = route.pipeEvidence
  function edges(id: string | undefined) {
    const item = id && entities.get(id)
    return item ? pathsOf(item) : []
  }
  const near = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]) * scale <= 0.001
  const joint = edges(data?.junction)
  const outlet = edges(data?.outlet)
  const leader = edges(data?.leader)
  const start = route.segments[0].from
  const first: Point = [start[0] / scale, start[1] / scale]
  const outletMatches = data?.outlet ? outlet.some(p => near(p.end, first) || near(p.start, first)) : null
  const label = data?.label && entities.get(data.label)?.text
  const diameters = label?.toUpperCase().replaceAll(/\s/g, "").match(/DN\d+/g) ?? []
  const sectionMatches = data?.label ? diameters.length === 1 && diameters[0] === "DN" + segment.diameter : null
  const leaderMatches = data?.leader ? leader.length > 0 && net.some(path => onLine(leader[0].start, path, scale)) : null
  const touches = (p: Point) => joint.some(line => onLine(p, line, scale))
  const junctionMatches = data?.junction ? net.some(p => touches(p.start) || touches(p.end)) : null
  const split = (part: Path, basis: Path) => !!data?.junction && part.kind === "line" && basis.kind === "line" &&
    [part.start, part.end].every(p => onLine(p, basis, scale) && (near(p, basis.start) || near(p, basis.end) ||
      joint.some(j => near(p, j.start) || near(p, j.end))))
  return { split, outletMatches, junctionMatches, leaderMatches, sectionMatches }
}

export function compareDrawing(segment: ProjectLine, route: Route, link: ReturnType<typeof binding>,
  entities: Map<string, Entity>, scale: number) {
  const net = splitAtCuts(geometryOf(segment), segment.cuts).kept
  const measurement = link && measurePaths([link.run], entities, scale, true)
  const result = measurement?.runs[0]
  const part = result?.segments[0]
  const source = measurement ? measurement.shapes.filter(p => !p.removed) :
    (route.centerlines ?? (segment.kind === "duct" && route.handle ? [route.handle] : route.sourcePaths) ?? [])
      .flatMap(id => {
        const item = entities.get(id)
        return item ? pathsOf(item) : []
      })
  const pipe = segment.kind === "pipe" ? checkPipe(route, segment, entities, scale, net) : undefined
  const geometryMatches = source.length ? net.length > 0 &&
    net.every(path => source.some(ref => matches(path, ref, scale) || pipe?.split(path, ref))) : null
  const sectionMatches = result?.specification ? result.specification === segment.size?.join("×") : pipe?.sectionMatches ?? null
  return { id: segment.id, preset: link?.preset, run: link?.run.id, geometryMatches, sectionMatches,
    outletMatches: pipe?.outletMatches, junctionMatches: pipe?.junctionMatches, leaderMatches: pipe?.leaderMatches,
    specification: result?.specification, labels: result?.section?.evidence,
    grossMm: part?.grossMm, deductedMm: part?.removedMm, netMm: part?.netMm, boundaries: part?.boundaries,
    removed: part?.removed }
}
