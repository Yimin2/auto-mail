// 주간 업무보고 초안: 날짜 계산·자료 정리·Claude 답 정리·칸 글자 만들기 (토큰·파일 입출력 없음, 시험 가능)
import { sentLines } from "./sent.mjs";
const pad = (n) => String(n).padStart(2, "0");
const WD = ["일", "월", "화", "수", "목", "금", "토"];
export const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const dot = (d) => `${d.getFullYear()}.${pad(d.getMonth() + 1)}.${pad(d.getDate())}`;
const addDays = (d, n) => { const x = new Date(d.getFullYear(), d.getMonth(), d.getDate()); x.setDate(x.getDate() + n); return x; };

// 보고서 날짜(그 주 월요일): 금·토·일에 만들면 다음 주 월요일, 월~목이면 이번 주 월요일
export function reportMonday(now = new Date()) {
  const day = now.getDay();
  if (day === 0) return addDays(now, 1);
  if (day >= 5) return addDays(now, 8 - day);
  return addDays(now, 1 - day);
}
// 진행 업무 = 보고서 월요일 전 주(월~일), 진행 예정 = 보고서 주(월~일)
export function periods(monday) {
  const ds = addDays(monday, -7), de = addDays(monday, -1), ps = monday, pe = addDays(monday, 6);
  return { monday: ymd(monday), done: [ymd(ds), ymd(de)], plan: [ymd(ps), ymd(pe)],
    doneLabel: `[${dot(ds)} - ${dot(de)}]\n진행 업무`, planLabel: `[${dot(ps)} - ${dot(pe)}]\n진행 예정 업무`,
    fileName: (user) => `업무보고_${dot(monday)}_${user}.xlsx` };
}

// 양식의 칸: 진행/예정 × PGM·Infra·ETC, 기타
export const CELLS = { done: { pgm: "D4", infra: "D5", etc: "D6" }, plan: { pgm: "D7", infra: "D8", etc: "D9" }, misc: "D10", doneLabel: "B4", planLabel: "B7" };
const KEYS = ["pgm", "infra", "etc"];

// 지난 보고서 한 장(본인 시트 글자)을 프롬프트용 글로
export function reportToText(name, cells) {
  const c = (k) => String(cells[k] || "").replace(/\r\n/g, "\n").trim() || "(비어 있음)";
  return `### ${name}\n${c("B4").replace(/\n/g, " ")}\n[PGM]\n${c("D4")}\n[Infra]\n${c("D5")}\n[ETC]\n${c("D6")}\n${c("B7").replace(/\n/g, " ")}\n[PGM]\n${c("D7")}\n[Infra]\n${c("D8")}\n[ETC]\n${c("D9")}\n[기타]\n${c("D10")}`;
}

// 기간 안의 메일·할 일을 한 줄씩 (광고성 메일은 뺌)
export function weekMaterial({ mails = [], marks = {}, sent = [], from, to }) {
  const inRange = (d) => d && d >= from && d <= to;
  const done = marks.done || {}, mine = marks.mine || {};
  const kday = (iso) => { const d = new Date(iso); return ymd(d); };
  const wd = (s) => WD[new Date(s + "T00:00:00").getDay()];
  const lines = [];
  for (const m of mails) {
    if (!inRange(m.date) || m.category === "promo") continue;
    const tasks = [].concat(m.tasks || [], ((marks.custom || {})[m.id] || []).map((t) => ({ ...t, kind: "mine" })));
    const t = tasks.map((x) => {
      const isMine = x.kind !== "watch" || mine[x.id];
      const st = done[x.id] ? `완료 ${kday(done[x.id]).slice(5)}` : "남음";
      return `${isMine ? "할 일" : "지켜볼 일"}[${st}] ${x.text}${x.due ? ` (마감 ${x.due.slice(5)})` : ""}`;
    });
    lines.push(`- ${m.date.slice(5)} (${wd(m.date)}) ${m.time || ""} | ${m.subject} | ${m.from || ""} | 내 위치 ${m.role || "?"} | ${m.oneLine || ""}${t.length ? " | " + t.join(" / ") : ""}`);
  }
  // 대시보드에 직접 남긴 할 일: 기간 안에 끝낸 것과 아직 남은 것
  const own = [].concat(marks.own || []).map((o) => {
    const d = done[o.id];
    if (d && !inRange(kday(d))) return null;
    return `- ${d ? `[완료 ${kday(d).slice(5)}]` : "[남음]"} ${o.text}${o.due ? ` (마감 ${o.due.slice(5)})` : ""}`;
  }).filter(Boolean);
  // 대시보드 '한 일 기록': 기간 안의 것 (가장 확실한 근거)
  const log = [].concat(marks.worklog || []).filter((w) => w && inRange(w.date) && String(w.text || "").trim())
    .sort((a, b) => a.date.localeCompare(b.date)).map((w) => `- ${w.date.slice(5)} (${wd(w.date)}) ${String(w.text).trim().slice(0, 160)}`);
  return { mails: lines, own, log, sent: sentLines(sent, from, to) };
}

// Claude 답(JSON) → 초안 구조. 항목: { text, why, on }
const clean = (s, n) => String(s || "").replace(/\s+/g, " ").trim().slice(0, n);
// 날짜는 회의 묶음에만 붙인다. 그 밖의 항목 앞 "2026.12.07 (월)" 같은 날짜는 뗀다
const LEAD_DATE = /^\s*(?:\d{4}[.\-/])?\d{1,2}[.\-/]\d{1,2}\.?\s*(?:\([월화수목금토일]\))?\s*/;
function groups(v) {
  return [].concat(v || []).map((g) => {
    const title = clean(g && g.title, 30), meeting = /회의|미팅/.test(title);
    return {
      title,
      items: [].concat((g && g.items) || []).map((i) => (typeof i === "string" ? { text: i } : i || {})).map((i) => { const t = clean(i.text, 160); return { text: meeting ? t : t.replace(LEAD_DATE, "").trim(), why: clean(i.why, 160), on: i.on !== false }; }).filter((i) => i.text),
    };
  }).filter((g) => g.items.length);
}
export function parseDraft(text) {
  const s = String(text || "").replace(/```[a-z]*\n?|```/g, "").trim();
  const a = s.indexOf("{"), b = s.lastIndexOf("}");
  if (a < 0 || b <= a) throw new Error("JSON 이 없어요");
  const j = JSON.parse(s.slice(a, b + 1));
  const sect = (o) => Object.fromEntries(KEYS.map((k) => [k, groups(o && o[k])]));
  return { done: sect(j.done), plan: sect(j.plan), misc: groups(j.misc), notes: [].concat(j.notes || []).map((x) => clean(x, 200)).filter(Boolean).slice(0, 6) };
}

// 칸에 들어갈 글자: "제목\n- 항목\n- 항목\n\n제목\n- 항목" (켜진 항목만). 빈 칸은 진행 예정 PGM 만 "-"
// plain: 제목 없는 묶음은 "-" 없이 문장만 (기타 칸 — 지난 보고서들이 그렇게 씀)
export function cellText(gs, { emptyDash = false, plain = false } = {}) {
  const parts = [].concat(gs || []).map((g) => { const items = g.items.filter((i) => i.on !== false && i.text.trim()); if (!items.length) return ""; const bare = plain && !String(g.title || "").trim(); return (g.title ? g.title + "\n" : "") + items.map((i) => (bare ? "" : "- ") + i.text.trim()).join("\n"); }).filter(Boolean);
  return parts.length ? parts.join("\n\n") : emptyDash ? "-" : "";
}
// 초안 → { 칸: 글자 }
export function draftCells(draft, labels) {
  const out = { [CELLS.doneLabel]: labels.doneLabel, [CELLS.planLabel]: labels.planLabel, [CELLS.misc]: cellText(draft.misc, { plain: true }) };
  for (const k of KEYS) { out[CELLS.done[k]] = cellText(draft.done[k]); out[CELLS.plan[k]] = cellText(draft.plan[k], { emptyDash: k === "pgm" }); }
  return out;
}
