import { z } from "zod"

import { text } from "../contracts/model.js"
import { fingerprint, operation, page } from "../contracts/operations.js"
import { pricingFormat } from "../contracts/pricing-file.js"
import { feeCheck } from "../domain/fees.js"
import { billTotals, compareBill } from "../domain/pricing-check.js"
import { checkedBill, selection } from "./bill.js"
import { paginate } from "./pagination.js"
import { distinct, requireValue } from "./site.js"
import type { Site } from "./site.js"

const id = text(210)
const ref = { pricing: id, expectedSha256: fingerprint.optional() }
const location = { ...ref, unitId: text(96) }
const requiredEdition = z.enum(["2008", "2013", "2024"]).optional()

function checkEdition(requested?: string, observed?: string) {
  if (!requested) return undefined
  if (!observed) return "unconfirmed"
  return observed === requested ? "match" : "different"
}

export function pricingFileOperations(site: Site) {
  const registered = distinct(site.profile.pricing, item => item.id, "计价文件编号")
  function catalog() {
    const files = [...registered.values()].map(value => ({ ...value, registered: true }))
    for (const { file } of site.ports.workspace?.candidates() ?? []) {
      if (pricingFormat(file) && !registered.has(file))
        files.push({ id: file, file, sha256: "", registered: false })
    }
    return files
  }

  function open(pricing: string, expected?: string) {
    const entry = requireValue(catalog().find(f => f.id === pricing), "请用 inspect_pricing 选择计价文件")
    const limit = 128 * 1024 * 1024
    const bytes = entry.registered ? site.ports.read(entry, limit) : site.writable().read(entry.file, limit)
    const sha256 = site.digest(bytes)
    if (expected && expected !== sha256) throw new Error("计价文件已变化，请重新核对版本和单位工程")
    const reader = site.ports.pricing(bytes, entry.file)
    const { units, ...meta } = reader.header
    return { reader, units, meta: { ...meta, pricing, sha256 } }
  }
  function load(args: { pricing: string; unitId: string; expectedSha256?: string; includeFees?: boolean }) {
    const { reader, meta } = open(args.pricing, args.expectedSha256)
    const bill = reader.bill(args.unitId, args.includeFees)
    const fees = args.includeFees ? feeCheck(bill) : undefined
    return { rows: bill.rows, unit: bill.unit, meta, fees, totals: billTotals(bill) }
  }

  return {
    inspect_pricing: operation(z.strictObject({ pricing: id.optional(), expectedSha256: fingerprint.optional(),
      requiredEdition, ...page }),
    "不传参数列计价文件。指定 pricing 查 i20 工程、备份或模板的版本提示或 CJZ 目录，requiredEdition 用于核对清单版本。", args => {
      if (!args.pricing) {
        if (args.expectedSha256 || args.requiredEdition) throw new Error("请先指定计价文件")
        return { files: paginate(catalog().map(item => ({ ...item, sha256: item.sha256 || undefined })), args) }
      }
      const { meta, units } = open(args.pricing, args.expectedSha256)
      const editionCheck = checkEdition(args.requiredEdition, meta.edition)
      return { ...meta, units: paginate(units, args), requiredEdition: args.requiredEdition, editionCheck }
    }),
    query_pricing: operation(z.strictObject({ ...location, code: text(200).optional(), search: text(160).optional(),
      includeFees: z.boolean().optional(), ...page }),
      "按 CJZ 单位工程编号查分部分项清单，保留原编码、特征、工程量和单价。合计按整个单位工程核对。includeFees 可复核措施和单位工程费用。", args => {
        const { rows, ...summary } = load(args)
        const words = args.search?.toLowerCase().split(/\s+/) ?? []
        const found = rows.filter(row => (!args.code || row.code === args.code) &&
          words.every(word => [row.division, row.code, row.name, row.features].some(s => s.toLowerCase().includes(word))))
        return { ...summary, ...paginate(found, args) }
      }),
    reconcile_pricing: operation(z.strictObject({ ...location, ...selection, ...page, requiredEdition,
      show: z.enum(["differences", "all", "extra"]).default("differences") }),
    "将本地清单与指定 CJZ 单位工程按完整编码核对名称、单位、量、特征。仅核对，原始价格与未决项分开列示。", args => {
      const local = checkedBill(site, args)
      const { rows, ...summary } = load(args)
      const { comparisons, extra, matched } = compareBill(local.rows, rows)
      const info = { ...summary, billSha256: local.sha256, local: local.rows.length, flagged: local.flagged,
        matched, different: comparisons.length - matched, extra: extra.length, requiredEdition: args.requiredEdition,
        editionCheck: checkEdition(args.requiredEdition, summary.meta.edition) }
      if (args.show === "extra") return { ...info, ...paginate(extra, args) }
      return { ...info, ...paginate(comparisons.filter(row => args.show === "all" || !row.matched), args) }
    }),
  }
}
