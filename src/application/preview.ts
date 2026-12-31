import { z } from "zod"

import { checked } from "../contracts/model.js"
import type { Point } from "../contracts/model.js"
import type { Bounds, Reference } from "../contracts/site.js"
import type { Stroke } from "../contracts/site-ports.js"
import { pathsOf, vertices } from "../domain/drawing.js"
import type { Shape } from "../domain/measurement.js"
import { drawingAction, drawingItems, nativeFile, publicSource, replay, selected } from "./drawing-data.js"
import { matchesSymbol } from "./models.js"
import { distinct } from "./site.js"
import type { Document, Site } from "./site.js"

interface Options {
  width?: number
  layers?: string[]
  bounds?: Bounds
  draft?: string
  equipment?: Reference & { focusHandle?: string; span?: number }
}

export function around(points: Point[], padding?: number): Bounds {
  if (!points.length) throw new Error("没有可定位的坐标")
  let x = Infinity, y = Infinity, xx = -Infinity, yy = -Infinity
  for (const [a, b] of points) {
    x = Math.min(x, a)
    y = Math.min(y, b)
    xx = Math.max(xx, a)
    yy = Math.max(yy, b)
  }
  const margin = padding ?? Math.max(1, (xx - x) / 12, (yy - y) / 12)
  return [x - margin, y - margin, xx + margin, yy + margin]
}

function overlay(site: Site, doc: Document, requested?: Options["equipment"]) {
  if (!requested) return
  const project = site.project(requested)
  if (project.source.drawing !== doc.source.id || !project.source.offset)
    throw new Error("请先在本地配置中登记工程底图与导入平移量")
  const [dx, dy] = project.source.offset
  const scale = doc.source.mmPerUnit
  const labels = distinct(project.source.labelRules.length || project.source.labels.length || project.source.blockPoints?.length
    ? site.ports.labels(project.data, project.source) : [], item => item.handle, "设备文字")
  const manual = new Map([...labels.values()].flatMap(l => l.symbol?.binding === "center" ? [[l.symbol.rowId, l.handle] as const] : []))
  const marked = project.model.rows.flatMap(row => {
    const handle = row.handle ?? manual.get(row.rowId)
    return row.position && handle ? [{ row, handle, position: row.position, label: labels.get(handle) }] : []
  })
  const anchors = marked.flatMap(item => item.label?.anchor ? [item.handle] : [])
  const entities = anchors.length ? selected(site, doc, anchors) : undefined
  const Points = marked.map(({ row, handle, position, label }) => {
    const entity = entities?.get(handle)
    if (label && (row.area !== label.area || position.some((n, i) => Math.abs(n - label.position[i]) > 0.001)))
      throw new Error("计数点和工程底图标注不在同一位置 " + handle)
    if (label?.anchor && (!entity || (label.symbol ? !matchesSymbol(label, entity, project.source, doc.source) : entity.text !== label.text) ||
      Math.abs(label.anchor[0] - dx - entity.at[0] * scale) > 0.001 ||
      Math.abs(label.anchor[1] - dy - entity.at[1] * scale) > 0.001))
      throw new Error("原图与工程底图的标注或导入平移量不一致 " + handle)
    const text = label?.text ?? (row.specification || row.name)
    return {
      Label: { Handle: handle, Text: text, Degrees: label?.degrees ?? 0,
        Width: (label?.width ?? Math.max(60, text.length * 56)) / scale,
        Height: (label?.height ?? 150) / scale },
      X: (position[0] - dx) / scale, Y: (position[1] - dy) / scale,
      Row: { Id: row.rowId, Number: row.rowNumber, Area: row.area, Quantity: row.quantity, Fields: {
        includeInSummary: row.includeInSummary === true, multiplier: row.multiplier, name: row.name,
        specification: row.specification, unit: row.unit,
      } },
    }
  })
  const focus = Points.find(p => p.Label.Handle === requested.focusHandle)
  if (requested.focusHandle && !focus) throw new Error("没有找到已标记的设备句柄")
  const frame = focus && around([[focus.X, focus.Y]], (requested.span ?? 5600) / (2 * scale))
  return { frame, native: { source: requested.source, revision: requested.revision, sample: project.source.sample,
    focusHandle: requested.focusHandle, Sha256: project.sha256, DX: dx, DY: dy, Anchors: anchors.length, Points } }
}

export function preview(site: Site, doc: Document, args: Options, shapes: Shape[] = []) {
  const equipment = overlay(site, doc, args.equipment)
  const box = args.bounds ?? equipment?.frame ?? around(shapes.flatMap(s => vertices(s)))
  const width = args.width ?? 1400
  const edits = replay(site, doc, args.draft)
  const source = publicSource(doc)
  if (nativeFile(doc)) {
    const value = drawingAction(site, doc, "preview", { bounds: box, width, layers: args.layers,
      edits, equipment: equipment?.native, shapes: shapes.length ? shapes : undefined })
    const schema = z.object({ result: z.looseObject({ png: z.string(), width: z.number(), height: z.number() }) })
    const { png, ...result } = checked(schema, value).result
    const payload = site.ports.decodeBase64(png)
    return { image: site.ports.image(payload), metadata: { source, draft: args.draft,
      engine: "ACadSharp", result, sha256: site.digest(payload) } }
  }
  const [x, y, xx, yy] = box
  const scale = Math.min((width - 32) / (xx - x), 2200 / (yy - y))
  const height = Math.max(160, Math.ceil((yy - y) * scale + 32))
  const pixel = ([u, v]: Point) => [(u - x) * scale + 16, height - 16 - (v - y) * scale]
  const strokes: Stroke[] = []
  function marker(p: Point, size: number, color: number) {
    const [a, b] = pixel(p)
    strokes.push({ points: [[a - size, b - size], [a + size, b - size], [a + size, b + size], [a - size, b + size]],
      closed: true, color, thickness: 2 })
  }
  for (const item of drawingItems(doc, edits)) {
    if (!item.visible || !item.plottable || args.layers && !args.layers.includes(item.layer)) continue
    const paths = pathsOf(item)
    if (!paths.length) marker(item.at, item.block ? 6 : 3, 0x70808b)
    for (const p of paths) strokes.push({ points: vertices(p).map(pixel), color: 0x718598, thickness: 1 })
  }
  for (const p of equipment?.native.Points ?? []) marker([p.X, p.Y], 8, p.Row.Fields.includeInSummary ? 0x007568 : 0xb04515)
  for (const s of shapes) strokes.push({ points: vertices(s).map(pixel), color: s.removed ? 0xe97922 : 0x057ab3, thickness: 4 })
  const payload = site.ports.render(strokes, width, height)
  const result = { width, height, bounds: box, linesDrawn: strokes.length, labelsDrawn: 0,
    equipment: equipment && { matchedAnchors: equipment.native.Anchors,
      visibleMarks: equipment.native.Points.filter(p => p.X >= x && p.X <= xx && p.Y >= y && p.Y <= yy).length },
    scope: "中性图纸仅绘制几何线、文字锚点和设备位置。原文字见图元查询。" }
  return { image: site.ports.image(payload), metadata: { source, draft: args.draft,
    engine: "geometry", result, sha256: site.digest(payload) } }
}
