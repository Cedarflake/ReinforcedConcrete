import type { Point } from "../contracts/model.js"
import type { Entity, EquipmentSchedule } from "../contracts/site.js"

type Placement = EquipmentSchedule["positions"][number]
export type SheetLocation = Pick<Placement, "body" | "marker" | "sheet" | "tag" | "area" | "title">
export type Entities = ReadonlyMap<string, Entity>

function requireText(items: Entities, path: string, expected?: string) {
  const value = items.get(path)?.text?.trim()
  if (!value || items.get(path)?.block || expected !== undefined && value !== expected)
    throw new Error("图纸文字缺失或与登记值不符 " + path)
  return value
}

export function readScheduleRow(items: Entities, spec: EquipmentSchedule) {
  const { table } = spec
  const sheet = requireText(items, table.tag, table.sheet)
  const model = requireText(items, table.model, table.modelText ?? spec.specification)
  const unit = requireText(items, table.unit, table.unitText ?? spec.unit)
  const raw = requireText(items, table.quantity)
  const cells = [table.model, table.quantity, table.unit, ...(table.parameters ?? [])]
  if (new Set(cells).size !== cells.length) throw new Error("设备表字段重复引用同一单元格")
  const y = items.get(table.model)?.at[1]
  if (table.rowTolerance !== undefined && y !== undefined) {
    for (const path of cells) {
      const cell = items.get(path)
      if (!cell || Math.abs(cell.at[1] - y) > table.rowTolerance)
        throw new Error("单元格超出设备表登记行 " + path)
    }
  }
  if (table.planReference && table.planReference !== raw) throw new Error("设备表数量栏的平面索引已变更 " + table.quantity)
  if (!table.planReference && !/^\d{1,8}$/.test(raw)) throw new Error("设备表台数须为非负整数 " + table.quantity)
  const parameters = table.parameters?.map(path => ({ path, value: requireText(items, path) }))
  const rule = table.planRule
  if (rule && !requireText(items, rule.path).split(/\r?\n/).some(line => line.trim() === rule.line))
    throw new Error("设备表取量说明与登记的整行原文不符 " + rule.path)
  return { sheet, model, unit, raw, quantity: table.planReference ? null : Number(raw), parameters, rule }
}

function readPlacement(items: Entities, where: SheetLocation, block: string, specification: string) {
  requireText(items, where.tag, where.sheet)
  requireText(items, where.title, where.area)
  requireText(items, where.marker, specification)
  const body = items.get(where.body)
  const label = items.get(where.marker)
  if (!body || body.kind !== "BlockReference" || body.block !== block || !label)
    throw new Error("机体与登记图块不符 " + where.body)
  return { body, label }
}

export function translated(from: Point, to: Point, offset: Point, scale = 1) {
  return from.every((value, i) => Math.abs(value * scale + offset[i] - to[i]) <= 0.001)
}

export function checkPlacement(items: Entities, position: Placement, specification: string) {
  const { block, counterpart } = position
  const first = readPlacement(items, position, block, specification)
  if (!counterpart) return first
  const other = readPlacement(items, counterpart, block, specification)
  const { offset } = counterpart
  // A matching designation alone cannot establish the identity of a unit on another plan.
  if (counterpart.sheet === position.sheet || offset.every(n => n === 0) ||
    !translated(first.body.at, other.body.at, offset) || !translated(first.label.at, other.label.at, offset) ||
    Math.abs(Math.sin(((first.body.rotation ?? 0) - (other.body.rotation ?? 0)) / 2)) > 1e-7)
    throw new Error("另一张图的机体位置、方向或标注未对齐 " + counterpart.body)
  return { ...first, other }
}
