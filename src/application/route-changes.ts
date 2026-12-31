import { checked } from "../contracts/model.js"
import type { LineKind, Point, Segment } from "../contracts/model.js"
import { projectChanges } from "../contracts/projects.js"
import type { Reference } from "../contracts/site.js"
import { revisionPreview } from "./models.js"
import { distinct, requireValue } from "./site.js"
import type { Site } from "./site.js"
import { projectId, readCalibration, routeAmounts, routeSource, sameLine, selection, translate } from "./source-routes.js"
import type { Selection } from "./source-routes.js"

interface Edit extends Selection, Reference {
  mode?: "create" | "add" | "remove" | "replace"
  testSectionMm?: Point
  details?: boolean
}

export function changeRoutes(site: Site, args: Edit, kind?: LineKind, expectedPlanId?: string) {
  const project = site.project(args)
  if (!project.model.capabilities.readLines) throw new Error("当前工程未通过原生图形关联检查")
  const source = project.source
  const origin = routeSource(site, source)
  const drawing = origin.kind === "drawing" ? site.open({ source: origin.id }, "drawing") : undefined
  const mode = args.mode ?? "create"
  if (mode !== "create" && !(args.floors || args.ids || args.handles))
    throw new Error("请明确选择要改动的 floors、ids 或 handles")
  if (args.testSectionMm && (kind !== "duct" || mode !== "replace")) throw new Error("试改截面仅适用于风管替换")
  if (mode === "create" && project.model.lines.some(line => !kind || line.kind === kind))
    throw new Error("工程已有同类管线，请按范围增加或替换")
  const chosen = selection(site, source, args, kind)
  if (!chosen.length) throw new Error("未选到已登记的管线，请核对图号、楼层或编号")
  const current = new Map(project.model.lines.map(s => [s.id, s]))
  const planned = chosen.flatMap(route => route.segments.map(line => {
    const id = projectId(project, line.id)
    const target = translate(line, source, 1)
    const existing = current.get(id)
    if (mode === "create" || mode === "add") {
      if (existing) throw new Error("管线已存在 " + line.id)
    } else {
      if (!existing || !sameLine(existing, { ...target, size: existing.size }))
        throw new Error("原管段的位置、类别或楼层属性与登记值不符 " + line.id)
      if (args.testSectionMm) target.size = args.testSectionMm
    }
    return { id, target, route: route.id }
  }))
  distinct(planned, s => s.id, "工程管段")
  const byId = new Map(planned.map(s => [s.id, s]))
  const amounts = routeAmounts(args.testSectionMm ? chosen.map(route => ({ ...route,
    segments: route.segments.map(s => ({ ...s, size: args.testSectionMm })) })) : chosen)
  const replace = planned.map(({ id, target }): Segment => ({ ...target, id }))
  const resizeOnly = mode === "replace" && kind === "duct" && planned.every(({ id, target }) =>
    current.get(id)?.resizableTo?.some(size => size.join() === target.size?.join()))
  const edits = checked(projectChanges, mode === "remove" ? { remove: [...byId.keys()] } :
    resizeOnly ? { resizeDucts: replace.map(s => ({ id: s.id, size: s.size })) } :
      mode === "replace" ? { replace } : { add: planned.map(s => s.target) })
  const calibration = !resizeOnly && project.adapter.id === "iaz"
    ? readCalibration(site, source, chosen) : undefined
  const data = project.adapter.revise(project.data, edits, calibration)
  const result = revisionPreview(site, project, data, { mode, edits, drawing: drawing?.sha256,
    routes: chosen.map(r => r.id), source: source.id })
  const next = new Map(result.after.lines.map(s => [s.id, s]))
  for (const [id, record] of byId) {
    const item = next.get(id)
    if (mode === "remove") {
      if (item) throw new Error("目标管段未移除")
    } else if (!item || !sameLine(item, record.target) || !item.includeInSummary)
      throw new Error("副本回读位置、规格或计量状态不符 " + record.target.id)
  }
  const points = new Set(project.model.rows.filter(r => r.position).map(r => r.rowId))
  for (const item of result.diff.items) {
    if (item.type === "row" ? points.has(item.id) : !byId.has(item.id)) throw new Error("未选管段或设备点受到了影响")
  }
  const selectedChanges = result.diff.items.filter(r => r.type === "line")
  const resultRows = result.after.rows
  const floors = [...new Set(chosen.map(r => r.floor))].map(floor => {
    const ids = new Set(chosen.filter(r => r.floor === floor).flatMap(r => r.segments.map(s => projectId(project, s.id))))
    const relevant = selectedChanges.filter(c => ids.has(c.id))
    return { floor, selected: ids.size, changed: relevant.length, before: [...ids].filter(id => current.has(id)).length,
      after: [...ids].filter(id => next.has(id)).length }
  })
  if (expectedPlanId && drawing) site.confirm(drawing)
  const saved = expectedPlanId ? result.apply(expectedPlanId) : undefined
  const totals = { points: resultRows.filter(row => row.position).length,
    ducts: result.after.lines.filter(s => s.kind === "duct").length,
    pipes: result.after.lines.filter(s => s.kind === "pipe").length }
  const adjustments = result.diff.items.filter(r => r.type === "row")
  return { ...result.meta, mode, floors, totals, basis: { groups: amounts.groups, totals: amounts.totals },
    changes: adjustments, changedSegments: selectedChanges.length,
    segments: args.details ? planned : undefined, saved, revision: saved?.revision }
}

export function selectProject(site: Site, args: Reference & Selection, kind: LineKind) {
  const doc = site.project(args)
  if (!doc.model.capabilities.readLines) throw new Error("工程未能读取完整的管线关联")
  const chosen = selection(site, doc.source, args, kind)
  const index = distinct(chosen.flatMap(r => r.segments.map(segment => ({
    route: r, id: projectId(doc, segment.id), expected: translate(segment, doc.source, 1),
  }))), item => item.id, "关联编号")
  const rowById = new Map(doc.model.rows.map(r => [r.rowId, r]))
  const restricted = !!(args.ids || args.sheet || args.category || args.handle || args.handles || args.floors || args.preset)
  const lines = doc.model.lines.filter(s => s.kind === kind).flatMap(s => {
    const matched = index.get(s.id)
    if (restricted && !matched && !(args.sheet === s.sheet && !args.ids && !args.category && !args.handle &&
      !args.handles && !args.floors && !args.preset)) return []
    const row = requireValue(rowById.get(s.rowId), "缺少管段的工程行")
    if (args.rowNumber && args.rowNumber !== row.rowNumber) return []
    return [{ ...s, rowNumber: row.rowNumber, expression: row.expression, quantity: row.quantity,
      floor: matched?.route.floor, sheetId: matched?.route.sheet, route: matched?.route.id, handle: matched?.route.handle,
      sourcePaths: matched?.route.sourcePaths, matchesSource: matched ? sameLine(s, matched.expected) : null }]
  })
  const found = new Set(lines.map(s => s.id))
  return { doc, lines, missing: args.rowNumber ? undefined : [...index.keys()].filter(id => !found.has(id)) }
}
