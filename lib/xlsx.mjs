// 엑셀(xlsx) 읽기 — 외부 라이브러리 없이 zip 을 풀어 시트의 글자만 읽는다 (주간 업무보고 초안용)
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

// zip 안의 파일들: Map(이름 → Buffer). 중앙 디렉터리를 읽어 저장(0)·압축(8) 방식만 푼다.
export function readZip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error("zip 형식이 아니에요");
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out = new Map();
  for (let k = 0; k < count; k++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error("zip 목록이 깨졌어요");
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20);
    const nlen = buf.readUInt16LE(p + 28), xlen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32), loc = buf.readUInt32LE(p + 42);
    const name = buf.slice(p + 46, p + 46 + nlen).toString("utf8");
    const start = loc + 30 + buf.readUInt16LE(loc + 26) + buf.readUInt16LE(loc + 28);
    const raw = buf.slice(start, start + csize);
    out.set(name, method === 0 ? raw : method === 8 ? zlib.inflateRawSync(raw) : null);
    p += 46 + nlen + xlen + clen;
  }
  return out;
}

const unxml = (s) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16))).replace(/&amp;/g, "&");
// <si>·<is> 안의 글자 (여러 서식 조각 <r><t> 를 이어 붙임, 발음 표기 <rPh> 는 뺌)
const runText = (x) => [...x.replace(/<rPh\b[\s\S]*?<\/rPh>/g, "").matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => unxml(m[1])).join("");

// 시트 이름 → zip 안 경로 (xl/worksheets/sheetN.xml)
export function sheetPath(files, sheetName) {
  const wb = files.get("xl/workbook.xml")?.toString("utf8") || "";
  const rels = files.get("xl/_rels/workbook.xml.rels")?.toString("utf8") || "";
  const sh = [...wb.matchAll(/<sheet\b[^>]*>/g)].map((m) => m[0]).find((t) => unxml((t.match(/\bname="([^"]*)"/) || [])[1] || "") === sheetName);
  if (!sh) return null;
  const rid = (sh.match(/\br:id="([^"]*)"/) || [])[1];
  const rel = [...rels.matchAll(/<Relationship\b[^>]*>/g)].map((m) => m[0]).find((t) => t.includes(`Id="${rid}"`));
  const target = rel && (rel.match(/\bTarget="([^"]*)"/) || [])[1];
  return target ? (target.startsWith("/") ? target.slice(1) : "xl/" + target) : null;
}

// 시트의 칸 글자: { B4: "...", D5: "..." } (글자가 있는 칸만)
export function sheetTexts(files, sheetName) {
  const sp = sheetPath(files, sheetName);
  if (!sp || !files.get(sp)) return null;
  const sst = [...(files.get("xl/sharedStrings.xml")?.toString("utf8") || "").matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => runText(m[1]));
  const xml = files.get(sp).toString("utf8"), out = {};
  for (const m of xml.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
    const attrs = m[1], body = m[2] || "", ref = (attrs.match(/\br="([A-Z]+\d+)"/) || [])[1], t = (attrs.match(/\bt="([^"]*)"/) || [])[1];
    if (!ref || !body) continue;
    let v = null;
    if (t === "s") v = sst[+((body.match(/<v>(\d+)<\/v>/) || [])[1])] ?? null;
    else if (t === "inlineStr") v = runText(body);
    else v = unxml((body.match(/<v>([\s\S]*?)<\/v>/) || [])[1] || "");
    if (v !== null && v !== "") out[ref] = v;
  }
  return out;
}

// 업무보고 폴더에서 "업무보고_YYYY.MM.DD_…xlsx" 를 날짜순으로 (macOS·OneDrive 파일 이름의 한글 자모 분리(NFD)도 맞춰 읽음)
export function listReports(dir) {
  let names = []; try { names = fs.readdirSync(dir); } catch { return []; }
  return names.map((f) => ({ f, n: f.normalize("NFC") }))
    .map(({ f, n }) => { const m = n.match(/^업무보고_(\d{4})\.(\d{2})\.(\d{2})_.*\.xlsx$/); return m && !n.startsWith("~$") ? { file: path.join(dir, f), name: n, date: `${m[1]}-${m[2]}-${m[3]}` } : null; })
    .filter(Boolean).sort((a, b) => a.date.localeCompare(b.date));
}
