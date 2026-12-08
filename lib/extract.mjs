// 첨부 문서에서 글자만 뽑기 · Claude 가 직접 못 읽는 형식을 .txt 로 바꿔 둔다 (토큰 사용 없음)
//   pptx · docx · xlsx · hwpx : zip 안의 XML      hwp · xls · ppt : OLE 복합 문서      doc : macOS textutil
//   pdf : macOS PDFKit(tools/pdftext.swift)       zip : 안에 든 문서들을 위 방법으로
//   textutil·PDFKit 처럼 시스템 프로그램이 파일을 여는 경우는 격리(sandbox-exec: 인터넷 차단, 지정 폴더 밖 쓰기 차단)해서 돌린다
import zlib from "node:zlib";
import { execFile, spawnSync } from "node:child_process";
import { promisify } from "node:util";

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const EXTRACT_EXT = /\.(pptx|docx|xlsx|hwpx|hwp|doc|xls|ppt|zip|txt|csv)$/i;

// ---------- zip ----------
// zip 폭탄 방지: 항목 하나는 풀어서 20MB, 전체는 60MB까지만 (넘으면 UNZIP_LIMIT 오류)
const UNZIP_MAX_ENTRY = 20 * 1024 * 1024;
const UNZIP_MAX_TOTAL = 60 * 1024 * 1024;
const LIMIT = () => new Error("UNZIP_LIMIT");
export function unzipEntries(buf, want) {
  const out = {};
  let total = 0, eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 66000); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) return out;
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  for (let n = 0; n < count; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) break;
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20);
    const nlen = buf.readUInt16LE(p + 28), elen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = zipName(buf.subarray(p + 46, p + 46 + nlen), buf.readUInt16LE(p + 8));
    if (want.test(name) && !(buf.readUInt16LE(p + 8) & 1) && local + 30 <= buf.length) {
      const dataStart = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
      const raw = buf.subarray(dataStart, dataStart + csize);
      let data;
      try { data = method === 8 ? zlib.inflateRawSync(raw, { maxOutputLength: UNZIP_MAX_ENTRY }) : raw; }
      catch (e) { if (e && (e.code === "ERR_BUFFER_TOO_LARGE" || /maxOutputLength|too large/i.test(String(e.message)))) throw LIMIT(); data = null; }
      if (data) {
        total += data.length;
        if (data.length > UNZIP_MAX_ENTRY || total > UNZIP_MAX_TOTAL) throw LIMIT();
        out[name] = data;
      }
    }
    p += 46 + nlen + elen + clen;
  }
  return out;
}
// zip 안 파일 이름: UTF-8 표시가 없으면 한국어 윈도에서 만든 압축(EUC-KR)으로 본다
function zipName(b, flags) {
  if (flags & 0x800) return b.toString("utf8");
  const u = b.toString("utf8");
  if (!u.includes("\ufffd")) return u;
  try { return new TextDecoder("euc-kr").decode(b); } catch { return u; }
}
// zip 목록: [{ name, size, encrypted }] (내용은 풀지 않음)
export function zipList(buf) {
  const out = [];
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 66000); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error("zip 형식이 아님");
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  for (let n = 0; n < count; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) break;
    const flags = buf.readUInt16LE(p + 8), nlen = buf.readUInt16LE(p + 28), elen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32);
    out.push({ name: zipName(buf.subarray(p + 46, p + 46 + nlen), flags), size: buf.readUInt32LE(p + 24), encrypted: !!(flags & 1) });
    p += 46 + nlen + elen + clen;
  }
  return out;
}
const unxml = (s) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&amp;/g, "&");
// <tag>글자</tag> 를 모두 꺼낸다. 안쪽에 다른 태그가 있으면 지운다(한글 문서의 탭·각주 표시 등)
const xmlText = (x, tag) => [...x.toString("utf8").matchAll(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, "g"))].map((m) => unxml(m[1].replace(/<[^>]+>/g, "")));
const num = (s) => Number((s.match(/(\d+)\.xml$/) || [, 0])[1]);
const byNum = (a, b) => num(a) - num(b);

function officeText(file, buf) {
  if (/\.pptx$/i.test(file)) {
    const z = unzipEntries(buf, /^ppt\/slides\/slide\d+\.xml$/);
    return Object.keys(z).sort(byNum).map((k) => `## 슬라이드 ${num(k)}\n` + xmlText(z[k].toString("utf8").replace(/<\/a:p>/g, "<a:t>\n</a:t>"), "a:t").join("")).join("\n\n");
  }
  if (/\.docx$/i.test(file)) {
    const z = unzipEntries(buf, /^word\/document\.xml$/);
    return z["word/document.xml"] ? xmlText(z["word/document.xml"].toString("utf8").replace(/<\/w:p>/g, "<w:t>\n</w:t>"), "w:t").join("") : null;
  }
  if (/\.xlsx$/i.test(file)) {
    const z = unzipEntries(buf, /^xl\/(worksheets\/[^/]+|sharedStrings)\.xml$/i);
    const sk = Object.keys(z).find((k) => /sharedStrings\.xml$/i.test(k));
    const shared = sk ? [...z[sk].toString("utf8").matchAll(/<(?:\w+:)?si>([\s\S]*?)<\/(?:\w+:)?si>/g)].map((m) => xmlText(m[1], "t").join("")) : [];
    return Object.keys(z).filter((k) => /worksheets\//i.test(k)).sort(byNum).map((k) => {
      const rows = [...z[k].toString("utf8").matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)].map((r) =>
        [...r[1].matchAll(/<c([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)].map((c) => {
          const v = ((c[2] || "").match(/<v>([^<]*)<\/v>/) || [])[1];
          if (/t="s"/.test(c[1])) return shared[Number(v)] ?? "";
          if (/t="inlineStr"/.test(c[1])) return xmlText(c[2] || "", "t").join("");
          return v != null ? unxml(v) : "";
        }).join("\t"));
      return `## 시트 ${num(k)}\n` + rows.join("\n");
    }).join("\n\n");
  }
  if (/\.hwpx$/i.test(file)) {
    const z = unzipEntries(buf, /^Contents\/section\d+\.xml$/);
    return Object.keys(z).sort(byNum).map((k) => xmlText(z[k].toString("utf8").replace(/<hp:tab\b[^>]*\/>/g, "\t").replace(/<\/hp:p>/g, "<hp:t>\n</hp:t>"), "hp:t").join("")).join("\n").replace(/\n{3,}/g, "\n\n").trim();
  }
  return null;
}

// ---------- OLE 복합 문서(CFB) 읽기: 한글 5.0(.hwp) 용 ----------
export function readCfb(buf) {
  if (buf.length < 512 || buf.readUInt32LE(0) !== 0xe011cfd0 || buf.readUInt32LE(4) !== 0xe11ab1a1) throw new Error("OLE 형식이 아님");
  const secSize = 1 << buf.readUInt16LE(30), miniSize = 1 << buf.readUInt16LE(32);
  const dirStart = buf.readUInt32LE(48), cutoff = buf.readUInt32LE(56);
  const miniFatStart = buf.readUInt32LE(60), difatStart = buf.readUInt32LE(68), difatCount = buf.readUInt32LE(72);
  const END = 0xfffffffa;
  const sector = (n) => { const o = (n + 1) * secSize; if (o >= buf.length) throw new Error("손상된 OLE"); return buf.subarray(o, Math.min(o + secSize, buf.length)); };
  // FAT 섹터 목록(DIFAT)
  const fatSecs = [];
  for (let i = 0; i < 109; i++) { const s = buf.readUInt32LE(76 + i * 4); if (s < END) fatSecs.push(s); }
  for (let s = difatStart, k = 0; s < END && k < difatCount; k++) {
    const d = sector(s), per = secSize / 4 - 1;
    for (let i = 0; i < per; i++) { const v = d.readUInt32LE(i * 4); if (v < END) fatSecs.push(v); }
    s = d.readUInt32LE(per * 4);
  }
  const fat = [];
  for (const s of fatSecs) { const d = sector(s); for (let i = 0; i + 4 <= d.length; i += 4) fat.push(d.readUInt32LE(i)); }
  const chain = (start, table) => { const out = []; const seen = new Set(); for (let s = start; s < END && !seen.has(s); s = table[s]) { seen.add(s); out.push(s); if (out.length > 1e6) break; } return out; };
  const readChain = (start) => Buffer.concat(chain(start, fat).map(sector));
  // 디렉터리
  const dirBuf = readChain(dirStart), entries = [];
  for (let o = 0; o + 128 <= dirBuf.length; o += 128) {
    const nl = dirBuf.readUInt16LE(o + 64);
    entries.push({ name: dirBuf.subarray(o, o + Math.max(0, nl - 2)).toString("utf16le"), type: dirBuf[o + 66],
      left: dirBuf.readUInt32LE(o + 68), right: dirBuf.readUInt32LE(o + 72), child: dirBuf.readUInt32LE(o + 76),
      start: dirBuf.readUInt32LE(o + 116), size: dirBuf.readUInt32LE(o + 120) });
  }
  const root = entries[0];
  const miniStream = root && root.start < END ? readChain(root.start) : Buffer.alloc(0);
  const miniFat = [];
  if (miniFatStart < END) { const d = readChain(miniFatStart); for (let i = 0; i + 4 <= d.length; i += 4) miniFat.push(d.readUInt32LE(i)); }
  const readStream = (e) => {
    if (e.size < cutoff) return Buffer.concat(chain(e.start, miniFat).map((s) => miniStream.subarray(s * miniSize, (s + 1) * miniSize))).subarray(0, e.size);
    return readChain(e.start).subarray(0, e.size);
  };
  const children = (id) => { // 형제는 left/right 트리로 이어져 있음
    const out = [], stack = [entries[id] ? entries[id].child : END], seen = new Set();
    while (stack.length) { const c = stack.pop(); if (c >= END || seen.has(c) || !entries[c]) continue; seen.add(c); out.push(c); stack.push(entries[c].left, entries[c].right); }
    return out;
  };
  // 경로("BodyText/Section0") -> 스트림 내용
  const get = (p) => {
    let id = 0;
    for (const part of p.split("/")) { id = children(id).find((c) => entries[c].name === part); if (id == null) return null; }
    return entries[id].type === 2 ? readStream(entries[id]) : null;
  };
  const list = (p) => { const id = children(0).find((c) => entries[c].name === p); return id == null ? [] : children(id).map((c) => entries[c].name); };
  return { get, list };
}

// 한글 5.0: FileHeader 의 속성 비트(압축·암호), BodyText/SectionN 레코드 중 문단 글자(PARA_TEXT, 태그 67)
const HWPTAG_PARA_TEXT = 67;
const CHAR_CTRL = new Set([0, 10, 13, 24, 25, 26, 27, 28, 29, 30, 31]); // 1글자 차지, 나머지 0~31 은 8글자(16바이트) 차지
function paraText(rec) {
  let s = "";
  for (let i = 0; i + 1 < rec.length;) {
    const c = rec.readUInt16LE(i);
    if (c >= 32) { s += String.fromCharCode(c); i += 2; continue; }
    if (CHAR_CTRL.has(c)) { s += c === 10 || c === 13 ? "\n" : c >= 30 ? " " : ""; i += 2; continue; }
    if (c === 9) s += "\t";
    i += 16;
  }
  return s;
}
export function hwpText(buf) {
  const cfb = readCfb(buf);
  const head = cfb.get("FileHeader");
  if (!head || !head.subarray(0, 17).toString("latin1").startsWith("HWP Document File")) throw new Error("한글 문서가 아님");
  const prop = head.readUInt32LE(36);
  if (prop & 2) throw new Error("암호가 걸린 한글 문서");
  if (prop & 4) throw new Error("배포용 한글 문서");
  const compressed = !!(prop & 1);
  const secs = cfb.list("BodyText").filter((n) => /^Section\d+$/.test(n)).sort((a, b) => +a.slice(7) - +b.slice(7));
  const out = [];
  let total = 0;
  for (const name of secs) {
    let data = cfb.get("BodyText/" + name);
    if (!data) continue;
    if (compressed) {
      try { data = zlib.inflateRawSync(data, { maxOutputLength: UNZIP_MAX_ENTRY }); }
      catch (e) { if (e && (e.code === "ERR_BUFFER_TOO_LARGE" || /maxOutputLength|too large/i.test(String(e.message)))) throw LIMIT(); throw e; }
    }
    total += data.length; if (total > UNZIP_MAX_TOTAL) throw LIMIT();
    for (let p = 0; p + 4 <= data.length;) {
      const h = data.readUInt32LE(p); p += 4;
      const tag = h & 0x3ff; let size = h >>> 20;
      if (size === 0xfff) { if (p + 4 > data.length) break; size = data.readUInt32LE(p); p += 4; }
      if (tag === HWPTAG_PARA_TEXT) out.push(paraText(data.subarray(p, p + size)));
      p += size;
    }
  }
  let text = out.join("\n").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  if (!text) { const prv = cfb.get("PrvText"); if (prv) text = prv.toString("utf16le").trim(); } // 본문을 못 읽으면 미리보기 글자라도
  return text;
}

// ---------- PDF 쪽수 (대략) ----------
// 쪽 객체(/Type /Page)를 세거나 쪽 트리의 /Count 중 가장 큰 값. 압축된 객체 스트림 안에 있으면 못 찾아서 0(모름)
export function pdfPageCount(buf) {
  const s = buf.toString("latin1");
  const pages = (s.match(/\/Type\s*\/Page(?![a-z])/g) || []).length;
  const counts = [...s.matchAll(/\/Type\s*\/Pages\b[^>]*?\/Count\s+(\d+)|\/Count\s+(\d+)[^>]*?\/Type\s*\/Pages\b/g)].map((m) => Number(m[1] || m[2]));
  return Math.max(pages, ...counts, 0);
}
export const PDF_BIG_PAGES = 20;

// ---------- 옛 엑셀(.xls, BIFF8) ----------
const rkNum = (v) => { let n; if (v & 2) n = (v | 0) >> 2; else { const b = Buffer.alloc(8); b.writeUInt32LE((v & 0xfffffffc) >>> 0, 4); n = b.readDoubleLE(0); } return v & 1 ? n / 100 : n; };
const fmtNum = (n) => (Number.isInteger(n) ? String(n) : String(Math.round(n * 1e6) / 1e6));
export function xlsText(buf) {
  const cfb = readCfb(buf);
  const wb = cfb.get("Workbook") || cfb.get("Book");
  if (!wb) throw new Error("엑셀 통합 문서가 아님");
  const recs = [];
  for (let p = 0; p + 4 <= wb.length;) { const type = wb.readUInt16LE(p), len = wb.readUInt16LE(p + 2); recs.push({ type, data: wb.subarray(p + 4, p + 4 + len) }); p += 4 + len; }
  if (recs.some((r) => r.type === 0x2f)) throw new Error("암호가 걸린 엑셀");
  // 공유 문자열(SST): 길면 CONTINUE 레코드로 이어지고, 이어지는 곳에서 글자 폭 표시가 새로 붙는다
  const sst = [];
  const si = recs.findIndex((r) => r.type === 0xfc);
  if (si >= 0) {
    const chunks = [recs[si].data]; for (let k = si + 1; k < recs.length && recs[k].type === 0x3c; k++) chunks.push(recs[k].data);
    let ci = 0, pos = 8;
    const fix = () => { while (ci < chunks.length && pos >= chunks[ci].length) { ci++; pos = 0; } };
    const u8 = () => { fix(); return ci < chunks.length ? chunks[ci][pos++] : 0; };
    const u16 = () => u8() | (u8() << 8);
    const u32 = () => (u16() | (u16() << 16)) >>> 0;
    const skip = (n) => { while (n > 0 && ci < chunks.length) { fix(); if (ci >= chunks.length) break; const t = Math.min(n, chunks[ci].length - pos); pos += t; n -= t; } };
    const unique = chunks[0].length >= 8 ? chunks[0].readUInt32LE(4) : 0;
    for (let k = 0; k < unique && ci < chunks.length; k++) {
      let cch = u16(), fl = u8(); const runs = fl & 8 ? u16() : 0, ext = fl & 4 ? u32() : 0;
      let str = "";
      while (cch > 0 && ci < chunks.length) {
        if (pos >= chunks[ci].length) { ci++; pos = 0; if (ci >= chunks.length) break; fl = chunks[ci][pos++]; }
        const c = chunks[ci], wide = fl & 1, avail = wide ? (c.length - pos) >> 1 : c.length - pos, take = Math.min(cch, avail);
        str += wide ? c.subarray(pos, pos + take * 2).toString("utf16le") : c.subarray(pos, pos + take).toString("latin1");
        pos += wide ? take * 2 : take; cch -= take;
        if (take === 0) break;
      }
      skip(runs * 4 + ext);
      sst.push(str);
    }
  }
  const names = recs.filter((r) => r.type === 0x85).map((r) => { const d = r.data, cch = d[6], wide = d[7] & 1; return wide ? d.subarray(8, 8 + cch * 2).toString("utf16le") : d.subarray(8, 8 + cch).toString("latin1"); });
  const sheets = []; let cur = null, pendingFormula = null;
  const put = (row, col, v) => { if (!cur || v === "" || v == null) return; (cur.rows[row] ||= [])[col] = String(v); };
  for (const { type, data: d } of recs) {
    if (type === 0x809) { if (d.length >= 4 && d.readUInt16LE(2) === 0x10) { cur = { name: names[sheets.length] || `시트 ${sheets.length + 1}`, rows: [] }; sheets.push(cur); } else cur = null; continue; }
    if (type === 0x207 && pendingFormula && d.length >= 3) { const cch = d.readUInt16LE(0), wide = d[2] & 1; put(pendingFormula.row, pendingFormula.col, wide ? d.subarray(3, 3 + cch * 2).toString("utf16le") : d.subarray(3, 3 + cch).toString("latin1")); pendingFormula = null; continue; }
    if (!cur || d.length < 6) continue;
    const row = d.readUInt16LE(0), col = d.readUInt16LE(2);
    if (type === 0xfd && d.length >= 10) put(row, col, sst[d.readUInt32LE(6)]);
    else if (type === 0x203 && d.length >= 14) put(row, col, fmtNum(d.readDoubleLE(6)));
    else if (type === 0x27e && d.length >= 10) put(row, col, fmtNum(rkNum(d.readUInt32LE(6))));
    else if (type === 0xbd) { const last = d.readUInt16LE(d.length - 2); for (let c = col, o = 4; c <= last && o + 6 <= d.length - 2; c++, o += 6) put(row, c, fmtNum(rkNum(d.readUInt32LE(o + 2)))); }
    else if (type === 0x204 && d.length >= 9) { const cch = d.readUInt16LE(6), wide = d[8] & 1; put(row, col, wide ? d.subarray(9, 9 + cch * 2).toString("utf16le") : d.subarray(9, 9 + cch).toString("latin1")); }
    else if (type === 0x06 && d.length >= 14) { if (d.readUInt16LE(12) === 0xffff) { if (d[6] === 0) pendingFormula = { row, col }; } else put(row, col, fmtNum(d.readDoubleLE(6))); }
  }
  return sheets.map((sh) => `## 시트 ${sh.name}\n` + sh.rows.map((r) => (r ? Array.from(r, (v) => v ?? "").join("\t") : "")).filter((l) => l.trim()).join("\n")).join("\n\n").trim();
}
// ---------- 옛 파워포인트(.ppt) ----------
export function pptText(buf) {
  const cfb = readCfb(buf);
  const d = cfb.get("PowerPoint Document");
  if (!d) throw new Error("파워포인트 문서가 아님");
  const out = [];
  for (let p = 0; p + 8 <= d.length;) {
    const vi = d.readUInt16LE(p), type = d.readUInt16LE(p + 2), len = d.readUInt32LE(p + 4);
    if ((vi & 0xf) === 0xf) { p += 8; continue; } // 묶음(컨테이너): 안으로 들어간다
    const body = d.subarray(p + 8, p + 8 + len);
    if (type === 0x0fa0) out.push(body.toString("utf16le"));
    else if (type === 0x0fa8) out.push(body.toString("latin1"));
    p += 8 + len;
  }
  return out.map((t) => t.replace(/\r/g, "\n").trim()).filter(Boolean).join("\n").replace(/\n{3,}/g, "\n\n");
}

// ---------- 격리 실행 (macOS sandbox-exec: 인터넷 차단, outDir·임시 폴더 밖 쓰기 차단) ----------
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PDFTEXT = path.join(ROOT, "data", "bin", "pdftext");
const sbProfile = (outDir) => `(version 1)(allow default)(deny network*)(deny file-write*)(allow file-write* (subpath "/private/var/folders") (subpath ${JSON.stringify(fs.realpathSync(outDir))}) (literal "/dev/null"))`;
async function jailed(cmd, args, outDir, timeout = 90000) {
  const run = promisify(execFile), opt = { timeout, maxBuffer: 50 * 1024 * 1024 };
  if (process.platform === "darwin" && fs.existsSync("/usr/bin/sandbox-exec")) return run("/usr/bin/sandbox-exec", ["-p", sbProfile(outDir), cmd, ...args], opt);
  return run(cmd, args, opt);
}
// PDF 도구가 없으면 처음 한 번 컴파일 (swiftc 가 없으면 null → Claude 가 PDF 를 직접 읽음)
export function ensurePdfTool() {
  if (process.platform !== "darwin") return null;
  if (fs.existsSync(PDFTEXT)) return PDFTEXT;
  try {
    fs.mkdirSync(path.dirname(PDFTEXT), { recursive: true });
    require_spawn("/usr/bin/swiftc", ["-O", path.join(ROOT, "tools", "pdftext.swift"), "-o", PDFTEXT]);
    return fs.existsSync(PDFTEXT) ? PDFTEXT : null;
  } catch { return null; }
}
const require_spawn = (cmd, args) => spawnSync(cmd, args, { timeout: 180000, stdio: "ignore" });
export const PDF_TEXT_PAGES = 40, PDF_IMAGE_PAGES = 5;
// 반환: { pages, text } · 암호면 Error("암호가 걸린 PDF") · 도구가 없으면 null
export async function pdfText(file) {
  const tool = ensurePdfTool(); if (!tool) return null;
  try {
    const { stdout } = await jailed(tool, ["text", file, String(PDF_TEXT_PAGES)], path.dirname(file));
    const m = stdout.match(/^PAGES (\d+)\n/);
    return { pages: m ? +m[1] : 0, text: (m ? stdout.slice(m[0].length) : stdout).replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim() };
  } catch (e) {
    if (e && e.code === 3) throw new Error("암호가 걸린 PDF");
    throw new Error("PDF 를 열지 못함");
  }
}
// 글자가 없는 스캔 PDF: 앞쪽을 그림으로 저장해 Claude 가 보게 한다. 반환: 저장한 PNG 경로들
export async function pdfImages(file, outDir, base) {
  const tool = ensurePdfTool(); if (!tool) return [];
  try { const { stdout } = await jailed(tool, ["images", file, String(PDF_IMAGE_PAGES), outDir, base], outDir); return stdout.split("\n").map((l) => l.trim()).filter(Boolean); } catch { return []; }
}
// 글자가 거의 없으면(스캔본) 그림으로 넘긴다
export const pdfHasText = (t) => String(t || "").replace(/## \d+쪽/g, "").replace(/\s/g, "").length >= 80;

// ---------- zip: 안에 든 문서들의 글자를 모은다 ----------
const ZIP_MAX_FILES = 30, ZIP_TEXT_MAX = 200000;
export async function zipText(file, buf) {
  const list = zipList(buf).filter((e) => !e.name.endsWith("/") && !/(^|\/)(__MACOSX|\.DS_Store)/.test(e.name));
  const parts = [], skipped = [];
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gwzip-"));
  try {
    for (const e of list.slice(0, ZIP_MAX_FILES)) {
      const base = e.name.split("/").pop();
      if (e.encrypted) { skipped.push(`${e.name} (암호)`); continue; }
      if (!/\.(pptx|docx|xlsx|hwpx|hwp|doc|xls|ppt|pdf|txt|csv)$/i.test(base)) { skipped.push(`${e.name} (${/\.(png|jpe?g|gif|bmp)$/i.test(base) ? "그림" : /\.zip$/i.test(base) ? "압축 안의 압축" : "읽지 않는 형식"})`); continue; }
      const data = unzipEntries(buf, new RegExp("^" + e.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "$"))[e.name];
      if (!data) { skipped.push(`${e.name} (풀지 못함)`); continue; }
      let t = null;
      try {
        if (/\.(txt|csv)$/i.test(base)) t = decodeText(data);
        else if (/\.(pdf|doc)$/i.test(base)) { const f = path.join(tmp, "x" + path.extname(base)); fs.writeFileSync(f, data); if (/\.pdf$/i.test(base)) { const r = await pdfText(f); t = r && pdfHasText(r.text) ? r.text : null; if (!t) skipped.push(`${e.name} (글자가 없는 PDF)`); } else t = await extractText(f, data); try { fs.unlinkSync(f); } catch {} }
        else t = await extractText(base, data);
      } catch (err) { skipped.push(`${e.name} (${String(err && err.message).slice(0, 40)})`); continue; }
      if (t && t.trim()) parts.push(`# 압축 안 파일: ${e.name}\n${t.trim()}`);
    }
  } finally { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {} }
  if (list.length > ZIP_MAX_FILES) skipped.push(`그 밖의 ${list.length - ZIP_MAX_FILES}개 파일`);
  const head = `압축 파일 안 목록 (${list.length}개): ${list.map((e) => e.name).slice(0, 50).join(", ")}` + (skipped.length ? `\n읽지 않은 파일: ${skipped.join(", ")}` : "");
  return (head + "\n\n" + parts.join("\n\n")).slice(0, ZIP_TEXT_MAX).trim();
}
// 글자 파일: UTF-8 이 아니면 EUC-KR 로
function decodeText(b) { const u = b.toString("utf8"); if (!u.includes("�")) return u.replace(/^﻿/, ""); try { return new TextDecoder("euc-kr").decode(b); } catch { return u; } }

// ---------- 진입점 ----------
// 반환: 뽑은 글자(string) · 대상 형식이 아니면 null · 실패하면 Error 를 던짐 (message === "UNZIP_LIMIT" 은 압축 폭탄 의심)
export async function extractText(file, buf) {
  if (/\.(pptx|docx|xlsx|hwpx)$/i.test(file)) return officeText(file, buf);
  if (/\.hwp$/i.test(file)) return hwpText(buf);
  if (/\.xls$/i.test(file)) return xlsText(buf);
  if (/\.ppt$/i.test(file)) return pptText(buf);
  if (/\.zip$/i.test(file)) return zipText(file, buf);
  if (/\.(txt|csv)$/i.test(file)) return decodeText(buf);
  if (/\.doc$/i.test(file)) {
    if (process.platform !== "darwin") throw new Error("옛 Word(.doc)는 macOS 에서만 읽을 수 있음");
    const { stdout } = await jailed("/usr/bin/textutil", ["-convert", "txt", "-stdout", file], path.dirname(file), 60000);
    return stdout.trim();
  }
  return null;
}
