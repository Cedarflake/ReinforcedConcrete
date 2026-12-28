import { z } from "zod"

import { checked } from "../contracts/model.js"
import type { Point } from "../contracts/model.js"
import type { DrawingAnchor } from "../contracts/setup.js"
import { bounds, placed } from "../contracts/site.js"
import type { Bounds } from "../contracts/site.js"
import { inside } from "../domain/drawing.js"
import { drawingAction, drawingItems, nativeFile } from "./drawing-data.js"
import type { Document, Site } from "./site.js"

interface Label { path: string; at: Point; value: string }
const catalog = z.object({ result: z.object({
  items: z.array(z.object({ path: placed, insert: z.boolean(), value: z.string(), at: z.array(z.number()).min(2),
    layer: z.string() })),
  frames: z.record(z.string(), z.array(z.number())),
  layerCounts: z.record(z.string(), z.int().nonnegative()).optional(),
}) })

export function drawingCatalog(site: Site, doc: Document, discover = false) {
  const frames = new Map<string, Bounds>()
  const labels: Label[] = []
  const anchors: DrawingAnchor[] = []
  const layers = new Map<string, number>()
  function add(path: string, layer: string, at: Point, value: string) {
    labels.push({ path, at, value })
    if (discover && !path.includes("/")) anchors.push({ handle: path, layer, at, text: value })
  }
  if (nativeFile(doc)) {
    const data = checked(catalog, drawingAction(site, doc, "catalog", { includeSymbols: false, discover })).result
    if (discover && !data.layerCounts) throw new Error("请重建 DWG 组件后再分析图层")
    for (const [root, box] of Object.entries(data.frames)) {
      const result = bounds.safeParse(box)
      if (result.success) frames.set(root, result.data)
    }
    for (const [name, count] of Object.entries(data.layerCounts ?? {})) layers.set(name, count)
    for (const { at, path, value, insert, layer } of data.items) {
      if (!insert) add(path, layer, [at[0], at[1]], value.trim())
    }
  } else {
    for (const item of drawingItems(doc)) {
      if (!item.plottable || !item.visible) continue
      if (discover) layers.set(item.layer, (layers.get(item.layer) ?? 0) + 1)
      if (item.text) add(item.path, item.layer, item.at, item.text.trim())
    }
  }
  return { labels, frames, anchors, layers: [...layers].map(([layer, count]) => ({ layer, count }))
    .sort((a, b) => b.count - a.count || a.layer.localeCompare(b.layer, "en")) }
}

const codePattern = /^(?:\d{2}|\d{0,3}[A-Z]{1,5}[-－]?\d{1,4})(?:[-.][A-Z0-9]{1,4})?$/i
const titlePattern = /施工图|平面|系统|布置|示意|原理|详图|大样|接线|照明|配电|防雷|接地|管线|说明|图例|目录|设备表|立面|剖面|结构|总图|配筋/

export function detectedFrames(site: Site, doc: Document) {
  return frameCandidates(drawingCatalog(site, doc), doc.source.mmPerUnit)
}

export function frameCandidates({ labels, frames }: ReturnType<typeof drawingCatalog>, mmPerUnit: number) {
  const tags = labels.filter(item => /^图\s*号\s*[:：]/.test(item.value))
  if (tags.length > 1000 || tags.length * labels.length > 30000000) throw new Error("图签过多，请分图登记图框")
  return tags.map(tag => {
    const root = tag.path.split("/")[0]
    const frame = frames.get(root)
    const distance = (item: Label) => Math.hypot(item.at[0] - tag.at[0], item.at[1] - tag.at[1])
    const same = (item: Label) => item.path.startsWith(root + "/")
    const near = labels.filter(item => item !== tag && (!frame || inside(item.at, frame)) &&
      (same(item) || distance(item) <= (frame ? Math.max(frame[2] - frame[0], frame[3] - frame[1]) / 3 : 15000 / mmPerUnit)))
    const closest = (match: (item: Label) => boolean) => near.filter(match).sort((a, b) => distance(a) - distance(b))[0]
    const part = tag.value.split(/[:：]/, 2)[1]?.trim()
    const code = part && codePattern.test(part) ? { ...tag, value: part } : closest(l => codePattern.test(l.value))
    const title = closest(l => l.value.length <= 80 && !/[:：\r\n]/.test(l.value) && titlePattern.test(l.value))
    const building = closest(l => /(?:#|号)楼|通用图|厂房|车间/.test(l.value))
    const full = !!(frame && code && title && inside(code.at, frame) && inside(title.at, frame))
    return { id: code?.value, sheet: code?.value, title: title?.value, building: building?.value,
      at: code?.at ?? tag.at, tag: tag.path, codePath: code?.path, titlePath: title?.path, blockBounds: frame,
      usableBounds: full, bounds: full ? frame : undefined }
  }).sort((a, b) => (a.sheet ?? "").localeCompare(b.sheet ?? "", "en", { numeric: true }))
}
