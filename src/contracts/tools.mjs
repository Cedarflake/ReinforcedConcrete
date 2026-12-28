import { array, group, id, integer, object, project, segment, sheet } from "./model.mjs"

const version = { type: "string", pattern: "^[a-f0-9]{16}$" }
const planId = { type: "string", pattern: "^[a-f0-9]{64}$" }
const page = { offset: integer(0, 2400), limit: integer(1, 100) }
const tool = (name, description, inputSchema, readOnlyHint = true) => ({
  name, description, inputSchema,
  annotations: { readOnlyHint, destructiveHint: false, idempotentHint: true, openWorldHint: false },
})

export const tools = [
  tool("open_example", "打开二标段安装班组练习，返回原版编号、平面和全部分组。", object({}), false),
  tool("open_model", "加载给定的中性数据。坐标与截面用 mm，圆弧 sweep 用度，逆时针为正。只在当前进程保存。", object({ model: project }, ["model"]), false),
  tool("export_model", "读取指定会话版本的完整中性底稿，可保存为 JSON 后再次打开。不给出文件路径。", object({ version }, ["version"])),
  tool("locate_lines", "按平面、线路名或段号查坐标、净长、取值和分组计算。版本由打开或另存操作返回。", object({
    version, id, sheet, group, ...page,
  }, ["version"])),
  tool("check_report", "按平面、管线类别和规格查模型与原始报表的差额。", object({ version, ...page }, ["version"])),
  tool("plan_change", "预演新增、替换、移除管段，得到差额和确认号。replace 传完整管段，restore 按原版编号恢复指定段。", object({
    version, remove: array(id, 1, 300), add: array(segment, 1, 300), replace: array(segment, 1, 300),
    restore: object({ version, ids: array(id, 1, 300) }, ["version", "ids"]),
  }, ["version"]), false),
  tool("save_copy", "用已确认的计划号另存会话内副本。保留旧版，关闭进程后清空。", object({ version, planId }, ["version", "planId"]), false),
  tool("compare_versions", "比较前后版本，按稳定段号找变化，忽略排列次序。", object({
    before: version, after: version, ...page,
  }, ["before", "after"])),
]
