import type { Session } from "../application/session.js"
import type { JsonFiles } from "../contracts/ports.js"
import { checked, project } from "../contracts/model.js"
import { projectChanges } from "../contracts/projects.js"
import { practice } from "../application/practice.js"
import { lessonPage } from "./lesson.js"

type Call = Session["call"]
type PageMethod = "check_report" | "compare_versions"
function allPages(call: Call, method: PageMethod, params: Record<string, string>) {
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

const pretty = (data: unknown) => JSON.stringify(data, null, 2)

function files(call: Call, args: string[], { readInput }: JsonFiles) {
  const [action, file, extra, confirmation] = args
  const page = (value?: string) => {
    if (value !== undefined && !/^\d+$/.test(value)) throw new Error("翻页位置请填上次返回的 nextOffset")
    return { limit: 100, offset: Number(value ?? 0) }
  }
  if (action === "formats" && args.length === 1) return call("list_formats")
  if (action === "list" && args.length <= 2) return call("list_projects", page(file))
  if (action === "inspect" && args.length === 2) return call("inspect_project", { file })
  if ((action === "rows" || action === "lines") && [2, 3, 4].includes(args.length)) {
    const offsetOnly = args.length === 3 && /^\d+$/.test(extra)
    const query = offsetOnly ? page(extra) : { contains: extra, ...page(confirmation) }
    return call(action === "rows" ? "query_project_rows" : "query_project_lines", { file, ...query })
  }
  if (action === "diff" && [3, 4].includes(args.length))
    return call("compare_projects", { before: file, after: extra, ...page(confirmation) })
  if ((action === "plan" && [3, 4].includes(args.length)) || (action === "save" && args.length === 4)) {
    const changes = checked(projectChanges, readInput(extra))
    const { sha256: expectedSha256 } = call("inspect_project", { file })
    if (action === "plan") return call("plan_project_changes", { file, expectedSha256, changes, ...page(confirmation) })
    return call("save_project_copy", { file, expectedSha256, changes, expectedPlanId: confirmation })
  }
  throw new Error("工程命令参数不正确，请查看 --help")
}

export function command(call: Call, args: string[], io: JsonFiles) {
  const { readInput, createFile } = io
  if (args[0] === "project") return pretty(files(call, args.slice(1), io))
  const [action = "demo", file, other, confirmation, output] = args
  const open = (path: string) => call("open_model", { model: readInput(path) })
  if (action === "check" && file && args.length === 2) {
    const model = checked(project, readInput(file))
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
    const water = (model: typeof original) => {
      if (!model.totals.pipe) throw new Error("请检查示例管段")
      return model.totals.pipe.quantity.toFixed(2) + " m"
    }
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
    "node dist/ruler.js [--projects DIRECTORY] [demo | page | --stdio]",
    "node dist/ruler.js [--projects DIRECTORY] [--profile PROFILE] [--extension FILE] --stdio",
    "node dist/ruler.js --projects DIRECTORY wizard | setup [REQUEST.json | -] | init",
    "node dist/ruler.js [--projects DIRECTORY] [--profile PROFILE] tools | call TOOL [REQUEST.json | -]",
    "node dist/ruler.js schema [profile | drawing | calibration]",
    "node dist/ruler.js --projects DIRECTORY calibrate BASE.iAz SAMPLE.iAz",
    "node dist/ruler.js --projects DIRECTORY project formats | list [OFFSET] | inspect FILE",
    "node dist/ruler.js --projects DIRECTORY project rows FILE [TEXT] [OFFSET]",
    "node dist/ruler.js --projects DIRECTORY project lines FILE [TEXT] [OFFSET]",
    "node dist/ruler.js --projects DIRECTORY project plan FILE EDITS.json [OFFSET]",
    "node dist/ruler.js --projects DIRECTORY project save FILE EDITS.json PLAN_ID",
    "node dist/ruler.js --projects DIRECTORY project diff FILE OTHER [OFFSET]",
    "node dist/ruler.js check BASE.json",
    "node dist/ruler.js plan BASE.json EDITS.json",
    "node dist/ruler.js save BASE.json EDITS.json PLAN_ID NEW.json",
    "node dist/ruler.js diff BASE.json OTHER.json",
  ].join("\n")
  throw new Error("请用 --help 查看可用操作")
}
