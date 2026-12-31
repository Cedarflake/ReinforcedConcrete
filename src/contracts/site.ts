import { z } from "zod"

import { equipment, integer, point, section, segment, sheet, text } from "./model.js"
import { fingerprint } from "./operations.js"

export const key = text(96)
export const handle = z.string().regex(/^[\da-fA-F]{1,16}$/).toUpperCase()
export const placed = z.string().regex(/^[\da-fA-F]{1,16}(?:\/[\da-fA-F]{1,16}){0,32}$/).toUpperCase()
export const code = z.string().regex(/^\d{12}$/)
export const versionId = z.string().regex(/^[a-f\d]{16}$/)
export const bounds = z.array(z.number().min(-1e10).max(1e10)).length(4)
  .refine(a => a[0] < a[2] && a[1] < a[3])
  .transform(([x, y, xx, yy]): [number, number, number, number] => [x, y, xx, yy])
export const dimensions = { width: integer(640, 2400).optional(), bounds: bounds.optional() }
export const reference = { source: key, revision: versionId.optional(), expectedSha256: fingerprint.optional() }
export const sectionSize = section
export const sizeFactor = integer(1, 500)
export const listOfIds = z.array(key).min(1).max(300)
export const fileRef = text(500).refine(value => value.split("/").every(part =>
  part !== "" && part !== "." && part !== ".." && !part.startsWith(".") && !/[\\:*?"<>|]|[. ]$/u.test(part) &&
  !/^(?:CON|PRN|AUX|NUL|COM[0-9¹²³]|LPT[0-9¹²³])(?:\.|$)/i.test(part)))
const file = { file: fileRef, sha256: fingerprint.optional() }
const pinned = z.strictObject({ file: fileRef, sha256: fingerprint })
export const calibration = z.strictObject({
  baseline: pinned, template: pinned,
  clips: z.array(z.strictObject({ area: sheet, stream: text(100) })).min(1).max(128),
})
export const frame = z.strictObject({
  id: key, bounds, multiplier: sizeFactor.default(1), building: text(120).optional(), title: sheet.optional(),
})
export const entity = z.strictObject({
  path: placed, kind: text(60), layer: sheet, at: point, end: point.optional(), center: point.optional(),
  sweep: z.number().gt(-360).lt(360).optional(), points: z.array(point).min(2).max(4096).optional(),
  text: z.string().max(4096).optional(), block: sheet.optional(), attributes: z.array(text(128)).max(80).optional(), rotation: z.number().optional(), height: z.number().positive().optional(),
  visible: z.boolean().default(true), plottable: z.boolean().default(true), closed: z.boolean().optional(),
})
export const drawingFile = z.strictObject({ entities: z.array(entity).max(100000) })
export const run = z.strictObject({
  id: key, segments: z.array(placed).min(1).max(1500),
  labels: z.array(placed).min(1).max(32).optional(), sectionMm: section.optional(),
  cuts: z.array(z.strictObject({ target: placed, boundaries: z.array(placed).length(2) })).max(300).optional(),
})
export const labelRule = z.strictObject({
  layer: sheet, style: text(96).optional(), height: z.number().positive().optional(),
  cell: z.number().positive().optional(), ratio: z.number().positive().max(2).default(0.67),
  texts: z.array(text(120)).max(1000).optional(), markTexts: z.array(text(120)).min(1).max(1000).optional(),
  verticalTexts: z.array(text(120)).min(1).max(1000).optional(),
  canMark: z.boolean().default(false),
})
export const marker = z.strictObject({
  width: z.number().positive().optional(), height: z.number().positive().optional(),
  degrees: z.literal([0, 90]).optional(),
  handle, area: sheet, position: point, anchor: point.optional(), text: text(120), canMark: z.boolean().default(true),
})
const blockPoint = z.strictObject({
  paths: z.array(placed.refine(p => p.split("/").length <= 2)).min(1).max(1500),
  owner: sheet.optional(), layer: sheet, block: sheet, area: sheet,
  sizeMm: point.refine(d => d.every(v => v > 0)), specification: text(120),
})
export const pointGroup = z.strictObject({
  area: sheet, text: text(120), handles: z.array(handle).min(1).max(100),
  name: text(120), category: text(64), unit: text(16), multiplier: integer(1, 99),
})
export const route = z.strictObject({
  id: key, sheet, floor: key, category: text(48).optional(), handle: handle.optional(),
  pipeEvidence: z.strictObject({
    junction: placed.optional(), outlet: placed.optional(), label: placed.optional(), leader: placed.optional(),
  }).optional(),
  runPreset: key.optional(), centerlines: z.array(placed).min(1).max(300).optional(),
  segments: z.array(segment).min(1).max(300), sourcePaths: z.array(placed).max(300).optional(),
})
const symbol = z.strictObject({
  preset: key, code: code.optional(), block: sheet, requiredMark: text(128).optional(), frames: listOfIds.optional(),
})
const runSet = z.strictObject({
  preset: key, sheet: sheet.optional(), runs: z.array(run).min(1).max(100),
})
const source = z.strictObject({
  id: key, ...file, kind: z.enum(["drawing", "project"]), sample: z.boolean().default(false),
  scope: text(480).optional(), drawing: key.optional(),
  samples: z.record(key, versionId).optional(), revisions: z.record(versionId, z.strictObject(file)).optional(), mmPerUnit: z.number().positive().max(1e6).default(1),
  frames: z.array(frame).max(1000).default([]), symbols: z.array(symbol).max(500).default([]),
  runs: z.array(runSet).max(500).default([]), routes: z.array(route).max(5000).default([]),
  labelRules: z.array(labelRule).max(64).default([]),
  blockPoints: z.array(blockPoint).min(1).max(500).optional(),
  labels: z.array(marker).max(30000).default([]), offset: point.optional(),
  presets: z.record(key, listOfIds).optional(), original: versionId.optional(), documentId: text(40).optional(),
  calibration: fileRef.optional(), workingName: text(90).optional(),
})
export const billRow = z.strictObject({
  code, trade: key, name: sheet, features: z.string().max(5000).default(""), unit: text(24), quantity: z.number().nonnegative(),
  pilot: z.boolean().default(false), quota: key.optional(), candidates: listOfIds.optional(),
  flags: z.array(text(256)).max(32).optional(), location: text(512).optional(), note: text(512).optional(),
})
export const rate = z.strictObject({
  id: key, name: sheet, location: text(512).optional(), unit: text(24), baseUnit: text(24).optional(), factor: integer(1, 1000000).default(1),
  price: z.number().nonnegative(), components: z.record(text(48), z.number().nonnegative()).optional(),
  materials: z.array(z.strictObject({ name: sheet, unit: text(24), amount: z.number().nonnegative() })).optional(),
})
export const auditItem = z.strictObject({
  code, source: key, sheet, paths: z.array(placed).min(1).max(1500), multiplier: sizeFactor.default(1),
  markerName: text(120).optional(), counterpart: z.strictObject({ handle, area: sheet }).optional(),
  anchor: point.optional(), schedule: z.number().nonnegative().optional(),
  each: sizeFactor.default(1), support: z.array(placed).max(1500).optional(), method: key.optional(),
  block: sheet.optional(), text: text(120).optional(), area: sheet.optional(), category: text(64).optional(),
  specification: text(120).optional(), note: text(500).optional(), markerHandles: z.array(placed).max(1500).optional(),
})
const riserFloor = integer(-200, 1000)
const diameter = integer(1, 50000)
const transition = z.strictObject({
  floor: riserFloor, offsetMm: z.number().min(0).max(1e7), diameter,
  evidence: z.strictObject({
    after: placed, dimensionText: placed, lowerGuide: placed, upperGuide: placed,
    dimensionLine: placed, dimensionAnchor: point.optional(), branch: placed.optional(),
  }).optional(),
})
export const riser = z.strictObject({
  id: key, diameter, count: sizeFactor.default(1), quota: key.optional(), system: key.optional(),
  referenceOnly: z.boolean().optional(), note: text(500).optional(),
  levels: z.array(z.strictObject({ floor: riserFloor, elevationMm: z.number().min(-1e9).max(1e9),
    elevationText: placed.optional(), floorLine: placed.optional(),
  })).min(2).max(500),
  changes: z.array(transition).min(1).max(500).optional(),
  trace: z.strictObject({
    layer: sheet, labelAxis: z.enum(["vertical", "horizontal"]).optional(),
    lines: z.array(z.strictObject({ path: placed, diameterText: placed.optional(), anchor: point.optional() })).min(1).max(500),
  }).optional(),
  source: key.optional(), paths: z.array(placed).max(1500).optional(),
})
export const view = z.strictObject({ ...file, id: key, title: sheet, source: key.optional(),
  revision: versionId.optional(), projectSha256: fingerprint.optional() })
export const report = z.strictObject({
  ...file, id: key, source: key.optional(), title: sheet.optional(), type: z.enum(["boq", "quantities"]),
  revision: versionId.optional(), projectSha256: fingerprint.optional(), sheet: text(64).optional(),
})
export const reportItem = z.strictObject({
  area: sheet, name: sheet, specification: z.string().max(256).default(""), unit: text(24),
  quantity: z.number(), order: z.string().optional(), part: z.string().optional(), system: z.string().optional(),
  expression: z.string().optional(), multiplier: z.number().optional(), row: integer(1, 1000000).optional(), summary: z.boolean().optional(),
})
export const recordId = integer(1, 0xffffffff)
const quotaCatalog = z.strictObject({
  id: key, file: fileRef.refine(name => /\.dekx$/i.test(name)), root: text(512).optional(), sha256: fingerprint,
  assignments: z.array(z.strictObject({
    code, records: z.array(recordId).min(1).max(32), note: text(512).optional(),
  })).max(50000).default([]),
})
export type QuotaCatalog = z.output<typeof quotaCatalog>

const placement = { body: placed, marker: handle, area: sheet, sheet, tag: placed, title: placed }
const equipmentSchedule = z.strictObject({
  id: key, project: key, name: sheet, specification: text(120), unit: text(24), code: code.optional(),
  table: z.strictObject({
    source: key, sheet, tag: placed, model: placed, modelText: sheet.optional(), quantity: placed,
    unit: placed, unitText: text(24).optional(), parameters: z.array(placed).max(32).optional(),
    rowTolerance: z.number().nonnegative().optional(),
    planReference: text(64).refine(s => !/\d/.test(s)).optional(),
    planRule: z.strictObject({ path: placed, line: text(512) }).optional(),
  }),
  positions: z.array(z.strictObject({
    ...placement, block: sheet, multiplier: sizeFactor,
    counterpart: z.strictObject({ ...placement, offset: point }).optional(),
  })).min(1).max(500),
})
export type EquipmentSchedule = z.output<typeof equipmentSchedule>

export const sourceProfile = z.strictObject({
  schedules: z.array(equipmentSchedule).max(500).optional(),
  quotaCatalogs: z.array(quotaCatalog).max(128).default([]),
  pricing: z.array(z.strictObject({ id: key, file: fileRef, sha256: fingerprint })).max(256).default([]),
  inputs: z.array(pinned).max(256).default([]),
  importHeaders: z.array(z.strictObject({ sheet: text(31), values: z.array(text(120)).min(1).max(100) })).length(3).optional(),
  version: z.literal(1), root: text(512).optional(), title: sheet.optional(),
  sources: z.array(source).max(512).default([]),
  views: z.array(view).max(3000).default([]), reports: z.array(report).max(2000).default([]),
  bill: z.array(billRow).max(50000).default([]), rates: z.array(rate).max(50000).default([]),
  evidence: z.array(auditItem).max(10000).default([]), risers: z.array(riser).max(10000).default([]),
  nativeCopies: z.array(z.strictObject({ ...file, source: key, revision: versionId })).max(300).default([]),
})

export type Bounds = z.output<typeof bounds>
export type Entity = z.output<typeof entity>
export type Source = z.output<typeof source>
export type Riser = z.output<typeof riser>
export type SiteProfile = z.output<typeof sourceProfile>
export type Frame = z.output<typeof frame>
export type Route = z.output<typeof route>
export type Run = z.output<typeof run>
export type LabelRule = z.output<typeof labelRule>
export type BlockPoint = z.output<typeof blockPoint>
export type PointGroup = z.output<typeof pointGroup>
export type Marker = z.output<typeof marker> & {
  symbol?: { block: string; layer: string; binding: "block" | "center"; rowId: string }
}
export type Equipment = z.output<typeof equipment>
export type BillRow = z.output<typeof billRow>
export type Rate = z.output<typeof rate>
export type Report = z.output<typeof report>
export type ReportItem = z.output<typeof reportItem>
export type Reference = z.output<z.ZodObject<typeof reference>>
