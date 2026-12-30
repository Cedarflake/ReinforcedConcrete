import { z } from "zod"

import { text } from "./model.js"
import type { Point } from "./model.js"
import { fingerprint, page } from "./operations.js"
import { fileRef, key, sizeFactor } from "./site.js"

const file = fileRef.refine(value => !value.includes("/"))
const pair = z.strictObject({ project: file, drawing: file })
const scale = z.strictObject({ drawing: file, mmPerUnit: z.number().positive().max(1e6) })
const chosenFrame = z.strictObject({ drawing: file, id: key, multiplier: sizeFactor })
const approvedTexts = z.array(text(120)).min(1).max(1000)
const approval = z.strictObject({ project: file, ruleId: key, texts: approvedTexts, verticalTexts: approvedTexts.optional() })

export const setupRequest = z.strictObject({
  files: z.array(file).min(1).max(32).optional(),
  scales: z.array(scale).max(32).default([]),
  pairs: z.array(pair).max(32).default([]),
  frames: z.array(chosenFrame).max(1000).default([]),
  approveLabels: z.array(approval).max(128).default([]),
  focus: z.strictObject({ file, section: z.enum(["frames", "layers", "rules", "areas"]), ...page }).optional(),
  save: z.boolean().default(false),
  expectedPlanId: fingerprint.optional(),
})
export type SetupRequest = z.output<typeof setupRequest>

export interface DrawingAnchor {
  handle: string
  layer: string
  text: string
  at: Point
}

export interface ModelLabel {
  handle: string
  layer: string
  style: string
  text: string
  height: number
  cell: number
  anchor: Point
  vertical: boolean
}

export interface ModelHints {
  listRule?: string
  rateRule?: string
  labels: ModelLabel[]
  warnings: string[]
}
