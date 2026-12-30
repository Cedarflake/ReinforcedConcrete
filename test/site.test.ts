import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import type { TestContext } from "node:test"
import { fileURLToPath } from "node:url"

import { z } from "zod"

import { createLocalSession, openTools } from "../runtime.js"
import { digest, readJson } from "../src/adapters/local.js"
import { initialProfile, schema } from "../src/adapters/profile.js"
import { readWorkbook, workbook } from "../src/adapters/tables.js"
import { sourceProfile } from "../src/contracts/site.js"

const profile = fileURLToPath(new URL("../../examples/room/profile.json", import.meta.url))
const project = { source: "room" }, drawing = { source: "plan" }
const code = "030701009901"
const read = () => sourceProfile.parse(readJson(readFileSync(profile)))
const request = { ...drawing, preset: "supply" }
const folder = (t: TestContext) => {
  const dir = mkdtempSync(join(tmpdir(), "construction-"))
  t.after(() => {
    for (const file of readdirSync(dir)) unlinkSync(join(dir, file))
    rmdirSync(dir)
  })
  return dir
}
function setup(t: TestContext) {
  const dir = folder(t)
  const server = createLocalSession(dir, profile)
  const launch = (input: unknown) => {
    const file = join(dir, "config.json")
    writeFileSync(file, JSON.stringify(input))
    return createLocalSession(dir, file).project
  }
  return { dir, call: server.project, launch }
}

test("默认入口和指定配置的标准流都提供相同的独立工具清单", async () => {
  const bare = await openTools()
  const names = bare.tools.map(t => t.name).sort()
  assert.equal(names.length, 67)
  assert.equal(new Set(names).size, names.length)
  assert.deepEqual(bare.call("list_reports", {}), { reports: [], count: 0 })
  const exe = fileURLToPath(new URL("../ruler.js", import.meta.url))
  const run = (args: string[], input: string) => {
    const result = spawnSync(process.execPath, [exe, "--profile", profile, ...args],
      { input, encoding: "utf8", windowsHide: true, maxBuffer: 3 * 1024 * 1024 })
    assert.equal(result.status, 0, result.stderr)
    return result.stdout.trim().split("\n").map((line): unknown => JSON.parse(line))
  }
  const messages = [
    { method: "initialize", params: { protocolVersion: "2025-06-18" } }, { method: "tools/list" },
    { method: "tools/call", params: { name: "measure_run", arguments: request } },
    { method: "tools/call", params: { name: "preview_takeoff", arguments: request } },
    { method: "tools/call", params: { name: "read_view", arguments: { id: "unregistered" } } },
  ].map((payload, id) => JSON.stringify({ jsonrpc: "2.0", id, ...payload })).join("\n")
  const [, listed, quantity, visual, unknown] = run(["--stdio"], messages + "\n")
  const info = z.object({ result: z.object({ tools: z.array(z.object({ name: z.string() })) }) }).parse(listed)
  assert.deepEqual(info.result.tools.map(t => t.name).sort(), names)
  assert.deepEqual(z.object({ result: z.object({ structuredContent: z.unknown() }) }).parse(quantity).result.structuredContent,
    run(["call", "measure_run", "-"], JSON.stringify(request))[0])
  const content = z.object({ result: z.object({ content: z.array(z.object({ type: z.string() })) }) }).parse(visual)
  assert.deepEqual(content.result.content.map(c => c.type), ["text", "image"])
  assert.ok(z.object({ result: z.object({ isError: z.literal(true) }) }).parse(unknown))
})

test("图幅边界、计数、完整路径、追踪、扣长和改字都在样例内复算", t => {
  const { call } = setup(t)
  assert.equal(call("list_sources").count, 2)
  assert.equal(call("inspect", drawing).source.id, "plan")
  assert.equal(call("index_sheets", drawing).items[0].building, "东区")
  assert.equal(call("locate_object", { ...drawing, path: "c1" }).path, "C1")
  assert.equal(call("query_entities", { ...drawing, layer: "AIR" }).result.matched, 1)
  const fans = call("count_symbols", { ...drawing, preset: "fans" })
  assert.ok("items" in fans && fans.items?.[0].quantity === 2)
  const bounds = [0, 0, 3200, 2500]
  assert.throws(() => call("count_symbols", { ...drawing, block: "FC-U", frames: [{ id: "a", bounds }, { id: "b", bounds }] }), /多个/)
  const route = call("trace_run", { ...drawing, seed: "C1", layer: "DRAIN", bounds, tolerance: 1 })
  assert.equal(route.rawLength, 3000)
  assert.equal(route.branches.length, 1)
  assert.equal(call("preview_dwg", { ...drawing, bounds }).image.mimeType, "image/png")
  const result = call("measure_run", request)
  assert.deepEqual(result.totals, { segments: 1, runs: 1, grossM: 2.4, deductionM: 0.2, lengthM: 2.2, areaM2: 2.64 })
  const line = { segments: ["D1"], labels: ["B3"], id: "duct" }
  const cuts = [["E1", "E2"], ["E2", "E3"], ["E1", "E3"]].map(boundaries => ({ target: "D1", boundaries }))
  const measure = (extra: object) => call("measure_run", { ...drawing, runs: [{ ...line, ...extra }], mmPerUnit: 1 })
  assert.equal(measure({ cuts }).totals.deductionM, 0.3)
  assert.throws(() => measure({ sectionMm: [200, 400] }), /截面/)
  assert.throws(() => measure({ segments: ["D1", "D1"] }), /重复/)
  const edits = [{ handle: "b4", before: "检修区", after: "复核区" }]
  const { planId } = call("stage_text", { ...drawing, edits })
  assert.throws(() => call("stage_text", { ...drawing, edits, save: true }), /预演/)
  call("stage_text", { ...drawing, edits, save: true, expectedPlanId: planId })
  assert.equal(call("query_entities", { ...drawing, contains: "复核区", draft: planId }).result.matched, 1)
  assert.equal(call("query_entities", { ...drawing, contains: "复核区" }).result.matched, 0)
})

test("标注与设备逐点配对，改量和补点只落在确认的副本", t => {
  const { call, dir, launch } = setup(t)
  const inspected = call("project_capabilities", project)
  const expectedSha256 = inspected.sha256
  assert.equal(call("query_quantities", project).result.totalRows, 1)
  assert.equal(call("query_equipment_labels", { ...project, canMark: true }).count, 1)
  assert.equal(call("query_components", { ...project, marked: true }).items[0].handle, "B1")
  const mark = { ...project, expectedSha256, groups: [{ area: "M-01", text: "FC-01", handles: ["B2"],
    name: "风机盘管", category: "air", unit: "台", multiplier: 1 }] }
  const manual = call("mark_equipment", mark)
  assert.equal(manual.result.added, 1)
  const plan = call("plan_model_changes", project)
  assert.equal(plan.additions, 1)
  assert.throws(() => call("apply_model_changes", { ...project, expectedPlanId: manual.planId }), /计划/)
  const copy = call("apply_model_changes", { ...project, expectedPlanId: plan.planId }).saved
  assert.ok(copy)
  const after = { ...project, revision: copy.revision }
  assert.equal(call("query_components", { ...after, marked: true }).count, 2)
  assert.equal(call("check_delivery", project).bill?.incompleteCodes, 1)
  assert.equal(call("check_delivery", after).bill?.linkedCodes, 1)
  assert.equal(call("diff_project", { ...project, toRevision: copy.revision }).counts.added, 1)
  assert.equal(call("mark_equipment", { ...mark, save: true, expectedPlanId: manual.planId }).saved?.created, false)
  const change = { ...after, expectedSha256: copy.sha256,
    changes: [{ area: "M-01", rowId: "mark-B2", set: { multiplier: 3 } }] }
  const edit = call("edit_quantities", change)
  const next = call("edit_quantities", { ...change, save: true, expectedPlanId: edit.planId }).saved
  assert.ok(next)
  assert.equal(call("query_quantities", { ...project, revision: next.revision }).result.summary.groups[0].quantity, 4)
  assert.equal(call("check_delivery", { ...project, revision: next.revision }).bill?.incompleteCodes, 1)
  assert.equal(call("query_quantities", project).result.summary.groups[0].quantity, 1)
  const trial = call("prepare_trial_copy", after)
  const trialArgs = { ...after, save: true, expectedPlanId: trial.planId }
  assert.equal(call("prepare_trial_copy", trialArgs).state, "created")
  assert.equal(call("prepare_trial_copy", trialArgs).state, "identical")
  const preview = call("preview_dwg", { ...drawing, equipment: { ...after, focusHandle: "B1" } }).image
  const bytes = Buffer.from(preview.data, "base64")
  writeFileSync(join(dir, "detail.png"), bytes)
  const base = { id: "detail", file: "detail.png", sha256: digest(bytes), title: "设备位置" }
  const local = launch({ version: 1, views: [base] })
  assert.equal(local("list_views").views.length, 1)
  assert.deepEqual(local("read_view", { id: "detail" }).image, preview)
  writeFileSync(join(dir, "detail.png"), "changed")
  assert.throws(() => local("read_view", { id: "detail" }), /指纹/)
})

test("管线和楼层写入后从新会话重开，验证确认号、试改截面和按位置号移除", t => {
  const { call, dir } = setup(t)
  assert.equal(call("measure_condensate", drawing).totals.pipe?.quantity, 3)
  const water = call("plan_condensate", project)
  const air = call("plan_ducts", { ...project, preset: "air" })
  assert.equal(air.totals.ducts, 2)
  assert.throws(() => call("apply_condensate", { ...project, expectedPlanId: air.planId }), /计划/)
  const pipes = call("apply_condensate", { ...project, expectedPlanId: water.planId })
  const ducts = call("apply_ducts", { ...project, preset: "air", expectedPlanId: air.planId })
  const options = { ...project, revision: ducts.revision, mode: "replace", handles: ["D1"], testSectionMm: [500, 250] }
  const resize = call("plan_ducts", options)
  assert.equal(resize.changedSegments, 2)
  assert.equal(call("query_ducts", { ...project, revision: ducts.revision, traceSource: true }).trace?.matched, 2)
  const cut = call("plan_condensate", { ...project, revision: pipes.revision, mode: "remove", ids: ["west"] })
  assert.equal(cut.totals.pipes, 1)
  const full = call("plan_hvac_floors", project)
  const saved = call("apply_hvac_floors", { ...project, expectedPlanId: full.planId })
  assert.ok(saved.saved)
  const again = createLocalSession(dir, profile).project
  const reading = { ...project, revision: saved.revision, expectedSha256: saved.saved.sha256 }
  assert.equal(again("query_condensate", reading).matched, 3)
  assert.equal(again("preview_condensate", reading).metadata.lines, 3)
  assert.equal(again("preview_ducts", reading).metadata.lines, 2)
  assert.equal(again("plan_hvac_floors", { ...reading, floors: ["1"], mode: "remove" }).changedSegments, 5)
  assert.throws(() => again("plan_ducts", reading), /已有/)
  assert.throws(() => again("plan_condensate", { ...reading, mode: "remove" }), /明确/)
  assert.equal(again("apply_hvac_floors", { ...project, expectedPlanId: full.planId }).saved?.created, false)
  assert.equal(again("project_capabilities", project).project.lines, 0)
})

test("清单、图元、定额、试导入和报表使用同一份资料且能指出未配对项", t => {
  const { call, dir, launch } = setup(t)
  assert.equal(call("build_boq").matched, 1)
  assert.equal(call("audit_quantities", { details: true }).rows[0].calculated, 2)
  const evidence = call("evidence_index", { code, ...project })
  assert.equal(evidence.items.length, 2)
  assert.equal(evidence.items[0].equipment?.marked, true)
  assert.equal(call("query_quota", { id: "A-01", quantity: 2, unit: "台" }).estimate?.base, 250)
  assert.throws(() => call("query_quota", { id: "A-01", quantity: 2, unit: "m" }), /单位/)
  assert.equal(call("map_quota").base, 250)
  assert.equal(call("measure_risers", { lowerFloor: 2 }).lengthM, 3.6)
  assert.equal(call("measure_risers").lengthM, 7.2)
  const plan = call("prepare_i20_import")
  assert.equal(plan.batches[0].first[1], code)
  assert.throws(() => call("prepare_i20_import", { save: true }), /计划/)
  const copy = call("prepare_i20_import", { save: true, expectedPlanId: plan.planId })
  assert.ok("saved" in copy)
  assert.equal(call("reconcile_boq").agreement, "matched")
  assert.equal(call("reconcile_boq", { reportId: "tender" }).agreement, "matched")
  assert.equal(call("list_reports", project).count, 2)
  assert.equal(call("reconcile_report", { ...project, reportId: "summary" }).agreement, "matched")
  const delivery = call("check_delivery", project)
  assert.equal(delivery.report?.agreement, "matched")
  assert.equal(delivery.agreement, "needsReview")
  assert.equal(delivery.report?.paired, false)
  const sample = read()
  const table = workbook([{ sheet: "清单", rows: [
    ["项目编码", "项目名称", "单位", "工程量"],
    [Number(code), "风机盘管", "个", 2], [code, "风机盘管", "台", 3], [code, "风机盘管", "台", 2],
  ] }])
  writeFileSync(join(dir, "wrong.xlsx"), table)
  const incoming = launch({ version: 1, bill: sample.bill, reports: [{ id: "return", file: "wrong.xlsx", type: "boq" }] })
  const errors = incoming("reconcile_boq", { reportId: "return" })
  assert.equal(errors.agreement, "different")
  for (const issue of ["前导零", "重复", "工程量"]) assert.ok(errors.issues.some(s => s.includes(issue)))
  assert.throws(() => incoming("reconcile_boq", { reportId: "return", reportSha256: "0".repeat(64) }), /版本/)
})

test("带特征试表与原格式分别预演和保存，保留多行文字及前导零", t => {
  const { launch, dir } = setup(t)
  const features = "=现场复核 & <明装> " + "设备".repeat(300) + "\r\n  DN25  "
  const call = launch({ version: 1, bill: [{ ...read().bill[0], features }] })
  const options = { includeFeatures: true }
  const plain = call("prepare_i20_import")
  const plan = call("prepare_i20_import", options)
  assert.deepEqual(call("prepare_i20_import", { includeFeatures: false }), plain)
  assert.notEqual(plan.planId, plain.planId)
  assert.deepEqual(plan.batches[0].first, [...plain.batches[0].first, features])
  assert.deepEqual(plan.headers[0].values, [...plain.headers[0].values, "项目特征描述"])
  assert.deepEqual(plan.headers.slice(1), plain.headers.slice(1))
  assert.throws(() => call("prepare_i20_import", { ...options, save: true, expectedPlanId: plain.planId }), /计划/)
  assert.throws(() => call("prepare_i20_import", { save: true, expectedPlanId: plan.planId }), /计划/)
  assert.equal(readdirSync(dir).length, 1)
  for (const [includeFeatures, expectedPlanId] of [[true, plan.planId], [false, plain.planId]] as const)
    call("prepare_i20_import", { includeFeatures, expectedPlanId, save: true })
  const check = call("reconcile_boq", options)
  assert.equal(check.agreement, "matched")
  assert.equal(check.featureAudit.matched, 1)
  assert.equal(call("reconcile_boq").featureAudit.notProvided, 1)
  const { file, sha256 } = plan.batches[0]
  const input = readFileSync(join(dir, file))
  assert.equal(digest(input), sha256)
  assert.deepEqual(readWorkbook(input)[0].rows[1], [1, code, "风机盘管", "台", 2, features])
  const result = call("reconcile_boq", { ...options, file, reportSha256: sha256 })
  assert.equal(result.matched, 1)
  assert.deepEqual(result.featureAudit, check.featureAudit)
  assert.throws(() => call("reconcile_boq", { file, reportSha256: "0".repeat(64) }), /版本/)
  assert.throws(() => call("reconcile_boq", { file, reportId: "duplicate" }), /省略/)
  for (const name of ["../" + file, "sub/" + file, "sample.json", ".hidden.xlsx", "CON.xls"])
    assert.throws(() => call("reconcile_boq", { file: name }))
  assert.deepEqual(readFileSync(join(dir, file)), input)
})

test("回传表区分未输出项目特征、空白、文字变化、重码和缺项", t => {
  const { launch, dir } = setup(t)
  const file = "return.xlsx", sheet = "分项"
  const bill = read().bill[0]
  const features = "吊顶\n暗装"
  const incoming = launch({ version: 1, bill: [{ ...bill, features }], reports: [{ id: "return", file, type: "boq" }] })
  const header = ["清单编码", "名称", "单位", "清单数量"]
  const row = [code, bill.name, bill.unit, bill.quantity]
  const check = (rows: (string | number)[][]) => {
    writeFileSync(join(dir, file), workbook([{ sheet, rows }]))
    const byFile = incoming("reconcile_boq", { includeFeatures: true, file, sheet })
    const registered = incoming("reconcile_boq", { includeFeatures: true, reportId: "return" })
    assert.deepEqual(byFile.featureAudit, registered.featureAudit)
    assert.equal(byFile.agreement, registered.agreement)
    return byFile
  }
  const omitted = check([header, row])
  assert.equal(omitted.agreement, "different")
  assert.equal(omitted.matched, 0)
  assert.equal(omitted.featureAudit.notProvided, 1)
  assert.match(omitted.issues[0], /分项 第2行 .*未提供项目特征/)
  assert.equal(incoming("reconcile_boq", { file }).agreement, "matched")
  const titles = [...header, "项目特征"]
  assert.equal(check([titles, [...row, "吊顶\r\n暗装"]]).featureAudit.matched, 1)
  for (const changed of ["吊顶暗装", "吊顶", "吊顶\n明装", ""]) {
    const report = check([titles, [...row, changed]])
    assert.equal(report.agreement, "different")
    assert.equal(report.featureAudit.different, 1)
    assert.match(report.issues[0], /项目特征/)
  }
  const truncated = check([titles, [...row, "吊顶\n暗"]])
  assert.match(truncated.issues[0], /第5个字符.*文本结束/)
  assert.throws(() => check([[...titles, "特征描述"], [...row, features, features]]), /重复列/)
  const repeated = check([titles, [...row, features], [...row, features]])
  assert.equal(repeated.matched, 0)
  assert.equal(repeated.featureAudit.unpaired, 1)
  assert.ok(repeated.issues.some(s => s.includes("重复")))
  const absent = check([titles, ["030701009902", ...row.slice(1), features]])
  assert.equal(absent.featureAudit.unpaired, 1)
  assert.ok(absent.issues.some(s => s.includes("缺少")))
  assert.throws(() => check([titles, [...row, features], header, row]), /列序/)
})

test("清单特征缺失和两边均留空时均不计为特征相符", t => {
  const { launch, dir } = setup(t)
  const item = { ...read().bill[0], features: "" }
  const file = "return.json"
  const call = launch({ version: 1, bill: [item], reports: [{ id: "return", file, type: "boq" }] })
  const compare = (features?: string) => {
    writeFileSync(join(dir, file), JSON.stringify([{ ...item, features }]))
    return call("reconcile_boq", { reportId: "return", includeFeatures: true })
  }
  assert.equal(compare().featureAudit.notProvided, 1)
  const empty = compare("")
  assert.equal(empty.featureAudit.blank, 1)
  assert.equal(empty.matched, 0)
  assert.equal(empty.agreement, "different")
})

test("数据准备表只用清单行对量，分部和有独立编号的定额材料分开统计", t => {
  const { dir, call } = setup(t)
  const file = "items.xlsx"
  const sample = read().bill[0]
  const titles = ["序号", "类型", "清单号", "定额号", "材料代码", "项目名称", "基本单位", "数量", "规格", "备注"]
  const rows = [
    ["", "", "", "", "", "项目名称", "计量单位"],
    ["", "分部", "0101", "", "", "设备安装"],
    [1, "清单", sample.code, "", "", sample.name, sample.unit, sample.quantity, sample.features, sample.features],
    [2, "定额", "", "AA0001", "", "安装", "10台", 0.2],
    [3, "材料", "", "", "A100", "设备", "台", 2],
  ]
  function check(input: (number | string)[][], includeFeatures: boolean) {
    writeFileSync(join(dir, file), workbook([{ sheet: "数据准备表", rows: input }]))
    return call("reconcile_boq", { file, includeFeatures })
  }
  const basic = check([titles, ...rows], false)
  assert.deepEqual(basic.preparation, { sections: 1, quotas: 1, materials: 1 })
  assert.equal(basic.actual, 1)
  assert.equal(basic.matched, 1)
  assert.equal(basic.featureAudit.notProvided, 1)
  const strict = check([titles, ...rows], true)
  assert.equal(strict.agreement, "different")
  assert.match(strict.issues[0], /数据准备表 第4行 .*未提供项目特征/)
  const extended = check([[...titles, "项目特征"], ...rows.map(r => [...r, r[1] === "清单" ? sample.features : ""])], true)
  assert.equal(extended.agreement, "matched")
  assert.equal(extended.featureAudit.matched, 1)
  const bad = check([titles, ...rows, [4, "未知", "99"], [5, "分部", sample.code], [6, "定额", "", "", "", "重计"]], false)
  assert.equal(bad.agreement, "different")
  assert.equal(bad.issueCount, 3)
  assert.match(bad.issues[0], /第7行 .*类型/)
  assert.throws(() => check([["项目名称", "基本单位", "数量", "清单号"], [sample.name, "台", 2, code]], false), /没有可比较/)
})

test("核对汇总下逐条明细，数量相同但计算式不同仍保留差异", t => {
  const { dir, launch } = setup(t)
  const report = { id: "levels", type: "quantities", source: "room", file: "levels.xlsx" }
  const source = { id: "room", kind: "project", file: "sample.json" }
  writeFileSync(join(dir, source.file), readFileSync(new URL("../../examples/room/room.json", import.meta.url)))
  const check = (expression: string) => {
    const table = workbook([{ sheet: "数量", rows: [
      ["序号", "项目名称", "区域", "规格型号", "单位", "工程量", "倍数", "计算式"],
      ["1", "风机盘管", "M-01", "FC-01", "台", 1, "", ""],
      ["1.1", "风机盘管", "M-01", "FC-01", "台", 1, 1, expression],
    ] }])
    writeFileSync(join(dir, report.file), table)
    const call = launch({ version: 1, sources: [source], reports: [report] })
    return call("reconcile_report", { ...project, reportId: "levels" })
  }
  assert.equal(check("1").counts.same, 1)
  assert.equal(check("1").detailAudit.matched, 1)
  assert.equal(check("2").agreement, "needsReview")
})

test("配置和写入边界拒绝路径逃逸、上次指纹及修改过的副本", t => {
  const { dir, call, launch } = setup(t)
  for (const file of ["../other.json", "/foo", "C:/foo", "link\\name", "x:stream", "NUL.dwg", ".git/config"]) {
    assert.throws(() => launch({ version: 1, sources: [{ id: "x", kind: "project", file }] }))
  }
  assert.throws(() => call("project_capabilities", { ...project, expectedSha256: "f".repeat(64) }), /指纹/)
  assert.throws(() => call("prepare_trial_copy", { ...project, label: ".." }))
  const { planId } = call("plan_hvac_floors", project)
  const { saved } = call("apply_hvac_floors", { ...project, expectedPlanId: planId })
  assert.ok(saved)
  writeFileSync(join(dir, saved.file), "unrelated")
  assert.throws(() => call("query_quantities", { ...project, revision: saved.revision }), /指纹/)
  assert.throws(() => call("apply_hvac_floors", { ...project, expectedPlanId: planId }), /占用/)
  assert.equal(readFileSync(join(dir, saved.file), "utf8"), "unrelated")
})

const bridge = fileURLToPath(new URL("../../native/drawing/bin/DwgQuery.dll", import.meta.url))
test("辅助图导出只保留两条净线和一条文字，保存后可从新会话读取", { skip: !existsSync(bridge) }, t => {
  const { dir, call } = setup(t)
  const plan = call("export_assist_dwg", request)
  const result = call("export_assist_dwg", { ...request, save: true, details: true, expectedPlanId: plan.planId })
  assert.equal(result.netSegments, 2)
  assert.equal(result.mapping?.length, 3)
  assert.ok(result.saved)
  const again = createLocalSession(dir, profile).project
  const source = result.saved.dwg.file
  assert.equal(again("query_entities", { source }).result.matched, 3)
  const paths = result.mapping.filter(item => item.kind === "line").map(item => item.target)
  const measured = again("measure_run", { source, mmPerUnit: 1, runs: [{ id: "duct", segments: paths }] })
  assert.equal(measured.totals.lengthM, 2.2)
})

test("DWG 核量图按计数文字方向绘制，旋转不移动设备中心", { skip: !existsSync(bridge) }, t => {
  const { dir, call, launch } = setup(t)
  const preview = call("export_assist_dwg", request)
  const copy = call("export_assist_dwg", { ...request, save: true, expectedPlanId: preview.planId }).saved
  assert.ok(copy)
  writeFileSync(join(dir, "room.json"), readFileSync(new URL("../../examples/room/room.json", import.meta.url)))
  const render = (degrees?: number) => {
    const label = { handle: "B1", text: "FC-01", area: "M-01", position: [450, 550], width: 300, height: 100, degrees }
    const inspect = launch({ version: 1, sources: [
      { id: "plan", kind: "drawing", file: copy.dwg.file },
      { id: "room", kind: "project", file: "room.json", drawing: "plan", offset: [0, 0], labels: [label] },
    ] })
    const value = inspect("preview_dwg", { ...drawing, bounds: [0, 0, 3200, 2500], width: 800, equipment: project })
    const { items } = z.object({ equipment: z.object({ items: z.array(z.object({
      handle: z.string(), degrees: z.number(), center: z.array(z.number()),
    })) }) }).parse(value.metadata.result).equipment
    assert.deepEqual(items, [{ handle: "B1", degrees: degrees ?? 0, center: [450, 550] }])
    return value.metadata.sha256
  }
  const flat = render()
  assert.equal(render(0), flat)
  assert.notEqual(render(90), flat)
  assert.throws(() => render(45))
})

test("可从干净目录建立初始配置并检查三种输入结构", t => {
  const dir = folder(t)
  for (const file of ["room", "plan", "quantities", "profile"]) writeFileSync(join(dir, file + ".json"),
    readFileSync(new URL("../../examples/room/" + file + ".json", import.meta.url)))
  const data = initialProfile(dir)
  assert.deepEqual(data.sources.map(s => s.kind).sort(), ["drawing", "project"])
  assert.doesNotThrow(() => sourceProfile.parse(data))
  for (const name of ["profile", "drawing", "calibration"]) assert.equal(schema(name).type, "object")
  assert.throws(() => schema("external"))
})

test("交付检查优先选择双指纹对应的报表，无法区分时保留候选编号", t => {
  const { dir, launch } = setup(t)
  const projectBytes = readFileSync(new URL("../../examples/room/room.json", import.meta.url))
  const quantities = readFileSync(new URL("../../examples/room/quantities.json", import.meta.url))
  writeFileSync(join(dir, "room.json"), projectBytes)
  writeFileSync(join(dir, "quantities.json"), quantities)
  const source = { id: "room", file: "room.json", kind: "project" }
  const common = { id: "older", source: "room", file: "quantities.json", type: "quantities" }
  const linked = { ...common, id: "paired", sha256: digest(quantities), projectSha256: digest(projectBytes) }
  const data = { version: 1, sources: [source], reports: [common, linked] }
  assert.equal(launch(data)("check_delivery", project).report?.reportId, "paired")
  const call = launch({ ...data, reports: [linked, { ...linked, id: "other" }] })
  assert.equal(call("check_delivery", project).reportOptions?.length, 2)
  assert.equal(call("check_delivery", { ...project, reportId: "other" }).report?.paired, true)
})

test("回到图纸重取扣长和截面，区分图元偏移、变径和缺少预设", t => {
  const { call, launch } = setup(t)
  const full = call("plan_hvac_floors", project)
  const saved = call("apply_hvac_floors", { ...project, expectedPlanId: full.planId })
  const revision = { ...project, revision: saved.revision, traceSource: true }
  const profileData = { ...read(), root: fileURLToPath(new URL("../../examples/room", import.meta.url)) }
  const plan = profileData.sources.find(item => item.id === "plan")
  const supply = plan?.routes.find(item => item.handle === "D1")
  assert.ok(plan && supply)
  const measured = call("query_ducts", revision).trace
  assert.equal(measured?.checks[0]?.deductedMm, 200)
  assert.equal(measured?.checks[1]?.sectionMatches, true)
  assert.equal(call("query_condensate", revision).trace?.matched, 3)
  const resize = { ...project, revision: saved.revision, mode: "replace", handles: ["D1"], testSectionMm: [500, 250] }
  const changed = call("apply_ducts", { ...resize, expectedPlanId: call("plan_ducts", resize).planId })
  const traced = call("query_ducts", { ...revision, revision: changed.revision }).trace
  assert.equal(traced?.geometryChanged, 0)
  assert.equal(traced?.sectionChanged, 2)
  assert.equal(traced?.matched, 0)
  plan.runs.push({ ...plan.runs[0], preset: "renovation" })
  assert.throws(() => launch(profileData)("query_ducts", revision), /runPreset/)
  supply.runPreset = "supply"
  assert.equal(launch(profileData)("query_ducts", revision).trace?.matched, 2)
  const room = profileData.sources.find(item => item.id === "room")
  assert.ok(room)
  room.offset = [12, 0]
  const shifted = launch(profileData)
  assert.equal(shifted("query_condensate", revision).trace?.geometryChanged, 3)
  assert.throws(() => shifted("preview_dwg", { ...drawing, equipment: { ...project, focusHandle: "B1" } }), /平移量/)
})

test("干管只有在登记的汇入点处分径，核对管径文字、引线和中心线", t => {
  const { dir, launch } = setup(t)
  writeFileSync(join(dir, "room.json"), readFileSync(new URL("../../examples/room/room.json", import.meta.url)))
  const drawing = { entities: [
    { path: "A1", kind: "Line", layer: "DRAIN", at: [0, 0], end: [3800, 0] },
    { path: "A2", kind: "Line", layer: "DRAIN", at: [1300, 800], end: [1300, 0] },
    { path: "B1", kind: "Text", layer: "NOTE", at: [1600, 500], text: "DN40" },
    { path: "B2", kind: "Line", layer: "NOTE", at: [1600, 0], end: [1600, 500] },
  ] }
  const file = join(dir, "main.json")
  writeFileSync(file, JSON.stringify(drawing))
  const request = { version: 1, sources: [
    { id: "plan", kind: "drawing", file: "main.json", routes: [
      { id: "line", sheet: "M-01", floor: "1", centerlines: ["A1"],
        pipeEvidence: { junction: "A2", label: "B1", leader: "B2" },
        segments: [{ id: "p1", sheet: "M-01", group: "drain", kind: "pipe", diameter: 40,
          from: [1300, 0], to: [3800, 0] }] },
    ] },
    { id: "room", kind: "project", file: "room.json", drawing: "plan", offset: [0, 0] },
  ] }
  const run = launch(request)
  const proposal = run("plan_condensate", project)
  const { revision } = run("apply_condensate", { ...project, expectedPlanId: proposal.planId })
  const trace = () => run("query_condensate", { ...project, revision, traceSource: true }).trace
  assert.equal(trace()?.matched, 1)
  drawing.entities[2].text = "DN50"
  writeFileSync(file, JSON.stringify(drawing))
  assert.equal(trace()?.sectionChanged, 1)
  drawing.entities[1].end = [1100, 0]
  writeFileSync(file, JSON.stringify(drawing))
  assert.equal(trace()?.geometryChanged, 1)
})
