# WZ todo

**폰에서 먼저 쓰는 팀 할 일 보드**입니다. 프로젝트마다 카드(단계)를 두고, 초대한 멤버끼리 할 일을 만들고 옮기고 댓글을 남깁니다.
바뀐 일은 화면 안 알림과 폰 푸시로 알려 줍니다. 홈 화면에 추가해 앱처럼 쓰는 PWA 이고, 서버 한 대에 직접 설치해 운영합니다.

와이주(Whyzoo) 팀이 실제로 쓰려고 만들었고, 강의용 Trello형 보드 [openPad](https://github.com/whyzoo-lab/openPad)에서 출발했습니다.

![데스크톱 보드: 할 일 · 진행 중 · 검토 · 완료 카드와 라벨·마감·담당자, 위에 지금 함께 보는 사람](docs/screenshots/board-desktop.png)

<table>
  <tr>
    <td align="center"><img src="docs/screenshots/board-mobile.png" width="260" alt="폰 보드: 카드 하나가 한 화면, 위쪽 탭으로 이동"><br>폰 보드</td>
    <td align="center"><img src="docs/screenshots/my-tasks-mobile.png" width="260" alt="내 할 일: 오늘 · 이번 주 · 나중 묶음"><br>내 할 일과 오늘</td>
    <td align="center"><img src="docs/screenshots/projects-mobile.png" width="260" alt="프로젝트 목록: 즐겨찾기 묶음"><br>프로젝트 목록</td>
  </tr>
</table>

<table>
  <tr>
    <td align="center"><img src="docs/screenshots/task-sheet-desktop.png" alt="할 일 상세: 담당·마감·라벨·마크다운 본문·체크리스트·댓글"><br>할 일 상세</td>
    <td align="center"><img src="docs/screenshots/board-dark.png" alt="다크 모드 보드"><br>다크 모드</td>
  </tr>
</table>

<sub>화면의 팀·프로젝트·할 일은 모두 예시 데이터입니다.</sub>

## 이런 점이 다릅니다

- **직접 설치**: 데이터가 우리 서버 밖으로 나가지 않습니다. Node.js 앱 하나 + PostgreSQL 이면 됩니다.
- **폰 우선**: 폰에서는 카드 하나가 한 화면, 데스크톱에서는 카드를 가로로 늘어놓습니다. 터치 대상 44px, 아이폰 확대 방지, 노치 대응.
- **한국어·서울 시간 기준**: 화면 문구와 오류 메시지는 모두 한국어, 마감과 "오늘"은 Asia/Seoul 기준입니다.
- **완료는 검수자가 체크**: 카드를 옮겨도 완료되지 않습니다. 확인하는 사람이 체크해야 끝납니다.

## 주요 기능

- **회원과 초대**: 가입하면 승인 대기, 관리자가 승인합니다. 프로젝트 소유자는 승인된 회원을 바로 넣거나 이메일로 초대합니다
  (초대 링크로 가입한 사람은 승인 없이 그 프로젝트 멤버가 됩니다).
- **보드**: 끌어서 옮기기, 그 자리에서 제목 고치기, 담당자·마감일·라벨·체크리스트·첨부·링크·마크다운 본문·댓글.
  멤버별 담당자 탭, 검색·마감·라벨 필터, 데스크톱 단축키(`n` 추가, `c` 완료, `t` 오늘에 담기, `?` 도움말).
- **내 할 일과 오늘**: 모든 프로젝트에서 내가 챙길 일을 오늘 · 지남 · 이번 주 · 나중 · 마감 없음으로 모아 봅니다.
- **알림**: 종 아이콘·알림 화면·토스트, 앱을 닫아 둔 폰에도 가는 Web Push. 짧은 시간의 연속 수정은 알림 하나로 묶습니다.
  평일 09:00·18:00 마감 묶음 알림, 댓글 `@멘션`.
- **기록과 복구**: 할 일 수정 이력과 되돌리기, 활동 기록, 30일 휴지통, 프로젝트 전체 스냅숏 복원.
- **실시간**: 같은 보드를 보는 사람끼리 바로 갱신되고, 지금 함께 보는 사람이 머리에 보입니다.
- 프로젝트 대화, 즐겨찾기, 라이트/다크 모드, 보드 배경 18종.

## 보안

- 세션은 httpOnly 쿠키(JWT), 비밀번호는 bcrypt. 비밀번호를 바꾸거나 계정을 끄면 다른 기기의 세션이 바로 끝납니다.
- 권한 판정은 한 모듈(`src/lib/permissions.ts`)에서만 합니다. 들어갈 수 없는 프로젝트는 존재 자체를 숨깁니다(404).
- 다른 사이트에서 온 상태 변경 요청 차단, 로그인 대입 제한(틀린 비밀번호만 셈), 업로드 크기·횟수·용량 제한,
  첨부는 `nosniff` + `sandbox` CSP 로 내려보내기, 전역 CSP·보안 헤더.

## 시작하기

Node.js 24 이상과 Docker 가 필요합니다. DB 는 개발·테스트·운영 모두 **PostgreSQL 만** 씁니다.

```bash
npm install
cp .env.example .env.local   # SESSION_SECRET(32자 이상)·ADMIN_PASSWORD 를 채운다
npm run db                   # 로컬 개발 DB(postgres:18, 127.0.0.1:55460)
npm run dev                  # http://localhost:3000
```

첫 실행 때 스키마를 만들고, `ADMIN_EMAIL`·`ADMIN_PASSWORD` 로 첫 관리자를 만듭니다.
앱까지 컨테이너로 띄우려면 `cp .env.example .env` 뒤 `docker compose up -d --build`(http://127.0.0.1:7410).

## 직접 운영하기

서버 한 대에 Docker Compose + 리버스 프록시(Caddy 예시)로 올리는 방법은 [`deploy/README.md`](deploy/README.md) 에 있습니다.
환경 변수는 [`.env.example`](.env.example) 에 모두 설명과 함께 적혀 있습니다.

폰 푸시는 VAPID 키가 있어야 켜집니다(`npx web-push generate-vapid-keys`). 비워 두면 푸시만 꺼지고 앱은 그대로 동작합니다.
아이폰은 홈 화면에 추가한 앱에서만 푸시를 받습니다(iOS 16.4 이상).

## 테스트

```bash
npm run db:test   # 테스트용 PostgreSQL(docker 컨테이너 wztodo-pg, 127.0.0.1:55450)
npm test          # vitest
npm run lint
npm run build
```

테스트는 모든 행을 지우므로 `127.0.0.1:55450` 이 아닌 DB 는 거부합니다(다른 DB 를 지우지 않게 한 안전장치).

위 스크린샷은 예시 데이터로 다시 찍을 수 있습니다(Docker 와 Chrome 또는 Edge 필요, 임시 DB 컨테이너는 끝나면 지웁니다).

```bash
npm run build
npm run screenshots   # docs/screenshots/ 6장. 포트가 막히면 SHOTS_PORT·SHOTS_DB_PORT, 브라우저를 못 찾으면 CHROME_PATH
```

## 기술 스택과 구조

Next.js 16(App Router) · React 19 · PostgreSQL 18(`pg`) · Tiptap · @dnd-kit · Tailwind v4 + 손으로 쓴 CSS · Vitest.

- 서버 로직은 `src/lib/` 의 작은 모듈이고, 화면은 `src/components/` 입니다.
- 코드 규칙(권한 표, 이력·알림 묶기, 실시간, 화면 규칙)은 [`CLAUDE.md`](CLAUDE.md) 에 자세히 있습니다.

## 라이선스

[Apache License 2.0](LICENSE). 고지는 [`NOTICE`](NOTICE) 를 보세요.
