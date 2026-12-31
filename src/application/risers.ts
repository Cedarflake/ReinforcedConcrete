import { z } from "zod"

import { integer } from "../contracts/model.js"
import { operation, page } from "../contracts/operations.js"
import { key, listOfIds } from "../contracts/site.js"
import type { Entity } from "../contracts/site.js"
import { price } from "../domain/pricing.js"
import { checkRiserDrawing, riserPaths } from "../domain/riser-drawing.js"
import { riserQuantities } from "../domain/risers.js"
import { normalize } from "../domain/takeoff.js"
import { verifyInputs } from "./bill.js"
import { selected } from "./drawing-data.js"
import { paginate } from "./pagination.js"
import { requireValue } from "./site.js"
import type { Site } from "./site.js"

const floor = integer(-200, 1000).optional()
const query = z.strictObject({
  ids: listOfIds.optional(), system: key.optional(), lowerFloor: floor, upperFloor: floor, ...page,
})

export function riserOperation(site: Site) {
  return operation(query, "按楼层标高与变径偏移逐段计算，按管径汇总。仅供核查的区段须用 ids 或 system 单独选择。", args => {
    verifyInputs(site)
    const risers = site.profile.risers.filter(r => (!args.ids || args.ids.includes(r.id)) &&
      (!args.system || args.system === r.system) && (!r.referenceOnly || args.ids || args.system))
    if (!risers.length || args.ids && risers.length !== args.ids.length) throw new Error("立管编号重复、未登记或系统不符")
    if (new Set(risers.map(r => r.referenceOnly === true)).size > 1) throw new Error("参考区段请单独核量")
    if (new Set(risers.map(r => r.system)).size > 1) throw new Error("请选择同一系统的立管")
    const locations = new Map<string, Set<string>>()
    const lines = new Set<string>()
    for (const r of risers) {
      const paths = riserPaths(r)
      if (!paths.length) continue
      const source = requireValue(r.source, "立管路径缺少图纸来源")
      const list = locations.get(source) ?? new Set<string>()
      for (const p of paths) list.add(p)
      for (const line of r.trace?.lines ?? []) {
        const id = JSON.stringify([source, line.path])
        if (lines.has(id)) throw new Error("立管图线重复 " + line.path)
        lines.add(id)
      }
      locations.set(source, list)
    }
    const found = new Map<string, Map<string, Entity>>()
    const drawings = [...locations].map(([source, paths]) => {
      const doc = site.open({ source }, "drawing")
      found.set(source, selected(site, doc, [...paths]))
      return { source, sha256: doc.sha256, paths: paths.size }
    })
    const totals = new Map<number, number>()
    const rows = risers.map(r => {
      const measured = riserQuantities(r, args)
      const trace = checkRiserDrawing(r, found.get(r.source ?? "") ?? new Map(), measured.changes)
      const rate = r.quota && requireValue(site.profile.rates.find(item => item.id === r.quota), "立管定额未登记")
      for (const group of measured.groups) {
        totals.set(group.diameter, normalize((totals.get(group.diameter) ?? 0) + group.lengthM))
      }
      return { id: r.id, diameter: measured.groups.length === 1 ? measured.groups[0].diameter : undefined,
        count: r.count, ...measured, system: r.system, note: r.note, referenceOnly: !!r.referenceOnly,
        source: r.source, paths: riserPaths(r), trace, estimate: rate ? price(rate, measured.lengthM, "m") : undefined }
    })
    return { ...paginate(rows, args), lengthM: normalize(rows.reduce((n, r) => n + r.lengthM, 0)),
      system: rows[0].system, referenceOnly: rows[0].referenceOnly, drawings,
      groups: [...totals].map(([diameter, lengthM]) => ({ diameter, lengthM })) }
  })
}
