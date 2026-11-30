import test from "node:test";
import assert from "node:assert/strict";
import { bodyText, decodeQP, makeSecurityCheck, companyDomainsOf } from "../lib/mail.mjs";

const check = makeSecurityCheck(["example.co.kr"]);
const html = (s) => ({ content: [{ contentType: "text/html", data: s }] });

test("회사 도메인 추측: 그룹웨어 주소의 첫 단계를 뗀다", () => {
  assert.deepEqual(companyDomainsOf({ gwHost: "https://gw.example.co.kr" }), ["example.co.kr"]);
  assert.deepEqual(companyDomainsOf({ gwHost: "https://gw.example.co.kr", companyDomains: ["A.com"] }), ["a.com"]);
});

test("사내 메일은 경고 없음", () => {
  assert.equal(check({ INetFrom: '"홍길동" <hong@example.co.kr>', Body: html('<a href="https://gw.example.co.kr/x">gw.example.co.kr</a>') }, []), null);
});

test("비슷한 도메인은 위험", () => {
  const r = check({ INetFrom: "<it@examp1e.co.kr>" }, []);
  assert.equal(r.level, "high");
  assert.match(r.reasons[0], /비슷한 다른 도메인/);
});

test("외부 주소가 사내 역할 이름을 쓰면 위험", () => {
  assert.equal(check({ INetFrom: '"전산팀" <a@gmail.com>' }, []).level, "high");
});

test("링크 글자와 실제 주소가 다르면 위험, 단축 URL 은 주의", () => {
  assert.match(check({ INetFrom: "<a@example.co.kr>", Body: html('<a href="https://evil.test/login">www.example.co.kr</a>') }, []).reasons.join(), /링크 글자/);
  assert.equal(check({ INetFrom: "<a@example.co.kr>", Body: html('<a href="https://bit.ly/x">여기</a>') }, []).level, "mid");
});

test("첨부: 실행 파일·이중 확장자는 위험, 압축은 주의", () => {
  assert.equal(check({ INetFrom: "<a@example.co.kr>" }, [{ name: "견적서.pdf.exe" }]).level, "high");
  assert.equal(check({ INetFrom: "<a@example.co.kr>" }, [{ name: "자료.zip" }]).level, "mid");
});

test("본문: quoted-printable 한글과 HTML", () => {
  assert.equal(decodeQP("=ED=95=9C=EA=B8=80"), "한글");
  assert.equal(bodyText(html("<p>첫 줄</p><p>a &amp; b</p>")), "첫 줄\na & b");
  assert.equal(bodyText({ content: [{ contentType: "text/plain", contentTransferEncoding: "base64", data: Buffer.from("안녕").toString("base64") }] }), "안녕");
});

test("본문: EUC-KR 메일도 한글로 읽는다 (charset 표시·meta·표시 없음)", () => {
  const euc = Buffer.from([0xbc, 0xbc, 0xb1, 0xdd, 0xb0, 0xe8, 0xbb, 0xea, 0xbc, 0xad]); // "세금계산서"
  const qp = [...euc].map((b) => "=" + b.toString(16).toUpperCase()).join("");
  const b64 = (buf) => buf.toString("base64");
  assert.equal(bodyText({ content: [{ contentType: "text/plain; charset=euc-kr", contentTransferEncoding: "base64", data: b64(euc) }] }), "세금계산서");
  assert.equal(bodyText({ content: [{ contentType: "text/plain; charset=\"ks_c_5601-1987\"", contentTransferEncoding: "quoted-printable", data: qp }] }), "세금계산서");
  const page = Buffer.concat([Buffer.from('<html><head><meta http-equiv="Content-Type" content="text/html; charset=euc-kr"></head><body><p>'), euc, Buffer.from("</p></body></html>")]);
  assert.equal(bodyText({ content: [{ contentType: "text/html", contentTransferEncoding: "base64", data: b64(page) }] }), "세금계산서");
  assert.equal(bodyText({ content: [{ contentType: "text/plain", contentTransferEncoding: "base64", data: b64(euc) }] }), "세금계산서"); // 표시가 없어도 깨지면 EUC-KR 로 다시 읽음
  assert.equal(bodyText({ content: [{ contentType: "text/plain", contentTransferEncoding: "base64", data: b64(Buffer.from("세금계산서")) }] }), "세금계산서"); // UTF-8 은 그대로
});
