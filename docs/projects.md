# 先查工程，再存副本

仓库自带两种文件适配器。JSON 读取[中性底稿](architecture.md#输入与计算口径)，`.iAz` 直接读取兼容的鹏业安装算量Ⅱ本地工程。两者共用预演、另存和对比操作。使用仓库自带功能无需另一份脚本、在线服务或窗口控制。

[现场操作与配置](workspace.md)还支持工程补点、分层管线、DWG 核量与报表对账。这里介绍直接按文件名工作的 8 个工具。

## 接入本地文件

在仓库根目录按[构建步骤](architecture.md#在本地复算)生成 `dist/ruler.js`。为工程副本单独建一个本地目录，只放准备交给工具读取的文件。先在算量软件里保存并关闭要处理的工程，把副本放入该目录。文件名按磁盘实际大小写填写。

以下示例使用 PowerShell 7。第一次可将 `$work` 设为临时目录并复制仓库算例。

```powershell
$work = (New-Item -Type Directory -Path (Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString()))).FullName
Copy-Item -LiteralPath examples/site.json -Destination $work
node dist/ruler.js --projects $work project formats
node dist/ruler.js --projects $work project list
node dist/ruler.js --projects $work project inspect site.json
node dist/ruler.js --projects $work project lines site.json 南窗
$plan = node dist/ruler.js --projects $work project plan site.json examples/omit-south.json | ConvertFrom-Json
$plan.items | ConvertTo-Json -Depth 10
```

先核对南窗两截和二层汇总行。确认只少了 1.16 米后，再执行下段。

```powershell
$copy = node dist/ruler.js --projects $work project save site.json examples/omit-south.json $plan.planId | ConvertFrom-Json
node dist/ruler.js --projects $work project diff site.json $copy.file
```

换成实际工程时，将 `$work` 设为工程目录绝对路径，`site.json` 换成文件名。先读取 `inspect` 返回的分区、图纸、指纹和 `capabilities`。用 `rows` 查计算式，`lines` 查坐标。两条命令都支持文本筛选。有下一页时，将 `nextOffset` 追加到 `list`、`rows`、`lines`、`plan` 或 `diff` 命令末尾。纯数字搜索词后要再加页码偏移量，例如 `rows 文件名 250 0`。

## 接到 MCP 客户端

将两个示例路径换成本机实际位置。可执行程序为 Node.js，客户端直接启动已构建的文件。更新源码并重建后，重新启动该服务或新开会话。

```toml
[mcp_servers.site_ruler]
command = "node"
args = ["D:/Tools/ReinforcedConcrete/dist/ruler.js", "--projects", "D:/Takeoff/Working", "--stdio"]
startup_timeout_sec = 15
tool_timeout_sec = 60
```

只做[班组练习](architecture.md#端口与适配器)可省略 `--projects` 及其路径。此时工程目录未启用。启用目录后可按下面的顺序操作。

| 工具 | 传入与返回 |
| --- | --- |
| `list_formats` | 查看支持的后缀和 `configured` |
| `list_projects` | 列出当前目录内的候选文件，文件格式以实际解析结果为准 |
| `inspect_project` | 传 `file`，取得 `sha256`、`tables`、`areas`、`capabilities` |
| `query_project_rows` | 传文件名，可按 `tableId`、`area`、`rowId`、`rowNumber`、`contains` 筛选 |
| `query_project_lines` | 同样可按表、分区、行号标识、关键词筛选，另支持 `id` 和 `kind` |
| `plan_project_changes` | 传 `file`、`expectedSha256`、`changes`，检查 `items` 中的工程行和管段差异，记录 `planId` |
| `save_project_copy` | 确认差异后传 `file`、`expectedSha256`、`expectedPlanId`。若已换进程，另传相同的 `changes` |
| `compare_projects` | 传 `before`、`after` 两个文件名，可同时给出 `beforeSha256`、`afterSha256` |

读取同一文件的后续页面时沿用 `expectedSha256`。列表每次默认返回 30 项，最多 100 项，`nextOffset` 为下一次的 `offset`。`compare_projects` 中的 `comparedLines` 为假时只核对明细。`delta` 按同单位的新版数量减旧版数量计算。

## 安装算量工程中的改动

可以直接在命令行用 UTF-8 JSON 文件传变更，也可以把相同内容作为 `changes` 传给预演工具。以下为增加一段管线的写法。请先从工程中取得分区名称和坐标边界，再填实际端点。

```json
{
  "add": [
    {
      "id": "west-01",
      "sheet": "夹层",
      "group": "排水",
      "kind": "pipe",
      "diameter": 25,
      "from": [400, 100],
      "to": [1510, 100],
      "repeat": 3
    }
  ]
}
```

- `add` 新增毫米制直管净段。`sheet` 为分区，`group` 为工程行名称，`diameter` 为公称直径，`repeat` 为计量倍数。首次写入按工程和段号生成稳定标识。图纸坐标需已换算到该工程的分区，扣长落实到净段端点。
- `replace` 使用查询所得的 `id` 和完整管段字段，`remove` 使用 `id` 数组。仅修改标为 `editable` 的管段，不回传查询结果中的汇总字段。
- `updateRows` 中每项填 `rowId`、`area` 和 `set`。可修改标为 `editable` 的计数点名称 `name`、分类 `category`、规格 `specification`、单位 `unit`、倍数 `multiplier` 以及是否参加汇总 `includeInSummary`。
- `resizeDucts` 中每项填风管 `id` 和 `size`，例如 `[250, 200]`。从管段返回的 `resizableTo` 中选择同系统现有截面。每种原有截面至少留一段计量风管。程序同步调整识别线、两端连接、计量关联、计算式和共享明细，保留管段位置和原图句柄。

一份计划内每个对象只改一次。管段的新增、替换、移除各至多 300 条，计数点和风管变更各至多 100 条。修改文件或变更后请重新预演。

## 哪些工程可以写

- 只在已识别的普通单卷文件中处理未加密的数据流。当前原生写入范围为可完整配对的单张 TXMODEL 2014 图纸表、毫米制 1:1 和受支持的分区、计算项与图形结构。图形重排、比例改变、分区不符、识别线缺失等情况会缩小可用操作。
- 遇到其他版本，若可读取共享明细，先用 `query_project_rows` 查看工程行。图形不可读时，`lineCount` 为 0 只表示没有可返回的管段。只有明细的行可能没有汇总状态。损坏的索引或内容校验失败会阻止相关读取及写入。
- 预演只在内存里生成并重读修改结果。另存会核对原文件、变更和输出指纹，在同目录发布 `copy-` 开头的副本。已存在相同副本时返回 `created: false`，同名不同内容会停止。目录需支持同卷硬链接，例如本地 NTFS。输入限普通文件，目录链接、文件链接和路径穿越均会被拒绝。
- JSON 上限 1 MiB，安装算量工程上限 128 MiB，内部各数据流另有大小限制。积累多个副本时，以返回文件名和完整指纹识别版本。
- 程序会重读工程记录和图形。正式使用前，在相应版本的算量软件中打开副本，核对图纸、计算式和汇总报表。项目授权、软件许可及原有计价库仍由本机软件管理。

[分层和计算口径](architecture.md) · [新增适配器](adapters.md) · [参与开发](../CONTRIBUTING.md)
