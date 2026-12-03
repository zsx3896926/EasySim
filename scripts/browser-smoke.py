"""Run the real production UI against a disposable offline server."""
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
from tempfile import TemporaryDirectory
from time import monotonic, sleep

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
BOARD = ROOT / "samples" / "EasySim-Synthetic-Buck.epro2"
QA_ONLY = "SYNTHETIC BROWSER QA ONLY - NOT HARDWARE"


def run_browser(url, work):
    pending_file = work / "before.json"
    capture_file = work / "empty-measurement.json"
    subprocess.run([sys.executable, "-m", "engine.buck_bench", "--board", str(BOARD), "--out", str(pending_file),
                    "--capture-template", str(capture_file)], cwd=ROOT, check=True, timeout=30)
    pending = json.loads(pending_file.read_text(encoding="utf-8"))
    template = json.loads(capture_file.read_text(encoding="utf-8"))
    assert template["boardSha256"] == pending["boardSha256"]
    assert template["netlistSha256"] == pending["netlistSha256"]
    assert all(value is None for row in template["measurements"].values() for value in row["conditions"].values())
    assert all(row["measured"] is None for row in pending["rows"])

    with sync_playwright() as p, p.chromium.launch(channel=os.getenv("EASYSIM_BROWSER_CHANNEL")) as browser:
        page = browser.new_page(accept_downloads=True, viewport={"width": 1440, "height": 1000})
        page.set_default_timeout(15000)
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.goto(url)
        triage = page.get_by_role("region", name="优先排查")
        expect(triage).to_be_visible(timeout=30000)
        emi = triage.get_by_role("listitem").filter(has_text="传导 EMI 裕量")
        expect(emi).to_contain_text("未达标")
        expect(emi).to_contain_text("-6.69 dB")
        expect(emi).to_contain_text("模型预扫")
        feedback = triage.get_by_role("listitem").filter(has_text="反馈分压计算与")
        expect(feedback).to_contain_text("设计目标：未声明")
        expect(feedback).to_contain_text("SPICE 工作点：4.994 V")
        expect(feedback).to_contain_text("反馈分压计算：3.716 V")
        panel = page.locator("#es-report-evidence")
        expect(panel).not_to_have_attribute("open", "")
        emi.get_by_role("button", name="定位 U1").click()
        expect(page.get_by_role("banner")).to_contain_text("原理图与波形")
        expect(page.get_by_role("button", name="删除 U1")).to_be_visible()

        page.get_by_role("button", name="导入 .epro2 工程", exact=True).click()
        picker = page.locator('input[type=file][accept^=".epro2"]')
        with page.expect_response(lambda response: "/api/simulate/full" in response.url and response.ok):
            picker.set_input_files(BOARD)
        page.get_by_role("navigation").get_by_role("button", name="概览与体检").click()
        expect(page.locator(".es-hero-title")).to_contain_text("EasySim Synthetic Buck Fixture")
        expect(triage).to_be_visible()
        verdict = page.locator('.es-hero-title [role="status"]').inner_text()
        page.get_by_role("link", name="查看全部依据与台架记录").click()
        expect(panel).to_have_attribute("open", "")
        uploader = panel.get_by_label("关联 Buck 对照报告")
        uploader.set_input_files(pending_file)
        expect(panel.get_by_role("alert")).to_contain_text("尚未录入实测")

        pending.update(boardUnit=QA_ONLY, recordedAt="2026-12-03T10:00:00+08:00")
        first = pending["rows"][0]
        first.update(measured=5.02, status="withinTolerance", evidence={
            "instrument": QA_ONLY, "location": "VOUT", "artifact": "synthetic-test.csv",
            "artifactSha256": hashlib.sha256(b"Synthetic UI-only input").hexdigest(), "conditions": first["conditions"],
        })

        def attach(record):
            uploader.set_input_files({"name": "synthetic-ui-qa.json", "mimeType": "application/json",
                                      "buffer": json.dumps(record).encode("utf-8")})

        attach({**pending, "boardSha256": "0" * 64})
        expect(panel.get_by_role("alert")).to_contain_text("工程版本不匹配")
        wrong_deck = "1" * 64
        attach({**pending, "netlistSha256": wrong_deck, "modelInputs": {**pending["modelInputs"], "netlistSha256": wrong_deck}})
        expect(panel.get_by_role("alert")).to_contain_text("仿真网表不匹配")
        attach({**pending, "modelInputs": {**pending["modelInputs"], "ambientC": 40}})
        expect(panel.get_by_role("alert")).to_contain_text("环境温度（报告 40 / 当前 25）")
        attach(pending)
        expect(panel).to_contain_text(QA_ONLY)
        expect(page.locator('.es-hero-title [role="status"]')).to_have_text(verdict)
        for title, suffix in [("工程报告 (.html)", ".html"), ("导出 .md", ".md")]:
            with page.expect_download() as result:
                page.get_by_role("button", name=title, exact=True).click()
            download = result.value
            assert download.suggested_filename.endswith(suffix)
            export = work / f"export{suffix}"
            download.save_as(export)
            content = export.read_text(encoding="utf-8")
            for text in (QA_ONLY, "-6.69 dB", "模型工况", "记录工况", "不可作为硬件签核", pending["netlistSha256"]):
                assert text in content, (suffix, text)
        panel.get_by_role("button", name="取消关联").click()
        expect(panel).to_contain_text("未关联实测")
        assert not errors, errors


def main():
    with TemporaryDirectory() as tmp:
        work = Path(tmp)
        log = work / "easysim-server.log"
        env = {**os.environ, "EASYSIM_API_PORT": "0", "EASYSIM_OFFLINE": "1", "PYTHON_BIN": sys.executable, "PYTHONUTF8": "1"}
        with log.open("wb") as output:
            server = subprocess.Popen(["node", "server/index.mjs", "--prod"], cwd=ROOT, env=env,
                                      stdin=subprocess.DEVNULL, stdout=output, stderr=subprocess.STDOUT,
                                      creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
            try:
                deadline = monotonic() + 30
                while monotonic() < deadline and server.poll() is None:
                    url = re.search(r"Backend ready at (http://127\.0\.0\.1:\d+)", log.read_text(encoding="utf-8", errors="replace"))
                    if url:
                        break
                    sleep(0.15)
                else:
                    raise RuntimeError("Production server did not start")
                run_browser(url.group(1), work)
            except Exception:
                print(log.read_text(encoding="utf-8", errors="replace"), file=sys.stderr)
                raise
            finally:
                if server.poll() is None:
                    server.terminate()
                    server.wait(timeout=10)
    print("Production browser: triage, U1, import, model matching, and both report downloads passed.")


if __name__ == "__main__":
    main()
