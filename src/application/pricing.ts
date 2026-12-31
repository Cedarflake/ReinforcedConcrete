import { z } from "zod"

import { text } from "../contracts/model.js"
import { operation, page } from "../contracts/operations.js"
import { key } from "../contracts/site.js"
import type { BillRow } from "../contracts/site.js"
import { basicUnit, price } from "../domain/pricing.js"
import { billData, checkedBill, selection, verifyInputs } from "./bill.js"
import { paginate } from "./pagination.js"
import { catalogRef, catalogReview, quotaQuery } from "./quota-catalog.js"
import { riserOperation } from "./risers.js"
import { requireValue } from "./site.js"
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
    measure_risers: riserOperation(site),
  }
}
