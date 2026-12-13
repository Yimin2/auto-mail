// 주간 업무보고: 날짜 계산·초안 정리·칸 글자, 그리고 weekly.html 의 엑셀 만들기(zip 풀기·칸 바꾸기·다시 묶기)
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { reportMonday, periods, parseDraft, cellText, draftCells, weekMaterial } from "../lib/weekly.mjs";
import { readZip, sheetTexts, listReports } from "../lib/xlsx.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const d = (s) => new Date(s + "T10:00:00");

test("보고서 월요일: 금·토·일은 다음 주, 월~목은 이번 주", () => {
  assert.equal(periods(reportMonday(d("2026-12-11"))).monday, "2026-12-14"); // 금
  assert.equal(periods(reportMonday(d("2026-12-13"))).monday, "2026-12-14"); // 일
  assert.equal(periods(reportMonday(d("2026-12-07"))).monday, "2026-12-07"); // 월
  assert.equal(periods(reportMonday(d("2026-12-10"))).monday, "2026-12-07"); // 목
});

test("기간·칸 머리글은 지난 보고서와 같은 모양", () => {
  const p = periods(d("2026-12-14"));
  assert.deepEqual(p.done, ["2026-12-07", "2026-12-13"]);
  assert.deepEqual(p.plan, ["2026-12-14", "2026-12-20"]);
  assert.equal(p.doneLabel, "[2026.12.07 - 2026.12.13]\n진행 업무");
  assert.equal(p.planLabel, "[2026.12.14 - 2026.12.20]\n진행 예정 업무");
  assert.equal(p.fileName("홍길동"), "업무보고_2026.12.14_홍길동.xlsx");
});

test("Claude 답 정리와 칸 글자: 꺼진 항목은 빼고, 비어 있는 예정 PGM 은 -", () => {
  const draft = parseDraft('설명\n```json\n{"done":{"infra":[{"title":"보안","items":[{"text":"방화벽 업데이트","why":"메일"},"ESET 점검"]}]},"plan":{},"misc":[{"title":"","items":[{"text":"와이파이 문제"}]}],"notes":["확인"]}\n```');
  assert.equal(draft.done.infra[0].items.length, 2);
  draft.done.infra[0].items[1].on = false;
  assert.equal(cellText(draft.done.infra), "보안\n- 방화벽 업데이트");
  const cells = draftCells(draft, periods(d("2026-12-14")));
  assert.equal(cells.D4, "");
  assert.equal(cells.D7, "-");
  assert.equal(cells.D10, "와이파이 문제"); // 기타 칸은 "-" 없이
  assert.match(cells.B4, /^\[2026\.12\.07 - 2026\.12\.13\]/);
  const off = parseDraft('{"done":{"etc":[{"title":"ETC","items":[{"text":"PC 설치","why":"지난주 예정 · 근거 없음, 했으면 체크","on":false},{"text":"SR 처리"}]}]}}');
  assert.equal(off.done.etc[0].items[0].on, false); // 근거 없는 지난주 예정은 꺼진 채로
  assert.equal(cellText(off.done.etc), "ETC\n- SR 처리");
});

test("주간 자료: 기간 밖·광고 메일은 빼고, 끝낸 할 일은 완료로", () => {
  const mails = [
    { id: "a", date: "2026-12-08", time: "09:00", subject: "방화벽 점검", category: "work", role: "수신", oneLine: "점검 요청", tasks: [{ id: "a#0", text: "점검하기", kind: "mine" }] },
    { id: "b", date: "2026-12-08", subject: "뉴스레터", category: "promo" },
    { id: "c", date: "2026-12-01", subject: "지난주", category: "work" },
  ];
  const m = weekMaterial({ mails, marks: { done: { "a#0": "2026-12-08T03:00:00Z" }, own: [{ id: "own#1", text: "리모컨 구매" }] }, from: "2026-12-07", to: "2026-12-13" });
  assert.equal(m.mails.length, 1);
  assert.match(m.mails[0], /할 일\[완료 12-08\] 점검하기/);
  assert.deepEqual(m.own, ["- [남음] 리모컨 구매"]);
  const w = weekMaterial({ mails: [], marks: { worklog: [{ date: "2026-12-09", text: "PC 포맷 2대" }, { date: "2026-12-01", text: "지난주 일" }, { date: "2026-12-08", text: "  " }] }, from: "2026-12-07", to: "2026-12-13" });
  assert.deepEqual(w.log, ["- 12-09 (수) PC 포맷 2대"]); // 기간 안·글 있는 것만
});

// weekly.html 스크립트의 엑셀 함수들을 꺼내 Node 에서 돌린다 (브라우저와 같은 코드)
function pageFns() {
  const src = fs.readFileSync(path.join(ROOT, "lib/weekly-page.js"), "utf8");
  const a = src.indexOf("  async function unzip("), b = src.indexOf('  document.getElementById("wdown")');
  return new Function(src.slice(a, b) + "\nreturn { unzip, zip, setCell, setHeights };")();
}
function sampleXlsx() { // 시트 하나짜리 작은 양식 (실제 양식과 같은 구조: 공유 문자열 + 스타일 번호)
  const files = new Map([
    ["[Content_Types].xml", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/></Types>'],
    ["_rels/.rels", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'],
    ["xl/workbook.xml", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="홍길동" sheetId="1" r:id="rId1"/></sheets></workbook>'],
    ["xl/_rels/workbook.xml.rels", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/></Relationships>'],
    ["xl/sharedStrings.xml", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="2" uniqueCount="2"><si><t>[2026.11.23 - 2026.11.29]\n진행 업무</t></si><si><t>예전 내용</t></si></sst>'],
    ["xl/worksheets/sheet1.xml", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cols><col min="4" max="4" width="80" customWidth="1"/></cols><sheetData><row r="4" ht="18"><c r="B4" s="1" t="s"><v>0</v></c><c r="D4" s="2"/><c r="E4" s="3"/></row><row r="5" ht="95"><c r="D5" s="2" t="s"><v>1</v></c><c r="E5" s="3"/></row><row r="7"><c r="B7" s="1"/><c r="E7" s="3"/></row></sheetData></worksheet>'],
  ]);
  const enc = new TextEncoder();
  return new Map([...files].map(([k, v]) => [k, enc.encode(v)]));
}

test("엑셀 만들기: 칸 글자만 바뀌고, 다시 읽을 수 있는 xlsx 가 된다", async () => {
  const { unzip, zip, setCell, setHeights } = pageFns();
  const blob0 = zip(sampleXlsx()); // 저장 방식 zip → 다시 풀기
  const files = await unzip(new Uint8Array(await blob0.arrayBuffer()));
  const dec = new TextDecoder();
  let xml = dec.decode(files.get("xl/worksheets/sheet1.xml"));
  const texts = { B4: "[2026.12.07 - 2026.12.13]\n진행 업무", D4: "", D5: "보안\n- 방화벽 <점검> & 업데이트\n- ESET", D7: "회의\n- 2026.12.15 (화) ERP 회의" };
  for (const r in texts) xml = setCell(xml, r, texts[r]);
  xml = setHeights(xml, texts);
  // 묶음 제목 줄만 굵게(<b/>), 항목은 보통 굵기 — 칸 서식이 굵게여도 덮어씀
  assert.match(xml, /<c r="D5" s="2" t="inlineStr"><is><r><rPr><b\/>[^]*?<t xml:space="preserve">보안\n<\/t><\/r><r><rPr><sz [^]*?<t xml:space="preserve">- 방화벽 &lt;점검&gt; &amp; 업데이트/);
  assert.match(xml, /<c r="D4" s="2"\/>/); // 빈 칸은 서식만
  assert.match(xml, /<c r="D7" t="inlineStr">[\s\S]*<\/c><c r="E7"/); // 없던 칸은 E 앞에 끼움
  assert.match(xml, /<row r="5" ht="\d+" customHeight="1">/);
  files.set("xl/worksheets/sheet1.xml", new TextEncoder().encode(xml));
  const out = Buffer.from(await zip(files).arrayBuffer());
  const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "weekly-")), "out.xlsx");
  fs.writeFileSync(tmp, out);
  const cells = sheetTexts(readZip(fs.readFileSync(tmp)), "홍길동"); // Node 쪽 읽기로 확인 (crc·길이 모두 맞아야 읽힘)
  assert.equal(cells.B4, texts.B4);
  assert.equal(cells.D5, "보안\n- 방화벽 <점검> & 업데이트\n- ESET");
  assert.equal(cells.D7, texts.D7);
  assert.equal(cells.D4, undefined);
});

test("업무보고 폴더 목록: 파일 이름의 날짜순, 자모 분리(NFD) 이름도 읽음", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "reports-"));
  for (const n of ["업무보고_2026.12.07_홍길동.xlsx", "업무보고_2026.11.30_홍길동.xlsx".normalize("NFD"), "메모.txt", "~$업무보고_2026.12.07_홍길동.xlsx"]) fs.writeFileSync(path.join(dir, n), "");
  assert.deepEqual(listReports(dir).map((r) => r.date), ["2026-11-30", "2026-12-07"]);
});

test("회의 묶음만 날짜를 남기고 나머지 항목 앞 날짜는 뗀다", () => {
  const d = parseDraft('{"done":{"etc":[{"title":"회의","items":[{"text":"2026.12.08 (화) DSPMALL 외부연동_시스템 회의"}]},{"title":"ETC","items":[{"text":"2026.12.07 (월) 렌탈 노트북·모니터 수령 및 상태 확인 (완)"},{"text":"12/09 태블릿 렌탈 견적 보고"},{"text":"임직원 SR 처리"}]}]}}');
  assert.equal(cellText(d.done.etc), "회의\n- 2026.12.08 (화) DSPMALL 외부연동_시스템 회의\n\nETC\n- 렌탈 노트북·모니터 수령 및 상태 확인 (완)\n- 태블릿 렌탈 견적 보고\n- 임직원 SR 처리");
});
