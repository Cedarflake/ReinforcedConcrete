import { practice } from "../application/practice.mjs"
import { lessonPage } from "./lesson.mjs"

function allPages(call, method, params) {
  const first = call(method, { ...params, limit: 100 })
  const items = [...first.items]
  let offset = first.nextOffset
  while (offset !== null) {
    const page = call(method, { ...params, offset, limit: 100 })
    items.push(...page.items)
    offset = page.nextOffset
  }
  return { ...first, items, nextOffset: null }
}

const pretty = data => JSON.stringify(data, null, 2)

export function command(call, args, { readInput, createFile }) {
  const [action = "demo", file, other, confirmation, output] = args
  const open = path => call("open_model", { model: readInput(path) })
  if (action === "check" && file && args.length === 2) {
    const model = readInput(file)
    const result = call("open_model", { model })
    const report = model.report?.length ? allPages(call, "check_report", { version: result.version }).items : []
    return pretty({ ...result, report })
  }
  if (action === "diff" && args.length === 3) {
    const before = open(file).version, after = open(other).version
    return pretty(allPages(call, "compare_versions", { before, after }))
  }
  if ((action === "plan" && args.length === 3) || (action === "save" && args.length === 5)) {
    const { version } = open(file)
    const edits = readInput(other)
    if (!edits || typeof edits !== "object" || Array.isArray(edits) ||
      Object.keys(edits).some(k => !["add", "replace", "remove"].includes(k)))
      throw new Error("变更文件只可包含 add、replace 和 remove")
    const preview = call("plan_change", { version, ...edits })
    if (action === "plan") return pretty(preview)
    if (confirmation !== preview.planId) throw new Error("底稿、变更或计划号不一致，请重新试算")
    const result = call("save_copy", { version, planId: confirmation })
    const { model } = call("export_model", { version: result.version })
    createFile(output, model)
    return pretty(result)
  }
  if (!file && action === "page") return lessonPage(practice(call))
  if (!file && action === "demo") {
    const { original, south, copy, diff, final, ducts } = practice(call)
    const water = model => model.totals.pipe.quantity.toFixed(2) + " m"
    const group = ducts.groups[0]
    return [
      "钢筋混凝土 · 二标段安装班组",
      "二层冷凝水管 " + water(original),
      ...south.items.map(line => "南窗 " + line.id + "　" + line.netMm + " mm　记 " + line.storedM.toFixed(2) + " m"),
      "试算余量 " + water(copy) + "　差 " + diff.groups[0].delta.toFixed(2) + " m",
      "补回 " + water(final) + "　恢复至原版 " + (original.version === final.version ? "通过" : "需检查"),
      "三层风管 " + group.singleUnrounded + " × " + group.repeat + "　汇总 " + group.quantity + " m²",
    ].join("\n")
  }
  if (action === "--help") return [
    "node ruler.mjs [demo | page | --stdio]",
    "node ruler.mjs check BASE.json",
    "node ruler.mjs plan BASE.json EDITS.json",
    "node ruler.mjs save BASE.json EDITS.json PLAN_ID NEW.json",
    "node ruler.mjs diff BASE.json OTHER.json",
  ].join("\n")
  throw new Error("请用 --help 查看可用操作")
}
