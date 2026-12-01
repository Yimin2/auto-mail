// 대시보드 '수집기 되찾기' 버튼 기록 읽기 · ego-browser 의 nodejs 런타임에서 실행
// 수집기 공간이 사용자에게 넘어가 있는 동안 run.mjs 가 매분 이 스크립트로 버튼을 눌렀는지 확인한다.
// 수집기 공간은 쓸 수 없으므로 따로 "gw-mail-helper" 공간에서 대시보드를 잠깐 열어 브라우저 저장소를 읽는다.
const fs = await import("node:fs/promises");
const { fileURLToPath, pathToFileURL } = await import("node:url");
const ROOT = fileURLToPath(new URL(".", import.meta.url)).replace(/\\/g, "/").replace(/\/$/, "");
const out = { ok: false, req: null, at: new Date().toISOString() };
let page = null;
try {
  const task = await taskSpace("gw-mail-helper");
  page = await task.newPage();
  await page.goto(pathToFileURL(`${ROOT}/dashboard.html`).href, { timeout: 30000 });
  out.req = await page.evaluate(() => { try { return JSON.parse(localStorage.getItem("gwmail.reclaimReq") || "null"); } catch { return null; } });
  out.ok = true;
} catch (err) {
  out.error = String(err?.message || err);
} finally {
  try { if (page) await page.close(); } catch {}
}
await fs.writeFile(`${ROOT}/last-reclaim-req.json`, JSON.stringify(out), "utf8"); // ego 는 콘솔 출력을 stderr 로 보내서 결과는 파일로 남긴다
