import type { ProjectLine, ProjectSnapshot, Quantity } from "../contracts/ports.js"
import { canonical } from "./revisions.js"
import { normalize } from "./takeoff.js"

type Entity = Quantity | ProjectLine
type State = "added" | "changed" | "removed"

export interface Difference {
  type: "row" | "line"
  id: string
  state: State
  before?: Entity
  after?: Entity
  delta?: number
}

export function projectDiff(before: ProjectSnapshot, after: ProjectSnapshot) {
  const items: Difference[] = []
  function compare<T extends Entity>(type: Difference["type"], left: T[], right: T[], key: (item: T) => string) {
    const a = new Map(left.map(item => [key(item), item]))
    const b = new Map(right.map(item => [key(item), item]))
    if (a.size !== left.length || b.size !== right.length) throw new Error("对象编号重复，无法逐项比较")
    const counts = { added: 0, removed: 0, changed: 0, unchanged: 0 }
    for (const id of new Set([...a.keys(), ...b.keys()])) {
      const old = a.get(id), next = b.get(id)
      const content = (item: T) => JSON.stringify(canonical({ ...item, rowNumber: undefined, editable: undefined, resizableTo: undefined }))
      if (old && next && content(old) === content(next)) {
        counts.unchanged++
        continue
      }
      const state = !old ? "added" : !next ? "removed" : "changed"
      counts[state]++
      const change: Difference = { id, type, state, before: old, after: next }
      if (old && next && "quantity" in old && "quantity" in next && old.unit === next.unit &&
        old.quantity.trim() && next.quantity.trim() && [old.quantity, next.quantity].every(v => Number.isFinite(Number(v))))
        change.delta = normalize(Number(next.quantity) - Number(old.quantity))
      items.push(change)
    }
    return counts
  }
  const rows = compare("row", before.rows, after.rows, r => r.rowId)
  const comparable = before.capabilities.readLines && after.capabilities.readLines
  const lines = compare("line", comparable ? before.lines : [], comparable ? after.lines : [], s => s.id)
  return { rows, lines, items }
}
