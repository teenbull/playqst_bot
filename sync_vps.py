#!/usr/bin/env python3
"""
Выгрузка playqst_bot (server.mjs, bot_app.mjs, games/) с Google Диска (Z:\vps\playqst_bot)
на VPS (/srv/bots/playqst_bot) + smoke-тест всех игр + перезапуск сервиса.
"""

import argparse
import io
import json
import os
import subprocess
import sys
import tarfile
import tempfile
import time

BOT_LOCAL_DIR = os.path.dirname(os.path.abspath(__file__))
GAMES_LOCAL_DIR = os.path.join(BOT_LOCAL_DIR, "games")
WEBAPP_LOCAL_DIR = os.path.join(BOT_LOCAL_DIR, "webapp")
VPS_PY = r"Z:\bridge\vps.py"
REMOTE_DIR = "/srv/bots/playqst_bot"


def run_vps(args, timeout=60):
    cmd = [sys.executable, VPS_PY, "--timeout", str(timeout)] + args
    proc = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    out = proc.stdout.decode("utf-8", errors="replace")
    if out.strip():
        print(out.rstrip())
    if proc.returncode != 0:
        raise RuntimeError(f"vps.py failed (rc={proc.returncode})")
    return out


def validate_local_content():
    cfg_path = os.path.join(BOT_LOCAL_DIR, "config.json")
    json.loads(open(cfg_path, encoding="utf-8").read())

    cat_path = os.path.join(GAMES_LOCAL_DIR, "catalog.json")
    cat = json.loads(open(cat_path, encoding="utf-8").read())
    for g in cat.get("games", []):
        if g.get("disabled"):
            continue
        if g.get("file"):
            p = os.path.join(GAMES_LOCAL_DIR, g["file"])
            if not os.path.isfile(p):
                raise FileNotFoundError(f"Game listed in catalog.json missing: {p}")
        elif g.get("url"):
            if not str(g["url"]).startswith(("http://", "https://")):
                raise ValueError(f"Invalid game url in catalog.json: {g['url']}")
        else:
            raise ValueError(f"Game entry missing both file and url: {g}")
    print(f"[OK] catalog.json & config.json verified: {len(cat.get('games', []))} games")


def build_tarball(content_only=False):
    fd, tar_path = tempfile.mkstemp(prefix="playqst_sync_", suffix=".tar.gz")
    os.close(fd)
    with tarfile.open(tar_path, "w:gz") as tf:
        files = [("config.json", 0o644)]
        if not content_only:
            pkg_bytes = b'{"type":"module"}\n'
            ti = tarfile.TarInfo("package.json")
            ti.size = len(pkg_bytes)
            ti.mode = 0o644
            ti.mtime = int(time.time())
            tf.addfile(ti, io.BytesIO(pkg_bytes))
            bot_mods = sorted(
                fn for fn in os.listdir(BOT_LOCAL_DIR)
                if fn.startswith("bot_") and fn.endswith(".mjs")
            )
            files = [("server.mjs", 0o755)] + [(fn, 0o644) for fn in bot_mods] + [("config.json", 0o644)]

        for name, mode in files:
            src = os.path.join(BOT_LOCAL_DIR, name)
            raw = open(src, "rb").read().replace(b"\r\n", b"\n")
            info = tarfile.TarInfo(name)
            info.size = len(raw)
            info.mode = mode
            info.mtime = int(os.path.getmtime(src))
            tf.addfile(info, io.BytesIO(raw))

        for dirpath, dirnames, filenames in os.walk(GAMES_LOCAL_DIR):
            dirnames.sort()
            dirnames[:] = [
                d for d in dirnames
                if not os.path.isfile(os.path.join(dirpath, f"{d}.qsz"))
            ]
            for fn in sorted(filenames):
                full = os.path.join(dirpath, fn)
                rel = os.path.relpath(full, GAMES_LOCAL_DIR).replace("\\", "/")
                raw = open(full, "rb").read()
                if fn.lower().endswith(".json"):
                    raw = raw.replace(b"\r\n", b"\n")
                info = tarfile.TarInfo(f"games/{rel}")
                info.size = len(raw)
                info.mode = 0o644
                info.mtime = int(os.path.getmtime(full))
                tf.addfile(info, io.BytesIO(raw))

        if os.path.isdir(WEBAPP_LOCAL_DIR):
            for dirpath, dirnames, filenames in os.walk(WEBAPP_LOCAL_DIR):
                dirnames.sort()
                for fn in sorted(filenames):
                    full = os.path.join(dirpath, fn)
                    rel = os.path.relpath(full, WEBAPP_LOCAL_DIR).replace("\\", "/")
                    raw = open(full, "rb").read()
                    if fn.lower().endswith((".html", ".css", ".js", ".mjs", ".json", ".svg")):
                        raw = raw.replace(b"\r\n", b"\n")
                    info = tarfile.TarInfo(f"webapp/{rel}")
                    info.size = len(raw)
                    info.mode = 0o644
                    info.mtime = int(os.path.getmtime(full))
                    tf.addfile(info, io.BytesIO(raw))
        test_src = os.path.join(BOT_LOCAL_DIR, "tests", "bot.test.mjs")
        if os.path.isfile(test_src):
            raw = open(test_src, "rb").read().replace(b"\r\n", b"\n")
            info = tarfile.TarInfo("tests/bot.test.mjs")
            info.size = len(raw)
            info.mode = 0o644
            info.mtime = int(os.path.getmtime(test_src))
            tf.addfile(info, io.BytesIO(raw))
    return tar_path


def main():
    ap = argparse.ArgumentParser(description="Sync playqst_bot code/content to VPS")
    ap.add_argument(
        "--content",
        action="store_true",
        help="Синхронизировать только games/ и config.json без перезапуска бота",
    )
    args = ap.parse_args()

    validate_local_content()
    tar_path = build_tarball(content_only=args.content)
    try:
        print(f"[PACK] {tar_path} ({os.path.getsize(tar_path)} B, content_only={args.content})")
        run_vps(["put", tar_path, "/tmp/playqst_sync.tar.gz"], timeout=45)

        if args.content:
            remote_cmd = (
                "set -eu; "
                f"TMP={REMOTE_DIR}/.incoming_$$; SMOKE=/tmp/playqst_smoke_$$; "
                "trap 'rm -rf \"$TMP\" \"$SMOKE\" /tmp/playqst_sync.tar.gz' EXIT; "
                f"mkdir -p \"$TMP\" \"$SMOKE\" {REMOTE_DIR}/data/catalog_cache; "
                "tar -xzf /tmp/playqst_sync.tar.gz -C \"$TMP\"; "
                "chmod -R a+rX,ug+w \"$TMP\"; "
                "for f in \"$TMP\"/webapp/*.js \"$TMP\"/webapp/*.mjs; do if [ -f \"$f\" ]; then node --check \"$f\"; fi; done; "
                f"mkdir -p \"$TMP/testroot\"; ln -s {REMOTE_DIR}/package.json {REMOTE_DIR}/server.mjs {REMOTE_DIR}/bot_*.mjs \"$TMP/testroot/\"; ln -s \"$TMP/config.json\" \"$TMP/games\" \"$TMP/webapp\" \"$TMP/testroot/\"; "
                "if [ -f \"$TMP/tests/bot.test.mjs\" ]; then ln -s \"$TMP/tests\" \"$TMP/testroot/\"; BOT_ROOT_DIR=\"$TMP/testroot\" node --test \"$TMP/testroot/tests/bot.test.mjs\"; fi; "
                f"DATA_DIR=\"$SMOKE\" CATALOG_CACHE_DIR={REMOTE_DIR}/data/catalog_cache DEPLOY_WASM_DIR={REMOTE_DIR}/deploy/wasm BOT_ROOT_DIR=\"$TMP/testroot\" "
                "node -e 'import(process.env.BOT_ROOT_DIR + \"/bot_app.mjs\").then(m=>m.smokeTestAllGames()).then(r=>{for(const x of r)console.log(\"GAME:\",JSON.stringify(x));console.log(\"SMOKE_TOTAL:\",r.length);})'; "
                f"rm -rf {REMOTE_DIR}/games.prev; "
                f"[ -d {REMOTE_DIR}/games ] && mv {REMOTE_DIR}/games {REMOTE_DIR}/games.prev; "
                f"mv \"$TMP/games\" {REMOTE_DIR}/games; "
                f"rm -rf {REMOTE_DIR}/games.prev; "
                f"if [ -d \"$TMP/webapp\" ]; then rm -rf {REMOTE_DIR}/webapp.prev; [ -d {REMOTE_DIR}/webapp ] && mv {REMOTE_DIR}/webapp {REMOTE_DIR}/webapp.prev; mv \"$TMP/webapp\" {REMOTE_DIR}/webapp; rm -rf {REMOTE_DIR}/webapp.prev; fi; "
                f"mv -f \"$TMP/config.json\" {REMOTE_DIR}/config.json; "
                "systemctl is-active playqst-bot; "
                "curl -fsS http://127.0.0.1:8081/healthz; echo ''; "
                f"ls -la {REMOTE_DIR}/games"
            )
        else:
            remote_cmd = (
                "set -eu; "
                f"TMP={REMOTE_DIR}/.incoming_$$; SMOKE=/tmp/playqst_smoke_$$; "
                "trap 'rm -rf \"$TMP\" \"$SMOKE\" /tmp/playqst_sync.tar.gz' EXIT; "
                f"mkdir -p \"$TMP\" \"$SMOKE\" {REMOTE_DIR}/data/uploads {REMOTE_DIR}/data/catalog_cache; "
                "tar -xzf /tmp/playqst_sync.tar.gz -C \"$TMP\"; "
                "chmod -R a+rX,ug+w \"$TMP\"; "
                "node --check \"$TMP/server.mjs\"; "
                "for f in \"$TMP\"/bot_*.mjs; do node --check \"$f\"; done; "
                "for f in \"$TMP\"/webapp/*.js \"$TMP\"/webapp/*.mjs; do if [ -f \"$f\" ]; then node --check \"$f\"; fi; done; "
                "if [ -f \"$TMP/tests/bot.test.mjs\" ]; then BOT_ROOT_DIR=\"$TMP\" node --test \"$TMP/tests/bot.test.mjs\"; fi; "
                f"DATA_DIR=\"$SMOKE\" CATALOG_CACHE_DIR={REMOTE_DIR}/data/catalog_cache DEPLOY_WASM_DIR={REMOTE_DIR}/deploy/wasm BOT_ROOT_DIR=\"$TMP\" "
                "node -e 'import(process.env.BOT_ROOT_DIR + \"/bot_app.mjs\").then(m=>m.smokeTestAllGames()).then(r=>{for(const x of r)console.log(\"GAME:\",JSON.stringify(x));console.log(\"SMOKE_TOTAL:\",r.length);})'; "
                f"rm -rf {REMOTE_DIR}/games.prev; "
                f"[ -d {REMOTE_DIR}/games ] && mv {REMOTE_DIR}/games {REMOTE_DIR}/games.prev; "
                f"mv \"$TMP/games\" {REMOTE_DIR}/games; "
                f"rm -rf {REMOTE_DIR}/games.prev; "
                f"if [ -d \"$TMP/webapp\" ]; then rm -rf {REMOTE_DIR}/webapp.prev; [ -d {REMOTE_DIR}/webapp ] && mv {REMOTE_DIR}/webapp {REMOTE_DIR}/webapp.prev; mv \"$TMP/webapp\" {REMOTE_DIR}/webapp; rm -rf {REMOTE_DIR}/webapp.prev; fi; "
                f"for f in \"$TMP\"/package.json \"$TMP\"/config.json \"$TMP\"/server.mjs \"$TMP\"/bot_*.mjs; do mv -f \"$f\" {REMOTE_DIR}/\"$(basename \"$f\")\"; done; "
                f"node -e 'import(\"{REMOTE_DIR}/bot_import.mjs\").then(m=>console.log(\"ARCHIVERS:\",JSON.stringify(m.detectArchiverTools())))'; "
                "PID=$(systemctl show -p MainPID --value playqst-bot 2>/dev/null || echo 0); "
                "if [ -n \"$PID\" ] && [ \"$PID\" -gt 1 ]; then kill -USR1 \"$PID\" || kill -KILL \"$PID\" || true; fi; "
                "for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do "
                "if [ \"$(systemctl is-active playqst-bot || true)\" = active ] && curl -fsS http://127.0.0.1:8081/healthz >/dev/null 2>&1; then break; fi; "
                "sleep 1; done; "
                "systemctl is-active playqst-bot; "
                "curl -fsS http://127.0.0.1:8081/healthz; echo ''; "
                f"ls -la {REMOTE_DIR}/games"
            )
        run_vps(["exec", remote_cmd], timeout=120)
    finally:
        if os.path.exists(tar_path):
            os.remove(tar_path)
    print("[OK] playqst_bot synced on VPS")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
