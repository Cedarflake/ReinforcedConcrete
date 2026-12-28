import { checked, project } from "../contracts/model.js"
import type { Model } from "../contracts/model.js"
import type { FormatAdapter, ProjectSnapshot, Quantity } from "../contracts/ports.js"
import { edit, reconcile } from "../domain/revisions.js"
import { keyOf, takeoff } from "../domain/takeoff.js"
import { readJson } from "./local.js"

function inspect(model: Model): ProjectSnapshot {
  const result = takeoff(model)
  if (model.report?.length) reconcile(result.groups, model.report)
  const rows: Quantity[] = result.groups.map((g, i) => ({
    rowId: keyOf(g), rowNumber: i + 1, tableId: "main", table: model.title,
    name: g.kind === "pipe" ? "水管" : "矩形风管", category: g.kind, area: g.sheet, specification: g.spec,
    unit: g.unit, quantity: String(g.quantity), expression: String(g.singleUnrounded) + " × " + g.repeat,
    multiplier: g.repeat, includeInSummary: true, editable: false,
  }))
  const ids = new Set(rows.map(r => r.rowId)), handles = new Set<string>()
  for (const item of model.equipment ?? []) {
    if (ids.has(item.id) || handles.has(item.handle)) throw new Error("计数行或设备句柄重复")
    ids.add(item.id)
    handles.add(item.handle)
    rows.push({
      rowId: item.id, rowNumber: rows.length + 1, tableId: "main", table: model.title,
      area: item.area, name: item.name, category: item.category ?? "", specification: item.specification,
      unit: item.unit, quantity: String(item.multiplier), expression: item.multiplier === 1 ? "1" : "1 × " + item.multiplier,
      multiplier: item.multiplier, position: item.position, handle: item.handle,
      editable: true, includeInSummary: item.includeInSummary,
    })
  }
  return {
    title: model.title, tables: [{ id: "main", title: model.title, rows: rows.length }],
    areas: [...new Set(rows.map(row => row.area))].map(name => ({ name, tableId: "main" })),
    rows,
    lines: result.lines.map(line => ({ ...line, rowId: keyOf(line), tableId: "main",
      area: line.sheet, specification: line.spec, lengthMm: line.netMm, includeInSummary: true, editable: true })),
    capabilities: {
      readRows: true, readLines: true, updateRows: !!model.equipment?.length, add: ["pipe", "duct"],
      replace: ["pipe", "duct"], remove: ["pipe", "duct"], notes: ["坐标与截面以毫米计量，圆弧使用有向角度。"],
    },
  }
}

export const jsonAdapter: FormatAdapter = {
  id: "json", label: "中性管线底稿", extensions: [".json"], maxBytes: 1024 * 1024,
  read: data => inspect(checked(project, readJson(data))),
  revise(data, changes) {
    if (changes.resizeDucts) throw new Error("中性底稿请用 replace 提交完整风管")
    const base = checked(project, readJson(data))
    const model = changes.add || changes.replace || changes.remove ? edit(base, changes) : base
    for (const { area, rowId, set } of changes.updateRows ?? []) {
      const item = model.equipment?.find(e => e.id === rowId && e.area === area)
      if (!item) throw new Error("计数点与分区不符，管段汇总行由几何计算得出")
      Object.assign(item, set)
    }
    inspect(checked(project, model))
    return new TextEncoder().encode(JSON.stringify(model) + "\n")
  },
}
