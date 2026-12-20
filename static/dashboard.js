/* 棱镜量化前端可视化与交互模块。成员姓名、学号见 TEAM.txt。 */
const $ = (s) => document.querySelector(s),
  f = (v, d = 2) => Number(v).toFixed(d),
  pct = (v) => (v > 0 ? "+" : "") + f(v) + "%",
  tone = (v) => (v > 0 ? "up" : v < 0 ? "down" : ""),
  last = (a) => a.at(-1),
  sum = (a) => a.reduce((x, y) => x + y, 0),
  mean = (a) => sum(a) / a.length;

// 主题配色与左侧导航页面名称（5 项市场研究 + 3 项研究工具）
const palette = ["#6954ef", "#20afae", "#ff9e48", "#608dfb", "#eb5873"],
  names = [
    "行情总览",
    "量价分析",
    "风险分析",
    "财报研究",
    "多股对比",
    "策略回测",
    "模型实验",
    "数据中心",
  ];
const navIcons = [0, 1, 2, 3, 9, 6, 4, 5];

// 内联 SVG 图标路径，避免依赖外部图标字体（断网可用）
const icons = [
  "M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z",
  "M5 4v16m-2-6h4V8H3zM13 2v17m-2-6h4V5h-4zM20 9v13m-2-4h4v-6h-4z",
  "M12 2l9 4v6q0 6-9 10-9-4-9-10V6zM12 7v6m0 3v.1",
  "M5 3h10l4 4v14H5zM9 16v-3m3 3V9m3 7v-5",
  "M6 6h12v12H6zM9 9h6v6H9zM9 3v3m6-3v3M3 9h3m-3 6h3m3 3v3m6-3v3m3-12h3m-3 6h3",
  "M3 6a9 4 0 1 0 18 0a9 4 0 1 0-18 0v12a9 4 0 0 0 18 0V6M3 12a9 4 0 0 0 18 0",
  "M3 17l7-7 4 4 7-9m-6 0h6v6",
  "M3 12h5l3-8 4 16 3-8h4",
  "M3 6l7 7 4-4 7 9m-6 0h6v-6",
  "M3 20V4m0 16h18M8 16v-4m5 4V6m5 10v-6",
  "M8 3H3v5m13-5h5v5M3 16v5h5m8 0h5v-5",
  "M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5",
];
const icon = (i) =>
  `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"><path d="${icons[i]}"/></svg>`;

// 全局视图状态：当前页码、股票代码、区间天数、对比列表、回测参数与缓存数据
let page = 0,
  code = "sh600519",
  days = 120,
  D,
  R,
  C,
  T,
  Y,
  V,
  M,
  CMP,
  BT,
  cmpCodes = ["sh600519", "sz300750", "sh601398"],
  btDays = 240,
  btShort = 5,
  btLong = 20,
  btFee = 0.001,
  charts = [],
  ticket = 0,
  kind = "price",
  modelN = 640,
  mode = 0,
  currentUser = null,
  authRequired = false,
  timer;

const btn = (s, action, cl = "") =>
  `<button class="${cl}" onclick="${action}">${s}</button>`;
const seg = (list, val, action) =>
  `<div class="seg">${list.map(([v, s]) => btn(s, action.replace("@", v), v === val ? "active" : "")).join("")}</div>`;
const row = (a, b = "") => `<div class="row">${a}${b}</div>`;
const panel = (s, id, extra = "") =>
  `<section>${row("<h2>" + s + "</h2>", extra)}<div class="chart" id="${id}"></div></section>`;
const group = (i) => ["低波动", "中波动", "高波动"][i];
const note = (s, t) =>
  `<section class="note"><h2>${icon(7)}${s}</h2><p>${t}</p></section>`;

// 将简短序列转为内联 SVG 迷你折线图
const spark = (a, c) => {
  let lo = Math.min(...a),
    span = Math.max(...a) - lo || 1,
    points = a
      .map(
        (x, i) =>
          f((i * 100) / (a.length - 1)) + "," + f(31 - ((x - lo) * 27) / span),
      )
      .join(" ");
  return `<svg class="spark" viewBox="0 0 100 36" preserveAspectRatio="none"><polygon fill="${c}11" points="0,36 ${points} 100,36"/><polyline points="${points}" stroke="${c}" stroke-width="1.7" fill="none" stroke-linejoin="round" vector-effect="non-scaling-stroke"/></svg>`;
};

// 构造带迷你趋势的顶部指标卡
function metric(title, val, desc, i, a = [], sym = 6 + i) {
  let c = palette[[0, 1, 2, 3][i]];
  return `<section class="metric" style="--t:${c}16;--c:${c}"><label><i>${icon(sym)}</i>${title}</label><strong>${val}</strong><small>${desc}</small>${a.length > 1 ? spark(a.slice(-28), c) : ""}</section>`;
}

// 底部居中提示条，4.2 秒后自动隐藏
function message(t) {
  $("#toast").textContent = t;
  clearTimeout(timer);
  timer = setTimeout(() => ($("#toast").textContent = ""), 4200);
}

// 统一封装后端 API 请求并解析错误消息
async function get(url, options) {
  let res = await fetch("api/" + url, options);
  if (!res.ok)
    throw Error(
      (await res.json().catch(() => ({}))).error || "请求失败，请检查服务",
    );
  return res.json();
}

// 实时探测数据库连通性并更新右上角状态灯与登录状态胶囊
function renderAuth() {
  const box = $("#authBox");
  const el = $("#dbStatus");
  if (el && D) {
    el.className = "status" + (!D.writable ? " warn" : "");
    el.textContent = !D.auth_required
      ? "MySQL 已连接"
      : currentUser
        ? "MySQL 已连接 · 已登录"
        : "MySQL 已连接 · 游客模式";
  }
  if (!box) return;
  if (currentUser) {
    box.innerHTML = `<span class="user-pill">${currentUser}<button class="logout-link" onclick="logout()">退出</button></span>`;
  } else {
    box.innerHTML = `<button class="login-btn" onclick="openLogin()">登录</button>`;
  }
}

async function updateStatus() {
  const el = $("#dbStatus");
  try {
    const h = await get("health");
    currentUser = h.user || null;
    authRequired = !!h.auth_required;
    el.className = "status" + (h.writable ? "" : " warn");
    el.textContent = !h.auth_required
      ? "MySQL 已连接"
      : h.user
        ? "MySQL 已连接 · 已登录"
        : "MySQL 已连接 · 游客模式";
    renderAuth();
  } catch {
    el.className = "status err";
    el.textContent = "MySQL 连接异常";
  }
}

// 渲染左侧栏底部装饰曲线
$("#waves").innerHTML = Array.from(
  { length: 38 },
  (_, i) =>
    `<path d="M -15 ${90 + i * 2} C 45 ${185 - i * 3} 132 ${-85 + i * 6} 225 ${62 + i * 3}" stroke="${i < 18 ? "#9381ff" : "#6651fd"}" opacity=".48" fill="none" stroke-width=".7"/>`,
).join("");
$("#screen").innerHTML = icon(10);
$("#screen").onclick = () =>
  document.fullscreenElement
    ? document.exitFullscreen()
    : document.documentElement.requestFullscreen();
$("#export").insertAdjacentHTML("afterbegin", icon(11));
window.onresize = () => charts.forEach((x) => x.resize());

// 计算当前观察区间内的日收益率、动态回撤与年化波动率
function stats() {
  R = D.price.rows.slice(-days);
  C = R.map((r) => r[2]);
  T = R.map((r) => r[0]);
  // 成交量由手换算为万手
  V = R.map((r) => +f(r[5] / 10000));
  // 首日无区间内前收盘价，N 日行情对应 N-1 个日收益率
  Y = C.slice(1).map((v, i) => 100 * (v / C[i] - 1));
  let peak = 0,
    dd = C.map((v) => {
      // 逐日记录区间截至当日的历史最高收盘价并计算相对回撤
      peak = Math.max(peak, v);
      return 100 * (v / peak - 1);
    });
  return {
    dd,
    ret: 100 * (last(C) / C[0] - 1),
    // 使用样本标准差（n-1）并按年均 252 个交易日年化
    risk: Math.sqrt(
      (sum(Y.map((x) => (x - mean(Y)) ** 2)) / Math.max(1, Y.length - 1)) * 252,
    ),
    draw: Math.min(...dd),
  };
}

const axis = {
  axisLine: { show: false },
  axisTick: { show: false },
  axisLabel: { color: "#8790a7", hideOverlap: true, margin: 13 },
  splitLine: { lineStyle: { color: "#e9ebf3", type: "dashed" } },
};

// 初始化 ECharts 实例并应用统一主题配置
function plot(id, series, opts = {}, dates = T) {
  let chart = echarts.init($("#" + id));
  charts.push(chart);
  chart.setOption({
    animation: false,
    color: palette,
    textStyle: { fontFamily: "Segoe UI, Microsoft YaHei", color: "#69738a" },
    tooltip: {
      trigger: "axis",
      confine: true,
      valueFormatter: (v) => (typeof v === "number" ? f(v) : v),
    },
    grid: { left: 6, right: 16, top: 42, bottom: 6, containLabel: true },
    legend: {
      left: 0,
      icon: "circle",
      itemWidth: 9,
      itemHeight: 9,
      itemGap: 20,
      textStyle: { color: "#737e96" },
    },
    xAxis: {
      ...axis,
      type: "category",
      data: dates,
      splitLine: { show: false },
      axisLabel: {
        ...axis.axisLabel,
        formatter: (s) => (s.length === 10 ? s.slice(5) : s),
      },
    },
    yAxis: { ...axis, type: "value", scale: true },
    series,
    ...opts,
  });
}

const fill = (c) =>
  new echarts.graphic.LinearGradient(0, 0, 0, 1, [
    { offset: 0, color: c + "51" },
    { offset: 1, color: c + "02" },
  ]);
const line = (name, data, extra = {}) => ({
  type: "line",
  name,
  data,
  showSymbol: false,
  lineStyle: { width: 2.5 },
  ...extra,
});
const bar = (name, data) => ({
  type: "bar",
  name,
  data,
  barMaxWidth: 36,
  itemStyle: { borderRadius: [4, 4, 0, 0] },
});
const xy = { ...axis, type: "value", scale: true };

// 绘制双数值轴散点图
function scatter(id, series, x, y, formatter) {
  plot(id, series, {
    tooltip: { trigger: "item", confine: true, ...(formatter ? { formatter } : {}) },
    xAxis: { ...xy, name: x, nameLocation: "middle", nameGap: 30 },
    yAxis: { ...xy, name: y },
    grid: { left: 5, top: 56, right: 12, bottom: 32, containLabel: true },
  });
}

// 从完整历史计算移动平均线，避免区间起点处出现断层
function ma(n) {
  let a = D.price.rows.map((r) => r[2]);
  return a
    .map((_, i) => (i < n - 1 ? null : +f(mean(a.slice(i - n + 1, i + 1)))))
    .slice(-days);
}

// 构造行情总览页摘要卡片、价格主图与清爽股票池
function overview(s) {
  let change = last(Y),
    v = last(C),
    // 将当前选中股票置顶显示
    w = Object.keys(D.watch).sort((a, b) =>
      a === code ? -1 : b === code ? 1 : 0,
    );
  return `<div class="grid">${metric("最新收盘价", f(v), `<b class="${tone(change)}">${pct(change)}</b>　较前日`, 0, C, 1)}${metric(
    "区间收益率",
    pct(s.ret),
    R.length + " 个交易日",
    1,
    C.map((x) => x / C[0]),
    6,
  )}${metric("最大回撤", pct(s.draw), "区间峰值至低点", 2, s.dd, 8)}${metric("年化波动率", f(s.risk) + "%", "按 252 日折算", 3, Y.map(Math.abs), 7)}</div>
<div class="overview"><section>${row(
    '<h2>价格走势 <span class="tag">前复权 · 元</span></h2>',
    seg(
      [
        [0, "收盘趋势"],
        [1, "日 K 线"],
      ],
      mode,
      "mode=@;render()",
    ),
  )}<div class="chart hero" id="trend"></div></section>
<section class="watch">${row("<h2>股票池</h2>", "<small>日涨跌幅</small>")}
<div class="watch-list">${w
    .map((k) => {
      let a = D.watch[k],
        x = a.length > 1 ? 100 * (last(a) / a.at(-2) - 1) : 0;
      return btn(
        `<span><b>${D.names[k]}</b><small>${k.toUpperCase()}</small></span>${spark(a, x > 0 ? "#ec5c73" : "#0ca989")}<span>${f(last(a))}<small class="${tone(x)}">${pct(x)}</small></span>`,
        `load('${k}')`,
        "stock " + (k === code ? "active" : ""),
      );
    })
    .join("")}</div></section></div>
<div class="duo">${panel("成交量 · 万手", "vol")}${panel("日涨跌分布", "pie")}</div>`;
}

// 绘制价格趋势折线图或日 K 线，并叠加 MA5/MA20 与时间轴缩放
function trend(showK = mode) {
  // ECharts K 线数据顺序固定为 [开盘, 收盘, 最低, 最高]
  let candle = {
    type: "candlestick",
    name: "日 K 线",
    data: R.map((r) => [r[1], r[2], r[4], r[3]]),
    itemStyle: {
      color: "#ed516a",
      color0: "#04a782",
      borderColor: "#ed516a",
      borderColor0: "#04a782",
    },
  };
  plot(
    "trend",
    [
      showK
        ? candle
        : line("收盘价", C, {
            areaStyle: { color: fill(palette[0]) },
            markPoint: {
              symbol: "circle",
              symbolSize: 9,
              data: [{ coord: [C.length - 1, last(C)] }],
              label: { show: false },
              itemStyle: { borderColor: "white", borderWidth: 2 },
            },
          }),
      line("MA5", ma(5), { lineStyle: { width: 1.4 } }),
      line("MA20", ma(20), { lineStyle: { width: 1.6 } }),
    ],
    {
      grid: { left: 4, right: 12, top: 52, bottom: 44, containLabel: true },
      dataZoom: [
        { type: "inside", zoomOnMouseWheel: "ctrl" },
        {
          type: "slider",
          height: 21,
          bottom: 0,
          borderColor: "transparent",
          fillerColor: "#6954ef14",
          brushSelect: false,
        },
      ],
      xAxis: {
        ...axis,
        type: "category",
        data: T,
        boundaryGap: !!showK,
        splitLine: { show: false },
        axisLabel: {
          ...axis.axisLabel,
          formatter: (s) => s.slice(2).replaceAll("-", "/"),
        },
      },
    },
  );
}

// 绘制上涨、下跌、平盘交易日占比环形图
function pie() {
  let up = Y.filter((x) => x > 0).length,
    down = Y.filter((x) => x < 0).length;
  plot(
    "pie",
    [
      {
        type: "pie",
        radius: ["51%", "75%"],
        center: ["50%", "55%"],
        itemStyle: { borderRadius: 5, borderWidth: 3, borderColor: "#fff" },
        data: ["上涨", "下跌", "平盘"].map((name, i) => ({
          name,
          value: [up, down, Y.length - up - down][i],
        })),
        label: { formatter: "{b} {c}天" },
      },
    ],
    {
      xAxis: null,
      yAxis: null,
      color: ["#ed516a", "#04a782", "#a8afc5"],
      tooltip: { trigger: "item" },
      title: {
        text: f((up / Y.length) * 100, 1) + "%",
        subtext: "上涨占比",
        left: "center",
        top: "45%",
        textStyle: { fontSize: 23 },
      },
    },
  );
}

// 按页面渲染量价分析（K线/柱状/散点/箱线）与风险分析（回撤/环形/直方/热力）
function details(s) {
  if (page === 1) {
    trend(true);
    plot("vol", [bar("成交量", V)]);
    scatter(
      "scatter",
      [
        {
          name: "量价关系",
          type: "scatter",
          symbolSize: 8,
          data: Y.map((y, i) => [V[i + 1], +f(y)]),
        },
      ],
      "成交量（万手）",
      "涨跌幅 %",
      (p) => `成交量 ${f(p.data[0])} 万手<br>日涨跌 ${pct(p.data[1])}`,
    );
    // 按自然月分组计算五数概括（最小值、四分位点、最大值）
    let months = {};
    Y.forEach((y, i) => {
      let m = T[i + 1].slice(0, 7);
      months[m] ??= [];
      months[m].push(+f(y));
    });
    let vals = Object.values(months).map((a) => {
      a.sort((x, y) => x - y);
      return [0, 0.25, 0.5, 0.75, 1].map(
        (q) => a[Math.round((a.length - 1) * q)],
      );
    });
    plot(
      "box",
      [{ type: "boxplot", name: "月内日收益率 %", data: vals }],
      {},
      Object.keys(months),
    );
  } else {
    plot("dd", [
      line("回撤 %", s.dd, { areaStyle: { color: fill("#6954ef") } }),
    ]);
    pie();
    // 使用明确的半开区间标签，避免单数字刻度引起“0 居中”的误解
    let bins = Array(11).fill(0);
    Y.forEach((y) => bins[Math.min(10, Math.max(0, Math.floor(y) + 5))]++);
    plot(
      "hist",
      [{ ...bar("交易日数", bins), barCategoryGap: "3%" }],
      {
        xAxis: {
          ...axis,
          type: "category",
          splitLine: { show: false },
          axisLabel: { color: "#8790a7", fontSize: 10, interval: 0, rotate: 24 },
          data: [
            "<-4",
            "[-4,-3)",
            "[-3,-2)",
            "[-2,-1)",
            "[-1,0)",
            "[0,1)",
            "[1,2)",
            "[2,3)",
            "[3,4)",
            "[4,5)",
            "≥5",
          ],
        },
        grid: { left: 6, right: 14, top: 42, bottom: 26, containLabel: true },
      },
    );
    // 按 ISO 周次（x）与周一至周五（y）构造日收益热力图矩阵
    let weeks = [
      ...new Set(
        T.slice(1).map((d) => Math.floor((Date.parse(d) / 86400000 + 3) / 7)),
      ),
    ];
    let cells = Y.map((y, i) => {
      let d = Date.parse(T[i + 1]) / 86400000 + 3;
      return [weeks.indexOf(Math.floor(d / 7)), 4 - (d % 7), +f(y), T[i + 1]];
    });
    plot(
      "heat",
      [
        {
          type: "heatmap",
          data: cells,
          itemStyle: { borderColor: "white", borderWidth: 1 },
        },
      ],
      {
        tooltip: {
          trigger: "item",
          formatter: (p) => p.data[3] + "　" + pct(p.data[2]),
        },
        grid: { top: 15, left: 40, right: 12, bottom: 69 },
        xAxis: { type: "category", data: weeks, show: false },
        yAxis: {
          type: "category",
          data: ["周五", "周四", "周三", "周二", "周一"],
          axisTick: { show: false },
          axisLine: { show: false },
        },
        visualMap: {
          dimension: 2,
          min: -4,
          max: 4,
          orient: "horizontal",
          left: "center",
          bottom: 0,
          inRange: { color: ["#09aa89", "#f4f5fc", "#ef506d"] },
          text: ["+4%", "−4%"],
        },
      },
    );
  }
}

// 通用数据表格生成器
const table = (cols, rows) =>
  `<div class="table"><table><thead><tr>${cols.map((x) => "<th>" + x + "</th>").join("")}</tr></thead><tbody>${rows.map((r) => "<tr>" + r.map((x) => "<td>" + x + "</td>").join("") + "</tr>").join("")}</tbody></table></div>`;
const headers = {
  price: ["交易日", "开盘", "收盘", "最高", "最低", "成交量（手）"],
  finance: [
    "报告期",
    "营业收入（亿元）",
    "归母净利润（亿元）",
    "加权 ROE（%）",
  ],
};
const list = (k) => {
  const rows = D[k]?.rows || [];
  if (!rows.length) return "<p>暂无该类型记录，可在上方采集更新。</p>";
  return table(
    headers[k],
    rows
      .slice()
      .reverse()
      .map((r) => [r[0], ...r.slice(1).map((x) => f(x))]),
  );
};

// 构造财报研究页：三大核心指标（含同报告期同比增速）、营收/ROE 图、同比雷达画像与历史表
function finance() {
  let a = D.finance?.rows || [];
  if (!a.length) {
    return note("暂无财报快照", "该股票当前未收录财务指标，可前往数据中心重试采集。");
  }
  let b = last(a),
    revDesc =
      D.finance.rev_yoy != null
        ? `${b[0]} · 同比 <b class="${tone(D.finance.rev_yoy)}">${pct(D.finance.rev_yoy)}</b>`
        : b[0],
    profDesc =
      D.finance.prof_yoy != null
        ? `${b[0]} · 同比 <b class="${tone(D.finance.prof_yoy)}">${pct(D.finance.prof_yoy)}</b>`
        : b[0];
  return `<div class="grid three">${metric(
    "营业收入（亿元）",
    f(b[1]),
    revDesc,
    0,
    a.map((r) => r[1]),
  )}${metric(
    "归母净利润（亿元）",
    f(b[2]),
    profDesc,
    1,
    a.map((r) => r[2]),
  )}${metric(
    "加权净资产收益率",
    f(b[3]) + "%",
    b[0] + " · 同报告期对比",
    2,
    a.map((r) => r[3]),
  )}</div>
<div class="duo">${panel("营收与利润 · 亿元", "income")}${panel("加权 ROE · %", "roe")}</div>
<div class="fin-lower">${panel("多维综合画像（对比股票池）", "radar")}<section><h2>历史财报</h2><p>东方财富 · 年初至报告期末累计值，跨年同比仅比较相同季度。</p>${list("finance")}</section></div>`;
}

// 渲染五维综合画像雷达图（全部为比率/增速指标，缺失维度由后端自动跳过）
function renderRadar() {
  if (!D.radar || !$("#radar")) return;
  const r = D.radar;
  plot(
    "radar",
    [
      {
        type: "radar",
        symbolSize: 6,
        data: [
          {
            value: r.score_stock,
            name: D.names[code],
            areaStyle: { color: "#6954ef2b" },
            lineStyle: { width: 2.2, color: palette[0] },
            itemStyle: { color: palette[0] },
          },
          {
            value: r.score_avg,
            name: `有效样本均值（${r.count}只）`,
            areaStyle: { color: "#20afae1a" },
            lineStyle: { width: 1.8, type: "dashed", color: palette[1] },
            itemStyle: { color: palette[1] },
          },
        ],
      },
    ],
    {
      xAxis: null,
      yAxis: null,
      tooltip: {
        trigger: "item",
        confine: true,
        formatter: (p) => {
          const raw = p.dataIndex === 0 ? r.raw_stock : r.raw_avg;
          return (
            `<b>${p.name}</b><br>` +
            r.labels
              .map((lbl, idx) => `${lbl}：${f(raw[idx])}%（分值 ${p.value[idx]}）`)
              .join("<br>")
          );
        },
      },
      legend: { left: 0, bottom: 0, icon: "circle", itemWidth: 9, itemHeight: 9 },
      radar: {
        radius: "58%",
        center: ["50%", "46%"],
        splitNumber: 4,
        axisName: { color: "#555d78", fontSize: 12 },
        indicator: r.labels.map((name) => ({ name, max: 100 })),
        splitArea: { areaStyle: { color: ["#f7f8fd", "#ffffff"] } },
        splitLine: { lineStyle: { color: "#e5e8f2" } },
      },
    },
  );
}

// 切换多股对比芯片（限制 2 至 5 只股票）
function toggleCompare(k) {
  if (cmpCodes.includes(k)) {
    if (cmpCodes.length <= 2) {
      message("至少保留 2 只股票进行对比");
      return;
    }
    cmpCodes = cmpCodes.filter((x) => x !== k);
  } else {
    if (cmpCodes.length >= 5) {
      message("最多同时对比 5 只股票");
      return;
    }
    cmpCodes = [...cmpCodes, k];
  }
  load(code, 4);
}

// 构造多股票同屏对比页：股票芯片、归一化净值、风险收益散点、相关系数热力图与横向指标表
function compareView() {
  const chipHtml = `<section><div class="row"><h2>选择对比股票（2–5 只）</h2><small>按共同交易日对齐起点 = 100</small></div><div class="chips">${Object.keys(
    D.watch,
  )
    .map((k) =>
      btn(
        D.names[k],
        `toggleCompare('${k}')`,
        "chip " + (cmpCodes.includes(k) ? "active" : ""),
      ),
    )
    .join("")}</div></section>`;
  if (!CMP) return chipHtml + "<p style='margin-top:14px'>正在读取多股行情并对齐交易日…</p>";
  const bestRet = [...CMP.items].sort((a, b) => b.ret - a.ret)[0];
  const bestDd = [...CMP.items].sort((a, b) => b.draw - a.draw)[0];
  const corrDesc =
    CMP.avg_corr < 0.35
      ? "整体相关性较低，组合具备较明显分散化潜力。"
      : CMP.avg_corr < 0.65
        ? "相关性中等，跨行业配置可适度平抑波动。"
        : "相关性偏高，同涨同跌特征较明显。";
  return `${chipHtml}
<div class="duo">${panel("归一化累计净值（起点 = 100）", "cmpNav")}${panel("风险—收益定位", "cmpRisk")}</div>
<div class="stack"><section class="note"><h2>${icon(7)}对比解读</h2><p class="compact">共同样本 ${CMP.days} 个交易日（${CMP.dates[0]} 至 ${last(CMP.dates)}）：收益领先为 <b>${bestRet.name}</b>（${pct(bestRet.ret)}），回撤控制最佳为 <b>${bestDd.name}</b>（${f(bestDd.draw)}%）。平均两两日收益相关系数为 <b>${f(CMP.avg_corr, 3)}</b>，${corrDesc}</p></section>
<div class="cmp-lower">${panel("日收益相关系数热力图", "cmpCorr")}<section><h2>横向核心指标对照（夏普按无风险利率 0% 简化）</h2>${table(
    ["股票", "最新收盘", "区间收益", "年化收益", "最大回撤", "年化波动", "夏普比率", "上涨占比"],
    CMP.items.map((x) => [
      `${x.name} <small style="display:inline">${x.code.slice(2)}</small>`,
      f(x.latest),
      `<b class="${tone(x.ret)}">${pct(x.ret)}</b>`,
      pct(x.ann_ret),
      f(x.draw) + "%",
      f(x.vol) + "%",
      f(x.sharpe),
      f(x.win_rate, 1) + "%",
    ]),
  )}</section></div></div>`;
}

// 渲染多股对比页的净值曲线、风险—收益散点图与日收益相关系数热力图
function renderCompareCharts() {
  if (!CMP || !$("#cmpNav")) return;
  plot(
    "cmpNav",
    CMP.items.map((x) => line(x.name, x.nav)),
    {},
    CMP.dates,
  );
  scatter(
    "cmpRisk",
    [
      {
        name: "风险收益位置",
        type: "scatter",
        symbolSize: 16,
        label: {
          show: true,
          position: "top",
          formatter: (p) => p.data.value[2],
          color: "#30364e",
          fontSize: 12,
        },
        data: CMP.items.map((x, idx) => ({
          value: [x.vol, x.ret, x.name],
          itemStyle: { color: palette[idx % palette.length] },
        })),
      },
    ],
    "年化波动率 %",
    "区间收益率 %",
    (p) =>
      `<b>${p.data.value[2]}</b><br>年化波动 ${f(p.data.value[0])}%<br>区间收益 ${pct(p.data.value[1])}`,
  );
  // 将相关系数矩阵转为 ECharts heatmap 所需的 [列, 行, 相关系数] 三元组
  const labels = CMP.items.map((x) => x.name);
  const cells = [];
  CMP.corr.forEach((rowArr, i) => {
    rowArr.forEach((val, j) => {
      cells.push([j, i, +f(val, 3)]);
    });
  });
  plot(
    "cmpCorr",
    [
      {
        type: "heatmap",
        data: cells,
        label: {
          show: true,
          formatter: (p) => f(p.data[2], 2),
          color: "#191e36",
          fontSize: 12,
        },
        itemStyle: { borderColor: "#fff", borderWidth: 2, borderRadius: 4 },
      },
    ],
    {
      legend: { show: false },
      grid: { left: 68, right: 18, top: 14, bottom: 48 },
      tooltip: {
        trigger: "item",
        confine: true,
        formatter: (p) =>
          `${labels[p.data[1]]} × ${labels[p.data[0]]}<br>相关系数 r = <b>${f(p.data[2], 3)}</b>`,
      },
      xAxis: {
        type: "category",
        data: labels,
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: { color: "#626a84", fontSize: 11, interval: 0 },
      },
      yAxis: {
        type: "category",
        data: labels,
        inverse: true,
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: { color: "#626a84", fontSize: 11 },
      },
      visualMap: {
        min: -1,
        max: 1,
        orient: "horizontal",
        left: "center",
        bottom: 0,
        itemWidth: 12,
        itemHeight: 110,
        inRange: { color: ["#20afae", "#f3f4fb", "#7a5af8"] },
        text: ["+1", "−1"],
      },
    },
    labels,
  );
}

// 更新双均线回测参数并防止短期周期 >= 长期周期
function setBtParam(key, val) {
  const v = Number(val);
  if (key === "short") btShort = v;
  if (key === "long") btLong = v;
  if (key === "fee") btFee = v;
  if (key === "days") btDays = v;
  if (btShort >= btLong) {
    message("短期均线须小于长期均线，已自动调整参数");
    if (key === "short") btLong = [10, 20, 30, 60].find((x) => x > btShort) || 60;
    else btShort = [3, 5, 10, 15].filter((x) => x < btLong).at(-1) || 3;
  }
  load(code, 5);
}

// 构造双均线量化策略回测页：绩效卡片、净值对比、买卖点信号与交易明细
function backtestView() {
  if (!BT) return "<p>正在从 MySQL 读取行情并执行回测…</p>";
  const tradeRows = BT.trades.length
    ? BT.trades
        .slice()
        .reverse()
        .map((tr) => [
          tr.buy_date,
          f(tr.buy_price),
          tr.sell_date,
          f(tr.sell_price),
          `<b class="${tone(tr.pnl)}">${pct(tr.pnl)}</b>`,
          tr.status,
        ])
    : [["—", "—", "—", "—", "—", "区间内无成交信号"]];
  // 胜率仅统计已平仓交易，期末未平仓头寸单独展示浮盈亏
  const winDesc = BT.closed_count
    ? `胜率 ${f(BT.win_rate, 1)}%` +
      (BT.open_pnl != null
        ? ` · 浮盈亏 <b class="${tone(BT.open_pnl)}">${pct(BT.open_pnl)}</b>`
        : ` · 单边费率 ${f(BT.fee * 100, 2)}%`)
    : BT.open_pnl != null
      ? `暂无已平仓 · 浮盈亏 <b class="${tone(BT.open_pnl)}">${pct(BT.open_pnl)}</b>`
      : "区间内无已平仓交易";
  return `<div class="grid">${metric(
    "策略累计收益",
    `<span class="${tone(BT.strat_ret)}">${pct(BT.strat_ret)}</span>`,
    `买入持有 ${pct(BT.bh_ret)}（超额 ${pct(BT.excess_ret)}）`,
    0,
    [],
    6,
  )}${metric(
    "策略最大回撤",
    f(BT.strat_dd) + "%",
    `买入持有 ${f(BT.bh_dd)}%`,
    2,
    [],
    8,
  )}${metric(
    "年化夏普比率",
    f(BT.sharpe),
    `基准 ${f(BT.bh_sharpe)} · 持仓 ${f(BT.holding_ratio, 1)}%`,
    1,
    [],
    7,
  )}${metric(
    "已平仓交易与胜率",
    `${BT.closed_count} 笔`,
    winDesc,
    3,
    [],
    1,
  )}</div>
<div class="duo">${panel("策略净值 vs 买入持有（起点 = 100）", "btEq")}${panel(`收盘价与 MA${BT.short}/MA${BT.long} 买卖点`, "btSig")}</div>
<div class="stack"><section class="note"><h2>${icon(7)}回测执行规则（严格防未来函数）</h2><p class="compact">回测区间 ${BT.dates[0]} 至 ${last(BT.dates)}（共 ${BT.dates.length} 个交易日）。第 t 日仅依据<b>第 t−1 日收盘后</b>的 MA${BT.short} / MA${BT.long} 状态决定是否持有，并按<b>第 t 日开盘价</b>成交、扣除单边 ${f(BT.fee * 100, 2)}% 手续费；胜率仅统计已平仓交易，期末持仓按末日收盘价计入净值与浮盈亏。注：采用简化交易成本模型，买入持有基准未扣费，未模拟滑点、印花税及涨跌停限制。</p></section>
<section><h2>交易明细</h2>${table(
    ["开仓日期", "买入价", "平仓/估值日期", "卖出/收盘价", "单笔收益", "状态"],
    tradeRows,
  )}</section></div>`;
}

// 渲染回测净值对比图与带买卖标记的双均线价格图
function renderBacktestCharts() {
  if (!BT || !$("#btEq")) return;
  plot(
    "btEq",
    [
      line("双均线策略", BT.equity, { areaStyle: { color: fill(palette[0]) } }),
      line("买入持有基准", BT.benchmark, { lineStyle: { width: 2, type: "dashed" } }),
    ],
    {},
    BT.dates,
  );
  // 用红/绿三角形 markPoint 在价格曲线上标注真实开盘成交买卖点
  const buyPts = BT.buys.map(([idx, price, dt]) => ({
    name: "买入",
    coord: [idx, price],
    value: "买",
    symbol: "triangle",
    symbolSize: 12,
    itemStyle: { color: "#ed516a" },
    label: { show: false },
    tooltip: { formatter: () => `买入 ${dt}<br>开盘价 ${f(price)}` },
  }));
  const sellPts = BT.sells.map(([idx, price, dt]) => ({
    name: "卖出",
    coord: [idx, price],
    value: "卖",
    symbol: "triangle",
    symbolRotate: 180,
    symbolSize: 12,
    itemStyle: { color: "#04a782" },
    label: { show: false },
    tooltip: { formatter: () => `卖出 ${dt}<br>开盘价 ${f(price)}` },
  }));
  plot(
    "btSig",
    [
      line("收盘价", BT.closes, {
        lineStyle: { width: 1.8, color: "#7f88a8" },
        markPoint: { data: [...buyPts, ...sellPts] },
      }),
      line("MA" + BT.short, BT.ma_short, { lineStyle: { width: 1.6, color: palette[0] } }),
      line("MA" + BT.long, BT.ma_long, { lineStyle: { width: 1.6, color: palette[2] } }),
    ],
    {
      tooltip: { trigger: "axis", confine: true },
    },
    BT.dates,
  );
}

// 构造模型实验页：三类模型卡片、预测对比、波动状态聚类与基准对照表
function models() {
  if (!M) return "<p>正在从 MySQL 读取样本并训练…</p>";
  const summaryText = (M.cluster_summary || [])
    .map((c) => `${group(c.level)} ${c.count} 日（均值 ${f(c.mean_risk)}%）`)
    .join(" · ");
  return `<div class="grid three">${metric("逻辑回归 · 次日上涨概率", f(M.prob) + "%", "测试准确率 " + f(M.accuracy) + "%", 0, [], 6)}${metric("岭回归 · 次日收益预测", pct(M.change), "平均绝对误差 " + f(M.mae) + " 个百分点", 1, [], 7)}${metric("K-Means · 当前状态", group(M.group), "基于波动率与振幅聚类", 2, [], 4)}</div>
<div class="duo">${panel("测试集 · 日收益率 %", "pred")}${panel("市场波动状态聚类", "cluster")}</div>
<div class="stack">${note("样本外检验", `按时间划分，训练 ${M.train} 条，测试 ${M.test} 条（${M.dates[0]} 至 ${last(M.dates)}）。方向准确率${M.accuracy > M.majority ? "超过" : "未超过"}多数类基准，收益预测误差${M.mae < M.baseline ? "低于" : "不低于"}零收益基准。${summaryText ? "聚类分布：" + summaryText + "。" : ""}`)}
<section><h2>基准对照</h2>${table(
    ["任务", "模型", "简单基准", "评价指标"],
    [
      [
        "涨跌分类",
        f(M.accuracy) + "%",
        f(M.majority) + "%（训练集多数方向）",
        "准确率 ↑",
      ],
      ["收益回归", f(M.mae), f(M.baseline) + "（预测为零）", "MAE · 百分点 ↓"],
    ],
  )}<p>分类与回归输入为当日涨跌、5 日动量、10 日波动、相对成交量和振幅；K-Means 仅对 10 日波动率与当日振幅聚类，使簇标签严格对应波动高低。</p></section></div>`;
}

// 构造数据中心页：预设批量采集、自定义 A 股代码采集、登录状态与 MySQL 查询表
function dataCenter() {
  const authBanner = !D.writable
    ? `<section class="note"><div class="row"><div><h2>${icon(2)}当前为游客浏览模式</h2><p class="compact">登录后即可在线刷新行情、财报或采集任意 A 股代码写入 MySQL。</p></div><button class="primary" onclick="openLogin()">立即登录</button></div></section>`
    : currentUser
      ? note("已登录研究员账号", `当前账号 <b>${currentUser}</b> 已解锁在线采集与 MySQL 写入权限。`)
      : "";
  return `${authBanner}<div class="duo">${["price", "finance"]
    .map(
      (k, i) =>
        `<section><h2>${icon(i + 1)}${i ? "东方财富 · 财务指标" : "腾讯财经 · 前复权日线"}</h2><p>上次采集 ${D[k].fetched || "暂无"}　原始 ${D[k].total} 条 → 保留 ${D[k].rows.length} 条</p><div class="stack"><select id="${k}N">${(i ? [12, 8, 4] : [640, 480, 250]).map((n) => `<option value="${n}">最多 ${n} ${i ? "个报告期" : "个交易日"}</option>`).join("")}</select><button class="primary" onclick="refreshData('${k}',this)">采集并更新 MySQL</button></div></section>`,
    )
    .join("")}</div>
<div class="stack"><section class="custom-box"><div><h2>${icon(5)}自定义 A 股代码采集</h2><p>输入任意合法沪深 6 位代码（如 600000、sh600000、000001），自动校验格式并同步抓取日线行情与财务指标入库。</p></div><div class="inline-form"><input id="customCode" maxlength="8" placeholder="例如 600000 或 sz000001" /><button class="primary" onclick="fetchCustom(this)">采集新股入库</button></div></section>
<section>${row(
    "<h2>MySQL 查询结果</h2>",
    seg(
      [
        ["price", "行情数据"],
        ["finance", "财务数据"],
      ],
      kind,
      "kind='@';render()",
    ),
  )}${list(kind)}</section></div>`;
}

// 生成写操作通用请求头（防跨站误触标识）
function fetchHeaders() {
  return { "Content-Type": "application/json", "X-Prism": "fetch" };
}

// 登录态弹窗与提交/退出逻辑
let pendingAfterLogin = null;
function openLogin(hint = "", cb = null) {
  pendingAfterLogin = cb;
  $("#loginHint").textContent =
    hint || "登录研究员账号后即可在线采集任意 A 股数据并写入 MySQL。";
  $("#loginPass").value = "";
  $("#loginDialog").showModal();
  setTimeout(() => $("#loginPass").focus(), 40);
}
async function submitLogin() {
  const username = $("#loginUser").value.trim();
  const password = $("#loginPass").value;
  if (!username || !password) {
    message("请输入账号和密码");
    return;
  }
  const btnEl = $("#loginSubmitBtn");
  btnEl.disabled = true;
  btnEl.textContent = "登录中…";
  try {
    const res = await get("login", {
      method: "POST",
      headers: fetchHeaders(),
      body: JSON.stringify({ username, password }),
    });
    currentUser = res.user;
    if (D) D.writable = true;
    $("#loginDialog").close();
    message(`欢迎回来，${res.user}`);
    renderAuth();
    const cb = pendingAfterLogin;
    pendingAfterLogin = null;
    if (cb) {
      cb();
    } else {
      await load(code, page);
    }
  } catch (e) {
    message(e.message);
  } finally {
    btnEl.disabled = false;
    btnEl.textContent = "立即登录";
  }
}
async function logout() {
  try {
    await get("logout", { method: "POST", headers: fetchHeaders() });
    currentUser = null;
    message("已退出登录");
    await load(code, page);
  } catch (e) {
    message(e.message);
  }
}
$("#loginSubmitBtn").onclick = submitLogin;
$("#loginPass").addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    submitLogin();
  }
});

// 打开“采集新股票”弹窗（若线上未登录，先引导登录再自动衔接打开采集弹窗）
function openCollect() {
  if (D && !D.writable) {
    openLogin("登录后即可在线采集任意 A 股并写入 MySQL。", () => openCollect());
    return;
  }
  const dlg = $("#collectDialog");
  dlg.showModal();
  setTimeout(() => $("#quickCode").focus(), 40);
}
function fillQuickCode(val) {
  $("#quickCode").value = val;
  $("#quickCode").focus();
}
function onStockSelect(el) {
  if (el.value === "__collect__") {
    el.value = code;
    openCollect();
    return;
  }
  load(el.value);
}
$("#collectSubmitBtn").onclick = () =>
  fetchCustom($("#collectSubmitBtn"), "quickCode", page === 4 ? 0 : page);
$("#quickCode").addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    $("#collectSubmitBtn").click();
  }
});

// 采集当前选中股票的单个批次（行情或财报）并刷新页面
async function refreshData(k, el) {
  if (D && !D.writable) {
    openLogin("请先登录后再刷新数据库。", () => refreshData(k, el));
    return;
  }
  let selected = code,
    n = +$("#" + k + "N").value;
  el.disabled = true;
  el.textContent = "采集中…";
  try {
    let x = await get("update", {
      method: "POST",
      headers: fetchHeaders(),
      body: JSON.stringify({ code, kind: k, n }),
    });
    message(D.names[selected] + " · 已入库 " + x.count + " 条");
    if (selected === code) {
      kind = k;
      await load(code);
    }
  } catch (e) {
    if (e.message && e.message.includes("登录")) openLogin(e.message, () => refreshData(k, el));
    else message(e.message);
  } finally {
    el.disabled = false;
    el.textContent = "采集并更新 MySQL";
  }
}

// 校验并采集用户输入的自定义 A 股代码（支持弹窗与数据中心共用）
async function fetchCustom(el, inputId = "customCode", stayPage = 7) {
  const input = $("#" + inputId);
  const raw = (input ? input.value : "").trim();
  if (!raw) {
    message("请输入 6 位 A 股代码，例如 600000");
    return;
  }
  if (D && !D.writable) {
    openLogin("请先登录后再执行在线采集。", () => fetchCustom(el, inputId, stayPage));
    return;
  }
  const origLabel = el.textContent;
  el.disabled = true;
  el.textContent = "采集中…";
  try {
    const x = await get("update", {
      method: "POST",
      headers: fetchHeaders(),
      body: JSON.stringify({ code: raw, kind: "both" }),
    });
    if (input) input.value = "";
    if ($("#collectDialog").open) $("#collectDialog").close();
    message(
      `${x.name}（${x.code.toUpperCase()}）· 已入库 ${x.count} 条` +
        (x.warning ? "（" + x.warning + "）" : ""),
    );
    kind = "price";
    await load(x.code, stayPage);
  } catch (e) {
    if (e.message && e.message.includes("登录")) {
      if ($("#collectDialog").open) $("#collectDialog").close();
      openLogin(e.message, () => fetchCustom(el, inputId, stayPage));
    } else {
      message(e.message);
    }
  } finally {
    el.disabled = false;
    el.textContent = origLabel;
  }
}

// 异步拉取股票、对比、回测或模型数据，用 ticket 防止快速切换时旧响应覆盖新结果
async function load(k = code, p = page) {
  let t = ++ticket;
  try {
    const d = await get("data?code=" + k);
    let m = null,
      cmp = null,
      bt = null;
    if (p === 4) {
      // 确保对比列表中的股票仍存在于当前数据库
      cmpCodes = cmpCodes.filter((c) => c in d.watch);
      if (cmpCodes.length < 2) {
        cmpCodes = Object.keys(d.watch).slice(0, 3);
      }
      cmp = await get(`compare?codes=${cmpCodes.join(",")}&days=${days}`);
    } else if (p === 5) {
      bt = await get(
        `backtest?code=${k}&days=${btDays}&short=${btShort}&long=${btLong}&fee=${btFee}`,
      );
    } else if (p === 6) {
      m = await get(`model?code=${k}&n=${modelN}`);
    }
    if (t !== ticket) return;
    D = d;
    currentUser = d.user || null;
    authRequired = !!d.auth_required;
    code = k;
    page = p;
    M = m;
    CMP = cmp;
    BT = bt;
    renderAuth();
    render();
    window.scrollTo(0, 0);
  } catch (e) {
    message(e.message);
    console.error(e);
  }
}

// 销毁旧 ECharts 实例并根据当前页码重绘视图
function render() {
  charts.forEach((x) => x.dispose());
  charts = [];
  $("nav").innerHTML = names
    .map(
      (s, i) =>
        (i === 0
          ? "<small>市场研究</small>"
          : i === 5
            ? "<small>研究工具</small>"
            : "") +
        btn(icon(navIcons[i]) + s, "load(code," + i + ")", page === i ? "active" : ""),
    )
    .join("");
  $("#crumb").innerHTML = "研究工作台　 /　 <b>" + names[page] + "</b>";
  let s = stats(),
    a = D.finance?.rows || [];
  let titleText =
    page === 4
      ? `<h1>多股对比</h1><span class="tag">${cmpCodes.length} 只标的</span>`
      : `<h1>${D.names[code]}</h1><span class="tag">${code.slice(2)}.${code.slice(0, 2).toUpperCase()}</span>`;
  let subText =
    page === 3
      ? a.length
        ? "财报截至 " + last(a)[0] + "　·　东方财富"
        : "暂无财报快照"
      : page === 4
        ? (CMP ? CMP.dates[0] + " 至 " + last(CMP.dates) : "交易日对齐") + "　·　收益率与相关性"
        : page === 5
          ? "T+1 开盘价执行　·　双均线趋势回测"
          : page === 7
            ? "数据采集与查询　·　" + code.toUpperCase()
            : (page === 6 ? "行情截至 " : T[0] + "  至  ") +
              last(T) +
              "　·　" +
              (page === 6 ? "下一交易日预测" : "日线行情");
  let title = `<div><div class="flex">${titleText}</div><p>${subText}</p></div>`;
  let periods =
    page < 3 || page === 4
      ? seg(
          [
            [20, "近1月"],
            [60, "近3月"],
            [120, "近半年"],
            [240, "近1年"],
            [640, "全部"],
          ],
          days,
          page === 4 ? "days=@;load(code,4)" : "days=@;render()",
        )
      : page === 5
        ? `<div class="flex">
            <select class="ctrl-select" aria-label="短期均线" onchange="setBtParam('short',this.value)">${[3, 5, 10, 15, 20].map((v) => `<option value="${v}" ${v === btShort ? "selected" : ""}>短 MA${v}</option>`).join("")}</select>
            <select class="ctrl-select" aria-label="长期均线" onchange="setBtParam('long',this.value)">${[10, 20, 30, 60].map((v) => `<option value="${v}" ${v === btLong ? "selected" : ""}>长 MA${v}</option>`).join("")}</select>
            <select class="ctrl-select" aria-label="单边费率" onchange="setBtParam('fee',this.value)">${[[0, "0%"], [0.0005, "0.05%"], [0.001, "0.1%"], [0.002, "0.2%"]].map(([v, lbl]) => `<option value="${v}" ${v === btFee ? "selected" : ""}>费率 ${lbl}</option>`).join("")}</select>
          </div>` +
          seg(
            [
              [120, "120 日"],
              [240, "240 日"],
              [640, "全部"],
            ],
            btDays,
            "setBtParam('days',@)",
          )
        : page === 6
          ? seg(
              [
                [120, "120 日"],
                [240, "240 日"],
                [640, "全部样本"],
              ],
              modelN,
              "modelN=@;load()",
            )
          : "";
  let select =
    page === 4
      ? ""
      : `<select id="stockSelect" aria-label="选择股票" onchange="onStockSelect(this)">${Object.keys(
          D.watch,
        )
          .map(
            (k) =>
              `<option value="${k}" ${code === k ? "selected" : ""}>${D.names[k]} · ${k.slice(2)}</option>`,
          )
          .join("")}<option value="__collect__">＋ 采集其他 A 股代码…</option></select>`;
  let addBtn = `<button id="addStockBtn" class="add-stock-btn" onclick="openCollect()">＋ 采集新股</button>`;
  let content =
    page === 0
      ? overview(s)
      : page === 1
        ? `<div class="duo">${panel("日 K 线与均线", "trend")}${panel("成交量 · 万手", "vol")}${panel("成交量与日收益", "scatter")}${panel("月度箱线图", "box")}</div>`
        : page === 2
          ? `<div class="duo">${panel("历史回撤", "dd")}${panel("日涨跌分布", "pie")}${panel("日收益直方图 · %", "hist")}${panel("交易日热力图", "heat")}</div>`
          : page === 3
            ? finance()
            : page === 4
              ? compareView()
              : page === 5
                ? backtestView()
                : page === 6
                  ? models()
                  : dataCenter();
  $("main").className =
    [
      "overview-page",
      "",
      "",
      "fin-page",
      "compare-page",
      "bt-page",
      "model-page",
      "",
    ][page] || "";
  $("main").innerHTML =
    row(title, '<div class="flex stock-tools">' + periods + select + addBtn + "</div>") +
    content +
    '<p style="margin-top:12px">棱镜量化　 /　 历史样本仅用于课程研究，不构成投资建议。</p>';
  if (page === 0) {
    trend();
    plot("vol", [bar("成交量", V)]);
    pie();
  }
  if (page === 1 || page === 2) details(s);
  if (page === 3 && a.length) {
    let dates = a.map((r) => r[0].slice(0, 7));
    plot(
      "income",
      [
        bar(
          "营业收入",
          a.map((r) => r[1]),
        ),
        bar(
          "归母净利润",
          a.map((r) => r[2]),
        ),
      ],
      {},
      dates,
    );
    plot(
      "roe",
      [
        line(
          "加权净资产收益率",
          a.map((r) => r[3]),
          { areaStyle: { color: fill(palette[0]) } },
        ),
      ],
      {},
      dates,
    );
    renderRadar();
  }
  if (page === 4) renderCompareCharts();
  if (page === 5) renderBacktestCharts();
  if (page === 6 && M) {
    plot(
      "pred",
      [line("实际收益", M.actual), line("岭回归预测", M.estimated)],
      {},
      M.dates,
    );
    // 散点图两轴严格对应 K-Means 输入特征：10 日波动率与当日振幅
    scatter(
      "cluster",
      [0, 1, 2].map((i) => ({
        type: "scatter",
        name: group(i),
        symbolSize: 7,
        data: M.clusters
          .filter((r) => r[2] === i)
          .map((r) => r.slice(0, 2).map((v) => +f(v))),
      })),
      "10 日波动率 %",
      "当日振幅 %",
      (p) =>
        `${p.seriesName}<br>10 日波动率 ${f(p.data[0])}%<br>当日振幅 ${f(p.data[1])}%`,
    );
  }
}

// 打开随当前页面自适应的本地导出弹窗（CSV / JSON / PNG 均在浏览器端生成）
$("#export").onclick = () => {
  const actions = [];
  // 根据当前所在研究页面置顶对应专属 CSV 导出项
  if (page === 4 && CMP) actions.push(["cmp_csv", "多股绩效与相关性 CSV"]);
  if (page === 5 && BT) {
    actions.push(["bt_equity_csv", "回测每日净值 CSV"]);
    actions.push(["bt_trades_csv", "回测逐笔交易 CSV"]);
  }
  if (page === 6 && M) actions.push(["model_csv", "模型样本外预测明细 CSV"]);
  actions.push(["price_csv", "区间行情与指标 CSV"]);
  actions.push(["finance_csv", "财报数据 CSV"]);
  actions.push(["json", "分析结果 JSON"]);
  if (charts.length) actions.push(["png", "首张图表 PNG"]);
  $("#downloads").innerHTML =
    '<div class="stack">' +
    actions.map(([key, label]) => btn(icon(11) + label, `download('${key}')`)).join("") +
    "</div>";
  $("#exportDialog").showModal();
};

// 将指定语义的分析结果导出为 UTF-8 BOM CSV、JSON 或 2x PNG
function download(act) {
  let a = document.createElement("a"),
    s = stats();
  const csvBlob = (rows) =>
    URL.createObjectURL(
      new Blob(["\ufeff" + rows.map((r) => r.join(",")).join("\r\n")], {
        type: "text/csv",
      }),
    );
  if (act === "png") {
    a.download = `${code}_${names[page]}.png`;
    a.href = charts[0].getDataURL({ pixelRatio: 2, backgroundColor: "#fff" });
  } else if (act === "json") {
    a.download = `${code}_analysis.json`;
    a.href = URL.createObjectURL(
      new Blob(
        [
          JSON.stringify(
            {
              code,
              name: D.names[code],
              dates: T,
              metrics: s,
              finance: D.finance,
              radar: D.radar,
              compare: CMP,
              backtest: BT,
              model: M,
            },
            null,
            2,
          ),
        ],
        { type: "application/json" },
      ),
    );
  } else if (act === "cmp_csv" && CMP) {
    a.download = `compare_${CMP.days}d.csv`;
    const namesRow = CMP.items.map((x) => x.name);
    const rows = [
      ["股票代码", "股票名称", "最新收盘", "区间收益%", "年化收益%", "最大回撤%", "年化波动%", "夏普比率", "上涨占比%"],
      ...CMP.items.map((x) => [x.code, x.name, f(x.latest), f(x.ret), f(x.ann_ret), f(x.draw), f(x.vol), f(x.sharpe), f(x.win_rate, 1)]),
      [],
      ["日收益相关系数矩阵", ...namesRow],
      ...CMP.corr.map((rArr, i) => [namesRow[i], ...rArr.map((v) => f(v, 3))]),
    ];
    a.href = csvBlob(rows);
  } else if (act === "bt_equity_csv" && BT) {
    a.download = `${code}_backtest_equity_MA${BT.short}_${BT.long}.csv`;
    const rows = [
      ["交易日", "收盘价", `MA${BT.short}`, `MA${BT.long}`, "策略净值", "买入持有基准净值"],
      ...BT.dates.map((d, i) => [d, f(BT.closes[i]), f(BT.ma_short[i]), f(BT.ma_long[i]), f(BT.equity[i]), f(BT.benchmark[i])]),
    ];
    a.href = csvBlob(rows);
  } else if (act === "bt_trades_csv" && BT) {
    a.download = `${code}_backtest_trades_MA${BT.short}_${BT.long}.csv`;
    const rows = [
      ["开仓日期", "买入价", "平仓/估值日期", "卖出/收盘价", "单笔收益%", "状态"],
      ...BT.trades.map((tr) => [tr.buy_date, f(tr.buy_price), tr.sell_date, f(tr.sell_price), f(tr.pnl), tr.status]),
    ];
    a.href = csvBlob(rows);
  } else if (act === "model_csv" && M) {
    a.download = `${code}_model_predictions.csv`;
    const rows = [
      ["测试日期", "实际次日收益%", "岭回归预测%", "绝对误差(百分点)"],
      ...M.dates.map((d, i) => [d, f(M.actual[i], 4), f(M.estimated[i], 4), f(Math.abs(M.actual[i] - M.estimated[i]), 4)]),
      [],
      ["汇总指标", "模型值", "基准值", "说明"],
      ["涨跌分类准确率%", f(M.accuracy), f(M.majority), "训练集多数类基准"],
      ["收益回归MAE(百分点)", f(M.mae, 4), f(M.baseline, 4), "零收益基准"],
    ];
    a.href = csvBlob(rows);
  } else if (act === "finance_csv") {
    a.download = `${code}_finance.csv`;
    a.href = csvBlob([headers.finance, ...(D.finance?.rows || [])]);
  } else {
    a.download = `${code}_price.csv`;
    a.href = csvBlob([
      [...headers.price, "日收益率%", "回撤%"],
      ...R.map((r, j) => [...r, j ? f(Y[j - 1]) : "", f(s.dd[j])]),
    ]);
  }
  a.click();
  $("#exportDialog").close();
  if (act !== "png") setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

// 初始化连接状态并加载默认标的（贵州茅台）
updateStatus();
load();
