#!/usr/bin/env python3
"""jjw.kr 퍼포먼스 게이트 + 이메일 페이지 구조를 검증한다."""
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TARGET = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / "index.html"
index = TARGET.read_text(encoding="utf-8")
lower = index.lower()

problems = []


def fail(msg):
    problems.append(msg)


if 'lang="en"' not in index:
    fail('html lang="en"이 없다')

body_match = re.search(r"<body[^>]*>([\s\S]*?)</body>", index)
if not body_match:
    fail("<body>가 없다")
else:
    body = body_match.group(1)
    links = re.findall(r"<a\b[^>]*>[\s\S]*?</a>", body)
    if len(links) != 1:
        fail(f"본문 링크가 {len(links)}개다. 이메일 링크 하나만 있어야 한다")
    elif 'href="mailto:jjw@jjw.kr"' not in links[0]:
        fail("이메일 링크가 mailto:jjw@jjw.kr이 아니다")
    visible = re.sub(r"<script[\s\S]*?</script>", " ", body)
    visible = re.sub(r"<style[\s\S]*?</style>", " ", visible)
    visible = re.sub(r"<[^>]+>", " ", visible)
    visible = " ".join(visible.split())
    if visible != "Jeongwan Jeon jjw@jjw.kr":
        fail(f"본문에 보이는 텍스트가 이름과 이메일이 아니다: {visible!r}")

if 'class="gate"' not in index or 'id="gate-report"' not in index:
    fail("퍼포먼스 게이트 화면이 없다")
if 'from "./perf-gate.js"' not in index:
    fail("perf-gate 모듈 연동이 없다")
if 'class="board"' in index or "2017" in index:
    fail("2017 스크랩북 요소가 남아 있다")
if "prefers-reduced-motion" not in index:
    fail("모션 감소 대응이 없다")
if not (ROOT / "perf-gate.js").exists():
    fail("perf-gate.js 파일이 없다")

headers_path = ROOT / "_headers"
if not headers_path.exists():
    fail("_headers 파일이 없다")
else:
    headers = headers_path.read_text(encoding="utf-8")
    if "Cross-Origin-Opener-Policy: same-origin" not in headers:
        fail("COOP 헤더가 없다")
    if "Cross-Origin-Embedder-Policy: require-corp" not in headers:
        fail("COEP 헤더가 없다")

for gone in ["open-meteo", "modulepreload", "data-ko="]:
    if gone in lower:
        fail(f"제거 대상이 남아 있다: {gone}")

if problems:
    for p in problems:
        print(f"FAIL: {p}")
    sys.exit(1)

print("OK: 게이트 + 이메일 페이지 구조 검증 통과")
