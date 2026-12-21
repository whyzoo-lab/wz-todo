# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

@AGENTS.md

## 이 저장소

[openPad](https://github.com/whyzoo-lab/openPad)(강의용 Trello형 보드)에서 출발해 **팀이 함께 쓰는 할 일 보드**로 개편했다.
아래는 개편한 코드의 규칙이다. 배포는 `README.md` 의 "직접 운영하기" 절을 본다.

## Overview

WZ todo — 와이주 팀의 모바일 우선 할 일 보드(PWA). 회원이 프로젝트를 만들고 다른 회원을 멤버로 초대하면, 멤버끼리 단계(칼럼) 위에서 할 일을
만들고 옮기고 댓글을 남긴다. 바뀐 일은 화면 안 알림(종·토스트)과 Web Push 로 알린다. README 는 사람용 소개·실행 방법, 이 파일은 코드 규칙이다.

## Runtime & stack

- **Next.js 16 (App Router, `output: "standalone"`, Turbopack) + React 19.** `AGENTS.md` 대로 프레임워크 코드를 쓰기 전에 `node_modules/next/dist/docs/` 를 읽는다.
  `params`·`searchParams` 는 `Promise`. middleware 는 쓰지 않는다 — 페이지가 `getSessionUser()` 로 세션을 확인해 `redirect`, API 는 `route-guards` 로 막는다.
- **DB 는 PostgreSQL 하나뿐 + 전부 async.** 개발·테스트·운영 모두 `pg` 로 `DATABASE_URL`(PostgreSQL 18)에 붙는다. SQLite 는 2026-10-27 코드에서 뺐다(사용자 요청) —
  `DATABASE_URL` 이 없거나 `postgres://` 가 아니면 드라이버가 열기를 거부하고, 운영은 기동 때 멈춘다(`runtime.ts` 의 `isPostgresUrl`). 다른 엔진으로 떨어지는 길을 다시 만들지 않는다.
  `src/lib/db.ts` 의 `get/all/run/transaction`(과 프로젝트 행 잠금 `lockProject`)만 쓴다. SQL 은 `?` 자리표시자로 쓴다(드라이버가 `$n` 으로 바꾼다).
  - `INSERT OR IGNORE` 금지 → `ON CONFLICT DO NOTHING`. 시각은 ISO 문자열, 불리언은 0/1 INTEGER, `position` 류는 INTEGER(타임스탬프 금지).
  - `transaction()` 안의 DB 호출은 반드시 `await`(떠 있는 promise 는 커밋 뒤에 풀린다). 같은 프로젝트를 동시에 건드리는 쓰기는 `lockProject()` 로 줄 세운다(Postgres 행 잠금).
  - 스키마는 `schema.ts` 한 곳(`CREATE TABLE IF NOT EXISTS` + `addColumn` 식 마이그레이션). Postgres 에서는 advisory lock 으로 동시 기동을 직렬화한다.
- 인증: `jose` HS256 JWT 를 `wztodo_session` httpOnly 쿠키(30일, `sameSite: lax`, 운영에서 `secure`)에 둔다. `getSessionUser()` 가 매번 DB 행을 다시 확인한다
  (승인 취소·비활성화가 바로 먹는다). 토큰의 `sv` 가 `users.session_version` 과 달라도 null — 비밀번호 변경(관리자·본인)·이메일 변경·승인 이외로 바꾸기가 버전을 올려
  그 회원의 다른 기기를 로그아웃시킨다(본인이 바꾼 경우 지금 기기는 `setUserSession` 으로 다시 발급, `sv` 없는 옛 토큰은 0 으로 본다). 비밀번호는 `bcryptjs`(`password.ts`). `zod` 로 입력 검증, `lucide-react` 아이콘, Tailwind v4 + 손으로 쓴 `globals.css`.
- 날짜(마감·"오늘")는 **Asia/Seoul** 기준 `YYYY-MM-DD` 문자열(`dates.ts`). 컨테이너 TZ 에 기대지 않는다.
- 화면 문구·API 오류(`apiError`)·주석은 한국어.

## Commands

```bash
npm run db       # 로컬 개발 DB(compose 의 postgres:18, 127.0.0.1:55460). .env.local 의 DATABASE_URL 이 이것을 가리킨다
npm run dev      # next dev (Turbopack)
npm run build    # next build (standalone)
npm run lint     # eslint
npm run db:test  # 테스트용 PostgreSQL(docker wztodo-pg, 127.0.0.1:55450) 띄우기
npm test         # vitest run — 테스트용 PostgreSQL 로 돈다(꺼져 있으면 tests/global-setup.ts 가 한 줄로 알리고 멈춘다)
npm run icons    # 고른 로고(scripts/logo-lib.mjs 의 CHOSEN)로 앱 아이콘 다시 만들기
npm run logo-sheet   # 로고 후보 점검 시트(design/logo/check-sheet.png)
npm run screenshots  # README 스크린샷 6장 다시 찍기(먼저 npm run build. 임시 DB 컨테이너 + 가상 팀 데이터, docs/screenshots/)
docker compose up -d --build   # 로컬: 앱(127.0.0.1:7410) + postgres:18(127.0.0.1:55460)
```

테스트 DB 주소는 `tests/test-db.ts` 한 곳에 있다. `DATABASE_URL` 을 따로 주지 않으면 그 주소를 쓰고, 허용하는 곳은 `127.0.0.1:55450` 하나뿐이다(테스트는 모든 행을 지운다).

- 커밋 전에 `npm test` → `npm run lint` → `npm run build` 를 모두 돌린다. 테스트 도우미는 `tests/helpers/db.ts`(`resetDb`·`makeUser`·`makeProject` 등).
- vitest 제한 시간은 테스트·훅 모두 30초(`vitest.config.mts`), 비밀번호 해시 비용은 테스트에서만 4(`password.ts`). 둘 다 PC 가 바쁠 때 시간 초과가 연쇄 FK 오류로 번지는 것을 막으려는 것이다.
- 테스트가 import 하는 `src/lib/*` 모듈은 `next/headers` 를 쓰면 안 된다. 쓰는 곳은 `session.ts`·`route-guards.ts` 뿐이다.

## Environment variables

`.env.example` 에 앱이 읽는 변수가 전부 한 줄 설명과 함께 있다. 필수는 `SESSION_SECRET`(32자 이상. `.env.example` 에는 일부러 비워 두었다 — 운영에서 비었거나 짧으면 기동 때 종료 코드 1 로 끝난다, `instrumentation-node.ts`).
`ADMIN_EMAIL`·`ADMIN_PASSWORD` 는 **활성** 관리자가 하나도 없을 때만 관리자를 만들거나 그 이메일 계정을 관리자·활성·새 비밀번호로 되살린다(`schema.ts` 의 `seedAdmin`, 옛 세션은 끝남). `DATABASE_URL` 은 운영에서 끝에 `?sslmode=disable`.
`VAPID_PUBLIC_KEY`·`VAPID_PRIVATE_KEY`·`VAPID_SUBJECT` 가 모두 있어야 푸시가 켜진다(없으면 푸시만 꺼진다). 비밀값은 저장소·로그·화면에 남기지 않는다.
초대 메일: `APP_ORIGIN`(초대 링크 주소. 운영에서 없으면 이메일 초대를 거절, 개발에서는 요청 주소), `MAIL_FROM`·`SMTP_HOST`·`SMTP_PORT`(+`SMTP_USER`/`SMTP_PASS` 함께)가 있어야 보낸다.
587 은 STARTTLS 필수, 127.0.0.1 로 붙을 때는 `SMTP_TLS_SERVERNAME` 으로 인증서 이름을 확인한다(검증을 끄지 않는다). 개발 전용 `MAIL_TRANSPORT=log` 는 보내지 않고 서버 로그에 찍는다(운영에서는 무시).

## Architecture

### 모듈 지도 (`src/lib/`)

| 모듈 | 하는 일 |
|---|---|
| `db`·`driver`·`schema` | DB 파사드·`lockProject`(stages 가 다시 내보낸다) · PostgreSQL 드라이버(`?`→`$n`, 트랜잭션은 AsyncLocalStorage 로 한 연결, Pool `error` 는 코드·문구만 로그 — 끊긴 유휴 연결이 프로세스를 죽이지 않게) · 스키마와 마이그레이션(advisory lock), 첫 관리자 시드 |
| `users`·`password`·`session`·`session-token` | 회원 가입·로그인·승인 상태, 관리자 회원 관리(`getUserDetail`·`adminUpdateUser`·`adminSetPassword`·`describeAdminChange` 감사 로그 한 줄), **입력 규칙의 유일한 곳**(이름 60자·이메일 200자·비밀번호 8자~UTF-8 72바이트, zod `nameSchema`·`emailSchema`·`newPasswordSchema` — 한국어 문구) · bcrypt 비동기 해시 · JWT 세션 쿠키(`next/headers`) · 토큰 만들기·읽기(세션 버전 비교, 테스트용으로 순수) |
| `invitations`·`mailer`·`invite-mail` | 이메일 초대(초대장·토큰·수락·초대 가입·목록·취소, `resolveAppOrigin`) · nodemailer 전송(설정 없거나 실패·15초 초과면 false, 테스트는 `setMailTransport`) · 한국어 초대 메일 본문 |
| `permissions` | **권한 판정의 유일한 곳**(아래 표). `getProjectAccess` → `ProjectAccess` |
| `route-guards`·`same-origin` | API 라우트용 `requireUser/Admin/Project/Task/…`. 없는 것과 접근 불가는 같은 404, 제어 문자가 있거나 200자를 넘는 URL id 도 DB 에 묻기 전에 404 · 다른 사이트에서 온 요청 판정(순수 함수, 아래 API 규칙) |
| `projects`·`stages`·`favorites` | 프로젝트·멤버·단계 CRUD, 단계 삭제 규칙 · 프로젝트 즐겨찾기(`project_favorites`, 회원마다, 켜고 끄기 멱등 — `listProjects` 가 별표한 것을 먼저, 보드 payload `viewer.isFavorite`) |
| `tasks` | 할 일 생성·수정·이동·완료·체크리스트·첨부·삭제(휴지통)·복구·프로젝트 간 이동·30일 정리 |
| `task-revisions` | 수정 이력 기록(5분 규칙)·조회·되돌리기 |
| `labels`·`label-colors` | 프로젝트 라벨(이름 0~30자 + 색 10가지, 프로젝트당 50개) 만들기·고치기·지우기, 할 일에 붙이기(`setTaskLabels` — 수정 이력·"update" 알림), 프로젝트 간 이동 때 이름(이름 없으면 색)으로 맞춰 옮기기, 스냅숏 담기·되돌리기 · 색 키↔라이트/다크 색(이름 글자 대비 4.5:1 테스트) |
| `discussion` | 할 일 댓글, 프로젝트 대화 메시지 |
| `project-data` | 화면용 `ProjectPayload`, 활동 기록(audit, 최근 500개, 화면은 `listActivity` — 쪽마다 50줄), 자동·수동 스냅숏(복원), 접속 표시 |
| `notify`·`push`·`due-reminders`·`mentions` | 알림 계산·묶기·저장·문구·오래된 알림 정리 / Web Push 구독 저장·전송(만료 구독 삭제) / 평일 마감 묶음 알림(슬롯 판정·문구·발송) / 댓글 `@이름` 판독(저장하지 않고 글에서 읽는다, 서버·화면 공용 순수 함수) |
| `events`·`sse`·`presence` | 프로세스 내 pub/sub(프로젝트 채널 `p:`, 접속 표시 `v:`, 회원 채널 `u:`) / SSE 스트림(채널당 200·전체 1000개·회원당 20개 상한 — 회원 상한을 넘으면 그 회원의 가장 오래된 스트림을 `retry` 60초 + `data: evicted` 와 함께 닫는다, 채널·전체 상한에 걸려 거절될 때는 닫지 않는다) / 지금 보드를 열어 둔 사람(프로젝트 SSE 가 열린 동안, 탭 수를 세어 마지막 탭이 닫히면 빠짐 — 메모리에만) |
| `my-tasks`·`my-day`·`my-task-groups`·`dates`·`korean` | 내 할 일 목록(`TASK_OWNERS_SQL`: 마감을 챙길 사람 = 승인된 담당자, 없으면 마감이 있는 일의 작성자 — 마감 알림과 같은 기준) · 오늘에 담기(`my_day_tasks`, 회원마다) · 내 할 일 묶음 나누기(화면용) · 서울 날짜 계산 · 조사(을/를) |
| `board-view`·`inline-edit`·`project-sync`·`task-draft`·`client-api`·`invite-view`·`board-pan`·`scrollbar-activity`·`board-shortcuts`·`project-list` | 브라우저 쪽 순수 로직: 필터·미완료/완료 나누기·낙관적 이동·본문 있음(`hasBody`) · 그 자리 편집 규칙(Enter/Esc/IME/빈 값) · 불러오기 순서 게이트·재접속 지연 · 할 일 시트 초안(바뀐 칸·칸별 서버값 따라가기·저장 계획·저장 막는 문제) · fetch 도우미(`apiFetch`·`sendJson`: 기본 20초 시간 제한, 오래 걸리는 요청만 `timeoutMs` 로 늘린다 · `failureMessage`: catch 의 한국어 문구 · `uid()`: 보안 컨텍스트가 아니어도 쓰는 임시 id · `nextPathAfterLogin`: 로그인 뒤 돌아갈 내부 경로) · 이메일 초대 화면 문구 · 데스크톱 배경 끌어 이동 판정·관성(`useDragToPan`) · 얇은 스크롤바 진하게 할 상자 판정(`useScrollbarActivity`) · 데스크톱 단축키 판정·도움말 목록(`useBoardShortcuts`) · 프로젝트 목록 즐겨찾기 묶음 |
| `login-redirect`·`task-ops` | 로그인 화면으로 보내기(서버 페이지는 `redirect(loginPath('<자기 경로>'))`, 브라우저는 401 에 `redirectToLogin` — 로그인·초대 화면은 제외) · 완료 체크·오늘에 담기의 낙관적 반영(완료한 사람 이름은 `boardActor`) |
| `storage`·`upload-limits`·`http`·`runtime`·`markdown*`·`backgrounds` | 첨부 저장(로컬 폴더, 선택적 Supabase — 내려받기는 디스크에서 흘려 보낸다) · 첨부 한도·문구(클라이언트에서도 import 해도 된다) · `apiError`/rate limit(`reserveRateLimitHit`·`releaseRateLimitHit`·`clearRateLimit` 포함)/`resultResponse` · 서버리스 여부 · 마크다운 · 배경 18종 |
| `client-errors` | 화면 렌더 오류 보고 만들기·보내기(`POST /api/client-errors` → 서버 로그 `[client-error]` 한 줄 JSON, 회원만·분당 10번, 초대 토큰은 `%2Finvite%2F` 꼴까지 `/invite/[redacted]` 로 가린다) · 보드 저절로 다시 그리기 판단(30초에 3번까지) |

도메인 함수는 `TaskResult<T>`(`{ ok: true, value } | { ok: false, status, error }`)를 돌려주고 라우트가 `resultResponse` 로 옮긴다.
변경이 **커밋된 뒤에** `recordAction`(audit + 자동 스냅숏 + 프로젝트 채널 알림)을 부른다 — 기록 실패가 이미 커밋된 요청을 실패시키지 않는다.

### 권한

- **프로젝트에 들어갈 수 있는 사람**: 그 프로젝트의 멤버(`owner`|`member`)와 사이트 관리자(`users.role = admin`). 둘 다 아니면 존재를 숨기려고 **404**.
  관리자는 멤버가 아니어도 모든 내용을 보고 관리하지만 알림은 멤버일 때만 받고, 담당자로 지정될 수도 없다.
- 회원은 가입 시 `pending` → 관리자가 승인해야 `active`. `disabled` 는 로그인 불가.
  **예외: 초대 링크로 가입**하면(초대받은 그 이메일로만, 대소문자 무시) 승인 없이 바로 `active` + 그 프로젝트 멤버다. 이미 있는 계정은 만들지도 바꾸지도 않는다(비활성 계정을 되살리지 않는다).
  그때 사이트 관리자 모두에게 알린다(아래 알림 절).

### 이메일 초대 (`invitations.ts`, `mailer.ts`)

- 관리자(소유자·사이트 관리자)가 프로젝트 정보의 검색칸에 이메일을 쓰고 "초대" → `POST /api/projects/[id]/invitations`(한 사람 시간당 30번).
  그 이메일의 **승인된(active)** 계정이 있으면 곧바로 멤버 + 초대 알림 + 안내 메일(프로젝트 링크). 그 밖(계정 없음·승인 대기·비활성)은 `project_invitations` 에 초대장(7일)을 만들고 `/invite/<토큰>` 링크 메일
  (승인 대기·비활성 계정에 멤버십을 직접 묶지 않는다).
  같은 프로젝트·이메일의 받지 않은 초대가 있으면 그 행의 토큰을 새로 만들고 만료를 늘린다(예전 링크는 무효). 이미 멤버면 409.
- **토큰**: 32바이트 난수 base64url, DB 에는 sha256 만. 한 번 쓰면 끝(`accepted_at`), 취소하면 행을 지운다. 토큰·SMTP 비밀번호는 로그에 남기지 않는다(로그 전송기도 앞 8자만).
- **메일 상한**: 초대 요청의 시간당 rate limit 과 따로, 24시간 기준 사이트 전체 `INVITE_MAIL_DAILY_LIMIT`(기본 200)·초대한 사람별 `INVITE_MAIL_PER_INVITER_DAILY_LIMIT`(기본 50)·받는 주소별 3통(`invitation_mail_log`, `inviter_id` 열). 보내기 전에 한 칸을 잡고, **보내지 못하면 그 칸을 돌려준다**(실제로 보낸 메일만 센다 — 2026-10-29 사용자 요청).
  넘으면 메일 없이 초대만 만들고 응답 `skipped` → 화면은 까닭과 함께 "링크 복사". 회원 검색 결과의 "초대"도 같은 이메일 초대 API 를 쓴다(회원에게도 안내 메일).
- 이미 있는 계정이 **가입 승인 대기**면 멤버로 넣지 않고 초대장을 만들며, 응답 `pendingApproval` 로 "승인한 뒤 링크로 참여할 수 있어요"라고 알린다(비활성은 일반 초대와 같게 — 상태를 드러내지 않는다). 초대 링크 화면은 그 이메일 계정(`account`: none/exists/pending/unavailable —
  공개 경로라 비활성 여부는 밝히지 않는다)에 따라 가입 폼 / 로그인 / 승인 대기 안내 / "가입할 수 없어요" 안내로 갈린다. 승인 대기·쓸 수 없는 계정에는
  **링크로 아무것도 바꾸지 않는다**(대기 계정은 이메일 확인 없이 만들어져 남이 먼저 신청한 것일 수 있다 — 승인 뒤 로그인해 링크를 다시 열거나 다시 초대).
- 로그인 뒤 돌아갈 곳·알림 링크는 `client-api` 의 `internalPath` 한 곳에서 거른다: 공백·제어 문자(브라우저는 탭·줄바꿈을 지운다)·역슬래시·`%5C` 를 막고 URL 로 풀어
  출처가 같고 **정리된 경로가 `//`·`/\` 로 시작하지 않을 때만**(`/..//evil.com` 같은 점 경로) 정리된 경로를 돌려준다.
- **메일은 커밋 뒤** 라우트가 보낸다(최대 15초). 설정이 없거나 실패해도 초대는 남고 응답은 `sent: false`. 메일 상한 기록이 DB 오류로 실패해도 500 이 아니라 `sent: false` 다.
  **가입 토큰이 든 링크는 사이트 관리자가 보낸 초대가 메일을 못 보냈을 때만** 응답에 싣는다(`invitationResponse`) → 화면은 "링크 복사". 사이트 관리자가 아닌 소유자는 `link: null` 을 받고
  화면은 "사이트 관리자에게 초대 링크를 요청해 주세요" — 승인된 회원은 누구나 프로젝트를 만들어 소유자가 되므로, 소유자에게 링크를 주면 남의 이메일로 확인 없이 활성 계정을 만들 수 있다(2026-11-14 점검).
  `member-added` 의 프로젝트 링크는 비밀이 아니라 그대로 준다. 링크는 화면에 글자로 보이지 않는다.
  다시 보내기는 토큰을 바꾸므로, 사이트 관리자가 아닌 사람의 다시 보내기가 메일을 못 보내면 `settleInvitationMail` 이 옛 토큰으로 되돌린다(받는 사람이 가진 링크가 살아 있게).
- 초대장은 **초대한 사람의 권한을 빌린다**: 초대한 사람이 비활성이 되거나 그 프로젝트의 소유자·사이트 관리자가 아니게 되면 링크는 없는 토큰처럼 404 다(`findByToken`, 잠근 뒤 `lockedRow` 에서 한 번 더).
  다시 보내면 새 초대한 사람으로 살아난다. 받지 않은 초대 목록은 이런 초대에 "링크 무효 — 다시 보내 주세요"(`inviterRevoked`)를 붙인다.
- 회원 검색(`GET /api/users?q=`)은 사이트 관리자가 아니면 앞뒤 공백을 뺀 2자 이상만 찾고(아니면 빈 목록), 검색어는 100자까지, 결과는 10명까지(`userSearchQuery`·`USER_SEARCH_LIMIT`).
- 공개 경로 `/invite/[token]`(페이지)와 `GET/POST /api/invite/[token]` 는 IP 별 rate limit. 토큰이 맞을 때만 프로젝트 이름·이메일을 보여 준다.
  POST 는 로그인 상태면 수락(이메일이 같아야), 아니면 `{ name, password }` 로 초대 가입 + 세션. 성공하면 그 프로젝트로 간다.
  "이미 계정이 있어요"는 `/login?next=/invite/<토큰>` — 로그인 화면은 `next`(앱 안 경로만)로 돌아간다. 로그인 안 한 채 프로젝트 주소를 열어도 `next` 로 돌아온다.

| 동작 | 누가 |
|---|---|
| 할 일 등록·수정(제목·본문·링크·첨부·담당·마감·체크리스트·라벨)·완료·단계 이동·댓글, 단계 추가·수정·순서 변경, 라벨 만들기·고치기·지우기, 프로젝트 대화 | 멤버 (+ 관리자) |
| 할 일 삭제 · 댓글 삭제 | 작성자, 프로젝트 소유자, 관리자 |
| 활동 기록 보기(제목은 이 프로젝트의 지워지지 않은 할 일만, 내용은 싣지 않는다) | 프로젝트에 들어갈 수 있는 사람 모두 |
| 오늘에 담기(나만 보인다, 활동 기록·알림 없음) | 멤버 (멤버가 아닌 관리자는 403) |
| 수정 이력 보기 · 이력으로 되돌리기 | **작성자, 관리자** (소유자라도 작성자가 아니면 못 본다). 삭제 표시된 할 일은 되돌리기·오늘에 담기가 누구에게나 404, 이력 보기는 사이트 관리자만(휴지통의 "이력") |
| 삭제된 할 일 보기·복구 | 관리자만 |
| 멤버 초대(회원 추가·이메일 초대·초대 목록·취소)·제외, 프로젝트 이름·배경, 프로젝트 삭제, 스냅숏 복원 | 소유자, 관리자 |
| 할 일을 다른 프로젝트로 이동 | 양쪽 프로젝트에 접근할 수 있는 사람(대상 프로젝트의 멤버가 아닌 담당자는 빠진다) |
| 회원 승인·역할·비활성화, 회원 상세(이름·이메일·역할·상태 바꾸기, 비밀번호 정하기) | 관리자 (`/admin/users`, `GET/PATCH /api/users/[id]`, `PUT /api/users/[id]/password`). 자기 역할·상태는 못 바꾸고, 마지막 활성 관리자를 내리거나 끌 수 없다(409), 자기 비밀번호는 내 정보에서 |

### 수정 이력 (`task-revisions.ts`)

편집기가 입력하는 대로 저장하므로 저장마다 이력을 남기면 글자 단위가 된다. 그래서 **같은 사람이 5분 안에 이어서 고친 것은 이력 하나**다(`REVISION_WINDOW_MS`).

- 이력에는 **고치기 직전 상태**를 남긴다. 편집 트랜잭션 안에서 아무것도 쓰기 전에 `recordRevisionIfNeeded` 를 부른다(같은 트랜잭션이라 이력과 편집이 함께 커밋된다).
- **이력의 `editor` = 그 내용(버전)을 마지막으로 쓴 사람**, `createdAt` = 그 내용이 마지막으로 고쳐진 시각이다. 즉 "이 편집을 한 사람"이 아니라 "이 편집 직전의 `last_editor_id`/`last_edited_at`"이다.
  다른 사람이 고치기 시작하면, 또는 5분이 지났으면 새 이력이 생기고, 어느 쪽이든 할 일의 `last_editor_id`/`last_edited_at` 은 갱신된다.
- 이동·완료·댓글은 이력을 만들지 않는다. 되돌리기(`restoreTaskRevision`)는 창과 상관없이 직전 상태를 이력에 남긴다(되돌리기도 되돌릴 수 있다).
- 삭제는 행을 지우지 않고 `deleted_at` 만 표시한다. 30일 뒤 `purgeDeletedTasks` 가 이력과 함께 지운다(`instrumentation-node.ts` 가 기동 때 한 번, 이후 6시간마다 호출).
- 프로젝트 전체 스냅숏(`project_snapshots`)은 별개다: 마지막 자동 스냅숏 뒤 10분이 지나면 하나 만들고(프로젝트당 자동 40개까지), 소유자·관리자가 복원한다.

### 알림 · 푸시 (`notify.ts`, `push.ts`)

- 받는 사람은 **행동한 본인을 뺀 그 프로젝트의 멤버**(멤버가 아닌 관리자는 제외). `notify*` 는 행만 쓰고 `NotifyResult`(`touched` 화면 알림 / `push` 폰 푸시)를 돌려주며,
  실제 전달(`deliver`: 회원 채널 SSE + `sendPush`)은 **트랜잭션이 끝난 뒤** `notifyAfterCommit` 에서 한다. 전달 실패는 던지지 않는다.
- **묶기**: 할 일 알림은 (받는 사람, 행동한 사람, 할 일) 로 **5분 창**에 묶는다. 안 읽었고 5분 안에 갱신된 같은 묶음 알림이 있으면 새로 만들지 않고 문구·시각만 갱신한다
  ("○○님이 '△△'을 수정하고 완료했어요", 푸시 없음). 담당 지정·메시지·초대는 묶지 않는다.
- **폰 푸시 대상**: 할 일 등록·수정·이동·완료·삭제와 댓글은 그 할 일의 작성자·담당자만(새로 만든 알림일 때 한 번). 담당 지정은 지정된 사람, 메시지는 멤버 전원
  (같은 프로젝트에서 한 사람에게 **30초에 한 번**, `MESSAGE_PUSH_THROTTLE_MS`), 초대는 초대받은 사람. 같은 단계 안 순서 변경은 알림을 만들지 않는다.
- **멘션**: 댓글의 `@이름`(`findMentions` — `@` 앞은 글 시작이나 공백, 긴 이름 먼저, 뒤에 글자가 붙어도 된다, 동명이인은 둘 다)으로 불린 멤버에게는 댓글 알림 대신 kind `mention` 하나가 가고 언제나 푸시한다. 프로젝트 대화에는 멘션이 없다(메시지는 이미 전원 푸시).
- **마감 알림**(`due-reminders.ts`, kind `due`, 프로젝트를 묶어 `project_id` NULL, 링크 `/me`): 평일 09:00 오늘 마감 + 지난 지 7일 이내, 18:00 다음 근무일 마감(금요일은 토·일·월), 사람마다 한 통. 받는 사람은 `TASK_OWNERS_SQL` 기준이고 멤버·승인·`users.due_reminders`(내 정보 스위치)를 본다. `instrumentation-node.ts` 가 5분마다 부른다.
  슬롯은 한 번만 돈다: 끝나면 `scheduled_runs` 에 키를 남겨, 슬롯이 끝난 뒤 대상이 된 일은 다음 슬롯까지 기다린다. 서버가 꺼져 있었으면 시작 시각부터 3시간 안에서만 뒤늦게 돈다(밤중 푸시 방지). 도중에 죽으면 다시 돌고, 이미 받은 사람은 `notifications_due_once_idx`(group_key 부분 유일 인덱스)가 막는다.
- **예외(사이트 관리자)**: 초대 링크로 새 계정이 만들어지면(승인 없이 활성) 승인된 사이트 관리자 **모두**(초대한 사람이 관리자여도)에게 알림 + 푸시
  (`notifyInviteSignup`, kind `signup`, "초대로 새 회원이 가입했어요", 링크 `/admin/users`). 멤버가 아니어도 받는다.
- 알림 `link` 는 **앱 내부 경로만**(`/` 로 시작, `//`·`/\` 거부 — `isInternalLink`). 삭제된 할 일의 알림은 프로젝트로 연결한다.
- 푸시: VAPID 키 셋이 모두 있어야 켜진다. 구독 endpoint 는 허용 목록(`fcm.googleapis.com`, `*.push.services.mozilla.com`, `*.notify.windows.com`, `*.push.apple.com`)만 받는다(SSRF 방지).
  400/404/410 이면 구독을 지운다. 401/403 은 같은 전송에서 한 곳이라도 2xx 를 받았을 때만 지운다(모두 401/403 이면 VAPID 설정 문제로 보고 로그만).
  회원당 구독 10개(가장 오래 쓰지 않은 것부터 지운다), 구독 저장(`POST /api/push`)은 회원당 시간당 10번, 전송은 10개씩 동시에.
  담당 지정 푸시는 (받는 사람, 지정한 사람, 할 일)마다 5분에 한 번(알림 행은 그대로 만든다).
  오래된 알림: 읽은 지 90일, 만든 지 180일이 지난 알림을 `purgeOldNotifications` 가 지운다(`instrumentation-node.ts` 의 6시간 정리).
  로그아웃하면 이 기기 구독을 해제하고, 다른 회원이 로그인하면 `resyncPushSubscription` 이 구독 주인을 맞춘다.
- **서비스 워커(`public/sw.js`)는 `push`·`notificationclick` 만 처리한다. fetch 핸들러·캐시를 두지 않는다**(Next 청크를 캐시하면 배포 뒤 ChunkLoadError 로 화면이 깨진다).
  `/sw.js` 는 `Cache-Control: no-cache`(`next.config.ts`). 아이폰은 홈 화면에 추가한 앱에서만 푸시를 받는다(`InstallHint`).

### API 규칙 (`src/app/api/**/route.ts`)

- 오류는 `apiError(message, status, code)`(한국어 문구). 권한 확인은 `route-guards` 로, 결과 변환은 `resultResponse` 로.
- **다른 사이트에서 온 요청**: `requireUser`(모든 관문)와 관문이 없는 로그인·가입·로그아웃·초대 수락 POST 가 `rejectCrossSite` 로 막는다 — `Sec-Fetch-Site` 가 `cross-site`·`same-site` 이거나,
  `Origin` 의 호스트가 요청 Host(또는 `APP_ORIGIN`)와 다르면(`null` 포함) 403 `CROSS_SITE`. 두 헤더가 다 없으면 통과(curl·옛 브라우저). 판정은 `same-origin.ts` 의 순수 함수다.
- rate limit: 가입·비밀번호 변경은 `rateLimitedShared`(서버리스면 DB), 할 일·댓글·메시지 작성은 프로세스 내 `rateLimited`.
  **로그인**은 IP 별 10분 30번(성공·실패 모두) + **틀린 비밀번호만** 세는 계정 한도 — (이메일, IP) 10번·이메일 50번/10분. 비밀번호를 확인하기 전에 자리를 잡고(`reserveRateLimitHit`)
  틀린 게 아니면 돌려준다(동시에 보낸 요청이 한꺼번에 통과하지 않게). 성공하면 그 (이메일, IP) 기록을 비운다 — 이메일만 아는 사람이 틀린 값을 보내 주인을 잠가 두지 못한다.
- 첨부 업로드: `Content-Length` 가 한도(50MB + 1MB)를 넘으면 본문을 읽기 전에 413 → 프로젝트 첨부 합계 5GB(`PROJECT_STORAGE_LIMIT_BYTES`, 휴지통의 첨부도 센다, 갈아 끼우면 지금 파일은 뺀다) →
  회원별 `upload:<id>` 10분 20번(할 일 만들기는 파일이 있을 때만, 첨부 교체와 같이 센다. 용량이 차서 거절된 것은 세지 않는다). 다른 프로젝트로 옮길 때 받는 쪽이 5GB 를 넘으면 409.
  할 일 수정·완료·첨부 교체·체크리스트는 먼저 `lockProject` 를 잡는다. 30일 정리는 할 일 하나씩 지우고, 실패한 것은 첨부와 함께 다음 정리로 남긴다.
- 외부 링크는 `safeHttpUrl`(http/https 만). 첨부는 `/api/files/[id]` 로 내려보내며(로그인부터 보고, 디스크에서 흘려 보낸다) 허용 목록 content-type 만 inline, 나머지는 attachment, `nosniff` + `sandbox` CSP. 파일은 `storage.ts` 를 통해서만 만진다.
- 실시간: 프로젝트 화면은 `/api/projects/[id]/events`(SSE "update" → 다시 불러오기, "presence" → 지금 함께 보는 사람 목록), 알림은 `/api/me/events`. SSE 가 없거나 끊기면 클라이언트가 30초마다 불러온다.
  프로젝트 스트림은 update/presence 를 보내기 직전에 `getProjectAccess` 로 권한을 다시 확인하고, 멤버에서 빠졌거나 프로젝트가 지워졌으면 닫는다(접속 표시에서도 빠진다).
  사이트 관리자 여부는 열 때 값이고, 강등·비활성은 `revokeUserStreams` 가 닫는다. 알림 스트림은 `data: evicted` 를 받으면 60초 뒤에 다시 붙는다.
  `runtime.ts` 가 서버리스에서 SSE 와 정기 정리를 끈다.
- 화면 fetch 는 SSE·업로드를 빼고 `apiFetch`·`sendJson` 을 쓴다(시간 제한). 로그인한 화면이 401 을 받으면 `/login?next=<지금 화면>` 으로 간다(로그아웃하는 동안 도착한 401 은 `holdLoginRedirect` 로 무시).

### UI 구조

- 페이지: `/login`(`?next=`) · `/invite/[token]`(초대 링크, 로그인 없이) · `/projects`(첫 화면 — `/` 와 홈 화면 앱 `start_url` 이 여기로, 처음 가입한 사람이 빈 "내 할 일"에 떨어지지 않게: 사용자 요청 2026-10-29) · `/me`(내 할 일 — 내가 챙길 일과 오늘 묶음) · `/projects/[id]`(`?task=<id>` 면 그 할 일을 연다) · `/notifications` · `/settings`(내 정보·푸시 켜기) · `/admin/users`.
  로그인한 화면은 모두 `AppShell`(머리 52px + 폰은 아래 탭 4개(프로젝트 · 내 할 일 · 알림 · 내 정보 순), 데스크톱은 위 가로 메뉴; 회원 관리는 관리자만). 머리 가운데 빈자리는 `HeaderSlot` 으로 화면이 채운다 —
  보드는 거기에 지금 함께 보는 다른 사람(`PresenceAvatars`, 초록 점 + 동그라미)을 띄운다.
- 보드 머리는 **한 줄**(사용자 요청: 고정 영역이 화면을 많이 차지하지 않게): 뒤로 · 제목(설명은 작은 둘째 줄) · 검색·마감·라벨(`BoardFilters`, 데스크톱은 줄 안 36px 칸, 라벨 칩은 옆으로 넘김. 마감 칸은 이름표 없이 값이 뜻을 말한다 — "마감일 모두"·"오늘 마감", 거르는 중이면 테두리가 진하다) · 단축키 · 별 · 메시지 · 멤버.
  폰은 검색·필터를 `BoardFilterToggle` 단추로 펼쳐 아래 줄에 보이고, 제목 자리를 위해 별은 숨긴다(즐겨찾기는 프로젝트 목록에서). 줄 수를 다시 늘리지 않는다.
  예외: 멤버가 둘 이상인 프로젝트는 그 아래에 담당자 탭 한 줄이 있다(`MemberTabs`, 사용자 요청 2026-10-30): 전체 보기 · 나 · 다른 멤버 · 담당자 없음, 폰은 옆으로 넘긴다. 예전 담당 드롭다운을 대신한다.
  사람 탭을 고른 채 추가한 할 일은 그 사람이 담당이 된다(`assigneesForNewTask` — 안 그러면 저장하자마자 거르기에 걸려 사라져 보인다). 체크항목에는 담당자가 없다(사용자 결정 2026-10-30: 할 일 담당자로만 거른다).
- 보드: `ProjectBoard`(데이터는 `useProjectData`: GET + SSE, 낙관적 반영 `mutate`, 접속 표시 `viewers`) → 폰 `StagePager`(단계 하나가 한 화면, scroll-snap + 탭) / 데스크톱 `StageColumn`(`grid_col` 별 세로 묶음).
  화면 문구로는 단계 = "카드", 그 안의 줄 = "할 일". **할 일 추가와 카드 추가를 헷갈리지 않게 떼어 둔다**(사용자 요청 2026-10-29: 처음 쓰는 사람이 목록 아래 "Add a todo Card"를 할 일 추가로 알았다):
  할 일 추가는 폰·데스크톱 모두 카드 목록 바로 아래 "+ 할 일 추가"(`QuickAdd`, 진한 글자), 카드 추가는 폰은 탭 줄 끝의 점선 "+ 카드" 탭, 데스크톱은 맨 오른쪽 빈 열의 "카드 추가"와
  카드가 있는 열 맨 아래의 "카드 추가"(그 열에 마우스를 올리거나 초점이 갈 때만 보임). 빈 카드에는 안내 상자 없이 "할 일 추가"만 보인다. 폰의 둥근 + 단추(FAB)는 없앴다 — 다시 만들지 않는다.
  **완료는 체크로만 한다** — 어느 카드로 옮기거나 만들어도(이름이 "완료"여도) 완료 상태는 바뀌지 않는다(사용자 결정 2026-10-28: 최종 검수자가 확인하고 체크한다).
  체크항목(하위 체크박스)이 할 일 체크를 따라 바꾼다(사용자 요청 2026-10-29): 마지막 남은 항목을 체크하면 할 일도 완료, 완료된 할 일의 항목을 하나라도 풀면 미완료
  (`updateChecklistItem` 의 `completion` → 알림 "수정하고 완료했어요", 화면은 `toggleChecklistItem`). 할 일을 손으로 체크할 때 항목은 건드리지 않는다.
  목록에서 체크해 완료한 줄은 바로 "완료된 항목"으로 빠지지 않고 **그 줄 밖을 누르거나 초점이 나갈 때** 빠진다(`useSettlingTasks` — 잘못 눌렀으면 그 자리에서 바로 푼다, 서버 값은 바로 바뀐다).
  예전 "완료 카드" 설정(`stages.is_done` 열)은 DB·스냅숏에만 남아 있고 아무 데서도 읽지 않는다 — 다시 동작을 붙이지 않는다.
  `TaskCard` 는 얇은 한 줄(체크 · 제목 · 칩 · `>`): 제목·카드 이름은 `InlineText` 로 그 자리 편집, 상세(시트)는 `>` 로만 연다. 완료된 할 일은 목록에서 빠져
  카드 아래 `CompletedTasks`("완료된 항목 (n)", 펼침은 카드별 localStorage)로 모인다. 끌기는 `@dnd-kit`(`useBoardDnd`; 데스크톱은 6px 움직여야, 폰은 길게 눌러 끌기 + 시트의 "단계 이동" 병행 —
  그냥 누르면 편집이고 끌기 직후의 click 은 @dnd-kit 이 삼킨다). 데스크톱(마우스)은 열 영역의 빈 배경을 끌면 보드가 가로·세로로 움직인다(`useDragToPan` — 카드·할 일 줄·단추·입력칸 위에서는 시작하지 않고, pointerdown 을 막지 않는다). `QuickAdd`(카드 목록 바로 아래, 누르면 그 자리 입력칸; 바깥을 누르면 닫히고 쓰던 글은 카드별 초안으로 남는다, 성공은 토스트). 토스트는 화면 아래.
- 단축키(데스크톱 = 마우스 + 768px 이상만, `useBoardShortcuts`·`board-shortcuts`): `n` 빠른 추가(마우스 아래 카드, 없으면 첫 카드) · `/` 제목 검색 · `?` 도움말(`ShortcutHelp`, 보드 머리의 "단축키 ?" 단추) · `Esc` 대화 패널 닫기,
  마우스 아래 할 일에 `e` 제목 고치기 · `c` 완료 · `Space` 나를 담당(시트와 같은 PATCH `assigneeIds`, 멤버만) · `t` 오늘에 담기·빼기(멤버만) · `d` 상세+마감 칸 · `Enter` 상세. 입력 중·IME 조합·Ctrl/Meta/Alt·창(`aria-modal`)이 떠 있을 때·끄는 중엔 무시하고,
  "마우스 아래"는 마지막 마우스 위치의 `elementFromPoint` 로 그때 찾는다(Tab 을 누르면 잊는다 — 키보드로 다니면 Space·Enter 는 초점 있는 단추 몫). 처리한 키는 capture 에서 막고, 누르고 있어 반복되는 keydown 과 그 키의 keyup 도 삼킨다(한 번 누름 = 한 번). 찾는 자리는 클래스가 아니라 `data-shortcut`(`add-task`·`add-task-input`·`title`·`search`).
- 즐겨찾기: 프로젝트 목록 카드 오른쪽 위·보드 머리의 별(`FavoriteButton`, `PUT/DELETE /api/projects/[id]/favorite`, 낙관적 반영·실패하면 되돌림). 목록은 별표한 것이 위 "즐겨찾기" 묶음.
  할 일 줄의 칩에는 본문이 있으면 문서 아이콘("본문 있음")이 붙는다.
- 라벨: 할 일 줄 제목 위 얇은 색 막대(`LabelBars`, 라벨 목록은 `BoardLabelsContext`), 필터 줄의 라벨 칩(`BoardFilters`, 고른 것 중 하나라도), 시트의 "라벨" 칸(`TaskLabels`, 체크리스트처럼 즉시 저장 — 초안이 아니다).
  라벨 정의를 바꾸는 것은 알림이 없고, 붙이기·떼기는 할 일 "수정"이다. 이력의 `labels_json` 이 NULL(라벨 전 이력)이면 되돌려도 라벨은 그대로, 스냅숏에 `labels` 가 없으면(버전 1) 라벨은 그대로.
- 할 일 시트 `TaskSheet`(폰 아래 시트·데스크톱 오른쪽 패널) = `TaskSheetFields` + `TaskLabels` + `TaskChecklist` + `TaskComments` + `TaskHistory` + `TaskTransfer` + 아래 `TaskSaveBar`. 본문은 Tiptap(`MarkdownEditor`)으로 마크다운.
  제목·본문·담당·마감·링크·카드는 **초안**(`useTaskDraft`/`task-draft`)이고 "저장"(Ctrl+S)을 눌러야 PATCH 한 번(+카드가 바뀌면 move 한 번)으로 반영된다. 실패하면 초안이 남는다.
  서버 값은 내가 고치지 않은 칸만 따라간다(본문 편집기에 초점이 있거나 저장 중이면 미룬다). 완료 체크·체크리스트·댓글·첨부는 누르는 즉시 저장한다
  (체크리스트 이름 고치기는 닫힐 때 `useCommitOnUnmount` 가 마저 저장). 저장하지 않은 변경이 있으면 X·Esc·바깥·끌어 닫기·다른 프로젝트로 옮기기·뒤로 가기·다른 할 일 열기 전에
  "저장하지 않은 변경을 버릴까요?" 묻고(저장 중에는 닫기를 무시), 브라우저를 떠날 때는 beforeunload. 본문의 기준은 편집기가 처음 그린 마크다운이다(`onReady` — 편집기가 `*` 목록 등을 다시 써도 "바뀜"이 아니다).
  `useTaskRoute`: 보드에서 `>` 로 연 시트만 `?task=` 기록을 하나 쌓아 뒤로 가기가 시트를 닫는다. 주소로 들어온 시트는 기록을 바꾸지 않아 뒤로 가기가 바로 이전 화면으로 가고,
  저장 안 한 변경이 생길 때만 같은 주소를 하나 쌓아 떠나기 전에 묻는다. 확인 창이 떠 있으면 두 번째 확인을 띄우지 않는다(`DialogProvider` 는 새 대화를 열 때 앞의 것을 취소로 끝낸다).
- 내 할 일(`MyTasks`): 맨 위 "오늘"(내가 담은 일 + 오늘 마감, 담은 일은 끝내거나 뺄 때까지 다음 날로 넘어간다) → 지남 → 이번 주 → 나중 → 마감 없음(`myTaskGroups`). 줄의 해 단추로 담고 빼며, 오늘 마감인 줄에는 단추가 없다. 담는 곳은 그 밖에 시트 머리의 "오늘" 단추·보드 단축키 `t`, 보드 줄에는 해 아이콘이 붙는다(`TaskView.inToday`, 보는 사람 기준).
- 댓글 입력칸(`TaskComments`)은 `@` 뒤를 읽어 `MentionPicker` 를 띄운다: ↑↓·Enter·Tab·Esc(Esc 는 목록만 닫고 시트까지 가지 않는다), 한글 조합 중의 Enter 는 고르지 않는다, Ctrl+Enter 는 언제나 남기기.
- 그 밖: `MembersPanel`(멤버·초대·설정·단계·활동 기록·스냅숏; 활동 기록은 `ActivitySection` — 펼칠 때 불러오고 실시간으로 늘지 않는다, 할 일 제목을 누르면 패널을 닫고 연다; 초대 칸은 `ProjectInvites` — 회원 추가·이메일 초대·링크 복사·받지 않은 초대 목록), `InviteAccept`(초대 링크 화면), `ProjectChat`, `DeletedTasks`, `MyTasks`, `NotificationBell`+`useNotifications`, `PushToggle`, `UserAdmin`(줄을 누르면 `UserDetail` — 할 일 시트 틀의 아래 시트·오른쪽 패널), `useLogout`(`signOut`: 푸시 구독 해제 → 로그아웃 → 알림 초기화; 머리 오른쪽 끝 로그아웃 아이콘·내 정보·초대 화면이 같이 쓴다), `DialogProvider`/`ToastProvider`, `ThemeToggle`+`NightSkyBackground`(다크).
  공용 조각: `AvatarStack`(담당자·접속자 동그라미), `useEscape`(Esc — 확인 창(alertdialog)이 떠 있으면 그 창만 닫는다), `useLatestRequest`(늦게 온 옛 응답 버리기). 본문 편집기 자리표시 글은 Tiptap Placeholder(`@tiptap/extensions`).
- **`globals.css` 끝부분이 현재 화면 규칙이다.** 위쪽은 공통 토큰·버튼·모달·마크다운·배경 테마·다크(유리) 규칙이고, 그 아래 `WZ todo 앱 껍데기 · 모바일 규칙` 블록부터 앱 틀·프로젝트 보드·할 일 시트·알림·내 할 일·대화 순으로
  **폰을 먼저 그리고 `@media (min-width: 768px)` 로 넓은 화면을 덧붙인다.** 지킬 것: 터치 대상 44px 이상, 입력창 글자 16px 이상(아이폰 확대 방지, 블록 맨 위의 `!important` 규칙),
  `env(safe-area-inset-*)` 로 노치·홈 바 피하기, 375px 너비에서 가로 스크롤 없음. 새 규칙은 이 블록에 이어 쓰고, 안 쓰는 클래스의 CSS 는 남기지 않는다.

### 화면 오류

보드는 `BoardErrorBoundary` 가 감싼다: 그리다 오류가 나면 서버 로그로 보고하고(스택 + 컴포넌트 스택) 보드를 새로 그린다 — 페이지 전체가 Next 기본 영어 화면("This page couldn't load")으로
바뀌지 않게. 보드 밖은 `src/app/error.tsx`(한국어, 같은 보고). 운영에서 사용자가 화면 오류를 말하면 `docker logs wz-todo 2>&1 | grep client-error` 로 원인부터 본다.

### 보안 헤더

`next.config.ts` 가 전역으로 `nosniff`·`X-Frame-Options: DENY`·Referrer/Permissions 정책·CSP 를 건다(`/api/files` 는 라우트가 자기 CSP 를 정한다). HSTS 는 TLS 를 끝내는 리버스 프록시 몫이라 앱에서 걸지 않는다.
