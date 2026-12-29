import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, readdirSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import type { TestContext } from "node:test"

import { createLocalSession } from "../runtime.js"
import { ints, u16 } from "../src/adapters/iaz/codec.js"
import { digest } from "../src/adapters/local.js"
import { readQuotaDirectory } from "../src/adapters/pricing/quota-directory.js"
import { archive } from "./support/fixture.js"

function field(text: string) {
  const bytes = Buffer.from(text)
  return text ? Buffer.concat([u16(bytes.length), bytes, Buffer.alloc(1)]) : u16(0)
}
function row(id: number, title: string, range: string, depth = 1) {
  return Buffer.concat([u16(10001), Buffer.alloc(12), ints(id, depth), field(title), field(""), field(range),
    field("\0"), field(""), field(""), field("")])
}
const pack = (data: Buffer) => archive(new Map([["_DeFL.dat", data], ["other", Buffer.from("unrelated")]]))
const table = (...rows: Buffer[]) => Buffer.concat([u16(10000), Buffer.alloc(16), ints(rows.length), ...rows])
const root = row(1, "A 试验分册", "AA0001~AB0010")
const parent = row(2, "A.1 支架（编码：990000001、990000002）", "AA0001~AA0010")
const leaf = row(3, "A.1.2 吊装支架", "AA0009~AA0009", 2)
const other = row(4, "A.10 托架（编码：990000003）", "AA0011~AA0019")
const source = pack(table(root, parent, other, leaf))
const file = "sample.DEKX", sha256 = digest(source)
const code = "990000003001", second = "990000002002"
const assignments = [{ code, records: [3], note: "复核构造" }, { code: second, records: [2, 3] }]
const catalog = { id: "local", file, sha256, assignments }
const bill = [
  { code, name: "吊装", quota: "AA0009" }, { code: second, name: "安装", candidates: ["AA0011"] },
  { code: "990000004001", name: "未选" },
].map(r => ({ ...r, trade: "common", quantity: 2, unit: "个" }))
const rates = ["AA0009", "AA0011"].map(id => ({ id, name: "样例", unit: "个", price: 12.5 }))

function search(call: ReturnType<typeof createLocalSession>["project"], args: object) {
  const result = call("query_quota_catalog", args)
  assert.ok("items" in result)
  return result
}

function setup(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "quota-"))
  const profile = join(dir, "profile.json")
  writeFileSync(join(dir, file), source)
  t.after(() => {
    for (const path of readdirSync(dir)) unlinkSync(join(dir, path))
    rmdirSync(dir)
  })
  function launch(...quotaCatalogs: unknown[]) {
    writeFileSync(profile, JSON.stringify({ version: 1, bill, rates, quotaCatalogs }))
    return createLocalSession(undefined, profile).project
  }
  return { dir, launch, call: createLocalSession(dir).project }
}

test("目录按章节边界、组合关键词和同前缀等位数的编号范围查询", t => {
  const { call, dir } = setup(t)
  assert.deepEqual(call("query_quota_catalog").files?.items, [{ id: file, registered: false }])
  const query = (args: object) => search(call, { catalog: file, ...args })
  const first = query({ section: "a.1", quotaId: "aa0009", limit: 1 })
  assert.equal(first.sha256, sha256)
  assert.equal(first.totalRecords, 4)
  assert.equal(first.count, 2)
  assert.equal(first.nextOffset, 1)
  assert.equal(first.items[0].recordId, 3)
  assert.deepEqual(first.items[0].codeHints, ["990000001", "990000002"])
  assert.equal(first.items[0].hintRecordId, 2)
  assert.equal(query({ section: "A.1", offset: 1 }).count, 2)
  assert.equal(query({ search: "吊装 支架", expectedSha256: sha256 }).count, 1)
  assert.equal(query({ quotaId: "AA9" }).count, 0)
  assert.equal(query({ quotaId: "AA0001" }).count, 1)
  assert.equal(query({ quotaId: "AA0010" }).count, 1)
  assert.equal(query({ recordId: 1, quotaId: "AA0009" }).count, 0)
  assert.throws(() => query({ expectedSha256: "0".repeat(64) }), /指纹/)
  assert.throws(() => query({ catalog: "../" + file }), /未找到/)
  assert.throws(() => query({ root: dir }), /格式或范围/)
  assert.throws(() => call("query_quota_catalog", { section: "A" }), /先指定/)
  assert.deepEqual(readFileSync(join(dir, file)), source)
})

test("复核目录只列差异，保留已选、候选、未选及分页前的原始合计", t => {
  const { dir, launch } = setup(t)
  const call = launch({ ...catalog, root: dir })
  const plain = call("map_quota")
  assert.equal(plain.base, 25)
  assert.ok(!("catalogReview" in plain) && !("lookup" in plain.items[0]))
  const options = { catalog: catalog.id, expectedSha256: sha256 }
  const result = call("map_quota", { ...options, limit: 1 })
  assert.deepEqual(result.counts, { bound: 1, candidate: 1, unbound: 1 })
  assert.equal(result.base, plain.base)
  assert.deepEqual(result.catalogReview, { catalog: catalog.id, sha256, located: 2, unlocated: 1,
    differentCodes: 1, withoutHints: 0, outsideRanges: 1 })
  assert.deepEqual(result.items[0].lookup?.differingRecords, [3])
  assert.equal(result.items[0].lookup?.note, "复核构造")
  assert.deepEqual(result.items[0].lookup?.uncoveredRates, [])
  const subset = call("map_quota", { ...options, codes: [second] })
  assert.equal(subset.catalogReview?.located, 1)
  assert.deepEqual(subset.items[0].lookup?.uncoveredRates, ["AA0011"])
  assert.deepEqual(subset.items[0].lookup?.differingRecords, [])
  assert.equal(subset.base, 0)
  assert.equal(search(call, { ...options, recordId: 3 }).count, 1)
  const noHint = launch({ ...catalog, assignments: [{ code, records: [1] }] })("map_quota", options)
  assert.equal(noHint.catalogReview?.withoutHints, 1)
  assert.equal(noHint.catalogReview?.differentCodes, 0)
  assert.equal(noHint.catalogReview?.unlocated, 2)
  assert.throws(() => call("map_quota", { catalog: file }), /登记/)
  assert.throws(() => call("map_quota", { expectedSha256: sha256 }), /先指定/)
  writeFileSync(join(dir, file), pack(table(root)))
  assert.throws(() => call("map_quota", { catalog: catalog.id }), /指纹/)
  assert.equal(call("map_quota").base, 25)
})

test("重复、失效或越界的目录对应关系不参与核对", t => {
  const { launch } = setup(t)
  for (const bad of [[{ code, records: [1, 1] }], [{ code, records: [99] }],
    [{ code: "990000003999", records: [3] }], [...assignments, assignments[0]]]) {
    const call = launch({ ...catalog, assignments: bad })
    assert.throws(() => call("map_quota", { catalog: catalog.id }), /清单编码|目录记录/)
  }
  assert.throws(() => launch(catalog, catalog)("query_quota_catalog"), /重复/)
  assert.throws(() => launch({ ...catalog, file: "../" + file }))
  assert.throws(() => launch({ ...catalog, file: "note.txt" }))
  const call = launch({ ...catalog, sha256: "f".repeat(64) })
  assert.throws(() => call("query_quota_catalog", { catalog: catalog.id, expectedSha256: sha256 }), /指纹/)
})

test("目录拒绝损坏记录、无效 UTF-8 与尾随数据，重名章节不会传递编码", t => {
  const invalid = table(root)
  invalid[46] = 0xff
  for (const data of [invalid, table(root, root), table(row(1, "A\0B", "")), table(root).subarray(0, -1),
    Buffer.concat([table(root), Buffer.of(0)]), table(row(1, "A", "", 40))])
    assert.throws(() => readQuotaDirectory(pack(data)))
  const { dir, call } = setup(t)
  writeFileSync(join(dir, file), pack(table(parent, row(5, "A.1 另一节（编码：990000004）", ""), leaf)))
  const item = search(call, { catalog: file, recordId: 3 }).items[0]
  assert.deepEqual(item?.codeHints, [])
})
