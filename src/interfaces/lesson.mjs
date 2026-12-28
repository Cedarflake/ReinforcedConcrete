const style = `:root{font:16px/1.7 system-ui,"Microsoft YaHei UI",sans-serif;color:#1c2b31;background:#ecebe5;--ink:#192a32;--red:#ba431c;--grid:#c8cfca;--paper:#fffefa}
*{box-sizing:border-box}body{margin:0}button{color:inherit;font:inherit;cursor:pointer}button:focus-visible,[tabindex]:focus-visible{outline:3px solid #e78339;outline-offset:3px}
header{background:var(--ink);color:#faf9ef;border-top:6px solid #df602f}
.wrap{width:min(1160px,92%);margin:auto}header .wrap{display:flex;align-items:center;justify-content:space-between;padding:26px 0;gap:12px}
.mark{display:flex;align-items:center;gap:16px}.mark svg{width:55px;height:55px;color:#f38750}
h1,h2,p,blockquote{margin:0}h1{font-size:clamp(26px,3vw,37px);letter-spacing:.09em;line-height:1.3}
header span{font-size:14px;color:#cedada;letter-spacing:.08em}.serial{color:#e1e3db;font:13px/1.8 Consolas,monospace;letter-spacing:.09em;text-align:right}
nav{display:flex;gap:0;padding:0;border-top:1px solid #bcc4bc;margin-top:28px;background:#f2f2eb}
nav button{border:none;background:none;flex:1;padding:14px 4px;line-height:1.5;font-weight:600;box-shadow:inset 0 -1px #c2c9c3}
nav button b{font:13px Consolas,monospace;margin-right:10px;color:#647273}
nav button[aria-pressed=true]{background:var(--paper);box-shadow:inset 0 -3px var(--red);color:var(--red)}
nav button:hover{background:white}
.work{display:grid;grid-template-columns:1.55fr 1fr;border:1px solid #b9c4bd;border-top:0;background:var(--paper)}
figure{margin:0;min-width:0;display:flex;flex-direction:column;border-right:1px solid #b9c4bd}
figcaption,.strip{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:13px 20px;font-size:13px}
figcaption{border-bottom:1px solid #cfd5d1;color:#44595c}.strip{border-top:1px solid #cfd5d1;font-family:Consolas,"Microsoft YaHei UI",monospace;flex-wrap:wrap}
#drawing{display:block;width:100%;flex:1;background:linear-gradient(90deg,#9cafb220 1px,transparent 1px),linear-gradient(#9cafb220 1px,transparent 1px);background-size:21px 21px;min-height:285px}
#drawing text{font-size:17px;fill:#24494d}#drawing .small{font-size:14px;fill:#506466}
#drawing .walls{stroke:#a8b5b3;stroke-width:5;fill:none}#drawing .inner{stroke:#96a8a6;stroke-width:1;stroke-dasharray:8 5;fill:none}
#drawing .line{fill:none;stroke:#076875;stroke-width:6;stroke-linejoin:round;stroke-linecap:round}
#drawing .point{fill:#fffefa;stroke:#076875;stroke-width:3}#drawing .measure{stroke:#596d6b;stroke-width:1;fill:none}
#south{cursor:pointer}#south:hover .line,#drawing.step-1 #south .line,#drawing.step-3 #south .line{stroke:#ca4917;stroke-width:9}
#drawing.step-2 #south .line{stroke:#9c431e;stroke-width:4;stroke-dasharray:8 10}
#drawing.step-2 #south use[href="#end"]{opacity:.25}#drawing.step-1 #north{opacity:.48}
article{display:flex;flex-direction:column;padding:clamp(20px,2.6vw,36px);min-width:0}article label{font-size:13px;color:#4f6263}
#current{font:14px Consolas,monospace;letter-spacing:.08em;color:var(--red)}
h2{font-size:clamp(22px,2vw,29px);line-height:1.4;margin:7px 0 14px}
blockquote{line-height:1.65;font-size:18px;font-weight:550;margin:0 0 12px -.5em}
#text{color:#43565b;font-size:15px;margin-bottom:18px}
.result{border-left:4px solid var(--red);background:#f7f3eb;padding:12px 18px;margin-top:auto}
.result strong{display:block;font:650 38px/1.2 system-ui,sans-serif;letter-spacing:-.025em;color:var(--red)}
.result strong small{font-size:21px;color:var(--ink)}#calc{font:15px/1.8 Consolas,monospace;overflow-wrap:anywhere}
.actions{display:flex;justify-content:space-between;gap:10px;margin-top:22px}
.actions button{border:1px solid #a4afa9;padding:8px 16px;background:white;font-weight:550}
.actions button:disabled{opacity:.4;cursor:default}#next{background:var(--ink);color:white;border-color:var(--ink)}
#next:hover{background:#344e54}footer{font-size:13px;color:#4c5e5d;padding:16px 0 36px}
@media(max-width:880px){.work{grid-template-columns:1fr}figure{border:0;border-bottom:1px solid #bbc5be}#drawing{max-height:430px;min-height:0}article{padding:20px 22px}.serial{display:none}nav{margin-top:15px}nav button b{display:block;margin:0 0 3px}}
@media(max-width:540px){.wrap{width:94%}header .wrap{padding:18px 4px}.mark{gap:10px}.mark svg{width:42px;height:42px}header span{font-size:12px}nav button{font-size:13px;padding:9px 0}
#drawing text{font-size:21px}#drawing .small{font-size:18px}.strip,figcaption{font-size:12px;padding:10px 12px}h2{font-size:20px;margin:4px 0 8px}blockquote{font-size:16px}.actions{margin-top:14px}footer{font-size:12px}}
@media print{nav,.actions{display:none}body,header{color:#1c2b31;background:white}.work{border-top:1px solid #b9c4bd}article{padding:20px}.wrap{width:100%}.result strong{font-size:28px}header .wrap{padding:12px 0}header span,.serial{color:#44595c}}`

function installLesson() {
  const data = JSON.parse(document.getElementById("example").textContent)
  const $ = id => document.getElementById(id)
  const meter = n => n.toFixed(2)
  const water = data.south.items, duct = data.ducts.groups[0]
  const old = data.copy.totals.pipe.quantity
  const total = data.original.totals.pipe.quantity
  const missing = data.restore.groups[0].delta
  const steps = [
    {
      title: "先翻底稿",
      question: "二楼冷凝水管，班组报三米七九，旧单怎么只有两米六三？",
      text: "底稿跟班组单上的总长一致。两张单子相差 " + meter(missing) + " 米，先把差额圈上。",
      label: "二层 · DN25", value: total, unit: "m", calc: meter(total) + " − " + meter(old) + " = " + meter(missing) + " m",
    }, {
      title: "沿南窗查两截",
      question: "把二层南窗那趟管指出来，拐弯前后各记了多长？",
      text: "出机口 " + water[0].netMm + " 毫米，转过去 " + water[1].netMm + " 毫米。每段按米取至两位，再相加。",
      label: "南窗 · 两段合计", value: missing, unit: "m",
      calc: water.map(row => meter(row.storedM)).join(" + ") + " = " + meter(missing) + " m",
    }, {
      title: "试算旧单",
      question: "先拿掉南窗这两截试算一遍，别动原来的底稿。",
      text: "只剩北窗那段。把试算另留一份，逐段对照，好查清还有没有别处跟着变。",
      label: "试算副本 · 二层", value: old, unit: "m", calc: meter(total) + " − " + meter(missing) + " = " + meter(old) + " m",
    }, {
      title: "补回去，再比一次",
      question: "把少的两截按原坐标放回去，跟最初那份对一遍。",
      text: "试算少了 " + data.diff.counts.removed + " 段，补回后与原版相比还有 " + data.check.count + " 段差异。原版始终保留。",
      label: "补回后的二层", value: data.final.totals.pipe.quantity, unit: "m",
      calc: meter(old) + " + " + meter(missing) + " = " + meter(data.final.totals.pipe.quantity) + " m",
    }, {
      title: "再看楼上三层",
      question: "一层显示 5.15 平方米，三层合计为什么是 15.44？",
      text: "风管三段取值 " + data.ducts.items.map(row => meter(row.storedM)).join("、") + " 米，截面周长 1.50 米。用保留三位小数的单层面积乘层数。",
      label: "矩形风管 · " + duct.spec, value: duct.quantity, unit: "m²",
      calc: duct.singleUnrounded + " × " + duct.repeat + " = " + (duct.singleUnrounded * duct.repeat).toFixed(3) + " m²",
    },
  ]
  const tabs = [...document.querySelectorAll("[data-step]")]
  let page = 0
  function draw(index) {
    page = index
    const step = steps[index]
    for (const tab of tabs) {
      const selected = +tab.dataset.step === index
      tab.setAttribute("aria-pressed", String(selected))
    }
    for (const key of ["title", "text", "label", "calc", "unit"]) $(key).textContent = step[key]
    $("amount").textContent = meter(step.value)
    $("question").textContent = "「" + step.question + "」"
    $("current").textContent = "0" + (index + 1) + " / 05"
    $("prev").disabled = index === 0
    $("next").textContent = index === 4 ? "再走一遍" : "下一步　→"
    $("water").style.display = index === 4 ? "none" : ""
    $("duct").style.display = index !== 4 ? "none" : ""
    $("sheet").textContent = index === 4 ? "L3　标准层新风" : "L2　二层冷凝水"
    $("drawing").setAttribute("class", "step-" + index)
    $("sum").textContent = step.label + "　" + meter(step.value) + " " + step.unit
  }
  $("prev").onclick = () => draw(Math.max(0, page - 1))
  $("next").onclick = () => draw((page + 1) % 5)
  for (const tab of tabs) tab.onclick = () => draw(+tab.dataset.step)
  $("south").onclick = () => draw(1)
  $("south").addEventListener("keydown", event => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault()
      draw(1)
    }
  })
  draw(0)
}

export function lessonPage(data) {
  const { original, south, copy, diff, restore, final, check, ducts } = data
  const snapshot = JSON.stringify({ original, south, copy, diff, restore, final, check, ducts }).replaceAll("<", "\\u003c")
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
<div class="mark">
<svg aria-hidden="true" viewBox="0 0 56 56" fill="none" stroke="currentColor" stroke-width="3">
<path d="M3 7H49V52H3ZM13 17H39V42H13Z"/><g fill="#ff8b50" stroke="#192a32" stroke-width="2">
<circle cx="13" cy="17" r="5"/><circle cx="39" cy="17" r="5"/><circle cx="13" cy="42" r="5"/><circle cx="39" cy="42" r="5"/></g></svg>
<div><h1>钢筋混凝土</h1><span>二标段　/　安装班组对量</span></div></div>
<div class="serial">工程量计算底稿<br>NO. 001　/　平面管线</div>
</div></header>
<main class="wrap">
<nav aria-label="对量步骤"><button data-step="0"><b>01</b>对单子</button><button data-step="1"><b>02</b>查南窗</button>
<button data-step="2"><b>03</b>试扣减</button><button data-step="3"><b>04</b>补回去</button><button data-step="4"><b>05</b>核三层</button></nav>
<div class="work">
<figure><figcaption><strong id="sheet"></strong><span>示意图 · 尺寸单位 mm</span></figcaption>
<svg id="drawing" viewBox="0 0 620 430" xmlns="http://www.w3.org/2000/svg" aria-label="冷凝水管和矩形风管中心线示意">
  <defs><g id="end"><circle class="point" r="5" fill="#fffefa" stroke="#076875" stroke-width="3"/></g>
  <g id="unitA"><rect x="-36" y="-21" width="72" height="42" rx="2" fill="#f4f4e9" stroke="#65817e" stroke-width="2"/>
    <path d="M-25 -11H25M-25 0H25M-25 11H25" stroke="#65817e"/></g></defs>
  <path class="walls" d="M50 52H150M260 52H562V375H455M330 375H50ZM45 46H155M254 46H568V381H451M334 381H44V46"/>
  <path class="measure" d="M146 45H264V55H146ZM326 372H458V382H326Z"/>
  <path class="inner" d="M23 213H593M306 20V404"/>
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
      <text text-anchor="middle" x="190" y="335">306.8</text>
      <text x="301" y="254">851.4</text>
      <text class="small" x="174" y="296">S1</text><text class="small" x="196" y="253">S2</text>
      <text x="79" y="272">南窗</text><text x="410" y="316">DN25</text><path class="measure" d="M395 311H333L240 275"/>
    </g>
  </g>
  <g id="duct" style="display:none">
    <path d="M105 289H420A65 65 0 0 0 485 224V99M105 349H420A125 125 0 0 0 545 224V99" fill="none" stroke="#65817e" stroke-width="2"/>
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
  <b id="current"></b><h2 id="title"></h2><blockquote id="question"></blockquote><p id="text"></p>
  <div class="result"><label id="label"></label><strong><span id="amount"></span> <small id="unit"></small></strong><p id="calc"></p></div>
  <div class="actions"><button id="prev">←　上一步</button><button id="next">下一步　→</button></div>
</article>
</div>
<footer>虚构练习，尺寸仅用于演示。净长分段取至厘米，分组后按楼层展开。点击南窗或上方步骤查看数量变化。</footer>
</main>
<script type="application/json" id="example">${snapshot}</script>
<script>(${installLesson.toString()})()</script>
</body></html>`
}
