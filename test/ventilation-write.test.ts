import assert from "node:assert/strict"
import { mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { Archive } from "../src/adapters/iaz/archive.js"
import { iazAdapter } from "../src/adapters/iaz/index.js"
import { calibrationFile } from "../src/adapters/profile.js"
import type { Segment } from "../src/contracts/model.js"
import type { Calibration } from "../src/contracts/ports.js"
import { projectDiff } from "../src/domain/project-diff.js"
import { cleanEquipment, testClip, ventilationFixture } from "./support/ventilation.js"

function calibrated(): Calibration {
  return { baseline: cleanEquipment(), template: ventilationFixture(undefined, true),
    clips: [{ area: "夹层", stream: testClip }], handles: new Map([["first", "FE"], ["turn", "FF"]]) }
}

const duct: Segment = { id: "first", group: "送风管", sheet: "夹层", size: [200, 150],
  kind: "duct", from: [1500, 400], to: [3500, 400] }
const elbow: Segment = { ...duct, id: "turn", from: [3500, 400], center: [3500, 900], to: [4000, 900], sweep: 90 }
const drain: Segment = { kind: "pipe", diameter: 32, id: "condensate", sheet: "夹层", group: "排水",
  from: [500, 300], to: [500, 956] }

test("从独立标定样本写入新直段、弧段和水管，删掉风管后保留水管和原设备", () => {
  const sample = calibrated()
  const base = iazAdapter.read(sample.baseline)
  const output = iazAdapter.revise(sample.baseline, { add: [duct, elbow, drain] }, sample)
  const model = iazAdapter.read(output)
  assert.ok(model.capabilities.readLines)
  assert.equal(model.lines.length, 3)
  assert.deepEqual(model.rows[0], base.rows[0])
  assert.equal(model.rows.find(r => r.name === "送风管")?.quantity, "1.95")
  assert.equal(model.rows.find(r => r.name === "排水")?.quantity, "0.66")
  const arc = model.lines.find(line => line.sweep)
  assert.deepEqual(arc?.center, elbow.center)
  assert.ok(new Archive(output).names().includes(testClip))
  const ids = model.lines.filter(s => s.kind === "duct").map(s => s.id)
  const pipeOnly = iazAdapter.revise(output, { remove: ids }, sample)
  assert.ok(!new Archive(pipeOnly).names().includes(testClip))
  const one = iazAdapter.read(pipeOnly)
  assert.equal(one.lines.length, 1)
  assert.equal(one.lines[0].kind, "pipe")
  const restored = iazAdapter.revise(pipeOnly, { add: [duct, elbow] }, sample)
  assert.deepEqual(projectDiff(model, iazAdapter.read(restored)).items, [])
  const clean = iazAdapter.revise(restored, { remove: model.lines.map(s => s.id) }, sample)
  assert.deepEqual(projectDiff(iazAdapter.read(clean), base).items, [])
})

test("不接受底图、登记流、截面、层数或节点与当前系统不对应的标定", () => {
  const sample = calibrated()
  function add(input: Partial<Calibration>, segment = duct) {
    return () => iazAdapter.revise(sample.baseline, { add: [segment] }, { ...sample, ...input })
  }
  assert.throws(add({ baseline: cleanEquipment("elsewhere") }), /底图/)
  assert.throws(add({ clips: [{ area: duct.sheet, stream: "payload" }] }), /分区/)
  assert.throws(add({ handles: new Map() }), /句柄/)
  assert.throws(add({}, { ...duct, size: [600, 500] }), /截面/)
  assert.throws(add({}, { ...duct, repeat: 2 }), /倍数/)
  assert.throws(add({ template: ventilationFixture("reverse", true) }), /节点|连接/)
  assert.throws(add({ template: ventilationFixture("root", true) }), /节点|分支/)
  assert.throws(add({ template: ventilationFixture("drawing", true) }), /位置/)
  assert.throws(add({ template: ventilationFixture("dimension", true) }), /连接/)
})

test("从两个本地工程匹配分区底图，标定文件只保存文件引用、指纹与分区配对", t => {
  const dir = mkdtempSync(join(tmpdir(), "calibration-"))
  const a = "before.iAz", b = "after.iAz"
  const input = calibrated()
  writeFileSync(join(dir, a), input.baseline)
  writeFileSync(join(dir, b), input.template)
  t.after(() => {
    for (const path of [a, b]) unlinkSync(join(dir, path))
    rmdirSync(dir)
  })
  const profile = calibrationFile(dir, a, b)
  assert.deepEqual(profile.clips, input.clips)
  assert.equal(profile.baseline.file, a)
  assert.equal(profile.template.file, b)
  assert.match(profile.template.sha256, /^[a-f0-9]{64}$/)
  assert.throws(() => calibrationFile(dir, b, a))
})
