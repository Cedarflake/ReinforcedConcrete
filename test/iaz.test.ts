import assert from "node:assert/strict"
import { test } from "node:test"

import { Archive } from "../src/adapters/iaz/archive.js"
import { iazAdapter as format } from "../src/adapters/iaz/index.js"
import type { Segment } from "../src/contracts/model.js"
import { projectDiff } from "../src/domain/project-diff.js"
import { fixture } from "./support/fixture.js"
import { ventilationFixture } from "./support/ventilation.js"

function segment(shift = 0, sheet = "夹层"): Segment {
  return { id: "west-01", sheet, group: "排水", kind: "pipe", diameter: 25, repeat: 3,
    from: [shift + 400, shift + 100], to: [shift + 1510, shift + 100] }
}

test("两个工程按各自分区与坐标生成独立标识，图元、计算式与共享表同步", () => {
  const ids = new Set<string>()
  for (const [name, area, shift] of [["车间", "夹层", 0], ["厂房乙", "东区管廊", -74500]] as const) {
    const input = fixture({ name, area, shift })
    const original = Buffer.from(input)
    const base = format.read(input)
    assert.equal(base.title, name)
    assert.deepEqual(base.areas[0].min, [shift, shift])
    assert.deepEqual(base.capabilities.add, ["pipe"])
    const first = segment(shift, area)
    const next: Segment = { ...first, id: "west-02", from: first.to, to: [shift + 1510, shift + 1236] }
    const bytes = format.revise(input, { add: [first, next] })
    assert.deepEqual(bytes, format.revise(input, { add: [first, next] }))
    const read = format.read(bytes)
    assert.equal(read.rows.length, 1)
    assert.equal(read.rows[0].quantity, "6.75")
    assert.equal(read.rows[0].area, area)
    assert.equal(read.rows[0].specification, "DN25")
    assert.deepEqual(read.lines.map(line => line.storedM), [1.11, 1.14])
    for (const line of read.lines) {
      assert.equal(line.rowId, read.rows[0].rowId)
      assert.equal(line.tableId, base.tables[0].id)
      assert.equal(line.editable, true)
      ids.add(line.id)
    }
    const source = new Archive(input), result = new Archive(bytes)
    assert.deepEqual(source.names(), result.names())
    assert.deepEqual(source.read("payload"), result.read("payload"))
    assert.deepEqual(input, original)
    const reset = format.revise(bytes, { remove: read.lines.map(line => line.id) })
    assert.equal(projectDiff(base, format.read(reset)).items.length, 0)
  }
  assert.equal(ids.size, 4)
})

test("同长移位、换径分组和清空区域后重加保持段号，行号顺延不算改动", () => {
  const a = segment()
  const b: Segment = { ...a, id: "other", from: [300, 400], to: [300, 5100], diameter: 32 }
  const input = format.revise(fixture(), { add: [a, b] })
  const original = format.read(input)
  const id = original.lines[0].id
  const shifted: Segment = { ...a, id, from: [500, 300], to: [1610, 300] }
  const moved = format.revise(input, { replace: [shifted] })
  const diff = projectDiff(original, format.read(moved))
  assert.equal(diff.rows.unchanged, 2)
  assert.equal(diff.lines.changed, 1)
  const joined = format.read(format.revise(moved, { replace: [{ ...shifted, diameter: 32 }] }))
  assert.equal(joined.rows.length, 1)
  assert.equal(joined.rows[0].quantity, "17.43")
  assert.equal(joined.lines[0].id, id)
  const removed = format.revise(input, { remove: [id] })
  const less = projectDiff(original, format.read(removed))
  assert.equal(less.rows.removed, 1)
  assert.equal(less.rows.unchanged, 1)
  const restored = format.revise(removed, { add: [a] })
  assert.deepEqual(projectDiff(original, format.read(restored)).items, [])
})

test("拒绝分区错误、重叠、重复编号、混合倍数和未落实的扣长", () => {
  const a = segment()
  const file = format.revise(fixture(), { add: [a] })
  const base = { ...a, id: "new" }
  for (const invalid of [
    a, base, { ...base, from: a.to, to: a.from }, { ...base, from: [700, 100], to: [2000, 100] },
    { ...base, sheet: "东区" }, { ...base, to: [30000, 0] }, { ...base, to: [400, 102] },
    { ...base, from: a.to, to: [1510, 900], repeat: 4 }, { ...base, cuts: [[2, 3]] },
    { ...base, group: "🚧" }, { ...base, diameter: undefined },
  ] satisfies Segment[]) {
    assert.throws(() => format.revise(file, { add: [invalid] }))
  }
  assert.throws(() => format.revise(file, { replace: [base] }))
  assert.throws(() => format.revise(file, { remove: [base.id] }))
  assert.equal(format.read(file).lines.length, 1)
})

test("结构或比例不支持时只读共享表，索引损坏与含实体声明的文件直接拒绝", () => {
  for (const options of [{ scale: "1:100" }, { badStructure: true }]) {
    const file = fixture(options)
    const snapshot = format.read(file)
    assert.equal(snapshot.capabilities.readRows, true)
    assert.equal(snapshot.capabilities.readLines, false)
    assert.deepEqual(snapshot.capabilities.add, [])
    assert.throws(() => format.revise(file, { add: [segment()] }))
  }
  assert.throws(() => format.read(fixture({ corrupt: true })), /校验/)
  assert.throws(() => format.read(fixture({ doctype: true })), /声明/)
  assert.throws(() => format.read(fixture().subarray(0, 40)))
})

test("计数点、风管变径和新增直管可在同份副本核对，支持反向恢复", () => {
  const input = ventilationFixture()
  const source = format.read(input)
  assert.ok(source.capabilities.resizeDucts, source.capabilities.notes.join())
  const fan = source.rows[0]
  const path = source.lines[0]
  assert.deepEqual(path.resizableTo, [[1000, 250]])
  assert.deepEqual(fan.position, [765, 671])
  assert.equal(source.lines[2].resizableTo, undefined)
  const row = { rowId: fan.rowId, area: fan.area }
  const bytes = format.revise(input, {
    updateRows: [{ ...row, set: { name: "排风机", multiplier: 2, includeInSummary: false } }],
    resizeDucts: [{ id: path.id, size: [1000, 250] }], add: [segment()],
  })
  const copy = format.read(bytes)
  assert.equal(copy.rows[0].name, "排风机")
  assert.equal(copy.rows[0].includeInSummary, false)
  assert.deepEqual(copy.rows[0].position, fan.position)
  assert.deepEqual(copy.rows.map(r => r.quantity), ["2", "0.7", "5", "3.33"])
  const resized = copy.lines.find(line => line.id === path.id)
  const added = copy.lines.find(line => line.kind === "pipe")
  assert.ok(resized && added)
  assert.deepEqual(resized.size, [1000, 250])
  assert.deepEqual(resized.resizableTo, [[200, 150]])
  assert.deepEqual(resized.from, path.from)
  assert.deepEqual(resized.to, path.to)
  assert.equal(resized.rowId, source.rows[2].rowId)
  const diff = projectDiff(source, copy)
  assert.deepEqual(diff.lines, { added: 1, removed: 0, changed: 1, unchanged: 2 })
  const undo = format.revise(bytes, {
    updateRows: [{ ...row, set: { name: fan.name, multiplier: 1, includeInSummary: true } }],
    resizeDucts: [{ id: path.id, size: [200, 150] }], remove: [added.id],
  })
  assert.deepEqual(projectDiff(source, format.read(undo)).items, [])
  assert.throws(() => format.revise(input, { resizeDucts: [{ id: path.id, size: [300, 500] }] }))
  assert.throws(() => format.revise(input, { resizeDucts: source.lines.slice(0, 2).map(l => ({
    id: l.id, size: [1000, 250],
  })) }), /保留/)
  assert.throws(() => format.revise(input, { updateRows: [{ ...row, area: "其他", set: { name: "风机" } }] }))
})

test("识别线、截面、反向边或根节点不一致时，仅关闭对应通风系统的变径", () => {
  for (const fault of ["drawing", "dimension", "reverse", "root"] as const) {
    const data = ventilationFixture(fault)
    const { capabilities, lines } = format.read(data)
    assert.equal(capabilities.updateRows, true)
    assert.equal(capabilities.readLines, true)
    assert.equal(capabilities.resizeDucts, false)
    assert.equal(lines.length, 3)
    assert.throws(() => format.revise(data, { resizeDucts: [{ id: lines[0].id, size: [1000, 250] }] }))
  }
})
