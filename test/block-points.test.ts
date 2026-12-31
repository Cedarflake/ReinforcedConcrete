import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, readdirSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import type { TestContext } from "node:test"
import { deflateSync } from "node:zlib"

import { createLocalSession } from "../runtime.js"
import { Archive } from "../src/adapters/iaz/archive.js"
import { floats, ints, join as pack, real, text, u16 } from "../src/adapters/iaz/codec.js"
import { inspectNative } from "../src/adapters/iaz/index.js"
import { sharedTables } from "../src/adapters/iaz/quantities.js"
import { digest } from "../src/adapters/local.js"
import { fixture, archive } from "./support/fixture.js"

const [supply, exhaust] = ["030703011901", "030703011902"]
const area = "夹层", space = "*Model_Space", layer = "OUTLETS", block = "GRILLE"
const spec = "300×150", owner = "UNIT"
const models = { source: "job", codes: [supply, exhaust] }
const blank = Buffer.alloc
const header = (root = false) => pack(ints(1011), blank(5), Buffer.of(root ? 1 : 0), blank(6))
const trailer = (name: string, w = 1, h = 1) => pack(text(name), floats(0, w, h), ints(1000), blank(18))
type Fault = "extension" | "open" | "duplicate" | "owner" | "moved" | "size" | "outside"

function rectangle(id: string, x: number, nested: boolean, fault?: Fault, y = fault === "outside" ? 50 : 900) {
  const w = nested ? 150 : 300, h = nested ? 300 : 150
  const corners = [[x - w / 2, y - h / 2], [x + w / 2, y - h / 2], [x + w / 2, y + h / 2], [x - w / 2, y + h / 2]]
  const edge = (p: number[], q: number[], i: number) => pack(u16(0x3e81), header(), text(String(i + 1)),
    ints(0), text(block), text("0"), blank(14), floats(...p, ...q))
  const lines = corners.map((p, i) => edge(p, fault === "open" && i === 3 ? [x, y] : corners[(i + 1) % 4], i))
  lines.push(edge([x, y], [x + (fault === "extension" ? w : w / 2), y], 4))
  const symbol = pack(u16(0x3e8c), header(!nested), text(nested ? "F" : id), ints(0), text(nested ? owner : space),
    text(layer), blank(14), ints(lines.length), ...lines, nested ? floats(0, 0) : floats(x, y),
    trailer(block, fault === "size" ? 320 : -300, 150))
  if (!nested) return symbol
  return pack(u16(0x3e8c), header(true), text(id), ints(0), text(space), text("MECH"), blank(14),
    ints(1), symbol, floats(x, y), trailer(fault === "owner" ? "OTHER" : owner))
}

function setup(t: TestContext, fault?: Fault, count = 0) {
  const root = mkdtempSync(join(tmpdir(), "grilles-"))
  const file = (name: string) => join(root, name)
  t.after(() => {
    for (const name of readdirSync(root)) unlinkSync(file(name))
    rmdirSync(root)
  })
  const base = new Archive(fixture({ contents: { shapes: [], records: [], links: [], xml: "", background: "floor" } }))
  const files = new Map(base.names().map(k => [k, base.read(k)]))
  const grid = Array.from({ length: count }, (_, i) => ({
    path: (i + 256).toString(16).toUpperCase(), x: 200 + (i % 27) * 350, y: 200 + Math.floor(i / 27) * 250,
  }))
  const symbols = count ? grid.map(p => rectangle(p.path, p.x, false, undefined, p.y)) :
    [rectangle("A", 1000, false), rectangle("B", 2000, true, fault), rectangle("C", fault === "duplicate" ? 2000 : 3000, true)]
  const board = deflateSync(pack(ints(1011), blank(10), text("workshop.dwg"), ...symbols, u16(0x3e81), header(true)))
  files.set(Buffer.alloc(16, 1).toString("base64"), pack(ints(board.length), board))
  const bytes = archive(files)
  const ids = count ? grid.map(p => p.path) : ["A", "B/F", "C/F"]
  const plan = JSON.stringify({ entities: ids.map((path, i) => ({ path, kind: "BlockReference", block, layer,
    at: count ? [grid[i].x - 100, grid[i].y - 100] : [900 + i * 1000 + (fault === "moved" && i === 1 ? 5 : 0), 800] })) })
  const rule = { layer, block, area, sizeMm: [300, 150], specification: spec }
  const project = { kind: "project", id: "job", file: "model.iAz", sha256: digest(bytes), drawing: "plan",
    offset: [100, 100], blockPoints: count ? [{ ...rule, paths: ids }] : [{ ...rule, paths: ["A"] }, { ...rule, owner, paths: ids.slice(1) }] }
  const config = { version: 1, sources: [project, { kind: "drawing", id: "plan", file: "floor.json", sha256: digest(plan) }],
    bill: models.codes.map((code, i) => ({ code, name: i ? "回风口" : "送风口", trade: "通风", unit: "个", quantity: i ? 6 : 1 })),
    evidence: models.codes.map((code, i) => {
      const paths = i ? ids.slice(1) : ids.slice(0, 1)
      return { code, source: "plan", sheet: "M1", area, block, specification: spec,
        multiplier: i ? 3 : 1, paths, markerHandles: paths }
    }) }
  if (count) {
    config.bill.splice(1)
    config.bill[0].quantity = count
    config.evidence.splice(1)
    config.evidence[0].paths = config.evidence[0].markerHandles = ids
  }
  writeFileSync(file(project.file), bytes)
  writeFileSync(file("floor.json"), plan)
  const open = () => {
    writeFileSync(file("site.json"), JSON.stringify(config))
    return createLocalSession(root, file("site.json")).project
  }
  return { open, file, project, config }
}

test("同一子块的两个放置实例按外框中心分开计数，保留原生手绘点和楼层倍数", t => {
  const { open, file, project } = setup(t)
  const call = open()
  const draft = call("plan_model_changes", models)
  assert.equal(draft.additions, 3)
  assert.ok(draft.planId)
  const apply = { ...models, expectedPlanId: draft.planId }
  assert.throws(() => call("apply_model_changes", { ...apply, codes: [exhaust] }), /计划/)
  const copy = call("apply_model_changes", apply).saved
  assert.ok(copy?.created)
  assert.equal(digest(readFileSync(file(project.file))), project.sha256)
  const model = { source: "job", revision: copy.revision }
  const rows = call("query_quantities", model).result
  assert.deepEqual(rows.items.map(r => [r.handle, r.position, r.multiplier]), [
    ["A", [1000, 900], 1], [undefined, [2000, 900], 3], [undefined, [3000, 900], 3],
  ])
  const doc = new Archive(readFileSync(file(copy.file)))
  const links = inspectNative(doc, sharedTables(doc)).layout.drawing.graphics
  assert.deepEqual(links.map(g => [real(g.link, 77), real(g.link, 57)]), [[300, 150], [0, 0], [0, 0]])
  const reopened = open()
  assert.equal(reopened("query_components", { ...model, handle: "c/f" }).items[0].rowId, rows.items[2].rowId)
  assert.equal(reopened("query_components", { ...model, handle: "F" }).matched, 0)
  assert.equal(reopened("audit_quantities", model).summary.linkedCodes, 2)
  assert.equal(reopened("evidence_index", { ...model, code: exhaust }).items[1].equipment?.rowNumber, 3)
  assert.equal(reopened("preview_dwg", { source: "plan", equipment: { ...model, focusHandle: "B/F" } }).image.mimeType, "image/png")
  assert.deepEqual(reopened("plan_model_changes", { ...models, ...model }).decisions.map(d => d.status), ["present", "present"])
})

test("整批图块计数须有明确编码和一致依据，手动补点不能跳过核图", t => {
  const { open, project, config } = setup(t)
  const call = open()
  assert.throws(() => call("plan_model_changes", { source: "job" }), /codes/)
  assert.throws(() => call("mark_equipment", { source: "job", expectedSha256: project.sha256,
    groups: [{ area, name: "送风口", category: "通风", text: spec, handles: ["A"], multiplier: 1, unit: "个" }] }), /清单编码/)
  assert.throws(() => call("audit_quantities", { revision: "0".repeat(16) }), /工程来源/)
  config.evidence[1].markerHandles = ["A", "C/F"]
  const repeated = open()("plan_model_changes", { ...models, codes: [supply] })
  assert.equal(repeated.additions, 0)
  assert.match(repeated.decisions[0].reason ?? "", /未唯一/)
  config.evidence[1].markerHandles = config.evidence[1].paths
  config.bill[1].quantity++
  const partial = open()("plan_model_changes", models)
  assert.equal(partial.planId, null)
  assert.equal(partial.additions, 0)
  assert.equal(partial.decisions[1].status, "blocked")
  project.blockPoints[0].paths.push("A")
  assert.throws(open, /路径重复/)
  project.blockPoints[0].paths.pop()
  project.offset = []
  assert.throws(open)
})

test("核图后的图块批次可超过一百个，超过五百个须拆分", t => {
  const args = { ...models, codes: [supply] }
  assert.equal(setup(t, undefined, 105).open()("plan_model_changes", args).additions, 105)
  assert.throws(() => setup(t, undefined, 501).open()("plan_model_changes", args), /500/)
})

test("错位原图、重复位置、错误父块以及不闭合或越界的图例均不写入", t => {
  const moved = setup(t, "moved").open()("plan_model_changes", models)
  assert.equal(moved.planId, null)
  assert.match(moved.decisions[1].reason ?? "", /坐标/)
  for (const fault of ["extension", "duplicate", "open", "size", "owner", "outside"] as const) {
    const { open, project, file } = setup(t, fault)
    const call = open()
    assert.throws(() => call("plan_model_changes", models), /外框|重合|比例|根实例|分区/, fault)
    assert.equal(digest(readFileSync(file(project.file))), project.sha256)
  }
})
