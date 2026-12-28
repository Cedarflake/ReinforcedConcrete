import { z } from "zod"

import { integer, section } from "../contracts/model.js"
import type { LineKind } from "../contracts/model.js"
import { fingerprint, operation, page } from "../contracts/operations.js"
import { dimensions, handle, key, listOfIds, reference } from "../contracts/site.js"
import type { Entity, Reference } from "../contracts/site.js"
import { binding, compareDrawing, drawingEvidence } from "../domain/trace.js"
import { publicSource, selected } from "./drawing-data.js"
import { paginate } from "./pagination.js"
import { preview } from "./preview.js"
import { changeRoutes, selectProject } from "./route-changes.js"
import { requireValue } from "./site.js"
import type { Site } from "./site.js"
import { checkNative, overlayLines, routeAmounts, routeSource, routes, selection, translate } from "./source-routes.js"
import type { Selection } from "./source-routes.js"

const pipeFilter = { sheet: key.optional(), ids: listOfIds.optional(), category: key.optional() }
const ductFilter = { sheet: key.optional(), handle: handle.optional(), rowNumber: integer(1, 100000).optional() }
const mode = z.enum(["create", "add", "remove"]).optional()
const details = z.boolean().optional()
const pipeEdit = { ...reference, ...pipeFilter, mode, details }
const ductEdit = { ...reference, preset: key.optional(), handles: z.array(handle).min(1).max(300).optional(),
  mode: z.enum(["create", "add", "replace", "remove"]).optional(), testSectionMm: section.optional(), details }
const floorEdit = { ...reference, floors: listOfIds.optional(), mode, details }
const apply = { expectedPlanId: fingerprint }
const verification = { ...page, verifyNative: z.boolean().optional(), traceSource: z.boolean().optional() }
interface Query extends Selection, Reference {
  sample?: string
  verifyNative?: boolean
  traceSource?: boolean
  offset?: number
  limit?: number
}

function query(site: Site, args: Query, kind: LineKind) {
  if (args.sample && args.revision) throw new Error("请单独选择登记试件或工程版本")
  const revision = args.sample ? requireValue(site.get(args.source).samples?.[args.sample], "没有对应的登记试件") : args.revision
  const { doc, lines, missing } = selectProject(site, { ...args, revision }, kind)
  const result = paginate(lines, args)
  const origin = routeSource(site, doc.source)
  function trace() {
    if (origin.kind !== "drawing") throw new Error("请先登记对应的原图")
    const records = new Map(routes(site, doc.source, kind).map(row => [row.id, row]))
    const inputs = result.items.map(item => {
      const route = item.route && records.get(item.route)
      if (!route) return
      const link = binding(route, origin)
      return { item, route, link, paths: drawingEvidence(route, link) }
    })
    const drawing = site.open({ source: origin.id }, "drawing")
    const paths = inputs.flatMap(row => row?.paths ?? [])
    const entities = paths.length ? selected(site, drawing, paths) : new Map<string, Entity>()
    const checks = inputs.map(row => {
      if (!row?.paths.length) return null
      const { item, route, link } = row
      const local = translate(item, doc.source, -1, origin.mmPerUnit)
      return compareDrawing({ ...item, ...local }, route, link, entities, origin.mmPerUnit)
    })
    const matched = checks.filter(c => c?.geometryMatches && (kind === "duct" ? c.sectionMatches :
      c.sectionMatches !== false && c.junctionMatches !== false && c.outletMatches !== false && c.leaderMatches !== false)).length
    return { source: publicSource(drawing), entities: [...entities.values()], checks,
      geometryChanged: checks.filter(c => c?.geometryMatches === false).length,
      sectionChanged: checks.filter(c => c?.sectionMatches === false).length,
      unlocated: checks.filter(c => c?.geometryMatches == null).length,
      matched, count: result.items.length }
  }
  return { source: publicSource(doc), sha256: doc.sha256, ...result, matched: result.count, missing,
    totalRows: doc.model.rows.length, lineCount: doc.model.lines.length, engine: doc.adapter.id,
    native: args.verifyNative ? checkNative(site, doc) : undefined, trace: args.traceSource ? trace() : undefined }
}
const pipeImage = z.strictObject({ ...reference, ...pipeFilter, ...dimensions })
const ductImage = z.strictObject({ ...reference, ...ductFilter, ...dimensions })
function draw(site: Site, args: z.output<typeof pipeImage> | z.output<typeof ductImage>, kind: LineKind) {
  const source = site.get(args.source)
  const origin = routeSource(site, source)
  if (origin.kind !== "drawing") throw new Error("请登记工程对应的图纸")
  const doc = site.open({ source: origin.id, expectedSha256: source === origin ? args.expectedSha256 : undefined }, "drawing")
  const saved = source.kind === "project"
  const segments = saved ? selectProject(site, args, kind).lines : selection(site, source, args, kind).flatMap(r => r.segments)
  if (!segments.length) throw new Error("所选范围内没有管段")
  const shapes = overlayLines(segments, source, origin.mmPerUnit, saved)
  const { image, metadata } = preview(site, doc, args, shapes)
  return { image, metadata: { ...metadata, project: saved ? args.source : undefined,
    revision: args.revision, lines: segments.length, basis: saved ? "副本回读" : "登记管线" } }
}

export function routeOperations(site: Site) {
  return {
    measure_condensate: operation(z.strictObject({ source: key, ...pipeFilter, details }),
      "按图号、类别或位置号复算冷凝水管。给出坐标净长、逐段取值和楼层展开量。", args => {
        const doc = site.open(args, "drawing")
        const picked = selection(site, doc.source, args, "pipe")
        if (!picked.length) throw new Error("未找到对应位置号")
        const { items, ...rest } = routeAmounts(picked)
        return { source: publicSource(doc), ...rest, count: items.length,
          items: items.map(({ segments, ...row }) => ({ ...row, segments: args.details ? segments : segments.length })) }
      }),
    preview_condensate: operation(pipeImage, "将登记冷凝水管或已保存管段按原图坐标叠加到图纸。", args => draw(site, args, "pipe")),
    query_condensate: operation(z.strictObject({ ...reference, ...pipeFilter, ...verification }),
      "回读工程内水管的分区、端点、管径和工程行。可核对原图与重存件。", args => query(site, args, "pipe")),
    plan_condensate: operation(z.strictObject(pipeEdit), "在内存预演冷凝水管新增或移除，列出受影响的计算项。",
      a => changeRoutes(site, a, "pipe")),
    apply_condensate: operation(z.strictObject({ ...pipeEdit, ...apply }), "复算已确认的冷凝水管计划并另存工程。",
      a => changeRoutes(site, a, "pipe", a.expectedPlanId), true),
    preview_ducts: operation(ductImage, "将风管直段、圆弧和净段位置叠加到登记图纸。", args => draw(site, args, "duct")),
    query_ducts: operation(z.strictObject({ ...reference, ...ductFilter, ...verification, sample: key.optional() }),
      "回读工程风管的直段、圆弧、截面、计量状态和计算式。可核对原图与重存件。", a => query(site, a, "duct")),
    plan_ducts: operation(z.strictObject(ductEdit), "预演风管批量增删或试改截面，按已登记的预设和句柄选择范围。",
      a => changeRoutes(site, a, "duct")),
    apply_ducts: operation(z.strictObject({ ...ductEdit, ...apply }), "核对计划编号和管段，另存风管副本。",
      a => changeRoutes(site, a, "duct", a.expectedPlanId), true),
    plan_hvac_floors: operation(z.strictObject(floorEdit), "按楼层同时预演风管和冷凝水管的增减，核对未选管段及设备点。",
      a => changeRoutes(site, a)),
    apply_hvac_floors: operation(z.strictObject({ ...floorEdit, ...apply }), "核实楼层计划，逐段回读后另存一个工程副本。",
      a => changeRoutes(site, a, undefined, a.expectedPlanId), true),
  }
}
