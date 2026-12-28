import { z } from "zod"

import { integer, text } from "./model.js"
import { fingerprint, page } from "./operations.js"
import { bounds, handle, key, placed } from "./site.js"

export const textEdits = z.array(z.strictObject({
  handle, before: text(1024), after: text(512), index: integer(0, 10000000).optional(),
})).min(1).max(100)
export const drawingQuery = z.strictObject({
  source: key, draft: fingerprint.optional(), layer: text(256).optional(), kind: text(64).optional(),
  handle: handle.optional(), handles: z.array(handle).min(1).max(100).optional(),
  paths: z.array(placed).min(1).max(100).optional(), block: text(256).optional(), rootHandle: handle.optional(),
  contains: text(512).optional(), engine: z.enum(["auto", "dwg"]).optional(), placed: z.boolean().optional(),
  crossing: z.boolean().optional(), visibleOnly: z.boolean().optional(), bounds: bounds.optional(), ...page,
})
export type DrawingQuery = z.output<typeof drawingQuery>
export type TextEdits = z.output<typeof textEdits>
export const editFile = z.strictObject({ source: key, sha256: fingerprint, edits: textEdits })
const xyz = z.array(z.number()).min(2).max(3)
const arc = z.object({ radius: z.number().positive(), angle: z.number(), sweep: z.number() })
const geometry = z.object({
  at: xyz.nullish(), start: xyz.nullish(), end: xyz.nullish(), center: xyz.nullish(), worldArc: arc.nullish(),
  rotation: z.number().nullish(), height: z.number().nullish(), closed: z.boolean().optional(), pointsTruncated: z.boolean().optional(),
  points: z.array(z.object({ at: xyz, definitionBulge: z.number().optional() })).nullish(),
})
export const nativeEntity = z.object({
  handle, chain: z.array(handle), kind: z.string(), layer: z.string(), value: z.string().nullish(),
  geometry: geometry.nullish(), visible: z.boolean(), plottable: z.boolean(), truncated: z.boolean().optional(),
})
export type NativeEntity = z.output<typeof nativeEntity>
