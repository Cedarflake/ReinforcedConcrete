import type { LineChanges, Model, ReportRow } from "../contracts/model.js"
import { keyOf, normalize } from "./takeoff.js"
import type { Takeoff } from "./takeoff.js"

export function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical)
  if (value && typeof value === "object")
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([k, v]) => [k, canonical(v)]))
  return value
}

function byKey<T extends ReportRow>(rows: T[]) {
  const index = new Map<string, T>()
  for (const row of rows) {
    const key = keyOf(row)
    if (index.has(key)) throw new Error("同一平面和规格出现重复汇总行，请先确认计量范围")
    index.set(key, row)
  }
  return index
}

function paired<T, U, R>(left: Map<string, T>, right: Map<string, U>, fn: (a: T | undefined, b: U | undefined) => R) {
  return [...new Set([...left.keys(), ...right.keys()])].map(k => fn(left.get(k), right.get(k)))
}

export function reconcile(groups: Takeoff["groups"], report?: ReportRow[]) {
  if (!report?.length) throw new Error("没有对照报表")
  const rows = paired(byKey(groups), byKey(report), (a, b) => {
    const { sheet, kind, spec } = a ?? b ?? missing()
    const comparable = a && b && a.unit === b.unit
    const delta = comparable ? normalize(a.quantity - b.quantity) : null
    const status = !a ? "missingModel" : !b ? "missingReport" : !comparable ? "unitMismatch" : delta ? "different" : "matched"
    return { sheet, kind, spec, status, model: a?.quantity ?? null, modelUnit: a?.unit ?? null,
      report: b?.quantity ?? null, reportUnit: b?.unit ?? null, delta }
  })
  return { checked: rows.length, matched: rows.filter(r => r.status === "matched").length, rows }
}

export function compare(before: Takeoff, after: Takeoff) {
  const index = (model: Takeoff) => new Map(model.lines.map(line => [line.id, line]))
  const counts = { added: 0, removed: 0, modified: 0, unchanged: 0 }
  const changes = paired(index(before), index(after), (a, b) => {
    const status = !a ? "added" : !b ? "removed" :
      JSON.stringify(canonical(a)) === JSON.stringify(canonical(b)) ? "unchanged" : "modified"
    counts[status]++
    if (status === "unchanged") return null
    return { id: (a ?? b ?? missing()).id, status, before: a ?? null, after: b ?? null }
  }).filter(change => change !== null)
  const groups = paired(byKey(before.groups), byKey(after.groups), (a, b) => {
    const { sheet, kind, spec, unit } = a ?? b ?? missing()
    return { sheet, kind, spec, unit, before: a?.quantity ?? 0, after: b?.quantity ?? 0,
      delta: normalize((b?.quantity ?? 0) - (a?.quantity ?? 0)) }
  }).filter(g => g.delta !== 0)
  return { counts, groups, changes }
}

export function edit(model: Model, { add = [], replace = [], remove = [] }: LineChanges): Model {
  const requested = [...add.map(x => x.id), ...replace.map(x => x.id), ...remove]
  if (!requested.length || new Set(requested).size !== requested.length) throw new Error("请逐段指定一次改动")
  const lines = new Map(model.segments.map(s => [s.id, s]))
  for (const id of remove) if (!lines.delete(id)) throw new Error("找不到需要移除的管段 " + id)
  for (const s of replace) {
    if (!lines.has(s.id)) throw new Error("找不到需要替换的管段 " + s.id)
    lines.set(s.id, s)
  }
  for (const s of add) {
    if (lines.has(s.id)) throw new Error("已有同名管段 " + s.id)
    lines.set(s.id, s)
  }
  return { ...model, segments: [...lines.values()] }
}

function missing(): never {
  throw new Error("缺少需要对比的记录")
}
