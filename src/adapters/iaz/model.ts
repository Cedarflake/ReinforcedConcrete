import type { ProjectLine, Quantity } from "../../contracts/ports.js"
import { ensure, field, guid, int, span, uuidAt, word } from "./codec.js"
import type { Drawing, Graphic } from "./drawing.js"
import { within } from "./drawing.js"
import type { Fields, SharedTable } from "./quantities.js"
import { quantity } from "./quantities.js"
import { baseExpression, checkPoint, multiplier, quantityText, readParent, readRecord, repeatFormula } from "./records.js"
import type { RecordOptions } from "./records.js"

export type Parent = ReturnType<typeof readParent>
export interface LinkedRow {
  original: Buffer
  parent?: Parent
  record: RecordOptions
  paths: Graphic[]
  item: Quantity
}

export interface Layout {
  drawing: Drawing
  table: SharedTable
  rows: LinkedRow[]
  lines: ProjectLine[]
  selection: string
  canRebuild: boolean
}

export function formula(path: Graphic) {
  const length = quantityText(path.cents)
  if (path.kind !== "duct") return length
  ensure(path.size, "缺少风管截面")
  return length + "*2*(" + path.size[0] / 1000 + "+" + path.size[1] / 1000 + ")"
}

function terms(paths: Graphic[]) {
  const counts = new Map<string, number>()
  for (const path of paths) {
    if (!path.included) continue
    const key = formula(path)
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return counts
}

export function calculate(paths: Graphic[], repeat: number) {
  const counts = terms(paths)
  const duct = paths[0].kind === "duct"
  const parts = [...counts].sort(([a], [b]) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0))
  const expression = parts.map(([term, n]) => (duct ? "(" + term + ")" : term) + (n > 1 ? "*" + n : "")).join("+")
  let units = 0
  for (const path of paths) {
    if (!path.included) continue
    const factor = path.size ? (path.size[0] + path.size[1]) * 2 : 1000
    units += path.cents * factor
  }
  ensure(expression && Number.isSafeInteger(units * repeat), "计算式为空或数量超出上限")
  const single = quantityText(Math.round(units / 1000))
  const amount = quantityText(Math.round(units * repeat / 1000))
  return { expression: repeatFormula(expression, repeat), single, amount }
}

function validateFormula(row: Fields, paths: Graphic[]) {
  const n = multiplier(row.Jss)
  const duct = paths[0].kind === "duct"
  const value = baseExpression(row.Jss, n)
  const expected = terms(paths)
  for (const token of value.split(duct ? /\+(?=\()/ : /\+/)) {
    const parsed = duct ? /^\(([\d.]+\*2\*\([\d.]+\+[\d.]+\))\)(?:\*([1-9]\d{0,4}))?$/.exec(token)
      : /^(\d+(?:\.\d{1,2})?)(?:\*([1-9]\d{0,4}))?$/.exec(token)
    ensure(parsed, "计算式不属于已支持的管段分组规则")
    const left = (expected.get(parsed[1]) ?? 0) - Number(parsed[2] ?? 1)
    ensure(left >= 0, "分段长度与记载的计算式不符")
    expected.set(parsed[1], left)
  }
  ensure([...expected.values()].every(q => q === 0), "计算式缺少图形对应的长度")
  const { amount, single } = calculate(paths, n)
  ensure(row.Gcl === amount, "共享工程量与逐段复算不一致")
  return single
}

function rowHeader(bytes: Buffer, pos: number, row: Fields, ordinal: number) {
  ensure(int(bytes, pos) === 1029 && uuidAt(bytes, pos + 14) === guid(row.UniqueID) &&
    word(bytes, pos + 30) === 0x301 && int(bytes, pos + 32) === ordinal, "工程行与共享表顺序或编号不一致")
  const depth = int(bytes, pos + 36)
  const [, next] = field(bytes, pos + 54)
  const [, end] = field(bytes, next)
  const number = int(bytes, end + 4)
  const [, a] = field(bytes, end + 14)
  const [system, b] = field(bytes, a + 6)
  const [, c] = field(bytes, b + 20)
  const [, d] = field(bytes, c + 2)
  const [grade] = field(bytes, d)
  return { depth, number, system, grade }
}

function asLine(path: Graphic, row: Quantity, repeat: number): ProjectLine {
  ensure(path.kind !== "point", "计数点不能作为直段")
  const diameter = /^DN(\d+)$/i.exec(row.specification)
  const line: ProjectLine = {
    id: path.id, rowId: row.rowId, tableId: row.tableId, area: row.area, sheet: row.area, kind: path.kind,
    group: row.name, specification: row.specification, from: path.from, to: path.to, repeat,
    lengthMm: path.length, storedM: path.cents / 100, includeInSummary: path.included, editable: false,
  }
  if (path.size) line.size = path.size
  if (diameter) line.diameter = Number(diameter[1])
  if (path.center) Object.assign(line, { center: path.center, sweep: path.sweep })
  return line
}

export function linkRows(table: SharedTable, drawing: Drawing): Layout {
  const { data, graphics, systems, areas } = drawing
  const buckets = new Map<number, Graphic[]>()
  for (const path of graphics) {
    const bucket = buckets.get(path.row) ?? []
    bucket.push(path)
    buckets.set(path.row, bucket)
  }
  const count = int(data, drawing.records - 4)
  const rows: LinkedRow[] = [], lines: ProjectLine[] = []
  const known = new Set<string>()
  let cursor = drawing.records, current: Parent | undefined
  let observed = 0, canRebuild = true
  for (const [i, row] of table.records.entries()) {
    if (word(data, cursor + 30) === 0x605) {
      current = readParent(data, cursor)
      ensure(!known.has(current.id), "分区父项编号重复")
      known.add(current.id)
      cursor += current.size
      observed++
    }
    const ordinal = i + 1
    const head = rowHeader(data, cursor, row, ordinal)
    const { number, depth, system, grade } = head
    const paths = buckets.get(number)
    ensure(paths?.length && paths.every(g => g.kind === paths[0].kind), "工程行未找到匹配的图形分组")
    buckets.delete(number)
    const kind = paths[0].kind
    const indices = paths.map(p => p.serial)
    ensure([1, 2].includes(depth) && (depth === 1 || current?.name === row.Qy), "工程行和分区父项不一致")
    if (depth === 1) current = undefined
    const item = quantity(table, row, ordinal)
    const n = multiplier(row.Jss)
    item.multiplier = n
    const options: RecordOptions = { row, ordinal, ...head, indices, kind }
    if (kind === "point") {
      checkPoint(row)
      ensure(paths.length === 1 && !system && !grade, "计数项绑定的图形数量或属性异常")
      item.handle = paths[0].handle
      item.position = paths[0].from
      item.editable = true
    } else {
      const area = areas.find(a => a.name === row.Qy)
      ensure(area && paths.every(s => within(area, s.from) && within(area, s.to)), "管段不在所属分区内")
      if (kind === "duct") {
        ensure(row.Dw === "m2" && systems.get(system)?.name === row.Qy &&
          paths.every(p => p.system === system && p.size?.join("×") === row.Gg), "风管系统、截面或区域不符")
      } else ensure(row.Dw === "m" && !system && !grade, "手绘长度项含有未识别的属性")
      options.single = validateFormula(row, paths)
      for (const path of paths) lines.push(asLine(path, item, n))
    }
    const { size, included, view } = readRecord(data, cursor, options)
    item.includeInSummary = included
    const original = span(data, cursor, size)
    rows.push({ original, parent: current, paths, item, record: { ...options, view, included } })
    canRebuild &&= number === ordinal
    cursor += size
    observed++
    ensure(!known.has(item.rowId), "工程行编号冲突")
    known.add(item.rowId)
  }
  const [selection, end] = field(data, cursor)
  ensure(observed === count && buckets.size === 0 && (!selection || known.has(guid(selection))) &&
    data.length - end === 11 && int(data, data.length - 8) === -1, "工程行存在未处理的关联或扩展字段")
  return { drawing, table, rows, lines, selection, canRebuild }
}
