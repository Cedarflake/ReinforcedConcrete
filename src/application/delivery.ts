import { z } from "zod"

import { text } from "../contracts/model.js"
import { fingerprint, operation } from "../contracts/operations.js"
import { key, reference } from "../contracts/site.js"
import { audit } from "./audit.js"
import { publicSource } from "./drawing-data.js"
import { summary } from "./models.js"
import { compareProjectReport } from "./reports.js"
import { checkSchedules, hasScheduleFields } from "./schedules.js"
import { requireValue, sameDigest } from "./site.js"
import type { Site } from "./site.js"
import { checkNative } from "./source-routes.js"

const query = z.strictObject({ ...reference, reportId: key.optional(), reportSha256: fingerprint.optional(),
  sheet: text(64).optional(), brief: z.boolean().optional(), details: z.boolean().optional(), locations: z.boolean().optional() })

function delivery(site: Site, args: z.output<typeof query>) {
  const doc = site.project(args)
  const belongs = (item: { source?: string; revision?: string; projectSha256?: string }) =>
    args.source === item.source && (!item.revision || args.revision === item.revision) &&
    (!item.projectSha256 || sameDigest(doc.sha256, item.projectSha256))
  const reports = site.profile.reports.filter(r => r.type === "quantities" && belongs(r))
  const exact = reports.filter(r => r.projectSha256 && r.sha256)
  const item = args.reportId ? requireValue(site.reports.get(args.reportId), "未找到所选报表") :
    exact.length === 1 ? exact[0] : reports.length === 1 ? reports[0] : undefined
  if (!item && (args.reportSha256 || args.sheet)) throw new Error("请同时指定要核对的报表")
  const report = item && { ...compareProjectReport(site, doc, item, args), paired: !!item.projectSha256 && !!item.sha256 }
  const verified = site.profile.nativeCopies.some(belongs) ? checkNative(site, doc) : undefined
  const native = verified && { ...verified, agreement: verified.verified ? "matched" : "different" }
  const views = site.profile.views.filter(belongs).map(v => {
    const bytes = site.ports.read(v, 12 * 1024 * 1024)
    const image = site.ports.image(bytes)
    return { id: v.id, title: v.title, sha256: site.digest(bytes), mimeType: image.mimeType,
      agreement: v.projectSha256 && v.sha256 ? "matched" : "unpaired" }
  })
  const result = site.profile.bill.length ? audit(site, { details: !!args.locations, limit: 100 }, doc) : undefined
  const schedules = checkSchedules(site, doc)?.summary
  const totals = summary(doc.model.rows)
  const pending: string[] = []
  if (!doc.model.capabilities.readLines || totals.unknown) pending.push("工程图形或计量状态未核定")
  if (!report) pending.push(reports.length ? "请按编号选一份报表" : "缺少工程量报表")
  else if (report.agreement !== "matched" || !report.paired) pending.push("报表内容、文件指纹或版本待核对")
  if (!native?.verified) pending.push("缺少一致的原生重存件")
  if (!views.length || views.some(v => v.agreement !== "matched")) pending.push("缺少与版本成对的截图")
  if (result?.summary.incompleteCodes) pending.push("清单设备和工程计数点未全部对应")
  if (schedules?.needsReview) pending.push("设备表、图纸位置或模型计数待核对")
  if (schedules && report && !hasScheduleFields(report)) pending.push("设备报表缺少分区、名称、规格或单位")
  if (result?.summary.scheduleDifferenceCodes.some(code => !schedules?.resolvedCodes.includes(code)))
    pending.push("图纸数量与设备表存在差异")
  if (!result || result.summary.different || result.summary.unverified || result.summary.flagged) pending.push("清单依据或未决特征待核对")
  return { source: publicSource(doc), sha256: doc.sha256, totalRows: doc.model.rows.length,
    lines: doc.model.lines.length, summary: { ...totals, groups: args.brief ? undefined : totals.groups },
    report, reportOptions: item ? undefined : reports.map(r => ({ id: r.id, title: r.title, sha256: r.sha256 })),
    native, views, schedules, bill: result?.summary, audit: args.brief || !args.details && !args.locations ? undefined : result,
    agreement: pending.length ? "needsReview" : "matched", pending }
}

export function deliveryOperations(site: Site) {
  return {
    check_delivery: operation(query, "核查所选工程与清单、图纸、原生重存件、报表及截图的版本和数量，列明缺项。",
      args => delivery(site, args)),
  }
}
