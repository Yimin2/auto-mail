// 메일 요약 데이터 저장 + 대시보드(dashboard.html) 생성 · 웹 공통 디자인 시스템 적용
//   node build.js ingest <claude출력.txt> <pending.json>   요약 결과를 data/mails.json 에 추가하고 대시보드 생성
//   node build.js render                                   대시보드만 다시 생성
const fs = require("fs");
const path = require("path");

// AUTOMAIL_ROOT: 테스트에서 데이터 폴더를 따로 쓰기 위한 값 (평소에는 이 파일이 있는 폴더)
const ROOT = (process.env.AUTOMAIL_ROOT || __dirname).replace(/\\/g, "/");
const CFG = JSON.parse(fs.readFileSync(`${ROOT}/config.json`, "utf8").replace(/^﻿/, "")); // 개인 설정(그룹웨어 주소 등)
const GW = String(CFG.gwHost || "").replace(/\/$/, "");
const DATA = `${ROOT}/data/mails.json`;
const OUT = `${ROOT}/dashboard.html`;
const DS = `${__dirname.replace(/\\/g, "/")}/ds`;
const KEEP_DAYS = 45;

const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, "utf8").replace(/^\uFEFF/, "")); } catch { return d; } };
// 읽음 확인(수신 확인) 메일: 반복 메일 묶음에 넣지 않는다
const isReceipt = (subject) => /^\s*(수신\s*확인\s*(\(읽음\))?|읽음|read)\s*:/i.test(String(subject || ""));
const idOf = (dir) => path.basename(String(dir || "")).replace(/[^\w가-힣-]/g, "_").slice(0, 80);

// 요약은 지우지 않는다: 45일 지난 요약은 data/archive/YYYY-MM.json 으로 옮기고,
// 아직 할 일이 남아 있을 수 있는 메일(할 일이 있는 메일)은 대시보드에 남긴다.
// 실제 체크 여부는 브라우저에 있으므로, 할 일이 있는 메일은 180일까지 대시보드에 둔다.
const ARCHIVE = `${ROOT}/data/archive`;
const RECENT_MAP = `${ROOT}/recent-map.json`; // 요약 지침의 "최근 메일" 짧은 번호 -> 메일 id
const KEEP_TASK_DAYS = 180;
function archiveOld(list) {
  const now = Date.now(), keep = [], move = {};
  const done = (readJson(`${ROOT}/data/marks.json`, {}).done) || {}; // 대시보드 체크 기록(브리핑 때 갱신)
  for (const m of list) {
    const age = (now - new Date(m.date || m.addedAt).getTime()) / 86400e3;
    const hasTask = (m.tasks || []).some((t) => !done[t.id] && !t.superseded); // 아직 끝내지 않은 할 일이 있을 때만 오래 둔다
    if (age < KEEP_DAYS || (hasTask && age < KEEP_TASK_DAYS)) keep.push(m);
    else (move[String(m.date || m.addedAt).slice(0, 7)] ||= []).push(m);
  }
  for (const [ym, ms] of Object.entries(move)) {
    fs.mkdirSync(ARCHIVE, { recursive: true });
    const f = `${ARCHIVE}/${ym}.json`;
    const old = readJson(f, []);
    const map = new Map(old.map((x) => [x.id, x]));
    for (const m of ms) map.set(m.id, m);
    fs.writeFileSync(f, JSON.stringify([...map.values()].sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time)), null, 1), "utf8");
  }
  return keep;
}

// Claude 요약 답 읽기. 배열 전체가 JSON 으로 안 읽히면 메일(객체)마다 따로 읽어 한 통이 깨져도 나머지는 살린다.
// 흔한 섞임: 값 자리에 들어간 자바스크립트(["r28"].map(function(x){...})) → 배열만 남긴다
// 문자열 안에 그대로 들어간 탭·줄바꿈 같은 제어 문자를 이스케이프 (첨부 표 글을 그대로 옮겨 적을 때 생김)
function escCtlInStrings(s) {
  let out = "", inStr = false, esc = false;
  for (const ch of s) {
    if (inStr) {
      if (esc) esc = false; else if (ch === "\\") esc = true; else if (ch === '"') inStr = false;
      else if (ch < " ") { out += ch === "\n" ? "\\n" : ch === "\r" ? "\\r" : ch === "\t" ? "\\t" : "\\u" + ch.charCodeAt(0).toString(16).padStart(4, "0"); continue; }
    } else if (ch === '"') inStr = true;
    out += ch;
  }
  return out;
}
function parseSummary(raw) {
  const r0 = String(raw || "").replace(/^\uFEFF/, "").replace(/```(?:json)?/g, "");
  const st0 = r0.indexOf("[{") >= 0 ? r0.indexOf("[{") : r0.indexOf("["); // 앞에 경고 문구가 섞여도 JSON 배열 시작부터 읽기
  if (st0 < 0) return null;
  const s = escCtlInStrings(r0.slice(st0)), st = 0;
  let list = null;
  try { const p = JSON.parse(s.slice(st, s.lastIndexOf("]") + 1)); if (Array.isArray(p)) list = p; } catch {}
  if (!list) {
    list = [];
    let depth = 0, inStr = false, esc = false, from = -1;
    for (let i = st + 1; i < s.length; i++) {
      const ch = s[i];
      if (inStr) { if (esc) esc = false; else if (ch === "\\") esc = true; else if (ch === '"') inStr = false; continue; }
      if (ch === '"') inStr = true;
      else if (ch === "{") { if (depth++ === 0) from = i; }
      else if (ch === "}" && depth > 0 && --depth === 0 && from >= 0) {
        const t = s.slice(from, i + 1); from = -1;
        let o = null;
        try { o = JSON.parse(t); } catch { try { o = JSON.parse(t.replace(/\]\s*\.\s*map\s*\(\s*function[\s\S]*?\}\s*\)/g, "]")); } catch {} }
        if (o && typeof o === "object" && !Array.isArray(o)) list.push(o);
      }
    }
  }
  for (const m of list) if (m && Array.isArray(m.related)) m.related = m.related.map((r) => (typeof r === "string" ? { id: r } : r)).filter((r) => r && typeof r === "object");
  return list.length ? list : null;
}

function ingest(rawFile, pendingFile) {
  const raw = fs.readFileSync(rawFile, "utf8").replace(/^\uFEFF/, "");
  const pending = [].concat(readJson(pendingFile, []));
  const pendIds = new Set(pending.map((p) => idOf(p.dir)));
  let parsed = parseSummary(raw);
  if (parsed) parsed = parsed.filter((m) => m && m.dir && (!pendIds.size || pendIds.has(idOf(m.dir))));
  if (parsed && !parsed.length) parsed = null;
  const gotIds = new Set((parsed || []).map((m) => idOf(m.dir)));
  const missed = pending.filter((p) => !gotIds.has(idOf(p.dir))); // 요약을 못 받은 메일 (다음 실행에 한 번 더 요약)

  const mails = readJson(DATA, []);
  const byId = new Map(mails.map((m) => [m.id, m]));
  const now = new Date().toISOString();
  const urlOf = new Map(pending.map((p) => [idOf(p.dir), p.openUrl || null]));
  const roleOf = new Map(pending.map((p) => [idOf(p.dir), p.role || null]));
  const riskOf = new Map(pending.map((p) => [idOf(p.dir), p.risk || null])); // 규칙 기반 보안 검사 결과
  const addrOfId = new Map(pending.map((p) => [idOf(p.dir), p.fromAddr || null])); // 보낸 주소(판정 기록 찾기용)
  const knownIds = new Set([...byId.keys(), ...allMails().map((m) => m.id)]); // threadOf·related 가 가리킬 수 있는 메일
  const rmap = readJson(RECENT_MAP, {}), ref = (x) => (x == null ? x : rmap[String(x)] || String(x)); // r번호 -> 메일 id
  if (parsed) for (const m of parsed) {
    if (m.threadOf) m.threadOf = ref(m.threadOf);
    if (Array.isArray(m.related)) for (const r of m.related) if (r) r.id = ref(r.id);
    if (m.series && Array.isArray(m.series.backfill)) for (const b of m.series.backfill) if (b) b.id = ref(b.id);
  }
  const flagNow = readJson(`${ROOT}/data/marks.json`, {}).flag || {}, allNow = allMails();
  for (const p of pending) if (knownSafeRisk({ ...p, id: idOf(p.dir) }, allNow, flagNow)) riskOf.set(idOf(p.dir), { level: "mid", known: true, reasons: p.risk.reasons });
  const kindOf = (t, role) => t.kind === "mine" || t.kind === "watch" ? t.kind : (role && role !== "수신" ? "watch" : "mine");
  if (parsed) {
    for (const m of parsed) {
      const id = idOf(m.dir);
      byId.set(id, {
        id, date: m.date, time: m.time, subject: m.subject, from: m.from, url: urlOf.get(id) || m.url || null, dir: m.dir || null,
        category: m.category === "promo" ? "promo" : "work",
        importance: ["high", "mid", "low"].includes(m.importance) ? m.importance : "mid",
        oneLine: m.oneLine || "", points: m.points || [], attachments: m.attachments || [],
        role: roleOf.get(id) || null, fromAddr: addrOfId.get(id) || null,
        risk: riskOf.get(id) || null,
        tasks: (m.tasks || []).map((t, i) => ({ id: `${id}#${i}`, text: t.text, due: t.due || null,
          kind: kindOf(t, roleOf.get(id)), owner: t.owner ? String(t.owner).slice(0, 40) : null, source: t.source && typeof t.source === "object" ? {
          file: String(t.source.file || "").slice(0, 120) || null, where: t.source.where ? String(t.source.where).slice(0, 60) : null,
          quote: t.source.quote ? String(t.source.quote).slice(0, 200) : null, why: t.source.why ? String(t.source.why).slice(0, 300) : null } : null })),
        warning: (riskOf.get(id) && riskOf.get(id).known && m.warning && !KEEP_WARN.test(m.warning) ? null : m.warning) || (riskOf.get(id) && riskOf.get(id).level === "high" ? "피싱 의심: " + riskOf.get(id).reasons.join(", ") : null), addedAt: now,
        threadNew: (m.threadNew || []).map((c) => String(c).slice(0, 120)).slice(0, 4),
        threadSum: (Array.isArray(m.threadSum) ? m.threadSum : []).map((c) => String(c).replace(/\s+/g, " ").trim().slice(0, 100)).filter(Boolean).slice(0, 5), // 대화 전체 정리(회신 결과 모음)
        replyAsk: m.category !== "promo" && m.replyAsk && typeof m.replyAsk === "object" ? { due: /^\d{4}-\d{2}-\d{2}$/.test(String(m.replyAsk.due || "")) ? String(m.replyAsk.due) : null, what: String(m.replyAsk.what || "").slice(0, 60) || null } : null, // 나에게 회신을 요청함
        event: m.event && typeof m.event === "object" && /^\d{4}-\d{2}-\d{2}$/.test(String(m.event.date || "")) ? { title: String(m.event.title || m.subject || "").slice(0, 80), date: String(m.event.date),
          start: /^\d{2}:\d{2}$/.test(String(m.event.start || "")) ? String(m.event.start) : null, end: /^\d{2}:\d{2}$/.test(String(m.event.end || "")) ? String(m.event.end) : null, place: m.event.place ? String(m.event.place).slice(0, 80) : null } : null, // 캘린더에 넣을 일정
        reply: m.category !== "promo" && typeof m.reply === "string" && m.reply.trim() ? m.reply.trim().slice(0, 3000) : null, // 답장 초안 (평문, 줄바꿈 포함)
        // 본문에 인용된 이전 메일(받은편지함에 없는 내 답장 등) · 같은 대화로 이어지는 예전 메일 · 관련 있는 다른 대화
        quoted: (Array.isArray(m.quoted) ? m.quoted : []).filter((q) => q && /^\d{4}-\d{2}-\d{2}$/.test(String(q.date || ""))).slice(0, 6).map((q) => ({
          date: String(q.date), time: /^\d{2}:\d{2}$/.test(String(q.time || "")) ? String(q.time) : null, from: String(q.from || "").slice(0, 40), oneLine: String(q.oneLine || "").slice(0, 80) })),
        threadOf: m.threadOf && knownIds.has(String(m.threadOf)) && String(m.threadOf) !== id ? String(m.threadOf) : null,
        related: (Array.isArray(m.related) ? m.related : []).filter((r) => r && knownIds.has(String(r.id)) && String(r.id) !== id).slice(0, 3)
          .map((r) => ({ id: String(r.id), why: r.why ? String(r.why).slice(0, 80) : null })),
        series: m.series && m.series.name && !isReceipt(m.subject) ? { name: String(m.series.name).slice(0, 40), issue: m.series.issue ? String(m.series.issue).slice(0, 30) : null,
          changes: (m.series.changes || []).map((c) => String(c).slice(0, 120)).slice(0, 4), compared: m.series.compared === true || m.series.compared === "true" } : null,
      });
    }
  }
  // 요약을 못 받은 메일도 목록에는 남긴다(원문 대신 안내만). 다시 요약하면 같은 id 로 덮어쓴다
  for (const p of missed) {
    const id = idOf(p.dir), risk = riskOf.get(id);
    byId.set(id, {
      id, date: String(p.when || "").slice(0, 10), time: String(p.when || "").slice(11, 16), subject: p.subject, from: p.from, url: p.openUrl || null, dir: p.dir || null,
      importance: "mid", oneLine: "요약을 만들지 못했어요. 그룹웨어에서 원문을 확인해 주세요.", points: [], attachments: [],
      role: roleOf.get(id) || null, fromAddr: addrOfId.get(id) || null, risk: risk || null,
      tasks: [], warning: risk && risk.level === "high" ? "피싱 의심: " + risk.reasons.join(", ") : null, addedAt: now, summaryFailed: true,
    });
  }
  // 낡은 할 일 표시: Claude 가 supersedes 로 지목한 앞선 대화의 할 일을 "변경됨"으로 (목록·숫자·알림에서 빠짐)
  if (parsed) for (const m of parsed) {
    for (const s of m.supersedes || []) {
      const tid = s && s.taskId; if (!tid) continue;
      const owner = byId.get(String(tid).split("#")[0]);
      const t = owner && (owner.tasks || []).find((x) => x.id === tid);
      if (t && !t.superseded) t.superseded = { by: idOf(m.dir), why: s.why ? String(s.why).slice(0, 160) : null, at: now };
    }
  }
  // 반복 메일 소급 묶기: Claude 가 backfill 로 지목한 예전 메일에 같은 묶음 이름을 붙인다
  if (parsed) for (const m of parsed) {
    const name = m.series && m.series.name;
    for (const b of (name && m.series.backfill) || []) {
      const old = byId.get(b && b.id);
      if (old && !(old.series && old.series.name) && !isReceipt(old.subject)) old.series = { name: String(name).slice(0, 40), issue: b.issue ? String(b.issue).slice(0, 30) : null, changes: [] };
    }
  }
  fs.mkdirSync(path.dirname(DATA), { recursive: true });
  fs.writeFileSync(DATA, JSON.stringify(archiveOld([...byId.values()]), null, 1), "utf8");
  // 알림용 요약: 광고(피싱 경고 없는 promo)는 알림에서 뺀다
  const added = pending.length ? pending.map((p) => byId.get(idOf(p.dir))) : (parsed || []).map((m) => byId.get(idOf(m.dir)));
  const isPromo = (m) => m && m.category === "promo" && !m.warning;
  fs.writeFileSync(`${ROOT}/last-ingest.json`, JSON.stringify({
    work: added.filter((m) => m && !isPromo(m)).map((m) => m.subject),
    promo: added.filter(isPromo).length,
    // 경고 알림·그룹웨어 미확인 유지용
    danger: added.filter((m) => m && m.warning).map((m) => m.subject),
    dangerUnids: added.filter((m) => m && m.warning).map((m) => (String(m.url || "").match(/\/0\/([0-9A-Fa-f]{32})/) || [])[1]).filter(Boolean),
    tasks: added.filter((m) => m && !isPromo(m)).reduce((n, m) => n + (m.tasks || []).filter((t) => t.kind !== "watch").length, 0),
    missed: missed.map((p) => p.dir), // 요약을 못 받은 메일 폴더 (run.mjs 가 한 번 더 요약)
  }), "utf8");
  console.log(parsed ? `ok ${parsed.length}${missed.length ? ` missed ${missed.length}` : ""}` : "fallback");
}

// 대화(스레드) 묶음: 제목에서 Re:/RE:/FW:/Fwd:/회신/전달 을 떼고 같은 제목끼리 묶는다 (토큰 사용 없음)
function threadKey(subject) {
  let s = String(subject || "");
  for (let i = 0; i < 20; i++) {
    const t = s.replace(/^\s*(\[(re|fw|fwd)\]|(re|fw|fwd|회신|답장|전달)\s*(\[\d+\])?\s*:)\s*/i, "");
    if (t === s) break;
    s = t;
  }
  return s.replace(/\s+/g, " ").trim().toLowerCase();
}
const isReply = (subject) => threadKey(subject) !== String(subject || "").replace(/\s+/g, " ").trim().toLowerCase();
// 같은 대화: 머리말을 뗀 제목이 같거나, Claude 가 인용 원문을 보고 threadOf 로 이은 메일. 한 통짜리 대화도 돌려준다(인용된 이전 메일을 보여 주려고)
function threadGroups() {
  // 반복 메일은 반복 메일 칸에서 묶는다. 단 회신(Re:)이거나 다른 메일과 같은 대화로 이어진 메일은 반복 메일로 분류됐어도 대화로 묶는다
  const all0 = allMails(), linked = new Set(all0.map((m) => m.threadOf).filter(Boolean));
  const list = all0.filter((m) => !(m.series && m.series.name && !isReceipt(m.subject)) || isReply(m.subject) || m.threadOf || linked.has(m.id));
  const byId = new Map(list.map((m) => [m.id, m])), parent = new Map(list.map((m) => [m.id, m.id]));
  const find = (x) => { while (parent.get(x) !== x) { parent.set(x, parent.get(parent.get(x))); x = parent.get(x); } return x; };
  const union = (a, b) => { if (byId.has(a) && byId.has(b)) parent.set(find(a), find(b)); };
  const firstBySubject = new Map();
  for (const m of list) {
    const k = threadKey(m.subject);
    if (k) { if (firstBySubject.has(k)) union(m.id, firstBySubject.get(k)); else firstBySubject.set(k, m.id); }
    if (m.threadOf) union(m.id, m.threadOf);
  }
  const g = new Map();
  for (const m of list) { const r = find(m.id); if (!g.has(r)) g.set(r, []); g.get(r).push(m); }
  for (const arr of g.values()) arr.sort((a, b) => (b.date + b.time).localeCompare(a.date + a.time));
  return g;
}
// 요약 지침에 넣을 "앞선 대화" (이번에 요약할 답장 메일의 이전 메일들)
function threadContext(pendingFile) {
  const pending = [].concat(readJson(pendingFile, []));
  const all = allMails();
  const out = [];
  for (const p of pending) {
    if (!isReply(p.subject)) continue;
    const k = threadKey(p.subject);
    const prev = all.filter((m) => threadKey(m.subject) === k).sort((a, b) => (b.date + b.time).localeCompare(a.date + a.time)).slice(0, 12); // 대화 정리(threadSum)를 하려면 회신을 넉넉히
    if (!prev.length) continue;
    out.push(`- 대상: ${p.dir}\n` + prev.map((m) => `  · ${m.date} ${m.time} ${m.from}: ${m.oneLine} | ${(m.points || []).slice(0, 3).join(" / ")}` +
      (m.tasks || []).filter((t) => !t.superseded).map((t) => `\n    할 일 [${t.id}] ${t.text}${t.due ? ` (마감 ${t.due})` : ""}`).join("")).join("\n"));
  }
  console.log(out.length ? out.join("\n") : "(없음)");
}

// 요약 지침에 넣을 "최근 메일" (같은 대화 잇기 threadOf · 관련 대화 related 의 후보)
function recentContext() {
  // 같은 대화 잇기(threadOf)·관련 대화(related)·반복 메일 소급(backfill) 후보를 한 목록으로
  const cut = new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10);
  const list = readJson(DATA, []).filter((m) => m.date >= cut && m.category !== "promo" && !isReceipt(m.subject))
    .sort((a, b) => (b.date + b.time).localeCompare(a.date + a.time)).slice(0, 60);
  // 메일 id 는 제목을 그대로 담아 길어서, 짧은 번호(r1, r2 …)로 주고 ingest 때 recent-map.json 으로 되돌린다
  fs.writeFileSync(RECENT_MAP, JSON.stringify(Object.fromEntries(list.map((m, i) => [`r${i + 1}`, m.id]))), "utf8");
  console.log(list.length ? list.map((m, i) => {
    const tag = m.series && m.series.name ? ` [묶음: ${m.series.name}]` : "";
    return `- r${i + 1} | ${m.date} ${m.time} | ${nameOf(m.from)} | ${m.subject}${tag} | ${m.oneLine}`;
  }).join("\n") : "(없음)");
}

// 요약 지침에 넣을 "보낸 사람 판정 기록": 같은 보낸 사람의 예전 경고 메일을 사용자가 정상/위험으로 판정한 기록
// 주소가 양쪽에 있으면 주소로, 예전 메일에 주소가 없으면 이름으로 찾는다(이름만 같으면 그렇게 밝힌다)
const addrOf = (s) => ((String(s || "").match(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/i) || [])[0] || "").toLowerCase() || null;
const nameOf = (s) => String(s || "").split("·")[0].replace(/"/g, "").trim();
function senderContext(pendingFile) {
  const pending = [].concat(readJson(pendingFile, []));
  const flag = readJson(`${ROOT}/data/marks.json`, {}).flag || {};
  const all = allMails(), out = [];
  for (const p of pending) {
    const pa = p.fromAddr || addrOf(p.from), pn = nameOf(p.from);
    const same = all.filter((m) => {
      if (m.dir && m.dir === p.dir) return false;
      const ma = m.fromAddr || addrOf(m.from);
      return pa && ma ? ma === pa : !!pn && nameOf(m.from) === pn;
    });
    const judged = same.filter((m) => m.warning && flag[m.id] && flag[m.id].v).sort((a, b) => (b.date + b.time).localeCompare(a.date + a.time)).slice(0, 5);
    if (!judged.length) continue;
    const known = knownSafeRisk({ ...p, id: idOf(p.dir) }, all, flag);
    out.push(`- 대상: ${p.dir}\n  보낸 사람: ${pn}${pa ? ` <${pa}>` : ""} · 예전 메일 ${same.length}통\n` + judged.map((m) => {
      const ma = m.fromAddr || addrOf(m.from);
      return `  · ${m.date} "${m.subject}" — 그때 경고: ${String(m.warning).slice(0, 100)} → 사용자 판정: ${flag[m.id].v === "safe" ? "정상(의심 해제)" : "위험"}` +
        ` (${pa && ma ? "보낸 주소 같음" : "이름만 같음, 주소 확인 못 함"})`;
    }).join("\n") + (known ? "\n  → 이번 메일의 자동 보안 검사 이유는 사용자가 예전에 정상으로 판정한 이유와 같다. 그 이유만으로는 warning 을 붙이지 마라." : ""));
  }
  console.log(out.length ? out.join("\n") : "(없음)");
}

// 같은 보낸 사람의 예전 메일을 사용자가 '정상(의심 해제)'으로 판정했고, 이번 자동 보안 검사 이유가 그때 이유와 모두 같으면 true
// (예: 거래처 서명의 링크 글자와 실제 주소가 다름). 그 보낸 사람을 '위험'으로 판정한 적이 있으면 false
function knownSafeRisk(mail, all, flag) {
  const r = mail.risk; if (!r || r.level !== "high" || !(r.reasons || []).length) return false;
  const pa = mail.fromAddr || addrOf(mail.from), pn = nameOf(mail.from), mid = mail.id || idOf(mail.dir);
  const same = all.filter((m) => {
    if (m.id === mid) return false;
    const ma = m.fromAddr || addrOf(m.from);
    return pa && ma ? ma === pa : !!pn && nameOf(m.from) === pn;
  });
  if (same.some((m) => flag[m.id] && flag[m.id].v === "danger")) return false;
  const ok = new Set(same.filter((m) => flag[m.id] && flag[m.id].v === "safe" && m.risk).flatMap((m) => m.risk.reasons || []));
  return r.reasons.every((x) => ok.has(x));
}
const KEEP_WARN = /이전에 정상으로 확인한|이전에 위험으로/; // 해제한 보낸 사람이라도 AI 가 새 위험을 찾아 붙인 경고는 남긴다
// 반복 메일 묶음: 대시보드 데이터 + 월별 보관 파일 전체에서 모은다
function allMails() {
  const list = [...readJson(DATA, [])];
  try { for (const f of fs.readdirSync(ARCHIVE)) if (f.endsWith(".json")) list.push(...readJson(`${ARCHIVE}/${f}`, [])); } catch {}
  return list;
}
function seriesGroups() {
  const g = new Map();
  for (const m of allMails()) {
    const name = m.series && m.series.name;
    if (!name || isReceipt(m.subject)) continue; // 예전에 묶인 수신 확인 메일도 빼고 보여 준다
    if (!g.has(name)) g.set(name, []);
    g.get(name).push(m);
  }
  for (const arr of g.values()) arr.sort((a, b) => (b.date + b.time).localeCompare(a.date + a.time));
  return g;
}
// 요약 지침에 넣을 "알고 있는 묶음" (묶음별 직전 회차, 최근 것 20개)
// 요약 지침에 넣을 "알고 있는 묶음": 이름 목록은 전부, 회차 기록(최근 5회차)은 이번 메일과 관련 있어 보이는 묶음만
// 관련: 보낸 사람이 같거나, 숫자·날짜를 뺀 제목 낱말이 절반 이상 겹치거나, 일감 번호(#1234)가 같음
const subjWords = (s) => new Set(String(s || "").toLowerCase().replace(/^\s*((re|fw|fwd|회신|답장|전달)\s*:\s*)+/i, "")
  .replace(/[0-9]+/g, " ").split(/[^0-9a-z가-힣]+/).filter((w) => w.length >= 2));
const ticketNos = (s) => new Set(String(s || "").match(/#\d{3,}/g) || []);
function seriesRelevant(arr, chunk) {
  return chunk.some((c) => {
    const cn = nameOf(c.from), cw = subjWords(c.subject), ct = ticketNos(c.subject);
    return arr.slice(0, 10).some((m) => {
      if (cn && nameOf(m.from) === cn) return true;
      if ([...ticketNos(m.subject)].some((t) => ct.has(t))) return true;
      const mw = subjWords(m.subject); if (!cw.size || !mw.size) return false;
      const hit = [...cw].filter((w) => mw.has(w)).length;
      return hit / Math.min(cw.size, mw.size) >= 0.5;
    });
  });
}
function seriesContext(chunkFile) {
  const chunk = chunkFile ? [].concat(readJson(chunkFile, [])) : [];
  const g = [...seriesGroups().entries()].sort((a, b) => (b[1][0].date + b[1][0].time).localeCompare(a[1][0].date + a[1][0].time)).slice(0, 30);
  if (!g.length) { console.log("(아직 없음)"); return; }
  const out = [];
  for (const [name, arr] of g) {
    const head = `- 묶음: ${name} (${arr.length}회차, 최근 ${arr[0].date} · ${nameOf(arr[0].from)} · ${arr[0].subject})`;
    if (!chunkFile || seriesRelevant(arr, chunk)) {
      out.push(head + "\n" + arr.slice(0, 5).map((m) => `  · ${(m.series && m.series.issue) || "-"} (${m.date} ${m.time}) | ${m.oneLine}\n    핵심: ${(m.points || []).slice(0, 5).join(" / ")}`).join("\n"));
    } else out.push(head + " — 회차 기록 생략(이번 메일과 관련 없어 보임)");
  }
  console.log(out.join("\n"));
}

// 수신 확인(읽음) 메일은 Claude 없이 저장 (자동 보안 검사가 "위험"이면 요약으로 보냄)
// 출력 마지막 줄: {"done": [처리한 dir...]}
function ingestReceipts(pendingFile) {
  const pending = [].concat(readJson(pendingFile, []));
  const list = pending.filter((p) => isReceipt(p.subject) && !(p.risk && p.risk.level === "high"));
  if (!list.length) { console.log(JSON.stringify({ done: [] })); return; }
  const mails = readJson(DATA, []), byId = new Map(mails.map((m) => [m.id, m])), now = new Date().toISOString();
  for (const p of list) {
    const id = idOf(p.dir), orig = String(p.subject).replace(/^\s*(수신\s*확인\s*(\(읽음\))?|읽음|read)\s*:\s*/i, "").trim();
    byId.set(id, { id, date: String(p.when || "").slice(0, 10), time: String(p.when || "").slice(11, 16), subject: p.subject, from: p.from || "",
      fromAddr: p.fromAddr || null, url: p.openUrl || null, dir: p.dir || null, category: "work", importance: "low",
      oneLine: `"${orig}" 메일을 ${nameOf(p.from) || "받는 사람"} 님이 읽었어요`.slice(0, 120), points: [], attachments: [], role: p.role || null,
      risk: p.risk || null, tasks: [], warning: null, receipt: true, addedAt: now, threadNew: [], quoted: [], threadOf: null, related: [], series: null });
  }
  fs.mkdirSync(path.dirname(DATA), { recursive: true });
  fs.writeFileSync(DATA, JSON.stringify(archiveOld([...byId.values()]), null, 1), "utf8");
  render();
  console.log(JSON.stringify({ done: list.map((p) => p.dir) }));
}

// 회신 요청: 요약이 replyAsk 를 채웠거나(새 메일), 예전 메일은 답장 초안이 있으면 회신이 필요했던 메일로 본다
const ASK_KEEP_DAYS = 14; // 회신 기한이 없는 요청은 받은 뒤 14일까지만 보여 준다
function askOf(m) { return m.replyAsk || (m.reply ? { due: null, what: null } : null); }
// 브리핑·마감 알림용 집계 (data/marks.json 의 체크 기록 반영) -> last-brief.json
function brief() {
  const mails = readJson(DATA, []);
  const marks = readJson(`${ROOT}/data/marks.json`, { done: {}, flag: {} });
  const done = marks.done || {}, flag = marks.flag || {}, mine = marks.mine || {}, custom = marks.custom || {}, own = Array.isArray(marks.own) ? marks.own : [];
  const k = new Date(Date.now() + 9 * 3600e3), today = k.toISOString().slice(0, 10);
  const work = mails.filter((m) => !(m.category === "promo" && !m.warning));
  const open = work.flatMap((m) => (m.tasks || []).filter((t) => !done[t.id] && (t.kind !== "watch" || mine[t.id]) && !t.superseded).map((t) => ({ text: t.text, due: t.due, subject: m.subject })))
    .concat(Object.values(custom).flat().filter((c) => c && !done[c.id]).map((c) => ({ text: c.text, due: c.due || null }))) // 대시보드에서 메일을 할 일로 추가한 것
    .concat(own.filter((c) => c && !done[c.id]).map((c) => ({ text: c.text, due: c.due || null }))); // 메일 없이 직접 남긴 할 일
  const dueToday = open.filter((t) => t.due === today);
  const overdue = open.filter((t) => t.due && t.due < today);
  const week = new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 10);
  const suspicious = work.filter((m) => m.warning && m.date >= week && !flag[m.id]).length;
  // 회신을 요청받았는데 보낸 편지함에 답장이 없는 메일: 회신 기한 당일·전날에 알린다
  let rep = {}; try { rep = require("./lib/sent.mjs").repliedMap(mails, readJson(`${ROOT}/data/sent.json`, [])); } catch {}
  const tmr = new Date(Date.now() + 33 * 3600e3).toISOString().slice(0, 10);
  const cut = new Date(Date.now() - ASK_KEEP_DAYS * 864e5).toISOString().slice(0, 10);
  const asks = work.filter((m) => askOf(m) && !rep[m.id] && !done["ask:" + m.id] && !m.warning && (askOf(m).due || m.date >= cut));
  const askLabel = (m) => `${(m.from || "").split("·")[0].trim()} · ${askOf(m).what || m.subject}`;
  const res = { today, marksOk: !!marks.ok, open: open.length, dueToday: dueToday.map((t) => t.text), overdue: overdue.map((t) => t.text), suspicious,
    askOpen: asks.length, askToday: asks.filter((m) => askOf(m).due && askOf(m).due <= today).map(askLabel), askTomorrow: asks.filter((m) => askOf(m).due === tmr).map(askLabel) };
  fs.writeFileSync(`${ROOT}/last-brief.json`, JSON.stringify(res), "utf8");
  console.log(JSON.stringify(res));
}

const PAGE_CSS = `
/* 대시보드 배치 · 값은 모두 디자인 시스템 토큰만 사용 */
html{-webkit-text-size-adjust:100%}
body{font-size:16px;line-height:26px}
/* 반응형 규칙: 모바일 좌우 16(space-4) · 태블릿 24 · 데스크톱 32 · 와이드 48, 와이드 최대 1600 */
.wrap{max-width:1600px;margin:0 auto;padding:var(--space-8) var(--space-8) var(--space-16)}
@media (min-width:1920px){.wrap{padding-left:var(--space-12);padding-right:var(--space-12)}}
@media (min-width:768px) and (max-width:1279px){.wrap{padding-left:var(--space-6);padding-right:var(--space-6)}}
/* 데스크톱 이상: 12열 중 5열(할 일·반복 메일) + 7열(받은 메일) */
@media (min-width:1280px){
  #main{display:grid;grid-template-columns:minmax(0,5fr) minmax(0,7fr);gap:var(--space-8);align-items:start}
  #main>.col>.sec:first-child{margin-top:0}
}
.top{display:flex;align-items:center;justify-content:space-between;gap:var(--space-4);flex-wrap:wrap;margin-bottom:var(--space-6)}
.top h1{margin:0;font-size:28px;line-height:36px;font-weight:700;letter-spacing:-0.01em;text-wrap:balance}
.top .hint{margin:0}
.top-r{display:flex;align-items:center;gap:var(--space-2);margin-left:auto}
.top-r .btn.icon{color:var(--text-muted)}
.top-r a.btn{text-decoration:none}
dialog.settings{margin:auto;color:var(--text)}
dialog.settings:not([open]){display:none}
dialog.settings::backdrop{background:rgba(0,0,0,.35)}
.set-sec{display:flex;flex-direction:column;gap:var(--space-3)}
.set-row{display:flex;align-items:center;gap:var(--space-3);flex-wrap:wrap}
.set-row .set-meta{font-size:15px;line-height:24px;color:var(--text-muted)}
.set-sec a.btn{text-decoration:none}
.collect-card{display:flex;align-items:center;gap:var(--space-3);padding:var(--space-3) var(--space-3) var(--space-3) var(--space-4);border:1px solid var(--border);border-radius:var(--radius-md);background:var(--surface-subtle)}
.collect-card .cdot{width:10px;height:10px;border-radius:50%;background:var(--success);flex:none;box-shadow:0 0 0 4px color-mix(in srgb,var(--success) 18%,transparent)}
.collect-card .ctext{display:flex;flex-direction:column;min-width:0;flex:1}
.collect-card .ctext strong{font-size:15px;line-height:22px;font-weight:700}
.collect-card .ctext span{font-size:14px;line-height:20px;color:var(--text-muted)}
.collect-card .csm{height:36px;padding:0 var(--space-3);font-size:14px;flex:none}
.collect-card.stopped{border-color:var(--danger-border);background:var(--danger-subtle)}
.collect-card.stopped .cdot{background:var(--danger);box-shadow:0 0 0 4px color-mix(in srgb,var(--danger) 18%,transparent)}
.set-why{margin:0;font-size:15px;line-height:24px;color:var(--text)}
.set-sec h4{margin:0;font-size:16px;line-height:24px;font-weight:700}
.set-sec #setCollect{display:flex;flex-direction:column;align-items:stretch;gap:var(--space-3)}
.reply{white-space:pre-wrap;background:var(--surface-muted,var(--bg));border:1px solid var(--border);border-radius:var(--radius-md);padding:var(--space-4);line-height:26px}
.reply-code{width:100%;min-height:120px;margin-top:var(--space-3);font-family:ui-monospace,monospace;font-size:13px}
.reply-note{flex:1 1 240px;min-width:0}
.reply-act{display:flex;align-items:center;gap:var(--space-3);margin-top:var(--space-3);flex-wrap:wrap}
.set-sec .set-st{color:var(--text);line-height:28px}
.stats{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:var(--space-4);margin-bottom:var(--space-6)}
.stats .card{padding:var(--space-5) var(--space-6);gap:var(--space-1)}
.stats .value{font-size:28px;line-height:36px;font-weight:800;font-variant-numeric:tabular-nums}
.stats .label{display:flex;align-items:center;gap:var(--space-2);font-size:14px;line-height:22px;font-weight:500;color:var(--text-muted)}
.stats .dot{width:8px;height:8px;border-radius:var(--radius-full);background:var(--border-strong);flex:none}
.stats .dot.danger{background:var(--danger)}.stats .dot.warning{background:var(--warning)}.stats .dot.brand{background:var(--primary)}
.alert-row{margin-bottom:var(--space-8)}
.sec{display:flex;align-items:baseline;gap:var(--space-3);margin:var(--space-8) 0 var(--space-3)}
.sec h2{margin:0;font-size:22px;line-height:30px;font-weight:700}
.list{padding:0;gap:0;overflow:hidden}
.task{display:flex;align-items:center;gap:var(--space-4);padding:var(--space-3) var(--space-6);border-top:1px solid var(--border)}
.task:first-child{border-top:0}
.task .check{flex:1;min-width:0;align-items:flex-start;padding:var(--space-2) 0}
.task .check .box{margin-top:2px}
.task .txt{display:flex;flex-direction:column;min-width:0}
.task .what{font-weight:700}
.task .src{font-size:14px;line-height:22px;color:var(--text-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.task .src a{color:inherit;text-underline-offset:3px}
.task .src .when{color:var(--text);font-variant-numeric:tabular-nums}
@media (hover:hover){.task .src a:hover{color:var(--primary-text)}.srcinfo:hover{color:var(--text)}}
.list{overflow:visible}
/* 근거 칩: Badge 재질(surface · border · radius-full) + 아이콘, 마우스를 올리면 Tooltip */
.srcinfo{position:relative;align-self:flex-start;margin-top:var(--space-1);max-width:100%;font-weight:500;color:var(--text-muted);cursor:help}
.srcinfo .srclabel{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.srcinfo.none{cursor:default;border:0;background:none;padding:0;height:auto}
.srcinfo:focus-visible{color:var(--text)}
/* Tooltip: 마우스는 300ms 뒤, 키보드 포커스는 바로 보여요. Esc 로 닫혀요. 근거 원문을 담느라 최대 폭만 시스템(260px)보다 넓게 둬요 */
.srcinfo .tip{display:flex;visibility:hidden;opacity:0;position:absolute;top:calc(100% + var(--space-3));left:0;z-index:var(--z-tooltip);width:max-content;max-width:min(400px,80vw);text-align:left;white-space:normal;flex-direction:column;gap:var(--space-1);cursor:auto;animation:none;transition:opacity var(--duration-fast) var(--ease-in),visibility 0s linear var(--duration-fast)}
.srcinfo .tip::before,.srcinfo .tip::after{left:24px}
@media (hover:hover){.srcinfo:hover .tip{visibility:visible;opacity:1;transition:opacity var(--duration-fast) var(--ease-out) 300ms,visibility 0s linear 300ms}}
.srcinfo:focus-within .tip{visibility:visible;opacity:1;transition:opacity var(--duration-fast) var(--ease-out)}
.srcinfo.tip-off .tip{visibility:hidden !important;opacity:0 !important;transition:none !important}
.tip-row{display:flex;gap:var(--space-2);color:var(--text)}
.tip-row b{flex:none;color:var(--text-muted);font-weight:700}
.tip-quote{margin-top:var(--space-1);padding:var(--space-2) var(--space-3);border-radius:var(--radius-sm);background:var(--surface-subtle);color:var(--text);font-weight:400}
.tip-why{color:var(--text-muted);font-weight:400}
.mails .att-view{display:flex;flex-wrap:wrap;gap:var(--space-2);margin:calc(-1 * var(--space-2)) 0 var(--space-4)}
.mails .att-view .btn{gap:var(--space-2)}
.task .owner{margin-left:var(--space-2);vertical-align:middle;font-weight:500}
.task.done .what{font-weight:500;color:var(--text-muted);text-decoration:line-through}
.task .badge{flex:none}
.task .move{flex:none;white-space:nowrap}
.done-acc{margin-top:var(--space-3)}
.done-acc .body{padding:0}
.done-acc .task{padding-left:var(--space-5);padding-right:var(--space-5)}
.day{font-size:14px;line-height:22px;font-weight:700;color:var(--text-muted);margin:var(--space-6) 0 var(--space-2)}
.day .n{font-weight:600;margin-left:2px}
.day-new{display:flex;align-items:center;justify-content:space-between;color:var(--text)}
.lead-btn{min-height:0;height:28px;padding:0 var(--space-2);font-size:13px;font-weight:500;vertical-align:1px}
.day-new .btn{min-height:0;height:32px;padding:0 var(--space-3);font-size:14px;font-weight:500}
/* 목록 한 통: 시각 칸 | 보낸 사람·제목·요약 | 꼬리표 */
.mails summary{display:grid;grid-template-columns:48px 108px minmax(0,1fr) auto;align-items:start;gap:0 var(--space-4);min-height:auto;padding:14px var(--space-5);font-weight:400;position:relative}
.mails .m-time{align-self:center;display:flex;flex-direction:column;font-size:15px;line-height:24px;font-weight:600;color:var(--text);font-variant-numeric:tabular-nums;white-space:nowrap}
.mails .m-who{align-self:center;display:flex;flex-direction:column;min-width:0}
.mails .m-who b{font-size:15px;line-height:24px;font-weight:600;color:var(--text);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.mails .m-who span{font-size:13px;line-height:22px;color:var(--text-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.day-sub{margin:var(--space-3) 0 var(--space-2);font-size:13px}
.mails .m-date{font-size:13px;line-height:18px}
.mails .m-newl{font-size:12px;line-height:18px;font-weight:700;color:var(--primary-text)}
.mails .m-main{min-width:0;display:flex;flex-direction:column}
.mails .m-subj{font-size:16px;line-height:24px;font-weight:500;color:var(--text);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.mails .m-pre{font-size:13px;font-weight:500;color:var(--text-muted);margin-right:6px}
.mails .m-kind{display:inline-block;vertical-align:2px;margin-right:6px;padding:0 6px;font-size:12px;line-height:18px;font-weight:600;color:var(--text-muted);border:1px solid var(--border-strong);border-radius:var(--radius-sm)}
.mails .m-kind.k-re{color:var(--chart-1);border-color:var(--chart-1)}
.mails .m-kind.k-fw{color:var(--chart-4);border-color:var(--chart-4)}
.mails .m-cnt{font-size:13px;font-weight:500;color:var(--text-muted)}
.mails .m-one{margin-top:2px;font-size:14px;line-height:22px;color:var(--text-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.mails .m-ser{font-size:13px}
.mails details.low .m-subj{color:var(--text-muted)}
.mails .m-tags{display:flex;flex-direction:column;align-items:flex-end;gap:4px;padding-top:2px}
.mails .m-tag{font-size:12px;line-height:20px;padding:0 8px;border:1px solid var(--border-strong);border-radius:var(--radius-full);color:var(--text-muted);white-space:nowrap}
.mails .m-tag.task{border-color:var(--text);color:var(--text);font-weight:600}
.mails .m-tag.warn{border-color:var(--warning-border);color:var(--warning-text);font-weight:600}
.mails .m-tag.danger{border-color:var(--danger-border);color:var(--danger-text);font-weight:600}
/* 새 메일: 색 대신 왼쪽 막대 · '새' 글자 · 굵은 제목 */
.mails details.new>summary{background:var(--brand-surface)}
.mails details.new>summary:hover{background:var(--primary-subtle)}
.mails details.new>summary::before{content:"";position:absolute;left:0;top:0;bottom:0;width:4px;background:var(--primary)}
.mails details.new .m-time>span:first-child{color:var(--primary-text)}
.mails details.new .m-subj{font-weight:700}
.mails details.new .m-time>span:first-child{font-weight:700}
.vh{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
@media (max-width:767px){.mails summary{grid-template-columns:48px minmax(0,1fr);gap:0 var(--space-3);padding-right:var(--space-4)}.mails .m-who{grid-column:2;flex-direction:row;gap:6px;align-items:baseline}.mails .m-main,.mails .m-tags{grid-column:2}.mails .m-tags{flex-direction:row;flex-wrap:wrap;align-items:center;padding-top:var(--space-2)}}
/* 펼친 메일: 글 폭을 묶고 덩어리 사이를 넉넉히 */
.acc.mails .body{color:var(--text);display:flex;flex-direction:column;gap:var(--space-6);padding-left:calc(48px + 108px + var(--space-4) * 2 + var(--space-5))}
.mails .body>*{max-width:720px}
.mails .body>.from-row{max-width:none}
@media (max-width:1023px){.acc.mails .body{padding-left:var(--space-5)}}
.mails .from{font-size:14px;line-height:22px;color:var(--text-muted)}
.mails .from b{color:var(--text)}
.mails .blk h3{margin:0 0 var(--space-2);font-size:13px;line-height:20px;font-weight:700;color:var(--text-muted)}
.mails .blk ul{margin:0;padding-left:var(--space-5);font-size:16px;line-height:28px}
.mails .fold>summary{display:flex;justify-content:flex-start;align-items:center;gap:var(--space-2);padding:0;min-height:0;font-size:13px;line-height:20px;font-weight:700;color:var(--text-muted);cursor:pointer;list-style:none}
.mails .fold>summary::-webkit-details-marker{display:none}
.mails .fold>summary::after{content:"";width:6px;height:6px;margin-left:2px;border-right:1.5px solid currentColor;border-bottom:1.5px solid currentColor;transform:rotate(45deg) translateY(-2px);transition:transform var(--duration-fast) var(--ease-standard)}
.mails .fold[open]>summary::after{transform:rotate(-135deg) translateY(-1px)}
.mails .fold>summary .hint{font-size:14px;font-weight:500;color:var(--primary-text)}
.mails .fold>summary:hover .hint{text-decoration:underline}
.mails .fold .fold-in{padding-top:var(--space-2)}
.mails .t-more>summary{display:inline-block;margin-top:var(--space-2);font-size:14px;color:var(--primary-text);cursor:pointer;list-style:none}
.mails .t-more>summary::-webkit-details-marker{display:none}
.mails .t-more[open]>summary{display:none}
.mails .warn-box{display:flex;flex-direction:column;gap:var(--space-3)}
.mails .w-more>summary,.mails .t-more>summary{padding:0;min-height:0}
.mails .w-more>summary{display:inline-block;font-size:14px;color:var(--primary-text);cursor:pointer;list-style:none}
.mails .w-more>summary::-webkit-details-marker{display:none}
.mails .w-more .blk{margin-top:var(--space-2)}
.mails .w-more ul{font-size:14px;line-height:22px;color:var(--text-muted)}
.mails .blk li+li{margin-top:var(--space-1)}
.from-row{display:flex;align-items:flex-start;justify-content:space-between;gap:var(--space-2) var(--space-4);flex-wrap:nowrap}
.flag-safe{display:inline-flex;align-items:center;gap:6px;align-self:flex-start;font-size:13px;color:var(--text-muted);padding:2px 10px 2px 8px;border:1px solid var(--border);border-radius:999px;background:var(--surface)}
.flag-safe svg{width:14px;height:14px;color:var(--success-text);flex:none}
.flag-safe .link-btn{border:0;background:none;padding:0;margin-left:2px;font:inherit;font-size:12.5px;color:var(--primary-text);cursor:pointer;text-decoration:underline;text-underline-offset:2px}
.from-row .btn{text-decoration:none;height:28px;min-height:0;padding:0 10px;font-size:13px;font-weight:500;border-radius:var(--radius-sm)}
.from-row .open-btns{flex:none;gap:6px;flex-wrap:nowrap}
.from-row .from{flex:1 1 auto;min-width:0;padding-top:3px}
@media (max-width:767px){.from-row{flex-wrap:wrap-reverse;justify-content:flex-end}.from-row .from{flex-basis:100%}}
.mails .from b{font-size:15px;color:var(--text)}
.open-btns{display:flex;align-items:center;gap:var(--space-2);flex-wrap:wrap}
.owntask{display:flex;flex-wrap:wrap;gap:var(--space-2);margin-bottom:var(--space-3)}
.owntask .input{width:auto;height:44px;min-height:0;padding:0 var(--space-3);resize:none}
.owntask .input[name=text]{flex:1 1 240px;min-width:0}
.series summary{min-height:auto;padding:var(--space-4) var(--space-5);align-items:flex-start;gap:var(--space-4);font-weight:400}
.series summary>span[aria-hidden]{display:none}
.series .m-side .chev{display:inline-block;transition:transform var(--duration-base) var(--ease-out)}
.series details[open] .m-side .chev{transform:rotate(180deg)}
.series .s-main{flex:1;min-width:0;display:flex;flex-direction:column;gap:var(--space-1)}
.series .s-head{display:flex;align-items:center;gap:var(--space-3)}
.series .s-name{font-weight:700}
.series .s-last{color:var(--text-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.series .s-ch-wrap{display:flex;gap:var(--space-3);align-items:flex-start;margin-top:var(--space-1);padding:var(--space-3) var(--space-4);border-radius:var(--radius-md);background:var(--surface-subtle)}
.series .s-ch-title{flex:none;font-size:14px;line-height:22px;font-weight:700;color:var(--primary-text)}
.series .s-changes{margin:0;padding-left:var(--space-5);font-size:14px;line-height:22px;color:var(--text)}
.series .body{color:var(--text)}
.series .s-hist-title{margin:0 0 var(--space-2);font-size:14px;line-height:22px;font-weight:700;color:var(--text-muted)}
.series .s-hist{list-style:none;margin:0;padding:0;border-left:2px solid var(--border)}
.series .s-item{display:flex;gap:var(--space-4);padding:var(--space-2) 0 var(--space-2) var(--space-4);position:relative}
.series .s-item::before{content:"";position:absolute;left:-6px;top:15px;width:10px;height:10px;border-radius:var(--radius-full);background:var(--border-strong)}
.series .s-item.now::before{background:var(--primary)}
.series .s-when{flex:none;width:120px;font-size:14px;line-height:22px;font-weight:700;color:var(--text-muted);font-variant-numeric:tabular-nums}
.series .s-body{display:flex;flex-direction:column;min-width:0}
.series .s-ch{font-size:14px;line-height:22px;color:var(--text-muted)}
.series .s-link{font-size:14px;line-height:22px;color:var(--primary-text);text-underline-offset:3px;align-self:flex-start}
.series .s-arch{font-size:14px;line-height:22px;color:var(--text-muted)}
@media (max-width:767px){.series .s-item{flex-direction:column;gap:0}.series .s-when{width:auto}}
.t-new{margin:0;padding:var(--space-3) var(--space-4) var(--space-3) var(--space-8);border-radius:var(--radius-md);background:var(--primary-subtle);color:var(--primary-subtle-text)}
.acc.mails .body.th-body{padding:0;display:block}
.acc.mails .body.th-body>.th-split{max-width:none}
.th-split{display:grid;grid-template-columns:260px minmax(0,1fr);border-top:1px solid var(--border)}
.th-side{background:var(--surface-subtle);border-right:1px solid var(--border);padding:var(--space-4) var(--space-3)}
.th-side h3{margin:0 var(--space-2) var(--space-3);font-size:13px;font-weight:700;color:var(--text-muted)}
.th-side ol{list-style:none;margin:0;padding:0}
.th-side li{position:relative}
.th-side li+li{margin-top:var(--space-1)}
.th-side li:not(:last-child)::after{content:"";position:absolute;left:15px;top:29px;bottom:-15px;width:2px;background:var(--border);z-index:0}
.th-it{display:block;width:100%;text-align:left;font:inherit;color:inherit;background:none;border:0;cursor:pointer;position:relative;z-index:1;padding:10px 12px 10px 28px;border-radius:var(--radius-md)}
.th-it::before{content:"";position:absolute;left:12px;top:17px;width:8px;height:8px;border-radius:50%;background:var(--border-strong);z-index:1}
.th-it:hover{background:color-mix(in srgb, var(--surface) 60%, var(--surface-subtle))}
.th-it:focus-visible{outline:2px solid var(--primary);outline-offset:-2px}
.th-it.on{background:var(--surface);box-shadow:var(--shadow-xs);outline:1px solid var(--border)}
.th-it.on::before{background:var(--primary)}
.th-it.mine::before{background:var(--chart-2)}
.th-sent{display:inline-block;padding:0 6px;font-size:11px;line-height:16px;font-weight:700;color:var(--chart-2);border:1px solid var(--chart-2);border-radius:var(--radius-sm);vertical-align:1px}
.th-w{display:block;font-size:12px;line-height:18px;color:var(--text-muted);font-variant-numeric:tabular-nums}
.th-it b{display:block;font-size:14px;line-height:20px;font-weight:600}
.th-one{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;font-size:13px;line-height:19px;color:var(--text-muted)}
.th-it.on .th-one{color:var(--text)}
.th-q{display:block;margin-top:2px;font-size:12px;color:var(--text-muted)}
.th-q.th-warn{display:inline-block;margin-top:4px;padding:0 8px;line-height:20px;font-weight:600;color:var(--warning-text);border:1px solid var(--warning-border);border-radius:var(--radius-full)}
.th-main{min-width:0}
.th-pane{padding:var(--space-5) var(--space-6);display:flex;flex-direction:column;gap:var(--space-6)}
.th-pane>*{max-width:720px}.th-pane>.from-row{max-width:none}
.th-pane[hidden]{display:none}
.th-note{white-space:normal;overflow-wrap:anywhere}
.th-subj{margin:0;font-size:17px;line-height:26px;font-weight:700}
@media (max-width:767px){.th-split{grid-template-columns:minmax(0,1fr)}.th-side{min-width:0;border-right:0;border-bottom:1px solid var(--border);padding:var(--space-3)}.th-side ol{display:flex;gap:var(--space-2);overflow-x:auto;padding-bottom:var(--space-1)}.th-side li{flex:0 0 200px}.th-side li::after{display:none}.th-pane{padding:var(--space-4)}}
.t-flow{list-style:none;margin:0;padding:0;border-left:2px solid var(--border)}
.t-flow li{display:flex;gap:var(--space-4);padding:var(--space-2) 0 var(--space-2) var(--space-4);position:relative}
.t-flow li::before{content:"";position:absolute;left:-6px;top:15px;width:10px;height:10px;border-radius:var(--radius-full);background:var(--border-strong)}
.t-flow li.now::before{background:var(--primary)}
.t-flow .t-body{flex:1 1 auto;min-width:0}
.t-flow .t-link{color:inherit;text-decoration:underline;text-decoration-color:var(--border-strong);text-underline-offset:3px}
.t-flow .t-link:hover{color:var(--primary-text);text-decoration-color:currentColor}
.t-flow .t-link:focus-visible{outline:2px solid var(--primary);outline-offset:2px;border-radius:var(--radius-sm)}
.t-when{flex:none;width:96px;font-size:14px;line-height:22px;font-weight:700;color:var(--text-muted);font-variant-numeric:tabular-nums}
.t-body{display:flex;flex-direction:column;min-width:0}
.t-sub{font-size:14px;line-height:22px;color:var(--text-muted)}
@media (max-width:767px){.t-flow li{flex-direction:column;gap:0}.t-when{width:auto}}
.search-bar{margin-bottom:var(--space-6)}
.search .clear[hidden]{display:none}
/* 펼친 아코디언 본문은 제목 줄(호버 배경)과 띄워요 */
.mails .body,.series .body{padding-top:var(--space-4);border-top:1px solid var(--border)}
#main>.stats,#main>.alert-row{grid-column:1/-1}
@media (min-width:1280px){#main>.stats,#main>.alert-row{margin-bottom:0}}
.more-row{display:flex;justify-content:center;padding:var(--space-2)}
.promo-acc{margin-top:var(--space-8)}
.promo-acc summary{color:var(--text-muted)}
.promo-acc .promo-list{padding:0;color:var(--text)}
.promo-row{display:grid;grid-template-columns:minmax(0,1fr) auto auto;gap:0 var(--space-4);padding:var(--space-3) var(--space-5);border-top:1px solid var(--border);align-items:baseline}
.promo-row .p-subj{font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.promo-row .p-from,.promo-row .p-when{font-size:14px;line-height:22px;color:var(--text-muted);white-space:nowrap;font-variant-numeric:tabular-nums}
.promo-row .p-one{grid-column:1/-1;font-size:14px;line-height:22px;color:var(--text-muted)}
@media (max-width:767px){.promo-row{grid-template-columns:minmax(0,1fr) auto}.promo-row .p-from{display:none}}
.flag-actions{display:flex;gap:var(--space-3);flex-wrap:wrap}
.mails .banner{box-shadow:none}
.mails .banner .btn{flex:none}
.banner button.act{border:0;background:none;font-family:inherit;cursor:pointer}
.empty .hint{max-width:360px}
.series details.flash>summary{box-shadow:inset 0 0 0 2px var(--primary)}
.mails details.flash>summary{box-shadow:inset 0 0 0 2px var(--primary)}
/* 1280px 미만(태블릿 세로·모바일): 탭으로 한 칸씩 보여요. 요약 숫자는 한 줄로 작게 */
.ptabs{display:none}
.tcount{font-variant-numeric:tabular-nums;color:var(--text-muted);font-weight:500}
.tab.on .tcount{color:inherit}
.tcount:empty{display:none}
.tcount .new{display:inline-flex;align-items:center;gap:var(--space-1);color:var(--primary-text);font-weight:700;line-height:1}
.tcount .new::before{content:"";width:8px;height:8px;border-radius:var(--radius-full);background:var(--primary)}
@media (max-width:1279px){
  .ptabs{display:flex;position:sticky;top:0;z-index:var(--z-sticky);background:var(--bg);margin:0 0 var(--space-2)}
  .ptabs .tab{flex:1 1 0;min-width:0;display:inline-flex;align-items:center;justify-content:center;gap:var(--space-1);padding:0 var(--space-2);white-space:nowrap;line-height:1}
  .ptabs .tcount{display:inline-flex;align-items:center}
  #main .sec{flex-wrap:wrap;row-gap:0}
  #main .sec h2{white-space:nowrap}
  #main[data-tab="tasks"] .pane:not([data-pane="tasks"]),
  #main[data-tab="mails"] .pane:not([data-pane="mails"]),
  #main[data-tab="series"] .pane:not([data-pane="series"]){display:none}
  #main .pane>.sec:first-child{margin-top:var(--space-4)}
  .stats,#main>.stats{grid-template-columns:repeat(4,minmax(0,1fr));gap:var(--space-3);margin-bottom:var(--space-4)}
  .stats .card{padding:var(--space-3) var(--space-4);gap:0}
  .stats .value{font-size:22px;line-height:30px}
  .stats .label{font-size:13px;line-height:20px}
  .alert-row{margin-bottom:var(--space-4)}
}
@media (max-width:767px){
  .wrap{padding:var(--space-6) var(--space-4) var(--space-12)}
  .ptabs{gap:0}
  .ptabs .tab{padding:0 var(--space-1);font-size:15px}
  .top h1{font-size:24px;line-height:34px}
  .stats,#main>.stats{grid-template-columns:repeat(2,minmax(0,1fr));gap:var(--space-2)}
  .task{padding:var(--space-3) var(--space-4);flex-wrap:wrap;gap:0 var(--space-3)}
  .task>.check{flex:1 1 100%}
  .task>.badge,.task>.move{margin-left:calc(22px + var(--space-3))}
  .task>.move+.badge{margin-left:0}
  .mails summary{padding:var(--space-4)}
}`;

// 그룹웨어 메일 보기 주소 (메일 url 의 unid 로 만든다. 없으면 null)
function gwUrlOf(m) {
  const unid = (String((m && m.url) || "").match(/\/0\/([0-9A-Fa-f]{32})/) || [])[1];
  return unid && CFG.mailViewPath ? GW + CFG.mailViewPath.replace("{mailDb}", CFG.mailDb).replace("{unid}", unid) : null;
}
function render() {
  const mails = readJson(DATA, []);
  // 그룹웨어 메일 보기 주소 (포털 wfrmpage 가 메일 문서를 팝업 화면으로 감싸서 보여줌)
  for (const m of mails) {
    if (isReceipt(m.subject)) delete m.series; // 읽음 확인 메일은 묶음 표시 없이 (화면용 사본에서만)
    m.gwUrl = gwUrlOf(m);
  }
  // 예전에 의심 해제한 것과 같은 이유뿐인 경고는 화면에서 '주의(예전에 해제한 이유)'로 낮춘다 (판정하지 않은 메일만)
  { const flag = readJson(`${ROOT}/data/marks.json`, {}).flag || {}, all = allMails();
    for (const m of mails) if (m.warning && !flag[m.id] && !KEEP_WARN.test(m.warning) && knownSafeRisk(m, all, flag)) { m.warning = null; m.risk = { level: "mid", known: true, reasons: m.risk.reasons }; } }
  // 보낸 편지함에 같은 제목의 답장(RE·회신)이 있으면 '답장함' 표시 (data/sent.json 은 수집기가 10분마다 갱신)
  try { const rep = require("./lib/sent.mjs").repliedMap(mails, readJson(`${ROOT}/data/sent.json`, [])); for (const m of mails) if (rep[m.id]) m.replied = rep[m.id]; } catch (e) { console.error("replied: " + e.message); }
  // 첨부에서 뽑은 글자를 볼 수 있는 페이지(data/attview/<메일 id>/): 원본 파일을 내려받지 않고 대시보드에서 바로 읽는다
  for (const m of mails) {
    const idx = readJson(`${ROOT}/data/attview/${m.id}/index.json`, null);
    if (Array.isArray(idx) && idx.length) m.attView = idx.filter((a) => a && a.file).map((a) => ({ name: String(a.name || a.file).slice(0, 80), href: `data/attview/${encodeURIComponent(m.id)}/${encodeURIComponent(a.file)}` }));
  }
  const data = JSON.stringify(mails).replace(/</g, "\\u003c");
  // 수집 상태: 로그인 필요 / 수집 실패 (run.mjs 가 남기는 파일)
  const loginSt = fs.existsSync(`${ROOT}/login-required.flag`) ? (readJson(`${ROOT}/login-required.flag`, null) || { since: new Date(fs.statSync(`${ROOT}/login-required.flag`).mtimeMs).toISOString() }) : null;
  const failSt = readJson(`${ROOT}/collect-fail.json`, null);
  const lastOk = (readJson(`${ROOT}/state.json`, null) || {}).lastOkAt || null; // 마지막으로 수집에 성공한 시각 (환경설정에 표시)
  const statusData = JSON.stringify({ loginSince: loginSt && loginSt.since || null, failSince: failSt && failSt.notified ? failSt.since : null, failKind: failSt && failSt.kind || null, lastOk }).replace(/</g, "\\u003c");
  const series = [...seriesGroups().entries()].map(([name, arr]) => ({
    name, items: arr.slice(0, 26).map((m) => ({ id: m.id, date: m.date, time: m.time, subject: m.subject, oneLine: m.oneLine,
      issue: m.series.issue, changes: m.series.changes || [], compared: !!m.series.compared, points: m.points || [] })),
  })).sort((a, b) => (b.items[0].date + b.items[0].time).localeCompare(a.items[0].date + a.items[0].time)); // 가장 최근에 받은 묶음이 위
  const seriesData = JSON.stringify(series).replace(/</g, "\\u003c");
  const inDash = new Set(mails.map((m) => m.id));
  const threads = {}, cardOf = new Map(), groupOf = new Map(), everyMail = new Map(allMails().map((m) => [m.id, m]));
  // 내가 보낸 메일(data/sent.json: 제목·받는 사람·시각만)을 같은 제목의 대화에 넣는다
  const sentByKey = new Map();
  for (const x of [].concat(readJson(`${ROOT}/data/sent.json`, []))) {
    if (!x || !x.at) continue; const k = threadKey(x.subject); if (!k) continue;
    (sentByKey.get(k) || sentByKey.set(k, []).get(k)).push(x);
  }
  const kstOf = (iso) => { const d = new Date(new Date(iso).getTime() + 9 * 3600e3).toISOString(); return { date: d.slice(0, 10), time: d.slice(11, 16) }; };
  const minOf = (d, t) => Date.parse(`${d}T${t || "00:00"}:00Z`) / 60000;
  const sentUrl = (unid) => unid && CFG.mailViewPath ? GW + CFG.mailViewPath.replace("{mailDb}", CFG.mailDb).replace("($inbox_all)", "($sent_all_portal)").replace("{unid}", unid) : null;
  for (const arr of threadGroups().values()) {
    const latest = arr.find((m) => inDash.has(m.id));
    if (!latest) continue;
    for (const m of arr) { cardOf.set(m.id, latest.id); groupOf.set(m.id, arr); }
    const rows = arr.map((m) => ({ id: m.id, date: m.date, time: m.time, from: m.from, oneLine: m.oneLine, threadNew: m.threadNew || [], here: inDash.has(m.id), gw: gwUrlOf(m) }));
    // 인용으로만 확인된 메일: 받은 메일과 날짜·보낸 사람이 같고 시각이 같으면(시각을 모르면 날짜·이름만) 같은 메일로 보고 뺀다
    // 이름 뒤 직함 차이("신희도 이사" / "신희도")는 같은 사람으로 본다
    const nameEq = (x, y) => { const a = nameOf(x), b = nameOf(y); return a === b || (a && b && (a.startsWith(b + " ") || b.startsWith(a + " "))); };
    const same = (a, b) => a.date === b.date && nameEq(a.from, b.from) && (!a.time || !b.time || a.time === b.time);
    for (const m of arr) for (const q of m.quoted || []) {
      if (rows.some((r) => same(r, q))) continue;
      rows.push({ id: null, date: q.date, time: q.time || "", from: q.from, oneLine: q.oneLine, threadNew: [], here: false, quoted: true });
    }
    // 보낸 메일: 인용으로 이미 들어온 내 메일(날짜 같고 시각 2분 이내)이면 그 줄에 합치고, 없으면 새 줄로 넣는다
    const first = arr[arr.length - 1], lo = minOf(first.date, first.time) - 60 * 24 * 60;
    const keys = new Set(arr.map((m) => threadKey(m.subject)).filter(Boolean));
    for (const k of keys) for (const x of sentByKey.get(k) || []) {
      const t = kstOf(x.at), at = minOf(t.date, t.time); if (at < lo) continue;
      const hit = rows.find((r) => !r.id && r.date === t.date && r.time && Math.abs(minOf(r.date, r.time) - at) <= 2);
      const mine = { mine: true, to: x.to || "", gw: sentUrl(x.unid) };
      if (hit) Object.assign(hit, mine);
      else if (rows.some((r) => r.id && r.date === t.date && Math.abs(minOf(r.date, r.time) - at) <= 1)) continue; // 나에게 보낸 메일: 받은 메일로 이미 있음
      else if (!rows.some((r) => r.mine && r.date === t.date && r.time === t.time)) rows.push(Object.assign({ id: null, date: t.date, time: t.time, from: "", oneLine: "", threadNew: [], here: false }, mine));
    }
    if (rows.length < 2) continue;
    rows.sort((a, b) => (b.date + (b.time || "00:00")).localeCompare(a.date + (a.time || "00:00")));
    threads[latest.id] = rows.slice(0, 30);
  }
  // 관련 대화: 대화 카드 단위로 양쪽에 보여 준다 (같은 대화 안의 메일끼리는 빼고)
  const related = {};
  const addRel = (fromId, toId, why) => {
    const a = cardOf.get(fromId) || (inDash.has(fromId) ? fromId : null);
    const b = cardOf.get(toId) || (inDash.has(toId) ? toId : null);
    const target = everyMail.get(toId); if (!a || !target || a === b) return;
    const list = (related[a] ||= []);
    if (list.some((x) => (b && x.card === b) || x.id === toId)) return;
    list.push({ id: toId, card: b, subject: (groupOf.get(toId) || [target])[0].subject, date: target.date, why: why || null });
  };
  for (const m of everyMail.values()) for (const r of m.related || []) { addRel(m.id, r.id, r.why); addRel(r.id, m.id, r.why); }
  const relatedData = JSON.stringify(related).replace(/</g, "\\u003c");
  const threadData = JSON.stringify(threads).replace(/</g, "\\u003c");
  const built = new Date(Date.now() + 9 * 3600e3).toISOString().replace("T", " ").slice(0, 16);
  // 글꼴(2.7MB)은 매번 넣지 않고 ds/font.css 를 링크로 건다 (대시보드는 이 폴더에서 바로 여는 파일이라 상대 경로가 맞음)
  const ds = ["tokens.css", "bundle.css"].map((f) => { try { return fs.readFileSync(`${DS}/${f}`, "utf8"); } catch { return ""; } }).join("\n");
  const fontHref = path.relative(path.dirname(OUT), `${DS}/font.css`).split(path.sep).join("/");
  fs.writeFileSync(OUT, `<!doctype html>
<html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>메일 할 일</title>
<link rel="stylesheet" href="${fontHref}">
<style>${ds}</style>
<style>${PAGE_CSS}</style>
</head>
<body><div class="wrap">
  <header class="top"><h1>메일 할 일</h1><div class="top-r"><p class="hint">마지막 갱신 ${built}</p>${CFG.weeklyDir || weeklyLatest() ? `<a class="btn ghost" href="weekly.html">주간 업무보고</a>` : ""}
    <button type="button" class="btn ghost icon" id="setBtn" aria-label="환경설정" aria-haspopup="dialog" title="환경설정"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg></button></div></header>
  <dialog class="modal settings" id="settings" aria-labelledby="setTitle"><h3 id="setTitle">환경설정</h3>
    <section class="set-sec"><h4>메일 수집</h4><div id="setCollect"></div></section>
    <section class="set-sec"><h4>토큰 사용량</h4><p class="hint">요약·답장 초안에 쓴 Claude 토큰을 날짜별로 보고, 절감 적용 전과 비교해요.</p><a class="btn secondary" href="tokens.html">토큰 사용량 보기</a></section>
    <section class="set-sec"><h4>주간 업무보고</h4><p class="hint">${CFG.weeklyDir ? `월~금 한 일을 적어 두면 매주 ${["일","월","화","수","목","금","토"][CFG.weeklyDay ?? 5]}요일 ${CFG.weeklyHour ?? 15}시 이후에 그 기록과 메일·할 일로 다음 보고서 초안을 만들어요.` : "config.json 에 weeklyDir(업무보고 폴더)를 넣으면 매주 초안을 만들어요."}${weeklyLatest() ? ` 최근 초안: ${hesc(weeklyLatest().fileName)}` : ""}</p>${CFG.weeklyDir || weeklyLatest() ? `<a class="btn secondary" href="weekly.html">주간 업무보고 열기</a>` : ""}</section>
    <div class="actions"><button type="button" class="btn secondary" data-setclose>닫기</button></div></dialog>
  <span class="search search-bar" role="search"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/></svg>
    <input id="q" class="input" type="search" placeholder="제목, 보낸 사람, 할 일, 내용으로 찾기 (Ctrl+F)" aria-label="메일 검색" autocomplete="off">
    <button type="button" class="clear" data-clear="1" aria-label="검색어 지우기" hidden><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button></span>
  <section id="searchRes" style="display:none"><div class="sec"><h2 id="searchSum" aria-live="polite"></h2></div><div id="searchList"></div></section>
  <div id="main">
  <section class="stats" id="stats" aria-label="요약"></section>
  <div class="alert-row" id="alert"></div>
  <nav class="tabs ptabs" role="tablist" aria-label="보기 전환">
    <button type="button" class="tab" role="tab" data-tab="tasks" aria-controls="paneTasks">처리할 일<span class="tcount" id="tcTasks"></span></button>
    <button type="button" class="tab" role="tab" data-tab="mails" aria-controls="paneMails">받은 메일<span class="tcount" id="tcMails"></span></button>
    <button type="button" class="tab" role="tab" data-tab="series" aria-controls="seriesSec">반복 메일<span class="tcount" id="tcSeries"></span></button>
  </nav>

  <div class="col">
  <div class="pane" data-pane="tasks" id="paneTasks">
  <div id="askWrap" style="display:none"><div class="sec"><h2>회신할 메일<span class="tcount" id="askN"></span></h2><span class="hint">답장을 보내면 저절로 빠져요. 회신이 필요 없으면 체크하세요.</span></div>
  <div class="card list" id="asks"></div></div>
  <div class="sec"><h2>처리할 일</h2><span class="hint" id="taskHint"></span></div>
  <form class="owntask" id="ownForm" autocomplete="off"><input class="input" name="text" maxlength="80" required placeholder="메일 없이 직접 할 일 남기기" aria-label="직접 남길 할 일"><input class="input" type="date" name="due" aria-label="마감일(선택)" title="마감일(선택)"><button type="submit" class="btn secondary">남기기</button></form>
  <div class="card list" id="open"></div>
  <div class="acc done-acc" id="watchWrap"><details><summary><span><span id="watchSum"></span> <span class="hint" style="font-weight:500">· 숫자·알림에는 빠져요</span></span><span aria-hidden="true">⌄</span></summary><div class="body" id="watch"></div></details></div>
  <div class="acc done-acc" id="doneWrap"><details><summary><span><span id="doneSum"></span> <span class="hint" style="font-weight:500">· 체크 후 7일 동안 보여요</span></span><span aria-hidden="true">⌄</span></summary><div class="body" id="done"></div></details></div>
  </div>

  <div id="seriesSec" class="pane" data-pane="series"><div class="sec"><h2>반복 메일</h2><span class="hint">같은 종류끼리 묶어 지난번과 달라진 점을 보여 드려요</span></div>
  <div class="acc series" id="series"></div></div>
  </div>

  <div class="col">
  <div class="pane" data-pane="mails" id="paneMails">
  <div class="sec"><h2>받은 메일</h2><span class="hint" id="mailsLead">눌러서 자세히 보기</span></div>
  <div id="mails"></div>
  <div class="acc promo-acc" id="promo"></div>
  </div>
  </div>
  </div>
</div>
<script>
const MAILS = ${data};
const SERIES = ${seriesData};
const STATUS = ${statusData}; // 수집 중단 상태
const GW_HOME = ${JSON.stringify(GW + "/")};
const LATEST = new Set(SERIES.map(s => s.items[0].id)); // 묶음별 최신 회차
const SERIES_N = {}; for (const s of SERIES) SERIES_N[s.name] = s.items.length; // 묶음별 회차 수
const THREADS = ${threadData}; // 대화 묶음: 최신 메일 id -> 대화 전체(최신순, 인용으로만 확인된 메일 포함)
const RELATED = ${relatedData}; // 관련 대화: 대화 카드 id -> [{ id, card, subject, date, why }]
const OPENMAP = {}; // 목록에서 숨긴 대화 속 메일 -> 최신 메일
for (const [lid, arr] of Object.entries(THREADS)) for (const it of arr) if (it.id && it.id !== lid) OPENMAP[it.id] = lid;
const store = {
  get(k){ try { return JSON.parse(localStorage.getItem(k) || "null"); } catch { return null; } },
  set(k,v){ try { localStorage.setItem(k, JSON.stringify(v)); } catch {} }
};
const SEEN0 = store.get("gwmail.seenAt"); // 이 화면을 열기 전까지 본 메일 시각: 묶인 대화의 "새 회신" 표시용
const doneMap = store.get("gwmail.done") || {};
const flagMap = store.get("gwmail.flag") || {}; // 의심 메일 판정: { [메일id]: { v: "safe" | "danger", at } }
const mineMap = store.get("gwmail.mine") || {}; // 지켜볼 일을 내 할 일로 옮긴 기록: { [할일id]: 시각 }
const customMap = store.get("gwmail.custom") || {}; // 메일에서 직접 추가한 할 일: { [메일id]: [{ id, text, due, at }] }
const customOf = m => (customMap[m.id] || []).map(c => ({ id: c.id, text: c.text, due: c.due || null, kind: "mine", owner: null, custom: true,
  source: { file: "메일 본문", where: null, quote: null, why: "메일을 보고 직접 추가한 할 일이에요" } }));
const ownList = store.get("gwmail.own") || []; // 메일 없이 직접 남긴 할 일: [{ id, text, due, at }]
const localDay = iso => { const d = new Date(iso); return d.getFullYear()+"-"+pad(d.getMonth()+1)+"-"+pad(d.getDate()); };
// 대시보드 '수집기 되찾기' 버튼: 누른 시각을 남기면 수집기가 다음 실행(1분 안)에 읽고 탭을 되찾는다
let reclaimClicked = false; // 저장이 막힌 환경에서도 누른 뒤 화면은 바로 바뀌게
const reclaimAsked = () => { const r = store.get("gwmail.reclaimReq"); return reclaimClicked || !!(r && STATUS.failSince && r >= STATUS.failSince); };
// 답장 초안 칸: 초안이 있으면 내용·복사·다시 만들기, 없으면 '초안 만들기' 버튼 (누른 시각을 남기면 수집기가 1분 안에 읽고 만든다)
const draftReq = store.get("gwmail.draftReq") || {};
const reqAt = v => v && typeof v === "object" ? v.at : v; // 요청 값: { at, note } (예전 기록은 시각 문자열)
const draftPending = m => !!reqAt(draftReq[m.id]) && (!m.replyAt || reqAt(draftReq[m.id]) > m.replyAt);
function replyBlock(m){
  if(m.category === "promo" || m.receipt) return "";
  const wait = draftPending(m) ? '<p class="hint" aria-live="polite">초안을 만드는 중이에요. 1~2분 안에 여기에 바로 나타나요.</p>' : "";
  // 추가 요청 칸: "더 짧게", "일정은 12/10로 안내" 처럼 원하는 점을 적으면 초안에 반영 (비워 두면 그대로)
  const note = '<input class="input reply-note" maxlength="300" placeholder="추가 요청(선택) · 예: 더 짧게, 일정은 12/10로 안내" aria-label="답장 초안 추가 요청">';
  if(!m.reply) return '<div class="blk"><h3>답장 초안</h3>'+(wait || '<div class="reply-act">'+note+'<button type="button" class="btn ghost" data-draftreq="'+esc(m.id)+'">답장 초안 만들기</button></div><p class="hint">Claude 가 이 메일에 보낼 답장 초안을 써 줘요</p>')+'</div>';
  return '<div class="blk"><h3>답장 초안</h3><div class="reply">'+esc(m.reply)+'</div>'+(wait ||
    '<div class="reply-act"><button type="button" class="btn secondary" data-copyreply="'+esc(m.id)+'">복사</button><span class="hint">그룹웨어 편집기 형식(HTML)으로 붙여넣어져요</span></div>'+
    '<div class="reply-act">'+note+'<button type="button" class="btn ghost" data-draftreq="'+esc(m.id)+'">다시 만들기</button></div>')+'</div>';
}
// 답장 초안 복사: 그룹웨어 편집기가 쓰는 형식(줄마다 맑은 고딕 12pt 문단, 빈 줄은 <br> 문단)의 HTML 로 만든다.
// 서식 붙여넣기용(text/html)과 코드 붙여넣기용(text/plain, 같은 HTML 코드)을 함께 넣는다
const REPLY_P = '<p style="font-size: 12pt; font-family: &quot;맑은 고딕&quot;; line-height: 19.2px; margin-top: 0px; margin-bottom: 0px;">';
const replyHtml = text => String(text).replace(/\\r/g, "").split("\\n").map(l => REPLY_P + (l.trim() ? esc(l).replace(/^ +/, s => "&nbsp;".repeat(s.length)) : "<br>") + "</p>").join("\\n") + "\\n" + REPLY_P + "<br></p>";
async function copyReply(text, btn){
  const html = replyHtml(text);
  // 1) 복사 이벤트로 서식(text/html)과 코드(text/plain)를 함께 넣기: 누른 순간 바로 실행돼 file:// 에서도 잘 된다
  let ok = false;
  const onCopy = e => { e.clipboardData.setData("text/html", html); e.clipboardData.setData("text/plain", html); e.preventDefault(); ok = true; };
  document.addEventListener("copy", onCopy);
  try { document.execCommand("copy"); } catch {}
  document.removeEventListener("copy", onCopy);
  // 2) 안 되면 클립보드 API
  if(!ok) try { await navigator.clipboard.write([new ClipboardItem({ "text/html": new Blob([html], { type: "text/html" }), "text/plain": new Blob([html], { type: "text/plain" }) })]); ok = true; } catch {}
  if(!ok) try { await navigator.clipboard.writeText(html); ok = true; } catch {}
  const act = btn.closest(".reply-act");
  if(ok){ btn.textContent = "복사됨"; setTimeout(() => { btn.textContent = "복사"; }, 2000); return; }
  // 3) 브라우저가 막으면 코드를 보여 주고 선택해 둔다 (Ctrl+C 로 복사)
  btn.textContent = "복사";
  let ta = act.nextElementSibling;
  if(!ta || ta.tagName !== "TEXTAREA"){ ta = document.createElement("textarea"); ta.className = "input reply-code"; ta.readOnly = true; ta.setAttribute("aria-label", "답장 초안 HTML 코드"); act.after(ta); }
  ta.value = html; ta.focus(); ta.select();
  act.querySelector(".hint").textContent = "자동 복사가 막혀 있어요. 아래 코드가 선택돼 있으니 Ctrl+C(⌘C)로 복사하세요.";
}
// 환경설정 > 메일 수집: 지금 상태와 '수집기 다시 돌리기' 버튼 (누르면 수집기가 1분 안에 탭을 되찾고 다시 돈다)
function renderSettings(){
  const when = iso => { if(!iso) return "기록 없음"; const d = new Date(iso); return (d.toDateString() === new Date().toDateString() ? "오늘 " : (d.getMonth()+1) + "/" + d.getDate() + " ") + pad(d.getHours()) + ":" + pad(d.getMinutes()); };
  const owned = STATUS.failSince && STATUS.failKind === "owned";
  const stopped = !!(STATUS.failSince || STATUS.loginSince);
  const since = owned || !STATUS.loginSince ? STATUS.failSince : STATUS.loginSince;
  const why = owned ? "ego lite 에서 수집기 탭을 직접 조작해서 수집기가 쓰지 못하고 있어요."
    : STATUS.loginSince ? "그룹웨어 로그인이 풀렸어요. 다시 로그인하면 이어서 가져와요."
    : "ego 브라우저가 켜져 있는지 확인해 주세요.";
  const asked = reclaimAsked();
  // 평소: 상태 카드 한 줄(점·상태·마지막 수집 + 작은 '다시 돌리기'). 멈춤: 빨간 카드에 이유, 아래에 큰 버튼
  const card = '<div class="collect-card' + (stopped ? ' stopped' : '') + '"><span class="cdot" aria-hidden="true"></span><div class="ctext">' +
    (stopped ? '<strong>수집 멈춤 · ' + esc(when(since)) + '부터</strong><span>' + esc(why) + '</span>'
             : '<strong>정상 수집 중 · 1분마다</strong><span>마지막 수집 ' + esc(when(STATUS.lastOk)) + '</span>') + '</div>' +
    (!stopped && !asked ? '<button type="button" class="btn ghost csm" data-reclaim title="수집이 멈췄을 때 누르면 수집기가 탭을 되찾아 다시 돌아요">다시 돌리기</button>' : '') + '</div>';
  const below = asked ? '<p class="hint" aria-live="polite">요청했어요. 1분 안에 수집기가 탭을 되찾고 다시 돌아요.</p>'
    : stopped ? '<div class="set-row"><button type="button" class="btn primary" data-reclaim>수집기 다시 돌리기</button>' +
        (STATUS.loginSince && !owned ? '<a class="btn secondary" href="' + esc(GW_HOME) + '" target="_blank" rel="noopener">그룹웨어 로그인 열기</a>' : '') + '</div>' : '';
  document.getElementById("setCollect").innerHTML = card + below;
}
const flagOf = m => (m.warning && flagMap[m.id]) ? flagMap[m.id].v : null;
const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));
const pad = n => String(n).padStart(2,"0");
const today = (() => { const d = new Date(); return d.getFullYear()+"-"+pad(d.getMonth()+1)+"-"+pad(d.getDate()); })();
const dayDiff = d => Math.round((new Date(d+"T00:00:00") - new Date(today+"T00:00:00")) / 86400000);
const WD = ["일","월","화","수","목","금","토"];
const md = d => d.slice(5).replace("-","/");
// 메일 받은 때: 오늘·어제는 말로, 그 전은 월/일(요일) · 할 일 줄 앞에 붙여 언제 온 메일인지 보이게
const recvAt = m => { if(!m.date) return ""; const n = dayDiff(m.date); const day = n === 0 ? "오늘" : n === -1 ? "어제" : md(m.date)+"("+WD[new Date(m.date+"T00:00:00").getDay()]+")"; return day+(m.time ? " "+m.time : ""); };
const ICON = {
  clip: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 11.5l-8.5 8.5a5 5 0 0 1-7-7L14 4.5a3.3 3.3 0 0 1 4.7 4.7L10.2 17.7a1.7 1.7 0 0 1-2.4-2.4L15.5 7.6"/></svg>',
  mail: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 7l9 6 9-6"/></svg>',
  warn: '<svg class="ic" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l10 18H2z"/><path d="M12 10v5M12 18.5v.01"/></svg>',
  check: '<svg class="ic" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M8 12.5l2.7 2.7L16 9.8"/></svg>',
  clock: '<svg class="ic" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
  done: '<svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="var(--border-strong)" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M8 12.5l2.7 2.7L16 9.8"/></svg>',
  inbox: '<svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="var(--border-strong)" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 13l3-8h12l3 8v6H3z"/><path d="M3 13h5l1 2h6l1-2h5"/></svg>'
};
const askOf = m => m.replyAsk || (m.reply ? { due: null, what: null } : null); // 예전 메일은 답장 초안이 있으면 회신 요청으로 본다
function dueBadge(due){
  if(!due) return '<span class="badge"><span class="dot"></span>기한 없음</span>';
  const n = dayDiff(due), wd = WD[new Date(due+"T00:00:00").getDay()];
  if(n < 0) return '<span class="badge danger"><span class="dot"></span>'+(-n)+'일 지남</span>';
  if(n === 0) return '<span class="badge danger"><span class="dot"></span>오늘까지</span>';
  if(n === 1) return '<span class="badge warning"><span class="dot"></span>내일까지</span>';
  if(n <= 3) return '<span class="badge warning"><span class="dot"></span>'+md(due)+'('+wd+')</span>';
  return '<span class="badge"><span class="dot"></span>'+md(due)+'('+wd+')</span>';
}
const imp = {high:0, mid:1, low:2};
const isPromo = m => m.category === "promo" && !m.warning;
const WORK = MAILS.filter(m => !isPromo(m)), PROMO = MAILS.filter(isPromo);
let tasks = [];
function buildTasks(){ // 답장으로 낡은 할 일(변경됨)은 목록에서 뺌 · 옮김·직접 추가가 바뀌면 다시 만든다
  tasks = WORK.flatMap(m => (m.tasks||[]).filter(t => !t.superseded).map(t => ({...t, fromWatch: t.kind === "watch", kind: t.kind === "watch" && mineMap[t.id] ? "mine" : t.kind, mail:m})))
    .concat(MAILS.flatMap(m => customOf(m).map(t => ({...t, mail:m}))))
    .concat(ownList.map(c => ({ id: c.id, text: c.text, due: c.due || null, kind: "mine", owner: null, own: true, at: c.at, source: null, mail: null })));
}
buildTasks();
const DONE_KEEP_DAYS = 7;
const WATCH_HIDE_AFTER_DAYS = 3; // 마감이 3일 지난 지켜볼 일은 숨김(내 일이 아니므로)
// 칸별로 처음 보여 줄 개수 ("더 보기"로 늘어남)
const SHOW = { open: 10, watch: 10, series: 5, hist: {}, mailDays: 3, promo: 20 };
const moreBtn = (key, left, label) => left > 0 ? '<div class="more-row"><button type="button" class="btn ghost" data-more="'+esc(key)+'">'+(label || (left+"개 더 보기"))+'</button></div>' : '';
let TIPN = 0;
function srcInfo(s){
  if(!s || !s.file) return '<span class="srcinfo none">근거 위치 정보 없음</span>';
  const isBody = s.file === "메일 본문";
  const label = (isBody ? "메일 본문" : s.file) + (s.where ? " · " + s.where : "");
  const tip = '<span class="tip below" role="tooltip">'+
    '<span class="tip-row"><b>파일</b>'+esc(s.file)+'</span>'+
    (s.where ? '<span class="tip-row"><b>위치</b>'+esc(s.where)+'</span>' : '')+
    (s.quote ? '<span class="tip-quote">“'+esc(s.quote)+'”</span>' : '')+
    (s.why ? '<span class="tip-why">'+esc(s.why)+'</span>' : '')+
    '</span>';
  const tid = "tip" + (++TIPN);
  return '<span class="badge srcinfo" tabindex="0" aria-describedby="'+tid+'">'+(isBody ? ICON.mail : ICON.clip)+'<span class="srclabel">'+esc(label)+'</span>'+tip.replace('role="tooltip"', 'role="tooltip" id="'+tid+'"')+'</span>';
}
function taskRow(t){
  const done = !!doneMap[t.id];
  if(t.own) return '<div class="task'+(done?" done":"")+'"><label class="check"><input type="checkbox" class="box" data-id="'+esc(t.id)+'"'+(done?" checked":"")+'>'+
    '<span class="txt"><span class="what">'+esc(t.text)+'</span><span class="src"><span class="when">'+esc(recvAt({ date: localDay(t.at), time: pad(new Date(t.at).getHours())+":"+pad(new Date(t.at).getMinutes()) }))+'</span> · 직접 남긴 할 일</span></span></label>'+
    '<button type="button" class="btn ghost move" data-unown="'+esc(t.id)+'">지우기</button>'+
    (done ? '<span class="badge success"><span class="dot"></span>'+esc(md(String(doneMap[t.id]).slice(0,10)))+' 완료</span>' : dueBadge(t.due))+'</div>';
  const who = (t.mail.from||"").split("·")[0].trim();
  const owner = t.kind === "watch" ? ' <span class="badge owner"><span class="dot"></span>담당 '+esc(t.owner || "미정")+'</span>' : '';
  return '<div class="task'+(done?" done":"")+(t.kind === "watch" ? " watch" : "")+'"><label class="check"><input type="checkbox" class="box" data-id="'+esc(t.id)+'"'+(done?" checked":"")+'>'+
    '<span class="txt"><span class="what">'+esc(t.text)+owner+'</span><span class="src">'+(t.mail.date ? '<span class="when" title="메일 받은 때">'+esc(recvAt(t.mail))+'</span> · ' : '')+'<a href="#'+esc(t.mail.id)+'" data-open="'+esc(t.mail.id)+'">'+esc(t.mail.subject)+'</a> · '+esc(who)+'</span>'+srcInfo(t.source)+'</span></label>'+
    (t.custom ? '<button type="button" class="btn ghost move" data-uncustom="'+esc(t.id)+'" data-mail="'+esc(t.mail.id)+'">지우기</button>' : '')+
    (!done && t.fromWatch ? (t.kind === "watch" ? '<button type="button" class="btn ghost move" data-mine="'+esc(t.id)+'" title="처리할일 목록으로 옮겨요">내 할 일로</button>' : '<button type="button" class="btn ghost move" data-unmine="'+esc(t.id)+'" title="참조 메일이라 원래 지켜볼 일이었어요">지켜볼 일로</button>') : '')+
    (!done && t.kind !== "watch" && t.mail.replied ? '<button type="button" class="btn ghost move" data-markdone="'+esc(t.id)+'" title="'+esc(t.mail.replied)+'에 이 메일에 답장을 보냈어요">답장함 · 끝냄으로</button>' : '')+
    (done ? '<span class="badge success"><span class="dot"></span>'+esc(md(String(doneMap[t.id]).slice(0,10)))+' 완료</span>' : dueBadge(t.due))+'</div>';
}
// 일정 메일 -> .ics 파일 (Outlook·맥 캘린더에서 열면 일정이 추가돼요). 시각은 한국 시간 기준으로 UTC 로 바꿔 적는다
function downloadIcs(m){
  const ev = m.event, BS = String.fromCharCode(92), NL = String.fromCharCode(13, 10);
  const tx = v => String(v || "").split(BS).join(BS+BS).split(";").join(BS+";").split(",").join(BS+",").split(String.fromCharCode(10)).join(BS+"n");
  const utc = (date, hm) => new Date(date+"T"+hm+":00+09:00").toISOString().replace(/[-:]/g, "").slice(0, 15)+"Z";
  const d0 = ev.date.replace(/-/g, ""), next = new Date(new Date(ev.date+"T00:00:00Z").getTime() + 864e5).toISOString().slice(0, 10).replace(/-/g, "");
  let end = ev.end;
  if(ev.start && !end){ const [h, mi] = ev.start.split(":").map(Number); end = String(Math.min(h + 1, 23)).padStart(2, "0")+":"+String(mi).padStart(2, "0"); }
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//auto-mail//KO", "CALSCALE:GREGORIAN", "BEGIN:VEVENT",
    "UID:"+m.id+"@auto-mail", "DTSTAMP:"+new Date().toISOString().replace(/[-:]/g, "").slice(0, 15)+"Z",
    ev.start ? "DTSTART:"+utc(ev.date, ev.start) : "DTSTART;VALUE=DATE:"+d0,
    ev.start ? "DTEND:"+utc(ev.date, end) : "DTEND;VALUE=DATE:"+next,
    "SUMMARY:"+tx(ev.title), ev.place ? "LOCATION:"+tx(ev.place) : "", "DESCRIPTION:"+tx("메일: "+m.subject+" · "+(m.from || "")),
    "END:VEVENT", "END:VCALENDAR"].filter(Boolean);
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([lines.join(NL)+NL], { type: "text/calendar;charset=utf-8" }));
  a.download = (ev.title || "일정").replace(/[^0-9A-Za-z가-힣 _-]/g, "").trim().slice(0, 40)+".ics";
  document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}
function render(){
  const byDue = (a,b) => {
    const da = a.due || "9999-99-99", db = b.due || "9999-99-99";
    return da < db ? -1 : da > db ? 1 : (a.mail ? imp[a.mail.importance] : 1) - (b.mail ? imp[b.mail.importance] : 1);
  };
  const open = tasks.filter(t => !doneMap[t.id] && t.kind !== "watch").sort(byDue);
  const watch = tasks.filter(t => !doneMap[t.id] && t.kind === "watch" && !(t.due && dayDiff(t.due) < -WATCH_HIDE_AFTER_DAYS)).sort(byDue);
  const doneCut = Date.now() - DONE_KEEP_DAYS*864e5; // 완료한 일은 체크 후 7일만 보여요
  const done = tasks.filter(t => doneMap[t.id] && new Date(doneMap[t.id]).getTime() >= doneCut).sort((a,b) => String(doneMap[b.id]).localeCompare(String(doneMap[a.id])));
  const wbox = document.getElementById("watchWrap");
  wbox.style.display = watch.length ? "" : "none";
  document.getElementById("watchSum").textContent = "지켜볼 일 · 참조 메일 "+watch.length+"개";
  document.getElementById("watch").innerHTML = watch.slice(0, SHOW.watch).map(taskRow).join("") + moreBtn("watch", watch.length - SHOW.watch);
  const dueToday = open.filter(t => t.due && dayDiff(t.due) <= 0);
  const dueSoon = open.filter(t => t.due && dayDiff(t.due) === 1);
  const todayMails = WORK.filter(m => m.date === today).length;
  const week = new Date(Date.now() - 7*864e5).toISOString().slice(0,10);
  const warns = MAILS.filter(m => m.warning && m.date >= week && !flagOf(m));
  const stat = (v, label, dot) => '<div class="card"><span class="value">'+v+'</span><span class="label"><span class="dot '+dot+'"></span>'+label+'</span></div>';
  document.getElementById("stats").innerHTML =
    stat(open.length, "남은 할 일", "brand") +
    stat(dueToday.length + dueSoon.length, "오늘·내일 마감", (dueToday.length ? "danger" : dueSoon.length ? "warning" : "")) +
    stat(todayMails, "오늘 받은 메일", "") +
    stat(warns.length, "확인할 의심 메일", warns.length ? "danger" : "");

  let alert = "";
  const hm = iso => { const d = new Date(iso); return (d.toDateString() === new Date().toDateString() ? "" : (d.getMonth()+1) + "/" + d.getDate() + " ") + String(d.getHours()).padStart(2,"0") + ":" + String(d.getMinutes()).padStart(2,"0"); };
  // 수집기 탭을 빼앗긴 동안에는 로그인 상태를 확인할 수 없으므로(남은 로그인 표시는 낡은 것) 되찾기 안내를 먼저 보여 준다
  if(STATUS.loginSince && !(STATUS.failSince && STATUS.failKind === "owned")) alert += '<div class="banner danger" role="alert">'+ICON.warn+'<div class="txt"><strong>메일 수집이 멈춰 있어요 · '+esc(hm(STATUS.loginSince))+'부터 그룹웨어 로그인 필요</strong>그룹웨어 로그인이 풀렸어요. ego 브라우저에서 다시 로그인하면 밀린 메일을 이어서 가져와요.</div><a class="act" href="'+esc(GW_HOME)+'" target="_blank" rel="noopener">그룹웨어 로그인 열기</a></div>';
  else if(STATUS.failSince) alert += '<div class="banner danger" role="alert">'+ICON.warn+'<div class="txt"><strong>메일 수집이 멈춰 있어요 · '+esc(hm(STATUS.failSince))+'부터</strong>'+(STATUS.failKind === "owned"
    ? (reclaimAsked() ? '되찾기를 요청했어요. 1분 안에 수집기가 탭을 되찾고 밀린 메일을 이어서 가져와요.' : 'ego lite 에서 수집기 탭을 직접 조작해서 수집기가 그 탭을 쓰지 못하고 있어요. 그 탭을 다 쓰셨으면 되찾기를 눌러 주세요.')
    : 'ego 브라우저가 켜져 있는지, PC가 절전 상태가 아닌지 확인해 주세요.')+'</div>'+
    (STATUS.failKind === "owned" ? (reclaimAsked() ? '<span class="act" aria-live="polite">요청함</span>' : '<button type="button" class="act" data-reclaim>수집기 되찾기</button>') : '')+'</div>';
  if(alert) alert += '<div style="height:var(--space-3)"></div>';
  if(dueToday.length) alert += '<div class="banner danger" role="alert">'+ICON.clock+'<div class="txt"><strong>오늘 마감인 일이 '+dueToday.length+'개 있어요</strong>'+esc(dueToday.map(t => t.text).join(" · "))+'</div></div>';
  if(warns.length) alert += '<div class="banner warning" role="status" style="margin-top:var(--space-3)">'+ICON.warn+'<div class="txt"><strong>확인이 필요한 의심 메일이 '+warns.length+'통 있어요</strong>열어 보고 의심 해제 또는 위험으로 표시해 주세요. '+esc(warns.map(m => m.subject).join(" · "))+'</div><a class="act" href="#'+esc(warns[0].id)+'" data-open="'+esc(warns[0].id)+'">확인하기</a></div>';
  document.getElementById("alert").innerHTML = alert;
  document.getElementById("alert").style.display = alert ? "" : "none";

  // 회신할 메일: 나에게 회신을 요청했는데 보낸 편지함에 답장이 없는 메일 (체크하면 'ask:메일 id'로 끝냄 기록)
  const askCut = new Date(Date.now() - 14*864e5).toISOString().slice(0,10);
  const asks = WORK.filter(m => askOf(m) && !m.replied && !doneMap["ask:"+m.id] && !m.warning && (askOf(m).due || m.date >= askCut))
    .sort((a,b) => (askOf(a).due || "9999").localeCompare(askOf(b).due || "9999") || (b.date+b.time).localeCompare(a.date+a.time));
  document.getElementById("askWrap").style.display = asks.length ? "" : "none";
  document.getElementById("askN").textContent = asks.length ? " "+asks.length : "";
  document.getElementById("asks").innerHTML = asks.map(m => { const a = askOf(m), who = (m.from||"").split("·")[0].trim();
    return '<div class="task ask"><label class="check"><input type="checkbox" class="box" data-id="ask:'+esc(m.id)+'" aria-label="회신했거나 필요 없음">'+
      '<span class="txt"><span class="what">'+esc(who)+' 님에게 회신'+(a.what ? ' · '+esc(a.what) : '')+'</span><span class="src"><span class="when" title="메일 받은 때">'+esc(recvAt(m))+'</span> · <a href="#'+esc(m.id)+'" data-open="'+esc(m.id)+'">'+esc(m.subject)+'</a></span></span></label>'+
      (m.reply ? '<a class="btn ghost move" href="#'+esc(m.id)+'" data-open="'+esc(m.id)+'">답장 초안 보기</a>' : '')+dueBadge(a.due)+'</div>'; }).join("");
  document.getElementById("taskHint").textContent = open.length ? "마감이 가까운 순서예요. 끝낸 일은 체크하세요." : "";
  document.getElementById("open").innerHTML = open.length ? open.slice(0, SHOW.open).map(taskRow).join("") + moreBtn("open", open.length - SHOW.open) :
    '<div class="empty">'+ICON.done+'<b style="font-size:18px">남은 할 일이 없어요</b><span class="hint">새 메일에서 할 일이 생기면 여기에 바로 보여 드릴게요.</span></div>';
  document.getElementById("doneWrap").style.display = done.length ? "" : "none";
  document.getElementById("doneSum").textContent = "완료한 일 "+done.length+"개";
  document.getElementById("done").innerHTML = done.map(taskRow).join("");
}
const issueLabel = it => (it.issue && it.issue !== md(it.date) ? it.issue + " · " : "") + md(it.date); // 회차 이름이 날짜와 같으면 한 번만
function renderSeries(){
  const box = document.getElementById("seriesSec");
  box.style.display = SERIES.length ? "" : "none";
  if(!SERIES.length) return;
  const openNow = new Set([...document.querySelectorAll("#series details[open]")].map(d => d.dataset.name));
  document.getElementById("series").innerHTML = SERIES.slice(0, SHOW.series).map(s => {
    const last = s.items[0], n = s.items.length, histN = SHOW.hist[s.name] || 10;
    const lastLabel = issueLabel(last);
    const changes = last.changes.length
      ? '<ul class="s-changes">'+last.changes.map(c => '<li>'+esc(c)+'</li>').join("")+'</ul>'
      : '<span class="hint">'+(n === 1 ? "첫 회차라 비교할 이전 기록이 없어요" : last.compared ? "지난 회차와 달라진 점이 없어요" : "이전 회차 정보 없이 요약돼서 비교하지 못했어요")+'</span>';
    const hist = s.items.slice(0, histN).map((it, i) => '<li class="s-item'+(i===0?" now":"")+'"><span class="s-when">'+esc(issueLabel(it))+'</span>'+
      '<span class="s-body"><span class="s-one">'+esc(it.oneLine)+'</span>'+
      (it.changes.length ? '<span class="s-ch">'+it.changes.map(esc).join(" · ")+'</span>' : '')+
      (i === 0 && MAILS.some(m => m.id === it.id) ? '<a href="#'+esc(it.id)+'" data-open="'+esc(it.id)+'" class="s-link">받은 메일에서 자세히 보기</a>'
        : (it.points.length ? '<span class="s-ch">'+it.points.slice(0, 3).map(esc).join(" · ")+'</span>' : ''))+
      '</span></li>').join("");
    return '<details data-name="'+esc(s.name)+'"'+(openNow.has(s.name)?" open":"")+'><summary><span class="s-main">'+
      '<span class="s-head"><span class="s-name">'+esc(s.name)+'</span><span class="badge brand"><span class="dot"></span>'+n+'회차</span></span>'+
      '<span class="s-last">최근 '+esc(lastLabel)+' · '+esc(last.oneLine)+'</span>'+
      '<span class="s-ch-wrap"><span class="s-ch-title">지난번 대비</span>'+changes+'</span>'+
      '</span><span class="m-side"><span class="chev" aria-hidden="true">⌄</span></span><span aria-hidden="true"></span></summary>'+
      '<div class="body"><h3 class="s-hist-title">회차별 기록</h3><ol class="s-hist">'+hist+'</ol>'+moreBtn("hist:"+s.name, n - histN, "이전 회차 "+(n - histN)+"개 더 보기")+'</div></details>';
  }).join("") + moreBtn("series", SERIES.length - SHOW.series, "반복 메일 묶음 "+(SERIES.length - SHOW.series)+"개 더 보기");
}
// 규칙 기반 자동 보안 검사 결과 목록
function riskList(m){
  if(!m.risk || !(m.risk.reasons||[]).length) return "";
  if(m.risk.known) return '<div class="blk"><h3>자동 보안 검사</h3><p class="hint">예전에 이 보낸 사람 메일을 의심 해제했을 때와 같은 이유('+m.risk.reasons.map(esc).join(" · ")+')라 경고하지 않았어요. 링크는 누르지 말고 주소를 직접 입력하세요.</p></div>';
  return '<div class="blk"><h3>자동 보안 검사 · '+(m.risk.level === "high" ? "위험" : "주의")+'</h3><ul>'+m.risk.reasons.map(x => '<li>'+esc(x)+'</li>').join("")+'</ul></div>';
}
// 보안 담당자에게 보낼 신고 내용 복사 (발송은 직접)
function reportBtn(m){ return '<button type="button" class="btn ghost" data-report="'+esc(m.id)+'">신고 내용 복사하기</button>'; }
function reportText(m){
  const lines = ["[의심 메일 신고]", "제목: " + m.subject, "보낸 사람: " + m.from, "받은 시각: " + m.date + " " + m.time];
  if(m.warning) lines.push("AI 판단: " + m.warning);
  if(m.risk && (m.risk.reasons||[]).length) lines.push("자동 검사: " + m.risk.reasons.join(" / "));
  if(m.gwUrl) lines.push("그룹웨어 메일: " + m.gwUrl);
  lines.push("", "링크나 첨부는 열지 않았습니다. 확인 부탁드립니다.");
  return lines.join(String.fromCharCode(10));
}
function warnBlock(m, fl, wTitle){
  const why = esc(m.warning.split(":").slice(1).join(":").trim());
  const when = fl ? esc(md(String(flagMap[m.id].at).slice(0,10))) : "";
  // 이미 의심 해제한 메일은 한 줄짜리 작은 표시로만 (AI 판단 내용은 마우스를 올리면 보임)
  if(fl === "safe") return '<div class="flag-safe" role="status" title="AI 판단: '+esc(wTitle)+(why?' — '+why:'')+'">'+ICON.check+'<span>의심 해제함 · '+when+'</span>'+
    '<button type="button" class="link-btn" data-flag="'+esc(m.id)+'" data-v="">되돌리기</button></div>';
  if(fl === "danger") return riskList(m) + '<div class="flag-actions">'+reportBtn(m)+'</div>' + '<div class="banner danger" role="alert">'+ICON.warn+'<div class="txt"><strong>위험 메일로 표시했어요 · '+when+'</strong>링크를 누르거나 코드를 입력하지 마세요. 정보보안 담당자에게 신고하면 좋아요.</div>'+
    '<button type="button" class="act" data-flag="'+esc(m.id)+'" data-v="">되돌리기</button></div>';
  // 확인 전: 경고 한 덩어리 = 이유 한 줄 + 자동 검사 근거(접힘) + 판정 버튼
  const rl = riskList(m).replace(/<h3>[^<]*<[/]h3>/, "");
  return '<div class="warn-box"><div class="banner warning" role="alert">'+ICON.warn+'<div class="txt"><strong>'+esc(wTitle)+' · 확인이 필요해요</strong>'+why+'</div></div>'+
    (rl ? '<details class="w-more"><summary>자동 검사 근거 보기</summary>'+rl+'</details>' : '')+
    '<div class="flag-actions"><button type="button" class="btn outline" data-flag="'+esc(m.id)+'" data-v="safe">의심 해제하기</button>'+
    '<button type="button" class="btn secondary" data-flag="'+esc(m.id)+'" data-v="danger">위험으로 표시하기</button>'+reportBtn(m)+'</div></div>';
}
const LV = {high:['danger','중요'], mid:['warning','보통'], low:['','참고']};
const MI = { // 목록용 작은 아이콘 (대화·관련 대화·첨부)
  chat: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"/></svg>',
  link: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/></svg>',
  clip: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 11.5l-8.5 8.5a5 5 0 0 1-7-7L14 4.5a3.5 3.5 0 0 1 5 5L10.5 18a2 2 0 0 1-3-3L15 7.5"/></svg>'
};
// 요약이 제목을 거의 되풀이하면(낱말 70% 이상 겹침) 목록에서 요약을 생략한다
function sameAsSubject(one, subj){
  const words = t => String(t || "").toLowerCase().replace(/[^0-9a-z가-힣]+/g, " ").split(" ").filter(w => w.length >= 2);
  const a = words(one), b = words(subj).join(" ");
  if(!a.length) return true;
  return a.filter(w => b.includes(w)).length / a.length >= 0.7;
}
// 제목 정리: 앞의 Re:/FW:/[말머리] 를 떼어 작은 글씨(pre)로, 실제 제목(main)은 크게 보여 준다
function cleanSubj(s){
  const orig = String(s || "").trim();
  let t = orig, re = false, fw = false, rd = false; const tags = [];
  for(let i = 0; i < 12; i++){
    const mm = t.match(/^(re|fw|fwd|회신|전달|읽음)[ ]*[:_][ ]*/i);
    // 맨 앞 머리말만 이 메일의 종류 (FW: RE: 는 회신을 전달한 것이니 '전달', 읽음: Re: 는 읽음 확인)
    if(mm){ if(!(rd || re || fw)){ if(mm[1] === "읽음") rd = true; else if(/^(fw|fwd|전달)$/i.test(mm[1])) fw = true; else re = true; } t = t.slice(mm[0].length); continue; }
    if(t.startsWith("[")){
      const j = t.indexOf("]");
      if(j > 0 && j < 40 && j < t.length - 1){ const tag = t.slice(1, j).trim(); if(tag) tags.push(tag); t = t.slice(j + 1).replace(/^[ ]*[-–·:][ ]*/, "").trim(); continue; }
    }
    break;
  }
  if(t.startsWith("[") && t.endsWith("]")) t = t.slice(1, -1).trim();
  if(!t) return { pre: "", main: orig, kinds: [] };
  const kinds = [rd ? "읽음 확인" : "", re ? "회신" : "", fw ? "전달" : ""].filter(Boolean);
  const pre = kinds.concat([...new Set(tags)]).join(" · ");
  return { pre, main: t, kinds, tags: [...new Set(tags)] };
}
// 새 메일 = 기준 시각 뒤에 왔고 아직 펼쳐 보지 않은 메일 (펼치면 읽은 것으로 기록 · 새로 고쳐도 유지)
const openedMap = store.get("gwmail.opened") || {};
let NEW_BASE = store.get("gwmail.newBase");
function newBase(){
  if(NEW_BASE) return NEW_BASE;
  const top = listMails()[0];
  NEW_BASE = SEEN0 || (top ? top.date + " " + top.time : "0"); store.set("gwmail.newBase", NEW_BASE);
  return NEW_BASE;
}
const isNewMail = m => !openedMap[m.id] && (m.date + " " + m.time) > newBase();
function markOpened(ids){
  const now = new Date().toISOString(), keep = new Set(MAILS.map(x => x.id));
  for(const id of ids) openedMap[id] = now;
  for(const id of Object.keys(openedMap)) if(!keep.has(id)) delete openedMap[id]; // 대시보드에서 빠진 메일 기록은 정리
  store.set("gwmail.opened", openedMap);
}
const openTaskN = m => (m.tasks||[]).filter(t => !t.superseded && t.kind !== "watch" && !doneMap[t.id]).length + customOf(m).filter(t => !doneMap[t.id]).length;
// 보낸 사람 표시: "이름" <주소> · 부서 → {name, org}
function whoOf(m){
  const who = String(m.from || ""), wi = who.indexOf("·");
  const plain = x => { const t = x.replace(/<[^>]*>/g, "").replace(/["']/g, "").trim(); return t || (x.match(/<([^>]*)>/) || [])[1] || x.trim(); };
  return { name: plain(wi >= 0 ? who.slice(0, wi) : who), org: wi >= 0 ? plain(who.slice(wi + 1)) : "" };
}
function kindTags(cs){
  return (cs.kinds||[]).map(k => '<span class="m-kind'+(k === "회신" ? ' k-re' : k === "전달" ? ' k-fw' : '')+'">'+esc(k)+'</span>').join("")+((cs.tags||[]).length ? '<span class="m-pre">'+esc(cs.tags.join(" · "))+'</span>' : '');
}
const blkOf = (title, arr) => arr && arr.length ? '<div class="blk"><h3>'+title+'</h3><ul>'+arr.map(x => '<li>'+x+'</li>').join("")+'</ul></div>' : "";
// 메일 한 통의 펼친 내용 (보낸 사람 줄, 경고, 요약, 할 일, 답장 초안, 관련 대화, 첨부). extra 는 카드 대표 메일에만 붙는 대화 경고·대화 정리
function mailContent(m, prefix, extra){
  extra = extra || {};
  const rel = RELATED[m.id] || [];
  const sN = m.series && m.series.name ? (SERIES_N[m.series.name] || 1) : 0;
  const nAtt = (m.attachments||[]).length;
  const fl = flagOf(m), wTitle = m.warning ? m.warning.split(":")[0] : "";
  const w = whoOf(m);
  const rb = replyBlock(m), nLine = m.reply ? m.reply.split(String.fromCharCode(10)).length : 0;
  const reply = rb ? '<div class="blk"><details class="fold" id="'+esc((prefix || "")+m.id)+'-reply"'+(draftPending(m) ? ' open' : '')+'><summary>답장 초안<span class="hint">'+(m.reply ? nLine+'줄 · 펼치기' : '아직 없음 · 만들기')+'</span></summary><div class="fold-in">'+rb.replace('<h3>답장 초안</h3>', '')+'</div></details></div>' : '';
  const tasksBlk = blkOf("할 일", (m.tasks||[]).concat(customOf(m)).map(t => t.custom ? esc(t.text)+(t.due?' · '+esc(md(t.due))+'까지':"")+' <span class="hint">· 직접 추가</span>' : t.superseded ? '<s>'+esc(t.text)+'</s> <span class="badge"><span class="dot"></span>변경됨</span>'+(t.superseded.why ? '<br><span class="hint">'+esc(t.superseded.why)+'</span>' : "") : esc(t.text)+(t.due?' · '+esc(md(t.due))+'까지':"")+(t.kind === "watch" && !mineMap[t.id] ? ' · 지켜볼 일(담당 '+esc(t.owner || "미정")+')' : '')+'<br>'+srcInfo(t.source)));
  return '<div class="from-row"><span class="from"><b>'+esc(w.name)+'</b>'+(w.org ? ' · '+esc(w.org) : '')+' · '+esc(md(m.date))+' ('+WD[new Date(m.date+"T00:00:00").getDay()]+') '+esc(m.time)+
    (m.replied ? ' · <span title="보낸 편지함에 '+esc(m.replied)+' 답장이 있어요">답장함 '+esc(m.replied.split(" ")[0])+'</span>' : '')+'</span>'+
    '<span class="open-btns">'+(sN > 1 ? '<button type="button" class="btn outline" data-series="'+esc(m.series.name)+'" title="이 반복 메일의 회차별 기록을 봐요">회차 기록 · '+sN+'회차</button>' : '')+
    (m.event ? '<button type="button" class="btn outline" data-ics="'+esc(m.id)+'" title="'+esc(m.event.title)+(m.event.place ? ' · '+esc(m.event.place) : '')+'">캘린더에 추가 · '+esc(md(m.event.date))+(m.event.start ? ' '+esc(m.event.start) : '')+'</button>' : '')+
    // 직접 추가했으면 '추가됨', 요약에서 뽑힌 할 일이 있으면 버튼을 숨긴다
    ((customMap[m.id]||[]).length ? '<span class="badge success"><span class="dot"></span>할 일로 추가됨</span>' : (m.tasks||[]).length ? '' : '<button type="button" class="btn outline" data-addtask="'+esc(m.id)+'">할 일로 추가</button>')+
    '<a class="btn outline" href="'+esc(m.gwUrl || GW_HOME)+'" target="_blank" rel="noopener">'+"그룹웨어 열기"+'</a></span></div>'+
    (extra.subj ? '<p class="th-subj">'+extra.subj+'</p>' : '')+
    (m.warning ? warnBlock(m, fl, wTitle) : '')+(extra.threadWarn || '')+
    blkOf("요약", (m.points||[]).map(esc)) +
    ((m.threadNew||[]).length ? '<div class="blk"><h3>이번 답장에서 새로 나온 내용</h3><ul class="t-new">'+m.threadNew.map(x => '<li>'+esc(x)+'</li>').join("")+'</ul></div>' : '') +
    (extra.tSum || '') +
    tasksBlk + reply +
    (rel.length ? '<div class="blk"><h3>관련 대화</h3><ul>'+rel.map(r => '<li>'+(r.card ? '<a href="#'+esc(r.card)+'" data-open="'+esc(r.card)+'">'+esc(r.subject)+'</a>' : esc(r.subject)+' <span class="hint">(월별 보관 파일)</span>')+
      ' <span class="hint">· '+esc(md(r.date))+(r.why ? ' · '+esc(r.why) : '')+'</span></li>').join("")+'</ul></div>' : '') +
    blkOf("첨부 "+(nAtt || ""), (m.attachments||[]).map(esc)) +
    ((m.attView||[]).length ? '<div class="att-view">'+m.attView.map(x => '<a class="btn ghost" href="'+esc(x.href)+'" target="_blank" rel="noopener" title="첨부에서 뽑은 글자만 보여 줘요(원본 파일을 열지 않아요)">'+ICON.clip+'내용 보기 · '+esc(x.name)+'</a>').join("")+'</div>' : '');
}
function mailItem(m, prefix){
  // 목록 한 통 = 시각 칸 + 보낸 사람 칸 + 제목·요약 + 오른쪽 꼬리표(보안 확인·할 일, 최대 2개)
  const th = THREADS[m.id];
  const sN = m.series && m.series.name ? (SERIES_N[m.series.name] || 1) : 0;
  const nAtt = (m.attachments||[]).length;
  const seriesTxt = sN ? esc(m.series.name)+(sN > 1 ? ' · '+sN+'회차' : '') : "";
  // 대화 정리: 대화 안에서 가장 최근에 만든 정리(회신 결과 모음)를 요약 줄에 보여 준다
  const tsMail = [m].concat((th || []).map(r => r.id && MAILS.find(x => x.id === r.id))).filter(x => x && x.threadSum && x.threadSum.length).sort((a, b) => (b.date + b.time).localeCompare(a.date + a.time))[0];
  const tSum = th && th.length > 1 && tsMail ? tsMail.threadSum : null;
  const thMails = th && th.length > 1 ? th.filter(r => r.id) : [];
  const one = tSum ? esc(tSum.join(" · ")) : sameAsSubject(m.oneLine, m.subject) ? "" : esc(m.oneLine);
  const fl = flagOf(m);
  // 대화로 묶이면 앞선 메일은 목록에서 숨는다. 그 메일에 의심 경고가 있으면 이 카드에서 판정할 수 있게 함께 보여 준다
  const tw = (th || []).filter(it => it.id !== m.id).map(it => MAILS.find(x => x.id === it.id)).filter(x => x && x.warning);
  const twOpen = tw.filter(x => !flagOf(x)).length;
  const threadWarn = tw.filter(x => !flagOf(x)).map(x => '<div class="blk"><h3>대화 속 앞선 메일 · '+esc(md(x.date))+' '+esc(x.time)+' · '+esc((x.from||"").split("·")[0].trim())+'</h3></div>'+
    warnBlock(x, flagOf(x), x.warning.split(":")[0])).join("");
  const tags = [];
  if(m.warning && fl === "danger") tags.push('<span class="m-tag danger">위험 메일</span>');
  else if((m.warning && !fl) || twOpen) tags.push('<span class="m-tag warn">보안 확인 필요</span>');
  const nOpen = openTaskN(m);
  if(nOpen) tags.push('<span class="m-tag task">할 일 '+nOpen+'</span>');
  const w = whoOf(m);
  const cs = cleanSubj(m.subject), isNew = !prefix && isNewMail(m);
  const sub = [one, seriesTxt ? '<span class="m-ser">'+seriesTxt+'</span>' : "", nAtt ? '첨부 '+nAtt : ""].filter(Boolean).join(" · ");
  const extra = { threadWarn, tSum: tSum ? blkOf("대화 정리 · 회신 "+(th.length - 1)+"통까지", tSum.map(esc)) : "" };
  let body;
  {
    // 왼쪽 대화 흐름(한 통짜리 메일도 같은 모양), 오른쪽 고른 메일 내용. 흐름에서 누르면 오른쪽만 그 메일로 바뀐다
    const th = THREADS[m.id] && THREADS[m.id].length ? THREADS[m.id] : [{ id: m.id, date: m.date, time: m.time, from: m.from, oneLine: m.oneLine, threadNew: [], here: true }];
    let sel = th.findIndex(it => it.id === m.id); if(sel < 0) sel = 0;
    const cid = (prefix || "") + m.id;
    const side = '<nav class="th-side" aria-label="대화 흐름"><h3>대화 흐름 · '+th.length+'통</h3><ol>'+th.map((it, i) =>
      '<li><button type="button" class="th-it'+(it.mine ? ' mine' : '')+(i === sel ? ' on' : '')+'" data-thpane="'+i+'"'+(i === sel ? ' aria-current="true"' : '')+'>'+
      '<span class="th-w">'+esc(md(it.date))+' '+esc(it.time)+(it.mine ? ' <span class="th-sent">보냄</span>' : '')+'</span><b>'+(it.mine ? '나 → '+esc(it.to || "") : esc((it.from||"").split("·")[0].replace(/<[^>]*>/g, "").replace(/["']/g, "").trim()))+'</b>'+
      (it.oneLine ? '<span class="th-one">'+esc(it.oneLine)+'</span>' : '')+(it.id !== m.id && tw.some(x => x.id === it.id && !flagOf(x)) ? '<span class="th-q th-warn">보안 확인 필요</span>' : '')+''+'</button></li>').join("")+'</ol></nav>';
    const panes = th.map((it, i) => {
      const x = it.id && MAILS.find(y => y.id === it.id);
      let inner;
      // 앞선 메일의 보안 경고는 흐름에 표시하고, 그 메일을 누르면 판정할 수 있다
      if(x && x.id === m.id) inner = mailContent(m, prefix, { tSum: extra.tSum });
      else if(x) inner = mailContent(x, cid + "-th-", { subj: kindTags(cleanSubj(x.subject)) + esc(cleanSubj(x.subject).main) });
      else inner = '<div class="from-row"><span class="from">'+(it.mine ? '<span class="th-sent">보냄</span> <b>나</b> → '+esc(it.to || "") : '<b>'+esc((it.from||"").split("·")[0].trim())+'</b>')+' · '+esc(md(it.date))+' '+esc(it.time)+'</span>'+
        (it.gw ? '<span class="open-btns"><a class="btn outline" href="'+esc(it.gw)+'" target="_blank" rel="noopener">그룹웨어 열기</a></span>' : '')+'</div>'+
        (it.oneLine ? blkOf("요약", [esc(it.oneLine)].concat((it.threadNew||[]).map(esc))) : '<p class="hint th-note">보낸 편지함에는 제목·받는 사람·시각만 기록해요. 내용은 그룹웨어에서 확인해 주세요.</p>');
      return '<div class="th-pane" data-pane="'+i+'"'+(i === sel ? '' : ' hidden')+'>'+inner+'</div>';
    }).join("");
    body = '<div class="body th-body"><div class="th-split">'+side+'<div class="th-main">'+panes+'</div></div></div>';
  }
  const cls = [m.importance === "low" ? "low" : "", isNew ? "new" : ""].filter(Boolean).join(" ");
  return '<details id="'+esc((prefix || "")+m.id)+'"'+(cls ? ' class="'+cls+'"' : '')+' data-mail="'+esc(m.id)+'"><summary>'+
    '<span class="m-time"><span>'+esc(m.time)+'</span>'+(prefix ? '<span class="m-date">'+esc(md(m.date))+'</span>' : '')+(isNew ? '<span class="vh">새 메일</span>' : '')+'</span>'+
    '<span class="m-who"><b>'+esc(w.name || "보낸 사람 없음")+'</b>'+(w.org ? '<span>'+esc(w.org)+'</span>' : '')+'</span>'+
    '<span class="m-main">'+
    '<span class="m-subj">'+kindTags(cs)+esc(cs.main)+(thMails.length > 1 ? '<span class="m-cnt" title="같은 대화 '+thMails.length+'통이 한 줄로 묶여 있어요"> · '+thMails.length+'통</span>' : '')+'</span>'+
    (sub ? '<span class="m-one">'+sub+'</span>' : '')+'</span>'+
    '<span class="m-tags">'+tags.join("")+'</span>'+
    '</summary>'+body+'</details>';
}
function dayLabel(date){
  const n = dayDiff(date);
  return (n===0?"오늘 · ":n===-1?"어제 · ":"") + date.replace(/-/g,".") + " ("+WD[new Date(date+"T00:00:00").getDay()]+")";
}
function listMails(){
  const recent = new Date(Date.now() - ${KEEP_DAYS}*864e5).toISOString().slice(0,10);
  return WORK.filter(m => !OPENMAP[m.id]) // 반복 메일도 받은 메일에는 날짜별로 모두 보여요(묶음은 반복 메일 칸에서)
    .filter(m => m.date >= recent || (m.tasks||[]).some(t => !doneMap[t.id])).sort((a,b) => (b.date+b.time).localeCompare(a.date+a.time));
}
function renderMails(){
  const sorted = listMails();
  // 날짜별로만 묶는다. 새 메일(아직 펼쳐 보지 않은 메일)은 그 자리에서 파란 표시로 구분
  const fresh = sorted.filter(isNewMail);
  const shown = sorted.filter(m => dayDiff(m.date) > -SHOW.mailDays || isNewMail(m));
  const left = sorted.length - shown.length;
  const groups = [];
  for(const m of shown){ const g = groups[groups.length-1]; if(g && g.date === m.date) g.items.push(m); else groups.push({date:m.date, items:[m]}); }
  const html = groups.map(g => '<div class="day">'+dayLabel(g.date)+' <span class="n">'+g.items.length+'</span></div><div class="acc mails">'+g.items.map(m => mailItem(m)).join("")+'</div>').join("");
  const nTaskMail = sorted.filter(m => openTaskN(m)).length, nWarn = sorted.filter(m => m.warning && !flagOf(m)).length;
  const lead = [fresh.length ? '새 메일 <b class="new-n">'+fresh.length+'통</b> <button type="button" class="btn ghost lead-btn" data-allread>모두 읽음으로</button>' : '새 메일 없음', nTaskMail ? '할 일이 있는 메일 <b>'+nTaskMail+'통</b>' : '', nWarn ? '확인할 보안 경고 <b>'+nWarn+'통</b>' : ''].filter(Boolean).join(' · ');
  document.getElementById("mailsLead").innerHTML = lead;
  document.getElementById("mails").innerHTML = (html ||
    '<div class="card"><div class="empty">'+ICON.inbox+'<b style="font-size:18px">최근 '+SHOW.mailDays+'일 동안 받은 메일이 없어요</b><span class="hint">새 메일이 오면 1분 안에 요약해서 여기에 보여 드릴게요.</span></div></div>') +
    moreBtn("mail", left, "지난 메일 더 보기 · "+left+"통");

  const promoBox = document.getElementById("promo");
  promoBox.style.display = PROMO.length ? "" : "none";
  if(PROMO.length){
    const ps = [...PROMO].sort((a,b) => (b.date+b.time).localeCompare(a.date+a.time));
    const wasOpen = promoBox.querySelector("details")?.open;
    promoBox.innerHTML = '<details'+(wasOpen?" open":"")+'><summary><span>광고·뉴스레터 '+ps.length+'통 <span class="hint" style="font-weight:500">· 알림 없이 모아 둬요</span></span><span aria-hidden="true">⌄</span></summary><div class="body promo-list">'+
      ps.slice(0, SHOW.promo).map(m => '<div class="promo-row"><span class="p-subj">'+esc(m.subject)+'</span><span class="p-from">'+esc((m.from||"").split("·")[0].trim())+'</span><span class="p-when">'+esc(md(m.date))+' '+esc(m.time)+'</span>'+
        (m.oneLine ? '<span class="p-one">'+esc(m.oneLine)+'</span>' : "")+'</div>').join("")+moreBtn("promo", ps.length - SHOW.promo)+'</div></details>';
  }
}
// 검색: 제목·보낸 사람·한 줄 요약·핵심 내용·할 일·첨부·묶음 이름 (대시보드에 있는 메일 전체, 광고 포함)
function haystack(m){
  return [m.subject, m.from, m.oneLine, (m.points||[]).join(" "), (m.attachments||[]).join(" "), (m.tasks||[]).map(t => t.text + " " + (t.owner||"") + " " + ((t.source && t.source.quote) || "")).join(" "),
    (m.series && m.series.name) || "", (m.threadNew||[]).join(" ")].join(" ").toLowerCase();
}
function renderSearch(){
  const q = document.getElementById("q").value.trim().toLowerCase();
  const res = document.getElementById("searchRes"), main = document.getElementById("main");
  if(!q){ res.style.display = "none"; main.style.display = ""; return; }
  const words = q.split(" ").filter(Boolean);
  const hits = MAILS.filter(m => { const h = haystack(m); return words.every(w => h.includes(w)); })
    .sort((a,b) => (b.date+b.time).localeCompare(a.date+a.time));
  main.style.display = "none"; res.style.display = "";
  document.getElementById("searchSum").textContent = "“"+document.getElementById("q").value.trim()+"” 검색 결과 "+hits.length+"통";
  document.getElementById("searchList").innerHTML = hits.length
    ? '<div class="acc mails">'+hits.slice(0, 50).map(m => mailItem(m, "s-")).join("")+'</div>'+(hits.length > 50 ? '<p class="hint">결과가 많아 최근 50통만 보여 드려요. 검색어를 더 붙여 보세요.</p>' : '')
    : '<div class="card"><div class="empty">'+ICON.inbox+'<b style="font-size:18px">찾는 메일이 없어요</b><span class="hint">대시보드에 남아 있는 최근 메일에서만 찾아요. 45일 지난 메일은 월별 보관 파일에 있어요.</span></div></div>';
}
document.getElementById("ownForm").addEventListener("submit", e => {
  e.preventDefault();
  const f = e.target, text = f.elements.text.value.trim(); if(!text) return;
  ownList.push({ id: "own#"+Date.now().toString(36), text, due: f.elements.due.value || null, at: new Date().toISOString() });
  store.set("gwmail.own", ownList);
  f.reset(); f.elements.text.focus();
  buildTasks(); render(); renderTabs();
});
document.addEventListener("change", e => {
  const id = e.target.dataset && e.target.dataset.id; if(!id) return;
  if(e.target.checked) doneMap[id] = new Date().toISOString(); else delete doneMap[id];
  store.set("gwmail.done", doneMap); render(); renderTabs();
});
let qTimer = null; // SearchInput: 입력 후 300ms 쉬었다가 찾고, 글자가 있을 때만 지우기 버튼
document.getElementById("q").addEventListener("input", e => {
  document.querySelector(".search-bar .clear").hidden = !e.target.value;
  clearTimeout(qTimer); qTimer = setTimeout(renderSearch, 300);
});
document.addEventListener("keydown", e => {
  const q = document.getElementById("q");
  // Ctrl+F: 대시보드 검색창으로 (검색창에 있을 때 한 번 더 누르면 브라우저 기본 찾기)
  if((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "f" && document.activeElement !== q){
    e.preventDefault(); q.focus(); q.select(); window.scrollTo({ top: 0, behavior: "auto" });
  }
  if(e.key === "Escape" && document.activeElement === q && q.value){ q.value = ""; document.querySelector(".search-bar .clear").hidden = true; renderSearch(); }
  if(e.key === "Escape"){ document.querySelectorAll(".srcinfo:hover, .srcinfo:focus-within").forEach(el => { el.classList.add("tip-off"); el.addEventListener("mouseleave", () => el.classList.remove("tip-off"), { once: true }); el.addEventListener("blur", () => el.classList.remove("tip-off"), { once: true }); }); }
});
document.addEventListener("click", e => {
  if(e.target.closest(".srcinfo") && !e.target.closest("a")){ e.preventDefault(); return; } // 근거 칩을 눌러도 체크되지 않게
  if(e.target.closest("[data-clear]")){ const q = document.getElementById("q"); q.value = ""; document.querySelector(".search-bar .clear").hidden = true; renderSearch(); q.focus(); return; }
  const rb = e.target.closest("[data-report]");
  if(rb){
    e.preventDefault();
    const m = MAILS.find(x => x.id === rb.dataset.report); if(!m) return;
    const text = reportText(m), label = rb.textContent;
    const done = () => { rb.textContent = "복사했어요"; setTimeout(() => { rb.textContent = label; }, 1600); };
    const fallback = () => { const ta = document.createElement("textarea"); ta.value = text; document.body.appendChild(ta); ta.select(); try { document.execCommand("copy"); } catch (err) {} ta.remove(); done(); };
    if(navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, fallback); else fallback();
    return;
  }
  const mdb = e.target.closest("[data-markdone]");
  if(mdb){ e.preventDefault(); doneMap[mdb.dataset.markdone] = new Date().toISOString(); store.set("gwmail.done", doneMap); render(); renderTabs(); return; }
  const arb = e.target.closest("[data-allread]");
  if(arb){ e.preventDefault(); markOpened(listMails().filter(isNewMail).map(m => m.id)); renderMails(); renderTabs(); return; }
  const icb = e.target.closest("[data-ics]");
  if(icb){ e.preventDefault(); const m = MAILS.find(x => x.id === icb.dataset.ics); if(m && m.event) downloadIcs(m); return; }
  const sb = e.target.closest("[data-series]");
  if(sb){ // 반복 메일 칸의 해당 묶음을 열고 그 위치로
    e.preventDefault();
    const name = sb.dataset.series, idx = SERIES.findIndex(x => x.name === name);
    if(!wide.matches) setTab("series");
    if(idx >= SHOW.series){ SHOW.series = idx + 1; renderSeries(); }
    const d = [...document.querySelectorAll("#series > details")].find(x => x.dataset.name === name);
    if(d){ d.open = true; d.scrollIntoView({behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block:"start"}); d.classList.add("flash"); setTimeout(() => d.classList.remove("flash"), 1600); }
    return;
  }
  const mo = e.target.closest("[data-more]");
  if(mo){
    e.preventDefault();
    const k = mo.dataset.more;
    if(k === "open") SHOW.open += 20;
    else if(k === "watch") SHOW.watch += 20;
    else if(k === "series") SHOW.series += 10;
    else if(k === "promo") SHOW.promo += 30;
    else if(k === "mail") SHOW.mailDays += 7;
    else if(k.indexOf("hist:") === 0){ const n = k.slice(5); SHOW.hist[n] = (SHOW.hist[n] || 10) + 20; }
    render(); renderSeries(); renderMails();
    return;
  }
  const dq = e.target.closest("[data-draftreq]");
  if(dq){ e.preventDefault(); const act = dq.closest(".reply-act"); const inp = act && act.querySelector(".reply-note"); const note = inp ? inp.value.trim().slice(0, 300) : "";
    draftReq[dq.dataset.draftreq] = { at: new Date().toISOString(), note }; store.set("gwmail.draftReq", draftReq);
    if(act) act.outerHTML = '<p class="hint" aria-live="polite">요청했어요'+(note ? ' (추가 요청: '+esc(note)+')' : '')+'. 1~2분 안에 여기에 바로 나타나요.</p>'; return; }
  const cr = e.target.closest("[data-copyreply]");
  if(cr){ e.preventDefault(); const m = MAILS.find(x => x.id === cr.dataset.copyreply); if(m && m.reply) copyReply(m.reply, cr); return; }
  if(e.target.closest("[data-reclaim]")){ e.preventDefault(); reclaimClicked = true; store.set("gwmail.reclaimReq", new Date().toISOString()); render(); renderSettings(); return; }
  if(e.target.closest("#setBtn")){ e.preventDefault(); renderSettings(); const d = document.getElementById("settings"); if(d.showModal) d.showModal(); else d.setAttribute("open", ""); return; }
  const outside = e.target.id === "settings" && (r => e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)(e.target.getBoundingClientRect()); // 창 바깥(배경) 누름
  if(e.target.closest("[data-setclose]") || outside){ const d = document.getElementById("settings"); if(d.close) d.close(); else d.removeAttribute("open"); return; }
  const ad = e.target.closest("[data-addtask]");
  if(ad){ // 메일을 바로 할 일로: 제목 그대로, 마감은 메일 받은 날짜 (한 메일에 하나만)
    e.preventDefault();
    const id = ad.dataset.addtask, m = MAILS.find(x => x.id === id);
    if(!m || (customMap[id]||[]).length) return;
    customMap[id] = [{ id: id+"#u"+Date.now().toString(36), text: m.subject, due: m.date || null, at: new Date().toISOString() }];
    store.set("gwmail.custom", customMap);
    buildTasks(); render(); renderTabs(); renderMails();
    const d = document.getElementById(OPENMAP[id] || id); if(d) d.open = true;
    return;
  }
  const uo = e.target.closest("[data-unown]");
  if(uo){
    e.preventDefault();
    const i = ownList.findIndex(c => c.id === uo.dataset.unown); if(i >= 0) ownList.splice(i, 1);
    delete doneMap[uo.dataset.unown]; store.set("gwmail.done", doneMap); store.set("gwmail.own", ownList);
    buildTasks(); render(); renderTabs();
    return;
  }
  const uc = e.target.closest("[data-uncustom]");
  if(uc){
    e.preventDefault();
    const mid = uc.dataset.mail, tid = uc.dataset.uncustom;
    customMap[mid] = (customMap[mid] || []).filter(c => c.id !== tid); if(!customMap[mid].length) delete customMap[mid];
    delete doneMap[tid]; store.set("gwmail.done", doneMap); store.set("gwmail.custom", customMap);
    buildTasks(); render(); renderTabs(); renderMails();
    return;
  }
  const mv = e.target.closest("[data-mine],[data-unmine]");
  if(mv){ // 지켜볼 일 ↔ 내 할 일
    e.preventDefault();
    if(mv.dataset.mine) mineMap[mv.dataset.mine] = new Date().toISOString(); else delete mineMap[mv.dataset.unmine];
    buildTasks();
    store.set("gwmail.mine", mineMap); render(); renderTabs(); renderMails();
    return;
  }
  const f = e.target.closest("[data-flag]");
  if(f){
    e.preventDefault();
    const id = f.dataset.flag;
    if(f.dataset.v) flagMap[id] = { v: f.dataset.v, at: new Date().toISOString() }; else delete flagMap[id];
    store.set("gwmail.flag", flagMap);
    render(); renderMails();
    const d = document.getElementById(OPENMAP[id] || id); if(d) d.open = true; // 대화 속 메일이면 대화 카드를 펼친 채로
    return;
  }
  const a = e.target.closest("[data-open]"); if(!a) return;
  e.preventDefault();
  const target = OPENMAP[a.dataset.open] || a.dataset.open;
  if(document.getElementById("searchRes").style.display !== "none"){ document.getElementById("q").value = ""; renderSearch(); }
  let d = document.getElementById(target);
  if(!d){ // "지난 메일 더 보기"에 가려진 메일이면 그 날짜까지 펼친다
    const m = MAILS.find(x => x.id === target);
    if(m){ SHOW.mailDays = Math.max(SHOW.mailDays, 1 - dayDiff(m.date)); renderMails(); d = document.getElementById(target); }
  }
  if(!d) return;
  if(!wide.matches && d.closest(".pane")) setTab(d.closest(".pane").dataset.pane);
  d.open = true; d.scrollIntoView({behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block:"center"});
  d.classList.add("flash"); setTimeout(() => d.classList.remove("flash"), 1600);
});
// 대화 흐름에서 한 통을 누르면 오른쪽 내용을 그 메일로 바꾼다
document.addEventListener("click", e => {
  const b = e.target.closest && e.target.closest("[data-thpane]"); if(!b) return;
  const sp = b.closest(".th-split"); if(!sp) return;
  sp.querySelectorAll("[data-thpane]").forEach(x => { const on = x === b; x.classList.toggle("on", on); if(on) x.setAttribute("aria-current", "true"); else x.removeAttribute("aria-current"); });
  sp.querySelectorAll(".th-pane").forEach(p => { p.hidden = p.dataset.pane !== b.dataset.thpane; });
  b.scrollIntoView({ block: "nearest", inline: "nearest" });
});
// 메일 카드를 펼치면 읽은 것으로 기록 (새 메일 표시를 끄고 숫자를 다시 센다. 목록 자리는 다음 화면 갱신 때 옮겨요)
document.addEventListener("toggle", e => {
  const d = e.target; if(!d.open || !d.dataset || !d.dataset.mail || openedMap[d.dataset.mail]) return;
  markOpened([d.dataset.mail]); d.classList.remove("new");
  const nl = d.querySelector(".m-time .vh"); if(nl) nl.remove();
  // 같은 메일이 다른 곳(검색 결과 등)에도 있으면 함께 표시를 끄고, '새로 온 메일' 숫자도 줄인다
  document.querySelectorAll('details.new[data-mail="'+CSS.escape(d.dataset.mail)+'"]').forEach(x => x.classList.remove("new"));
  const n = document.querySelector("#mailsLead .new-n"); if(n){ const k = newMails(); n.textContent = k+'통'; if(!k){ const b = document.querySelector("#mailsLead [data-allread]"); if(b) b.remove(); } }
  renderTabs();
}, true);
// 탭(1280px 미만): 마지막에 본 탭을 기억. 받은 메일 탭을 열면 그때까지 온 메일을 본 것으로 쳐요
const wide = matchMedia("(min-width:1280px)");
const mailKey = m => m.date + " " + m.time;
let seenAt = store.get("gwmail.seenAt");
function newMails(){ return listMails().filter(isNewMail).length; }
function markSeen(){
  const top = listMails()[0]; if(!top) return;
  if(!seenAt || mailKey(top) > seenAt){ seenAt = mailKey(top); store.set("gwmail.seenAt", seenAt); }
}
function renderTabs(){
  const main = document.getElementById("main"), cur = main.dataset.tab;
  if(cur === "mails" || wide.matches) markSeen();
  const open = tasks.filter(t => !doneMap[t.id] && t.kind !== "watch").length, n = newMails();
  document.getElementById("tcTasks").textContent = open;
  document.getElementById("tcMails").innerHTML = n ? '<span class="new" title="새로 온 메일 '+n+'통">'+n+'</span>' : "";
  document.getElementById("tcSeries").textContent = SERIES.length || "";
  document.querySelector('.ptabs [data-tab="series"]').style.display = SERIES.length ? "" : "none";
  for(const b of document.querySelectorAll(".ptabs .tab")){ const on = b.dataset.tab === cur; b.classList.toggle("on", on); b.setAttribute("aria-selected", on); b.tabIndex = on ? 0 : -1; }
}
function setTab(t, keep){
  if(t === "series" && !SERIES.length) t = "tasks";
  document.getElementById("main").dataset.tab = t;
  if(!keep) store.set("gwmail.tab", t);
  renderTabs();
}
document.querySelector(".ptabs").addEventListener("click", e => {
  const b = e.target.closest("[data-tab]"); if(!b) return;
  setTab(b.dataset.tab); window.scrollTo({ top: Math.min(window.scrollY, document.querySelector(".ptabs").offsetTop), behavior: "auto" });
});
document.querySelector(".ptabs").addEventListener("keydown", e => { // 좌우 화살표로 탭 이동
  if(e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
  const bs = [...document.querySelectorAll(".ptabs .tab")].filter(b => b.style.display !== "none");
  const i = bs.indexOf(document.activeElement); if(i < 0) return;
  const nb = bs[(i + (e.key === "ArrowRight" ? 1 : bs.length - 1)) % bs.length]; nb.focus(); nb.click();
});
wide.addEventListener("change", renderTabs);
render(); renderSeries(); renderMails();
setTab(store.get("gwmail.tab") || "tasks", true);
// 자동 새로 읽기: 수집기가 새 메일을 받으면 dashboard.html 을 다시 만든다. 열어 둔 화면은 2분마다(초안을 기다리는 동안은 30초마다)
// 새로 읽고, 다른 창에 있다가 돌아오면 바로 새로 읽는다. 펼쳐 둔 메일·검색어·스크롤 위치는 그대로 되살린다.
// 입력 칸에 글을 쓰는 중이거나 환경설정 창이 열려 있으면 다음 번으로 미룬다.
try {
  const keep = JSON.parse(sessionStorage.getItem("gwmail.keep") || "null"); sessionStorage.removeItem("gwmail.keep");
  if(keep){
    if(keep.q){ const q = document.getElementById("q"); q.value = keep.q; q.dispatchEvent(new Event("input")); }
    for(const id of keep.open || []){ const d = document.getElementById(id); if(d) d.open = true; }
    window.scrollTo(0, keep.y || 0);
  }
} catch {}
const loadedAt = Date.now();
function reloadKeep(){
  if(document.activeElement && /INPUT|TEXTAREA/.test(document.activeElement.tagName) && document.activeElement.value) return false;
  if(document.querySelector("dialog[open]")) return false;
  try { sessionStorage.setItem("gwmail.keep", JSON.stringify({ open: [...document.querySelectorAll("details[open][id]")].map(d => d.id), y: window.scrollY, q: document.getElementById("q").value })); } catch {}
  location.reload(); return true;
}
const draftWaiting = () => MAILS.some(m => draftPending(m) && Date.now() - new Date(reqAt(draftReq[m.id])).getTime() < 5 * 60000);
setInterval(() => {
  if(document.hidden) return;
  const age = Date.now() - loadedAt;
  if(age >= 2 * 60000 || (draftWaiting() && age >= 30000)) reloadKeep();
}, 15 * 1000);
document.addEventListener("visibilitychange", () => { if(!document.hidden && Date.now() - loadedAt >= 60000) reloadKeep(); });
</script></body></html>`, "utf8");
  renderTokens(ds, fontHref); // 환경설정 > 토큰 사용량 페이지
  renderWeekly(ds, fontHref); // 주간 업무보고 초안 검토 페이지
  console.log("rendered " + mails.length);
}

// 토큰 사용량 페이지(tokens.html): data/token-usage.jsonl 을 모아 적용 전·후 비교, 날짜별 막대, 최근 호출을 보여 준다
function renderTokens(ds, fontHref) {
  let rows = [];
  try { rows = fs.readFileSync(`${ROOT}/data/token-usage.jsonl`, "utf8").split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); } catch {}
  const tot = (r) => (r.input || 0) + (r.cacheWrite || 0) + (r.cacheRead || 0) + (r.output || 0);
  const fmt = (n) => Math.round(n).toLocaleString("ko-KR");
  const short = (n) => n >= 10000 ? (n / 10000).toFixed(n >= 100000 ? 0 : 1).replace(/\.0$/, "") + "만" : fmt(n);
  const kday = (iso) => new Date(new Date(iso).getTime() + 9 * 3600e3).toISOString().slice(0, 10);
  const today = kday(new Date().toISOString());
  const weekAgo = kday(new Date(Date.now() - 6 * 86400e3).toISOString());
  const sumOf = (arr) => arr.reduce((s, r) => s + tot(r), 0);
  const leanStart = rows.filter((r) => r.mode === "lean").map((r) => r.at).sort()[0] || null;
  // 묶음 비교
  const grp = (mode, kind) => { const a = rows.filter((r) => r.mode === mode && r.kind === kind); const mails = a.reduce((s, r) => s + (r.mails || 0), 0);
    return { n: a.length, mails, perCall: a.length ? sumOf(a) / a.length : 0, perMail: mails ? sumOf(a) / mails : 0,
      inp: a.length ? a.reduce((s, r) => s + (r.input || 0) + (r.cacheWrite || 0), 0) / a.length : 0, read: a.length ? a.reduce((s, r) => s + (r.cacheRead || 0), 0) / a.length : 0,
      out: a.length ? a.reduce((s, r) => s + (r.output || 0), 0) / a.length : 0, turns: a.length ? a.reduce((s, r) => s + (r.turns || 0), 0) / a.length : 0 }; };
  const before = grp("before", "summary"), after = grp("lean", "summary"), draft = grp("lean", "draft");
  const cut = before.perCall && after.n ? Math.round((1 - after.perCall / before.perCall) * 100) : null;
  // 날짜별 합계 (기록이 있는 날, 최근 21일)
  const byDay = new Map();
  for (const r of rows) { const d = kday(r.at); const x = byDay.get(d) || { total: 0, calls: 0, mails: 0, lean: 0 }; x.total += tot(r); x.calls++; x.mails += r.mails || 0; if (r.mode === "lean") x.lean++; byDay.set(d, x); }
  const days = [...byDay.entries()].sort().slice(-21);
  const max = Math.max(1, ...days.map(([, x]) => x.total));
  const niceMax = (() => { const p = Math.pow(10, Math.floor(Math.log10(max))); return Math.ceil(max / p) * p; })();
  const WDN = ["일", "월", "화", "수", "목", "금", "토"];
  const dlabel = (d) => { const t = new Date(d + "T00:00:00"); return `${t.getMonth() + 1}/${t.getDate()}(${WDN[t.getDay()]})`; };
  const leanDay = leanStart ? kday(leanStart) : null;
  const bars = days.map(([d, x]) => `<div class="bar-col${leanDay && d === leanDay ? " lean-start" : ""}" tabindex="0" data-tip="${dlabel(d)} · ${fmt(x.total)}토큰 · 호출 ${x.calls}회 · 메일 ${x.mails}통">` +
    `<div class="bar-val">${short(x.total)}</div><div class="tbar" style="height:${(x.total / niceMax * 100).toFixed(1)}%"></div><div class="bar-x">${dlabel(d).replace(/\(.\)/, "")}</div></div>`).join("");
  const grid = [1, 0.5].map((f) => `<div class="gl" style="bottom:${f * 100}%"><span>${short(niceMax * f)}</span></div>`).join("");
  const recent = rows.slice().sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, 20);
  const hm = (iso) => { const d = new Date(new Date(iso).getTime() + 9 * 3600e3).toISOString(); return `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))} ${d.slice(11, 16)}`; };
  const kindTxt = (r) => (r.kind === "draft" ? "초안" : "요약") + (r.mode === "before" ? " · 적용 전" : "");
  const cmpRow = (label, g) => g.n ? `<tr><th scope="row">${label}</th><td>${g.n}</td><td>${g.mails}</td><td>${fmt(g.perCall)}</td><td>${fmt(g.inp)} / ${fmt(g.read)} / ${fmt(g.out)}</td><td>${g.mails ? fmt(g.perMail) : "-"}</td><td>${g.turns.toFixed(1)}</td></tr>` : "";
  const stat = (v, label) => `<div class="card"><span class="value">${v}</span><span class="label">${label}</span></div>`;
  const html = `<!doctype html>
<html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>토큰 사용량</title>
<link rel="stylesheet" href="${fontHref}">
<style>${ds}</style>
<style>${PAGE_CSS}
.back{display:inline-flex;align-items:center;gap:var(--space-2);font-weight:700;color:var(--primary-text);text-decoration:none}
.chart{position:relative;height:220px;margin:var(--space-4) 0 var(--space-2);padding-left:44px}
.chart .gl{position:absolute;left:44px;right:0;border-top:1px solid var(--border);height:0}
.chart .gl span{position:absolute;left:-44px;top:-9px;width:40px;text-align:right;font-size:12px;color:var(--text-muted)}
.chart .base{position:absolute;left:44px;right:0;bottom:0;border-top:1px solid var(--border-strong)}
.bars{position:absolute;left:44px;right:0;top:0;bottom:0;display:flex;align-items:flex-end;gap:4px}
.bar-col{position:relative;flex:1 1 0;height:100%;display:flex;flex-direction:column;justify-content:flex-end;align-items:center;min-width:0;outline:none}
.bar-col .tbar{width:100%;max-width:28px;background:var(--chart-bar,var(--primary));border-radius:4px 4px 0 0;min-height:2px}
.bar-col:hover .tbar,.bar-col:focus .tbar{filter:brightness(.88)}
.bar-col .bar-val{font-size:11px;color:var(--text-muted);margin-bottom:2px;white-space:nowrap}
.bar-col .bar-x{position:absolute;top:100%;margin-top:6px;font-size:11px;color:var(--text-muted);white-space:nowrap}
.bar-col.lean-start::before{content:"";position:absolute;left:-3px;top:0;bottom:0;border-left:2px dashed var(--text-muted)}
.bar-col.lean-start::after{content:"절감 적용";position:absolute;right:calc(100% + 6px);top:0;font-size:11px;color:var(--text-muted);white-space:nowrap;background:var(--surface);padding:0 2px}
.chart-foot{height:28px}
.tip{position:fixed;z-index:10;pointer-events:none;background:var(--text);color:var(--surface);font-size:13px;line-height:20px;padding:6px 10px;border-radius:var(--radius-md);display:none;white-space:nowrap}
.ttbl{width:100%;border-collapse:collapse;font-size:14px;font-variant-numeric:tabular-nums}
.ttbl th,.ttbl td{padding:10px 12px;border-top:1px solid var(--border);text-align:right;white-space:nowrap}
.ttbl thead th{background:var(--surface-subtle);font-size:12px;color:var(--text-muted);border-top:0}
.ttbl th[scope=row],.ttbl td:first-child,.ttbl thead th:first-child{text-align:left}
.tcard{padding:0;overflow-x:auto}
.note{font-size:14px;line-height:22px;color:var(--text-muted);margin:var(--space-6) 0 0}
@media (max-width:767px){.stats{grid-template-columns:repeat(2,minmax(0,1fr))}.bar-col .bar-val{display:none}.bar-col:nth-child(even) .bar-x{visibility:hidden}}
</style>
</head>
<body><div class="wrap">
  <header class="top"><h1>토큰 사용량</h1><a class="back" href="dashboard.html">← 메일 할 일로</a></header>
  ${rows.length ? `
  <section class="stats" aria-label="요약">
    ${stat(short(sumOf(rows.filter((r) => kday(r.at) === today))), "오늘")}
    ${stat(short(sumOf(rows.filter((r) => kday(r.at) >= weekAgo))), "최근 7일")}
    ${stat(after.n ? short(after.perCall) : "-", "요약 1회 평균 (적용 후)")}
    ${stat(cut != null ? cut + "%" : "-", "적용 전보다 줄어든 양 (요약 1회)")}
  </section>
  <div class="sec"><h2>날짜별 사용량</h2><span class="hint">요약·초안 호출 합계 · 막대에 올리면 자세히</span></div>
  <div class="card"><div class="chart" role="img" aria-label="날짜별 토큰 사용량 막대 그래프">${grid}<div class="base"></div><div class="bars">${bars}</div></div><div class="chart-foot"></div></div>
  <div class="sec"><h2>적용 전·후 비교</h2><span class="hint">${leanStart ? `절감 적용 ${hm(leanStart)}부터` : ""}</span></div>
  <div class="card tcard"><table class="ttbl"><thead><tr><th scope="col">구분</th><th scope="col">호출</th><th scope="col">메일</th><th scope="col">호출당 합계</th><th scope="col">새 입력 / 캐시 읽기 / 출력</th><th scope="col">메일 1통당</th><th scope="col">평균 턴</th></tr></thead>
  <tbody>${cmpRow("적용 전 요약", before)}${cmpRow("적용 후 요약", after)}${cmpRow("답장 초안", draft)}</tbody></table></div>
  <div class="sec"><h2>최근 호출</h2><span class="hint">최근 20건</span></div>
  <div class="card tcard"><table class="ttbl"><thead><tr><th scope="col">시각</th><th scope="col">종류</th><th scope="col">메일</th><th scope="col">새 입력</th><th scope="col">캐시 읽기</th><th scope="col">출력</th><th scope="col">합계</th></tr></thead>
  <tbody>${recent.map((r) => `<tr><td>${hm(r.at)}</td><td>${kindTxt(r)}</td><td>${r.mails || "-"}</td><td>${fmt((r.input || 0) + (r.cacheWrite || 0))}</td><td>${fmt(r.cacheRead || 0)}</td><td>${fmt(r.output || 0)}</td><td>${fmt(tot(r))}</td></tr>`).join("")}</tbody></table></div>
  <p class="note">새 입력은 처음 읽은 글, 캐시 읽기는 같은 글을 다시 읽은 양이에요. 캐시 읽기는 요금제 한도에서 훨씬 가볍게 계산돼요. Max 요금제 한도의 몇 %인지는 여기서 알 수 없어요. Claude 앱의 사용량 화면에서 확인해 주세요.</p>
  ` : `<p class="note">아직 기록이 없어요. 터미널에서 node tools/token-report.mjs --baseline 을 실행하면 적용 전 기록을 가져와요.</p>`}
</div>
<div class="tip" id="tip" role="tooltip"></div>
<script>
const tip = document.getElementById("tip");
const show = (el, x, y) => { tip.textContent = el.dataset.tip; tip.style.display = "block"; const w = tip.offsetWidth; tip.style.left = Math.max(8, Math.min(window.innerWidth - w - 8, x - w / 2)) + "px"; tip.style.top = (y - 44) + "px"; };
document.querySelectorAll(".bar-col").forEach(el => {
  el.addEventListener("mousemove", e => show(el, e.clientX, e.clientY));
  el.addEventListener("mouseleave", () => { tip.style.display = "none"; });
  el.addEventListener("focus", () => { const r = el.getBoundingClientRect(); show(el, r.left + r.width / 2, r.top + 20); });
  el.addEventListener("blur", () => { tip.style.display = "none"; });
});
</script></body></html>`;
  fs.writeFileSync(`${ROOT}/tokens.html`, html, "utf8");
}

// ---------- 주간 업무보고 초안 검토 페이지(weekly.html) ----------
const hesc = (v) => String(v ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
// data/weekly/<월요일>.json(초안)과 <월요일>-template.xlsx(양식)를 넣어 두고, 화면에서 고른·고친 내용으로 엑셀을 만든다.
function weeklyLatest() {
  const dir = `${ROOT}/data/weekly`;
  let names = []; try { names = fs.readdirSync(dir).filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort(); } catch { return null; }
  for (const f of names.reverse()) { try { const d = JSON.parse(fs.readFileSync(`${dir}/${f}`, "utf8")); if (d && d.draft && fs.existsSync(`${dir}/${d.template}`)) return d; } catch {} }
  return null;
}
function renderWeekly(ds, fontHref) {
  const d = weeklyLatest(), out = `${ROOT}/weekly.html`;
  if (!d && !CFG.weeklyDir) { try { fs.unlinkSync(out); } catch {} return; }
  // 탭 두 개: 한 일 기록(월~금 입력) · 주간 업무보고(초안 검토·엑셀 받기). 초안이 아직 없어도 기록 탭은 쓴다.
  const tpl = d ? fs.readFileSync(`${ROOT}/data/weekly/${d.template}`).toString("base64") : "";
  const json = JSON.stringify(d ? { monday: d.monday, fileName: d.fileName, sheet: d.sheet, labels: d.labels, periods: d.periods, draft: d.draft, createdAt: d.createdAt } : null).replace(/</g, "\\u003c");
  const js = fs.readFileSync(`${__dirname}/lib/weekly-page.js`, "utf8");
  const made = d ? new Date(d.createdAt) : null, mm = made ? `${made.getMonth() + 1}/${made.getDate()} ${String(made.getHours()).padStart(2, "0")}:${String(made.getMinutes()).padStart(2, "0")}` : "";
  const when = `매주 ${["일", "월", "화", "수", "목", "금", "토"][CFG.weeklyDay ?? 5]}요일 ${CFG.weeklyHour ?? 15}시 이후`;
  const html = `<!doctype html>
<html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>주간 업무보고</title>
<link rel="stylesheet" href="${fontHref}">
<style>${ds}</style>
<style>${PAGE_CSS}
.wrap{max-width:1100px}
[hidden]{display:none!important}
.back{display:inline-flex;align-items:center;gap:var(--space-2);font-weight:700;color:var(--primary-text);text-decoration:none}
.wtabs{display:flex;margin:0 0 var(--space-6)}
.wtabs .tab{flex:0 0 auto;padding:0 var(--space-5)}
.wmeta{margin:0 0 var(--space-2);color:var(--text-muted);font-size:14px;line-height:22px}
.wnotes{margin:var(--space-3) 0 0;padding:var(--space-3) var(--space-4) var(--space-3) var(--space-8);background:var(--surface-subtle);border-radius:var(--radius-md);font-size:14px;line-height:22px;color:var(--text-muted)}
.wnotes li+li{margin-top:var(--space-1)}
.wgrid{display:grid;grid-template-columns:minmax(0,1fr);gap:var(--space-4)}
.wcell{display:flex;flex-direction:column;gap:var(--space-3)}
.wcell-h{display:flex;align-items:baseline;justify-content:space-between;gap:var(--space-2)}
.wcell-h h3{margin:0;font-size:16px;line-height:24px;font-weight:700}
.wtext{width:100%;min-height:96px;padding:var(--space-3);font:inherit;font-size:15px;line-height:24px;resize:vertical;overflow:hidden}
.woff{display:flex;flex-wrap:wrap;align-items:center;gap:var(--space-2);font-size:13px;color:var(--text-muted)}
.woff span{flex-basis:100%}
.woff .btn{min-height:0;height:32px;padding:0 var(--space-3);font-size:13px}
.wprev summary{cursor:pointer;font-size:13px;color:var(--text-muted)}
.wprev ul{margin:var(--space-2) 0 0;padding-left:var(--space-5);font-size:13px;line-height:20px;color:var(--text-muted)}
.wprev li+li{margin-top:2px}
.wbar{position:sticky;bottom:0;z-index:5;margin-top:var(--space-8);padding:var(--space-4);background:var(--surface);border:1px solid var(--border);border-radius:var(--radius-lg);box-shadow:var(--shadow-md,0 4px 16px rgba(0,0,0,.08));display:flex;flex-wrap:wrap;gap:var(--space-3);align-items:center}
.wbar .wnote{flex:1 1 280px;min-width:0;height:44px;min-height:0}
.wbar .sp{flex:1 0 0}
.wstatus{flex-basis:100%;margin:0;font-size:14px;color:var(--primary-text)}
.wvers{flex-basis:100%;font-size:14px;color:var(--text-muted)}
.wvers summary{cursor:pointer;min-height:32px;display:flex;align-items:center}
.wvers ul{list-style:none;margin:var(--space-2) 0 0;padding:0;max-height:240px;overflow:auto}
.wvers li{display:flex;align-items:center;gap:var(--space-2);padding:var(--space-1) 0;border-top:1px solid var(--border)}
.wvers .wv-t{flex:1 1 auto;min-width:0;color:var(--text)}
.wvers .btn{min-height:0;height:32px;padding:0 var(--space-3);font-size:13px}
/* 한 일 기록 탭 */
.lhead{display:flex;align-items:center;justify-content:space-between;gap:var(--space-3);flex-wrap:wrap;margin-bottom:var(--space-4)}
.lhead h2{margin:0;font-size:20px;line-height:28px}
.lnav{display:flex;gap:var(--space-2)}
.ldays{display:grid;grid-template-columns:minmax(0,1fr);gap:var(--space-3)}
.lday{display:flex;flex-direction:column;gap:var(--space-2)}
.lday.today{box-shadow:inset 0 0 0 2px var(--primary)}
.lday-h{display:flex;align-items:baseline;gap:var(--space-2)}
.lday-h h3{margin:0;font-size:16px;line-height:24px;font-weight:700}
.lday-h .badge{font-size:12px}
.lday-h .cnt{margin-left:auto;font-size:13px;color:var(--text-muted)}
.ltext{width:100%;min-height:88px;padding:var(--space-2) var(--space-3);font:inherit;font-size:15px;line-height:24px;resize:vertical;overflow:hidden}
.lnote{margin:var(--space-4) 0 0;color:var(--text-muted);font-size:14px;line-height:22px}
</style>
</head>
<body><div class="wrap">
  <header class="top"><h1>주간 업무보고</h1><a class="back" href="dashboard.html">← 메일 할 일로</a></header>
  <nav class="tabs wtabs" role="tablist" aria-label="주간 업무보고 보기">
    <button type="button" class="tab" role="tab" id="tabLog" data-wtab="log" aria-controls="paneLog">한 일 기록</button>
    <button type="button" class="tab" role="tab" id="tabDraft" data-wtab="draft" aria-controls="paneDraft">주간 업무보고</button>
  </nav>

  <section id="paneLog" role="tabpanel" aria-labelledby="tabLog">
    <div class="lhead"><h2 id="lTitle"></h2><div class="lnav"><button type="button" class="btn ghost" id="lPrev">← 지난주</button><button type="button" class="btn ghost" id="lNext">다음 주 →</button></div></div>
    <div class="ldays" id="lDays"></div>
    <p class="lnote">요일마다 한 줄에 하나씩 적으면 바로 저장돼요. 적어 둔 일은 ${when} 주간 업무보고 초안을 만들 때 '진행 업무'에 빠짐없이 들어가요. 메일에 남지 않는 일(현장 지원, PC 설치, 구두 요청)을 적어 두세요. 기록은 이 브라우저에 남아요.</p>
  </section>

  <section id="paneDraft" role="tabpanel" aria-labelledby="tabDraft" hidden>
  ${d ? `
  <p class="wmeta"><strong>${hesc(d.fileName)}</strong> · ${hesc(mm)}에 만듦 · 양식 ${hesc(d.base)} · 참고한 메일 ${d.mails || 0}통 · 한 일 기록 ${d.logs || 0}건${d.note ? ` · 추가 요청: ${hesc(d.note)}` : ""}</p>
  <p class="wmeta">글상자 내용이 그대로 엑셀 칸에 들어가요. 지우거나 고치면 바로 반영되고, 고친 내용은 이 브라우저에 남아요. 업무보고 폴더에는 아무것도 쓰지 않아요.</p>
  ${d.draft.notes && d.draft.notes.length ? `<ul class="wnotes">${d.draft.notes.map((n) => `<li>${hesc(n)}</li>`).join("")}</ul>` : ""}
  <div id="wbody"></div>
  <div class="wbar" role="region" aria-label="초안 작업">
    <input class="input wnote" id="wnote" maxlength="500" placeholder="다시 만들 때 요청 (예: 12/10 서버 점검 넣어 줘)" aria-label="다시 만들 때 추가 요청">
    <button type="button" class="btn secondary" id="wregen">다시 만들기</button>
    <span class="sp"></span>
    <button type="button" class="btn ghost" id="wsave">버전 저장</button>
    <button type="button" class="btn ghost" id="wreset" hidden>처음 초안으로</button>
    <button type="button" class="btn primary" id="wdown">엑셀 받기</button>
    <p class="wstatus" id="wstatus" hidden role="status"></p>
    <details class="wvers" id="wvers" hidden><summary>저장한 버전 <span id="wverN">0</span>개</summary><ul id="wverList"></ul></details>
  </div>` : `<div class="card"><p class="wempty">아직 초안이 없어요. ${when}에 한 일 기록과 메일·할 일로 다음 보고서 초안을 만들어요.</p></div>`}
  </section>
</div>
<script id="wdata" type="application/json">${json}</script>
<script id="wtpl" type="text/plain">${tpl}</script>
<script>${js.replace(/<\/script/gi, "<\\/script")}</script>
</body></html>`;
  fs.writeFileSync(out, html, "utf8");
}

// 답장 초안 저장: { [메일id]: 초안 } 파일을 받아 data/mails.json 에 넣는다 (run.mjs --draft · 대시보드 '초안 만들기')
function setReply(file) {
  const upd = readJson(file, {}), arr = readJson(DATA, []);
  let n = 0;
  for (const m of arr) if (typeof upd[m.id] === "string" && upd[m.id].trim()) { m.reply = upd[m.id].trim().slice(0, 3000); m.replyAt = new Date().toISOString(); n++; }
  if (n) { fs.writeFileSync(DATA + ".tmp", JSON.stringify(arr, null, 1), "utf8"); fs.renameSync(DATA + ".tmp", DATA); }
  console.log("reply " + n);
}

const [, , cmd, a1, a2] = process.argv;
if (cmd === "ingest") { ingest(a1, a2); render(); }
else if (cmd === "brief") brief();
else if (cmd === "series-context") seriesContext(a1);
else if (cmd === "ingest-receipts") ingestReceipts(a1);
else if (cmd === "thread-context") threadContext(a1);
else if (cmd === "sender-context") senderContext(a1);
else if (cmd === "recent-context") recentContext();
else if (cmd === "set-reply") { setReply(a1); render(); }
else render();
