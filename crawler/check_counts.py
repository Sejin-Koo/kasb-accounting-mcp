"""수집한 건수가 저장소의 기존 자료보다 크게 줄었으면 기존 자료로 되돌리고 실패로 끝낸다(다음 평일에 다시 시도).

크롤러는 기준서 하나마다 파일을 덮어쓰고, 원천이 응답하지 않으면 '없는 기준서'로 넘어간다. 그래서 원천 장애나
중단이 있으면 거의 빈 자료가 커밋될 수 있다(2026-12-26 추가).
"""
import json, subprocess, sys

bad = []
for f in ("data/standards_full.json", "data/qna_full.json"):
    r = subprocess.run(["git", "show", f"HEAD:{f}"], capture_output=True)
    if r.returncode:
        continue
    old = len(json.loads(r.stdout))
    try:
        new = len(json.load(open(f, encoding="utf-8")))
    except Exception:
        new = 0
    print(f"{f}: {old} -> {new}")
    if new < old * 0.9:
        bad.append(f"{f} {old}->{new}")
if bad:
    subprocess.run(["git", "checkout", "HEAD", "--", "data/"], check=True)
    print("::error::수집량이 크게 줄어 기존 자료를 유지합니다: " + ", ".join(bad))
    sys.exit(1)
