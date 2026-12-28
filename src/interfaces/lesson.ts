import type { Practice } from "../application/practice.js"

const style = `:root{color-scheme:light;--ink:#202d31;--blue:#103b53;--yellow:#f7b42b;--red:#b33123;--paper:#fffdf1;--rule:#afb3a7;--mono:"Cascadia Mono",Consolas,monospace;font:16px/1.55 "Microsoft YaHei UI","PingFang SC",system-ui,sans-serif;color:var(--ink)}
*{box-sizing:border-box}body,h1,h2,p,figure,blockquote,dd{margin:0}body{min-height:100vh;background:linear-gradient(116deg,#72766912 8%,transparent 44%,#9d97861d),repeating-linear-gradient(0deg,#fff2 0 1px,transparent 1px 4px),#dfded3}
button{font:inherit;color:inherit;cursor:pointer}button:focus-visible,[tabindex]:focus-visible{outline:3px solid #e68817;outline-offset:4px}.wrap{width:min(1180px,92%);margin:auto}
header{overflow:hidden;background:#19292f;color:#fffae9;border-bottom:5px solid #eeb139;position:relative}
header:after{content:"";height:5px;position:absolute;bottom:0;left:0;right:0;background:repeating-linear-gradient(-55deg,#eeb139 0 13px,transparent 13px 25px)}
header .wrap{height:151px;display:flex;align-items:center;position:relative}
.heading{position:relative;z-index:1;display:flex;align-items:center;gap:21px;white-space:nowrap}
.mark{color:var(--yellow);width:68px}.eyebrow{color:#fbca64;letter-spacing:.16em;font:600 13px/1.8 var(--mono)}
h1{font-size:clamp(31px,4vw,50px);font-weight:900;letter-spacing:.1em;line-height:1.18}
.crane{height:156px;position:absolute;bottom:-2px;right:-4px;color:#88a7a7}
nav{margin:26px 0 16px;display:grid;grid-template-columns:repeat(5,1fr);gap:2px;background:#939a91;border:1px solid #707a73;box-shadow:0 2px 0 #17241e24}
nav button{position:relative;display:flex;align-items:center;justify-content:center;gap:14px;padding:12px 4px;background:#f5f3e8;border:0;font-size:16px;font-weight:bold}
nav button b{font:600 14px var(--mono);color:#6b736e}nav button[aria-pressed=true]{background:var(--yellow);color:#17252a}
nav button[aria-pressed=true] b{color:inherit}nav button:not([aria-pressed=true]):hover{background:white}
.work{display:grid;grid-template-columns:1.5fr 1fr;box-shadow:0 9px 20px #3034231c,0 1px 3px #373b2d40}
figure{background:var(--blue);display:flex;flex-direction:column;min-width:0;color:#f6f9f7;padding:12px}
figcaption,.strip{display:flex;align-items:center;justify-content:space-between;gap:8px;border:1px solid #a1c0cf;padding:10px 15px}
figcaption strong{font-size:16px;letter-spacing:.03em}figcaption span,.strip span{font-size:13px;color:#d2e3e8}
#drawing{background:linear-gradient(90deg,#9dcbd41e 1px,transparent 1px),linear-gradient(#9dcbd41e 1px,transparent 1px),linear-gradient(90deg,#9dcbd414 1px,transparent 1px),linear-gradient(#9dcbd414 1px,transparent 1px),#123d56;background-size:90px 90px,90px 90px,18px 18px,18px 18px;min-height:300px;width:100%;display:block;flex:1;border-inline:1px solid #a1c0cf}
#drawing text{font-family:var(--mono),"Microsoft YaHei UI",sans-serif;font-size:16px;fill:#f1f9fa}#drawing .small{font-size:14px;fill:#cae0eb}
#drawing .walls{stroke:#89adbc;stroke-width:4;fill:none}#drawing .inner{stroke:#99bfcb;stroke-width:1;stroke-dasharray:16 5 3 5;opacity:.7;fill:none}
#drawing .axis circle{stroke:#bdd7de;fill:var(--blue)}#drawing .axis text{font-size:14px;text-anchor:middle}
#drawing .line{stroke:#64e0e7;fill:none;stroke-width:6;stroke-linejoin:round;stroke-linecap:round}
#drawing .measure{fill:none;stroke:#c7dde3;stroke-width:1.2}#drawing .point{fill:var(--blue);stroke:#fbf4d7;stroke-width:3}
#south{cursor:pointer}#south:hover .line,#drawing.step-1 #south .line,#drawing.step-3 #south .line{stroke:#ffcd5f;stroke-width:8}
#drawing.step-2 #south .line{stroke:#ff8c72;stroke-width:4;stroke-dasharray:8 10}#drawing.step-2 #south use[href="#end"]{opacity:.3}
#drawing.step-1 #north{opacity:.58}#mark-note{display:none;pointer-events:none}
#drawing:is(.step-1,.step-2,.step-3) #mark-note{display:block}#mark-note path{stroke:#ffd073;fill:none;stroke-width:2.4;stroke-linecap:round}
#drawing #pencil{fill:#ffdb8a;font:600 20px KaiTi,"STKaiti",serif}
#drawing.step-2 #mark-note path{stroke:#ff9279}#drawing.step-2 #pencil{fill:#ffab97}
.strip{font:14px/1.55 var(--mono),"Microsoft YaHei UI",sans-serif}.strip b{color:#ffdb8b}.strip span{flex:none}
article{position:relative;min-width:0;padding:24px 31px 24px 38px;background:linear-gradient(90deg,#aa9a752b,transparent 20px),var(--paper);display:flex;flex-direction:column}
article:before{content:"";width:10px;position:absolute;inset:8px auto 8px 7px;background:radial-gradient(circle,#ccd0c8 2.5px,#53605f 3px,transparent 3.5px) center top/10px 32px}
.ticket{display:flex;align-items:center;justify-content:space-between;gap:8px;border-bottom:3px double #263d42;padding-bottom:9px}
.ticket strong{letter-spacing:.22em;font-size:17px}.ticket b{font:600 14px var(--mono);color:#874c28}
.details{margin:0 0 16px;display:grid;grid-template-columns:1fr 1fr;border-bottom:1px solid var(--rule);font-size:13px}
.details div{display:flex;gap:10px;padding:8px 0}.details div+div{border-left:1px solid var(--rule);padding-left:15px}dt{color:#5b6562}
h2{line-height:1.4;font-size:clamp(24px,2.1vw,30px);margin-bottom:12px;font-weight:800}
blockquote{font-size:18px;line-height:1.72;font-weight:bold;margin:0 0 10px -.5em}#text{color:#3f5355;font-size:15px;line-height:1.8;margin-bottom:20px}
.result{margin-top:auto;border:1px solid #888f82;position:relative;background:repeating-linear-gradient(0deg,#77857812 0 1px,transparent 1px 24px)}
#label{display:block;padding:6px 14px;border-bottom:1px solid var(--rule);font-size:13px;color:#415357}
.result strong{font:700 clamp(35px,3vw,43px)/1.35 var(--mono);display:block;padding:9px 14px 4px;color:var(--red);letter-spacing:-.04em}
.result small{font-size:21px;color:var(--ink)}#calc{font:15px/1.5 var(--mono);padding:0 14px 11px;overflow-wrap:anywhere}
#stamp{position:absolute;right:15px;top:43px;font:800 23px/1.2 KaiTi,"STKaiti",serif;letter-spacing:.13em;transform:rotate(-9deg);color:var(--red);opacity:.87;border:3px double currentColor;padding:5px 4px 4px 7px}
.actions{display:flex;flex-wrap:wrap;gap:14px;justify-content:space-between;margin-top:20px}
.actions button{white-space:nowrap;background:transparent;border:1px solid #818b82;padding:9px 18px;font-weight:bold}
.actions button:disabled{opacity:.45;cursor:default}#next{background:var(--yellow);border:1px solid #313a36;box-shadow:2px 2px #263630}
#next:hover{background:#ffcb59}#next:active{box-shadow:none;transform:translate(2px,2px)}
footer{display:flex;align-items:center;gap:10px;color:#455152;font-size:14px;padding:17px 0 30px}footer:before{content:"";width:33px;height:8px;flex:none;background:repeating-linear-gradient(-55deg,#243337 0 5px,var(--yellow) 5px 10px)}
@media(max-width:1050px){.crane{right:-100px}.work{grid-template-columns:1.33fr 1fr}article{padding:20px 20px 20px 31px}.details div{gap:7px}}
@media(max-width:860px){.work{grid-template-columns:1fr}header .wrap{height:116px}.crane{height:121px;right:-95px}.heading{gap:12px}.mark{width:48px}
nav{margin:18px 0 12px}nav button{gap:9px;font-size:15px;padding:11px 0}#drawing{max-height:450px;min-height:0}article{padding:22px 26px 23px 36px}#text{margin-bottom:16px}}
@media(max-width:600px){.wrap{width:94%}.eyebrow{font-size:11px;letter-spacing:.07em}header .wrap{height:99px}.mark{display:none}h1{font-size:clamp(25px,7vw,31px)}.crane{height:101px;right:-95px}
.heading{display:block;margin-left:3px}nav{margin:12px 0 10px;gap:1px}nav button{flex-direction:column;font-size:14px;gap:2px;padding:7px 0}nav button b{font-size:11px}
figure{padding:7px}figcaption,.strip{padding:7px 9px}figcaption strong{font-size:14px}figcaption span,.strip span{font-size:11px}.strip{font-size:12px}
#drawing text{font-size:21px}#drawing .small{font-size:19px}#drawing .axis text{font-size:17px}#drawing #pencil{font-size:25px}
article{padding:15px 16px 19px 28px}article:before{left:5px}.ticket{padding-bottom:5px}.ticket strong{font-size:15px}.ticket b{font-size:12px}
.details{font-size:12px;margin-bottom:12px}.details div{padding:6px 0;gap:6px}.details div+div{padding-left:10px}h2{font-size:22px;margin-bottom:8px}blockquote{font-size:16px;margin-bottom:6px}
#stamp{right:12px;top:45px;font-size:20px}#calc{font-size:13px}#text{margin-bottom:14px}.actions{margin-top:14px}footer{font-size:12px}}
@media(max-width:410px){.crane{height:82px;right:-138px;mask-image:linear-gradient(90deg,transparent 0%,#000 20%)}nav button{font-size:13px}.eyebrow{font-size:10px}.actions{gap:8px}.actions button{font-size:14px;padding:10px 9px}}
@media print{nav,.actions,footer{display:none}body{background:white}header .wrap{height:100px}.wrap{width:100%}*{print-color-adjust:exact}.work{box-shadow:none;grid-template-columns:1.35fr 1fr}article{padding:18px 16px 18px 26px}#drawing{min-height:330px}header,.work{break-inside:avoid}}`

function lessonValues(data: Practice) {
  const original = data.original.totals.pipe
  const restored = data.final.totals.pipe
  const copy = data.copy.totals.pipe
  if (!original || !copy || !restored) throw new Error("请检查示例计算结果")
  const { spec, quantity, singleUnrounded, repeat } = data.ducts.groups[0]
  return {
    total: original.quantity, old: copy.quantity, restored: restored.quantity, missing: data.restore.groups[0].delta,
    water: data.south.items.map(({ netMm, storedM }) => ({ netMm, storedM })),
    removed: data.diff.counts.removed, differences: data.check.count,
    duct: { spec, quantity, singleUnrounded, repeat, lengths: data.ducts.items.map(row => row.storedM) },
  }
}

function installLesson(data: ReturnType<typeof lessonValues>) {
  function $(id: string) {
    const element = document.getElementById(id)
    if (!element) throw new Error("页面缺少 " + id)
    return element
  }
  const meter = (n: number) => n.toFixed(2)
  const { total, old, missing, water, duct } = data
  const steps = [
    {
      title: "先翻底稿",
      question: "你自己看嘛。二楼冷凝水管，我报的三米七九，你给我开两米六三。",
      text: "底稿跟班组报的量对上了。老何手头那张单子少了 " + meter(missing) + " 米，少在哪儿？",
      label: "二层 · DN25", value: total, unit: "m", calc: meter(total) + " − " + meter(old) + " = " + meter(missing) + " m",
    }, {
      title: "沿南窗查两截",
      question: "找二层南窗那趟管。两截从哪儿起、到哪儿止，各取了多长？",
      text: "出机口 " + water[0].netMm + " 毫米，转过去 " + water[1].netMm + " 毫米。每段按米取至两位，再相加。",
      label: "南窗 · 两段合计", value: missing, unit: "m",
      calc: water.map(row => meter(row.storedM)).join(" + ") + " = " + meter(missing) + " m",
    }, {
      title: "试算旧单",
      question: "先别动原底稿。试算一下，把南窗这两截刨掉还剩多少？",
      text: "只剩北窗那段。把试算另留一份，逐段对照，好查清还有没有别处跟着变。",
      label: "试算副本 · 二层", value: old, unit: "m", calc: meter(total) + " − " + meter(missing) + " = " + meter(old) + " m",
    }, {
      title: "补回去，再比一次",
      question: "行，就按这个存。存完再跟最初那份碰一遍，连拐弯的点位也得对上。",
      text: "试算少了 " + data.removed + " 段，补回后与原版相比还有 " + data.differences + " 段差异。把礼拜三那张盖个「旧」字，别又拿错了。",
      label: "补回后的二层", value: data.restored, unit: "m",
      calc: meter(old) + " + " + meter(missing) + " = " + meter(data.restored) + " m",
    }, {
      title: "再看楼上三层",
      question: "楼上那组风管，一层 5.15 平，三层该是 15.45 嘛。你这张新的啷个又只得 15.44 喃？",
      text: "风管三段取值 " + duct.lengths.map(meter).join("、") + " 米，截面周长 1.50 米。用保留三位小数的单层面积乘层数。",
      label: "矩形风管 · " + duct.spec, value: duct.quantity, unit: "m²",
      calc: duct.singleUnrounded + " × " + duct.repeat + " = " + (duct.singleUnrounded * duct.repeat).toFixed(3) + " m²",
    },
  ]
  const tabs = [...document.querySelectorAll<HTMLButtonElement>("[data-step]")]
  let page = 0
  function draw(index: number) {
    page = index
    const step = steps[index]
    for (const tab of tabs) {
      const selected = Number(tab.dataset.step) === index
      tab.setAttribute("aria-pressed", String(selected))
    }
    for (const key of ["title", "text", "label", "calc", "unit"] as const) $(key).textContent = step[key]
    $("stamp").textContent = ["待核", "漏项", "旧单", "已核", "复算"][index]
    $("pencil").textContent = ["", "漏 " + meter(missing) + " m", "旧单未列", "已补回", ""][index]
    $("location").textContent = index === 4 ? "标准层" : "二层"
    $("amount").textContent = meter(step.value)
    $("question").textContent = "「" + step.question + "」"
    $("current").textContent = "0" + (index + 1) + " / 05"
    $("prev").toggleAttribute("disabled", index === 0)
    $("next").textContent = index === 4 ? "归零，再对一遍" : "下一步　→"
    $("water").style.display = index === 4 ? "none" : ""
    $("duct").style.display = index !== 4 ? "none" : ""
    $("sheet").textContent = index === 4 ? "L3　标准层新风" : "L2　二层冷凝水"
    $("drawing").setAttribute("class", "step-" + index)
    $("sum").textContent = step.label + "　" + meter(step.value) + " " + step.unit
  }
  $("prev").onclick = () => draw(Math.max(0, page - 1))
  $("next").onclick = () => draw((page + 1) % 5)
  for (const tab of tabs) tab.onclick = () => draw(Number(tab.dataset.step))
  $("south").onclick = () => draw(1)
  $("south").addEventListener("keydown", event => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault()
      draw(1)
    }
  })
  draw(0)
}

export function lessonPage(data: Practice) {
  const snapshot = JSON.stringify(lessonValues(data)).replaceAll("<", "\\u003c")
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>钢筋混凝土 · 安装班组对量</title>
<style>${style}</style>
</head>
<body>
<header><div class="wrap">
<div class="heading">
<svg aria-hidden="true" class="mark" viewBox="0 0 68 68" fill="none" stroke="currentColor" stroke-width="3">
<path d="M3 3H65V65H3ZM15 15H53V53H15Z"/><path stroke-width="1.5" d="M15 15L53 53M15 53L53 15"/>
<g fill="currentColor" stroke="#19292f"><circle cx="15" cy="15" r="7"/><circle cx="53" cy="15" r="7"/><circle cx="15" cy="53" r="7"/><circle cx="53" cy="53" r="7"/></g></svg>
<div><div class="eyebrow">二标段 / 机电安装班组</div><h1>钢筋混凝土</h1></div></div>
<svg class="crane" viewBox="0 0 600 157" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6">
<defs>
  <pattern id="deck" width="41" height="27" patternUnits="userSpaceOnUse"><rect x="0" y="0" width="41" height="27" fill="#19292f" stroke="none"/><path d="M0 3H41M3 3V27" stroke-width="5"/></pattern>
  <pattern id="boom" width="26" height="10" patternUnits="userSpaceOnUse"><path stroke="#f4bc50" d="M0 10L13 0 26 10"/></pattern>
</defs>
<circle cx="400" cy="89" r="56" fill="#f3b846" stroke="none"/>
<path opacity=".5" d="M10 157V127H44V112H60V146H80V101H123V135H162V84H205V157M384 154V110H418V77H444V99H493V61H561V148H599"/>
<g stroke="#f7c04e">
 <path d="M316 157V39H333V157M316 137L333 120 316 103 333 86 316 69 333 52M333 137L316 120 333 103 316 86 333 69 316 52"/>
 <path d="M311 41L324 8 333 40M440 40L324 8 83 40M324 8L208 40" stroke-width="1"/>
 <path d="M58 50L72 40H458V50Z" fill="url(#boom)"/><path d="M425 50V66H454V50M296 50V64H316M175 50V88M181 50V88M172 88H184L180 97H176Z"/>
 <path d="M178 97L150 116M178 97L206 116"/><rect x="129" y="116" width="99" height="7" fill="#f7c04e"/>
 <rect x="296" y="50" width="18" height="11" fill="#19292f"/><rect x="426" y="50" width="28" height="15" fill="#f7c04e"/>
</g>
<g stroke="#a1b5b3">
 <path d="M86 157V135H264V157M100 135V126M106 135V126M225 135V126M232 135V126"/>
 <path d="M346 157V83H493V110H593V157Z" fill="url(#deck)"/>
 <path d="M352 85V66M358 85V64M394 85V68M400 85V65M435 85V72M442 85V71M477 85V62M483 85V61M521 111V96M527 111V96M562 111V93M568 111V91" stroke-width="1.2"/>
 <path d="M345 83H494M494 111H596M86 136H265" stroke-width="4"/>
</g>
</svg>
</div></header>
<main class="wrap">
<nav aria-label="对量步骤"><button data-step="0"><b>01</b>对单子</button><button data-step="1"><b>02</b>查南窗</button>
<button data-step="2"><b>03</b>试扣减</button><button data-step="3"><b>04</b>补回去</button><button data-step="4"><b>05</b>核三层</button></nav>
<div class="work">
<figure><figcaption><strong id="sheet"></strong><span>示意图 · 尺寸单位 mm</span></figcaption>
<svg id="drawing" viewBox="0 0 620 430" xmlns="http://www.w3.org/2000/svg" aria-label="冷凝水管和矩形风管中心线示意">
  <defs><g id="end"><circle class="point" r="5" fill="#123d56" stroke="#fbf4d7" stroke-width="3"/></g>
  <g id="unitA"><rect x="-36" y="-21" width="72" height="42" rx="2" fill="#1d5067" stroke="#c0e0e8" stroke-width="2"/>
    <path d="M-25 -11H25M-25 0H25M-25 11H25" stroke="#afcfda"/></g></defs>
  <path class="walls" d="M50 52H150M260 52H562V375H455M330 375H50ZM45 46H155M254 46H568V381H451M334 381H44V46"/>
  <path class="measure" d="M146 45H264V55H146ZM326 372H458V382H326Z"/>
  <path class="inner" d="M31 213H593M306 28V406"/>
  <g class="axis"><circle cx="21" cy="213" r="13"/><text x="21" y="218">B</text><circle cx="306" cy="17" r="13"/><text x="306" y="22">2</text></g>
  <g id="water">
    <g id="north">
      <use href="#unitA" x="103" y="118"/>
      <path class="line" d="M139 118H510"/><use href="#end" x="139" y="118"/><use href="#end" x="510" y="118"/>
      <path class="measure" d="M139 106V80M510 106V80M139 92H276M382 92H510M134 97l10 -10M505 97l10 -10"/>
      <text text-anchor="middle" x="328" y="98">2631.4</text><text x="78" y="166">北窗</text>
      <text class="small" x="355" y="146">N1　DN25</text>
    </g>
    <g id="south" role="button" tabindex="0" aria-label="查看南窗的两截管">
      <rect x="57" y="180" width="383" height="178" fill="transparent"/>
      <use href="#unitA" x="105" y="311"/>
      <path class="line" d="M141 311H240V186"/><use href="#end" x="141" y="311"/><use href="#end" x="240" y="311"/><use href="#end" x="240" y="186"/>
      <path class="measure" d="M141 326V356M240 326V356M141 343H240M136 348l10 -10M235 348l10 -10M254 186H296M254 311H296M282 186V311M277 191l10 -10M277 316l10 -10"/>
      <text text-anchor="middle" x="190" y="364">306.8</text>
      <text x="301" y="254">851.4</text>
      <text class="small" x="174" y="296">S1</text><text class="small" x="176" y="253">S2</text>
      <text x="79" y="272">南窗</text><text x="410" y="316">DN25</text><path class="measure" d="M395 311H333L240 275"/>
    </g>
  </g>
  <g id="mark-note"><path d="M117 302Q118 282 150 278L211 277Q215 233 218 189C223 151 267 159 263 188L262 306Q259 330 225 329L143 329Q116 328 114 309M269 177Q337 147 388 189M286 159L269 177L294 179"/><text id="pencil" x="397" y="196" transform="rotate(-6 397 196)"></text></g>
  <g id="duct" style="display:none">
    <path d="M105 289H420A65 65 0 0 0 485 224V99M105 349H420A125 125 0 0 0 545 224V99" fill="none" stroke="#afcfda" stroke-width="2"/>
    <path class="line" d="M105 319H420A95 95 0 0 0 515 224V99"/>
    <use href="#end" x="105" y="319"/><use href="#end" x="420" y="319"/><use href="#end" x="515" y="224"/><use href="#end" x="515" y="99"/>
    <path class="measure" d="M105 276V241M420 276V241M105 257H213M300 257H420M100 262l10 -10M415 262l10 -10M330 187H383L487 291M420 224H515M420 224V319M472 99H423M472 224H423M437 99V224M432 104l10 -10M432 229l10 -10"/>
    <text x="234" y="263">1800</text><text x="330" y="178">R400</text>
    <text x="427" y="185" transform="rotate(-90 427 185)">1000</text>
    <text x="86" y="107">矩形风管　500 × 250</text>
    <text class="small" x="87" y="144">D1　直段</text><text class="small" x="87" y="170">D2　90° 弯头</text><text class="small" x="87" y="196">D3　直段</text>
  </g>
</svg>
<div class="strip"><b id="sum"></b><span>水平投影</span></div>
</figure>
<article aria-live="polite">
  <div class="ticket"><strong>安装工程量核对单</strong><b id="current"></b></div>
  <dl class="details"><div><dt>班组</dt><dd>机电安装</dd></div><div><dt>部位</dt><dd id="location">二层</dd></div></dl>
  <h2 id="title"></h2><blockquote id="question"></blockquote><p id="text"></p>
  <div class="result"><span id="label"></span><span id="stamp" aria-hidden="true"></span><strong><span id="amount"></span> <small id="unit"></small></strong><p id="calc"></p></div>
  <div class="actions"><button id="prev">←　上一步</button><button id="next">下一步　→</button></div>
</article>
</div>
<footer>点图上南窗那趟管，或沿核对单逐步查量。</footer>
</main>
<script>(${installLesson.toString()})(${snapshot})</script>
</body></html>`
}
