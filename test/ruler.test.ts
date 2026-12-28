import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, relative, resolve } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

import ts from "typescript"
import { z } from "zod"

import { createLocalSession } from "../runtime.js"
import type { Model, Point } from "../src/contracts/model.js"
import type { Store } from "../src/contracts/ports.js"
import { localPorts } from "../src/adapters/local.js"
import { practice } from "../src/application/practice.js"
import { createSession } from "../src/application/session.js"
import { lessonPage } from "../src/interfaces/lesson.js"

const root = fileURLToPath(new URL("../../", import.meta.url))
const session = () => createSession(localPorts())
const fixture = () => localPorts().readExample()
const exec = (args: string[], input = "") => {
  const child = spawnSync(process.execPath, [join(root, "dist", "ruler.js"), ...args], {
    cwd: root, input, encoding: "utf8", windowsHide: true, timeout: 10000,
  })
  assert.equal(child.status, 0, child.stderr)
  return child.stdout.trim()
}

test("两段漏项可逐段恢复，原版编号保持一致", () => {
  const result = practice(session().call)
  assert.equal(result.report.checked, 2)
  assert.equal(result.report.matched, 2)
  assert.deepEqual(result.south.items.map(r => r.storedM), [0.31, 0.85])
  assert.equal(result.south.groups[0].selectedSingle, 1.16)
  assert.equal(result.south.groups[0].quantity, 3.79)
  assert.equal(result.copy.totals.pipe?.quantity, 2.63)
  assert.equal(result.delta.matched, 1)
  assert.equal(result.diff.groups[0].delta, -1.16)
  assert.deepEqual(result.diff.items.map(d => d.id), ["S1", "S2"])
  assert.equal(result.restore.groups[0].delta, 1.16)
  assert.equal(result.final.version, result.original.version)
  assert.equal(result.check.count, 0)
})

test("三层汇总不使用单层显示值相乘", () => {
  const { ducts } = practice(session().call)
  assert.equal(ducts.items[1].netMm, 628.31853072)
  assert.equal(ducts.items[1].storedM, 0.63)
  const g = ducts.groups[0]
  assert.deepEqual([g.singleUnrounded, g.single, g.quantity], [5.145, 5.15, 15.44])
  assert.notEqual(Math.round(g.single * g.repeat * 100), Math.round(g.quantity * 100))
})

test("线段交叉及共端点允许，反向重叠和重复圆弧拒绝", () => {
  const { call } = session()
  const [a, b, , , bend] = fixture().segments
  const open = (segments: unknown[]) => call("open_model", { model: { title: "几何", segments } })
  const cross = { ...a, id: "cross", from: [200, -40], to: [200, 40] }
  assert.equal(open([a, b, cross]).segments, 3)
  assert.throws(() => open([a, { ...a, id: "dup", from: [400, 0], to: [280, 0] }]), /重叠/)
  const other = { ...bend, from: bend.to, to: bend.from, sweep: -90, id: "reverse" }
  assert.throws(() => open([bend, other]), /重复|重叠/)
  assert.throws(() => open([{ ...bend, sweep: -90 }]), /终点/)
  assert.equal(open([bend, { ...other, sheet: "L4" }]).segments, 2)
})

test("扣除区间先求并集，净段分别取值，不重复扣长", () => {
  const { call } = session()
  const input = { ...fixture().segments[0], to: [1000, 0], cuts: [[210, 300], [150, 250]] }
  const open = (line: unknown) => call("open_model", { model: { title: "扣长", segments: [line] } })
  const r = open(input)
  assert.equal(r.totals.pipe?.quantity, 0.85)
  const row = call("locate_lines", { version: r.version }).items[0]
  assert.equal(row.deductedMm, 150)
  assert.deepEqual(row.piecesM, [0.15, 0.7])
  assert.throws(() => open({ ...input, cuts: [[100, 1100]] }), /以内/)
  assert.throws(() => open({ ...input, cuts: [[0, 1000]] }), /全部扣除/)
  assert.equal(open({ ...input, to: [5, 0], cuts: [] }).totals.pipe?.quantity, 0.01)
})

test("弧线跨过零度可与相邻弧接续，镜像、扣长和局部重合独立核对", () => {
  const point = (angle: number): Point => [1000 * Math.cos(angle * Math.PI / 180), 1000 * Math.sin(angle * Math.PI / 180)]
  const arc = (id: string, a: number, b: number) => ({ ...fixture().segments[0], id, from: point(a), to: point(b), center: [0, 0], sweep: b - a })
  const { call } = session()
  const open = (...segments: unknown[]) => call("open_model", { model: { title: "跨零", segments } })
  assert.equal(open(arc("a", 350, 370), arc("b", 10, 30)).totals.pipe?.quantity, 0.7)
  assert.equal(open(arc("a", -10, 10)).totals.pipe?.quantity, open(arc("b", 10, -10)).totals.pipe?.quantity)
  assert.throws(() => open(arc("a", 350, 370), arc("b", 30, 5)), /重叠/)
  const r = open({ ...arc("q", 0, 90), cuts: [[300, 500], [450, 600]] })
  const row = call("locate_lines", { version: r.version }).items[0]
  assert.equal(row.deductedMm, 300)
  assert.deepEqual(row.piecesM, [0.3, 0.97])
})

test("分组报表翻页保留全部行，半厘米边界逐段进位", () => {
  const rows = Array.from({ length: 103 }, (_, i) => ({ ...fixture().segments[0], id: "p" + i,
    sheet: "L" + i, from: [0, 0], to: [1005, 0] }))
  const report = rows.map(s => ({ sheet: s.sheet, kind: "pipe", spec: "DN25", unit: "m", quantity: 1.01 }))
  const { call } = session()
  const { version } = call("open_model", { model: { title: "翻页", segments: rows, report } })
  const first = call("check_report", { version, limit: 100 })
  const second = call("check_report", { version, offset: first.nextOffset })
  assert.deepEqual([first.matched, first.items.length, first.nextOffset, second.items.length, second.nextOffset],
    [103, 100, 100, 3, null])
  assert.equal(new Set([...first.items, ...second.items].map(r => r.sheet)).size, 103)
  assert.throws(() => call("locate_lines", { version, limit: 101 }), /范围/)
})

test("同长移位仍有版本差异，位置变化不会误报为数量变化", () => {
  const { call } = session()
  const model = fixture()
  const open = () => call("open_model", { model }).version
  const before = open()
  model.segments.reverse()
  assert.equal(open(), before)
  const line = model.segments.find(s => s.id === "N1")
  assert.ok(line)
  line.from[1] += 100
  line.to[1] += 100
  const after = open()
  const diff = call("compare_versions", { before, after })
  assert.equal(diff.counts.modified, 1)
  assert.equal(diff.items[0].id, "N1")
  assert.deepEqual(diff.groups, [])
})

test("预演限定版本并保留旧版，清空的管段可以找回", () => {
  const { call } = session()
  const { version } = call("open_example")
  const original = call("locate_lines", { version, group: "南窗", limit: 1 })
  assert.deepEqual([original.count, original.nextOffset, original.groups[0].selectedSingle], [2, 1, 1.16])
  const plan = call("plan_change", { version, remove: ["S1", "S2", "N1"] })
  assert.throws(() => call("locate_lines", { version: plan.proposed }), /找不到/)
  const copy = call("save_copy", { version, planId: plan.planId })
  assert.equal(call("save_copy", { version, planId: plan.planId }).version, copy.version)
  assert.throws(() => call("save_copy", { version: copy.version, planId: plan.planId }), /不匹配/)
  assert.equal(call("check_report", { version: copy.version }).items.find(r => r.kind === "pipe")?.status, "missingModel")
  assert.equal(call("locate_lines", { version }).count, 6)
  assert.throws(() => session().call("locate_lines", { version }), /版本/)
})

test("报表单位错误、重复分组与缺行独立处理", () => {
  const { call } = session()
  const model = fixture()
  assert.ok(model.report)
  model.report[0].unit = "m²"
  model.report.pop()
  const { version } = call("open_model", { model })
  const rows = call("check_report", { version }).items
  assert.deepEqual(rows.map(r => r.status).sort(), ["missingReport", "unitMismatch"])
  assert.ok(rows.every(row => row.delta === null))
  model.report.push(model.report[0])
  assert.throws(() => call("open_model", { model }), /重复汇总/)
})

test("副本不接受缺失、重复或矛盾的段号，输入不能指定外部路径", () => {
  const { call } = session()
  const { version } = call("open_example")
  const a = fixture().segments[0]
  assert.throws(() => call("open_example", { path: "secret" }), /格式/)
  assert.throws(() => call("plan_change", { version, remove: ["miss"] }), /找不到/)
  assert.throws(() => call("plan_change", { version, remove: ["S1"], replace: [a] }), /一次/)
  assert.throws(() => call("plan_change", { version, add: [a] }), /同名/)
  assert.throws(() => call("plan_change", { version, replace: [{ ...a, repeat: 2 }] }), /倍数不一致/)
  assert.throws(() => call("plan_change", { version, replace: [{ ...a, size: [200, 200] }] }), /管/)
  assert.throws(() => call("plan_change", { version, replace: [a] }), /实际变化/)
  const p = call("plan_change", { version, replace: [{ ...a, to: [580, 0] }] })
  assert.equal(p.groups[0].delta, 0.27)
})

test("执行入口和标准输入输出对同一实例给出相同数量，通知不触发写入", () => {
  const v = session().call("open_example")
  const check = z.object({ totals: z.unknown() }).parse(JSON.parse(exec(["check", "examples/site.json"])))
  assert.deepEqual(check.totals, v.totals)
  const tool = (name: string, args: object = {}, id?: number) => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } })
  const packets = [
    tool("open_example", {}, 1),
    { jsonrpc: "2.0", id: 2, method: "initialize", params: { protocolVersion: "2025-06-18" } },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { jsonrpc: "2.0", id: 3, method: "tools/list" },
    tool("open_example"),
    tool("locate_lines", { version: v.version }, 4),
    tool("open_example", {}, 5),
    tool("locate_lines", { version: v.version, group: "南窗" }, 6),
    tool("not_registered", {}, 7),
  ]
  const envelope = z.object({ id: z.number(), error: z.object({ code: z.number() }).optional(),
    result: z.looseObject({ structuredContent: z.looseObject({ count: z.number().optional() }).optional() }).optional() })
  const replies = exec(["--stdio"], packets.map(p => JSON.stringify(p)).join("\n") + "\n").split("\n").map(s => envelope.parse(JSON.parse(s)))
  assert.deepEqual(replies.map(r => r.id), [1, 2, 3, 4, 5, 6, 7])
  assert.equal(replies[0].error?.code, -32002)
  assert.equal(replies[1].result?.protocolVersion, "2025-06-18")
  assert.deepEqual(replies[2].result?.tools, createLocalSession().tools)
  assert.equal(replies[3].result?.isError, true)
  assert.deepEqual(replies[4].result?.structuredContent, v)
  assert.equal(replies[5].result?.structuredContent?.count, 2)
  assert.equal(replies[6].error?.code, -32602)
})

test("应用可以切换样例源、存储和指纹实现，不接触读图程序", () => {
  const fake = <T>(): Store<T> => {
    const items = new Map<string, T>()
    return { read: key => items.get(key), save: (key, value) => items.set(key, value) }
  }
  let reads = 0
  const ports = { versions: fake<Model>(), plans: fake<unknown>(), fingerprint: localPorts().fingerprint,
    readExample() {
      reads++
      return { title: "空白层", segments: [] }
    }, }
  const { call } = createSession(ports)
  const { version } = call("open_example")
  const { planId } = call("plan_change", { version, add: [fixture().segments[0]] })
  const result = call("save_copy", { version, planId })
  assert.equal(result.segments, 1)
  assert.equal(reads, 1)
  ports.versions.save(result.version, { title: "变更", segments: [] })
  assert.throws(() => call("locate_lines", { version: result.version }), /版本/)
})

test("分层检查禁止核心访问文件、网络、运行时和外层实现", () => {
  const rules: Record<string, string[]> = {
    domain: ["domain", "contracts"],
    contracts: ["contracts", "zod"],
    application: ["domain", "contracts", "application", "zod"],
    adapters: ["domain", "adapters", "node:child_process", "contracts", "node:crypto", "node:fs", "node:url", "node:path",
      "node:zlib", "zod", "iconv-lite", "@xmldom/xmldom"],
    interfaces: ["interfaces", "application", "contracts", "node:events", "node:process"],
  }
  const src = join(root, "src")
  assert.deepEqual(readdirSync(src).sort(), Object.keys(rules).sort())
  for (const [layer, allowed] of Object.entries(rules)) {
    const folder = join(src, layer)
    for (const file of readdirSync(folder, { recursive: true, encoding: "utf8" })) {
      if (!file.endsWith(".ts")) continue
      const full = join(folder, file)
      const body = readFileSync(full, "utf8")
      const parsed = ts.createSourceFile(file, body, ts.ScriptTarget.ESNext, true)
      function inspect(node: ts.Node) {
        assert.notEqual(node.kind, ts.SyntaxKind.AnyKeyword, file + " 使用了未受约束的类型")
        assert.ok(!ts.isNonNullExpression(node), file + " 请先核对值存在")
        if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
          const specifier = node.moduleSpecifier
          if (specifier && ts.isStringLiteral(specifier)) {
            const target = specifier.text
            const dep = target.startsWith(".") ? relative(src, resolve(dirname(full), target)).split(/[\\/]/)[0] : target
            assert.ok(allowed.includes(dep), layer + " 不应依赖 " + dep)
            if (dep === "contracts" && layer === "domain") {
              assert.ok(ts.isImportDeclaration(node) && node.importClause?.isTypeOnly, "计量规则仅引用契约类型")
            }
          }
        }
        if (["domain", "contracts", "application"].includes(layer)) {
          assert.notEqual(node.kind, ts.SyntaxKind.ImportKeyword)
          if (ts.isIdentifier(node)) assert.doesNotMatch(node.text, /^(process|globalThis|fetch|XMLHttpRequest|WebSocket|require|eval)$/)
        }
        ts.forEachChild(node, inspect)
      }
      inspect(parsed)
    }
  }
})

test("离线练习使用当前样例的实际结果", () => {
  const page = lessonPage(practice(session().call))
  assert.equal(exec(["page"]), page)
  const index = join(root, "index.html")
  assert.ok(existsSync(index))
  assert.equal(readFileSync(index, "utf8").replaceAll("\r\n", "\n").trim(), page)
  assert.doesNotMatch(page, /<(?:link|script|img)[^>]*(?:href|src)\s*=/i)
  assert.ok(page.includes("1.16") && page.includes("15.44"))
})

test("导出可在另一会话复开，改动导出对象不会改写存档", () => {
  const { call } = session()
  const { version } = call("open_example")
  const { model } = call("export_model", { version })
  assert.equal(session().call("open_model", { model }).version, version)
  model.segments.pop()
  assert.equal(call("export_model", { version }).model.segments.length, 6)
  assert.throws(() => call("export_model", { version, file: "dest" }), /格式/)
})

test("命令行重新核对预演，新建文件可跨进程比对，拒绝覆盖或套用过期计划", () => {
  const folder = mkdtempSync(join(tmpdir(), "takeoff-"))
  const output = join(folder, "copy.json")
  const changes = join(folder, "edits.json")
  const base = "examples/site.json"
  const input = readFileSync(join(root, base), "utf8")
  const run = (...args: string[]) => z.object({
    version: z.string().optional(), proposed: z.string().optional(), planId: z.string().optional(),
    groups: z.array(z.looseObject({ delta: z.number().optional() })),
    totals: z.object({ pipe: z.object({ quantity: z.number() }) }).optional(),
    counts: z.object({ removed: z.number() }).optional(), items: z.array(z.object({ id: z.string() })).optional(),
  }).parse(JSON.parse(exec(args)))
  const reject = (args: string[], pattern: RegExp) => {
    const child = spawnSync(process.execPath, [join(root, "dist", "ruler.js"), ...args], {
      cwd: root, encoding: "utf8", windowsHide: true, timeout: 10000,
    })
    assert.equal(child.status, 1)
    assert.match(child.stderr, pattern)
    assert.equal(child.stdout, "")
  }
  try {
    const request = [base, "examples/omit-south.json"]
    const preview = run("plan", ...request)
    assert.equal(preview.groups[0].delta, -1.16)
    assert.ok(preview.planId)
    assert.equal(preview.counts?.removed, 2)
    writeFileSync(changes, JSON.stringify({ remove: ["N1"] }), { flag: "wx" })
    reject(["save", base, changes, preview.planId, output], /重新试算/)
    assert.ok(!existsSync(output))
    const args = ["save", ...request, preview.planId, output]
    const copy = run(...args)
    assert.equal(copy.version, preview.proposed)
    assert.equal(run("check", output).totals?.pipe?.quantity, 2.63)
    const diff = run("diff", base, output)
    assert.deepEqual(diff.items?.map(x => x.id), ["S1", "S2"])
    assert.equal(diff.groups[0].delta, -1.16)
    const saved = readFileSync(output, "utf8")
    reject(args, /已存在/)
    assert.equal(readFileSync(output, "utf8"), saved)
    assert.equal(readFileSync(join(root, base), "utf8"), input)
  } finally {
    for (const file of [output, changes]) if (existsSync(file)) unlinkSync(file)
    rmdirSync(folder)
  }
})
