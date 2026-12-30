import assert from "node:assert/strict"
import { mkdtempSync, readdirSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import type { TestContext } from "node:test"

import { createLocalSession } from "../runtime.js"
import { digest } from "../src/adapters/local.js"
import { workbook } from "../src/adapters/tables.js"
import { sourceProfile } from "../src/contracts/site.js"

const note = "本组设备按各层平面展开计量"
const spec = "F-4", code = "030701009821", name = "通风机", unit = "台"
const main = { area: "标准层", sheet: "A-03", tag: "E1", title: "E2", body: "A1/1", marker: "B1" }
const other = { area: "设备定位", sheet: "B-03", tag: "E3", title: "E4", body: "A2/1", marker: "B2" }

function sample(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "schedule-"))
  t.after(() => {
    for (const file of readdirSync(dir)) unlinkSync(join(dir, file))
    rmdirSync(dir)
  })
  function file(target: string, data: unknown) {
    const bytes = data instanceof Uint8Array ? Buffer.from(data) : Buffer.from(JSON.stringify(data))
    writeFileSync(join(dir, target), bytes)
    return { file: target, sha256: digest(bytes) }
  }
  const body = (path: string, x: number) => ({ path, kind: "BlockReference", block: "FAN", at: [x, 7], layer: "F" })
  const text = (path: string, text: string, x = 0) => ({ path, kind: "Text", text, at: [x, 8], layer: "N" })
  const plan = { entities: [body(main.body, 4), body(other.body, 14), text("B1", spec, 4), text("B2", spec, 14),
    text("E1", main.sheet), text("E2", main.area), text("E3", other.sheet), text("E4", other.area)] }
  const table = { entities: [text("C1", spec), text("C2", "2"), text("C3", unit), text("C4", "D-01"),
    text("C5", "用电参数\n" + note), text("C6", "单相")] }
  const labels = [main, other].map(({ marker, area }, i) => ({
    handle: marker, text: spec, area, anchor: [4 + i * 10, 8], position: [4 + i * 10, 8],
  }))
  const model = { title: "试算", segments: [], equipment: labels.map((l, i) => ({
    id: "P" + i, handle: l.handle, name, specification: spec, unit, area: l.area, position: l.position,
    multiplier: i ? 1 : 3, includeInSummary: i === 0,
  })) }
  const profile = sourceProfile.parse({
    version: 1, sources: [{ id: "job", kind: "project", drawing: "plan", labels, offset: [0, 0], ...file("job.json", model) },
      { id: "plan", kind: "drawing", ...file("plan.json", plan) }, { id: "schedule", kind: "drawing", ...file("table.json", table) }],
    bill: [{ code, name, unit, trade: "air", quantity: 3, features: spec }],
    evidence: [{ code, source: "plan", sheet: main.sheet, area: main.area, schedule: 2,
      paths: [main.body], markerHandles: [main.marker], multiplier: 3, specification: spec }],
    schedules: [{ id: "fans", project: "job", code, name, specification: spec, unit,
      table: { source: "schedule", sheet: "D-01", tag: "C4", model: "C1", quantity: "C2", unit: "C3",
        parameters: ["C6"], planRule: { path: "C5", line: note } },
      positions: [{ ...main, multiplier: 3, block: "FAN", counterpart: { ...other, offset: [10, 0] } }] }],
    reports: [{ id: "report", source: "job", type: "quantities", projectSha256: digest(Buffer.from(JSON.stringify(model))),
      ...file("report.json", [{ name, area: main.area, specification: spec, unit, quantity: 3 }]) }],
  })
  const row = profile.schedules?.[0]
  assert.ok(row)
  function run() {
    file("profile.json", profile)
    return createLocalSession(dir, join(dir, "profile.json")).project
  }
  const source = { source: "job" }
  const check = () => run()("reconcile_schedule", { ...source, details: true })
  return { profile, model, plan, table, file, row, run, source, check }
}

test("跨图只计一次，保留设备表原数、原文、展开倍数和报表分组", t => {
  const { run, source } = sample(t)
  const call = run()
  const result = call("reconcile_schedule", { ...source, reportId: "report", details: true })
  assert.deepEqual(result.summary, { checked: 1, differences: 1, byPlan: 1, needsReview: 0, resolvedCodes: [code] })
  const item = result.items[0]
  assert.equal(item.schedule.quantity, 2)
  assert.equal(item.schedule.rule?.line, note)
  assert.equal(item.schedule.parameters?.[0].value, "单相")
  assert.deepEqual([item.planned, item.model, item.bill, item.delta, item.groups?.[0].quantity], [3, 3, 3, 1, 3])
  assert.equal(item.positions?.[0].counterpart?.included, false)
  const delivery = call("check_delivery", { ...source, brief: true })
  assert.equal(delivery.bill?.scheduleDifferences, 1)
  assert.ok(!delivery.pending.includes("图纸数量与设备表存在差异"))
  assert.ok(delivery.pending.length > 0)
})

test("缺少数量依据时仍报差额，摘半句或改表量不能通过", t => {
  const { row, check, file, table, profile } = sample(t)
  row.table.planRule = { path: "C5", line: "各层平面展开计量" }
  assert.throws(check, /整行原文/)
  delete row.table.planRule
  assert.equal(check().items[0].basis, "unresolved")
  assert.equal(check().summary.needsReview, 1)
  table.entities[1].text = "两台"
  Object.assign(profile.sources[2], file("table.json", table))
  assert.throws(check, /非负整数/)
  table.entities[1].text = "3"
  Object.assign(profile.sources[2], file("table.json", table))
  assert.match(check().items[0].issues.join(), /表量/)
})

test("设备表数量栏引用平面图时保留原文，不换算为零或重复统计差额", t => {
  const { row, check, file, table, profile } = sample(t)
  delete profile.evidence[0].schedule
  table.entities[1].text = "见平面布置"
  Object.assign(profile.sources[2], file("table.json", table))
  row.table.planReference = "见平面布置"
  const result = check()
  assert.equal(result.items[0].schedule.quantity, null)
  assert.equal(result.items[0].delta, null)
  assert.equal(result.items[0].basis, "reference")
  assert.equal(result.items[0].planned, 3)
  assert.equal(result.summary.differences, 0)
  row.table.planReference = "见其他图纸"
  assert.throws(check, /平面索引/)
})

test("跨图机体错位、标注重用和图签调换均被拦截", t => {
  const { row, check } = sample(t)
  const first = row.positions[0]
  const other = first.counterpart
  assert.ok(other)
  other.offset[0] = 11
  assert.throws(check, /未对齐/)
  other.offset[0] = 10
  other.marker = first.marker
  assert.throws(check, /标注重复/)
  other.marker = "B2"
  first.tag = "E3"
  assert.throws(check, /登记值/)
})

test("复图计入、清单错量、分区错配及失配报表不能由说明抵消", t => {
  const { row, model, file, profile, check, run, source } = sample(t)
  model.equipment[1].includeInSummary = true
  Object.assign(profile.sources[0], file("job.json", model))
  profile.bill[0].quantity = 2
  const selection = check().items[0]
  assert.equal(selection.status, "needsReview")
  assert.match(selection.issues.join(), /另一平面/)
  assert.match(selection.issues.join(), /清单单位或数量/)
  assert.throws(() => run()("reconcile_schedule", { ...source, reportId: "report" }), /报表不符/)
  row.positions[0].area = "屋顶层"
  assert.throws(check, /登记值/)
})

test("设备可以先核量后编码，不能凭未找到的编号返回空成功", t => {
  const { row, profile, source, run, check } = sample(t)
  delete row.code
  profile.bill = []
  profile.evidence = []
  const result = check()
  assert.equal(result.items[0].bill, undefined)
  assert.equal(result.summary.needsReview, 0)
  assert.throws(() => run()("reconcile_schedule", { ...source, ids: ["unknown"] }), /未登记/)
  assert.throws(() => run()("reconcile_schedule", { ...source, ids: ["fans", "fans"] }), /重复/)
  const mark = profile.sources[0].labels[0]
  mark.anchor = [1, 1]
  assert.match(check().items[0].issues.join(), /坐标/)
})

test("即使邻行数值相同，也核对取数位置与字段是否重复", t => {
  const { row, profile, table, file, check } = sample(t)
  row.table.rowTolerance = 0.25
  table.entities.push({ ...table.entities[1], path: "C7", at: [8, 9] })
  Object.assign(profile.sources[2], file("table.json", table))
  assert.equal(check().summary.byPlan, 1)
  row.table.quantity = "C7"
  assert.throws(check, /超出设备表登记行/)
  row.table.quantity = "C2"
  row.table.parameters = ["C2"]
  assert.throws(check, /重复引用/)
})

test("相同总量不能掩盖计数点偏移、缺点替代或清单指向另一规格", t => {
  const { profile, model, file, check } = sample(t)
  model.equipment[0].position = [9, 8]
  Object.assign(profile.sources[0], file("job.json", model))
  const shifted = check()
  assert.equal(shifted.items[0].model, 3)
  assert.match(shifted.items[0].issues.join(), /计数点与标注位置/)
  assert.equal(shifted.summary.byPlan, 0)
  assert.deepEqual(shifted.summary.resolvedCodes, [])
  model.equipment[0].handle = "B3"
  Object.assign(profile.sources[0], file("job.json", model))
  assert.match(check().items[0].issues.join(), /未登记/)
  model.equipment[0].handle = "B1"
  model.equipment[0].position = [4, 8]
  Object.assign(profile.sources[0], file("job.json", model))
  profile.evidence[0].specification = "F-5"
  assert.match(check().items[0].issues.join(), /未逐一对应/)
})

test("有同版指纹的缺列报表仍需补足设备分组依据", t => {
  const { profile, source, file, run } = sample(t)
  const table = workbook([{ sheet: "汇总", rows: [["构件名称", "规格型号", "单位", "工程量"], [name, spec, unit, 3]] }])
  Object.assign(profile.reports[0], file("partial.xlsx", table))
  const call = run()
  assert.throws(() => call("reconcile_schedule", { ...source, reportId: "report" }), /分区/)
  assert.throws(() => call("reconcile_schedule", { ...source, sheet: "汇总" }), /报表编号/)
  assert.ok(call("check_delivery", source).pending.some(message => message.includes("设备报表")))
})
