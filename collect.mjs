// 그룹웨어(Domino) 새 메일 수집기 (ego-browser nodejs 로 실행, 토큰 사용 없음)
// - 개인 설정(그룹웨어 주소·메일함·내 이름 등)은 같은 폴더의 config.json 에서 읽습니다.
// - 받은 편지함 API에서 처리하지 않은 메일을 찾아 inbox/<날짜>_<제목>/ 에
//   mail.md(본문)와 첨부파일을 저장하고, 오피스·한글 첨부는 텍스트(.txt)도 뽑아 둡니다.
// - 새 메일 폴더는 pending.json 대기열에 추가 → run.mjs 가 요약 후 첨부를 지웁니다.
// - ego 브라우저의 "gw-mail-collector" 작업 공간 탭 하나를 계속 재사용합니다.
// - 마지막 줄에 RESULT_JSON=... 으로 결과를 출력합니다.

const fs = await import("node:fs/promises");
const path = await import("node:path");
const zlib = await import("node:zlib");

const { fileURLToPath } = await import("node:url");
const ROOT = fileURLToPath(new URL(".", import.meta.url)).replace(/\\/g, "/").replace(/\/$/, "");
const CFG = JSON.parse((await fs.readFile(`${ROOT}/config.json`, "utf8")).replace(/^﻿/, ""));
const STATE = `${ROOT}/state.json`;
const PENDING = `${ROOT}/pending.json`;
const INBOX_DIR = `${ROOT}/inbox`;
const GW = CFG.gwHost.replace(/\/$/, "");
const MAILDB = CFG.mailDb;
const FIRST_RUN_LOOKBACK_HOURS = 24;

const ATTACH_EXT_OK = /\.(pdf|docx?|xlsx?|pptx?|hwpx?|txt|csv|png|jpe?g|gif|zip)$/i;
const IMG_EXT = /\.(png|jpe?g|gif)$/i;
const IMG_TINY = 12 * 1024; // 이보다 작은 그림은 서명·아이콘으로 보고 받지 않는다
const ATTACH_MAX_BYTES = 30 * 1024 * 1024;

// 본문 해석·보안 검사·첨부 글자 추출은 lib/ 에 있음 (테스트도 같은 코드를 씀)
const { bodyText, makeSecurityCheck, companyDomainsOf } = await import(new URL("./lib/mail.mjs", import.meta.url).href);
const { extractText, EXTRACT_EXT, pdfPageCount, PDF_BIG_PAGES, pdfText, pdfImages, pdfHasText, PDF_TEXT_PAGES } = await import(new URL("./lib/extract.mjs", import.meta.url).href);
const { createHash } = await import("node:crypto");
const securityCheck = makeSecurityCheck(companyDomainsOf(CFG));
const MAIL_FAIL_LIMIT = 3; // 같은 메일을 이만큼 연속으로 못 읽으면 건너뛰고 기록만 남김


// ---------- 공통 ----------
const lang = (v) => (String(v || "").match(/ko:([^,]*)/) || [, String(v || "")])[1];
const cn = (v) => (Array.isArray(v) ? v : v ? [v] : []).map((x) => String(x).replace(/^CN=([^/]+).*$/, "$1"));
const safe = (s) => String(s).replace(/[\\/:*?"<>|\r\n\t]/g, "_").slice(0, 60).replace(/[. ]+$/, "").trim() || "_";
const kst = (iso) => new Date(new Date(iso).getTime() + 9 * 3600e3).toISOString().replace("T", " ").slice(0, 16);
const readJson = async (f, d) => { try { return JSON.parse(await fs.readFile(f, "utf8")); } catch { return d; } };

let state = await readJson(STATE, { seen: [], initializedAt: null });
const fails = state.fails || {}; // 읽다가 실패한 메일: { unid: 횟수 }
const imgSeen = state.imgSeen || {}; // 앞선 메일에서 본 그림의 지문: 같은 그림이 또 오면 서명·로고로 보고 건너뜀
const firstRun = !state.initializedAt;
const seen = new Set(state.seen);
const result = { ok: true, loginRequired: false, newMails: [], failed: [], skipped: [] };

const task = await taskSpace("gw-mail-collector");
let page = (await task.pages())[0]; // 멈추면 revive() 가 새 탭으로 바꾼다
if (!page) page = await task.newPage();

// ---------- 세션 진단 (로그인 풀림 원인 찾기용, 쿠키 값은 남기지 않고 이름·시각만) ----------
// LtpaToken(v1) = base64(헤더 4바이트 + 발급 8hex + 만료 8hex + 사용자 + 서명)
async function sessionInfo() {
  try {
    const r = await page.cdp("Network.getCookies", { urls: [GW + "/"] });
    const names = (r.cookies || []).map((c) => c.name);
    const info = { cookies: names, ltpaCreated: null, ltpaExpires: null };
    const lt = (r.cookies || []).find((c) => /^LtpaToken$/i.test(c.name));
    if (lt) {
      const h = Buffer.from(decodeURIComponent(lt.value), "base64").subarray(4, 20).toString("latin1");
      if (/^[0-9a-f]{16}$/i.test(h)) { info.ltpaCreated = new Date(parseInt(h.slice(0, 8), 16) * 1000).toISOString(); info.ltpaExpires = new Date(parseInt(h.slice(8, 16), 16) * 1000).toISOString(); }
    }
    return info;
  } catch (e) { return { error: String(e?.message || e).slice(0, 120) }; }
}
const where = async () => { try { const u = new URL(await page.url()); return u.protocol === "chrome-error:" ? "오류 화면" : u.host + u.pathname + (/login/i.test(u.search) ? "?Login" : ""); } catch { return "?"; } };
const bodyKind = (r) => { const b = String((r && r.body) || ""); return !b.trim() ? "빈 응답" : /names\.nsf|login|password|암호|로그인/i.test(b) ? "로그인 화면" : /^\s*</.test(b) ? "HTML" : "알 수 없는 응답"; };
const diag = { reloaded: false, revived: false };

try {
  // 세션 유지: 그룹웨어 탭이 아니거나 마지막 새로고침 후 15분이 지났으면 첫 화면을 다시 연다
  const KEEPALIVE_MS = 15 * 60e3;
  const lastReload = state.lastReloadAt ? new Date(state.lastReloadAt).getTime() : 0;
  const listPage = (pg) => page.fetch(`${MAILDB}/api/data/collections/name/($inbox_all_portal)?ps=40&page=${pg}`, { timeout: 30000 });
  // 네트워크가 바뀌었거나(와이파이·VPN) 탭이 멈추면 탭이 끊기기 전 상태에 머물러 몇 분씩 실패한다 → 탭을 새로 열고 한 번 더
  const NET_RE = /Failed to fetch|ERR_NETWORK_CHANGED|ERR_INTERNET_DISCONNECTED|ERR_NAME_NOT_RESOLVED|ERR_CONNECTION|ERR_TIMED_OUT|did not answer|timed out/i;
  async function revive(err) {
    diag.netRetry = String(err?.message || err).slice(0, 80);
    try { await page.close(); } catch {}
    page = await task.newPage();
    await new Promise((r) => setTimeout(r, 3000));
    await page.goto(GW + "/", { timeout: 60000 });
    state.lastReloadAt = new Date().toISOString();
  }
  let list;
  try {
    if (!String(await page.url()).startsWith(GW) || Date.now() - lastReload > KEEPALIVE_MS) {
      await page.goto(GW + "/", { timeout: 60000 });
      state.lastReloadAt = new Date().toISOString();
      diag.reloaded = true; diag.afterReload = await where();
    }
    list = await listPage(0);
  } catch (err) {
    if (!NET_RE.test(String(err?.message || err))) throw err;
    await revive(err);
    list = await listPage(0);
    diag.netRevived = true;
  }
  let entries; try { entries = JSON.parse(list.body); } catch { entries = null; }
  if (!Array.isArray(entries)) { // 세션 갱신 한 번 시도
    diag.firstStatus = list.status; diag.firstBody = bodyKind(list);
    await page.goto(GW + "/", { timeout: 60000 });
    diag.afterRetryGoto = await where();
    list = await listPage(0);
    try { entries = JSON.parse(list.body); } catch { entries = null; }
    if (Array.isArray(entries)) diag.revived = true; // 첫 화면을 다시 열자 살아남
  }
  // 놓침 방지: 첫 페이지가 모두 새 메일이면 이미 처리한 메일이 나올 때까지 다음 페이지도 가져온다(최대 10페이지)
  if (Array.isArray(entries) && !firstRun) {
    let last = entries;
    for (let pg = 1; pg < 10 && last.length >= 40 && last.every((e) => !seen.has(e["@unid"])); pg++) {
      try {
        last = JSON.parse((await listPage(pg)).body);
        if (!Array.isArray(last) || !last.length) break;
        entries = entries.concat(last);
      } catch { break; }
    }
    result.pages = Math.ceil(entries.length / 40);
  }
  if (!Array.isArray(entries)) {
    result.ok = false; result.loginRequired = true;
    result.message = `메일 목록을 못 읽었습니다(HTTP ${list.status}). 그룹웨어 로그인이 풀렸을 수 있습니다.`;
    Object.assign(diag, { status: list.status, body: bodyKind(list), lastOkAt: state.lastOkAt || null, lastReloadAt: state.lastReloadAt || null, prevSession: state.session || null });
  } else {
    state.lastOkAt = new Date().toISOString();
    const cutoff = Date.now() - FIRST_RUN_LOOKBACK_HOURS * 3600e3;
    const targets = entries.filter((e) => !seen.has(e["@unid"]) && (!firstRun || new Date(e._created).getTime() >= cutoff));
    for (const e of targets.reverse()) {
      const unid = e["@unid"];
      try {
        const doc = JSON.parse((await page.fetch(`${MAILDB}/api/data/documents/unid/${unid}`, { timeout: 30000 })).body);
        const subject = doc.Subject || e._subject || "(제목 없음)";
        const when = kst(doc.PostedDate || e._created);
        const dir = `${INBOX_DIR}/${when.slice(0, 10).replace(/-/g, "")}-${when.slice(11).replace(":", "")}_${safe(subject)}`;
        await fs.mkdir(dir, { recursive: true });

        const fromName = lang(doc.AuthorName) || String(doc.From || e._author || "").replace(/^CN=([^/]+).*$/, "$1");
        const fromOrg = [lang(doc.AuthorOrgName), lang(doc.AuthorDutyName)].filter(Boolean).join(" ");
        const attachments = [];
        let info = []; try { info = e._attachinfo ? JSON.parse(e._attachinfo) : []; } catch {}
        for (const a of info) {
          const size = Number(a.size || 0);
          const item = { name: a.name, size, saved: null, text: null, skipped: null };
          if (!ATTACH_EXT_OK.test(a.name)) item.skipped = "지원하지 않는 형식";
          else if (size > ATTACH_MAX_BYTES) item.skipped = "30MB 초과";
          else if (IMG_EXT.test(a.name) && size > 0 && size < IMG_TINY) item.skipped = "작은 그림(서명·아이콘)";
          else {
            const ext = (a.name.match(/\.[^.]+$/) || [""])[0];
            const out = `${dir}/att_${safe(a.name.replace(/\.[^.]+$/, ""))}${ext}`;
            const r = await page.fetch(a.url, { saveAs: out, timeout: 120000 });
            if (!r.ok) item.skipped = `다운로드 실패(HTTP ${r.status})`;
            else {
              item.saved = out;
              const buf = await fs.readFile(out);
              if (IMG_EXT.test(ext)) { // 같은 그림이 앞선 메일에도 있었으면 서명·로고: 지우고 건너뜀
                const h = createHash("sha1").update(buf).digest("hex");
                if (imgSeen[h]) { item.skipped = "앞선 메일에도 있던 같은 그림(서명·로고)"; item.saved = null; try { await fs.unlink(out); } catch {} }
                imgSeen[h] = Date.now();
              } else if (/\.pdf$/i.test(ext)) {
                // PDF: 글자를 직접 뽑아 .txt 로(격리 실행). 글자가 없는 스캔본은 앞쪽을 그림으로. 둘 다 안 되면 원본을 두고 Claude 가 읽음
                try { item.pages = pdfPageCount(buf) || null; } catch {}
                try {
                  const r = await pdfText(out);
                  if (r) {
                    item.pages = r.pages || item.pages;
                    const base = path.basename(out).replace(/\.pdf$/i, "");
                    if (pdfHasText(r.text)) {
                      item.text = out.replace(/\.pdf$/i, ".txt");
                      await fs.writeFile(item.text, (r.pages > PDF_TEXT_PAGES ? `(전체 ${r.pages}쪽 중 앞 ${PDF_TEXT_PAGES}쪽 글자)\n` : "") + r.text, "utf8");
                      item.saved = null; try { await fs.unlink(out); } catch {}
                    } else {
                      const imgs = await pdfImages(out, dir, base);
                      if (imgs.length) { item.images = imgs.length; item.saved = null; try { await fs.unlink(out); } catch {} }
                    }
                  }
                } catch (err) {
                  item.skipped = `PDF 를 읽지 못함(${String(err && err.message).slice(0, 40)})`;
                  item.text = out.replace(/\.pdf$/i, ".txt"); await fs.writeFile(item.text, `읽지 못함: ${item.skipped}`, "utf8");
                  item.saved = null; try { await fs.unlink(out); } catch {}
                }
              }
              if (EXTRACT_EXT.test(ext)) {
                try {
                  const t = await extractText(out, buf);
                  if (!/\.txt$/i.test(ext)) { // .txt 는 그대로 두고, 나머지는 뽑은 글자만 남긴다(빈 문서도 빈 문서라고 알린다)
                    item.text = out.replace(/\.[^.]+$/, ".txt");
                    await fs.writeFile(item.text, t && t.trim() ? t : "글자가 없는 문서(그림만 있거나 빈 양식으로 보임)", "utf8");
                    try { await fs.unlink(out); } catch {} item.saved = null; // Claude 가 원본을 다시 읽지 않게 원본은 지움
                  }
                } catch (err) {
                  // 압축 해제 크기 초과(zip 폭탄 의심)·암호·옛 형식 등: 원본은 지우고, 요약에는 "읽지 못함"으로 알린다
                  const msg = String(err && err.message);
                  item.skipped = msg === "UNZIP_LIMIT" ? "압축을 풀면 너무 커서 읽지 않음(손상 또는 zip 폭탄 의심)" : `텍스트 추출 실패(${msg.slice(0, 60)})`;
                  item.text = out.replace(/\.[^.]+$/, ".txt");
                  await fs.writeFile(item.text, `읽지 못함: ${item.skipped}`, "utf8");
                  try { await fs.unlink(out); } catch {}
                  item.saved = null;
                }
              }
            }
          }
          attachments.push(item);
        }

        // 내 위치: 받는 사람(수신) / 참조 / 기타(숨은참조·그룹 발송 등)
        const ME = new RegExp(CFG.meMatch, "i");
        const inList = (v) => (Array.isArray(v) ? v : v ? [v] : []).some((x) => ME.test(String(x)));
        const fromAddr = (String(doc.INetFrom || "").match(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/i) || [])[0]?.toLowerCase() || null; // 보낸 사람 판정 기록을 찾을 때 씀
        const role = inList(doc.SendTo) || inList(doc.InetSendTo) ? "수신" : inList(doc.CopyTo) || inList(doc.InetCopyTo) ? "참조" : "기타";
        const risk = securityCheck(doc, info); // 규칙 기반 보안 검사(발신자·링크·첨부)
        const md = [
          `# ${subject}`, "",
          `- 내 위치: ${role}`,
          `- 보낸 사람: ${fromName}${fromOrg ? ` (${fromOrg})` : ""} ${doc.INetFrom || ""}`.trim(),
          `- 보낸 시각: ${when} (KST)`,
          `- 받는 사람: ${cn(doc.SendTo).join(", ")}`,
          cn(doc.CopyTo).length ? `- 참조: ${cn(doc.CopyTo).join(", ")}` : null,
          attachments.length ? `- 첨부: ${attachments.map((a) => a.name + (a.skipped ? ` [${a.skipped}]` : a.images ? ` [스캔 PDF ${a.pages || "?"}쪽 · 앞 ${a.images}쪽을 그림으로]` : a.pages ? ` [PDF ${a.pages}쪽${a.text ? " · 글자로 뽑음" : a.pages > PDF_BIG_PAGES ? ` · ${PDF_BIG_PAGES}쪽 초과` : ""}]` : "")).join(", ")}` : null,
          risk ? `- 자동 보안 검사: ${risk.level === "high" ? "위험" : "주의"} — ${risk.reasons.join(" / ")}` : null,
          "", "---", "", bodyText(doc.Body),
        ].filter((x) => x !== null).join("\n");
        await fs.writeFile(`${dir}/mail.md`, md, "utf8");

        result.newMails.push({ unid, subject, from: fromName, fromAddr, when, dir, attachments, role, risk, openUrl: e._openurl ? GW + e._openurl : null });
        seen.add(unid); delete fails[unid];
      } catch (err) {
        // 메일 한 통이 깨져도 나머지는 계속 가져온다. 같은 메일이 MAIL_FAIL_LIMIT 번 연속 실패하면 건너뛴다.
        const n = (fails[unid] || 0) + 1, why = String(err?.message || err).slice(0, 200), subject = e._subject || unid;
        if (n >= MAIL_FAIL_LIMIT) { seen.add(unid); delete fails[unid]; result.skipped.push({ unid, subject, why }); }
        else { fails[unid] = n; result.failed.push({ unid, subject, why, tries: n }); }
      }
    }
    if (firstRun) for (const e of entries) seen.add(e["@unid"]);
    // 보낸 편지함: 10분마다 최근 30통의 제목·받는 사람·시각만 data/sent.json 에 (답장 여부 표시·주간 업무보고 근거)
    if (!state.sentAt || Date.now() - new Date(state.sentAt).getTime() > 10 * 60e3 || result.newMails.length) {
      try {
        const sl = JSON.parse((await page.fetch(`${MAILDB}/api/data/collections/name/($sent_all_portal)?ps=30&page=0`, { timeout: 30000 })).body);
        if (Array.isArray(sl)) {
          const SENT = `${ROOT}/data/sent.json`, old = await readJson(SENT, []), byId = new Map(old.map((x) => [x.unid, x]));
          let added = 0;
          for (const x of sl) if (x["@unid"] && !byId.has(x["@unid"]) && ++added) byId.set(x["@unid"], { unid: x["@unid"], at: x._created || null, subject: String(x._subject || "").slice(0, 200), to: cn(String(x._address || "").split(/[,;]\s*/)).join(", ").slice(0, 200) });
          const all = [...byId.values()].sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, 500);
          await fs.mkdir(`${ROOT}/data`, { recursive: true });
          await fs.writeFile(SENT, JSON.stringify(all), "utf8");
          state.sentAt = new Date().toISOString(); result.sent = sl.length; result.sentNew = added;
        }
      } catch (err) { result.sentError = String(err?.message || err).slice(0, 120); }
    }
    result.session = await sessionInfo(); // 성공 때의 토큰 발급·만료 시각 (갱신 주기를 보려고)
    await fs.mkdir(ROOT, { recursive: true });
    state = { seen: [...seen].slice(-2000), fails, lastOkAt: state.lastOkAt, session: result.session || state.session || null, initializedAt: state.initializedAt || new Date().toISOString(), lastRunAt: new Date().toISOString(), lastReloadAt: state.lastReloadAt, sentAt: state.sentAt || null,
      imgSeen: Object.fromEntries(Object.entries(imgSeen).sort((a, b) => b[1] - a[1]).slice(0, 500)) };
    await fs.writeFile(STATE, JSON.stringify(state, null, 1), "utf8");
    if (result.newMails.length) {
      const pending = await readJson(PENDING, []);
      for (const m of result.newMails) pending.push({ dir: m.dir, unid: m.unid, subject: m.subject, from: m.from, fromAddr: m.fromAddr || null, when: m.when, role: m.role, risk: m.risk || null, openUrl: m.openUrl,
        attachments: (m.attachments || []).map((a) => ({ name: a.name, text: a.text || null, saved: a.saved || null })) }); // 첨부 이름·뽑은 글자 위치(대시보드 '내용 보기'용)
      await fs.writeFile(PENDING, JSON.stringify(pending, null, 1), "utf8");
    }
  }
} catch (err) {
  result.ok = false; result.message = String(err?.message || err);
}
if (result.loginRequired || diag.revived) { diag.session = await sessionInfo(); diag.page = await where(); }
result.diag = diag;
// 대시보드 '답장 초안 만들기' 요청 읽기 ({ 메일id: 누른 시각 }) · run.mjs 가 보고 초안을 만든다
try {
  const { pathToFileURL } = await import("node:url");
  const dp = await task.newPage();
  try {
    await dp.goto(pathToFileURL(`${ROOT}/dashboard.html`).href, { timeout: 15000 });
    result.draftReq = await dp.evaluate(() => { try { return JSON.parse(localStorage.getItem("gwmail.draftReq") || "{}") || {}; } catch { return {}; } });
    result.weeklyReq = await dp.evaluate(() => { try { return JSON.parse(localStorage.getItem("gwmail.weeklyReq") || "null"); } catch { return null; } }); // weekly.html '다시 만들기
  } finally { try { await dp.close(); } catch {} }
} catch {}
await fs.writeFile(`${ROOT}/last-result.json`, JSON.stringify(result), "utf8");
console.log("RESULT_JSON=" + JSON.stringify(result));
