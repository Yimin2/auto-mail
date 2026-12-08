// 보낸 편지함 기록(data/sent.json: [{ unid, at(UTC ISO), subject, to }]) 쓰기 도우미
// - 받은 메일에 내가 답장했는지 (대시보드 '답장함' 표시)
// - 기간 안에 보낸 메일 목록 (주간 업무보고 근거)
const PREFIX = /^\s*(?:(?:re|fw|fwd|답장|회신|전달|답신)\s*(?:\[\d+\])?\s*[:：]\s*|\[(?:re|fw|fwd)\]\s*)/i;
const REPLY = /^\s*(?:(?:re|답장|회신|답신)\s*(?:\[\d+\])?\s*[:：]|\[re\])/i;
export function baseSubject(s) {
  let t = String(s || "");
  for (let k = 0; k < 10 && PREFIX.test(t); k++) t = t.replace(PREFIX, "");
  return t.replace(/\s+/g, " ").trim().toLowerCase();
}
const kstParts = (iso) => { const d = new Date(new Date(iso).getTime() + 9 * 3600e3).toISOString(); return { date: d.slice(0, 10), time: d.slice(11, 16) }; };
// 반환: { [메일id]: "MM/DD HH:MM" } — 받은 뒤에 같은 제목으로 답장(RE/회신)을 보낸 메일
export function repliedMap(mails, sent) {
  const bySubj = new Map();
  for (const s of [].concat(sent || [])) {
    if (!s || !s.at || !REPLY.test(s.subject || "")) continue;
    const k = baseSubject(s.subject); if (!k) continue;
    (bySubj.get(k) || bySubj.set(k, []).get(k)).push(s);
  }
  const out = {};
  for (const m of [].concat(mails || [])) {
    const list = bySubj.get(baseSubject(m.subject)); if (!list) continue;
    const got = `${m.date || ""}T${m.time || "00:00"}`;
    const hit = list.map((s) => ({ s, k: kstParts(s.at) })).filter(({ k }) => `${k.date}T${k.time}` >= got).sort((a, b) => `${a.k.date}${a.k.time}`.localeCompare(`${b.k.date}${b.k.time}`))[0];
    if (hit) out[m.id] = `${hit.k.date.slice(5).replace("-", "/")} ${hit.k.time}`;
  }
  return out;
}
// 기간(KST 날짜) 안에 보낸 메일: "- 12-08 (화) 14:20 | 제목 | 받는 사람"
export function sentLines(sent, from, to) {
  const WD = ["일", "월", "화", "수", "목", "금", "토"];
  return [].concat(sent || []).filter((s) => s && s.at).map((s) => ({ s, k: kstParts(s.at) })).filter(({ k }) => k.date >= from && k.date <= to)
    .sort((a, b) => `${a.k.date}${a.k.time}`.localeCompare(`${b.k.date}${b.k.time}`))
    .map(({ s, k }) => `- ${k.date.slice(5)} (${WD[new Date(k.date + "T00:00:00").getDay()]}) ${k.time} | ${String(s.subject || "").slice(0, 120)} | 받는 사람 ${String(s.to || "").slice(0, 80)}`);
}
