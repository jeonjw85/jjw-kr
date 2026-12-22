#!/usr/bin/env python3
"""scripts/check.py 자체를 검증한다."""
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CHECK = ROOT / "scripts" / "check.py"


def build(extra=""):
    return (
        '<!doctype html><html lang="en"><head><style>'
        "@media (prefers-reduced-motion: reduce) {}"
        "</style></head><body>"
        '<main id="main"><div class="identity"><h1 class="name">Jeongwan Jeon</h1>'
        '<a class="email" href="mailto:jjw@jjw.kr">jjw@jjw.kr</a></div></main>'
        '<div class="gate" id="gate"><div id="gate-report"></div></div>'
        + extra
        + '<script type="module">import { runPerfGate } from "./perf-gate.js";</script>'
        + "</body></html>"
    )


def run(target):
    tmp = Path(tempfile.mkdtemp())
    try:
        (tmp / "index.html").write_text(target, encoding="utf-8")
        return subprocess.run(
            [sys.executable, str(CHECK), str(tmp / "index.html")],
            capture_output=True,
            text=True,
        )
    finally:
        shutil.rmtree(tmp)


def test_good_fixture_passes():
    r = run(build())
    assert r.returncode == 0, r.stdout + r.stderr
    assert "OK:" in r.stdout


def test_extra_visible_text_fails():
    r = run(build("<p>2017</p>"))
    assert r.returncode == 1
    assert "보이는 텍스트" in r.stdout


def test_extra_link_fails():
    r = run(build('<a href="https://github.com/jeonjw85">GitHub</a>'))
    assert r.returncode == 1
    assert "링크" in r.stdout


def test_missing_gate_fails():
    r = run(build().replace('id="gate-report"', 'id="nope"'))
    assert r.returncode == 1
    assert "게이트" in r.stdout


def test_leftover_scrapbook_fails():
    r = run(build('<div class="board" id="board"></div>'))
    assert r.returncode == 1
    assert "2017" in r.stdout


def test_removed_dependency_leftover_fails():
    r = run(build("<script>open-meteo</script>"))
    assert r.returncode == 1
    assert "open-meteo" in r.stdout


def main():
    tests = [v for k, v in sorted(globals().items()) if k.startswith("test_")]
    failed = 0
    for t in tests:
        try:
            t()
            print(f"PASS {t.__name__}")
        except AssertionError as e:
            failed += 1
            print(f"FAIL {t.__name__}: {e}")
    print(f"\n{len(tests) - failed}/{len(tests)} passed")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
