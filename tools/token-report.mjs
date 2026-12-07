// 토큰 사용량 비교 리포트 (토큰 사용 없음)
//   node tools/token-report.mjs             적용 전(before)·후(lean) 요약·초안 호출의 평균·합계를 비교
//   node tools/token-report.mjs --baseline  적용 전 기록을 Claude CLI 대화 기록에서 한 번 가져와 data/token-usage.jsonl 에 넣기
// 기록 한 줄: { at, mode: "before"|"lean", kind: "summary"|"draft", mails, turns, input, cacheWrite, cacheRead, output }
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FILE = path.join(ROOT, "data", "token-usage.jsonl");
const readRows = () => { try { return fs.readFileSync(FILE, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };

if (process.argv.includes("--baseline")) {
  const rows = readRows();
  if (rows.some((r) => r.mode === "before")) { console.log("적용 전 기록이 이미 있어요."); process.exit(0); }
  // Claude CLI 는 작업 폴더별로 대화 기록을 남긴다: ~/.claude/projects/<inbox 경로의 / 를 - 로>/*.jsonl
  const dir = path.join(os.homedir(), ".claude", "projects", path.join(ROOT, "inbox").replace(/[^A-Za-z0-9]/g, "-"));
  let files = []; try { files = fs.readdirSync(dir).filter((f) => f.endsWith(".jsonl")); } catch { console.log(`대화 기록 폴더가 없어요: ${dir}`); process.exit(1); }
  const out = [];
  for (const f of files) {
    const seen = new Set(); let at = null, prompt = null, turns = 0, model = null;
    const u = { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 };
    for (const line of fs.readFileSync(path.join(dir, f), "utf8").split("\n")) {
      let d; try { d = JSON.parse(line); } catch { continue; }
      at ||= d.timestamp || null;
      const m = d.message || {};
      if (prompt === null && d.type === "user" && typeof m.content === "string") prompt = m.content;
      if (d.type === "assistant" && m.usage && !seen.has(m.id)) {
        seen.add(m.id); turns++; model = m.model || model;
        u.input += m.usage.input_tokens || 0; u.cacheWrite += m.usage.cache_creation_input_tokens || 0;
        u.cacheRead += m.usage.cache_read_input_tokens || 0; u.output += m.usage.output_tokens || 0;
      }
    }
    // 새 방식(메일 내용을 프롬프트에 붙임)·초안 호출은 빼고 예전 요약 호출만
    if (!turns || !prompt || prompt.includes("\n메일 내용:\n") || prompt.includes("답장 초안을 쓰는 도우미")) continue;
    const mails = (prompt.split("대상 폴더:").pop().match(/^- \S.*$/gm) || []).length || null;
    out.push({ at, mode: "before", kind: "summary", mails, model, turns, ...u, from: "cli-transcript" });
  }
  out.sort((a, b) => String(a.at).localeCompare(String(b.at)));
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  const rest = rows.map((r) => JSON.stringify(r)).join("\n");
  fs.writeFileSync(FILE, out.map((r) => JSON.stringify(r)).join("\n") + "\n" + (rest ? rest + "\n" : ""), "utf8");
  console.log(`적용 전 요약 호출 ${out.length}회를 넣었어요 (${out[0]?.at?.slice(0, 10)} ~ ${out.at(-1)?.at?.slice(0, 10)}).`);
  process.exit(0);
}

const rows = readRows();
if (!rows.length) { console.log("기록이 없어요. 먼저 node tools/token-report.mjs --baseline 을 실행해 주세요."); process.exit(0); }
const total = (r) => r.input + r.cacheWrite + r.cacheRead + r.output;
const fmt = (n) => Math.round(n).toLocaleString("ko-KR");
const groups = new Map();
for (const r of rows) { const k = `${r.mode}|${r.kind}`; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(r); }
console.log("구분            호출  메일  호출당 합계  (새 입력 / 캐시 읽기 / 출력)   메일당 합계  평균 턴");
for (const [k, arr] of [...groups.entries()].sort()) {
  const [mode, kind] = k.split("|");
  const n = arr.length, mails = arr.reduce((s, r) => s + (r.mails || 0), 0), sum = arr.reduce((s, r) => s + total(r), 0);
  const avg = (f) => arr.reduce((s, r) => s + f(r), 0) / n;
  const label = `${mode === "before" ? "적용 전" : "적용 후"} ${kind === "summary" ? "요약" : "초안"}`;
  console.log(`${label.padEnd(12)} ${String(n).padStart(5)} ${String(mails).padStart(5)}  ${fmt(sum / n).padStart(10)}  (${fmt(avg((r) => r.input + r.cacheWrite))} / ${fmt(avg((r) => r.cacheRead))} / ${fmt(avg((r) => r.output))})` +
    `   ${mails ? fmt(sum / mails).padStart(9) : "        -"}  ${avg((r) => r.turns || 0).toFixed(1)}`);
}
// 날짜별(최근 14일): 하루 합계
const days = new Map();
for (const r of rows) {
  const d = new Date(new Date(r.at).getTime() + 9 * 3600e3).toISOString().slice(0, 10);
  const x = days.get(d) || { before: 0, lean: 0, calls: 0, mails: 0 }; x[r.mode] += total(r); x.calls++; x.mails += r.mails || 0; days.set(d, x);
}
console.log("\n날짜        호출  메일   적용 전 합계   적용 후 합계");
for (const [d, x] of [...days.entries()].sort().slice(-14)) console.log(`${d}  ${String(x.calls).padStart(4)} ${String(x.mails).padStart(5)}  ${fmt(x.before).padStart(12)}  ${fmt(x.lean).padStart(12)}`);
