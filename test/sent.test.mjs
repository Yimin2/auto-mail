// 보낸 편지함 기록: 답장 여부와 기간 안 보낸 메일 목록
import test from "node:test";
import assert from "node:assert/strict";
import { baseSubject, repliedMap, sentLines } from "../lib/sent.mjs";

test("제목 머리말(RE·회신·FW·[RE]) 을 떼고 비교", () => {
  assert.equal(baseSubject("RE: 회신: [RE] 방화벽 점검 요청"), "방화벽 점검 요청");
  assert.equal(baseSubject("Fw: FW[2]: 견적서"), "견적서");
});

test("받은 뒤 같은 제목으로 답장했으면 답장함 (전달·답장 전 보낸 것은 아님)", () => {
  const mails = [
    { id: "a", subject: "방화벽 점검 요청", date: "2026-12-08", time: "09:00" },
    { id: "b", subject: "RE: 견적 문의", date: "2026-12-08", time: "13:00" },
    { id: "c", subject: "공지", date: "2026-12-08", time: "09:00" },
  ];
  const sent = [
    { at: "2026-12-08T02:10:00Z", subject: "RE: 방화벽 점검 요청" }, // 11:10 KST
    { at: "2026-12-08T01:00:00Z", subject: "RE: 견적 문의" }, // 10:00 KST: 받기 전
    { at: "2026-12-08T03:00:00Z", subject: "FW: 공지" }, // 전달은 답장이 아님
  ];
  assert.deepEqual(repliedMap(mails, sent), { a: "12/08 11:10" });
});

test("기간 안 보낸 메일만, 한국 시각 날짜로", () => {
  const sent = [{ at: "2026-12-06T16:30:00Z", subject: "RE: 점검", to: "홍길동" }, { at: "2026-12-14T00:00:00Z", subject: "다음 주" }];
  assert.deepEqual(sentLines(sent, "2026-12-07", "2026-12-13"), ["- 12-07 (월) 01:30 | RE: 점검 | 받는 사람 홍길동"]);
});
