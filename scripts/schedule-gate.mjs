// 자동 수집을 오늘 돌릴지 정한다(2026-12-26 사용자 결정).
//   ① 원천 기관이 토·일에 시스템 점검을 하는 일이 많아 월~금(한국시간)에만 돌린다.
//   ② 주간·월간 수집이 실패하면 다음 평일에 다시 시도한다 — 예정일 뒤에 성공한 실행이 생기면 그 주기는 쉰다.
//
// 워크플로는 평일마다 이 스크립트를 부르고(cron은 UTC라 한국시간 월~금 새벽 = 일~목 저녁), 결과 go=true일 때만 수집 작업(job)을 돌린다.
//   node scripts/schedule-gate.mjs daily          평일마다
//   node scripts/schedule-gate.mjs weekly         월요일 — 실패하면 화~금에 다시
//   node scripts/schedule-gate.mjs monthly:2,16   매월 2·16일(주말이면 다음 평일) — 실패하면 다음 평일에 다시
// 한 주기에 5번 실패하면 멈추고 다음 주기를 기다린다(원천 호출 한도를 계속 쓰지 않게). 연속 실패는 중계 서버 자동 점검이 개선 목록에 올린다.
// 사람이 직접 실행(workflow_dispatch)하면 요일과 무관하게 돌린다.
// 이 파일은 수집 워크플로가 있는 저장소들에 같은 내용으로 둔다 — 고치면 함께 고친다.
import fs from "node:fs";
import { fileURLToPath } from "node:url";

const MAX_FAILS = 5;
const H9 = 9 * 3600 * 1000, DAY = 86400000;

// 이번 주기의 예정일(한국시간 0시)을 UTC 시각으로 돌려준다
export function dueStart(spec, nowMs) {
  const k = new Date(nowMs + H9);
  const day0 = Date.UTC(k.getUTCFullYear(), k.getUTCMonth(), k.getUTCDate());
  if (spec === "daily") return day0 - H9;
  if (spec === "weekly") return day0 - ((k.getUTCDay() + 6) % 7) * DAY - H9;
  const m = /^monthly:([\d,]+)$/.exec(spec || "");
  if (!m) throw new Error(`알 수 없는 주기: ${spec}`);
  const cands = [];
  for (const back of [0, 1]) for (const d of m[1].split(",").map(Number)) cands.push(Date.UTC(k.getUTCFullYear(), k.getUTCMonth() - back, d));
  return Math.max(...cands.filter((c) => c <= day0)) - H9;
}

// runs: [{ok:true|false|null}] — 예정일 뒤 실제 수집 작업의 결과(null = 도는 중)
export function decide({ spec, event, nowMs, results }) {
  if (event && event !== "schedule") return { go: true, why: "직접 실행" };
  const dow = new Date(nowMs + H9).getUTCDay();
  if (dow === 0 || dow === 6) return { go: false, why: "주말(한국시간) — 원천 점검 시간을 피해 쉼" };
  if (spec === "daily") return { go: true, why: "평일 수집" };
  if (results === null) return { go: true, why: "지난 실행 기록을 읽지 못해 그대로 수집" };
  if (results.some((r) => r === true)) return { go: false, why: "이번 주기 수집은 이미 성공" };
  if (results.some((r) => r === null)) return { go: false, why: "다른 실행이 수집 중" };
  const fails = results.filter((r) => r === false).length;
  if (fails >= MAX_FAILS) return { go: false, why: `이번 주기에 ${fails}번 실패 — 멈추고 다음 주기를 기다림(원인 확인 필요)`, warn: true };
  return { go: true, why: fails ? `지난 실행 ${fails}번 실패 — 다시 시도` : "이번 주기 첫 수집" };
}

async function api(path) {
  const r = await fetch(`https://api.github.com/repos/${process.env.GITHUB_REPOSITORY}/${path}`, {
    headers: { Authorization: `Bearer ${process.env.GH_TOKEN}`, Accept: "application/vnd.github+json", "User-Agent": "schedule-gate" },
  });
  if (!r.ok) throw new Error(`GitHub API HTTP ${r.status}`);
  return r.json();
}
async function history(sinceMs) {
  const me = await api(`actions/runs/${process.env.GITHUB_RUN_ID}`);
  const since = new Date(sinceMs).toISOString().slice(0, 19) + "Z";
  const list = await api(`actions/workflows/${me.workflow_id}/runs?per_page=60&created=${encodeURIComponent(">=" + since)}`);
  const out = [];
  for (const run of list.workflow_runs) {
    if (run.id === me.id || run.head_branch !== me.head_branch) continue;
    const jobs = (await api(`actions/runs/${run.id}/jobs`)).jobs.filter((j) => j.name !== "gate" && j.conclusion !== "skipped");
    if (!jobs.length) continue; // 쉬기로 한 날
    if (jobs.some((j) => j.status !== "completed")) out.push(null);
    else out.push(jobs.every((j) => j.conclusion === "success"));
  }
  return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const spec = process.argv[2], event = process.env.GITHUB_EVENT_NAME, nowMs = Date.now();
  let results = null;
  const due = dueStart(spec, nowMs);
  if (event === "schedule" && spec !== "daily") {
    try { results = await history(due); } catch (e) { console.log(`::warning::지난 실행 기록을 읽지 못함: ${e.message}`); }
  }
  const d = decide({ spec, event, nowMs, results });
  console.log(`${d.warn ? "::warning::" : ""}${d.go ? "수집함" : "쉼"} — ${d.why} (주기 ${spec}, 예정일 ${new Date(due + H9).toISOString().slice(0, 10)}, 예정일 뒤 결과 ${JSON.stringify(results)})`);
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `go=${d.go}\n`);
}
