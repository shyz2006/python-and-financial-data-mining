"""行情和财报采集、清洗模块。

成员姓名、学号及实际分工见 TEAM.txt（提交前请在此同步补全个人信息）。
"""

import json
import re
from datetime import date
from pathlib import Path
import pandas as pd
import requests

# 项目根目录，用于定位内置快照 data/*.json
ROOT = Path(__file__).resolve().parent

# 预设 8 只代表性 A 股股票池（支持通过 normalize_code 扩展任意合法沪深代码）
NAMES = dict(
    zip(
        "sh600519 sz300750 sh601398 sz002594 sh600036 sz000858 sh601318 sz000333".split(),
        "贵州茅台 宁德时代 工商银行 比亚迪 招商银行 五粮液 中国平安 美的集团".split(),
    )
)

# 合法沪深股票代码正则：仅允许 sh/sz + 6 位数字，防止非法参数或 SSRF
CODE_RE = re.compile(r"^(sh|sz)\d{6}$")

# 通用浏览器请求头，降低云端机房 IP 访问公开接口时被拦截的概率
HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
    ),
    "Accept": "application/json, text/plain, */*",
}


def normalize_code(raw):
    """规范化并校验 A 股代码，支持纯 6 位数字或 sh/sz 前缀。"""
    text = str(raw or "").strip().lower()
    # 纯 6 位数字按沪深市场编码规则自动补全交易所前缀
    if re.fullmatch(r"\d{6}", text):
        if text[0] in ("6", "9"):
            text = "sh" + text
        elif text[0] in ("0", "2", "3"):
            text = "sz" + text
    # 最终严格校验格式，拒绝北交所/未知代码及异常注入字符
    if not CODE_RE.fullmatch(text):
        raise ValueError("请输入有效的 6 位 A 股代码，例如 600000 或 sh600000")
    return text


def collect(code, kind, limit):
    """从固定公开接口获取日线或财报数据，规范单位并剔除异常记录。"""
    code = normalize_code(code)
    stock_name = NAMES.get(code, code.upper())
    if kind == "price":
        # 腾讯财经前复权日线接口
        url = "https://web.ifzq.gtimg.cn/appstock/app/fqkline/get"
        resp = requests.get(
            url,
            params={"param": f"{code},day,,,{limit},qfq"},
            headers=HEADERS,
            timeout=12,
        )
        resp.raise_for_status()
        payload = resp.json()
        raw = (payload.get("data") or {}).get(code)
        if not isinstance(raw, dict):
            raise ValueError(f"未获取到 {code} 的日线行情数据")
        # 优先取前复权数据 qfqday；无除权记录的标的回退至 day
        rows = raw.get("qfqday") or raw.get("day") or []
        if not rows:
            raise ValueError(f"{code} 暂无可用日线记录")
        # 预设股票优先使用标准简称；自定义股票从 qt 字段提取并剔除 XD/XR/DR 临时除权前缀
        if code not in NAMES:
            qt = (raw.get("qt") or {}).get(code)
            if isinstance(qt, list) and len(qt) > 1 and str(qt[1]).strip():
                cleaned = re.sub(r"^(XD|XR|DR)\s*", "", str(qt[1]).strip(), flags=re.I)
                if cleaned:
                    stock_name = cleaned
        df = pd.DataFrame(
            [r[:6] for r in rows],
            columns=["day", "open", "close", "high", "low", "vol"],
        )
    else:
        # 东方财富主要财务指标接口（需要 Referer）
        url = "https://emweb.securities.eastmoney.com/PC_HSF10/NewFinanceAnalysis/ZYZBAjaxNew"
        resp = requests.get(
            url,
            params={"code": code.upper(), "type": 0},
            headers={**HEADERS, "Referer": "https://emweb.securities.eastmoney.com/"},
            timeout=12,
        )
        resp.raise_for_status()
        data = resp.json().get("data")
        if not isinstance(data, list) or not data:
            raise ValueError("财报接口未返回有效记录")
        rows = data[:limit]
        # 提取报告期、营业总收入、归母净利润及加权 ROE
        df = pd.DataFrame(
            [
                [
                    r["REPORT_DATE"][:10],
                    r.get("TOTALOPERATEREVE"),
                    r.get("PARENTNETPROFIT"),
                    r.get("ROEJQ"),
                ]
                for r in rows
                if r.get("REPORT_DATE")
            ],
            columns=["day", "revenue", "profit", "roe"],
        )
    # 统一日期字符串为 YYYY-MM-DD，并将所有数值列转为浮点（非法值变 NaN）
    df.day = pd.to_datetime(df.day, errors="coerce").dt.strftime("%Y-%m-%d")
    for col in df.columns[1:]:
        df[col] = pd.to_numeric(df[col], errors="coerce")
    # 去除无穷大、缺失值以及同一日期的重复记录（保留最后一条）
    df = (
        df.replace([float("inf"), -float("inf")], None)
        .dropna()
        .drop_duplicates("day", keep="last")
    )
    if kind == "price":
        # 过滤停牌零成交量、非正价格及最高/最低价与开收盘价矛盾的异常记录
        df = df[
            (df.vol > 0)
            & (df.low > 0)
            & (df.high >= df[["open", "close"]].max(axis=1))
            & (df.low <= df[["open", "close"]].min(axis=1))
        ]
    else:
        # 营收与归母净利润由元统一换算为亿元
        df[["revenue", "profit"]] /= 1e8
    # 校验清洗后剩余样本数是否满足建模或展示下限
    if len(df) < (100 if kind == "price" else 1):
        raise ValueError("有效数据不足")
    return dict(
        name=stock_name,
        source=url,
        fetched=date.today().isoformat(),
        total=len(rows),
        rows=df.sort_values("day").values.tolist(),
    )


if __name__ == "__main__":
    # 批量刷新预设股票池的本地离线快照
    for code in NAMES:
        for kind, n in [("price", 640), ("finance", 12)]:
            try:
                result = collect(code, kind, n)
                print(code, kind, result["name"], result["rows"][-1])
                (ROOT / "data" / f"{code}_{kind}.json").write_text(
                    json.dumps(result, ensure_ascii=False), encoding="utf8"
                )
            except Exception as exc:
                print(code, kind, exc)
