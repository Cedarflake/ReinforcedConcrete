import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { linkSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import type { TestContext } from "node:test"
import { fileURLToPath } from "node:url"

import { z } from "zod"

import { openTools } from "../runtime.js"
import { withExtension } from "../src/adapters/extension.js"
import { iazAdapter } from "../src/adapters/iaz/index.js"
import { jsonAdapter } from "../src/adapters/json.js"
import { digest, directory, localPorts, memoryStore } from "../src/adapters/local.js"
import { createSession } from "../src/application/session.js"
import type { ProjectPorts } from "../src/contracts/ports.js"
import { fixture } from "./support/fixture.js"

const entry = fileURLToPath(new URL("../ruler.js", import.meta.url))
const file = "加工区.iAz"
const data = fixture()
const expectedSha256 = digest(data)
const changes = { add: [{ id: "C-1", sheet: "夹层", kind: "pipe", group: "回水",
  diameter: 20, from: [40, 60], to: [40, 1260] }] }

function sample(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "site-"))
  const path = (name: string) => join(root, name)
  writeFileSync(path(file), data)
  writeFileSync(path("平面.json"), JSON.stringify(localPorts().readExample()))
  t.after(() => {
    for (const name of readdirSync(root)) unlinkSync(path(name))
    rmdirSync(root)
  })
  const workspace = directory(root)
  const server = (extra: Partial<ProjectPorts> = {}) => createSession(localPorts(), {
    formats: [iazAdapter, jsonAdapter], workspace, plans: memoryStore(), fingerprint: digest, ...extra,
  })
  return { root, path, workspace, server, call: server().call }
}

test("不指定工程目录也能用样例，禁止在调用参数中选择目录或加载扩展", t => {
  const base = createSession(localPorts(), { formats: [iazAdapter], plans: memoryStore(), fingerprint: digest })
  assert.equal(base.call("list_formats").configured, false)
  assert.equal(base.call("open_example").groups.length, 2)
  assert.throws(() => base.call("list_projects"), /--projects/)
  const { root, call, server } = sample(t)
  assert.throws(() => call("list_projects", { directory: root }))
  assert.throws(() => call("inspect_project", { file, extension: root }))
  assert.throws(() => server({ formats: [iazAdapter, iazAdapter] }))
  assert.throws(() => server({ formats: [iazAdapter, { ...jsonAdapter, extensions: [".IAZ"] }] }))
  assert.throws(() => directory("."))
})

test("工程目录按文件名与实体校验，拒绝穿越、链接与目录替换", t => {
  const { root, path, workspace, call } = sample(t)
  for (const candidate of ["../" + file, "..\\" + file, path(file), "aux.json", ".a.json", "data.json:alt.json"]) {
    assert.throws(() => call("inspect_project", { file: candidate }))
  }
  linkSync(path(file), path("链接.iAz"))
  assert.equal(call("list_projects").count, 1)
  assert.throws(() => call("inspect_project", { file }))
  unlinkSync(path("链接.iAz"))
  assert.throws(() => workspace.read(file, 16))
  const moved = root + "-moved"
  renameSync(root, moved)
  try {
    assert.throws(() => call("list_projects"), /目录已变化/)
  } finally {
    renameSync(moved, root)
  }
})

test("实际工程预演无落盘，计划绑定源文件与目标内容，跨会话重放不覆盖", t => {
  const { call, path, server, root } = sample(t)
  assert.equal(call("list_formats").formats.length, 2)
  const list = call("list_projects", { limit: 1 })
  assert.equal(list.count, 2)
  assert.equal(list.nextOffset, 1)
  assert.equal(call("inspect_project", { file, expectedSha256: expectedSha256.toUpperCase() }).sha256, expectedSha256)
  const request = { file, expectedSha256, changes }
  assert.throws(() => call("plan_project_changes", { ...request, changes: {} }))
  assert.throws(() => call("plan_project_changes", { ...request, changes: { add: [...changes.add, ...changes.add] } }))
  const plan = call("plan_project_changes", { ...request, limit: 1 })
  assert.equal(plan.count, 2)
  assert.equal(plan.nextOffset, 1)
  assert.equal(plan.planId, call("plan_project_changes", { ...request, offset: 1 }).planId)
  assert.equal(readdirSync(root).length, 2)
  const save = { file, expectedSha256, expectedPlanId: plan.planId }
  assert.throws(() => server().call("save_project_copy", save), /重新预演/)
  assert.throws(() => call("save_project_copy", { ...save, expectedPlanId: expectedSha256 }))
  assert.throws(() => call("save_project_copy", { ...save, changes: { add: [{ ...changes.add[0], diameter: 40 }] } }))
  assert.throws(() => call("save_project_copy", { ...save, output: file }))
  assert.equal(readdirSync(root).length, 2)
  const output = call("save_project_copy", save)
  assert.equal(output.file, plan.output)
  assert.equal(output.sha256, plan.proposedSha256)
  assert.equal(output.created, true)
  assert.equal(server().call("save_project_copy", { ...save, changes }).created, false)
  const query = { file: output.file, expectedSha256: output.sha256 }
  const row = call("query_project_rows", { ...query, rowNumber: 1, area: "夹层", contains: "dn20" })
  assert.equal(row.items[0].quantity, "1.2")
  const segment = call("query_project_lines", { ...query, rowId: row.items[0].rowId, kind: "pipe" })
  assert.deepEqual(segment.items[0].from, [40, 60])
  assert.equal(call("query_project_lines", { ...query, kind: "duct" }).count, 0)
  const diff = call("compare_projects", { before: file, after: output.file, afterSha256: output.sha256 })
  assert.equal(diff.rows.added, 1)
  assert.equal(diff.lines.added, 1)
  assert.deepEqual(readFileSync(path(file)), data)
  writeFileSync(path(output.file), "occupied")
  assert.throws(() => call("save_project_copy", save), /占用/)
  assert.equal(readFileSync(path(output.file), "utf8"), "occupied")
  writeFileSync(path(file), fixture({ name: "另一份" }))
  assert.throws(() => call("save_project_copy", save), /已变化/)
  assert.throws(() => call("inspect_project", { file, expectedSha256 }), /已变化/)
  assert.equal(readdirSync(root).length, 3)
})

test("另存前二次读到变化即中止，不产生副本", t => {
  const { workspace, call, server, root } = sample(t)
  const plan = call("plan_project_changes", { file, expectedSha256, changes })
  let reads = 0
  const { call: racing } = server({ workspace: {
    ...workspace, read: () => ++reads === 1 ? data : fixture({ shift: 50 }),
  } })
  assert.throws(() => racing("save_project_copy", {
    file, expectedSha256, changes, expectedPlanId: plan.planId,
  }), /另存前/)
  assert.equal(reads, 2)
  assert.equal(readdirSync(root).length, 2)
})

test("同一套工程操作能读写中性底稿，保留班组原报表并核对差值", t => {
  const { call, path } = sample(t)
  const before = "平面.json"
  const info = call("inspect_project", { file: before })
  const original = readFileSync(path(before))
  const request = { file: before, expectedSha256: info.sha256 }
  const plan = call("plan_project_changes", { ...request, changes: { remove: ["S1", "S2"] } })
  const after = call("save_project_copy", { ...request, expectedPlanId: plan.planId })
  const diff = call("compare_projects", { before, after: after.file })
  assert.equal(diff.lines.removed, 2)
  assert.equal(diff.items.find(row => row.type === "row")?.delta, -1.16)
  assert.deepEqual(readFileSync(path(before)), original)
  const copy = readFileSync(path(after.file), "utf8")
  assert.deepEqual(z.object({ report: z.array(z.unknown()) }).parse(JSON.parse(copy)).report, localPorts().readExample().report)
})

test("启动时才接入本机扩展，重名中止，标准流保留图像与结构化结果", async t => {
  const { path, root, server } = sample(t)
  const plugin = (name: string) => 'export const tools = [{ name: "' + name +
    '", description: "查看", inputSchema: { type: "object" } }]\n' +
    'export function call() { return { image: { type: "image", mimeType: "image/png", data: "AA==" }, metadata: { ok: true } } }'
  writeFileSync(path("extension.mjs"), plugin("show_area"))
  writeFileSync(path("duplicate.mjs"), plugin("inspect_project"))
  await assert.rejects(withExtension(server(), path("duplicate.mjs")), /冲突/)
  await assert.rejects(withExtension(server(), "extension.mjs"))
  const runtime = await openTools({ projects: root, extension: path("extension.mjs") })
  const expected = [...(await openTools()).tools.map(t => t.name), "show_area"].sort()
  assert.deepEqual(runtime.tools.map(t => t.name).sort(), expected)
  assert.deepEqual(runtime.call("inspect_project", { file }), server().call("inspect_project", { file }))
  assert.throws(() => runtime.call("unregistered", {}))
  const requests = [
    { method: "initialize", params: { protocolVersion: "2025-06-18" } },
    { method: "tools/list" },
    { method: "tools/call", params: { name: "show_area" } },
    { method: "tools/call", params: { name: "inspect_project", arguments: { file } } },
    { method: "tools/call", params: { name: "inspect_project", arguments: { file: "../" + file } } },
  ]
  const input = requests.map((op, id) => JSON.stringify({ jsonrpc: "2.0", id, ...op })).join("\n") + "\n"
  const child = spawnSync(process.execPath, [
    entry, "--projects", root, "--extension", path("extension.mjs"), "--stdio",
  ], { cwd: root, input, encoding: "utf8", windowsHide: true, timeout: 15000 })
  assert.equal(child.status, 0, child.stderr)
  const response = child.stdout.trim().split("\n").map(line =>
    z.object({ result: z.record(z.string(), z.unknown()) }).parse(JSON.parse(line)).result)
  assert.equal(response.length, requests.length)
  assert.deepEqual(z.array(z.object({ name: z.string() })).parse(response[1].tools).map(t => t.name).sort(), expected)
  assert.deepEqual(response[2].structuredContent, { ok: true })
  const extensionResult = await runtime.call("show_area", {})
  assert.ok("metadata" in extensionResult)
  assert.deepEqual(extensionResult.metadata, response[2].structuredContent)
  assert.equal(z.array(z.unknown()).parse(response[2].content).length, 2)
  assert.equal(z.object({ sha256: z.string() }).parse(response[3].structuredContent).sha256, expectedSha256)
  assert.equal(response[4].isError, true)
})

test("工具清单以定长数组描述数对，坐标、截面和扣长可由客户端直接读取", async () => {
  const { tools, call } = await openTools()
  const pairs = new Set<string>()
  function visit(value: unknown, name: string) {
    if (!value || typeof value !== "object") return
    if ("items" in value) {
      assert.ok(value.items && typeof value.items === "object" && !Array.isArray(value.items), name)
      if ("minItems" in value && value.minItems === 2) {
        assert.ok("maxItems" in value && value.maxItems === 2)
        assert.ok("type" in value.items && ["integer", "number", "string"].includes(String(value.items.type)))
        pairs.add(name)
      }
    }
    for (const child of Object.values(value)) visit(child, name)
  }
  for (const tool of tools) {
    assert.ok("inputSchema" in tool)
    visit(tool.inputSchema, tool.name)
  }
  assert.deepEqual([...pairs].sort(), ["apply_ducts", "export_assist_dwg", "measure_run", "open_model", "plan_change",
    "plan_ducts", "plan_project_changes", "preview_takeoff", "save_project_copy"])
  const water = changes.add[0]
  const open = (fields: object) => call("open_model", { model: { title: "车间", segments: [{ ...water, ...fields }] } })
  for (const fields of [
    { from: [1] }, { to: [1, 2, 3] }, { center: [1, null] }, { from: [0, 1e9] },
    { cuts: [[1]] }, { cuts: [[-1, 3]] }, { kind: "duct", diameter: undefined, size: [120, 200.5] },
  ]) assert.throws(() => open(fields))
  assert.doesNotThrow(() => open({ cuts: [[0, 15]] }))
})
