"""Windows 本机演示入口。作者及学号见 TEAM.txt。"""

import os, sys, shutil, subprocess, time, secrets, webbrowser
from pathlib import Path

base = Path(__file__).resolve().parent
os.chdir(base)
sys.path.insert(0, str(base / ".deps"))
import pymysql, threading


def prepare():
    """使用独立数据目录与回环端口，保留原有 MySQL 环境。"""
    home = Path(os.environ["LOCALAPPDATA"]) / "PrismCourseDB"
    # 使用英文目录以兼容 Windows 版 MySQL
    home.mkdir(exist_ok=True)
    key = home / "key"
    sql = home / "db" / "start.sql"
    if not key.exists():
        key.write_text(secrets.token_hex(24))
    password = key.read_text().strip()
    os.environ.update(DB_PORT="13379", DB_USER="prism", DB_PASSWORD=password)
    exe = shutil.which("mysqld")
    if not exe:
        raise RuntimeError("请将 MySQL 8 的 bin 目录加入 PATH")
    # 上次若直接关闭终端，优先复用仍在运行的专属实例。
    try:
        with pymysql.connect(
            host="127.0.0.1",
            port=13379,
            user="prism",
            password=password,
            database="prism",
            connect_timeout=2,
        ):
            return None
    except pymysql.err.OperationalError as exc:
        if exc.args[0] != 2003:
            raise RuntimeError("端口已占用或专属库凭据不匹配") from exc
    args = [exe, "--no-defaults", "--datadir=" + str(home / "db"), "--console"]
    log = open(home / "mysql.log", "ab")
    if not (home / "db" / "mysql").exists():
        subprocess.run(
            args + ["--initialize-insecure"], stdout=log, stderr=log, check=True
        )
    # 首次启动时设置随机密码并限制应用用户权限
    sql.write_text(
        f"""ALTER USER 'root'@'localhost' IDENTIFIED BY '{password}';
CREATE USER IF NOT EXISTS 'closer'@'127.0.0.1' IDENTIFIED BY '{password}';
GRANT SHUTDOWN ON *.* TO 'closer'@'127.0.0.1';
CREATE DATABASE IF NOT EXISTS prism;
CREATE USER IF NOT EXISTS 'prism'@'127.0.0.1' IDENTIFIED BY '{password}';
GRANT SELECT,INSERT,UPDATE,DELETE,CREATE ON prism.* TO 'prism'@'127.0.0.1';
"""
    )
    proc = subprocess.Popen(
        args
        + [
            "--port=13379",
            "--bind-address=127.0.0.1",
            "--mysqlx=OFF",
            "--skip-name-resolve",
            "--init-file=start.sql",
        ],
        stdout=log,
        stderr=log,
    )
    for _ in range(90):
        if proc.poll() is not None:
            raise RuntimeError(
                "查看 %LOCALAPPDATA%/PrismCourseDB/mysql.log，检查端口是否占用"
            )
        try:
            db = pymysql.connect(
                host="127.0.0.1",
                port=13379,
                user="prism",
                password=password,
                database="prism",
            )
            db.close()
            sql.unlink(missing_ok=True)
            return proc
        except pymysql.Error:
            time.sleep(0.5)
    raise RuntimeError("数据库启动超时")


if __name__ == "__main__":
    import socket

    with socket.socket() as sock:
        sock.settimeout(0.5)
        if sock.connect_ex(("127.0.0.1", 5088)) == 0:
            print("5088 端口已在使用，请核对是否已启动本项目。")
            threading.Timer(1, webbrowser.open, args=("http://127.0.0.1:5088",)).start()
            sys.exit()
    os.environ["ENABLE_FETCH"] = "1"
    proc = prepare()
    # 本地演示同样初始化默认研究员账号，方便展示完整登录/退出流程
    os.environ.setdefault("SECRET_KEY", "local-" + os.environ["DB_PASSWORD"])
    os.environ.setdefault("ADMIN_USER", "admin")
    os.environ.setdefault("ADMIN_PASSWORD", "localdemo")
    try:
        from app import app

        if "--quiet" not in sys.argv:
            threading.Timer(1, webbrowser.open, args=("http://127.0.0.1:5088",)).start()
        app.run(port=5088, threaded=True, use_reloader=False)
    finally:
        if proc and proc.poll() is None:
            with pymysql.connect(
                host="127.0.0.1",
                port=13379,
                user="closer",
                password=os.environ["DB_PASSWORD"],
            ) as db:
                db.cursor().execute("SHUTDOWN")


