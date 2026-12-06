from __future__ import annotations

import os
import subprocess
import sys
from io import StringIO
from pathlib import Path

import requests
from dotenv import load_dotenv


def signal_run(url: str, *, failed: bool = False) -> None:
    if not url:
        return
    try:
        if failed:
            response = requests.post(
                url, json={"text": "研电赛通知推送失败，请检查 Cloudflare Worker 日志"}, timeout=10,
            )
        else:
            response = requests.get(url, timeout=10)
        response.raise_for_status()
    except requests.RequestException:
        print("Cloudflare 定时任务未能上报运行状态。", file=sys.stderr)


def run(job: str) -> None:
    if job == "groups":
        subprocess.run([sys.executable, "-m", "backend.group_runner"], check=True, timeout=12 * 60)
        return
    if job not in {"yds", "yds-check"}:
        raise ValueError("无效的 RUNNER_JOB。")

    from backend.config import settings
    from backend.store import build_store

    store = build_store(settings)
    if not store:
        raise RuntimeError("Cloudflare 研电赛任务需要已配置的 R2 状态。")
    try:
        store.read_object("seen.json")
    except FileNotFoundError as exc:
        raise RuntimeError("R2 缺少 seen.json，请先迁移去重状态。") from exc

    command = [sys.executable, "-m", "backend", "--skill", "yds"]
    if job == "yds-check":
        command.append("--check")
    subprocess.run(command, check=True, timeout=13 * 60)
    if job == "yds" and Path("data/.state-push-failed").exists():
        raise RuntimeError("R2 状态保存失败，请检查去重状态。")


def main() -> int:
    job = os.environ.pop("RUNNER_JOB", "")
    config = os.environ.pop("RUNNER_ENV", "")
    if config:
        load_dotenv(stream=StringIO(config), interpolate=False)
    try:
        run(job)
    except Exception as exc:
        print(f"定时任务 {job} 失败：{exc}", file=sys.stderr)
        if job == "yds":
            signal_run(os.getenv("ALERT_WEBHOOK_URL", ""), failed=True)
        return 1
    if job == "yds":
        signal_run(os.getenv("HEARTBEAT_URL", ""))
    print(f"定时任务 {job} 完成。")
    return 0


if __name__ == "__main__":
    sys.exit(main())
