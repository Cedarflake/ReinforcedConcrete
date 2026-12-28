import { z } from "zod"

export const text = (max: number) => z.string().min(1).max(max)
  .regex(/^[^\u0000-\u001f\u007f]+$/u).refine(s => s.isWellFormed() && s.trim() === s)
export const integer = (min: number, max: number) => z.int().min(min).max(max)
export const id = text(48)
export const sheet = text(256)
export const group = text(120)
export const kind = z.enum(["pipe", "duct"])
const coord = z.number().min(-1e8).max(1e8)
// 同类型数对用单一 items 和固定长度发布，兼容不接受元组式 items 数组的客户端。
const pair = (unit: z.ZodType<number, number>) =>
  z.array(unit).length(2).transform(([a, b]): [number, number] => [a, b])
export const point = pair(coord)
const dim = integer(1, 50000)
export const section = pair(dim)
const distance = z.number().min(0).max(1e9)

export const segment = z.strictObject({
  id, sheet, group, kind, diameter: dim.optional(), size: section.optional(),
  repeat: integer(1, 500).optional(), from: point, to: point, center: point.optional(),
  sweep: z.number().gt(-360).lt(360).optional(),
  cuts: z.array(pair(distance)).max(32).optional(),
})
const report = z.strictObject({
  sheet, kind, spec: text(32), quantity: z.number().min(0).max(1e10), unit: z.enum(["m", "m²"]),
})
export const equipment = z.strictObject({
  id: text(128), area: sheet, handle: z.string().regex(/^[\da-fA-F]{1,16}$/).toUpperCase(), position: point, name: group, category: text(64).optional(),
  specification: text(120), unit: text(16), multiplier: integer(1, 500), includeInSummary: z.boolean().default(true),
  code: z.string().regex(/^\d{12}$/).optional(),
})
export const project = z.strictObject({
  title: text(80), equipment: z.array(equipment).max(3000).optional(), segments: z.array(segment).max(1200), report: z.array(report).max(1200).optional(),
})

export const edits = {
  add: z.array(segment).min(1).max(300).optional(),
  replace: z.array(segment).min(1).max(300).optional(),
  remove: z.array(id).min(1).max(300).optional(),
}
const change = z.strictObject(edits)
export type Point = z.output<typeof point>
export type Segment = z.output<typeof segment>
export type ReportRow = z.output<typeof report>
export type Model = z.output<typeof project>
export type LineChanges = z.output<typeof change>
export type LineKind = Segment["kind"]

export function checked<S extends z.ZodType>(schema: S, value: unknown): z.output<S> {
  const result = schema.safeParse(value)
  if (result.success) return result.data
  const path = result.error.issues[0]?.path.join(".")
  throw new Error((path || "输入") + " 格式或范围不正确")
}
