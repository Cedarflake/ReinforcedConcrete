import type { Point } from "../../contracts/model.js"
import type { RowEdit } from "../../contracts/projects.js"
import { encode, ensure, field, floats, guid, int, ints, join, span, text, u16, uuidAt, uuidBytes, word } from "./codec.js"
import type { Fields } from "./quantities.js"

const blank = Buffer.alloc
export const repeatFormula = (term: string, n: number) => n === 1 ? term : "(" + term + ")*" + n + "[倍数]"
export function multiplier(formula: string) {
  const match = /\)\*([1-9]\d{0,2})\[倍数\]$/.exec(formula)
  if (!match) return 1
  const count = Number(match[1])
  ensure(count > 1 && count <= 500, "计量倍数超出范围")
  return count
}
export function baseExpression(formula: string, n: number) {
  if (n === 1) return formula
  const suffix = ")*" + n + "[倍数]"
  ensure(formula.startsWith("(") && formula.endsWith(suffix), "计算式中的倍数不符")
  return formula.slice(1, -suffix.length)
}

export function quantityText(cents: number) {
  ensure(Number.isSafeInteger(cents) && cents >= 0, "工程量超出可用精度")
  return String(cents / 100)
}

export interface RecordOptions {
  row: Fields
  ordinal: number
  number: number
  indices: number[]
  depth: number
  kind: "point" | "pipe" | "duct"
  view?: Buffer
  included?: boolean
  system?: string
  grade?: string
  single?: string
}

export function record(options: RecordOptions) {
  const { row, ordinal, number, kind, indices, depth, view = blank(24), included = true } = options
  const repeat = multiplier(row.Jss)
  const amount = Number(row.Gcl)
  ensure(Number.isFinite(amount) && amount >= 0 && view.length === 24, "记录数量或视图数据无效")
  const duct = kind === "duct"
  const value = floats(amount)
  const suffix = text(repeatFormula("", repeat))
  const single = options.single ?? (kind === "point" ? "1" : quantityText(Math.round(amount * 100 / repeat)))
  const type = duct ? 16 : kind === "point" ? 8 : 0
  const unit = duct
    ? join(text("B*2*(L+W)"), u16(0), ints(30), text(row.Cz), text(" 微压"))
    : join(text("B"), blank(10))
  const tail = duct ? join(blank(94), text("通风空调工程"), blank(36)) : blank(132)
  return join(ints(1029, 0, type), u16(1), uuidBytes(row.UniqueID), u16(0x301), ints(ordinal, depth, 0, 0, -1),
    u16(0), text(row.Flm), text(String(ordinal)), ints(0, number), blank(6), text(row.Qy),
    blank(6), text(options.system), ints(1008), blank(16), text(row.Xmmc), u16(0), text(row.Gg),
    text(options.grade), blank(4), text(row.Dw), value, blank(16), value,
    text(repeat === 1 ? "" : String(repeat)), blank(6), text(row.Jss), blank(4), unit, text(single),
    Buffer.from([included ? 0 : 1]), blank(8), suffix, suffix, blank(8), ints(indices.length, ...indices),
    view, blank(78), ints(1004), tail)
}

export function readRecord(bytes: Buffer, pos: number, options: RecordOptions) {
  const length = options.kind === "duct" ? 251 : 238
  for (const included of options.kind === "point" ? [true, false] : [true]) {
    const expected = record({ ...options, included })
    const size = expected.length
    if (pos + size > bytes.length) continue
    const view = span(bytes, pos + size - length, 24)
    view.copy(expected, size - length)
    if (span(bytes, pos, size).equals(expected)) return { view, included, size }
  }
  throw new Error("主模型与共享明细的属性、倍数或图形索引不匹配")
}

export function areaHeader(title: string, id: string, category = "") {
  return join(ints(1029, 0, 0), u16(1), uuidBytes(id), u16(0x0605), ints(0, 1, 0, 0, 1),
    u16(0x300), text(category), blank(6), ints(-1), blank(6), text(title), blank(8),
    ints(1008), blank(16), text(title), blank(199), ints(1004), blank(132))
}
export function readParent(bytes: Buffer, pos: number) {
  ensure(int(bytes, pos) === 1029 && word(bytes, pos + 30) === 0x605, "未识别的分区父项")
  const id = uuidAt(bytes, pos + 14)
  const [category, next] = field(bytes, pos + 54)
  const [name, end] = field(bytes, next + 16)
  const [label, after] = field(bytes, end + 28)
  ensure(label === name && !!name, "分区父项名称不一致")
  const size = after + 335 - pos
  const raw = span(bytes, pos, size)
  const standard = raw.equals(areaHeader(name, id, category))
  return { id, name, raw, size, standard }
}

export function viewFor(paths: Array<{ from: Point; to: Point }>) {
  const points = paths.flatMap(p => [p.from, p.to])
  const xs = points.map(p => p[0]), ys = points.map(p => p[1])
  const left = Math.min(...xs), right = Math.max(...xs), bottom = Math.min(...ys), top = Math.max(...ys)
  return floats((left + right) / 2, (bottom + top) / 2, Math.max(3200, (right - left) * 0.82, (top - bottom) * 1.25))
}

export function checkPoint(row: Fields) {
  const known = new Set(["UniqueID", "Xmmc", "Flm", "Gg", "Dw", "Gcl", "Jss", "Qy"])
  const n = Number(row.Gcl)
  ensure(Object.keys(row).every(k => known.has(k)) && row.Xmmc && row.Qy &&
    Number.isInteger(n) && n > 0 && n <= 99 && row.Jss === repeatFormula("1", n), "不是可编辑的单点计数记录")
}

export function revisePoint(row: Fields, included: boolean, change: RowEdit) {
  checkPoint(row)
  ensure(change.rowId === guid(row.UniqueID) && change.area === row.Qy, "待修改的工程行和分区不符")
  const { set } = change
  const amount = set.multiplier ?? Number(row.Gcl)
  const result: Fields = { UniqueID: row.UniqueID }
  const put = (key: string, value: string | undefined, max: number) => {
    if (!value) return
    ensure(encode(value).length <= max, "计数属性超出工程字段长度")
    result[key] = value
  }
  put("Xmmc", set.name ?? row.Xmmc, 120)
  put("Flm", set.category ?? row.Flm, 64)
  put("Gg", set.specification ?? row.Gg, 120)
  put("Dw", set.unit ?? row.Dw, 16)
  result.Gcl = String(amount)
  result.Jss = repeatFormula("1", amount)
  result.Qy = row.Qy
  const next = set.includeInSummary ?? included
  ensure(next !== included || JSON.stringify(row) !== JSON.stringify(result), "设备数量和属性没有变化")
  return { row: result, included: next }
}
