// weekly.html 화면 스크립트 (build.js 가 그대로 끼워 넣음)
// 탭 1 '한 일 기록': 월~금 한 일을 브라우저 저장소(gwmail.worklog)에 적는다. 수집기가 읽어 주간 업무보고 초안의 근거로 쓴다.
// 탭 2 '주간 업무보고': 초안 검토·수정·엑셀 받기. 고친 내용은 gwmail.weekly.<월요일>에 남고, '엑셀 받기'를 누를 때만 엑셀을 만든다.
(function () {
  "use strict";
  const D = JSON.parse(document.getElementById("wdata").textContent);
  const TPL = document.getElementById("wtpl").textContent.trim();
  const esc = (s) => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const pad = (n) => String(n).padStart(2, "0");
  const ymd = (d) => d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());

  // ---------- 탭 ----------
  const tabs = [...document.querySelectorAll("[data-wtab]")];
  function showTab(name, push) {
    tabs.forEach((t) => { const on = t.dataset.wtab === name; t.classList.toggle("on", on); t.setAttribute("aria-selected", on ? "true" : "false"); t.tabIndex = on ? 0 : -1; document.getElementById(t.getAttribute("aria-controls")).hidden = !on; });
    if (push) history.replaceState(null, "", "#" + name);
    try { localStorage.setItem("gwmail.weeklyTab", name); } catch (e) {}
  }
  tabs.forEach((t, i) => {
    t.addEventListener("click", () => showTab(t.dataset.wtab, true));
    t.addEventListener("keydown", (e) => { if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return; const n = tabs[(i + (e.key === "ArrowRight" ? 1 : tabs.length - 1)) % tabs.length]; n.focus(); showTab(n.dataset.wtab, true); });
  });
  let first = location.hash.slice(1);
  if (!tabs.some((t) => t.dataset.wtab === first)) { try { first = localStorage.getItem("gwmail.weeklyTab") || ""; } catch (e) { first = ""; } }
  if (!tabs.some((t) => t.dataset.wtab === first)) first = D ? "draft" : "log";
  showTab(first, false);

  // ---------- 한 일 기록 (월~금) ----------
  const LOG = "gwmail.worklog", DAYS = ["일", "월", "화", "수", "목", "금", "토"];
  let mem = null; // 저장소를 못 쓰는 환경이면 이 화면에서만 들고 있는다
  const readLog = () => { if (mem) return mem.slice(); try { const a = JSON.parse(localStorage.getItem(LOG) || "[]"); return Array.isArray(a) ? a : []; } catch (e) { return []; } };
  const writeLog = (a) => {
    if (!mem) { try { localStorage.setItem(LOG, JSON.stringify(a)); return; } catch (e) { mem = []; const w = document.querySelector(".lnote"); if (w) w.textContent = "이 브라우저에 기록을 저장하지 못했어요. 지금 적은 내용은 새로 고치면 사라져요."; } }
    mem = a.slice();
  };
  const monOf = (d) => { const x = new Date(d.getFullYear(), d.getMonth(), d.getDate()); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return x; };
  const today = new Date(), thisMon = monOf(today);
  let week = new Date(thisMon); // 보는 주의 월요일 (토·일에도 이번 주 월~금을 보여 준다)
  const logDays = document.getElementById("lDays");
  // 요일마다 글상자 하나: 한 줄이 한 건. 적는 대로 저장한다 (저장 모양은 [{ id, date, text, at }] 그대로)
  const fit = (ta) => { ta.style.height = "auto"; ta.style.height = Math.max(88, ta.scrollHeight + 2) + "px"; };
  function renderLog() {
    const all = readLog(), todayS = ymd(today);
    const days = [0, 1, 2, 3, 4].map((k) => { const d = new Date(week); d.setDate(d.getDate() + k); return d; });
    const md = (d) => (d.getMonth() + 1) + "/" + d.getDate();
    const isThis = +week === +thisMon;
    document.getElementById("lTitle").textContent = (isThis ? "이번 주 " : "") + md(days[0]) + " ~ " + md(days[4]);
    document.getElementById("lNext").disabled = isThis;
    logDays.innerHTML = days.map((d) => {
      const s = ymd(d), lines = all.filter((x) => x.date === s).map((x) => x.text);
      return '<div class="card lday' + (s === todayS ? " today" : "") + '"><div class="lday-h"><h3><label for="lt-' + s + '">' + DAYS[d.getDay()] + "요일 " + md(d) + "</label></h3>" + (s === todayS ? '<span class="badge">오늘</span>' : "") + '<span class="cnt" data-cnt="' + s + '">' + (lines.length ? lines.length + "건" : "") + "</span></div>" +
        '<textarea class="input ltext" id="lt-' + s + '" data-date="' + s + '" placeholder="' + (s > todayS ? "예정된 일을 적어 두어도 돼요" : "한 줄에 하나씩 적어요\n예) 2층 PC 2대 윈도우 재설치\n예) 방화벽 정책 점검") + '">' + esc(lines.join("\n")) + "</textarea></div>";
    }).join("");
    logDays.querySelectorAll(".ltext").forEach(fit);
  }
  function saveDay(ta) {
    const s = ta.dataset.date, now = new Date().toISOString();
    const lines = ta.value.split("\n").map((l) => l.replace(/^\s*[-·•*]\s*/, "").trim()).filter(Boolean).map((l) => l.slice(0, 300));
    const a = readLog().filter((x) => x.date !== s);
    lines.forEach((t, k) => a.push({ id: s + "-" + k, date: s, text: t, at: now }));
    writeLog(a);
    const c = logDays.querySelector('[data-cnt="' + s + '"]'); if (c) c.textContent = lines.length ? lines.length + "건 · 저장됨" : "";
  }
  let saveT = null;
  logDays.addEventListener("input", (e) => {
    const ta = e.target; if (!ta.classList.contains("ltext")) return;
    fit(ta); clearTimeout(saveT); saveT = setTimeout(() => saveDay(ta), 400);
  });
  logDays.addEventListener("focusout", (e) => { if (e.target.classList.contains("ltext")) { clearTimeout(saveT); saveDay(e.target); } });
  document.getElementById("lPrev").addEventListener("click", () => { week.setDate(week.getDate() - 7); renderLog(); });
  document.getElementById("lNext").addEventListener("click", () => { if (+week < +thisMon) { week.setDate(week.getDate() + 7); renderLog(); } });
  window.addEventListener("storage", (e) => { if (e.key === LOG && !(document.activeElement && document.activeElement.classList.contains("ltext"))) renderLog(); });
  renderLog();

  // ---------- 주간 업무보고 초안 ----------
  if (!D) return;
  const KEY = "gwmail.weeklyText." + D.monday, REQ = "gwmail.weeklyReq";
  const CELLS = [
    { sec: "done", k: "pgm", ref: "D4", label: "PGM" }, { sec: "done", k: "infra", ref: "D5", label: "Infra" }, { sec: "done", k: "etc", ref: "D6", label: "ETC." },
    { sec: "plan", k: "pgm", ref: "D7", label: "PGM", dash: true }, { sec: "plan", k: "infra", ref: "D8", label: "Infra" }, { sec: "plan", k: "etc", ref: "D9", label: "ETC." },
    { sec: "misc", ref: "D10", label: "기타", plain: true },
  ];
  const SECS = [{ sec: "done", title: "진행 업무", range: D.periods.done }, { sec: "plan", title: "진행 예정 업무", range: D.periods.plan }, { sec: "misc", title: "기타", range: null }];
  const dotDate = (s) => s.replace(/-/g, ".");
  const groupsOf = (c) => [].concat((c.sec === "misc" ? D.draft.misc : (D.draft[c.sec] || {})[c.k]) || []);

  // AI 초안을 칸 글자로 (lib/weekly.mjs cellText 와 같은 규칙). 꺼진 항목(근거 없는 지난주 예정)은 글에 넣지 않고 따로 보여 준다
  function draftText(c) {
    return groupsOf(c).map((g) => { const items = (g.items || []).filter((i) => i.on !== false && String(i.text || "").trim()); if (!items.length) return ""; const t = String(g.title || "").trim(), bare = c.plain && !t; return (t ? t + "\n" : "") + items.map((i) => (bare ? "" : "- ") + String(i.text).trim()).join("\n"); }).filter(Boolean).join("\n\n");
  }
  const offItems = (c) => groupsOf(c).flatMap((g) => (g.items || []).filter((i) => i.on === false && String(i.text || "").trim()));
  const whyItems = (c) => groupsOf(c).flatMap((g) => (g.items || []).filter((i) => i.on !== false && i.why));
  const fresh = () => { const t = {}; CELLS.forEach((c) => { t[c.ref] = draftText(c); }); return { createdAt: D.createdAt, texts: t, edited: false }; };
  // 버전: 고친 글을 이름표와 함께 이 브라우저에 남긴다 (최근 20개). 되돌리기·다시 만들기·새 초안 전에는 자동으로 남긴다
  const VKEY = "gwmail.weeklyVer." + D.monday, VMAX = 20;
  const readVers = () => { try { const a = JSON.parse(localStorage.getItem(VKEY) || "[]"); return Array.isArray(a) ? a : []; } catch (e) { return []; } };
  const sameTexts = (a, b) => CELLS.every((c) => String((a || {})[c.ref] || "") === String((b || {})[c.ref] || ""));
  function addVer(texts, label) {
    const a = readVers();
    if (a.some((v) => sameTexts(v.texts, texts))) return false;
    a.unshift({ at: new Date().toISOString(), label, texts: Object.assign({}, texts) });
    try { localStorage.setItem(VKEY, JSON.stringify(a.slice(0, VMAX))); } catch (e) { return false; }
    renderVers(); return true;
  }
  const two = (n) => (n < 10 ? "0" : "") + n;
  const whenOf = (iso) => { const d = new Date(iso); return two(d.getMonth() + 1) + "/" + two(d.getDate()) + " " + two(d.getHours()) + ":" + two(d.getMinutes()); };
  const itemCount = (texts) => CELLS.reduce((n, c) => n + String((texts || {})[c.ref] || "").split("\n").filter((l) => /^\s*-\s+\S/.test(l)).length, 0);
  function renderVers() {
    const box = document.getElementById("wvers"); if (!box) return;
    const a = readVers(); box.hidden = !a.length;
    document.getElementById("wverN").textContent = a.length;
    document.getElementById("wverList").innerHTML = a.map((v, i) => '<li><span class="wv-t"><b>' + esc(whenOf(v.at)) + "</b> · " + esc(v.label || "저장") + " · 항목 " + itemCount(v.texts) + "개</span>" +
      '<button type="button" class="btn ghost" data-vload="' + i + '">불러오기</button><button type="button" class="btn ghost" data-vdel="' + i + '">지우기</button></li>').join("");
  }
  const load = () => {
    try {
      const s = JSON.parse(localStorage.getItem(KEY) || "null");
      if (s && s.texts) { if (s.createdAt === D.createdAt) return s; if (s.edited) addVer(s.texts, "새 초안 전에 고친 내용"); }
    } catch (e) {}
    return fresh();
  };
  let st = load();
  const save = () => { st.edited = true; try { localStorage.setItem(KEY, JSON.stringify(st)); } catch (e) {} document.getElementById("wreset").hidden = false; };
  // 엑셀에 들어갈 글: 끝 공백 줄만 정리. 비어 있는 예정 PGM 은 "-"
  const cellText = (c) => { const t = String(st.texts[c.ref] || "").replace(/[ \t]+$/gm, "").replace(/^\n+|\n+$/g, ""); return t || (c.dash ? "-" : ""); };

  function cellHtml(c, ci) {
    const off = offItems(c), why = whyItems(c);
    return '<div class="card wcell"><div class="wcell-h"><h3><label for="wt-' + ci + '">' + esc(c.label) + "</label></h3>" + (c.dash ? '<span class="hint">비우면 엑셀에 "-"</span>' : "") + "</div>" +
      '<textarea class="input wtext" id="wt-' + ci + '" data-c="' + ci + '" placeholder="비어 있어요">' + esc(st.texts[c.ref] || "") + "</textarea>" +
      (off.length ? '<div class="woff"><span>지난주 예정인데 근거가 없어 뺀 일 · 했으면 넣어요</span>' + off.map((i) => '<button type="button" class="btn ghost wput" data-c="' + ci + '" data-t="' + esc(i.text) + '">+ ' + esc(i.text) + "</button>").join("") + "</div>" : "") +
      (why.length ? '<details class="wprev"><summary>근거 보기 (' + why.length + ")</summary><ul>" + why.map((i) => "<li><b>" + esc(i.text) + "</b> · " + esc(i.why) + "</li>").join("") + "</ul></details>" : "") + "</div>";
  }
  function render() {
    const host = document.getElementById("wbody");
    host.innerHTML = SECS.map((s) => '<section class="wsec"><div class="sec"><h2>' + s.title + "</h2>" + (s.range ? '<span class="hint">' + dotDate(s.range[0]) + " – " + dotDate(s.range[1]) + "</span>" : "") + "</div>" +
      '<div class="wgrid">' + CELLS.map((c, ci) => (c.sec === s.sec ? cellHtml(c, ci) : "")).join("") + "</div></section>").join("");
    host.querySelectorAll(".wtext").forEach(fit);
    document.getElementById("wreset").hidden = !st.edited;
  }
  const body = document.getElementById("wbody");
  body.addEventListener("input", (e) => { const ta = e.target; if (!ta.classList.contains("wtext")) return; st.texts[CELLS[+ta.dataset.c].ref] = ta.value; fit(ta); save(); });
  body.addEventListener("click", (e) => {
    const b = e.target.closest(".wput"); if (!b) return;
    const ta = document.getElementById("wt-" + b.dataset.c), v = ta.value.replace(/\s+$/, "");
    ta.value = (v ? v + "\n" : "") + "- " + b.dataset.t; st.texts[CELLS[+b.dataset.c].ref] = ta.value; fit(ta); save(); b.remove(); ta.focus();
  });
  // 확인 창(confirm)은 ego 브라우저에서 바로 닫혀 버려서, 같은 버튼을 한 번 더 누르게 한다
  function twice(btn, msg) {
    if (btn.dataset.armed) { delete btn.dataset.armed; return true; }
    btn.dataset.armed = "1"; const st0 = document.getElementById("wstatus"); st0.hidden = false; st0.textContent = msg + " (5초 안에)";
    setTimeout(() => { delete btn.dataset.armed; if (st0.textContent.indexOf(msg) === 0) st0.hidden = true; }, 5000);
    return false;
  }
  document.getElementById("wreset").addEventListener("click", () => {
    if (!twice(document.getElementById("wreset"), "한 번 더 누르면 처음 초안으로 돌아가요. 지금 내용은 버전으로 남겨요")) return;
    if (st.edited) addVer(st.texts, "처음 초안으로 되돌리기 전");
    try { localStorage.removeItem(KEY); } catch (e) {} st = fresh(); render();
  });
  const say = (msg) => { const s0 = document.getElementById("wstatus"); s0.hidden = false; s0.textContent = msg; setTimeout(() => { if (s0.textContent === msg) s0.hidden = true; }, 4000); };
  document.getElementById("wsave").addEventListener("click", () => {
    say(addVer(st.texts, "직접 저장") ? "지금 내용을 버전으로 저장했어요." : "같은 내용이 이미 버전에 있어요.");
  });
  document.getElementById("wverList").addEventListener("click", (e) => {
    const lb = e.target.closest("[data-vload]"), db = e.target.closest("[data-vdel]");
    if (lb) {
      const v = readVers()[+lb.dataset.vload]; if (!v) return;
      if (st.edited) addVer(st.texts, "다른 버전 불러오기 전");
      st = { createdAt: D.createdAt, texts: Object.assign({}, v.texts), edited: true };
      try { localStorage.setItem(KEY, JSON.stringify(st)); } catch (err) {}
      render(); say(whenOf(v.at) + " 버전을 불러왔어요.");
    } else if (db) {
      if (!twice(db, "한 번 더 누르면 이 버전을 지워요")) return;
      const a = readVers(); a.splice(+db.dataset.vdel, 1);
      try { localStorage.setItem(VKEY, JSON.stringify(a)); } catch (err) {}
      renderVers();
    }
  });
  renderVers();

  // 다시 만들기: 요청을 저장소에 남기면 1분마다 도는 수집기가 읽어 Claude 로 새 초안을 만든다
  const status = document.getElementById("wstatus");
  const reqNow = () => { try { const r = JSON.parse(localStorage.getItem(REQ) || "null"); return r && r.monday === D.monday && new Date(r.at) > new Date(D.createdAt) && Date.now() - new Date(r.at) < 15 * 60000 ? r : null; } catch (e) { return null; } };
  function showPending() {
    if (!reqNow()) return;
    status.hidden = false; status.textContent = "새 초안을 만드는 중이에요. 1~2분 뒤 이 화면이 새 초안으로 바뀌어요.";
    document.getElementById("wregen").disabled = true;
    setTimeout(() => location.reload(), 20000);
  }
  document.getElementById("wregen").addEventListener("click", () => {
    if (st.edited && !twice(document.getElementById("wregen"), "한 번 더 누르면 새 초안을 만들어요. 지금 내용은 버전으로 남겨요")) return;
    if (st.edited) addVer(st.texts, "다시 만들기 전");
    const note = document.getElementById("wnote").value.trim().slice(0, 500);
    localStorage.setItem(REQ, JSON.stringify({ at: new Date().toISOString(), note, monday: D.monday }));
    showPending();
  });

  // ---------- 엑셀 만들기: 양식 파일(zip)을 풀어 시트 칸 글자만 바꾸고 다시 묶는다 ----------
  async function unzip(bytes) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let eocd = -1; for (let i = bytes.length - 22; i >= 0; i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) throw new Error("양식 파일이 깨졌어요");
    const count = dv.getUint16(eocd + 10, true); let p = dv.getUint32(eocd + 16, true);
    const out = new Map(), dec = new TextDecoder();
    for (let k = 0; k < count; k++) {
      const method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true), nlen = dv.getUint16(p + 28, true), xlen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true), loc = dv.getUint32(p + 42, true);
      const name = dec.decode(bytes.subarray(p + 46, p + 46 + nlen));
      const start = loc + 30 + dv.getUint16(loc + 26, true) + dv.getUint16(loc + 28, true), raw = bytes.slice(start, start + csize);
      out.set(name, method === 0 ? raw : new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).arrayBuffer()));
      p += 46 + nlen + xlen + clen;
    }
    return out;
  }
  const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  const crc32 = (b) => { let c = 0xffffffff; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  function zip(files) { // 압축 없이(저장 방식) 묶기 — 엑셀이 그대로 연다
    const enc = new TextEncoder(), parts = [], central = []; let off = 0;
    const d = new Date(), time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1), date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
    for (const [name, data] of files) {
      const nb = enc.encode(name), crc = crc32(data), h = new DataView(new ArrayBuffer(30));
      [[0, 0x04034b50, 4], [4, 20, 2], [6, 0x0800, 2], [8, 0, 2], [10, time, 2], [12, date, 2], [14, crc, 4], [18, data.length, 4], [22, data.length, 4], [26, nb.length, 2], [28, 0, 2]].forEach(([o, v, n]) => n === 4 ? h.setUint32(o, v, true) : h.setUint16(o, v, true));
      const c = new DataView(new ArrayBuffer(46));
      [[0, 0x02014b50, 4], [4, 20, 2], [6, 20, 2], [8, 0x0800, 2], [10, 0, 2], [12, time, 2], [14, date, 2], [16, crc, 4], [20, data.length, 4], [24, data.length, 4], [28, nb.length, 2], [30, 0, 2], [32, 0, 2], [34, 0, 2], [36, 0, 2], [38, 0, 4], [42, off, 4]].forEach(([o, v, n]) => n === 4 ? c.setUint32(o, v, true) : c.setUint16(o, v, true));
      parts.push(new Uint8Array(h.buffer), nb, data); central.push(new Uint8Array(c.buffer), nb);
      off += 30 + nb.length + data.length;
    }
    const csize = central.reduce((s, b) => s + b.length, 0), e = new DataView(new ArrayBuffer(22));
    [[0, 0x06054b50, 4], [4, 0, 2], [6, 0, 2], [8, files.size, 2], [10, files.size, 2], [12, csize, 4], [16, off, 4], [20, 0, 2]].forEach(([o, v, n]) => n === 4 ? e.setUint32(o, v, true) : e.setUint16(o, v, true));
    return new Blob([...parts, ...central, new Uint8Array(e.buffer)], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
  }
  const xesc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  // 지난 보고서처럼 묶음 제목 줄만 굵게, 항목은 보통 굵기로. 칸 서식이 굵게여도 글자 조각마다 굵기를 정해 덮어쓴다.
  // 제목 줄 = "-" 로 시작하지 않고 바로 다음 글 줄이 "-" 항목인 줄 (기타 칸의 문장만 있는 줄은 보통 굵기)
  const RUN_FONT = '<sz val="12"/><color rgb="FF000000"/><rFont val="맑은 고딕"/><family val="3"/><charset val="129"/>';
  function richRuns(text) {
    const lines = String(text).split("\n"), runs = [];
    lines.forEach((l, i) => {
      const next = lines.slice(i + 1).find((x) => x.trim()), title = !!l.trim() && !/^\s*-/.test(l) && !!next && /^\s*-/.test(next);
      const t = l + (i < lines.length - 1 ? "\n" : ""), last = runs[runs.length - 1];
      if (last && last.b === title) last.t += t; else runs.push({ b: title, t });
    });
    return runs.map((r) => "<r><rPr>" + (r.b ? "<b/>" : "") + RUN_FONT + '</rPr><t xml:space="preserve">' + xesc(r.t) + "</t></r>").join("");
  }
  function setCell(xml, ref, text) {
    const re = new RegExp('<c r="' + ref + '"([^>]*?)(?:/>|>[\\s\\S]*?</c>)'), m = xml.match(re);
    const s = m ? ((m[1].match(/\bs="\d+"/) || [""])[0]) : "";
    const body = /^D/.test(ref) ? richRuns(text) : '<t xml:space="preserve">' + xesc(text) + "</t>";
    const cell = '<c r="' + ref + '"' + (s ? " " + s : "") + (text ? ' t="inlineStr"><is>' + body + "</is></c>" : "/>");
    if (m) return xml.replace(re, cell);
    const row = ref.replace(/^[A-Z]+/, ""), rre = new RegExp('(<row r="' + row + '"[^>]*?)(/>|>([\\s\\S]*?)</row>)'), rm = xml.match(rre);
    if (!rm) return xml;
    if (rm[2] === "/>") return xml.replace(rre, rm[1] + ">" + cell + "</row>");
    const inner = rm[3].replace(/<c r="E\d+"/, (x) => cell + x);
    return xml.replace(rre, rm[1] + ">" + (inner === rm[3] ? rm[3] + cell : inner) + "</row>");
  }
  // 줄 수로 행 높이 정하기 (D열 너비로 줄바꿈 추정: 한글은 2칸)
  function setHeights(xml, texts) {
    const cm = xml.match(/<col\b[^>]*\bmin="(\d+)"[^>]*\bmax="(\d+)"[^>]*\bwidth="([\d.]+)"[^>]*\/>/g) || [];
    let width = 60; for (const c of cm) { const mn = +c.match(/min="(\d+)"/)[1], mx = +c.match(/max="(\d+)"/)[1]; if (mn <= 4 && mx >= 4) width = +c.match(/width="([\d.]+)"/)[1]; }
    const lines = (t) => String(t || "").split("\n").reduce((n, l) => { let w = 0; for (const ch of l) w += ch.charCodeAt(0) > 0x2e80 ? 2 : 1; return n + Math.max(1, Math.ceil(w / Math.max(10, width - 2))); }, 0);
    for (let r = 4; r <= 10; r++) {
      const t = texts["D" + r]; if (t == null) continue;
      const ht = Math.max(r === 4 || r === 7 ? 18 : 30, lines(t) * 17 + 8);
      xml = xml.replace(new RegExp('<row r="' + r + '"([^>]*?)(/?)>'), (all, attrs, slash) => '<row r="' + r + '"' + attrs.replace(/\s(ht|customHeight)="[^"]*"/g, "") + ' ht="' + ht + '" customHeight="1"' + slash + ">");
    }
    return xml;
  }
  document.getElementById("wdown").addEventListener("click", async () => {
    const btn = document.getElementById("wdown"); btn.disabled = true; const old = btn.textContent; btn.textContent = "만드는 중…";
    try {
      const bytes = Uint8Array.from(atob(TPL), (ch) => ch.charCodeAt(0)), files = await unzip(bytes), dec = new TextDecoder(), enc = new TextEncoder();
      const wb = dec.decode(files.get("xl/workbook.xml")), rels = dec.decode(files.get("xl/_rels/workbook.xml.rels"));
      const sh = (wb.match(/<sheet\b[^>]*>/g) || []).find((t) => (t.match(/\bname="([^"]*)"/) || [])[1] === D.sheet);
      if (!sh) throw new Error("양식에서 '" + D.sheet + "' 시트를 찾지 못했어요");
      const rid = sh.match(/\br:id="([^"]*)"/)[1], rel = (rels.match(/<Relationship\b[^>]*>/g) || []).find((t) => t.indexOf('Id="' + rid + '"') >= 0);
      const target = rel.match(/\bTarget="([^"]*)"/)[1], sp = target.charAt(0) === "/" ? target.slice(1) : "xl/" + target;
      const texts = { B4: D.labels.doneLabel, B7: D.labels.planLabel }; CELLS.forEach((c) => { texts[c.ref] = cellText(c); });
      let xml = dec.decode(files.get(sp));
      for (const ref in texts) xml = setCell(xml, ref, texts[ref]);
      xml = setHeights(xml, texts);
      files.set(sp, enc.encode(xml));
      const a = document.createElement("a"); a.href = URL.createObjectURL(zip(files)); a.download = D.fileName; document.body.appendChild(a); a.click();
      setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
      btn.textContent = "받았어요";
    } catch (err) { alert("엑셀을 만들지 못했어요: " + (err && err.message || err)); btn.textContent = old; }
    finally { setTimeout(() => { btn.disabled = false; btn.textContent = old; }, 2500); }
  });

  render();
  showPending();
})();
