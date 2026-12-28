import type { PricingReader, PricingRow, PricingUnit } from "../../contracts/pricing-file.js"
import { ruleEdition } from "../../domain/rules.js"
import { ensure, mib } from "../binary.js"
import type { ReadArchive } from "../read-archive.js"
import { child, children, xmlRoot } from "../xml.js"

function readXml(archive: ReadArchive, id: string, name: string) {
  const bytes = archive.read(id, 12 * mib)
  return xmlRoot(new TextDecoder("utf-8", { fatal: true }).decode(bytes), name)
}

function attribute(root: Element, name: string, max = 200) {
  const value = (root.getAttribute(name) ?? "").trim()
  ensure(value.length <= max, "交换文件中的字段过长")
  return value
}

function required(element: Element, name: string) {
  const raw = attribute(element, name)
  const value = name === "项目名称" ? raw.replace(/[\r\n\t]+/g, " ") : raw
  ensure(value && !/[\u0000-\u001f]/.test(value), "缺少或无效的字段 " + name)
  return value
}

function decimal(root: Element, name: string) {
  const value = attribute(root, name)
  if (!value) return null
  ensure(/^[+-]?\d{1,12}(?:\.\d{1,8})?$/.test(value) && value.replace(/^[+-]?0*|\./g, "").length <= 15,
    "请核对交换文件中的数值 " + name)
  return Number(value)
}

function unitBill(archive: ReadArchive, unit: PricingUnit) {
  const root = readXml(archive, unit.id, "单位工程")
  const parts = child(root, "分部分项清单")
  const declared = decimal(parts, "合计")
  const rows: PricingRow[] = []
  function collect(parent: Element, division: string, depth: number) {
    ensure(depth <= 16, "清单分部层级过多")
    for (let node = parent.firstChild; node; node = node.nextSibling) {
      if (node.nodeType !== 1) continue
      const item = node as Element
      if (item.localName === "清单分部") {
        collect(item, [division, attribute(item, "项目名称")].filter(Boolean).join(" / "), depth + 1)
        continue
      }
      if (item.localName !== "清单项目") continue
      const features = children(item, "项目特征").flatMap(group =>
        children(group, "特征明细").map(field => attribute(field, "内容", 5000))).filter(Boolean).join("\n")
      ensure(rows.length < 50000 && features.length <= 10000, "清单条数或项目特征超过读取上限")
      rows.push({
        row: rows.length + 1, division, code: required(item, "项目编码"), name: required(item, "项目名称"),
        unit: required(item, "计量单位"), features, expression: attribute(item, "工程量计算式", 2000),
        quantity: decimal(item, "工程量"), unitPrice: decimal(item, "综合单价"), total: decimal(item, "综合合价"),
      })
    }
  }
  collect(parts, "", 0)
  ensure(rows.length === parts.getElementsByTagNameNS("*", "清单项目").length,
    "交换文件有未识别的清单分组，请核对数据结构")
  return { unit, declared, rows }
}

export function cjzReader(archive: ReadArchive): PricingReader {
  const root = readXml(archive, "Project", "建设项目")
  const index = child(root, "工程数据结构")
  const names = new Set(archive.names()), used = new Set<string>(["Project"])
  function reference(item: Element) {
    const id = required(item, "文件名称")
    ensure(id.length <= 96 && !/[\\/:]/.test(id) && names.has(id) && !used.has(id), "工程目录存在缺失或重复引用")
    used.add(id)
    return id
  }
  const units: PricingUnit[] = []
  for (const project of children(index, "单项工程")) {
    const building = required(project, "名称"), buildingId = reference(project)
    for (const item of children(project, "单位工程")) {
      units.push({ id: reference(item), name: required(item, "名称"), building, buildingId })
    }
  }
  ensure(units.length && units.length === index.getElementsByTagNameNS("*", "单位工程").length,
    "未找到完整的单位工程目录")
  const listRule = attribute(root, "清单计价规则")
  return {
    header: { format: "cjz", version: required(root, "版本号"), standard: attribute(root, "标准名称"),
      listRule, rateRule: attribute(root, "定额计价规则"), edition: ruleEdition(listRule), units,
      canReadItems: true, canWrite: false },
    bill(unitId) {
      const unit = units.find(entry => entry.id === unitId)
      ensure(unit, "请按工程目录指定唯一单位工程编号")
      return unitBill(archive, unit)
    },
  }
}
