import { z } from "zod"

import { drawingQuery, textEdits } from "../contracts/drawing.js"
import { checked, integer, text } from "../contracts/model.js"
import { fingerprint, operation, page } from "../contracts/operations.js"
import { bounds, code, dimensions, frame, handle, key, placed, reference } from "../contracts/site.js"
import type { Entity, Frame } from "../contracts/site.js"
import { inside, pathsOf, trace, vertices } from "../domain/drawing.js"
import { drawingAction, drawingItems, fetchEntities, listed, nativeFile, publicSource, replay, selected } from "./drawing-data.js"
import { detectedFrames } from "./frames.js"
import { paginate } from "./pagination.js"
import { around, preview } from "./preview.js"
import { bytesOf, distinct, requireValue } from "./site.js"
import type { Document, Site } from "./site.js"

function symbols(site: Site, doc: Document) {
  if (!nativeFile(doc)) {
    return drawingItems(doc).flatMap(item => !item.visible || !item.plottable || !item.block ? [] :
      [{ path: item.path, value: item.block, at: item.at, marks: item.attributes ?? [] }])
  }
  const catalog = checked(z.object({ result: z.object({ items: z.array(z.object({
    attributes: z.array(z.object({ value: z.string() })).nullish(),
    path: placed, insert: z.boolean(), value: z.string(), at: z.array(z.number()).min(2),
  })) }) }), drawingAction(site, doc, "catalog", { includeSymbols: true }))
  return catalog.result.items.filter(item => item.insert).map(item => ({
    path: item.path, value: item.value, marks: item.attributes?.map(a => a.value) ?? [], at: [item.at[0], item.at[1]] as [number, number],
  }))
}

function count(items: ReturnType<typeof symbols>, frames: Frame[], name: string, details?: boolean, requiredMark?: string) {
  if (!frames.length) throw new Error("请为计数范围登记图框或传入 frames")
  distinct(frames, f => f.id, "计数范围")
  const seen = new Set<string>()
  const repeated: string[][] = [], markMismatch: string[] = []
  const rows = frames.map(f => {
    const found = items.filter(item => item.value.toUpperCase() === name.toUpperCase() && inside(item.at, f.bounds))
    const positions = new Map<string, string>()
    const paths = found.map(item => item.path)
    for (const { path, marks, at } of found) {
      if (requiredMark && !marks.includes(requiredMark)) markMismatch.push(path)
      const point = at.map(v => v.toFixed(5)).join(",")
      const prior = positions.get(point)
      if (prior) repeated.push([prior, path])
      positions.set(point, path)
      if (seen.has(path)) throw new Error("同一图块落在多个计数范围内，请检查边界")
      seen.add(path)
    }
    return { id: f.id, count: paths.length, multiplier: f.multiplier, quantity: paths.length * f.multiplier,
      paths: details ? paths : undefined, positions: details ? found : undefined }
  })
  return { block: name, requiredMark, repeated, markMismatch, count: seen.size, quantity: rows.reduce((n, row) => n + row.quantity, 0), frames: rows }
}

export function drawingOperations(site: Site) {
  return {
    list_sources: operation(z.strictObject({}), "列出登记图纸、工程及可用版本。只访问启动时指定的本地来源。", () => {
      const files = site.ports.workspace?.candidates() ?? []
      const sources = [...site.catalog().values()].map(source => ({
        id: source.id, kind: source.kind, format: source.file.split(".").at(-1), file: source.file,
        sample: source.sample, scope: source.scope, digest: source.sha256, revisions: site.revisions(source, files),
        presets: source.runs.map(run => run.preset), routes: Object.keys(source.presets ?? {}),
        symbols: [...new Set(source.symbols.map(s => s.preset))], drawing: source.drawing, samples: Object.keys(source.samples ?? {}),
        floors: [...new Set(source.routes.map(r => r.floor))],
      }))
      return { sources, configured: site.configured, count: sources.length,
        setup: "通过 --profile 指定本地配置，通过 --projects 指定副本目录。" }
    }),
    inspect: operation(z.strictObject({ ...reference, draft: fingerprint.optional(), engine: drawingQuery.shape.engine }),
      "读取图纸实体、图层、块或查看工程概况。", args => {
        if (site.get(args.source).kind === "project") {
          if (args.draft) throw new Error("工程请用 revision 选择版本")
          const doc = site.project(args)
          return { source: publicSource(doc), sha256: doc.sha256, result: { title: doc.model.title,
            tables: doc.model.tables, areas: doc.model.areas, totalRows: doc.model.rows.length, lines: doc.model.lines.length } }
        }
        const doc = site.open(args, "drawing"), edits = replay(site, doc, args.draft)
        if (nativeFile(doc)) return { source: publicSource(doc), ...checked(z.looseObject({ result: z.unknown() }),
          drawingAction(site, doc, "inspect", { edits })) }
        const entities = drawingItems(doc, edits)
        const layers = [...new Set(entities.map(e => e.layer))]
        const blocks = [...new Set(entities.flatMap(e => e.block ? [e.block] : []))]
        return { source: publicSource(doc), engine: "geometry", modelEntities: entities.length,
          layers: layers.length, blocks: blocks.length, result: { layers, blocks } }
      }),
    query_entities: operation(drawingQuery, "按图层、类型、图块链、可见性或坐标范围查询原图。", args => {
      const doc = site.open(args, "drawing")
      const data = fetchEntities(site, doc, { ...args, limit: args.limit ?? 20 }, replay(site, doc, args.draft))
      const source = publicSource(doc)
      if (data.raw) return { source, draft: args.draft, ...checked(z.looseObject({ result: z.looseObject({ matched: z.number(), items: z.array(z.unknown()) }) }), data.raw) }
      return { source, draft: args.draft, engine: "geometry", result: {
        matched: data.count, nextOffset: data.nextOffset, items: data.items.map(listed),
      } }
    }),
    locate_object: operation(z.strictObject({ source: key, path: placed, span: integer(1, 1000000).optional() }),
      "按完整放置路径定位图元，返回原始坐标及预览范围。", args => {
        const doc = site.open(args, "drawing")
        const result = fetchEntities(site, doc, { source: args.source, paths: [args.path], limit: 2 })
        if (result.count !== 1 || result.items.length !== 1) throw new Error("请核对完整图块路径和几何类型")
        const item = result.items[0]
        const points = pathsOf(item).flatMap(vertices)
        const box = around(points.length ? points : [item.at], (args.span ?? 2000) / 2)
        return { source: publicSource(doc), path: args.path, item: listed(item), at: item.at,
          preview: { source: args.source, bounds: box } }
      }),
    index_sheets: operation(z.strictObject({ source: key, sheet: key.optional(), building: key.optional(), detect: z.boolean().optional(), ...page }),
      "查登记图框与计量倍数，也可用 detect 从图签查找候选图号和范围。", args => {
        const doc = site.open(args, "drawing")
        const auto = args.detect ?? !doc.source.frames.length
        const frames = auto ? detectedFrames(site, doc) : doc.source.frames.map(f => ({ ...f, sheet: f.id, usableBounds: true }))
        const matches = [...frames].filter(row => (!args.sheet || row.id?.toUpperCase() === args.sheet.toUpperCase()) &&
          (!args.building || row.building?.includes(args.building)))
        return { source: publicSource(doc), ...paginate(matches, args), matched: matches.length,
          totalTags: frames.length, basis: auto ? "图签候选范围" : "登记图框", auto }
      }),
    count_symbols: operation(z.strictObject({
      source: key, preset: key.optional(), code: code.optional(), block: text(160).optional(),
      frames: z.array(frame).min(1).max(100).optional(), requiredMark: text(128).optional(), details: z.boolean().optional(),
    }), "按图框清点可打印图块，按每个范围的倍数展开，拒绝重复位置。", args => {
      const doc = site.open(args, "drawing")
      const selected = symbols(site, doc)
      if (args.preset) {
        if (args.block || args.frames || args.requiredMark) throw new Error("预设和临时计数范围请择一使用")
        const specs = doc.source.symbols.filter(i => i.preset === args.preset && (!args.code || i.code === args.code))
        if (!specs.length) throw new Error("未登记此计数规则")
        const items = specs.map(spec => {
          const frames = spec.frames?.map(id => requireValue(doc.source.frames.find(f => f.id === id), "预设图框缺失")) ?? doc.source.frames
          const result = count(selected, frames, spec.block, args.details, spec.requiredMark)
          const draft = site.profile.bill.find(row => row.code === spec.code)?.quantity
          const delta = draft === undefined ? undefined : result.quantity - draft
          const status = result.repeated.length || result.markMismatch.length ? "review" : delta === undefined ? "counted"
            : delta ? "different" : "matched"
          return { code: spec.code, ...result, draft, delta, status }
        })
        return { source: publicSource(doc), matched: items.length, agreed: items.filter(i => i.status === "matched").length, items }
      }
      if (args.code || !args.block) throw new Error("请指定块名，编码仅用于登记预设")
      return { source: publicSource(doc), ...count(selected, args.frames ?? doc.source.frames, args.block, args.details, args.requiredMark) }
    }),
    trace_run: operation(z.strictObject({ source: key, seed: placed, layer: text(256), bounds,
      tolerance: z.number().min(0).max(1000) }), "从指定中心线沿端点查分支、断开间隙及跨界线，容差不计入长度。", args => {
      const doc = site.open(args, "drawing")
      const items: Entity[] = []
      let offset: number | null = 0
      while (offset !== null) {
        const result = fetchEntities(site, doc, { source: args.source, bounds: args.bounds, layer: args.layer,
          crossing: true, visibleOnly: true, placed: true, offset, limit: 100 })
        if (result.count > 500 || result.omitted) throw new Error("图元过多或几何不完整，请缩小核量范围")
        items.push(...result.items)
        offset = result.nextOffset
      }
      return { source: publicSource(doc), ...trace(items, args.seed, args.tolerance, args.bounds) }
    }),
    preview_dwg: operation(z.strictObject({
      source: key, draft: fingerprint.optional(), ...dimensions, layers: z.array(text(256)).min(1).max(48).optional(),
      equipment: z.strictObject({ ...reference, focusHandle: handle.optional(), span: integer(1, 100000).optional() }).optional(),
    }), "用视口或设备句柄生成局部核量图。软件原生截图见 read_view。", args => {
      if (!!args.bounds === !!args.equipment?.focusHandle || args.draft && args.equipment) throw new Error("请指定视口或设备焦点，核对设备请用原图")
      return preview(site, site.open(args, "drawing"), args)
    }),
    stage_text: operation(z.strictObject({ source: key, edits: textEdits, save: z.boolean().optional(),
      expectedPlanId: fingerprint.optional() }), "按句柄及原文核对模型空间单行文字。预演后保存可重放的改字记录。", args => {
      const doc = site.open(args, "drawing")
      distinct(args.edits, e => e.handle, "文字句柄")
      if (nativeFile(doc)) {
        const originals = selected(site, doc, args.edits.map(item => item.handle))
        for (const e of args.edits) {
          const item = originals.get(e.handle)
          if (item?.kind !== "Text" || item.text !== e.before || e.before === e.after)
            throw new Error("单行文字或原文不匹配")
        }
        const back = fetchEntities(site, doc, { source: args.source, handles: args.edits.map(e => e.handle) }, args.edits)
        if (args.edits.some(e => !back.items.some(i => i.path === e.handle && i.text === e.after)))
          throw new Error("改字记录没有通过重放核对")
      } else drawingItems(doc, args.edits)
      const bytes = bytesOf({ source: args.source, sha256: doc.sha256, edits: args.edits })
      const planId = site.digest(bytes)
      let saved
      if (args.save) {
        if (args.expectedPlanId !== planId) throw new Error("保存请传上次预演的 expectedPlanId")
        site.confirm(doc)
        saved = { ...site.publish("draft", ".json", bytes), id: planId }
      }
      return { source: publicSource(doc), planId, edited: args.edits.length, saved, roundTrip: { verified: true } }
    }, true),
    list_views: operation(z.strictObject({}), "查看本机登记的原生截图，按图名和工程版本选择。", () =>
      ({ views: site.profile.views.map(({ file: _file, ...item }) => item) })),
    read_view: operation(z.strictObject({ id: key }), "读取已登记的 PNG 或 JPEG 截图，核对文件指纹。", ({ id }) => {
      const item = requireValue(site.views.get(id), "请从 list_views 选择截图")
      const bytes = site.ports.read(item, 12 * 1024 * 1024)
      return { metadata: { ...item, sha256: site.digest(bytes) }, image: site.ports.image(bytes) }
    }),
  }
}
