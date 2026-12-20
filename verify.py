"""端到端安全测试与实验截图脚本（原子截图 + 测试数据无损备份/恢复）。

成员姓名、学号及实际分工见 TEAM.txt。
"""

import hashlib
import os
import shutil
import sys
from pathlib import Path
import requests
from playwright.sync_api import sync_playwright

BASE = Path(__file__).resolve().parent
sys.path.insert(0, str(BASE / ".deps"))
import pymysql

URL = "http://127.0.0.1:5088"
FOLDER = BASE / "运行截图"
STAGING = FOLDER / "_staging"
FOLDER.mkdir(exist_ok=True)


def connect_local_db():
    """使用本机独立 MySQL 凭据建立连接。"""
    key_file = Path(os.environ["LOCALAPPDATA"]) / "PrismCourseDB" / "key"
    if not key_file.exists():
        return None
    pwd = key_file.read_text(encoding="utf8").strip()
    return pymysql.connect(
        host="127.0.0.1", port=13379, user="prism", password=pwd, database="prism"
    )


def backup_stock(code):
    """在测试前备份某只股票的已有记录，避免测试结束误删用户数据。"""
    db = connect_local_db()
    if db is None:
        return None
    with db:
        cur = db.cursor()
        cur.execute(
            "SELECT code,kind,meta FROM batches WHERE code=%s", (code,)
        )
        batches = cur.fetchall()
        cur.execute(
            "SELECT code,kind,dt,metrics FROM observations WHERE code=%s", (code,)
        )
        obs = cur.fetchall()
        return {"batches": batches, "obs": obs}


def restore_stock(code, snapshot):
    """测试结束后恢复备份状态：仅删除测试新增的数据，原有记录完整保留。"""
    if snapshot is None:
        return
    db = connect_local_db()
    if db is None:
        return
    with db:
        cur = db.cursor()
        cur.execute("DELETE FROM observations WHERE code=%s", (code,))
        cur.execute("DELETE FROM batches WHERE code=%s", (code,))
        if snapshot["obs"]:
            cur.executemany(
                "INSERT INTO observations(code,kind,dt,metrics) VALUES (%s,%s,%s,%s)",
                snapshot["obs"],
            )
        if snapshot["batches"]:
            cur.executemany(
                "INSERT INTO batches(code,kind,meta) VALUES (%s,%s,%s)",
                snapshot["batches"],
            )
        db.commit()


def main():
    """执行全链路接口校验、浏览器交互测试、18 张唯一截图及无损清理。"""
    if STAGING.exists():
        shutil.rmtree(STAGING)
    STAGING.mkdir(parents=True)

    # 1. 健康检查、登录鉴权与新接口边界校验
    h = requests.get(URL + "/api/health", timeout=5)
    assert h.status_code == 200 and h.json()["ok"], h.text
    print("health:", h.json())

    sess = requests.Session()
    bad_login = sess.post(
        URL + "/api/login",
        headers={"X-Prism": "fetch"},
        json={"username": "admin", "password": "wrong-password"},
        timeout=5,
    )
    assert bad_login.status_code == 401, bad_login.text
    ok_login = sess.post(
        URL + "/api/login",
        headers={"X-Prism": "fetch"},
        json={"username": "admin", "password": os.getenv("ADMIN_PASSWORD", "localdemo")},
        timeout=5,
    )
    assert ok_login.status_code == 200 and ok_login.json()["user"] == "admin", ok_login.text
    ok_logout = sess.post(URL + "/api/logout", headers={"X-Prism": "fetch"}, timeout=5)
    assert ok_logout.status_code == 200, ok_logout.text
    print("login/logout auth OK")

    bad_cmp = requests.get(URL + "/api/compare?codes=sh600519&days=120", timeout=5)
    assert bad_cmp.status_code == 400, bad_cmp.text
    bad_bt = requests.get(
        URL + "/api/backtest?code=sh600519&days=240&short=20&long=20&fee=0.001",
        timeout=5,
    )
    assert bad_bt.status_code == 400, bad_bt.text
    ok_cmp = requests.get(
        URL + "/api/compare?codes=sh600519,sz300750,sh601398&days=120", timeout=8
    )
    assert ok_cmp.status_code == 200, ok_cmp.text
    print(
        "compare OK:",
        [(x["name"], x["ret"], x["draw"], x["sharpe"]) for x in ok_cmp.json()["items"]],
        "avg_corr:",
        ok_cmp.json()["avg_corr"],
    )
    ok_bt = requests.get(
        URL + "/api/backtest?code=sh600519&days=240&short=5&long=20&fee=0.001",
        timeout=8,
    )
    assert ok_bt.status_code == 200, ok_bt.text
    bt_m = ok_bt.json()
    assert bt_m["closed_count"] == 6 and bt_m["win_rate"] == 16.7 and bt_m["open_pnl"] == 21.73, bt_m
    bt_120 = requests.get(
        URL + "/api/backtest?code=sh600519&days=120&short=5&long=20&fee=0.001",
        timeout=8,
    ).json()
    assert bt_120["win_rate"] == 50.0, bt_120
    print(
        "backtest sh600519 OK:",
        f"strat={bt_m['strat_ret']}% bh={bt_m['bh_ret']}% dd={bt_m['strat_dd']}% "
        f"closed={bt_m['closed_count']} win240={bt_m['win_rate']}% open_pnl={bt_m['open_pnl']}% win120={bt_120['win_rate']}%",
    )

    # 2. 备份自定义测试股票（若用户已保存过浦发银行，测试结束后将原样恢复）
    test_code = "sh600000"
    backup = backup_stock(test_code)
    created_files = []

    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(channel="msedge", headless=True)
            p = browser.new_page(viewport=dict(width=1470, height=980))
            errors = []
            p.on("pageerror", lambda e: errors.append(str(e)))
            p.goto(URL)
            p.wait_for_selector("#trend canvas", timeout=15000)
            p.wait_for_function(
                "document.getElementById('dbStatus').textContent.includes('已连接')",
                timeout=8000,
            )

            def shot(label):
                """等待绘制稳定后写入临时目录 _staging。"""
                p.mouse.move(1, 1)
                p.wait_for_timeout(450)
                dest = STAGING / (label + ".png")
                p.screenshot(path=dest)
                created_files.append(dest)
                print(label, "errors:", errors)

            def clear_toast():
                """清空上一步操作残留的 Toast，保证后续截图干净。"""
                p.evaluate("document.getElementById('toast').textContent=''")

            def switch(i):
                """切换左侧 8 项导航之一并等待激活完成。"""
                titles = [
                    "行情总览",
                    "量价分析",
                    "风险分析",
                    "财报研究",
                    "多股对比",
                    "策略回测",
                    "模型实验",
                    "数据中心",
                ]
                p.locator("nav button").nth(i).click()
                p.locator("nav button.active").filter(has_text=titles[i]).wait_for(
                    timeout=8000
                )
                p.wait_for_timeout(550)

            # ---- 实验一：8 张截图 ----
            shot("A1_行情总览")
            # 验证最右上醒目“＋ 采集新股”按钮 -> 弹窗采集 600000 -> 首页直接切换为浦发银行
            p.locator("#addStockBtn").click()
            p.wait_for_selector("#collectDialog[open]", timeout=5000)
            p.locator("#quickCode").fill("600000")
            with p.expect_response("**/api/update", timeout=25000) as qresp:
                p.locator("#collectSubmitBtn").click()
            assert qresp.value.status == 200, qresp.value.text()
            p.wait_for_function("document.querySelector('h1')?.textContent==='浦发银行'", timeout=8000)
            p.evaluate("document.getElementById('toast').textContent=''")
            p.locator("#stockSelect").select_option("sh600519")
            p.wait_for_function("document.querySelector('h1')?.textContent==='贵州茅台'", timeout=8000)
            print("top-right quick collect dialog OK: 600000 -> 浦发银行")
            p.get_by_text("日 K 线", exact=True).click()
            shot("A2_日K线")
            p.get_by_text("近1年", exact=True).click()
            shot("A3_一年行情")
            p.get_by_text("近半年", exact=True).click()
            switch(1)
            shot("A4_量价分析")
            switch(2)
            shot("A5_风险分析")
            switch(3)
            p.wait_for_selector("#radar canvas", timeout=8000)
            shot("A6_财报研究")
            switch(4)
            p.wait_for_selector("#cmpNav canvas", timeout=8000)
            p.wait_for_selector("#cmpCorr canvas", timeout=8000)
            shot("A7_多股对比")
            # 在多股对比页打开导出弹窗并截图，展示随页面自适应的专属 CSV
            p.locator("#export").click()
            p.wait_for_timeout(300)
            shot("A8_分析导出")
            with p.expect_download(timeout=5000) as d:
                p.locator("#downloads button").nth(0).click()
            print("download (compare):", d.value.suggested_filename, d.value.path().stat().st_size)
            assert d.value.path().stat().st_size > 0
            switch(0)
            for i in range(4):
                p.locator("#export").click()
                with p.expect_download(timeout=5000) as d:
                    p.locator("#downloads button").nth(i).click()
                size = d.value.path().stat().st_size
                assert size > 0, d.value.suggested_filename
                print("download:", d.value.suggested_filename, size)

            # ---- 实验二：10 张截图 ----
            switch(7)
            shot("B1_数据中心")
            for i in range(2):
                with p.expect_response("**/api/update", timeout=20000) as resp:
                    p.locator("main .duo button.primary").nth(i).click()
                print("update", i, resp.value.status, resp.value.text()[:120])
                assert resp.value.status == 200
                shot(["B2_行情采集", "B3_财报采集"][i])

            # 自定义输入合法代码 600000（浦发银行），验证动态采集与入库查询
            p.locator("#customCode").fill("600000")
            with p.expect_response("**/api/update", timeout=25000) as resp:
                p.locator(".custom-box button.primary").click()
            print("custom update:", resp.value.status, resp.value.text()[:160])
            assert resp.value.status == 200
            p.wait_for_timeout(700)
            p.get_by_text("财务数据", exact=True).click()
            p.wait_for_timeout(400)
            shot("B4_自定义采集")

            # 模型实验（先清空 Toast，精准切换回贵州茅台）
            clear_toast()
            switch(6)
            p.locator("#stockSelect").select_option("sh600519")
            p.wait_for_selector("#cluster canvas", timeout=8000)
            p.wait_for_function("document.querySelector('h1')?.textContent==='贵州茅台'", timeout=8000)
            p.wait_for_timeout(450)
            shot("B5_模型检验")
            # 验证模型页自适应导出预测明细 CSV
            p.locator("#export").click()
            with p.expect_download(timeout=5000) as d:
                p.locator("#downloads button").nth(0).click()
            print("download (model):", d.value.suggested_filename, d.value.path().stat().st_size)
            assert d.value.path().stat().st_size > 0
            # 顺便点击验证短样本/中样本切换无报错
            for idx in (0, 1, 2):
                p.locator("main .seg button").nth(idx).click()
                p.wait_for_timeout(450)
            for label, stock_code in [
                ("B8_比亚迪", "sz002594"),
                ("B9_宁德时代", "sz300750"),
                ("B10_工商银行", "sh601398"),
            ]:
                p.locator("#stockSelect").select_option(stock_code)
                p.wait_for_timeout(650)
                shot(label)

            # 策略回测（贵州茅台 + 宁德时代，展示趋势过滤与回撤保护对比）
            switch(5)
            p.locator("#stockSelect").select_option("sh600519")
            p.wait_for_function("document.querySelector('h1')?.textContent==='贵州茅台'", timeout=8000)
            p.wait_for_selector("#btEq canvas", timeout=8000)
            p.wait_for_timeout(500)
            shot("B6_策略回测_茅台")
            # 验证回测页自适应导出每日净值与逐笔交易两份 CSV
            for idx in (0, 1):
                p.locator("#export").click()
                with p.expect_download(timeout=5000) as d:
                    p.locator("#downloads button").nth(idx).click()
                print("download (backtest):", d.value.suggested_filename, d.value.path().stat().st_size)
                assert d.value.path().stat().st_size > 0
            p.locator("#stockSelect").select_option("sz300750")
            p.wait_for_function("document.querySelector('h1')?.textContent==='宁德时代'", timeout=8000)
            p.wait_for_timeout(550)
            shot("B7_策略回测_宁德时代")

            # 移动端 390px 适配校验
            p.set_viewport_size(dict(width=390, height=844))
            switch(0)
            scroll_w = p.evaluate("document.documentElement.scrollWidth")
            print("mobile scrollWidth:", scroll_w)
            assert scroll_w <= 390, f"mobile overflow: {scroll_w}"
            assert not errors, errors
            browser.close()
    finally:
        # 无论成功或失败，均恢复测试前浦发银行数据库状态，绝不误删用户数据
        restore_stock(test_code, backup)

    # 3. 校验全部 18 张截图唯一性，通过后再原子替换目标文件（不误删目录内其他 PNG）
    assert len(created_files) == 18, f"expected 18 screenshots, got {len(created_files)}"
    hashes = {}
    for fp in created_files:
        digest = hashlib.md5(fp.read_bytes()).hexdigest()
        assert digest not in hashes, f"duplicate screenshot: {fp.name} == {hashes[digest]}"
        hashes[digest] = fp.name
    # 移除已淘汰的旧命名截图（仅限本项目明确替换的旧文件）
    for obsolete in ["B6_短样本.png", "B7_中样本.png", "A7_股票切换.png"]:
        old_fp = FOLDER / obsolete
        if old_fp.exists():
            old_fp.unlink()
    for fp in created_files:
        shutil.move(str(fp), str(FOLDER / fp.name))
    shutil.rmtree(STAGING, ignore_errors=True)
    print(f"All {len(created_files)} screenshots atomically updated with unique MD5.")

    # 4. 打印关键股票回测结果供核验与写入报告
    print("\n=== BACKTEST AUDIT (240d MA5/20 fee=0.1%) ===")
    for k in ["sh600519", "sz300750", "sz002594", "sh601398"]:
        r = requests.get(
            f"{URL}/api/backtest?code={k}&days=240&short=5&long=20&fee=0.001", timeout=8
        ).json()
        print(
            f"{k}: strat={r['strat_ret']:+.2f}% (BH={r['bh_ret']:+.2f}%), "
            f"dd={r['strat_dd']:.2f}% (BH_dd={r['bh_dd']:.2f}%), "
            f"sharpe={r['sharpe']:.2f}, trades={r['trade_count']}, win={r['win_rate']:.1f}%"
        )

    # 5. 验证异常代码拦截
    bad = requests.post(
        URL + "/api/update",
        headers={"Content-Type": "application/json", "X-Prism": "fetch"},
        json={"code": "http://evil", "kind": "both"},
        timeout=5,
    )
    assert bad.status_code == 400, (bad.status_code, bad.text)
    print("bad code rejected:", bad.status_code, bad.json())


if __name__ == "__main__":
    main()
