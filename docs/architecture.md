# 从图上两截管到一张计算表

直接在浏览器打开根目录的 [index.html](../index.html)，点南窗或「查南窗」核对两截接管，再用「试扣减」和「补回去」比较数量。最后一步展示三层风管的取值。断网也能翻看。

要接入自己的图纸、工程、台账和报表，先看[本机配置与检修间样例](workspace.md)。直接读写工程文件可看[工程目录和副本](projects.md)。要接入其他格式或本机工具，参见[适配器约定](adapters.md)。

## 在本地复算

使用 Node.js 22.14 或更高版本。仓库用 pnpm 11 管理依赖，具体版本见 [package.json](../package.json)。在仓库根目录执行以下命令。

```sh
pnpm install --frozen-lockfile
pnpm run build
pnpm demo
node dist/ruler.js check examples/site.json
pnpm test
```

`pnpm demo` 会走完程工的对量过程。`check` 读取 JSON 底稿，列出分组工程量与报表差额。测试检查计量、版本保护、工程往返、目录边界与模块依赖。修改算例或页面后执行 `pnpm run build`，再用 `node dist/ruler.js page` 生成 UTF-8 的静态首页。

### 另存一份少两段的底稿

下面用 PowerShell 演示如何检查 [南窗变更](../examples/omit-south.json)。先运行前两行。确认只移除 S1、S2，差额为 −1.16 m，再运行后两行。

```powershell
$plan = node dist/ruler.js plan examples/site.json examples/omit-south.json | ConvertFrom-Json
$plan.groups
node dist/ruler.js save examples/site.json examples/omit-south.json $plan.planId copy.json
node dist/ruler.js diff examples/site.json copy.json
```

变更文件可以填 `remove` 段号数组，也可在 `add` 和 `replace` 中提供完整管段。每个编号只出现一次。另存前会用当前文件重新生成计划，底稿或变更有出入时停止。目标必须是新的 JSON 文件。对比命令会把位置变动和数量变动分别列出。

## 输入与计算口径

[样例底稿](../examples/site.json) 包含名称 `title`、管段 `segments` 和可选的对照表 `report`。一份底稿最多含 1,200 条原始管段、2,500 个净段。文件上限为 1 MiB。

| 字段 | 含义 |
| --- | --- |
| `id` | 整份底稿内唯一的稳定段号。移动同一段时保留编号 |
| `sheet`、`group` | 平面编号和查找用的线路名。线路名不拆分报表行 |
| `from`、`to` | 起止坐标 `[x, y]`，单位为毫米 |
| `center`、`sweep` | 圆弧同时给出圆心和有向角度，逆时针为正，绝对值小于 360° |
| `kind` | `pipe` 给公称直径 `diameter`，`duct` 给矩形截面 `size: [宽, 高]`，单位为毫米 |
| `cuts` | 可选的扣长区间。每对数字是沿中心线从起点量起的两个里程，单位为毫米 |
| `repeat` | 同张图使用相同的楼层倍数，省略时取 1 |

重叠的扣长区间先合并。每个净段按厘米四舍五入，水管以米累计，矩形风管以中心线长乘截面周长。分组键为平面、类别和规格。每组先按未取至两位的单层计算量乘楼层倍数，再保留两位小数。总量按各组显示值相加。`geometry` 保留按净段几何长度计算并展开后的对照量。

相同平面、相同类别的净段可以交叉或首尾相接。局部共线重叠、同圆重叠会提示核对。不同标高的重叠管线请分平面登记。

报表按 `sheet`、`kind` 和 `spec` 对齐，用 `quantity` 和 `unit` 记录数量和单位。规格示例为 `DN25` 和 `500×250`。对表差额取计算量减报表量，版本差额取新版减旧版。单位不同或缺行会单独标记。

## 端口与适配器

代码采用六边形架构。程序在 [runtime.ts](../runtime.ts) 组装，调用方向如下。

```text
命令行 ─┐
        ├─→ 会话与工程用例 ─→ 几何、计量、版本对比
标准流 ─┘          │
                   └─→ 版本库、计划库、工程目录、格式适配器
                               ↑
                  内存、文件系统、JSON、安装算量工程
```

| 目录 | 负责什么 | 何时改动 |
| --- | --- | --- |
| [domain](../src/domain) | 净段、重叠、分组计量、对表和差异 | 计量规则发生变化 |
| [contracts](../src/contracts) | 数据结构、参数校验和操作清单 | 新增字段或操作 |
| [application](../src/application) | 打开、定位、预演、另存、回查 | 增加业务流程 |
| [adapters](../src/adapters) | 工程格式、样例、文件系统、扩展和指纹 | 更换数据源或保存方式 |
| [interfaces](../src/interfaces) | 命令行、标准流和离线页面呈现 | 增加交互入口 |

持续交互可用 `node dist/ruler.js --stdio`。进程从标准输入按行接收 JSON，向标准输出逐行返回结果。[会话用例](../src/application/session.ts) 和[工程用例](../src/application/projects.ts) 各提供 8 个操作。[现场操作](../src/application/workspace.ts)提供 46 个，合计 62 个。参数和工具说明与实现放在一起。以下是[班组练习](../src/application/practice.ts)的调用顺序。

1. 用 `open_example` 打开样例，或用 `open_model` 传入完整底稿。保存返回的版本号。
2. 用 `locate_lines` 查一条线路，用 `check_report` 对表。结果较多时按 `nextOffset` 翻页。
3. 向 `plan_change` 传入当前版本和要增加、替换、移除或恢复的段。替换时提交完整管段。先查看差额和计划号。
4. 确认后把原版本号和计划号交给 `save_copy`。另存时重新计算计划，按内容识别版本，旧版仍可查询。
5. 用 `compare_versions` 核对逐段变化。同长移位也会列出，即使工程量差额为零。

当前进程最多保留 24 个会话版本、24 份底稿计划和 24 份工程计划。`save_copy` 保存在内存里，`export_model` 返回中性底稿对象。进程退出后，这些记录会清空。需要交接的副本可用[工程模式](projects.md)的 `save_project_copy` 写入指定的本地目录。

[参与开发](../CONTRIBUTING.md) · [许可协议](../LICENSE)
