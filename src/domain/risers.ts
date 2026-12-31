import type { Riser } from "../contracts/site.js"
import { normalize } from "./takeoff.js"

interface Boundary {
  lowerFloor?: number
  upperFloor?: number
}

export function riserQuantities(r: Riser, range: Boundary) {
  const levels = [...r.levels].sort((a, b) => a.floor - b.floor)
  const from = range.lowerFloor === undefined ? 0 : levels.findIndex(l => l.floor === range.lowerFloor)
  const to = range.upperFloor === undefined ? levels.length - 1 : levels.findIndex(l => l.floor === range.upperFloor)
  if (from < 0 || to <= from) throw new Error("请核对立管的起止楼层 " + r.id)
  for (let i = 1; i < levels.length; i++) {
    const height = levels[i].elevationMm - levels[i - 1].elevationMm
    if (levels[i].floor === levels[i - 1].floor || height <= 0 || height > 1e7)
      throw new Error("立管楼层重复、标高顺序或单位异常 " + r.id)
  }
  if (r.referenceOnly && (r.count !== 1 || r.quota)) throw new Error("参考区段须按单处核量且不直接套价 " + r.id)
  if (r.changes && r.quota) throw new Error("变径立管须按管径分别选择定额 " + r.id)
  const changes = (r.changes ?? []).map(change => {
    const index = levels.findIndex(l => l.floor === change.floor)
    const floor = levels[index]
    const next = levels[index + 1]
    if (!floor || !next || change.offsetMm >= next.elevationMm - floor.elevationMm)
      throw new Error("变径点须落在起始楼层至下一登记楼面之间 " + r.id)
    return { ...change, elevationMm: normalize(floor.elevationMm + change.offsetMm) }
  }).sort((a, b) => a.elevationMm - b.elevationMm)
  let previous = levels[0].elevationMm, diameter = r.diameter
  for (const change of changes) {
    if (previous >= change.elevationMm || diameter === change.diameter || change.elevationMm >= levels[levels.length - 1].elevationMm)
      throw new Error("变径点重复、超出区段或管径未变 " + r.id)
    previous = change.elevationMm
    diameter = change.diameter
  }
  const groups = new Map<number, number>()
  const spans = levels.slice(from + 1, to + 1).map((end, i) => {
    const start = levels[from + i]
    const marks = changes.filter(c => c.elevationMm > start.elevationMm && c.elevationMm < end.elevationMm)
    const active = changes.findLast(c => c.elevationMm <= start.elevationMm)
    const cuts = [{ diameter: active?.diameter ?? r.diameter, elevationMm: start.elevationMm }, ...marks]
    const sections = cuts.map(({ diameter, elevationMm: startMm }, j) => {
      const endMm = cuts[j + 1]?.elevationMm ?? end.elevationMm
      const heightMm = normalize(endMm - startMm)
      if (heightMm <= 0) throw new Error("管段没有正的竖向高度 " + r.id)
      const lengthM = normalize(heightMm * r.count / 1000)
      groups.set(diameter, normalize((groups.get(diameter) ?? 0) + lengthM))
      return { diameter, startMm, endMm, heightMm, lengthM }
    })
    return { start, end, heightMm: normalize(end.elevationMm - start.elevationMm), sections }
  })
  const lengthM = normalize((levels[to].elevationMm - levels[from].elevationMm) * r.count / 1000)
  if (Math.abs([...groups.values()].reduce((a, b) => a + b, 0) - lengthM) > 1e-6)
    throw new Error("分径长度与楼面高差不符 " + r.id)
  return { spans, changes, lengthM, groups: [...groups].map(([diameter, lengthM]) => ({ diameter, lengthM })) }
}
