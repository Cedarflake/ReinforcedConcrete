import { z } from "zod"

import { integer, text } from "../contracts/model.js"
import { operation, page } from "../contracts/operations.js"
import { key, listOfIds } from "../contracts/site.js"
import type { BillRow } from "../contracts/site.js"
import { basicUnit, price } from "../domain/pricing.js"
import { normalize } from "../domain/takeoff.js"
import { billData, checkedBill, selection, verifyInputs } from "./bill.js"
import { selected } from "./drawing-data.js"
import { paginate } from "./pagination.js"
import { catalogRef, catalogReview, quotaQuery } from "./quota-catalog.js"
import { distinct, requireValue } from "./site.js"
import type { Site } from "./site.js"

function matchRate(site: Site, row: BillRow) {
  const lookup = (id: string) => requireValue(site.profile.rates.find(r => r.id === id), "定额台账缺少 " + id)
  if (row.quota) {
    const rate = lookup(row.quota)
    return { code: row.code, name: row.name, status: "bound", rate, estimate: price(rate, row.quantity, row.unit) }
  }
  const candidates = row.candidates?.map(lookup) ?? []
  return { code: row.code, name: row.name, status: candidates.length ? "candidate" : "unbound", candidates }
}

const floor = integer(-200, 1000).optional()
export function pricingOperations(site: Site) {
  return {
    build_boq: operation(z.strictObject({ ...selection, ...page }), "筛选本地清单，查重复编码、未决特征和专业汇总。", args => {
      const { rows, ...info } = billData(site, args)
      return { ...info, ...paginate(rows, args) }
    }),
    query_quota: operation(z.strictObject({ ...page, id: key.optional(), search: text(160).optional(),
      quantity: z.number().positive().max(1000000).optional(), unit: text(24).optional() }),
    "按编号或关键词查本地定额，指定工程量和基本单位时换算安装基价及材料用量。", args => {
      verifyInputs(site)
      if ((args.quantity !== undefined || args.unit) && (!args.id || args.quantity === undefined || !args.unit))
        throw new Error("试算请同时提供定额编号、工程量和基本单位")
      const search = args.search?.toLowerCase().split(/\s+/) ?? []
      const rates = site.profile.rates.filter(r => (!args.id || r.id === args.id) &&
        search.every(s => (r.id + " " + r.name + " " + r.unit).toLowerCase().includes(s)))
      if (args.id && !rates.length) throw new Error("未在登记台账中找到此定额")
      const items = paginate(rates.map(r => ({ ...r, baseUnit: basicUnit(r) })), args)
      return { ...items, matched: rates.length, estimate: args.quantity && args.unit ? price(rates[0], args.quantity, args.unit) : undefined }
    }),
    query_quota_catalog: quotaQuery(site),
    map_quota: operation(z.strictObject({ ...selection, ...page, ...catalogRef }),
    "按清单查定额，合计只含已绑定的基价。可指定登记的 catalog 核对章节、编码提示和子目编号范围。", args => {
      const { rows } = checkedBill(site, args)
      const catalog = catalogReview(site, args)
      const items = rows.map(row => {
        const lookup = catalog?.review(row)
        return { ...matchRate(site, row), ...(lookup && { lookup }) }
      })
      const counts = { bound: 0, candidate: 0, unbound: 0 }
      let cents = 0
      for (const item of items) {
        if (item.estimate) {
          counts.bound++
          cents += Math.round(item.estimate.base * 100)
          if (!Number.isSafeInteger(cents)) throw new Error("分项基价合计超出范围")
        } else if (item.candidates?.length) counts.candidate++
        else counts.unbound++
      }
      return { counts, base: cents / 100, ...(catalog && { catalogReview: catalog.summary }), ...paginate(items, args) }
    }),
    measure_risers: operation(z.strictObject({ ids: listOfIds.optional(), lowerFloor: floor, upperFloor: floor, ...page }),
      "按登记立管的楼层标高和根数逐层计算净高。可限定起止层，按台账换算安装基价。", args => {
        verifyInputs(site)
        const risers = site.profile.risers.filter(r => !args.ids || args.ids.includes(r.id))
        if (!risers.length || args.ids && risers.length !== args.ids.length) throw new Error("立管编号重复或未登记")
        const locations = new Map<string, string[]>()
        for (const r of risers) {
          if (!r.paths?.length) continue
          const source = requireValue(r.source, "立管路径缺少图纸来源")
          locations.set(source, [...locations.get(source) ?? [], ...r.paths])
        }
        for (const [source, paths] of locations) selected(site, site.open({ source }, "drawing"), paths)
        const rows = risers.map(r => {
          distinct(r.levels, l => String(l.floor), "立管楼层")
          const levels = [...r.levels].sort((a, b) => a.floor - b.floor)
          const from = args.lowerFloor === undefined ? 0 : levels.findIndex(l => l.floor === args.lowerFloor)
          const to = args.upperFloor === undefined ? levels.length - 1 : levels.findIndex(l => l.floor === args.upperFloor)
          if (from < 0 || to <= from) throw new Error("请核对立管的起止楼层 " + r.id)
          const spans = levels.slice(from + 1, to + 1).map((end, i) => {
            const start = levels[from + i]
            const heightMm = end.elevationMm - start.elevationMm
            if (!(heightMm > 0 && heightMm <= 1e7)) throw new Error("立管标高顺序或单位异常 " + r.id)
            return { start, end, heightMm }
          })
          const lengthM = normalize(spans.reduce((n, s) => n + s.heightMm, 0) * r.count / 1000)
          const rate = r.quota && requireValue(site.profile.rates.find(item => item.id === r.quota), "立管定额未登记")
          return { id: r.id, diameter: r.diameter, count: r.count, spans, lengthM, source: r.source, paths: r.paths,
            estimate: rate ? price(rate, lengthM, "m") : undefined }
        })
        const groups = new Map<number, number>()
        for (const r of rows) groups.set(r.diameter, normalize((groups.get(r.diameter) ?? 0) + r.lengthM))
        return { ...paginate(rows, args), lengthM: normalize(rows.reduce((n, r) => n + r.lengthM, 0)),
          groups: [...groups].map(([diameter, lengthM]) => ({ diameter, lengthM })) }
      }),
  }
}
