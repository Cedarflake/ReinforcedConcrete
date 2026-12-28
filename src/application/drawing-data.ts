import { z } from "zod"

import { editFile, nativeEntity } from "../contracts/drawing.js"
import type { DrawingQuery, NativeEntity, TextEdits } from "../contracts/drawing.js"
import { checked } from "../contracts/model.js"
import type { Point } from "../contracts/model.js"
import { drawingFile } from "../contracts/site.js"
import type { Entity } from "../contracts/site.js"
import { crosses, inside, pathsOf } from "../domain/drawing.js"
import { paginate } from "./pagination.js"
import { distinct, parseJson, requireValue } from "./site.js"
import type { Document, Site } from "./site.js"

export function publicSource(doc: Document) {
  const { id, kind, sample, scope } = doc.source
  return { id, kind, sample, scope, file: doc.file, digest: doc.sha256.toUpperCase(), revision: doc.revision,
    format: doc.file.split(".").at(-1) }
}

export function nativeFile(doc: Document) {
  return /\.dwg$/i.test(doc.file)
}
export function drawingAction(site: Site, doc: Document, action: string, input: object) {
  return site.ports.dwg({ file: doc.file, sha256: doc.sha256 }, action,
    { placed: true, visibleOnly: true, offset: 0, limit: 100, ...input }, doc.workspaceFile)
}
export function replay(site: Site, doc: Document, draft?: string) {
  if (!draft) return []
  const data = site.writable().read("draft-" + draft.slice(0, 20) + ".json", 1024 * 1024)
  const record = checked(editFile, parseJson(data))
  if (site.digest(data) !== draft || record.source !== doc.source.id || record.sha256 !== doc.sha256)
    throw new Error("文字修改与本图或当前指纹不符")
  return record.edits
}
export function drawingItems(doc: Document, edits: TextEdits = []) {
  if (doc.data.length > 48 * 1024 * 1024) throw new Error("请按图幅拆分中性图纸")
  const { entities } = checked(drawingFile, parseJson(doc.data))
  const byPath = distinct(entities, e => e.path, "图形放置路径")
  distinct(edits, edit => edit.handle, "文字修改句柄")
  for (const change of edits) {
    const item = byPath.get(change.handle)
    if (!item || item.kind !== "Text" || item.text !== change.before || change.before === change.after ||
      (change.index !== undefined && entities[change.index] !== item)) throw new Error("文字修改与原图的句柄、位置或内容不一致")
    item.text = change.after
  }
  return entities
}

function flatten(raw: NativeEntity): Entity | undefined {
  const { geometry: geo, chain, handle, layer, kind, visible, plottable } = raw
  const vector = (v?: number[] | null): Point | undefined => v ? [v[0], v[1]] : undefined
  const path = [...chain, handle].join("/")
  const base = { path, layer, kind, visible, plottable, text: raw.value ?? undefined }
  const at = vector(geo?.start ?? geo?.center ?? geo?.at)
  if (!at || raw.truncated) return
  const arc = geo?.worldArc
  if (arc) {
    const coord = (a: number): Point => [at[0] + arc.radius * Math.cos(a), at[1] + arc.radius * Math.sin(a)]
    return { ...base, at: coord(arc.angle), end: coord(arc.angle + arc.sweep), center: at, sweep: arc.sweep * 180 / Math.PI }
  }
  if (geo?.pointsTruncated || geo?.points?.some(p => p.definitionBulge)) return
  return { ...base, at, end: vector(geo?.end), block: kind === "BlockReference" ? raw.value ?? undefined : undefined,
    height: geo?.height ?? undefined, rotation: geo?.rotation ?? undefined, closed: geo?.closed, points: geo?.points?.map(({ at: p }): Point => [p[0], p[1]]) }
}

const queryResult = z.object({ result: z.object({
  items: z.array(nativeEntity), matched: z.number(), nextOffset: z.number().nullable(),
}) })
function same(left?: string, right?: string) {
  return !right || left?.toLowerCase() === right.toLowerCase()
}

export function fetchEntities(site: Site, doc: Document, args: DrawingQuery, edits: TextEdits = [], batch = false) {
  if ([args.handle, args.handles, args.paths].filter(Boolean).length > 1 || args.paths && args.block)
    throw new Error("单句柄、批量句柄和完整放置路径请择一使用")
  if (args.crossing && !args.bounds) throw new Error("相交筛选须同时指定 bounds")
  const placed = !!(args.placed || args.paths || args.rootHandle)
  if (args.block && placed && args.block !== "*Model_Space") throw new Error("展开位置请从模型空间开始")
  if (nativeFile(doc)) {
    const { source: _id, draft: _draft, engine: _engine, ...rest } = args
    const response = drawingAction(site, doc, batch ? "evidence" : "query",
      { visibleOnly: !!args.visibleOnly, ...rest, placed, edits })
    const { result } = checked(queryResult, response)
    const items = result.items.flatMap(raw => {
      const item = flatten(raw)
      return item ? [item] : []
    })
    return { items, count: result.matched, nextOffset: result.nextOffset, raw: response, omitted: result.items.length - items.length }
  }
  const chosen = drawingItems(doc, edits).filter(item => {
    const chain = item.path.split("/")
    const handle = chain[chain.length - 1]
    if (!placed && chain.length > 1 || args.visibleOnly && !item.visible) return false
    if (args.paths && !args.paths.includes(item.path) || args.handle && args.handle !== handle ||
      args.handles && !args.handles.includes(handle) || args.rootHandle && args.rootHandle !== chain[0]) return false
    if (!same(item.kind, args.kind) || !same(item.layer, args.layer) ||
      args.block && args.block !== "*Model_Space" && !same(item.block, args.block)) return false
    if (args.contains && !(item.text ?? item.block ?? "").toLowerCase().includes(args.contains.toLowerCase())) return false
    const box = args.bounds
    if (!box) return true
    const paths = args.crossing ? pathsOf(item) : []
    return paths.length ? paths.some(p => crosses(p, box)) : inside(item.at, box)
  })
  return { ...paginate(chosen, { offset: args.offset, limit: args.limit ?? 100 }), omitted: 0, raw: undefined }
}

export function selected(site: Site, doc: Document, paths: string[]) {
  const keys = [...new Set(paths)]
  if (!keys.length || keys.length > 6000) throw new Error("请按图纸分批选择图元")
  const items: Entity[] = []
  for (let i = 0; i < keys.length; i += 1500) {
    const batch = keys.slice(i, i + 1500)
    const result = fetchEntities(site, doc, { source: doc.source.id, visibleOnly: true,
      paths: batch, limit: batch.length, placed: true }, [], true)
    items.push(...result.items)
  }
  const byPath = distinct(items, item => item.path, "原图路径")
  for (const path of keys) {
    const item = requireValue(byPath.get(path), "图元未找到、被隐藏或几何不完整 " + path)
    if (!item.visible || !item.plottable) throw new Error("图元未参与打印 " + path)
  }
  return byPath
}

export function listed(item: Entity) {
  const chain = item.path.split("/")
  const handle = chain.pop()
  return { ...item, handle, chain, value: item.text ?? item.block, geometry: {
    at: item.at, start: item.at, end: item.end, center: item.center, sweep: item.sweep,
  } }
}
