import { z } from "zod"

import { checked } from "../contracts/model.js"
import { fingerprint, operation } from "../contracts/operations.js"
import { dimensions, key, run } from "../contracts/site.js"
import { measurePaths } from "../domain/measurement.js"
import { publicSource, selected } from "./drawing-data.js"
import { preview } from "./preview.js"
import { bytesOf, requireValue } from "./site.js"
import type { Site } from "./site.js"

const fields = {
  source: key, preset: key.optional(), mmPerUnit: z.number().positive().max(1000000).optional(),
  runs: z.array(run).min(1).max(100).optional(), details: z.boolean().optional(),
}
const query = z.strictObject(fields)
const exportRequest = z.strictObject({ ...fields, save: z.boolean().optional(), expectedPlanId: fingerprint.optional() })
const response = z.object({ result: z.object({
  drawing: z.string(), version: z.literal("AC1027"), unit: z.literal("mm"), verified: z.literal(true),
  mapping: z.array(z.object({ path: z.string(), target: z.string(), layer: z.string(), kind: z.string(), index: z.number() })),
}) })

export function measure(site: Site, args: z.output<typeof query>) {
  const doc = site.open({ source: args.source }, "drawing")
  const preset = args.preset && doc.source.runs.find(p => p.preset === args.preset)
  if (args.preset && (!preset || args.runs || args.mmPerUnit !== undefined))
    throw new Error("请选择已登记预设，或单独提供 runs 和 mmPerUnit")
  const pieces = preset ? preset.runs : requireValue(args.runs, "请指定管段或预设")
  const mmPerUnit = preset ? doc.source.mmPerUnit : requireValue(args.mmPerUnit, "请提供每个坐标单位对应的毫米数")
  const ids = pieces.flatMap(p => [...p.segments, ...p.labels ?? [], ...p.cuts?.flatMap(c => c.boundaries) ?? []])
  const entities = selected(site, doc, ids)
  const { shapes, ...result } = measurePaths(pieces, entities, mmPerUnit, args.details)
  const planId = site.fingerprint({ input: doc.sha256, mmPerUnit, pieces, format: 1 })
  const labels = [...new Set(pieces.flatMap(p => p.labels ?? []))].map(id => requireValue(entities.get(id), "规格文字缺失"))
  const data = { source: publicSource(doc), preset: args.preset, sheet: preset ? preset.sheet : undefined, planId,
    mmPerUnit, ...result, scope: "按所选中心线的平面投影计长，截面以毫米计。相交的扣长区间合并，矩形风管按周长展开。" }
  return { doc, data, shapes, labels }
}

function exportAssist(site: Site, args: z.output<typeof exportRequest>) {
  const { doc, data, shapes, labels } = measure(site, { ...args, details: false })
  const planId = site.fingerprint({ sourcePlan: data.planId, version: "AC1027-mm-1" })
  if (args.save && args.expectedPlanId !== planId) throw new Error("请用预演返回的计划编号确认导出")
  const net = shapes.filter(s => !s.removed)
  if (!net.length) throw new Error("没有可导出的净段")
  const skippedLabels: string[] = []
  const texts = labels.flatMap(({ path: id, kind, height, text, at, rotation }) => {
    if (id.includes("/") || kind !== "Text" || !text || text.length > 80 || !height) {
      skippedLabels.push(id)
      return []
    }
    const index = data.runs.findIndex(r => r.section?.evidence.includes(id))
    return [{ id, kind: "text", index, start: at, value: text, height, rotation: rotation ?? 0 }]
  })
  const all = [...net, ...texts]
  const raw = site.ports.dwg(undefined, "assist", { mmPerUnit: data.mmPerUnit, shapes: all })
  const { drawing, mapping, ...check } = checked(response, raw).result
  if (mapping.length !== all.length || new Set(mapping.map(m => m.target)).size !== all.length)
    throw new Error("辅助图回读数量或图元编号有误")
  const bytes = site.ports.decodeBase64(drawing)
  if (new TextDecoder().decode(bytes.slice(0, 6)) !== check.version) throw new Error("辅助图版本有误")
  const { runs, ...metadata } = data
  const record = { ...metadata, ...check, planId, netSegments: net.length, objects: all.length, skippedLabels,
    scope: "净段与可用的根级规格文字，毫米制。图元对照表记录扣除区间和新图句柄。" }
  function save() {
    site.confirm(doc)
    const dwg = site.publish("net", ".dwg", bytes)
    const manifest = site.publish("mapping", ".json", bytesOf({ ...record, sha256: dwg.sha256, runs, mapping }))
    return { dwg, manifest }
  }
  return { ...record, mapping: args.details ? mapping : undefined, saved: args.save ? save() : undefined }
}

export function measureOperations(site: Site) {
  return {
    measure_run: operation(query, "按图元路径或预设计算水平净长、扣减和矩形风管展开面积。自选时指定 mmPerUnit。",
      args => measure(site, args).data),
    preview_takeoff: operation(z.strictObject({ ...fields, ...dimensions }), "在原图上叠加净段和扣长位置。橙色为扣长段。", args => {
      const { doc, data, shapes } = measure(site, args)
      const { image, metadata } = preview(site, doc, args, shapes)
      return { image, metadata: { ...metadata, ...data } }
    }),
    export_assist_dwg: operation(exportRequest, "按毫米导出 AC1027 净线图并回读。确认预演编号后另存辅助图与句柄对照表。",
      args => exportAssist(site, args), true),
  }
}
