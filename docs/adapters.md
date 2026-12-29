# 接入其他工程格式和本机工具

[运行时](../runtime.ts) 统一装配工具，[命令行入口](../ruler.ts) 处理启动选项。领域层只处理数字、管段和差异。应用层在调用格式适配器前核对文件指纹，取得输出后再次读取并逐项比较。目录选择和落盘由本地文件适配器负责。命令行和 MCP 调用同一组用例。

## 让现有的八个工程操作认识一种文件

1. 在 [src/adapters](../src/adapters) 中实现 [FormatAdapter](../src/contracts/ports.ts)。定义稳定的 `id`、显示名称 `label`、扩展名 `extensions` 和字节上限 `maxBytes`。后缀带点，忽略大小写。注册时检查冲突。
2. `read(data)` 接收字节，返回 `ProjectSnapshot`。先核对内部版本和长度。建立图纸、分区、明细、管线的关联，保留对象编号及原单位。平面几何统一用毫米。相同工程重读时编号必须一致。
3. `capabilities` 说明这个文件实际支持的操作。无法确认图形时让 `readLines` 为假，关闭相应写入并在 `notes` 给出原因。局部限制可落在行或管段上。`editable` 表示可直接修改相应记录，`resizableTo` 单独列出可选风管截面。
4. `revise(data, changes)` 在内存里生成完整副本。输入字节、原有对象编号和无关数据流应保持不变。输入和变更相同时，输出字节也应相同，否则跨进程复算的计划号无法匹配。只读格式应拒绝写入。
5. 在 [runtime.ts](../runtime.ts) 的 `formats` 列表加入适配器，覆盖可读、可写、受限和损坏四类测试。按需扩展[变更参数](../src/contracts/projects.ts)及[工程操作](../src/application/projects.ts)。保持领域层和应用层不依赖具体文件系统、格式解析器或界面。

[JSON 适配器](../src/adapters/json.ts) 是一个较短的示例。[安装算量适配器](../src/adapters/iaz) 将文件目录、共享明细、图形、计量关联、通风节点和工程重组分开处理。`test/support/fixture.ts` 只构造测试需要的最小数据结构。兼容性验收还需要在使用者本地，用真实软件保存的工程独立核对。

## 接入计价资料

[计价端口](../src/contracts/pricing-file.ts)单独提供目录和单位工程清单读取。算量工程的图形修改仍由 `FormatAdapter` 处理。[计价适配器](../src/adapters/pricing)按文件类型选择读取器，和安装算量共用只读 ZIP 校验。i20 原生工程、备份和模板只核对版本及模板提示，CJZ 按目录中的文件编号读取分部分项、措施和造价汇总。两种读取器均未提供落盘操作。[核对规则](../src/domain/pricing-check.ts)按完整编码匹配并复核分部分项小计。[费用核对](../src/domain/fees.ts)按文件内的行变量计算加法，拒绝重名变量并保留未经计算的公式。

[定额目录读取器](../src/adapters/pricing/quota-directory.ts)只读取普通 DEKX 中的分类目录，按记录标识、长度、UTF-8 标题、唯一编号和尾部位置校验。压缩包上限 128 MiB，分类目录上限 8 MiB、10 万条。独立目录只对本机配置明确登记的文件生效，读取前核对文件指纹。[章节与区间规则](../src/domain/quota-catalog.ts)仅提供复核依据，计价仍使用已登记的费用行。

## 登记本机资料

67 个工具都在仓库内注册。不同项目的图源、预设、工程版本、清单、台账和报表通过 [JSON 配置](workspace.md)传入。`--profile` 使用数据文件。图纸与表格读写由 [SitePorts](../src/contracts/site-ports.ts) 提供，依赖可替换。安装算量适配器支持按需传入标定样本，缺失时保留基础的工程文件操作。

[建档向导](../src/application/setup.ts)将目录读取、[坐标配准](../src/domain/registration.ts)、图签候选和[标注规则](../src/application/label-rules.ts)组合为同一个用例。预览只读，保存时重新分析输入、比较计划编号，再核对指纹。输出使用相对路径，可把资料与配置一起转移。

## 只在本机增加专用操作

如果一组操作依赖本机软件、项目目录或内部资料，可以在启动时显式传入 `--extension`。它为标准流模式添加工具，不改变仓库内置的格式列表。独立使用仓库时可完全省略。扩展会在同一个 Node 进程执行，拥有该进程的权限，只加载已审查的本地模块。`--projects` 约束内置工程操作，无法限制扩展自己的文件访问范围。

以下是一个不读取文件的最小 ESM 扩展。保存为独立的 `local-tools.mjs`，不要放进工程目录。

```js
export const tools = [{
  name: "drawing_units",
  description: "查看图纸坐标单位",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
}]

export function call(name, args) {
  if (name !== "drawing_units" || Object.keys(args).length) throw new Error("请检查工具名和参数")
  return { unit: "mm" }
}
```

```sh
node dist/ruler.js --projects D:/Takeoff/Working --extension D:/Tools/local-tools.mjs --stdio
```

在[客户端配置](projects.md#接到-mcp-客户端)中，把 `"--extension", "D:/Tools/local-tools.mjs"` 插在 `"--stdio"` 之前。可执行代码仅由本机启动参数指定。扩展自行校验调用参数并返回可序列化的对象。图片结果可返回 `{ metadata, image }`，其中 `image` 包含 `type: "image"`、`mimeType` 和 Base64 编码的 `data`。工具重名或缺少导出时服务会中止启动。

## 在已有的 Node.js 程序中使用

构建后可直接导入运行时。`openTools` 返回同一份工具清单和调用函数，导入模块不会启动标准输入监听。需要启用工程目录或扩展时给它传 `{ projects, profile, extension }`，三项均为可选的本机绝对路径。

```js
import { openTools } from "./dist/runtime.js"

const { tools, call } = await openTools()
const formats = await call("list_formats", {})
console.log(tools.length, formats)
```

## 开发和交接

`pnpm run check` 串行执行类型检查、构建和测试。改动工程读写时先比较分区、分项计算式和坐标，再用独立读取器或本机软件重开副本。测试可在内存中构造最小文件。请保留真实图纸、工程副本和客户配置在本机。

[工程目录和副本](projects.md) · [计算口径](architecture.md) · [贡献说明](../CONTRIBUTING.md)
