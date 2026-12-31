import assert from "node:assert/strict"
import { mkdtempSync, readdirSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { createLocalSession } from "../runtime.js"
import { digest } from "../src/adapters/local.js"
import type { Riser } from "../src/contracts/site.js"
import { riserQuantities } from "../src/domain/risers.js"

const line: Riser = {
  id: "up", count: 2, diameter: 80,
  levels: [{ floor: 2, elevationMm: 3400 }, { floor: 1, elevationMm: -200 }, { floor: 3, elevationMm: 7300 }],
  changes: [{ floor: 2, offsetMm: 550, diameter: 40 }, { floor: 1, offsetMm: 600, diameter: 60 }],
}

test("按管径拆分各层标高差，截取起始层时使用该层已生效的口径", () => {
  const all = riserQuantities(line, {})
  assert.equal(all.lengthM, 15)
  assert.deepEqual(all.groups, [{ diameter: 80, lengthM: 1.2 }, { diameter: 60, lengthM: 7.1 }, { diameter: 40, lengthM: 6.7 }])
  const upper = riserQuantities(line, { lowerFloor: 2 })
  assert.deepEqual(upper.spans[0].sections.map(x => [x.diameter, x.heightMm]), [[60, 550], [40, 3350]])
  assert.equal(upper.lengthM + riserQuantities(line, { upperFloor: 2 }).lengthM, all.lengthM)
  const atFloor = { ...line, changes: [{ floor: 2, offsetMm: 0, diameter: 32 }] }
  assert.deepEqual(riserQuantities(atFloor, { upperFloor: 2 }).groups, [{ diameter: 80, lengthM: 7.2 }])
  assert.deepEqual(riserQuantities(atFloor, { lowerFloor: 2 }).groups, [{ diameter: 32, lengthM: 7.8 }])
})

test("拒绝界外变径、重复节点、倒置标高和跨管径统一计价", () => {
  for (const [floor, offsetMm, diameter] of [[1, 0, 50], [1, 3600, 50], [2, 350, 80], [3, 1, 50], [7, 1, 60]])
    assert.throws(() => riserQuantities({ ...line, changes: [{ floor, offsetMm, diameter }] }, {}), /变径/)
  assert.throws(() => riserQuantities({ ...line, changes: [...line.changes ?? [], { floor: 1, offsetMm: 600, diameter: 40 }] }, {}), /重复/)
  assert.throws(() => riserQuantities({ ...line, levels: [...line.levels, { floor: 4, elevationMm: 7200 }] }, {}), /顺序/)
  assert.throws(() => riserQuantities(line, { lowerFloor: 3, upperFloor: 1 }), /起止/)
  assert.throws(() => riserQuantities({ ...line, quota: "test" }, {}), /分别/)
  assert.throws(() => riserQuantities({ ...line, referenceOnly: true }, {}), /单处/)
})

test("以标高和尺寸文字计算，在示意图上只核连接关系，参考段与正式区段分开", t => {
  const root = mkdtempSync(join(tmpdir(), "riser-"))
  t.after(() => {
    for (const name of readdirSync(root)) unlinkSync(join(root, name))
    rmdirSync(root)
  })
  const segment = (path: string, at: number[], end: number[]) => ({ path, at, end, kind: "Line", layer: "pipes" })
  const label = (path: string, text: string, y: number, rotation = Math.PI * 1.5) =>
    ({ path, text, kind: "Text", at: [1, y], layer: "pipes", rotation })
  const diagram = [
    segment("A1", [40, 10], [40, 80]), segment("A2", [40, 140], [40, 80]), segment("A3", [40, 80], [90, 80]),
    segment("B1", [0, 25], [100, 25]), segment("B2", [0, 125], [100, 125]),
    segment("C1", [0, 25], [40, 25]), segment("C2", [40, 80], [0, 80]), segment("C3", [12, 80], [12, 25]),
    label("D1", "±0.000", 30), label("D2", "3.800", 116), label("D3", "525", 31),
    label("E1", "DN80", 52), label("E2", "DN 40", 116),
  ]
  const original: Riser = {
    id: "sample", referenceOnly: true, system: "supply", count: 1, diameter: 80, source: "plot",
    levels: [{ floor: 1, elevationMm: 0, elevationText: "D1", floorLine: "B1" },
      { floor: 2, elevationMm: 3800, elevationText: "D2", floorLine: "B2" }],
    trace: { layer: "pipes", labelAxis: "vertical",
      lines: [{ path: "A1", diameterText: "E1", anchor: [1, 52] }, { path: "A2", diameterText: "E2" }] },
    changes: [{ floor: 1, offsetMm: 525, diameter: 40, evidence: { after: "A1", dimensionText: "D3",
      lowerGuide: "C1", upperGuide: "C2", dimensionLine: "C3", dimensionAnchor: [1, 31], branch: "A3" } }],
  }
  const configFile = join(root, "site.json")
  function open(entities = diagram, risers = [line, original]) {
    const drawing = JSON.stringify({ entities })
    writeFileSync(join(root, "plot.json"), drawing)
    writeFileSync(configFile, JSON.stringify({ version: 1, risers, sources: [
      { kind: "drawing", id: "plot", file: "plot.json", sha256: digest(drawing) },
    ] }))
    return createLocalSession(root, configFile).project
  }
  const run = open()
  const args = { ids: ["sample"] }
  const result = run("measure_risers", args)
  assert.equal(result.referenceOnly, true)
  assert.equal(result.lengthM, 3.8)
  assert.equal(result.items[0].trace?.transitions, 1)
  assert.equal(result.drawings[0].paths, diagram.length)
  assert.ok(result.items[0].paths.every(p => typeof p === "string"))
  assert.deepEqual(result.items[0].trace?.segments.map(s => [s.path, s.diameter]), [["A1", 80], ["A2", 40]])
  assert.equal(result.items[0].diameter, undefined)
  assert.deepEqual(result.groups, [{ diameter: 80, lengthM: 0.525 }, { diameter: 40, lengthM: 3.275 }])
  assert.equal(run("measure_risers", { system: "supply" }).lengthM, 3.8)
  assert.equal(run("measure_risers").lengthM, 15)
  assert.throws(() => run("measure_risers", { ids: ["up", "sample"] }), /单独/)
  assert.throws(() => open(diagram, [original, { ...original, id: "second" }])("measure_risers", { system: "supply" }), /重复/)
  const invalid = [
    label("D3", "525", 131), label("E1", "DN80", 56), label("E2", "DN40", 110, 0),
    label("D2", "3.81", 118), label("D3", "530", 34), label("E2", "DN60", 94),
    segment("A2", [40, 81], [40, 140]), segment("A3", [42, 80], [90, 80]),
    segment("C2", [0, 80], [36, 80]), segment("C3", [12, 25], [12, 79]),
  ]
  for (const change of invalid) {
    const changed = diagram.map(e => e.path === change.path ? change : e)
    assert.throws(() => open(changed)("measure_risers", args), /标高|尺寸|管径|断开|共同节点/, change.path)
  }
})
