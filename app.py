"""棱镜量化 | Flask 接口、MySQL 存储及机器学习模型。

成员姓名、学号及实际分工见 TEAM.txt（提交前请在此同步补全个人信息）。
"""

from collections import deque
import json
import os
import secrets
import time
from functools import lru_cache
import numpy as np
import pandas as pd
import pymysql
from flask import Flask, abort, request, session
from sklearn.cluster import KMeans
from sklearn.linear_model import LogisticRegression, Ridge
from sklearn.preprocessing import StandardScaler
from threadpoolctl import threadpool_limits
from werkzeug.security import check_password_hash, generate_password_hash
from market import NAMES, ROOT, collect, normalize_code

app = Flask(__name__)
# 限制单次请求体最大 4 KB，防止恶意大包
app.config["MAX_CONTENT_LENGTH"] = 4096
# 签名 Session Cookie 安全配置（生产环境设置 COOKIE_SECURE=1 强制 HTTPS 传输）
app.secret_key = os.getenv("SECRET_KEY") or secrets.token_hex(32)
app.config["SESSION_COOKIE_HTTPONLY"] = True
app.config["SESSION_COOKIE_SAMESITE"] = "Lax"
app.config["SESSION_COOKIE_SECURE"] = os.getenv("COOKIE_SECURE") == "1"

# 登录防暴力破解：同一 IP 5 分钟内失败超过 10 次临时限流
LOGIN_FAILS = {}
LOGIN_WINDOW = 300
LOGIN_MAX_FAILS = 10


def connect():
    """从环境变量读取凭据并建立 MySQL 连接。"""
    return pymysql.connect(
        host=os.getenv("DB_HOST", "127.0.0.1"),
        port=int(os.getenv("DB_PORT", "3306")),
        user=os.getenv("DB_USER", "prism"),
        password=os.environ["DB_PASSWORD"],
        database="prism",
        connect_timeout=5,
    )


def auth_state():
    """返回当前登录状态与写入权限：本地模式免登录可写，线上模式需登录后写入。"""
    user = session.get("user")
    auth_required = os.getenv("ENABLE_FETCH") != "1"
    writable = (not auth_required) or bool(user)
    return dict(user=user, auth_required=auth_required, writable=writable)


def client_ip():
    """获取客户端 IP（兼容反向代理 X-Forwarded-For 头）。"""
    forwarded = request.headers.get("X-Forwarded-For", "").split(",")[0].strip()
    return forwarded or request.remote_addr or "unknown"


def catalog(cur):
    """合并预设股票池与数据库中已入库的自定义股票名称。"""
    names = dict(NAMES)
    cur.execute("SELECT code,meta FROM batches WHERE kind='price'")
    for code, meta_str in cur.fetchall():
        # 预设股票始终保留标准简称，防止除息日接口返回 XD 截断名称覆盖
        if code in names:
            continue
        meta = json.loads(meta_str) if meta_str else {}
        names[code] = meta.get("name") or code.upper()
    return names


def save(cur, code, kind, data):
    """在事务内整批替换某只股票对应类型的数据，避免混用复权基准。"""
    rows = data["rows"]
    # 不原地修改调用方字典，剥离明细 rows 后仅将元信息写入 batches 表
    meta = {k: v for k, v in data.items() if k != "rows"}
    cur.execute("DELETE FROM observations WHERE code=%s AND kind=%s", (code, kind))
    cur.executemany(
        "INSERT INTO observations VALUES (%s,%s,%s,%s)",
        [(code, kind, r[0], json.dumps(r[1:])) for r in rows],
    )
    cur.execute(
        "REPLACE INTO batches VALUES (%s,%s,%s)",
        (code, kind, json.dumps(meta, ensure_ascii=False)),
    )
    return len(rows)


def init():
    """建表并首次导入内置快照；对容器启动初期的短暂连接抖动做重试。"""
    last_exc = None
    for _ in range(10):
        try:
            with connect() as db:
                c = db.cursor()
                # 使用 (code, kind, dt) 联合主键避免重复日数据
                c.execute(
                    "CREATE TABLE IF NOT EXISTS observations("
                    "code CHAR(8),kind VARCHAR(10),dt DATE,metrics JSON,"
                    "PRIMARY KEY(code,kind,dt))"
                )
                # batches 表记录每次采集的数据源、抓取日期与原始条数
                c.execute(
                    "CREATE TABLE IF NOT EXISTS batches("
                    "code CHAR(8),kind VARCHAR(10),meta JSON,"
                    "PRIMARY KEY(code,kind))"
                )
                # users 表保存平台研究员账号与加盐哈希密码（严禁明文存储）
                c.execute(
                    "CREATE TABLE IF NOT EXISTS users("
                    "username VARCHAR(32) PRIMARY KEY,"
                    "password_hash VARCHAR(255) NOT NULL,"
                    "role VARCHAR(16) NOT NULL DEFAULT 'researcher',"
                    "created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)"
                )
                admin_user = os.getenv("ADMIN_USER", "admin").strip()[:32]
                admin_pwd = os.getenv("ADMIN_PASSWORD", "")
                if admin_user and admin_pwd:
                    c.execute(
                        "REPLACE INTO users(username,password_hash,role) VALUES (%s,%s,'admin')",
                        (admin_user, generate_password_hash(admin_pwd)),
                    )
                c.execute("SELECT code,kind FROM batches")
                existing = set(c.fetchall())
                for file in sorted((ROOT / "data").glob("*.json")):
                    pair = file.stem.split("_")
                    if tuple(pair) not in existing:
                        payload = json.loads(file.read_text(encoding="utf8"))
                        # 兼容旧快照缺少 name 字段的情况
                        payload.setdefault("name", NAMES.get(pair[0], pair[0].upper()))
                        save(c, *pair, payload)
                db.commit()
            return
        except pymysql.Error as exc:
            last_exc = exc
            time.sleep(1)
    raise last_exc


init()


@app.get("/")
def index():
    """返回前端交互工作台页面。"""
    return app.send_static_file("index.html")


@app.get("/api/health")
def health():
    """实时探测 MySQL 连通性并返回登录/写入状态，供前端状态灯与容器探针使用。"""
    state = auth_state()
    try:
        with connect() as db:
            with db.cursor() as c:
                c.execute("SELECT 1")
                c.fetchone()
        return dict(ok=True, db="mysql", **state)
    except Exception:
        app.logger.exception("健康检查失败")
        return dict(ok=False, db="mysql", **state), 503


@app.post("/api/login")
def login():
    """基于 MySQL users 表与密码哈希的用户登录接口（含 IP 滑窗限流）。"""
    if request.headers.get("X-Prism") != "fetch":
        return {"error": "缺少请求标识"}, 403
    ip = client_ip()
    now = time.time()
    hist = LOGIN_FAILS.setdefault(ip, deque())
    # 清理超出 5 分钟滑窗的历史失败时间戳
    while hist and now - hist[0] > LOGIN_WINDOW:
        hist.popleft()
    if len(hist) >= LOGIN_MAX_FAILS:
        return {"error": "登录尝试过于频繁，请 5 分钟后再试"}, 429
    p = request.get_json(silent=True) or {}
    username = str(p.get("username") or "").strip()
    password = str(p.get("password") or "")
    if not username or not password:
        return {"error": "请输入账号和密码"}, 400
    with connect() as db:
        with db.cursor() as c:
            c.execute(
                "SELECT password_hash,role FROM users WHERE username=%s", (username,)
            )
            row = c.fetchone()
    if not row or not check_password_hash(row[0], password):
        hist.append(now)
        return {"error": "账号或密码错误"}, 401
    hist.clear()
    session.clear()
    session["user"] = username
    return dict(ok=True, user=username, role=row[1])


@app.post("/api/logout")
def logout():
    """清除当前登录会话，切换回游客浏览模式。"""
    session.clear()
    return dict(ok=True)


def calc_finance_yoy(fin_rows):
    """基于同报告期（同月日）计算最新财报的营收与归母净利润同比增速。"""
    if not fin_rows:
        return dict(rev_yoy=None, prof_yoy=None, base_dt=None)
    # 构建报告期 -> [营收, 利润, ROE] 映射表，确保跨年比较同一累计季度
    by_dt = {r[0]: r for r in fin_rows}
    latest = fin_rows[-1]
    dt = latest[0]
    prev_dt = f"{int(dt[:4]) - 1}{dt[4:]}"
    prev = by_dt.get(prev_dt)
    if not prev:
        return dict(rev_yoy=None, prof_yoy=None, base_dt=None)
    rev_yoy = (
        round((latest[1] / prev[1] - 1.0) * 100.0, 2) if prev[1] and prev[1] > 0 else None
    )
    prof_yoy = (
        round((latest[2] / prev[2] - 1.0) * 100.0, 2) if prev[2] and prev[2] > 0 else None
    )
    return dict(rev_yoy=rev_yoy, prof_yoy=prof_yoy, base_dt=prev_dt)


def compute_radar(cur, names, target_code):
    """基于近 120 日行情与同报告期财报计算画像分值；缺失指标自动排除不填 0。"""
    metrics_map = {}
    for k in names:
        cur.execute(
            "SELECT metrics FROM observations WHERE code=%s AND kind='price' ORDER BY dt DESC LIMIT 120",
            (k,),
        )
        closes = [json.loads(v)[1] for v, in cur.fetchall()][::-1]
        if len(closes) < 2:
            continue
        arr = np.asarray(closes, dtype=float)
        # 日收益率（%）与年化波动率
        rets = 100.0 * (arr[1:] / arr[:-1] - 1.0)
        ret = float(100.0 * (arr[-1] / arr[0] - 1.0))
        vol = float(np.std(rets, ddof=1) * np.sqrt(252)) if len(rets) > 1 else 0.0
        # 相对区间内历史最高收盘价的最大回撤（负数，越接近 0 越抗跌）
        peaks = np.maximum.accumulate(arr)
        draw = float(np.min(100.0 * (arr / peaks - 1.0)))
        # 读取全部升序财报计算同报告期营收同比增速与最新加权 ROE，缺失保留 None
        cur.execute(
            "SELECT dt,metrics FROM observations WHERE code=%s AND kind='finance' ORDER BY dt",
            (k,),
        )
        fin_rows = [[str(d), *json.loads(v)] for d, v in cur.fetchall()]
        yoy = calc_finance_yoy(fin_rows)
        roe = float(fin_rows[-1][3]) if fin_rows else None
        metrics_map[k] = dict(
            ret=ret,
            draw=draw,
            vol=vol,
            rev_yoy=yoy["rev_yoy"],
            roe=roe,
        )
    if target_code not in metrics_map:
        return None
    # 全部维度均为比率/增速指标，比绝对营收规模更具跨行业可比性
    dims = [
        ("ret", "区间收益", True),
        ("draw", "抗回撤能力", True),
        ("vol", "低波动稳定", False),
        ("rev_yoy", "营收同比增速", True),
        ("roe", "盈利能力(ROE)", True),
    ]
    labels, raw_stock, raw_avg, score_stock, score_avg, counts = [], [], [], [], [], []
    all_items = list(metrics_map.values())
    for key, label, higher_better in dims:
        val_s = metrics_map[target_code][key]
        # 缺失当前股票该指标时自动跳过，避免用 0 误导评价
        if val_s is None:
            continue
        vals = [m[key] for m in all_items if m[key] is not None]
        if len(vals) < 2:
            continue
        lo, hi = min(vals), max(vals)
        span = hi - lo or 1.0
        val_m = float(np.mean(vals))
        # 反向指标（年化波动率）用 hi-x 归一化，保证分值越高表现越稳健
        sc = lambda v: round(float(((v - lo) if higher_better else (hi - v)) / span * 100.0), 1)
        labels.append(label)
        raw_stock.append(round(val_s, 2))
        raw_avg.append(round(val_m, 2))
        score_stock.append(sc(val_s))
        score_avg.append(sc(val_m))
        counts.append(len(vals))
    if not labels:
        return None
    return dict(
        labels=labels,
        raw_stock=raw_stock,
        raw_avg=raw_avg,
        score_stock=score_stock,
        score_avg=score_avg,
        count=int(min(counts)),
        counts=counts,
    )


@app.get("/api/data")
def data():
    """查询指定股票的行情、财报、股票池缩略走势及综合雷达图指标。"""
    try:
        code = normalize_code(request.args.get("code", ""))
    except ValueError:
        abort(400)
    state = auth_state()
    out = dict(
        names={},
        watch={},
        **state,
        finance=dict(fetched="", total=0, rows=[]),
    )
    with connect() as db:
        c = db.cursor()
        names = catalog(c)
        if code not in names:
            abort(400)
        out["names"] = names
        # 读取当前股票的行情与财报批次元信息及升序明细
        c.execute("SELECT kind,meta FROM batches WHERE code=%s", (code,))
        for k, m in c.fetchall():
            c.execute(
                "SELECT dt,metrics FROM observations WHERE code=%s AND kind=%s ORDER BY dt",
                (code, k),
            )
            out[k] = dict(
                **json.loads(m),
                rows=[[str(d), *json.loads(v)] for d, v in c.fetchall()],
            )
        # 附带最新财报同报告期同比增速，供前端 KPI 卡片展示
        out["finance"].update(calc_finance_yoy(out["finance"].get("rows", [])))
        # 汇总股票池内各股近 30 日收盘价，供侧边股票池绘制迷你曲线
        for key in names:
            c.execute(
                "SELECT metrics FROM observations WHERE code=%s AND kind='price' ORDER BY dt DESC LIMIT 30",
                (key,),
            )
            out["watch"][key] = [json.loads(v)[1] for v, in c.fetchall()][::-1]
        out["radar"] = compute_radar(c, names, code)
    return out


@app.post("/api/update")
def update():
    """刷新预设股票或采集自定义 A 股；线上模式需先登录研究员账号。"""
    if request.headers.get("X-Prism") != "fetch":
        return {"error": "缺少采集请求标识"}, 403
    state = auth_state()
    if not state["writable"]:
        return {"error": "请先登录后再执行在线采集"}, 401
    p = request.get_json(silent=True) or {}
    k = p.get("kind")
    n = p.get("n")
    try:
        code = normalize_code(p.get("code", ""))
    except ValueError as exc:
        return {"error": str(exc)}, 400
    # both 用于自定义新股一次拉取行情与财报；单类型采集严格校验窗口上限
    if k == "both":
        tasks = [("price", 640), ("finance", 12)]
    elif n in {"price": [250, 480, 640], "finance": [4, 8, 12]}.get(k, []):
        tasks = [(k, n)]
    else:
        return {"error": "采集参数无效"}, 400
    try:
        results = {}
        warning = ""
        for task_kind, task_n in tasks:
            try:
                results[task_kind] = collect(code, task_kind, task_n)
            except Exception:
                # 采集新股时若财报接口暂缺记录，仍允许保留已获取的行情
                if k == "both" and task_kind == "finance":
                    warning = "财报数据暂未获取，已仅保存日线行情"
                    app.logger.exception("自定义股票财报采集失败: %s", code)
                else:
                    raise
        # 在同一事务内提交全部成功批次，失败则自动回滚保留原数据
        with connect() as db:
            cur = db.cursor()
            counts = {tk: save(cur, code, tk, batch) for tk, batch in results.items()}
            db.commit()
        primary = results.get("price") or results.get("finance")
        return dict(
            code=code,
            name=primary["name"],
            count=sum(counts.values()) if k == "both" else counts[k],
            total=primary["total"] if k != "both" else sum(b["total"] for b in results.values()),
            counts=counts,
            warning=warning,
        )
    except ValueError as exc:
        return {"error": str(exc)}, 400
    except Exception:
        app.logger.exception("采集失败")
        return {"error": "采集未完成，已保留原批次。请检查网络或数据源。"}, 502


@lru_cache(32)
def predict(rows):
    """按时间 80/20 划分训练逻辑回归、岭回归与 2D 波动状态 K-Means。"""
    df = pd.DataFrame(rows, columns=["day", "open", "close", "high", "low", "vol"])
    close = df.close
    # 以百分比形式计算日收益率
    r = 100 * close.pct_change()
    # 构造仅依赖当日及历史窗口的 5 维量价特征，避免未来信息泄露
    x = pd.DataFrame(
        dict(
            change=r,
            momentum=close.pct_change(5) * 100,
            risk=r.rolling(10).std(),
            volume=df.vol / df.vol.rolling(10).mean(),
            amplitude=(df.high - df.low) / close * 100,
        )
    ).dropna()
    # 预测目标为下一交易日收益率；最后一行无次日真值，仅用于前瞻预测
    y = r.shift(-1).loc[x.index[:-1]].to_numpy()
    cut = int(len(y) * 0.8)
    # 标准化参数仅在训练集上拟合，再变换训练、测试与最新预测样本
    scaler = StandardScaler().fit(x.iloc[:cut])
    z = scaler.transform(x)
    train, test = z[:cut], z[cut:-1]
    reg = Ridge(alpha=10).fit(train, y[:cut])
    clf = LogisticRegression().fit(train, y[:cut] > 0)
    # K-Means 仅使用（10 日波动率, 当日振幅）二维波动特征，使聚类边界与命名严格一致
    x_km = x[["risk", "amplitude"]]
    km_scaler = StandardScaler().fit(x_km.iloc[:cut])
    z_km = km_scaler.transform(x_km)
    with threadpool_limits(limits=1):
        km = KMeans(n_clusters=3, random_state=42, n_init=10).fit(z_km[:cut])
        groups = km.predict(z_km)
    # 按训练期簇中心的 10 日波动率坐标从低到高重排标签：0 低波动、1 中波动、2 高波动
    order = km.cluster_centers_[:, 0].argsort().argsort()
    labels = [int(order[g]) for g in groups]
    cluster_summary = []
    for lvl in range(3):
        vals = x.risk.to_numpy()[[i for i, lbl in enumerate(labels) if lbl == lvl]]
        if len(vals):
            cluster_summary.append(
                dict(
                    level=lvl,
                    count=int(len(vals)),
                    mean_risk=round(float(vals.mean()), 2),
                    min_risk=round(float(vals.min()), 2),
                    max_risk=round(float(vals.max()), 2),
                )
            )
    # 计算样本外预测值及两类简单基准（训练集多数类、恒为零收益）
    guess = reg.predict(test)
    real = y[cut:]
    dates = df.day.iloc[-len(real) :].tolist()
    return dict(
        train=cut,
        test=len(real),
        dates=dates,
        actual=real.tolist(),
        estimated=guess.tolist(),
        mae=float(abs(real - guess).mean()),
        baseline=float(abs(real).mean()),
        accuracy=float((clf.predict(test) == (real > 0)).mean() * 100),
        majority=float(((real > 0) == ((y[:cut] > 0).mean() > 0.5)).mean() * 100),
        prob=float(clf.predict_proba(z[-1:])[0, 1] * 100),
        change=float(reg.predict(z[-1:])[0]),
        group=labels[-1],
        clusters=[
            [round(float(rv), 4), round(float(av), 4), lbl]
            for rv, av, lbl in zip(x.risk, x.amplitude, labels)
        ],
        cluster_summary=cluster_summary,
    )


@app.get("/api/model")
def model():
    """从数据库读取指定长度的历史行情并执行样本外模型检验。"""
    try:
        code = normalize_code(request.args.get("code", ""))
    except ValueError:
        abort(400)
    n = request.args.get("n", 640, type=int)
    if n not in [120, 240, 640]:
        abort(400)
    with connect() as db:
        c = db.cursor()
        if code not in catalog(c):
            abort(400)
        c.execute(
            "SELECT dt,metrics FROM observations WHERE code=%s AND kind='price' ORDER BY dt DESC LIMIT %s",
            (code, n),
        )
        rows = tuple((str(d), *json.loads(v)) for d, v in c.fetchall())[::-1]
    if len(rows) < 60:
        return {"error": "可用行情样本不足，无法执行模型检验"}, 400
    return predict(rows)


@app.get("/api/compare")
def compare():
    """按共同交易日对齐 2–5 只股票，计算归一化净值、风险收益指标与相关性矩阵。"""
    raw_codes = request.args.get("codes", "sh600519,sz300750,sh601398")
    days = request.args.get("days", 120, type=int)
    if days not in [20, 60, 120, 240, 640]:
        return {"error": "对比区间参数无效"}, 400
    # 清洗并按出现顺序去重，限定 2 至 5 只股票同屏比较
    selected = []
    for part in raw_codes.split(","):
        if not part.strip():
            continue
        try:
            norm = normalize_code(part)
        except ValueError as exc:
            return {"error": str(exc)}, 400
        if norm not in selected:
            selected.append(norm)
    if len(selected) < 2 or len(selected) > 5:
        return {"error": "请选择 2 至 5 只股票进行对比"}, 400
    with connect() as db:
        c = db.cursor()
        names = catalog(c)
        if any(k not in names for k in selected):
            return {"error": "所选股票不在数据库中"}, 400
        # 分别读取各股收盘价并求共同交易日交集，保证收益对比起点一致
        series_map = {}
        common = None
        for k in selected:
            c.execute(
                "SELECT dt,metrics FROM observations WHERE code=%s AND kind='price' ORDER BY dt",
                (k,),
            )
            mp = {str(d): float(json.loads(v)[1]) for d, v in c.fetchall()}
            series_map[k] = mp
            common = set(mp.keys()) if common is None else (common & set(mp.keys()))
    dates = sorted(common)[-days:]
    if len(dates) < 10:
        return {"error": "所选股票共同交易日不足 10 天"}, 400
    # 汇总每只股票的归一化净值（起点=100）及风险收益绩效
    items = []
    ret_df = pd.DataFrame(index=dates[1:])
    for k in selected:
        arr = np.asarray([series_map[k][d] for d in dates], dtype=float)
        nav = arr / arr[0] * 100.0
        rets = arr[1:] / arr[:-1] - 1.0
        ret_df[k] = rets
        tot_ret = float((arr[-1] / arr[0] - 1.0) * 100.0)
        ann_ret = float(((arr[-1] / arr[0]) ** (252.0 / max(1, len(dates) - 1)) - 1.0) * 100.0)
        peaks = np.maximum.accumulate(arr)
        max_dd = float(np.min((arr / peaks - 1.0) * 100.0))
        std_d = float(np.std(rets, ddof=1)) if len(rets) > 1 else 0.0
        ann_vol = float(std_d * np.sqrt(252.0) * 100.0)
        # 无风险利率按 0% 简化计算年化夏普比率，便于同区间横向对比
        sharpe = float(rets.mean() / std_d * np.sqrt(252.0)) if std_d > 0 else 0.0
        win_rate = float(np.mean(rets > 0) * 100.0)
        items.append(
            dict(
                code=k,
                name=names[k],
                latest=round(float(arr[-1]), 2),
                nav=[round(float(v), 2) for v in nav],
                ret=round(tot_ret, 2),
                ann_ret=round(ann_ret, 2),
                draw=round(max_dd, 2),
                vol=round(ann_vol, 2),
                sharpe=round(sharpe, 2),
                win_rate=round(win_rate, 1),
            )
        )
    # 计算日收益率皮尔逊相关系数矩阵及平均两两相关性（衡量分散化效果）
    corr_mat = ret_df.corr().fillna(0.0).to_numpy()
    n_s = len(selected)
    pair_vals = [corr_mat[i, j] for i in range(n_s) for j in range(i + 1, n_s)]
    avg_corr = round(float(np.mean(pair_vals)), 3) if pair_vals else 0.0
    return dict(
        dates=dates,
        days=len(dates),
        items=items,
        corr=[[round(float(x), 3) for x in row] for row in corr_mat],
        avg_corr=avg_corr,
    )


@lru_cache(32)
def run_backtest(rows, short_w, long_w, fee):
    """严格 T+1 开盘价执行的双均线趋势策略回测（昨日信号→今日开盘成交，防未来函数）。"""
    df = pd.DataFrame(rows, columns=["day", "open", "close", "high", "low", "vol"])
    df["ma_short"] = df.close.rolling(short_w).mean()
    df["ma_long"] = df.close.rolling(long_w).mean()
    # 剔除长期均线预热期，并确保至少留出一日作为前瞻信号输入
    start_idx = long_w
    dates = df.day.iloc[start_idx:].tolist()
    opens = df.open.iloc[start_idx:].to_numpy(dtype=float)
    closes = df.close.iloc[start_idx:].to_numpy(dtype=float)
    ma_s = df.ma_short.iloc[start_idx:].to_numpy(dtype=float)
    ma_l = df.ma_long.iloc[start_idx:].to_numpy(dtype=float)
    # 信号序列整体向后平移 1 天：t 日只能看见 t-1 日收盘后的均线金叉/死叉状态
    prev_s = df.ma_short.iloc[start_idx - 1 : -1].to_numpy(dtype=float)
    prev_l = df.ma_long.iloc[start_idx - 1 : -1].to_numpy(dtype=float)

    cash = 1.0
    shares = 0.0
    entry_cost = None
    entry_day = None
    entry_price = None
    holding_days = 0
    equity, buys, sells, trades = [], [], [], []
    for t in range(len(dates)):
        want_hold = bool(prev_s[t] > prev_l[t])
        # 第 0 天从空仓起算，避免未观察到历史建仓价就默认持有
        if t > 0 and want_hold and shares == 0.0:
            # 昨日收盘金叉 -> 今日开盘价全仓买入，并按成交额扣除单边手续费
            entry_cost = cash
            shares = (cash * (1.0 - fee)) / opens[t]
            cash = 0.0
            entry_day = dates[t]
            entry_price = opens[t]
            buys.append([t, round(float(opens[t]), 2), dates[t]])
        elif t > 0 and (not want_hold) and shares > 0.0:
            # 昨日收盘死叉 -> 今日开盘价全部卖出，并扣除单边手续费
            proceeds = shares * opens[t] * (1.0 - fee)
            pnl_pct = (proceeds / entry_cost - 1.0) * 100.0
            cash = proceeds
            shares = 0.0
            sells.append([t, round(float(opens[t]), 2), dates[t]])
            trades.append(
                dict(
                    buy_date=entry_day,
                    buy_price=round(float(entry_price), 2),
                    sell_date=dates[t],
                    sell_price=round(float(opens[t]), 2),
                    pnl=round(float(pnl_pct), 2),
                    status="已平仓",
                )
            )
            entry_cost = entry_day = entry_price = None
        if shares > 0.0:
            holding_days += 1
        # 每日收盘按盯市价值记录策略净值（起点=100）
        equity.append((cash + shares * closes[t]) * 100.0)

    # 若期末仍有持仓，按最后一日收盘价计算浮盈亏并标注为“持仓中”
    if shares > 0.0 and entry_cost is not None:
        mark_val = shares * closes[-1]
        trades.append(
            dict(
                buy_date=entry_day,
                buy_price=round(float(entry_price), 2),
                sell_date=dates[-1],
                sell_price=round(float(closes[-1]), 2),
                pnl=round(float((mark_val / entry_cost - 1.0) * 100.0), 2),
                status="持仓中",
            )
        )

    eq = np.asarray(equity, dtype=float)
    bh = closes / closes[0] * 100.0
    eq_rets = eq[1:] / eq[:-1] - 1.0
    bh_rets = bh[1:] / bh[:-1] - 1.0
    n_days = max(1, len(dates) - 1)
    strat_ret = float(eq[-1] / eq[0] - 1.0) * 100.0
    bh_ret = float(bh[-1] / bh[0] - 1.0) * 100.0
    ann_ret = float(((eq[-1] / eq[0]) ** (252.0 / n_days) - 1.0) * 100.0)
    strat_dd = float(np.min((eq / np.maximum.accumulate(eq) - 1.0) * 100.0))
    bh_dd = float(np.min((bh / np.maximum.accumulate(bh) - 1.0) * 100.0))
    eq_std = float(np.std(eq_rets, ddof=1)) if len(eq_rets) > 1 else 0.0
    bh_std = float(np.std(bh_rets, ddof=1)) if len(bh_rets) > 1 else 0.0
    sharpe = float(eq_rets.mean() / eq_std * np.sqrt(252.0)) if eq_std > 0 else 0.0
    bh_sharpe = float(bh_rets.mean() / bh_std * np.sqrt(252.0)) if bh_std > 0 else 0.0
    # 将已平仓交易胜率与期末未平仓浮动盈亏分离统计（期末净值仍含持仓市值）
    closed_trades = [tr for tr in trades if tr["status"] == "已平仓"]
    closed_count = len(closed_trades)
    win_rate = (
        round(
            sum(1 for tr in closed_trades if tr["pnl"] > 0) / closed_count * 100.0,
            1,
        )
        if closed_count
        else None
    )
    open_pnl = next((tr["pnl"] for tr in trades if tr["status"] == "持仓中"), None)
    return dict(
        dates=dates,
        closes=[round(float(v), 2) for v in closes],
        ma_short=[round(float(v), 2) for v in ma_s],
        ma_long=[round(float(v), 2) for v in ma_l],
        equity=[round(float(v), 2) for v in eq],
        benchmark=[round(float(v), 2) for v in bh],
        buys=buys,
        sells=sells,
        trades=trades,
        short=short_w,
        long=long_w,
        fee=fee,
        strat_ret=round(strat_ret, 2),
        bh_ret=round(bh_ret, 2),
        excess_ret=round(strat_ret - bh_ret, 2),
        ann_ret=round(ann_ret, 2),
        strat_dd=round(strat_dd, 2),
        bh_dd=round(bh_dd, 2),
        sharpe=round(sharpe, 2),
        bh_sharpe=round(bh_sharpe, 2),
        trade_count=len(trades),
        closed_count=closed_count,
        win_rate=win_rate,
        open_pnl=open_pnl,
        holding_ratio=round(holding_days / max(1, len(dates)) * 100.0, 1),
    )


@app.get("/api/backtest")
def backtest():
    """读取预热后行情样本并执行双均线趋势策略回测。"""
    try:
        code = normalize_code(request.args.get("code", ""))
    except ValueError:
        return {"error": "股票代码无效"}, 400
    days = request.args.get("days", 240, type=int)
    short_w = request.args.get("short", 5, type=int)
    long_w = request.args.get("long", 20, type=int)
    fee = request.args.get("fee", 0.001, type=float)
    if days not in [120, 240, 640]:
        return {"error": "回测区间参数无效"}, 400
    if short_w not in [3, 5, 10, 15, 20] or long_w not in [10, 20, 30, 60]:
        return {"error": "均线周期参数无效"}, 400
    if short_w >= long_w:
        return {"error": "短期均线周期必须小于长期均线周期"}, 400
    if round(fee, 5) not in [0.0, 0.0005, 0.001, 0.002]:
        return {"error": "手续费率参数无效"}, 400
    with connect() as db:
        c = db.cursor()
        if code not in catalog(c):
            return {"error": "所选股票不在数据库中"}, 400
        # 多取 long_w 条历史数据用于长期均线预热
        c.execute(
            "SELECT dt,metrics FROM observations WHERE code=%s AND kind='price' ORDER BY dt DESC LIMIT %s",
            (code, days + long_w),
        )
        rows = tuple((str(d), *json.loads(v)) for d, v in c.fetchall())[::-1]
    if len(rows) < long_w + 20:
        return {"error": "可用行情样本不足，无法执行该周期回测"}, 400
    return run_backtest(rows, short_w, long_w, round(fee, 5))
