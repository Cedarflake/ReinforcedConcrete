import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import type { TestContext } from "node:test"
import { fileURLToPath } from "node:url"

import { createLocalSession } from "../runtime.js"
import { digest } from "../src/adapters/local.js"
import { openPricing } from "../src/adapters/pricing/index.js"
import { backup, equipmentItem, exchange, fees } from "./support/pricing.js"

const profile = fileURLToPath(new URL("../../examples/room/profile.json", import.meta.url))
const target = { pricing: "test.CJZ", unitId: "A1" }
function sample(t: TestContext, data = exchange()) {
  const dir = mkdtempSync(join(tmpdir(), "unit-bill-"))
  const file = join(dir, target.pricing)
  writeFileSync(file, data)
  t.after(() => {
    unlinkSync(file)
    rmdirSync(dir)
  })
  return { file, dir, call: createLocalSession(dir, profile).project }
}

test("同名单位工程按文件编号区分，按分部分项小计核对，不计措施", t => {
  const { call, file } = sample(t)
  const list = call("inspect_pricing", {})
  assert.equal(list.files?.count, 1)
  const header = call("inspect_pricing", { pricing: target.pricing, requiredEdition: "2013", limit: 1 })
  assert.ok("units" in header)
  assert.equal(header.units.count, 2)
  assert.equal(header.units.nextOffset, 1)
  assert.equal(header.editionCheck, "different")
  const before = digest(readFileSync(file))
  assert.equal(header.sha256, before)
  assert.equal(call("query_pricing", { ...target, expectedSha256: before }).totals.difference, 0)
  assert.equal(call("query_pricing", { ...target, search: "吊顶 FC-01" }).items[0].quantity, 2)
  assert.equal(call("query_pricing", { ...target, unitId: "B1" }).items[0].quantity, 7)
  assert.throws(() => call("query_pricing", { ...target, unitId: "通风" }), /单位工程编号/)
  const match = call("reconcile_pricing", { ...target, requiredEdition: "2024" })
  assert.equal(match.matched, 1)
  assert.equal(match.count, 0)
  assert.equal(match.editionCheck, "match")
  assert.equal(call("reconcile_pricing", { ...target, unitId: "B1" }).different, 1)
  assert.equal(digest(readFileSync(file)), before)
  assert.throws(() => call("inspect_pricing", { pricing: "../test.CJZ" }), /选择计价文件/)
  writeFileSync(file, exchange(equipmentItem + equipmentItem))
  assert.throws(() => call("query_pricing", { ...target, expectedSha256: before }), /已变化/)
  const repeated = call("reconcile_pricing", target)
  assert.equal(repeated.matched, 0)
  assert.equal(repeated.totals.duplicateCodes, 1)
  assert.equal(repeated.totals.difference, 160)
})

test("保留长编码、分部和多行特征，缺失合价不取费基数、不补零", t => {
  const item = '<清单项目 项目编码="0307010099011" 项目名称="排风&#13;&#10;风管" 计量单位="m²" 工程量="0" 总价措施取费基数="64">' +
    '<项目特征><特征明细 内容="矩形"/><特征明细 内容="钢板"/></项目特征></清单项目>'
  const { call } = sample(t, exchange(item))
  const result = call("query_pricing", target)
  assert.deepEqual(result.items[0], { row: 1, division: "风系统", code: "0307010099011", name: "排风 风管",
    unit: "m²", quantity: 0, features: "矩形\n钢板", expression: "", unitPrice: null, total: null })
  assert.equal(result.totals.lineSum, null)
  assert.equal(result.totals.difference, null)
  const comparison = call("reconcile_pricing", { ...target, show: "extra" })
  assert.equal(comparison.extra, 1)
  assert.equal(comparison.matched, 0)
  assert.equal(comparison.different, 1)
})

test("配置固定计价文件指纹，禁止静默切换为同名工程", t => {
  const { dir, file } = sample(t)
  const path = join(dir, "config.json")
  writeFileSync(path, JSON.stringify({ version: 1, pricing: [{ id: "base", file: target.pricing,
    sha256: digest(readFileSync(file)) }] }))
  try {
    const call = createLocalSession(undefined, path).project
    assert.equal(call("query_pricing", { ...target, pricing: "base" }).count, 1)
    writeFileSync(file, backup())
    assert.throws(() => call("query_pricing", { ...target, pricing: "base" }), /指纹/)
  } finally {
    unlinkSync(path)
  }
})

test("i20 文件仅返回版本和模板线索，未知结构、错误引用和非法数值拒绝读取", () => {
  const native = openPricing(backup(), "practice.ybkx")
  assert.equal(native.header.templateHint, "2013")
  assert.equal(native.header.edition, undefined)
  assert.equal(native.header.canWrite, false)
  assert.equal(native.header.canReadItems, false)
  assert.ok(!JSON.stringify(native.header).includes("本地"))
  assert.throws(() => native.bill("A1"), /CJZ/)
  assert.throws(() => openPricing(exchange(), "practice.iyst"))
  assert.throws(() => openPricing(Buffer.from("d0cf11e0a1b11ae1", "hex"), "sample.mbgx"), /旧式复合文档/)
  assert.equal(openPricing(backup("tag", "地区总承包"), "test.mbgx").header.version, "地区总承包")
  assert.throws(() => openPricing(backup("tag", "未知值"), "sample.mbgx"), /文档版本/)
  assert.throws(() => openPricing(exchange(undefined, s => s.replace("B1", "A1")), "test.cjz"), /重复引用/)
  assert.throws(() => openPricing(exchange(undefined, s => '<!DOCTYPE x>' + s), "test.cjz"), /XML/)
  assert.throws(() => openPricing(exchange(equipmentItem.replace('工程量="2"', '工程量="1e20"')), "test.cjz")
    .bill("A1"), /数值/)
  assert.throws(() => openPricing(exchange("<未知>" + equipmentItem + "</未知>"), "test.cjz").bill("A1"), /清单分组/)
})

test("MBGX 的版本字段允许附加前缀，模板和名称都不替代工程的实选清单规则", t => {
  const { dir, call } = sample(t)
  const path = join(dir, "24清单.mbgx")
  writeFileSync(path, backup("sample-tag"))
  try {
    const info = call("inspect_pricing", { pricing: "24清单.mbgx", requiredEdition: "2024" })
    assert.ok("format" in info)
    assert.equal(info.format, "i20-template")
    assert.equal(info.templateHint, "2013")
    assert.equal(info.editionCheck, "unconfirmed")
    assert.equal(info.canWrite, false)
    const setup = call("setup_workspace", { files: ["24清单.mbgx"] })
    assert.equal(setup.pricing[0].templateHint, "2013")
    assert.equal(setup.takeoff.length, 0)
  } finally {
    unlinkSync(path)
  }
})

test("按单位工程复核分项、措施末级金额及汇总行，不重复计入其中项", t => {
  const { call } = sample(t, exchange(undefined, undefined, fees))
  const noSummary = call("query_pricing", target)
  assert.equal(noSummary.fees, undefined)
  const result = call("query_pricing", { ...target, includeFees: true, search: "不存在" })
  assert.equal(result.count, 0)
  assert.equal(result.totals.lineSum, 160)
  const table = result.fees
  assert.ok(table)
  assert.equal(table.fixed?.items, 2)
  assert.equal(table.fixed?.difference, 0)
  assert.equal(table.measured?.lineSum, 10.1)
  assert.equal(table.formulasChecked, 4)
  assert.equal(table.taxRowsChecked, 1)
  const tax = table.rows.find(row => row.symbol === "T")
  assert.equal(tax?.taxDifference, 0)
  assert.equal(tax?.calculated, null)
  assert.equal(tax?.rate, 3)
  assert.equal(table.rows.at(-1)?.calculated, 183.44)
  assert.equal(table.rows.at(-1)?.difference, 0)
})

test("费用缺数、分币差异与重复行变量分别反馈", t => {
  const changes = fees.replace('综合合价="3.08"', "").replace('金额="183.44"', '金额="183.46"')
    .replace('行变量="T" 金额="5.34"', '行变量="T" 金额="5.33"')
  const { file, call } = sample(t, exchange(undefined, undefined, changes))
  const args = { ...target, includeFees: true }
  const table = call("query_pricing", args).fees
  assert.ok(table)
  assert.equal(table.measured?.difference, null)
  assert.equal(table.measured?.missingTotals, 1)
  assert.equal(table.rows.at(-1)?.difference, -0.02)
  assert.equal(table.rows.find(row => row.symbol === "T")?.taxDifference, -0.01)
  writeFileSync(file, exchange(undefined, undefined, fees.replace('行变量="F"', '行变量="B"')))
  assert.throws(() => call("query_pricing", args), /重复/)
  assert.equal(call("query_pricing", target).count, 1)
})
