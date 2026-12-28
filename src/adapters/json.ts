import { checked, project } from "../contracts/model.js"
import type { Model } from "../contracts/model.js"
import type { FormatAdapter, ProjectSnapshot } from "../contracts/ports.js"
import { edit, reconcile } from "../domain/revisions.js"
import { keyOf, takeoff } from "../domain/takeoff.js"
import { readJson } from "./local.js"

function inspect(model: Model): ProjectSnapshot {
  const result = takeoff(model)
  if (model.report?.length) reconcile(result.groups, model.report)
  const rows = result.groups.map((g, i) => ({
    rowId: keyOf(g), rowNumber: i + 1, tableId: "main", table: model.title,
    name: g.kind === "pipe" ? "水管" : "矩形风管", category: g.kind, area: g.sheet, specification: g.spec,
    unit: g.unit, quantity: String(g.quantity), expression: String(g.singleUnrounded) + " × " + g.repeat,
    multiplier: g.repeat, includeInSummary: true, editable: false,
  }))
  return {
    title: model.title, tables: [{ id: "main", title: model.title, rows: rows.length }],
    areas: [...new Set(rows.map(row => row.area))].map(name => ({ name, tableId: "main" })),
    rows,
    lines: result.lines.map(line => ({ ...line, rowId: keyOf(line), tableId: "main",
      area: line.sheet, specification: line.spec, lengthMm: line.netMm, includeInSummary: true, editable: true })),
    capabilities: {
      readRows: true, readLines: true, updateRows: false, add: ["pipe", "duct"],
      replace: ["pipe", "duct"], remove: ["pipe", "duct"], notes: ["坐标与截面以毫米计量，圆弧使用有向角度。"],
    },
  }
}

export const jsonAdapter: FormatAdapter = {
  id: "json", label: "中性管线底稿", extensions: [".json"], maxBytes: 1024 * 1024,
  read: data => inspect(checked(project, readJson(data))),
  revise(data, changes) {
    if (changes.resizeDucts) throw new Error("中性底稿请用 replace 提交完整风管")
    if (changes.updateRows) throw new Error("中性底稿的汇总行由管段生成，请直接改管段")
    const model = edit(checked(project, readJson(data)), changes)
    inspect(checked(project, model))
    return new TextEncoder().encode(JSON.stringify(model) + "\n")
  },
}
