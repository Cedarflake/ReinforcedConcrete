import { project, validate } from "../contracts/model.mjs"
import { tools } from "../contracts/tools.mjs"
import { canonical, compare, edit, reconcile } from "../domain/revisions.mjs"
import { keyOf, takeoff } from "../domain/takeoff.mjs"

function page(rows, { offset = 0, limit = 30 }) {
  const items = rows.slice(offset, offset + limit)
  return { count: rows.length, items, nextOffset: offset + items.length < rows.length ? offset + items.length : null }
}

export function createSession({ readExample, versions, plans, fingerprint }) {
  const hash = value => fingerprint(JSON.stringify(canonical(value)))
  const revision = model => hash(model).slice(0, 16)
  const contracts = new Map(tools.map(tool => [tool.name, tool.inputSchema]))
  function inspect(model) {
    validate(project, model)
    const result = takeoff(model)
    if (model.report?.length) reconcile(result.groups, model.report)
    return result
  }
  function stable(model) {
    const sorted = canonical(model)
    sorted.segments.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
    return sorted
  }
  function open(input) {
    const model = stable(input)
    const result = inspect(model)
    const version = revision(model)
    versions.save(version, model)
    return { version, title: model.title, segments: result.segments, totals: result.totals, groups: result.groups }
  }
  function load(version) {
    const model = versions.read(version)
    if (!model || revision(model) !== version) throw new Error("找不到匹配的版本，请重新打开数据")
    return model
  }
  function preview(args) {
    const source = load(args.version)
    const operations = { ...args }
    if (args.restore) {
      const prior = load(args.restore.version)
      const available = new Map(prior.segments.map(line => [line.id, line]))
      const present = new Set(source.segments.map(line => line.id))
      operations.add = [...(args.add ?? [])]
      operations.replace = [...(args.replace ?? [])]
      for (const id of args.restore.ids) {
        if (!available.has(id)) throw new Error("原版里没有要恢复的管段 " + id)
        const target = present.has(id) ? operations.replace : operations.add
        target.push(available.get(id))
      }
    }
    const changed = stable(edit(source, operations))
    const diff = compare(inspect(source), inspect(changed))
    if (!diff.changes.length) throw new Error("没有实际变化")
    const plan = { before: args.version, after: revision(changed), request: canonical(args) }
    const planId = hash(plan)
    return { planId, plan, changed, diff }
  }
  function call(name, args = {}) {
    if (!contracts.has(name)) throw new Error("未知操作")
    validate(contracts.get(name), args)
    switch (name) {
      case "open_example": return open(readExample())
      case "open_model": return open(args.model)
      case "export_model": return { version: args.version, model: canonical(load(args.version)) }
      case "locate_lines": {
        const result = inspect(load(args.version))
        const lines = result.lines.filter(line => ["sheet", "id", "group"].every(k => !args[k] || args[k] === line[k]))
        const window = page(lines, args)
        const relevant = new Set(window.items.map(keyOf))
        const selected = new Map()
        for (const line of lines) {
          const key = keyOf(line)
          selected.set(key, normalizeSum(selected.get(key) ?? 0, line.single))
        }
        return { version: args.version, ...window,
          groups: result.groups.filter(row => relevant.has(keyOf(row))).map(row => ({
            ...row, selectedSingle: selected.get(keyOf(row)),
          })) }
      }
      case "check_report": {
        const model = load(args.version)
        const result = reconcile(inspect(model).groups, model.report)
        return { version: args.version, checked: result.checked, matched: result.matched, ...page(result.rows, args) }
      }
      case "plan_change": {
        const { planId, plan, diff } = preview(args)
        plans.save(planId, plan)
        return { planId, before: plan.before, proposed: plan.after, counts: diff.counts, groups: diff.groups }
      }
      case "save_copy": {
        const plan = plans.read(args.planId)
        if (!plan || plan.before !== args.version || hash(plan) !== args.planId)
          throw new Error("版本和计划号不匹配，请从原版重新预演")
        const next = preview(plan.request)
        if (next.planId !== args.planId || revision(next.changed) !== plan.after)
          throw new Error("计划内容有变，请重新预演")
        return { ...open(next.changed), parent: args.version }
      }
      case "compare_versions": {
        const before = inspect(load(args.before)), after = inspect(load(args.after))
        const diff = compare(before, after)
        return { before: args.before, after: args.after, counts: diff.counts, groups: diff.groups, ...page(diff.changes, args) }
      }
    }
  }
  return { call }
}

function normalizeSum(x, y) {
  return Number((x + y).toFixed(5))
}
