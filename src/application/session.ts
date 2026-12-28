import { z } from "zod"

import { checked, edits, group, id, project, sheet } from "../contracts/model.js"
import type { LineChanges, Model } from "../contracts/model.js"
import { fingerprint, operation, page, registry } from "../contracts/operations.js"
import type { MemoryPorts, ProjectPorts } from "../contracts/ports.js"
import { canonical, compare, edit, reconcile } from "../domain/revisions.js"
import { keyOf, takeoff } from "../domain/takeoff.js"
import { paginate } from "./pagination.js"
import { projectOperations } from "./projects.js"

const version = z.string().regex(/^[a-f0-9]{16}$/)
const versionInput = z.strictObject({ version })
const editRequest = z.strictObject({
  version, ...edits,
  restore: z.strictObject({ version, ids: z.array(id).min(1).max(300) }).optional(),
})
const planRecord = z.strictObject({ before: version, after: version, request: editRequest })

export function createSession(memory: MemoryPorts, files?: ProjectPorts) {
  const { readExample, versions, plans, fingerprint: sum } = memory
  const hash = (value: unknown) => sum(JSON.stringify(canonical(value)))
  const revision = (model: Model) => hash(model).slice(0, 16)

  function inspect(model: Model) {
    checked(project, model)
    const result = takeoff(model)
    if (model.report?.length) reconcile(result.groups, model.report)
    return result
  }
  function stable(input: Model) {
    const model = checked(project, input)
    model.segments.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
    return model
  }
  function open(input: Model) {
    const model = stable(input)
    const result = inspect(model)
    const version = revision(model)
    versions.save(version, model)
    return { version, title: model.title, segments: result.segments, totals: result.totals, groups: result.groups }
  }
  function load(version: string) {
    const model = versions.read(version)
    if (!model || revision(model) !== version) throw new Error("找不到匹配的版本，请重新打开数据")
    return model
  }
  function preview(args: z.output<typeof editRequest>) {
    const source = load(args.version)
    const delta: LineChanges = { ...args }
    if (args.restore) {
      const prior = load(args.restore.version)
      const available = new Map(prior.segments.map(line => [line.id, line]))
      const present = new Set(source.segments.map(line => line.id))
      delta.add = [...(args.add ?? [])]
      delta.replace = [...(args.replace ?? [])]
      for (const id of args.restore.ids) {
        const row = available.get(id)
        if (!row) throw new Error("原版里没有要恢复的管段 " + id)
        const target = present.has(id) ? delta.replace : delta.add
        target.push(row)
      }
    }
    const changed = stable(edit(source, delta))
    const diff = compare(inspect(source), inspect(changed))
    if (!diff.changes.length) throw new Error("没有实际变化")
    const plan = { before: args.version, after: revision(changed), request: args }
    return { planId: hash(plan), plan, changed, diff }
  }

  const memoryOperations = {
    open_example: operation(z.strictObject({}), "打开二标段练习，返回原版编号和分组。", () => open(readExample()), true),
    open_model: operation(z.strictObject({ model: project }), "加载中性管段数据到当前会话，尺寸和坐标使用毫米。",
      ({ model }) => open(model), true),
    export_model: operation(versionInput, "读取会话内的完整底稿，可将 model 保存为 JSON。",
      ({ version }) => ({ version, model: structuredClone(load(version)) })),
    locate_lines: operation(z.strictObject({ version, id: id.optional(), sheet: sheet.optional(),
      group: group.optional(), ...page }), "按平面、线路名或段号查端点、净长、取值和分组计算。", args => {
      const result = inspect(load(args.version))
      const lines = result.lines.filter(line => (["sheet", "id", "group"] as const)
        .every(k => !args[k] || args[k] === line[k]))
      const window = paginate(lines, args)
      const relevant = new Set(window.items.map(keyOf))
      const selected = new Map<string, number>()
      for (const line of lines) {
        const key = keyOf(line)
        selected.set(key, Number(((selected.get(key) ?? 0) + line.single).toFixed(5)))
      }
      return { version: args.version, ...window,
        groups: result.groups.filter(row => relevant.has(keyOf(row))).map(row => ({
          ...row, selectedSingle: selected.get(keyOf(row)),
        })) }
    }),
    check_report: operation(z.strictObject({ version, ...page }), "按平面、类别和规格核对底稿与报表。", args => {
      const model = load(args.version)
      const result = reconcile(inspect(model).groups, model.report)
      return { version: args.version, checked: result.checked, matched: result.matched, ...paginate(result.rows, args) }
    }),
    plan_change: operation(editRequest, "预演会话内增删和替换管段。restore 按原版编号恢复指定段。", args => {
      const { planId, plan, diff } = preview(args)
      plans.save(planId, plan)
      return { planId, before: plan.before, proposed: plan.after, counts: diff.counts, groups: diff.groups }
    }, true),
    save_copy: operation(z.strictObject({ version, planId: fingerprint }), "按已确认的计划另存会话内副本。", args => {
      const cached = planRecord.safeParse(plans.read(args.planId))
      if (!cached.success || cached.data.before !== args.version || hash(cached.data) !== args.planId)
        throw new Error("版本和计划号不匹配，请从原版重新预演")
      const next = preview(cached.data.request)
      if (next.planId !== args.planId || revision(next.changed) !== cached.data.after)
        throw new Error("计划内容有变，请重新预演")
      return { ...open(next.changed), parent: args.version }
    }, true),
    compare_versions: operation(z.strictObject({ before: version, after: version, ...page }),
      "按段号比较会话内的两个版本，包含位置变化。", args => {
        const diff = compare(inspect(load(args.before)), inspect(load(args.after)))
        return { before: args.before, after: args.after, counts: diff.counts, groups: diff.groups,
          ...paginate(diff.changes, args) }
      }),
  }
  return registry({ ...memoryOperations, ...projectOperations(files) })
}

export type Session = ReturnType<typeof createSession>
