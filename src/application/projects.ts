import { z } from "zod"

import { checked } from "../contracts/model.js"
import { operation, page } from "../contracts/operations.js"
import type { FormatAdapter, ProjectPorts, ProjectSnapshot } from "../contracts/ports.js"
import { projectArgs, projectChanges } from "../contracts/projects.js"
import type { ProjectChanges } from "../contracts/projects.js"
import { projectDiff } from "../domain/project-diff.js"
import { canonical } from "../domain/revisions.js"
import { paginate } from "./pagination.js"

interface Filter {
  tableId?: string
  rowId?: string
  area?: string
  contains?: string
}

function matches(item: Required<Omit<Filter, "contains">>, args: Filter) {
  return (["tableId", "rowId", "area"] as const).every(k => !args[k] || args[k] === item[k]) &&
    (!args.contains || Object.values(item).some(value =>
      typeof value === "string" && value.toLowerCase().includes(args.contains?.toLowerCase() ?? "")))
}

function describe(snapshot: ProjectSnapshot) {
  return { title: snapshot.title, tables: snapshot.tables, areas: snapshot.areas,
    capabilities: snapshot.capabilities, rowCount: snapshot.rows.length, lineCount: snapshot.lines.length }
}

export function projectOperations(ports?: ProjectPorts) {
  const formats = ports?.formats ?? []
  const bySuffix = new Map<string, FormatAdapter>()
  const ids = new Set<string>()
  for (const format of formats) {
    if (ids.has(format.id) || !format.extensions.length) throw new Error("重复或缺少后缀的工程格式")
    ids.add(format.id)
    for (const ext of format.extensions) {
      const key = ext.toLowerCase()
      if (!/^\.[a-z0-9]+$/.test(key) || bySuffix.has(key)) throw new Error("工程后缀无效或重复")
      bySuffix.set(key, format)
    }
  }
  function active() {
    if (!ports?.workspace) throw new Error("启动时请用 --projects 指定本机工程目录的绝对路径")
    return { ...ports, workspace: ports.workspace }
  }
  const adapter = (file: string) => bySuffix.get(file.slice(file.lastIndexOf(".")).toLowerCase())
  function read(file: string, expected?: string) {
    const { workspace } = active()
    const format = adapter(file)
    if (!format) throw new Error("未接入该文件格式，请查看 list_formats")
    const bytes = workspace.read(file, format.maxBytes)
    const sha256 = workspace.digest(bytes)
    if (expected && expected !== sha256) throw new Error("工程已变化，请重新读取并预演")
    const data = format.read(bytes)
    return { format, bytes, data, meta: { file, format: format.id, sha256 } }
  }

  function prepare(file: string, expected: string, changes: ProjectChanges) {
    const { workspace, fingerprint } = active()
    const current = read(file, expected)
    const { format, data, bytes } = current
    const actions = changes.updateRows?.length ?? 0
    const ids = [...(changes.add ?? []), ...(changes.replace ?? []), ...(changes.resizeDucts ?? [])].map(s => s.id).concat(changes.remove ?? [])
    const rows = (changes.updateRows ?? []).map(r => r.rowId)
    if (ids.length + actions === 0 || new Set(ids).size !== ids.length || new Set(rows).size !== rows.length)
      throw new Error("请提供改动，同一对象只能指定一次")
    if (actions && !data.capabilities.updateRows) throw new Error("该工程不支持直接修改汇总行")
    if (changes.resizeDucts && !data.capabilities.resizeDucts)
      throw new Error("当前工程没有已核对的通风系统和可用截面")
    const revised = format.revise(bytes, changes)
    if (!revised.length || revised.length > format.maxBytes) throw new Error("副本大小不在可用范围内")
    const checked = format.read(revised)
    const diff = projectDiff(data, checked)
    if (!diff.items.length) throw new Error("没有实际变化")
    const proposedSha256 = workspace.digest(revised)
    const planId = fingerprint(JSON.stringify(canonical({ operation: "copy/1", ...current.meta, changes, proposedSha256 })))
    const output = "copy-" + proposedSha256.slice(0, 20) + file.slice(file.lastIndexOf("."))
    return { planId, proposedSha256, output, revised, diff, meta: current.meta, result: describe(checked) }
  }

  return {
    list_formats: operation(z.strictObject({}), "查询本机已接入的格式及工程目录是否就绪。", () => ({
      configured: !!ports?.workspace, formats: formats.map(({ id, label, extensions, maxBytes }) =>
        ({ id, label, extensions, maxBytes })), setup: "启动时用 --projects 指定本机工程目录的绝对路径",
    })),
    list_projects: operation(z.strictObject(page), "列出已指定目录内的候选工程。请逐个检查可用操作。", args => {
      const list = active().workspace.candidates().flatMap(entry => {
        if (/^profile-[a-f0-9]{20}\.json$/i.test(entry.file)) return []
        const format = adapter(entry.file)
        return format ? [{ ...entry, format: format.id }] : []
      })
      return paginate(list, args)
    }),
    inspect_project: operation(projectArgs.inspect, "读文件指纹、图纸表、可识别的分区和可执行操作。先核对坐标单位。", args => {
      const source = read(args.file, args.expectedSha256)
      return { ...source.meta, ...describe(source.data) }
    }),
    query_project_rows: operation(projectArgs.rows, "查区域、工程行、名称、规格、计算式或汇总状态。翻页时沿用文件指纹。", args => {
      const { data, meta } = read(args.file, args.expectedSha256)
      const rows = data.rows.filter(r => matches(r, args) && (!args.rowNumber || r.rowNumber === args.rowNumber))
      return { ...meta, ...paginate(rows, args) }
    }),
    query_project_lines: operation(projectArgs.lines, "查可识别的管段、端点、规格和对应的工程行。平面坐标单位为毫米。", args => {
      const { data, meta } = read(args.file, args.expectedSha256)
      if (!data.capabilities.readLines) throw new Error(data.capabilities.notes.join(" ") || "当前只能读取工程量明细")
      const lines = data.lines.filter(r => matches(r, args) && (!args.id || r.id === args.id) && (!args.kind || r.kind === args.kind))
      return { ...meta, ...paginate(lines, args) }
    }),
    plan_project_changes: operation(projectArgs.plan,
      "预演工程修改。管段 sheet 填分区，group 填线路名。replace 提交完整管段。resizeDucts 仅在 resizableTo 中选截面。查看明细和管段差异，确认后才另存。", args => {
        const { planId, meta, output, proposedSha256, diff, result } = prepare(args.file, args.expectedSha256, args.changes)
        active().plans.save(planId, args.changes)
        return { ...meta, planId, output, proposedSha256, rows: diff.rows, lines: diff.lines, result, ...paginate(diff.items, args) }
      }),
    save_project_copy: operation(projectArgs.save, "核对计划、另存并重读副本。跨会话时同时提交原变更。保留原文件。", args => {
      const { plans, workspace } = active()
      const saved = args.changes ?? plans.read(args.expectedPlanId)
      if (!saved) throw new Error("本会话没有该计划，请重新预演或传入原变更")
      const next = prepare(args.file, args.expectedSha256, checked(projectChanges, saved))
      if (next.planId !== args.expectedPlanId) throw new Error("工程或计划号不匹配，请重新预演")
      const format = adapter(args.file)
      if (!format || workspace.digest(workspace.read(args.file, format.maxBytes)) !== args.expectedSha256)
        throw new Error("另存前工程已变化，已停止写入")
      const created = workspace.publish(next.output, next.revised)
      const copy = read(next.output, next.proposedSha256)
      return { ...copy.meta, ...describe(copy.data), created, planId: next.planId, sourceSha256: args.expectedSha256 }
    }, true),
    compare_projects: operation(projectArgs.diff, "按编号比较两份工程的明细和图形，列出数量、属性或坐标变化。", args => {
      const a = read(args.before, args.beforeSha256), b = read(args.after, args.afterSha256)
      const diff = projectDiff(a.data, b.data)
      return { before: a.meta, after: b.meta, rows: diff.rows, lines: diff.lines,
        comparedLines: a.data.capabilities.readLines && b.data.capabilities.readLines, ...paginate(diff.items, args) }
    }),
  }
}
