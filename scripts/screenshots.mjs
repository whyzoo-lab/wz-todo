// README 스크린샷을 다시 찍는다. 실행: npm run build && npm run screenshots
//   1. 임시 PostgreSQL 컨테이너(wztodo-shots-pg)를 띄우고
//   2. 지금 빌드(.next)를 그 DB 로 `next start` 하고
//   3. 가상 팀(김하늘·이서준·박지민·최유나)과 프로젝트 3개를 API 로 넣은 뒤
//   4. 데스크톱·폰 화면 6장을 docs/screenshots/ 에 PNG 로 저장하고
//   5. 서버와 컨테이너를 지운다(실패해도).
// 실제 데이터는 쓰지 않는다. 비밀값(세션 키·비밀번호)은 실행할 때마다 새로 만들고 어디에도 남기지 않는다.
// 필요한 것: Docker, Chrome 또는 Edge(찾지 못하면 CHROME_PATH 로 경로를 준다), devDependency puppeteer-core.
// 포트: SHOTS_PORT(앱, 기본 3310), SHOTS_DB_PORT(DB, 기본 55470) — Windows 는 예약된 포트 범위가 있어 막히면 바꾼다.
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(ROOT, "docs", "screenshots");
const PORT = process.env.SHOTS_PORT ?? "3310";
const DB_PORT = process.env.SHOTS_DB_PORT ?? "55470";
const BASE = `http://localhost:${PORT}`;
const CONTAINER = "wztodo-shots-pg";
const ADMIN_PASSWORD = randomBytes(12).toString("base64url");
const MEMBER_PASSWORD = randomBytes(12).toString("base64url");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** 오늘(서울)에서 며칠 떨어진 날의 YYYY-MM-DD. 마감은 늘 오늘 기준으로 넣는다(지남·오늘·이번 주가 고르게 보이게). */
const seoulDate = (offsetDays) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul" }).format(new Date(Date.now() + offsetDays * 86_400_000));

function findChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ];
  const found = candidates.find((candidate) => candidate && existsSync(candidate));
  if (!found) throw new Error("Chrome 이나 Edge 를 찾지 못했습니다. CHROME_PATH 로 실행 파일 경로를 주세요.");
  return found;
}

function docker(...args) {
  return execFileSync("docker", args, { stdio: ["ignore", "pipe", "pipe"] }).toString().trim();
}

async function startDatabase() {
  try { docker("rm", "-f", CONTAINER); } catch { /* 없었다 */ }
  docker("run", "-d", "--name", CONTAINER, "-e", "POSTGRES_PASSWORD=shots", "-e", "TZ=Asia/Seoul", "-p", `127.0.0.1:${DB_PORT}:5432`, "postgres:18");
  for (let i = 0; i < 60; i += 1) {
    try { docker("exec", CONTAINER, "pg_isready", "-U", "postgres"); return; } catch { await sleep(1000); }
  }
  throw new Error("임시 DB 가 60초 안에 뜨지 않았습니다.");
}

function startApp() {
  const next = path.join(ROOT, "node_modules", "next", "dist", "bin", "next");
  return spawn(process.execPath, [next, "start", "-p", PORT, "-H", "127.0.0.1"], {
    cwd: ROOT,
    stdio: ["ignore", "inherit", "inherit"],
    env: {
      ...process.env,
      NODE_ENV: "production",
      DATABASE_URL: `postgres://postgres:shots@127.0.0.1:${DB_PORT}/postgres?sslmode=disable`,
      SESSION_SECRET: randomBytes(36).toString("base64"),
      ADMIN_EMAIL: "admin@example.com",
      ADMIN_PASSWORD,
      APP_ORIGIN: BASE,
      TZ: "Asia/Seoul",
      // 데모에서는 메일·푸시를 쓰지 않는다.
      SMTP_HOST: "", MAIL_FROM: "", VAPID_PUBLIC_KEY: "", VAPID_PRIVATE_KEY: "", VAPID_SUBJECT: "",
    },
  });
}

async function waitForHealth() {
  for (let i = 0; i < 90; i += 1) {
    try {
      const response = await fetch(`${BASE}/api/health`);
      if (response.ok) return;
    } catch { /* 아직 뜨는 중 */ }
    await sleep(1000);
  }
  throw new Error(`앱이 90초 안에 ${BASE} 에서 뜨지 않았습니다.`);
}

async function login(context, email, password) {
  const page = await context.newPage();
  await page.goto(`${BASE}/login`, { waitUntil: "domcontentloaded" });
  await page.type('input[type="email"]', email);
  await page.type('input[type="password"]', password);
  await Promise.all([page.waitForNavigation({ waitUntil: "domcontentloaded" }), page.click('form button:not([type="button"])')]);
  return page;
}

/** 페이지 안에서 같은 출처 fetch 로 API 를 부른다(그 페이지의 세션 쿠키가 실린다). body.form 이면 multipart. */
const api = (page, url, method = "GET", body) =>
  page.evaluate(async ({ url, method, body }) => {
    const init = { method };
    if (body?.form) {
      const form = new FormData();
      for (const [key, value] of Object.entries(body.form)) for (const item of [].concat(value)) form.append(key, item);
      init.body = form;
    } else if (body !== undefined) {
      init.headers = { "Content-Type": "application/json" };
      init.body = JSON.stringify(body);
    }
    const response = await fetch(url, init);
    const text = await response.text();
    if (!response.ok) throw new Error(`${method} ${url} → ${response.status} ${text}`);
    return text ? JSON.parse(text) : null;
  }, { url, method, body });

async function seed(browser) {
  const adminContext = await browser.createBrowserContext();
  const admin = await login(adminContext, "admin@example.com", ADMIN_PASSWORD);
  await api(admin, "/api/auth/me", "PATCH", { name: "김하늘" });

  // 가상 팀원: 가입 → 관리자 승인
  const people = [
    { name: "이서준", email: "seojun@example.com" },
    { name: "박지민", email: "jimin@example.com" },
    { name: "최유나", email: "yuna@example.com" },
  ];
  for (const person of people) await api(admin, "/api/auth/signup", "POST", { ...person, password: MEMBER_PASSWORD });
  const users = await api(admin, "/api/users");
  const idOf = Object.fromEntries(users.map((user) => [user.email, user.id]));
  for (const person of people) await api(admin, `/api/users/${idOf[person.email]}`, "PATCH", { status: "active" });
  const me = idOf["admin@example.com"];
  const [seojun, jimin, yuna] = people.map((person) => idOf[person.email]);

  const payload = (projectId) => api(admin, `/api/projects/${projectId}`);
  async function project(title, description, members) {
    const { id } = await api(admin, "/api/projects", "POST", { title, description });
    for (const userId of members) await api(admin, `/api/projects/${id}/members`, "POST", { userId });
    const data = await payload(id);
    return { id, stage: Object.fromEntries(data.stages.map((item) => [item.name, item.id])) };
  }
  async function addTask(projectId, stageId, title, extra = {}) {
    await api(admin, `/api/projects/${projectId}/tasks`, "POST", { form: { stageId, title, assigneeIds: extra.assignees ?? [] } });
    const task = (await payload(projectId)).tasks.filter((item) => item.title === title).at(-1);
    const patch = {};
    if (extra.due !== undefined) patch.dueDate = seoulDate(extra.due);
    if (extra.content) patch.content = extra.content;
    if (Object.keys(patch).length) await api(admin, `/api/tasks/${task.id}`, "PATCH", patch);
    for (const text of extra.checklist ?? []) await api(admin, `/api/tasks/${task.id}/checklist`, "POST", { text });
    if (extra.labels) await api(admin, `/api/tasks/${task.id}/labels`, "PUT", { labelIds: extra.labels });
    if (extra.today) await api(admin, `/api/tasks/${task.id}/today`, "PUT");
    if (extra.done) await api(admin, `/api/tasks/${task.id}`, "PATCH", { completed: true });
    return task.id;
  }

  // 1) 웹사이트 리뉴얼 — 보드 화면의 주인공
  const site = await project("웹사이트 리뉴얼", "회사 홈페이지 개편 · 3월 오픈", [seojun, jimin, yuna]);
  await api(admin, `/api/projects/${site.id}/favorite`, "PUT");
  await api(admin, `/api/projects/${site.id}/stages`, "POST", { name: "검토", color: "#a855f7" });
  const review = (await payload(site.id)).stages.find((item) => item.name === "검토").id;
  // 카드 순서: 할 일 · 진행 중 · 검토 · 완료
  await api(admin, `/api/stages/${review}`, "PATCH", { move: { gridCol: 2, index: 0 } });
  await api(admin, `/api/stages/${site.stage["완료"]}`, "PATCH", { move: { gridCol: 3, index: 0 } });
  for (const [name, color] of [["디자인", "purple"], ["개발", "blue"], ["콘텐츠", "green"], ["급함", "red"]]) {
    await api(admin, `/api/projects/${site.id}/labels`, "POST", { name, color });
  }
  const labelList = (await payload(site.id)).labels;
  const label = Object.fromEntries(labelList.map((item) => [item.name, item.id]));

  const mainTask = await addTask(site.id, site.stage["진행 중"], "메인 페이지 시안 확정", {
    assignees: [jimin], due: 2, labels: [label["디자인"]],
    content: "## 목표\n- 첫 화면에서 서비스 세 가지를 한눈에\n- 모바일 우선 레이아웃\n\n## 참고\n- 지난주 회의에서 B안으로 좁힘",
    checklist: ["B안 색상 정리", "모바일 시안", "대표님 검토"],
  });
  await addTask(site.id, site.stage["진행 중"], "회원 가입 API 연결", { assignees: [seojun], due: 0, labels: [label["개발"]], checklist: ["가입 폼", "이메일 확인"] });
  await addTask(site.id, site.stage["진행 중"], "제품 소개 문구 다듬기", { assignees: [me], due: 1, labels: [label["콘텐츠"]], today: true });
  await addTask(site.id, site.stage["할 일"], "도메인 연결과 HTTPS 인증서", { assignees: [seojun], due: 5, labels: [label["개발"]] });
  await addTask(site.id, site.stage["할 일"], "고객 사례 인터뷰 3건", { assignees: [yuna], due: 7, labels: [label["콘텐츠"]] });
  await addTask(site.id, site.stage["할 일"], "검색 노출용 메타 태그", { labels: [label["개발"]] });
  await addTask(site.id, site.stage["할 일"], "로고 SVG 정리", { assignees: [jimin], labels: [label["디자인"]] });
  await addTask(site.id, site.stage["할 일"], "개인정보 처리방침 갱신", { assignees: [me], due: -1, labels: [label["급함"]], today: true });
  await addTask(site.id, review, "가격 페이지 초안", { assignees: [yuna], due: 3, labels: [label["콘텐츠"]], checklist: ["요금표", "자주 묻는 질문"] });
  await addTask(site.id, review, "문의하기 폼 스팸 방지", { assignees: [seojun], labels: [label["개발"], label["급함"]] });
  await addTask(site.id, site.stage["완료"], "사이트맵 확정", { assignees: [me], done: true });
  await addTask(site.id, site.stage["완료"], "디자인 시스템 색상표", { assignees: [jimin], labels: [label["디자인"]], done: true });
  await addTask(site.id, site.stage["완료"], "기존 페이지 목록 정리", { assignees: [yuna], done: true });

  // 2) 프로젝트 목록·내 할 일을 채울 다른 프로젝트
  const office = await project("사무실 이전", "4월 둘째 주 이사", [seojun, yuna]);
  await addTask(office.id, office.stage["할 일"], "이삿짐 업체 견적 비교", { assignees: [me], due: 4 });
  await addTask(office.id, office.stage["진행 중"], "인터넷 이전 신청", { assignees: [seojun], due: 2 });
  await addTask(office.id, office.stage["할 일"], "새 사무실 좌석 배치도", { assignees: [me], due: 9 });
  const onboarding = await project("신입 온보딩", "1월 입사자 첫 2주 준비", [jimin, yuna]);
  await addTask(onboarding.id, onboarding.stage["할 일"], "노트북·계정 준비", { assignees: [me], due: 0, checklist: ["노트북", "메일 계정", "보드 초대"] });
  await addTask(onboarding.id, onboarding.stage["할 일"], "첫 주 일정표 공유", { assignees: [yuna], due: 3 });

  // 팀원이 댓글로 부르고(알림 2개), 같은 보드를 열어 둔다(머리의 "지금 함께 보는 사람").
  const jiminPage = await login(await browser.createBrowserContext(), "jimin@example.com", MEMBER_PASSWORD);
  await api(jiminPage, `/api/tasks/${mainTask}/comments`, "POST", { content: "@김하늘 B안 색상 정리해서 올렸어요. 오늘 중으로 봐 주세요!" });
  await api(jiminPage, `/api/tasks/${mainTask}/comments`, "POST", { content: "모바일 시안은 내일 오전까지 마무리할게요." });
  await jiminPage.goto(`${BASE}/projects/${site.id}`, { waitUntil: "domcontentloaded" });
  const yunaPage = await login(await browser.createBrowserContext(), "yuna@example.com", MEMBER_PASSWORD);
  await yunaPage.goto(`${BASE}/projects/${site.id}`, { waitUntil: "domcontentloaded" });

  return { admin, adminContext, site: site.id, mainTask };
}

async function shoot(page, url, file, viewport, { dark = false, wait = 2500 } = {}) {
  await page.setViewport(viewport);
  await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: dark ? "dark" : "light" }]);
  await page.goto(`${BASE}${url}`, { waitUntil: "domcontentloaded" });
  // 테마는 브라우저의 localStorage 에 남는다 — 화면마다 정하고 다시 연다.
  await page.evaluate((theme) => localStorage.setItem("theme", theme), dark ? "dark" : "light");
  await page.reload({ waitUntil: "domcontentloaded" });
  await sleep(wait); // SSE 가 늘 열려 있어 "네트워크가 조용해질 때"를 기다릴 수 없다.
  await page.screenshot({ path: path.join(OUT, file) });
  console.log(`저장: docs/screenshots/${file}`);
}

async function main() {
  if (!existsSync(path.join(ROOT, ".next", "BUILD_ID"))) throw new Error("빌드가 없습니다. 먼저 npm run build 를 실행하세요.");
  mkdirSync(OUT, { recursive: true });
  let app = null;
  let browser = null;
  try {
    await startDatabase();
    app = startApp();
    await waitForHealth();
    browser = await puppeteer.launch({ executablePath: findChrome(), headless: true, args: ["--lang=ko-KR"] });
    const { admin, adminContext, site, mainTask } = await seed(browser);

    const desktop = { width: 1440, height: 900, deviceScaleFactor: 1.5 };
    const phone = { width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
    await shoot(admin, `/projects/${site}`, "board-desktop.png", desktop);
    await shoot(admin, `/projects/${site}?task=${mainTask}`, "task-sheet-desktop.png", desktop, { wait: 3500 });
    await shoot(admin, `/projects/${site}`, "board-dark.png", desktop, { dark: true });
    const phonePage = await adminContext.newPage();
    await shoot(phonePage, `/projects/${site}`, "board-mobile.png", phone);
    await shoot(phonePage, "/me", "my-tasks-mobile.png", phone);
    await shoot(phonePage, "/projects", "projects-mobile.png", phone);
  } finally {
    await browser?.close().catch(() => {});
    app?.kill();
    try { docker("rm", "-f", CONTAINER); } catch { /* 이미 없다 */ }
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
