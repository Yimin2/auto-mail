// 수집기 공간 되찾기 · ego-browser 의 nodejs 런타임에서 실행 (node run.mjs --reclaim)
// ego lite 에서 사람이 수집기 탭을 직접 조작하면 공간 소유권이 사용자에게 넘어가 수집이 멈춘다.
// ego 규칙상 사용자 허락 없이 되찾으면 안 되므로, 사용자가 명령을 실행하거나 알림을 눌렀을 때만 이 스크립트가 돈다.
const fs = await import("node:fs/promises");
const { fileURLToPath } = await import("node:url");
const ROOT = fileURLToPath(new URL(".", import.meta.url)).replace(/\\/g, "/").replace(/\/$/, "");
const done = (r) => fs.writeFile(`${ROOT}/last-reclaim.json`, JSON.stringify(r), "utf8"); // ego 는 콘솔 출력을 stderr 로 보내서 결과는 파일로 남긴다
const NAME = "gw-mail-collector";
const entry = (await listTaskSpaces()).find((s) => s.name === NAME);
if (!entry) {
  await done({ ok: true, state: "none" }); // 공간이 없으면 다음 수집 때 새로 만든다
} else if (entry.ownership !== "user") {
  await done({ ok: true, state: "already", ownership: entry.ownership });
} else {
  const task = await claimTaskSpace(entry.id);
  const tabs = await task.tabs();
  // 되찾은 직후에는 탭에 이름이 없어서, 남아 있던 탭을 수집기 탭으로 다시 붙인다
  if (!(await task.pages()).length) { if (tabs[0]) await task.adopt(tabs[0].page); else await task.newPage(); }
  await done({ ok: true, state: "claimed", tabs: tabs.length });
}
