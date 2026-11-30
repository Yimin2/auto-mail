// 이미 받은 메일의 본문만 다시 읽어 확인 · ego-browser nodejs 런타임에서 실행
// 사용: tools/refetch-unids.txt 에 unid 를 한 줄에 하나씩 적고 ego-browser nodejs -e "await import('file:///.../tools/refetch-body.mjs')"
// 결과는 last-refetch.json 에 남긴다 (ego 는 콘솔 출력을 stderr 로 보냄)
const fs = await import("node:fs/promises");
const { fileURLToPath } = await import("node:url");
const ROOT = fileURLToPath(new URL("..", import.meta.url)).replace(/\/$/, "");
const CFG = JSON.parse(await fs.readFile(`${ROOT}/config.json`, "utf8"));
const { bodyText } = await import(new URL("../lib/mail.mjs", import.meta.url).href);
const task = await taskSpace("gw-mail-collector");
const page = (await task.pages())[0] || await task.newPage();
const out = [];
for (const unid of (await fs.readFile(`${ROOT}/tools/refetch-unids.txt`, "utf8").catch(() => "")).split(/\s+/).filter(Boolean)) {
  try {
    const doc = JSON.parse((await page.fetch(`${CFG.mailDb}/api/data/documents/unid/${unid}`, { timeout: 30000 })).body);
    const parts = ((doc.Body && doc.Body.content) || []).map((p) => ({ contentType: p.contentType, enc: p.contentTransferEncoding, len: (p.data || "").length }));
    out.push({ unid, parts, text: bodyText(doc.Body) });
  } catch (e) { out.push({ unid, error: String(e && e.message || e) }); }
}
await fs.writeFile(`${ROOT}/last-refetch.json`, JSON.stringify(out, null, 1), "utf8");
