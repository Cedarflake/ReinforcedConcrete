import { text } from "../../src/adapters/iaz/codec.js"
import { archive } from "./fixture.js"

const index = '<建设项目 版本号="2.0" 清单计价规则="清单2024" 定额计价规则="本地定额"><工程数据结构>' +
  '<单项工程 名称="机修楼" 文件名称="A"><单位工程 名称="通风" 文件名称="A1"/></单项工程>' +
  '<单项工程 名称="仓库" 文件名称="B"><单位工程 名称="通风" 文件名称="B1"/></单项工程>' +
  '</工程数据结构></建设项目>'

export const equipmentItem = '<清单项目 项目编码="030701009901" 项目名称="风机盘管" 计量单位="台" 工程量="2" 综合单价="80" 综合合价="160">' +
  '<项目特征><特征明细 内容="吊顶内安装 FC-01"/></项目特征></清单项目>'

const sheet = (items: string) => '<单位工程><分部分项清单 合计="160"><清单分部 项目名称="风系统">' +
  items + '</清单分部></分部分项清单><措施项目清单><清单项目 项目编码="M01"/></措施项目清单></单位工程>'

export function exchange(items = equipmentItem, transform = (value: string) => value) {
  return archive(new Map([
    ["Project", Buffer.from(transform(index))], ["A", Buffer.from("<单项工程/>")], ["B", Buffer.from("<单项工程/>")],
    ["A1", Buffer.from(sheet(items))], ["B1", Buffer.from(sheet(equipmentItem.replace('工程量="2"', '工程量="7"')))],
  ]))
}

export function backup() {
  const info = text("<PsDataPacket><OemVersion>YSTI20_EXAMPLE</OemVersion></PsDataPacket>")
  return archive(new Map([
    ["\u0005PS_SummerInfo", Buffer.concat([Buffer.alloc(10), info])],
    ["\u0005PS_DefaultDocument", Buffer.from("_SYSTEMPLATEVERSION=YSTV1.0\0SJDOC_CREATEMBPATH=本地\\13清单示意.MBGX\0")],
  ]))
}
