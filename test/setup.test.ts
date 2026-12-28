import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, readdirSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import type { TestContext } from "node:test"
import { fileURLToPath } from "node:url"
import { deflateSync } from "node:zlib"

import { z } from "zod"

import { createLocalSession } from "../runtime.js"
import { Archive } from "../src/adapters/iaz/archive.js"
import { encode, floats, ints, join as pack, text, u16 } from "../src/adapters/iaz/codec.js"
import { readJson } from "../src/adapters/local.js"
import { sourceProfile } from "../src/contracts/site.js"
import { archive, fixture } from "./support/fixture.js"
import { backup, exchange } from "./support/pricing.js"

const drawing = "plan.json", project = "hall.iAz"
const labels = [
  { handle: "B1", x: 100, y: 100, value: "FC-01" },
  { handle: "B2", x: 200, y: 200, value: "FC-02" },
  { handle: "B3", x: 100, y: 300, value: "FC-01" },
  { handle: "B4", x: 300, y: 250, value: "FC-01" },
]

function takeoff() {
  const origin = new Archive(fixture({ contents: { shapes: [], records: [], links: [], xml: "", background: "sample" } }))
  const files = new Map(origin.names().map(name => [name, origin.read(name)]))
  const data = labels.map(({ handle, x, y, value }) =>
    pack(u16(0x3e87), ints(1011), Buffer.alloc(5), Buffer.from([1]), Buffer.alloc(6), text(handle),
      ints(0), text("*Model_Space"), text("HVAC"), Buffer.alloc(14), text(value),
      floats(x * 10 + 100, y * 10 - 200), handle === "B4" ? floats(0, 1) : floats(1, 0), floats(90, 50), text("Standard")))
  const embedded = deflateSync(pack(ints(1011), Buffer.alloc(10), text("workshop.dwg"), ...data))
  files.set(Buffer.alloc(16, 1).toString("base64"), pack(ints(embedded.length), embedded))
  files.set("Ps_QdGclData", encode('<?xml version="1.0" encoding="gb2312"?>' +
    '<PsDataPacket><QdkId>清单2024</QdkId><DekId>安装定额</DekId></PsDataPacket>'))
  return archive(files)
}

function plan(input = labels) {
  return JSON.stringify({ entities: input.map(({ handle, x, y, value }) =>
    ({ path: handle, at: [x, y], text: value, kind: "Text", layer: "HVAC" })) })
}

function temporary(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "profile-"))
  const file = (name: string) => join(root, name)
  t.after(() => {
    for (const name of readdirSync(root)) unlinkSync(file(name))
    rmdirSync(root)
  })
  writeFileSync(file(project), takeoff())
  writeFileSync(file(drawing), plan())
  return { root, file, call: createLocalSession(root).project }
}

test("工程与原图按同句柄文字配准，确认后生成可移植配置，重开保持只读标注", t => {
  const { root, file, call } = temporary(t)
  writeFileSync(file("rates.CJZ"), exchange())
  writeFileSync(file("test.YBKX"), backup())
  const before = readdirSync(root)
  const result = call("setup_workspace", { focus: { file: project, section: "rules" } })
  assert.deepEqual(readdirSync(root), before)
  assert.deepEqual(result.skipped, [])
  assert.deepEqual(result.takeoff[0].paired, { drawing, offset: [100, -200], mmPerUnit: 10, matched: 4, maxErrorMm: 0 })
  assert.equal(result.takeoff[0].listRule, "清单2024")
  assert.equal(result.takeoff[0].rateRule, "安装定额")
  assert.equal(result.takeoff[0].rules[0].vertical, 1)
  assert.equal(result.drawings[0].layers[0].count, 4)
  assert.equal(result.detail?.count, 1)
  assert.equal(result.pricing.find(p => p.file === "rates.CJZ")?.compared[0].editionCheck, "match")
  assert.equal(result.pricing.find(p => p.file === "test.YBKX")?.compared[0].editionCheck, "unconfirmed")
  const approve = { save: true, expectedPlanId: result.planId }
  const saved = call("setup_workspace", approve).saved
  assert.ok(saved?.created)
  assert.equal(call("setup_workspace", approve).saved?.created, false)
  const profile = sourceProfile.parse(readJson(readFileSync(file(saved.file))))
  assert.equal(profile.root, undefined)
  assert.equal(profile.sources.length, 2)
  const reopened = createLocalSession(root, file(saved.file))
  const found = reopened.project("query_equipment_labels", { source: project })
  assert.equal(found.count, 4)
  assert.equal(found.counts.available, 0)
  assert.equal(reopened.project("list_sources").count, 2)
  assert.equal(reopened.call("list_projects").count, 2)
  assert.equal(reopened.project("query_pricing", { pricing: "rates.CJZ", unitId: "A1" }).totals.difference, 0)
  writeFileSync(file(saved.file), "other")
  assert.throws(() => call("setup_workspace", approve), /已占用/)
  assert.equal(readFileSync(file(saved.file), "utf8"), "other")
})

test("只开放已批准且原图位置一致的横排文字，保留其他型号及竖排标注", t => {
  const { root, file, call } = temporary(t)
  const base = call("setup_workspace")
  const ruleId = base.takeoff[0].rules[0].ruleId
  const approveLabels = [{ project, ruleId, texts: ["FC-01"] }]
  assert.throws(() => call("setup_workspace", { approveLabels: [{ project, ruleId, texts: ["UNKNOWN"] }] }), /横排/)
  assert.throws(() => call("setup_workspace", { approveLabels, save: true, expectedPlanId: base.planId }), /编号/)
  const preview = call("setup_workspace", { approveLabels })
  const saved = call("setup_workspace", { approveLabels, save: true, expectedPlanId: preview.planId }).saved
  assert.ok(saved)
  const inspect = createLocalSession(root, file(saved.file)).project
  const result = inspect("query_equipment_labels", { source: project, canMark: true })
  assert.deepEqual(result.items.map(r => r.handle), ["B1", "B3"])
  assert.equal(inspect("query_equipment_labels", { source: project }).count, 4)
  const mark = { source: project, expectedSha256: result.sha256,
    groups: [{ handles: ["B1"], name: "风机盘管", area: "夹层", text: "FC-01", category: "空调", multiplier: 1, unit: "台" }] }
  assert.equal(inspect("mark_equipment", mark).result.added, 1)
  writeFileSync(file(drawing), plan(labels.slice(1)))
  assert.throws(() => inspect("mark_equipment", mark), /指纹/)
  assert.throws(() => call("setup_workspace", { approveLabels }), /未与原图核对/)
})

test("多图匹配、共线、旋转、异常点、未知比例和过期预览不能静默选图", t => {
  const { file, call } = temporary(t)
  const original = call("setup_workspace")
  writeFileSync(file("copy.json"), plan())
  const ambiguous = call("setup_workspace")
  assert.equal(ambiguous.takeoff[0].candidates.length, 2)
  assert.equal(ambiguous.takeoff[0].paired, undefined)
  assert.equal(ambiguous.drawings[0].mmPerUnit, null)
  assert.equal(call("setup_workspace", { pairs: [{ project, drawing }] }).takeoff[0].paired?.drawing, drawing)
  const files = [project, drawing]
  assert.equal(call("setup_workspace", { files, scales: [{ drawing, mmPerUnit: 1 }] }).takeoff[0].paired, undefined)
  assert.throws(() => call("setup_workspace", { files, frames: [{ drawing, id: "x", multiplier: 1 }] }), /图号/)
  for (const points of [
    labels.map(p => ({ ...p, x: 1 })),
    labels.map(p => ({ ...p, x: -p.y, y: p.x })),
    labels.map(p => p.handle === "B4" ? { ...p, x: p.x + 0.1 } : p),
    labels.slice(0, 2),
  ]) {
    writeFileSync(file(drawing), plan(points))
    assert.equal(call("setup_workspace", { files }).takeoff[0].paired, undefined)
  }
  assert.throws(() => call("setup_workspace", { files, save: true, expectedPlanId: original.planId }), /编号/)
  assert.throws(() => call("setup_workspace", { files: ["../plan.json"] }), /格式/)
  assert.throws(() => call("setup_workspace", { files: [drawing, drawing] }), /重复/)
  assert.throws(() => call("setup_workspace", { save: true }), /编号/)
})

test("命令行向导以标准输入确认，保留异常文件，输出可重开的服务参数", t => {
  const { root, file } = temporary(t)
  writeFileSync(file("broken.iAz"), "not a project")
  const run = (value: object) => {
    const cli = fileURLToPath(new URL("../ruler.js", import.meta.url))
    const p = spawnSync(process.execPath, [cli, "--projects", root, "setup", "-"],
      { windowsHide: true, encoding: "utf8", input: JSON.stringify(value) })
    assert.equal(p.status, 0, p.stderr)
    return z.object({ planId: z.string(), profile: z.string().optional(), skipped: z.array(z.object({ file: z.string() })),
      server: z.object({ args: z.array(z.string()) }).optional() }).parse(JSON.parse(p.stdout))
  }
  const preview = run({})
  assert.deepEqual(preview.skipped, [{ file: "broken.iAz" }])
  const done = run({ save: true, expectedPlanId: preview.planId })
  assert.ok(done.profile)
  assert.deepEqual(done.server?.args.slice(1), ["--projects", root, "--profile", done.profile, "--stdio"])
  assert.equal(createLocalSession(undefined, done.profile).project("list_sources").count, 2)
})
