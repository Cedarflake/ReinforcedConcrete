# 把自己的工程交给工具

构建后默认提供 68 个工具。8 个用于会话内的管段底稿，8 个直接处理工程文件，其余 52 个处理图纸、设备、管线、清单和报表。三组共用一个启动入口，不需要另装项目扩展。

## 先试一间检修间

准备 Node.js 22.14 或更高版本、pnpm 11 和 PowerShell 7。进入仓库根目录，安装锁定的依赖并构建。以下命令只读仓库样例，副本存进新建的临时目录。

```powershell
pnpm install --frozen-lockfile
pnpm run build
$profile = (Resolve-Path -LiteralPath examples/room/profile.json).Path
$work = (New-Item -ItemType Directory -Path (Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString()))).FullName
$entry = @("dist/ruler.js", "--profile", $profile, "--projects", $work)
(node @entry tools | ConvertFrom-Json).Count
node @entry call list_sources
'{"source":"plan","preset":"supply"}' | node @entry call measure_run -
'{"source":"room"}' | node @entry call project_capabilities -
```

检修间的送风管长 2.40 m，阀件占 0.20 m。两段净长共 2.20 m，截面 400 × 200 mm，四壁展开面积为 2.64 m²。图纸还登记了两台风机盘管，原始底稿已标一台。先预演楼层建模。

```powershell
$plan = '{"source":"room","floors":["1"]}' | node @entry call plan_hvac_floors - | ConvertFrom-Json
$plan.totals
$plan.changes
```

确认范围为两段风管和三段水管后，用原参数和计划编号另存。把返回的 `revision` 用在后续查询中。

```powershell
$ok = @{ source = "room"; floors = @("1"); expectedPlanId = $plan.planId }
$copy = $ok | ConvertTo-Json -Compress | node @entry call apply_hvac_floors - | ConvertFrom-Json
$copy.saved
@{ source = "room"; revision = $copy.revision } | ConvertTo-Json -Compress | node @entry call query_ducts -
@{ source = "room"; toRevision = $copy.revision; lines = $true } | ConvertTo-Json -Compress | node @entry call diff_project -
```

`call` 后面依次放工具名和 UTF-8 请求文件名。文件名填 `-` 时从标准输入读 JSON，最多 1 MiB。省略文件名等同于传空对象。命令行每次启动一个进程，内存底稿的连续操作请用 `--stdio` 或导入 [openTools](adapters.md#在已有的-nodejs-程序中使用)。另存的工程可以跨进程重开。

## 用自己的工程建档

把同一工程的算量文件、DWG 原图和可选的计价资料放在一个本地目录里。读 DWG 需要先[构建读图组件](#需要哪些本机组件)。目录、配置和图纸都放在仓库外。

在终端中运行交互向导，按编号选择要分析的文件。检查提示后输入 `y`，工具会另存 `profile-*.json`，同时打印供客户端使用的 `server.command` 和 `server.args`。

```powershell
node dist/ruler.js --projects D:/Takeoff/Input wizard
```

也可以在 MCP 客户端调用 `setup_workspace`，或用下面的 PowerShell 命令逐步确认。预览只读。每次修改选择后，先取得新的 `planId`，再按相同参数保存。

```powershell
$inputDir = "D:/Takeoff/Input"
$entry = @("dist/ruler.js", "--projects", $inputDir)
$choice = @{ files = @("hall.iAz", "plan.dwg") }
$plan = $choice | ConvertTo-Json -Depth 8 -Compress | node @entry setup - | ConvertFrom-Json
$plan.takeoff | Format-List file,areas,paired,listRule,rateRule,warnings
$plan.drawings | Format-List file,mmPerUnit,layerCount,frameCount,warnings
$plan.skipped
```

`files` 只接收目录第一层的文件名。省略时扫描可识别的工程、图纸和计价资料，跳过自动生成的配置和副本。单次上限为 32 个文件、总计 512 MiB。`skipped` 列出无法解析的资料。DWG 组件缺失时只登记原图文件和指纹。

| 核对内容 | 预览和选择 |
| --- | --- |
| 比例和原点 | 以原图中句柄、图层、文字一致的标注核对工程内嵌图。至少三点不共线，所有匹配点在同一等比缩放和平移下误差不超过 0.001 mm。旋转、镜像、坐标不符时不配对。多图均匹配时用 `pairs` 指定 `project`、`drawing`。 |
| 手工核准的图纸单位 | `mmPerUnit` 为空时，按已知尺寸核对。若图上两点相距 3 个单位，实长为 3000 mm，在 `scales` 中指定 `drawing` 和 `mmPerUnit: 1000`。该值也用于重新核对配对。 |
| 分区和楼层 | `areas` 中的 `titleMatches` 按图名列出图号线索。选定图框时在 `frames` 中填写 `drawing`、图号 `id`、已核对的楼层倍数 `multiplier`。同名、无边界或未经选择的图框不会登记。 |
| 设备和引线 | `rules` 列出图层、字高、文字样例和竖排数量。默认全部只读。在 `approveLabels` 中填写 `project`、`ruleId` 和型号数组 `texts`。竖排文字另按型号批准。原工程的计数底本和标记条件仍须满足。 |
| 清单与定额 | 读取工程内的库名，分别显示算量工程清单年份、CJZ 规则和 i20 模板提示。`different` 要复核版本，`unconfirmed` 表示缺少明确依据。 |

要看完整图层、图框、标注规则或分区，在请求中加 `focus`，例如 `{"file":"hall.iAz","section":"rules","offset":0,"limit":30}`。图纸可选 `layers`、`frames`，工程可选 `rules`、`areas`。使用 `detail.nextOffset` 翻页。

同一型号既有横排又有自下向上的 90° 标注时，把允许竖排的型号列入 `verticalTexts`。例如下面的规则允许 FC-01 的两种方向和 FC-02 的横排。将 `ruleId` 换成预览返回的值。

```json
{
  "approveLabels": [
    { "project": "hall.iAz", "ruleId": "0123456789abcdef", "texts": ["FC-01", "FC-02"], "verticalTexts": ["FC-01"] }
  ]
}
```

`verticalTexts` 须是 `texts` 的子集，所选方向的同型号标注都要在原图中找到对应的句柄、图层和文字。已有配置在对应的 `labelRules` 项中添加 `verticalTexts`，同时受 `canMark` 和已有的 `markTexts` 限制。省略 `verticalTexts` 时竖排保持只读。

用 `query_equipment_labels` 分区核对 `degrees`、`handle` 和 `position`。同一设备在不同平面重复标注时，只给计量平面的标注补点。先在纯计数底本上预演，另存后用 `query_quantities` 按规格核对计算式和汇总数量，再按需要建管线。

确认后另存并重开。目录里已有同内容配置时直接复用。资料、选择或指纹变化会使旧计划失效。保留原始配置，既有项目的清单、管线和定额不会自动合并进新配置。

```powershell
$choice.save = $true
$choice.expectedPlanId = $plan.planId
$done = $choice | ConvertTo-Json -Depth 8 -Compress | node @entry setup - | ConvertFrom-Json
$done.server | ConvertTo-Json -Depth 4
node @entry --profile $done.profile call list_sources
'{"source":"hall.iAz"}' | node @entry --profile $done.profile call project_capabilities -
```

若要分开保管原件和副本，保留配置在输入目录，将服务参数中 `--projects` 后的路径改为现有的副本目录，`--profile` 仍指向生成的配置。预设、路由、清单和报表可按下文补充。

## 手工配置与客户端接入

`--projects` 指定可以读取工程和另存副本的目录。`--profile` 是一份可选的 UTF-8 JSON 清单，保存本机资料位置、图纸和工程之间的关系。两个选项都使用绝对路径。只给目录时可查询文件和操作已支持的工程。按原图定位、楼层计划、清单和报表使用配置里的项目资料。分开存放原图和副本时，让配置的 `root` 指向资料目录，`--projects` 指向另一个现有的输出目录。

```powershell
node dist/ruler.js --projects D:/Takeoff/Input init | Set-Content -Encoding utf8NoBOM D:/Takeoff/profile.json
node dist/ruler.js schema profile
node dist/ruler.js schema drawing
node dist/ruler.js schema calibration
node dist/ruler.js --profile D:/Takeoff/profile.json --projects D:/Takeoff/Working call list_sources
```

`init` 只扫描指定目录的第一层。它输出候选工程和图纸的编号、文件名与 SHA-256，原件保持不变。检查清单并按需填写其余字段。已有配置请使用新文件名，避免覆盖已登记的分区和管线。项目配置、源图、工程、工作簿、截图和生成的副本都留在仓库外。更改配置后重新启动工具。

在客户端中选用一个服务名称即可，以下示例为 TOML。沿用已有配置时保留自己的服务名，替换启动路径。

```toml
[mcp_servers.site_ruler]
command = "node"
args = ["D:/Tools/ReinforcedConcrete/dist/ruler.js", "--projects", "D:/Takeoff/Working", "--profile", "D:/Takeoff/profile.json", "--stdio"]
tool_timeout_sec = 120
```

## 需要哪些本机组件

| 工作内容 | 本机准备 |
| --- | --- |
| 中性图纸与工程、兼容的安装算量工程、清单和 XLSX 对账 | 仓库的 Node.js 依赖 |
| DWG 查询、核量图、辅助图 | Windows x64、.NET 8 桌面运行时和 [DWG 组件](../native/drawing/DwgQuery.csproj) |
| PDF 和旧版 XLS 表格 | 本机 Python 环境及 [表格读取依赖](../native/tables/requirements.txt) |
| 原生重存件、截图和软件导入 | 使用者从对应软件取得的工程、图像或导入结果 |

在装有 .NET 8 SDK 的 Windows 机器上执行 `dotnet build native/drawing/DwgQuery.csproj -c Release`。程序从 `native/drawing/bin/DwgQuery.dll` 加载读图组件。若已有对应版本的 ACadSharp 和 Roslyn，也可以使用 [build.ps1](../native/drawing/build.ps1)，分别传入 `-Library` 和 `-Compiler` 的绝对路径。预览按本机字体和图元渲染。图纸文字缺字体或为专用对象时，可用 `read_view` 读已登记的原生截图。

```powershell
uv venv D:/Takeoff/Reader
uv pip install --python D:/Takeoff/Reader/Scripts/python.exe -r native/tables/requirements.txt
$env:SITE_PYTHON = "D:/Takeoff/Reader/Scripts/python.exe"
```

给长期运行的客户端配置同名环境变量。没有指定时使用 `python`。PDF 要有可提取的表格，纯扫描件可先在本机导出成 XLSX。工具不调用在线计价或识图服务。

## 单独读取云计价资料

把 i20 本地模板、工程备份或从计价软件导出的 CJZ 放进本地工作目录。无需启动算量软件。只读查询用 Node.js 即可。原件与副本分目录时，可在配置顶层的 `pricing` 数组登记 `id`、相对路径 `file` 和 `sha256`，之后用 `id` 查询。

```powershell
$entry = @("dist/ruler.js", "--projects", "D:/Takeoff/Working")
node @entry call inspect_pricing
$ref = @{ pricing = "bid.CJZ"; requiredEdition = "2024" }
$info = $ref | ConvertTo-Json -Compress | node @entry call inspect_pricing - | ConvertFrom-Json
$info.editionCheck
$info.units.items | Format-Table building,name,id
```

按单项工程和单位工程一起选行。同名专业可能分属不同楼栋。目录有下一页时，把 `units.nextOffset` 作为 `offset` 再查。以下以编号 `A1` 为例，换成上一步看到的编号。

```powershell
$unit = @{ pricing = $ref.pricing; unitId = "A1"; expectedSha256 = $info.sha256 }
$detail = $unit + @{ includeFees = $true }
$bill = $detail | ConvertTo-Json -Compress | node @entry call query_pricing - | ConvertFrom-Json
$bill.totals
$bill.fees.rows | Format-Table symbol,name,amount,calculated,difference,taxDifference
$unit.requiredEdition = "2024"
$unit | ConvertTo-Json -Compress | node @entry --profile D:/Takeoff/profile.json call reconcile_pricing -
```

- `inspect_pricing` 读取普通未加密 ZIP 容器。对可识别的 i20 备份（YBKX）、模板（MBGX）和同结构的 iYST，仅查看产品、文档版本和模板年份提示。`templateHint` 只取文件内部登记的模板名，清单版本仍为 `unconfirmed`。原生价格明细和写入暂未开放。
- `query_pricing` 读取 UTF-8 CJZ 中指定单位工程的分部分项清单。按 `code` 精确查询，或用 `search` 查特征。`totals` 对应整个单位工程的分部分项，不含措施。各行综合合价均精确到分时，`difference` 为逐项合计减文件小计。空值保留为 `null`，取费基数不作单价。
- `includeFees: true` 另读单位工程费用表。`fees.measured` 是单价措施，`fees.fixed` 是总价措施，两者只累计末级措施项目。`fees.safety` 单列供核对，已包含在总价措施中。`fees.rows` 按文件原有行变量保留金额、费率和计算式。仅复算有明确来源的加法，`difference` 为复算值减汇总金额。`taxDifference` 为规费和税金表同变量金额减汇总金额。缺数、含费率或未知基数的公式不作推算，空差额表示该项未核到。费用表的读取与清单行检索、分页互相独立。
- `reconcile_pricing` 按完整编码核对本机 `bill` 中的名称、单位、工程量和特征。可用 `trade`、`codes` 或 `pilotOnly` 限定本机清单。默认显示差异，`show` 取 `all` 查看全部对照，取 `extra` 查看交换文件中未配对的行。重复编码、不同位数的编码均不自动合并。`editionCheck` 单独反映清单年份，`flagged` 反映本机未决项。核对过程不回填价格。

## 查本机定额目录

将已有的普通 DEKX 定额文件放在工作目录首层，或按下文登记它所在的独立目录。仅使用本机 Node.js 即可检索。以下示例用 PowerShell 按关键词找章节，再按子目编号反查。请把示例中的文件名、章节和编号换成自己的。

```powershell
$entry = @("dist/ruler.js", "--projects", "D:/Takeoff/Working")
node @entry call query_quota_catalog
$ref = @{ catalog = "sample.DEKX" }
$find = $ref + @{ search = "吊装 支架" }
$info = $find | ConvertTo-Json -Compress | node @entry call query_quota_catalog - | ConvertFrom-Json
$info.items | Format-Table recordId,section,title,range
$find = $ref + @{ quotaId = "AA0009"; expectedSha256 = $info.sha256 }
$find | ConvertTo-Json -Compress | node @entry call query_quota_catalog -
```

`section` 选本节及其下级，例如 `A.1` 不含 `A.10`。`recordId` 精确定位记录。`search` 用空格分开多个关键词，要求标题与编号范围合起来包含全部关键词。`quotaId` 仅匹配相同字母前缀、相同数字位数的闭区间，较窄的区间排在前面。`count` 为命中条数，`totalRecords` 为文件总记录数。用 `nextOffset` 作为下次的 `offset` 翻页。

需要按清单回查时，在本机配置顶层增加 `quotaCatalogs` 数组。用上一步返回的文件指纹替换示例指纹。`root` 是可选的本机绝对目录，省略时采用配置的资料根目录。`file` 是该目录下的相对路径。只在配置文件中指定目录，不向工具传路径。依据名称、规格、工作内容和章说明核对后，把本机 `bill` 中的完整编码和目录记录号填入 `assignments`。一个编码需要核对多个范围时，将记录号写在同一个 `records` 数组里。

```json
{
  "quotaCatalogs": [{
    "id": "local",
    "root": "D:/Takeoff/Library",
    "file": "sample.DEKX",
    "sha256": "0000000000000000000000000000000000000000000000000000000000000000",
    "assignments": [
      { "code": "990000003001", "records": [3], "note": "复核支架安装构造" }
    ]
  }]
}
```

```powershell
$review = @{ catalog = "local"; limit = 10 }
$result = $review | ConvertTo-Json -Compress | node @entry --profile D:/Takeoff/profile.json call map_quota - | ConvertFrom-Json
$result.catalogReview
$result.items | ForEach-Object { $_.code; $_.lookup.entries | Format-Table recordId,title,range,codeHints,hintRecordId }
```

- `catalogReview` 按筛选结果在分页前统计。已定位和未定位的清单行数分别见 `located` 和 `unlocated`。目录标题中的九位编码取自本条或可唯一确定的上级章节，`hintRecordId` 标明来源。至少一条记录的编码提示与清单前九位不同，计入 `differentCodes`。全部没有提示的已定位行计入 `withoutHints`。
- `outsideRanges` 统计已定位行中，已选或候选子目有编号未落入登记区间的行数。逐项查看 `lookup.differingRecords` 和 `lookup.uncoveredRates`，核实目录版本、工作内容及换算条件。
- 定额文件只读分类目录。即使范围内仅有一个编号，工具也不据此选价。清单的已选子目、候选和基价仍取自本机台账。更新目录文件后先重新核对指纹与记录号，再更新配置。

## 52 个现场操作

另有 [8 个会话操作](architecture.md#端口与适配器)和 [8 个工程文件操作](projects.md#接到-mcp-客户端)。用 `node dist/ruler.js tools` 查看完整的参数约束、读写标记和简要说明。

| 要做的事 | 工具 |
| --- | --- |
| 登记新工程和核对原图 | `setup_workspace` |
| 选资料、看图层与图签 | `list_sources`、`inspect`、`index_sheets` |
| 定位图元、数图块、追踪端点 | `query_entities`、`locate_object`、`count_symbols`、`trace_run` |
| 预览、核对改字记录和本机截图 | `preview_dwg`、`stage_text`、`list_views`、`read_view` |
| 量净段、叠加扣长、导出辅助图 | `measure_run`、`preview_takeoff`、`export_assist_dwg` |
| 查工程能力、工程行、底图标注和构件 | `project_capabilities`、`query_quantities`、`query_equipment_labels`、`query_components` |
| 调整计数行、按句柄补点 | `edit_quantities`、`mark_equipment` |
| 从清单和原图预演补点、另存和对比 | `plan_model_changes`、`apply_model_changes`、`diff_project`、`prepare_trial_copy` |
| 冷凝水管量取、核图与增减 | `measure_condensate`、`preview_condensate`、`query_condensate`、`plan_condensate`、`apply_condensate` |
| 风管查量、预览、新增、替换或移除 | `query_ducts`、`preview_ducts`、`plan_ducts`、`apply_ducts` |
| 同一副本按楼层处理两类管线 | `plan_hvac_floors`、`apply_hvac_floors` |
| 清单、原图定位与立管 | `build_boq`、`audit_quantities`、`evidence_index`、`measure_risers` |
| 设备表、平面图、工程计数和同版报表 | `reconcile_schedule` |
| 查定额、换算基价、准备试导入表 | `query_quota_catalog`、`query_quota`、`map_quota`、`prepare_i20_import`、`reconcile_boq` |
| 计价版本、交换文件明细与核对 | `inspect_pricing`、`query_pricing`、`reconcile_pricing` |
| 工程量报表与交付检查 | `list_reports`、`reconcile_report`、`check_delivery` |

### 读图与扣减

打开[配置样例](../examples/room/profile.json)，对照[平面图](../examples/room/plan.json)和[原始工程](../examples/room/room.json)。`sources` 里每项有唯一的 `id`、`kind` 和 `file`。调用工具只传编号。文件名相对配置所在目录或 `root`，子目录用正斜杠，使用普通文件。`sha256` 可固定文件内容。`inputs` 可登记原始台账、底稿等文件和指纹，来源变动后须同步配置里的数量与依据。

- 图源 `kind` 为 `drawing`。`mmPerUnit` 表示每个绘图单位对应的毫米数。`frames` 登记图号、边界 `[xmin,ymin,xmax,ymax]` 和计量倍数。`index_sheets` 的 `detect` 可从图签找候选范围，实际计量使用已确认的图框。
- `symbols` 每项指定 `preset`、`block`、适用图框，必要时加 `code` 和属性 `requiredMark`。同一图块落在多个计数范围时停止。重复位置和不符的属性分别返回 `repeated`、`markMismatch`。
- `query_entities` 的 `placed` 展开图块，`paths` 按完整路径定位。例如 `A1/F2` 表示放置实例 A1 中的 F2。单独用 `handle` 查图元定义时可能读到多个放置位置。`trace_run` 的 `tolerance` 只用于连接端点，空隙单列。没有共同端点的交叉线不会自动接通。
- `runs` 登记测量预设。`segments` 是中心线路径，`labels` 指向尺寸文字，也可提供 `sectionMm`。每个 `cuts` 项填目标直段和两条边界直线。扣长由交点确定，重叠区间取并集。量取返回水平投影，不计竖向、坡度或未选管件。
- `stage_text` 保存可重放的模型空间单行文字记录，后续查询用 `draft`。`export_assist_dwg` 另存毫米制 AC1027 净线图和句柄对照。`preview_dwg`、`preview_takeoff` 与管线预览返回核量图。要引用软件原生画面，用 `views` 登记本机取得的 PNG 或 JPEG，按 `id` 调用 `read_view`。

### 从原图到工程

`kind` 为 `project` 的来源可以通过 `drawing` 关联图源，`offset` 是图纸坐标换算为毫米后到工程坐标的平移量。运行前先核对比例和原点。`revisions` 的每个键为 16 位小写十六进制版本号，值为文件及指纹。原件省略 `revision`。`samples` 可以给已登记版本起便于查找的名字。另存的 `site-` 副本带有图源和内容指纹，使用同一个副本目录即可从新会话重开。

1. 先用 `project_capabilities` 或 `query_quantities` 取得 `sha256`。`edit_quantities` 按 `rowId` 和 `area` 修改计数项。`mark_equipment` 按 `groups` 增加点位。两者都传 `expectedSha256`，先不传 `save`。确认后传 `save: true` 和 `expectedPlanId`，后者取预演返回的 `planId`。
2. 中性工程用 `labels` 登记标注。安装算量工程用 `labelRules` 按图层、文字样式、字高等筛选内嵌标注。只有明确配置 `canMark` 且定位、方向和分区符合要求的标注才能补点。`plan_model_changes` 依据 `evidence` 的图元、标注句柄、规格和倍数计算可补点清单。查看 `decisions` 后再确认。
3. `routes` 登记实际净段。`id` 是位置号，`floor` 是楼层组名，`sheet` 是图号。每条 `segments` 的 `sheet` 填工程分区，`group` 填计算行名称。坐标和尺寸用毫米，`repeat` 是楼层倍数。按工程或图纸登记管线，工程内的定义优先。`presets` 将风管预设名映射到位置号数组。
4. `create` 从没有同类管线的版本建模。`add`、`remove` 用 `ids`、`handles` 或 `floors` 指定范围。`replace` 可在风管计划中用 `testSectionMm` 试改截面。对 `plan_` 结果逐行核对，再把原参数与 `expectedPlanId` 交给对应的 `apply_`。输入或预演结果变化后需重新确认。

用 `query_ducts` 或 `query_condensate` 回读副本时，可传 `traceSource: true`。工具将当前页的工程坐标还原到图纸，逐段检查端点、弧线和风管截面。每个位置号的 `sourcePaths` 列出原图放置路径。水管可另填 `centerlines`，只用这些中心线核对位置。`pipeEvidence` 可登记设备接口 `outlet`、汇入点图元 `junction`、管径标注 `label` 和引线 `leader` 的放置路径。按汇入点分段时，工具会核对分段端点在干管上的位置及支管端点。风管通过 `handle` 关联核量预设，再按原图的扣长边界复算净段。多个预设共用同一中心线时在位置号中填写 `runPreset`。单段的 `matchesSource` 比较登记值，`trace.checks` 比较本次读到的原图。无定位或无截面依据的检查项返回 `null`。

`preview_dwg` 的 `equipment` 使用工程记录中的计数点。标注带 `anchor` 时，工具会核对原图文字及其坐标。坐标单位通过图纸的 `mmPerUnit` 换算，工程的 `offset` 与聚焦范围 `span` 均用毫米。DWG 核量图的型号和外框随标注旋转，行号和倍数保持水平。更新后请重新构建读图组件，检查 `result.equipment.items` 中竖排点的 `degrees` 为 90。

### 矩形图块计数

安装算量通风图中，两个机组可以共用同一份百叶块定义。按 `B/F` 和 `C/F` 分别登记两个实例。只填 `F` 会丢失机组的位置。先用 `query_entities` 的 `placed: true` 和 `locate_object` 核实完整路径、块名、图层及中心，再把确认的图例放入工程来源的 `blockPoints`。工程与原图都需要 `sha256`，工程还需 `drawing` 和毫米平移量 `offset`。

```json
{
  "blockPoints": [
    { "paths": ["A"], "block": "GRILLE", "layer": "OUTLETS", "area": "夹层", "sizeMm": [300, 150], "specification": "300×150" },
    { "paths": ["B/F", "C/F"], "owner": "UNIT", "block": "GRILLE", "layer": "OUTLETS", "area": "夹层", "sizeMm": [300, 150], "specification": "300×150" }
  ]
}
```

`sizeMm` 用于核对图例局部两轴的比例绝对值及实际外框。工程规格另取已核对的 `specification`。只支持顶层或一层嵌套、由直线组成且前四条边构成轴向矩形的图例。外框必须位于唯一分区，插入点换算到工程后与中心偏差不得超过 0.001 mm。顶层图块写原生句柄，嵌套图例在子块中心写手绘计数点。后者用工程行 ID 和完整路径关联，原生句柄为空。

在 `bill` 和 `evidence` 中登记数量与原图依据。下例两个位置按三层展开为六个。清单编码与图源编号请换成自己的登记值。

```json
{
  "bill": [
    { "code": "030703011902", "trade": "通风", "name": "回风口", "unit": "个", "quantity": 6 }
  ],
  "evidence": [
    { "code": "030703011902", "source": "plan", "sheet": "M1", "area": "夹层", "paths": ["B/F", "C/F"], "markerHandles": ["B/F", "C/F"], "block": "GRILLE", "specification": "300×150", "multiplier": 3 }
  ]
}
```

1. 在纯计数底本调用 `plan_model_changes`，传入 `{"source":"job","codes":["030703011902"]}`。图块须显式指定编码。所选项有冲突时，查看 `decisions`，更正后再预演。仅含图块的批次最多 500 个点，含文字时最多 100 个。
2. 确认 `additions`、各项数量和倍数后，使用相同参数加 `expectedPlanId` 调用 `apply_model_changes`。已有管线的工程先回到计数底本，补点后重建管线，用 `diff_project` 的 `lines: true` 对照。
3. 用新 `revision` 查询 `query_components`，传 `handle: "B/F"` 查看行号和中心。用 `preview_dwg` 的 `equipment.focusHandle` 定位。同版 `audit_quantities` 传工程 `source` 和 `revision`，逐项查看 `model.linked`、`missing`、`blocked` 和展开量。省略工程时只复算原图与清单。

### 安装算量工程的标定

新增手绘直管和编辑已有计数点可先用[工程文件操作](projects.md#安装算量工程中的改动)。成批建立或移除原生通风系统需要同一个项目的本机标定。中性 JSON 工程无需此步骤。

准备一份保留设备和分区的无风管底本、一份在同一底本上建立了通风系统的样本。检查每个系统的识别线、分支、计量行、默认高度、材料和楼层倍数。把两份工程放在同一个输入目录，在 PowerShell 7 中执行下面的命令。命令只读工程并输出标定数据。可先去掉管道查看结果。

```powershell
node dist/ruler.js --projects D:/Takeoff/Input calibrate base.iAz sample.iAz |
  Set-Content -Encoding utf8NoBOM D:/Takeoff/Input/ventilation.json
```

程序核对图纸表、原底图和样本中的分区，将两份工程的文件名、SHA-256 和分区对应的底图数据流 `clips` 写入标定结果。工程来源的 `calibration` 字段填 `ventilation.json`。这三个文件的路径都相对配置的 `root`，上例以 `D:/Takeoff/Input` 为根目录。放在子目录时，为 `calibration`、`baseline.file` 和 `template.file` 分别补上子目录。用 `schema calibration` 查看数据结构。系统、样式、图形或底图关系无法唯一确认时，保留原工程。

每个风管位置号提供 `handle`、分区、计算行名称、净段坐标、截面和倍数。新建风管使用样本中可以唯一核对的矩形截面、板厚和材料。圆弧按逆时针方向填写起止点、圆心和角度。已有系统的局部变径还可用 `resizeDucts` 选择原有截面。软件重开后的核对另用 `nativeCopies` 登记原生重存件，传 `verifyNative: true` 比较。程序回读、原生软件重开和报表核对分别记录。

### 立管的楼层和变径

`measure_risers` 以标高差计算竖向长度。可传 `ids`、`system`、`lowerFloor`、`upperFloor` 筛选，起止楼层须在 `levels` 中。只选某层时，仍沿用该层以下最后一次变径后的管径。每个层间区段见 `items[].spans[].sections`，起止标高和高差均用毫米，`lengthM` 已乘根数。`groups` 按公称直径汇总全部选定范围，不受分页影响。

下面是一处单独核量的示例。第一层起点为 −0.200 m，变径点在第一层楼面以上 600 mm。按一根计算，DN80 长 0.6 m，DN60 长 3.0 m。把该对象放进配置顶层的 `risers`，用 `{"ids":["branch-a"]}` 查询。

```json
{
  "id": "branch-a",
  "system": "supply",
  "referenceOnly": true,
  "diameter": 80,
  "levels": [
    { "floor": 1, "elevationMm": -200 },
    { "floor": 2, "elevationMm": 3400 }
  ],
  "changes": [
    { "floor": 1, "offsetMm": 600, "diameter": 60 }
  ]
}
```

- `diameter` 是所选立管的起始管径。每个 `changes` 项指定楼层、从其楼面向上的偏移量及上段管径。偏移量小于到下一登记楼面的高差。楼面处变径可在该层用 `offsetMm: 0`，避开整段的起止边界。一次变径只能登记一次。
- `referenceOnly: true` 适用于已核长度但尚未对应到平面根数的区段。默认汇总会略过这类记录，按编号或系统单独查询。参考段按一处计算，不填 `quota`。不同系统分开核算。变径立管的定额按各管径另查。
- 需要对照图纸时，填 `source`，在各层的 `elevationText` 登记原图中以米为单位的标高文字。可加 `trace`，其中 `layer` 指定图层，`lines` 按自下而上的顺序列出各段 `path` 及对应的 `diameterText`。每段等径区间至少有一处 DN 标注。图线限竖向直线或两顶点直多段线。各段须相接，不能重复使用同一条管线。
- 带图线核对的层间变径须在相邻楼层登记 `floorLine`，每个 `changes` 项的 `evidence` 填下段末条图线 `after`、尺寸文字 `dimensionText`（毫米）、尺寸线 `dimensionLine` 及上下尺寸界线 `upperGuide`、`lowerGuide`。可加 `branch` 核对支管端点。示意图坐标用于核对相接和上下关系，长度取楼层标高及尺寸文字。独立示例与异常情形见 [测试](../test/risers.test.ts)。

还可用 `trace.labelAxis` 指定管径文字方向（`vertical` 或 `horizontal`）。相邻支管与竖管标注同名时，可用每条图线的 `anchor` 登记管径文字插入点，用 `evidence.dimensionAnchor` 登记尺寸文字插入点。两者均填原图坐标，按每轴 0.001 个图形单位检查位置。

### 清单和报表

- `bill` 登记专业、十二位编码、名称、特征、单位和数量。`flags` 保留未决内容。`evidence` 以编码关联图纸、图号、计数路径 `paths`、辅助依据 `support`、每处数量 `each` 和展开倍数 `multiplier`。位置的图元句柄与设备文字不同时，按 `paths` 的顺序填写 `markerHandles`。同一设备跨图重复表达时，可登记 `counterpart`。
- `rates` 采用本地定额台账。按基本单位输入工程量，例如定额单位为 10 台，`unit` 填 `10台`、`factor` 填 10，`baseUnit` 填 `台`。费用按分换算。`quota` 是已选子目，`candidates` 只列待选项。`risers` 按楼层标高差、根数和管径计算。
- `prepare_i20_import` 按专业生成分部分项、措施、其他项目三张表，另存含项目特征的 JSON。`importHeaders` 可登记三个表头，分部分项表保留原有五列的名称和顺序。编码以文本保存。
- `reports` 可登记 `boq` 清单或 `quantities` 构件报表，支持 JSON、XLSX、XLS 和可提取表格的 PDF。参见[清单示例](../examples/room/bill.json)和[构件表](../examples/room/quantities.json)。从 `list_reports` 取 `reportId`，有多个表头时用 `sheet` 选表。构件表按共同的区域、名称、规格和单位对账。数量差按报表减工程计算。清单表按编码查漏项、重复、单位和数量。
- 交付检查通过 `source`、`revision`、`projectSha256` 和文件自身的 `sha256` 配对。`check_delivery` 的 `pending` 列出未核定的项目，`reportOptions` 用于区分多份报表。原始数据或工程发生变化时请更新对应的配置和指纹。

### 核对设备表与平面图

用 `query_entities` 找出设备表的图号、型号、数量、单位和说明文字。用 `locate_object` 核对平面机体的完整放置路径，用 `query_equipment_labels` 核对工程底图的标注句柄和分区。把已确认的对应关系放进本机配置的 `schedules` 数组。下面的字段与[可运行测试](../test/schedules.test.ts)使用同一组样例。

```json
{
  "id": "fans", "project": "job", "name": "通风机", "specification": "F-4", "unit": "台",
  "table": {
    "source": "schedule", "sheet": "D-01", "tag": "C4",
    "model": "C1", "quantity": "C2", "unit": "C3", "parameters": ["C6"],
    "planRule": { "path": "C5", "line": "本组设备按各层平面展开计量" }
  },
  "positions": [{
    "body": "A1/1", "block": "FAN", "marker": "B1", "multiplier": 3,
    "sheet": "A-03", "tag": "E1", "area": "标准层", "title": "E2",
    "counterpart": {
      "body": "A2/1", "marker": "B2", "offset": [10, 0],
      "sheet": "B-03", "tag": "E3", "area": "设备定位", "title": "E4"
    }
  }]
}
```

调用 `reconcile_schedule`，传入 `{"source":"job","ids":["fans"],"details":true}`。省略 `ids` 核对该工程内的全部登记行。选择工作副本时加上 `revision`。需要对报表时传 `reportId`，报表需登记文件和工程指纹，列出分区、名称、规格、单位和数量。多工作表可附 `sheet`。结果按设备分页，`summary` 统计全部所选行。

- `project` 对应工程，工程的 `drawing` 指向平面图。表和图可以分开登记。`table.modelText` 和 `unitText` 可记录表上的完整原文。水平表格可设 `rowTolerance`，限定数量、单位及各参数文字相对型号文字的最大纵坐标差，单位同图纸。核对时也会读出 `parameters` 的原值。
- 按一台实物登记一个 `positions` 元素。标准层用 `multiplier` 展开。另一张图重复表示同一机体时，把另一处机体和标注放在 `counterpart`。这里的 `offset` 是同一图源中两图的平移量，按绘图单位填写。工具核对机体、朝向及文字平移，并检查另一处未重复汇总。工程图源的 `offset` 另用于从平面图换算到底图毫米坐标。
- 设备表写台数时，`delta` 为平面展开数减表量。两者不同且设计说明明确按平面取量时，登记 `planRule` 所在文字及整行原文。数量栏直接引用平面图时用 `planReference` 记录该格原文，`quantity` 和 `delta` 均返回 `null`。说明和引用需由编制人按图确认。
- 确定清单归属后再加 `code`，它对应 `bill` 与 `evidence` 的十二位编码。原始差额在 `audit_quantities` 保留。`check_delivery` 只对有取量依据且逐点核对通过的对应编码消除数量差异提示。其他缺项独立保留。

### 试传项目特征

用同一组清单分别试传原格式和带特征的工作簿。默认分部分项表按序号、项目编码、项目名称、计量单位、工程量排列。指定 `includeFeatures: true` 后，前五列不动，在 F 列追加“项目特征描述”。两种格式各有自己的计划编号、工作簿和对照表，不可混用确认编号。

下面用检修间的 `air` 专业演示。工作目录应已建立。运行保存命令前，先核对表头、第一条清单和专业行数。修改筛选条件、格式或底稿后重新预演。

```powershell
$entry = @("dist/ruler.js", "--projects", "D:/Takeoff/Working", "--profile", (Resolve-Path "examples/room/profile.json").Path)
$items = @{ trade = "air"; includeFeatures = $true }
$plan = $items | ConvertTo-Json -Compress | node @entry call prepare_i20_import - | ConvertFrom-Json
$plan.headers[0].values
$plan.batches | Format-List trade,count,first,file
```

```powershell
$save = $items + @{ save = $true; expectedPlanId = $plan.planId }
$save | ConvertTo-Json -Compress | node @entry call prepare_i20_import -
$items | ConvertTo-Json -Compress | node @entry call reconcile_boq -
```

把计价软件导出的独立工作簿放进工作目录首层，即可按文件名核对，无需修改配置。下面的文件名和工作表名换成实际值。可省略 `sheet`，或传 `reportSha256` 锁定本次回传文件。已登记的报表用 `reportId`，与 `file` 二选一。工作目录文件支持 XLSX 和 XLS，读取 XLS 需要本机 Python 表格组件。

```powershell
$returned = $items + @{ file = "return.xlsx"; sheet = "分部分项工程量清单" }
$check = $returned | ConvertTo-Json -Compress | node @entry call reconcile_boq - | ConvertFrom-Json
$check.featureAudit
$check.issues
```

回传的“数据准备表”需同时包含“类型、清单号、项目名称、基本单位、数量”。工具只比较类型为“清单”的行，`preparation` 分别统计分部行、带定额号的定额行和带材料代码的材料行。定额及材料行须留空清单号。类型不明或编号冲突时按实际行号报出。只有明确标为项目特征的列才参与特征核对，规格、备注各自保留原意。

`featureAudit` 按所选清单行统计，重码和缺项不计入特征相符数。特征核对保留空格和换行，只统一换行符。文字不同会列出工作表、行号、编码与首次差异的位置。

| 字段 | 含义 |
|---|---|
| `matched` | 两边均有内容且一致 |
| `different` | 文字不同或只有一边为空 |
| `notProvided` | 回传表没有特征列，或 JSON 缺少字段 |
| `blank` | 有特征字段，两边均为空 |
| `unpaired` | 无法按唯一的十二位文本编码配对 |

默认核对已提供的字段。原格式不含特征列时，`agreement` 仅反映编码、名称、单位和工程量。要检查特征是否在导入后保留，回传核对也传 `includeFeatures: true`，此时缺列和双方留空都列为问题。本地回读用于验证文件内容，原生软件是否接受该列要以实际导入、重开和导出结果为准。

## 维护

`pnpm run check` 串行执行类型检查、构建和测试。测试用自己生成的工程和检修间样例核对管线、截面、工程行、报表和版本。未构建 DWG 组件时，辅助图的文件往返测试会跳过。另见[适配器约定](adapters.md)。
