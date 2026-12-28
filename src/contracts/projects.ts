import { z } from "zod"

import { edits, id, integer, kind, section, text } from "./model.js"
import { fingerprint, page } from "./operations.js"

export const fileName = text(210).describe("工程目录内的文件名，不带路径。")
export const rowEdit = z.strictObject({
  rowId: text(480), area: text(256),
  set: z.strictObject({
    name: text(120).optional(), category: text(64).optional(), specification: text(120).optional(),
    unit: text(16).optional(), multiplier: integer(1, 99).optional(), includeInSummary: z.boolean().optional(),
  }),
})
export const projectChanges = z.strictObject({
  ...edits,
  resizeDucts: z.array(z.strictObject({ id, size: section })).min(1).max(100).optional(),
  updateRows: z.array(rowEdit).min(1).max(100).optional(),
})
const selection = { file: fileName, expectedSha256: fingerprint.optional() }
const query = {
  ...selection, ...page, tableId: text(160).optional(), rowId: text(480).optional(),
  area: text(256).optional(), contains: text(96).optional(),
}
export const projectArgs = {
  inspect: z.strictObject(selection),
  rows: z.strictObject({ ...query, rowNumber: integer(1, 100000).optional() }),
  lines: z.strictObject({ ...query, id: id.optional(), kind: kind.optional() }),
  plan: z.strictObject({ file: fileName, expectedSha256: fingerprint, changes: projectChanges, ...page }),
  save: z.strictObject({ file: fileName, expectedSha256: fingerprint, expectedPlanId: fingerprint, changes: projectChanges.optional() }),
  diff: z.strictObject({
    before: fileName, after: fileName, beforeSha256: fingerprint.optional(), afterSha256: fingerprint.optional(), ...page,
  }),
}
export type ProjectChanges = z.output<typeof projectChanges>
export type RowEdit = z.output<typeof rowEdit>
