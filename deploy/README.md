# 직접 운영하기

WZ todo 는 Node.js 앱 하나와 PostgreSQL 18 로 돈다. 아래는 리눅스 서버 한 대에 Docker Compose 로 올리고,
앞에 Caddy 를 두어 HTTPS 로 여는 예시다. 다른 리버스 프록시(nginx 등)를 써도 된다 — 요점은 아래 "프록시가 할 일".

## 1. 환경 변수

```bash
cp .env.example .env.production
chmod 600 .env.production
```

| 변수 | 필수 | 설명 |
|---|---|---|
| `SESSION_SECRET` | ✅ | 32자 이상 난수(`openssl rand -base64 48`). 비었거나 짧으면 기동하지 않는다 |
| `DB_PASSWORD` | ✅ | compose 가 만드는 PostgreSQL 비밀번호 |
| `APP_ORIGIN` | ✅ | 바깥 주소(예: `https://todo.example.com`). 초대 링크와 다른 사이트 요청 판정에 쓴다 |
| `ADMIN_EMAIL`·`ADMIN_PASSWORD` | 첫 기동 | 활성 관리자가 하나도 없을 때만 첫 관리자를 만든다 |
| `MAIL_FROM`·`SMTP_HOST`·`SMTP_PORT`·`SMTP_USER`·`SMTP_PASS` | 선택 | 초대 메일. 비우면 메일 없이 초대 링크만 만든다 |
| `VAPID_PUBLIC_KEY`·`VAPID_PRIVATE_KEY`·`VAPID_SUBJECT` | 선택 | 폰 푸시(`npx web-push generate-vapid-keys`). 비우면 푸시만 꺼진다 |

전체 목록과 설명은 [`.env.example`](../.env.example) 에 있다.

## 2. 띄우기

```bash
docker compose -f deploy/compose.prod.yaml --env-file .env.production up -d --build
curl -s http://127.0.0.1:7410/api/health   # {"ok":true,...}
```

앱은 `127.0.0.1:7410` 에만 열리고(바꾸려면 `APP_PORT`), DB 는 바깥에 열리지 않는다. 첫 기동 때 스키마를 만든다.

## 3. 프록시가 할 일

예시는 [`Caddyfile.example`](Caddyfile.example). 도메인만 바꿔 Caddy 설정에 넣으면 된다.

- HTTPS 를 끝내고 HSTS 를 건다(앱은 HSTS 를 보내지 않는다).
- `Host` 헤더를 그대로 넘긴다 — 앱이 `Origin`·`Host` 로 다른 사이트에서 온 요청을 막는다.
- 요청 본문 한도: 첨부를 받는 `POST /api/projects/<id>/tasks`·`PUT /api/tasks/<id>/file` 만 60MB, 나머지는 2MB 정도.
- SSE(`/api/projects/<id>/events`, `/api/me/events`)를 버퍼링하지 않고 넘긴다(Caddy 는 기본으로 된다. nginx 는 `proxy_buffering off`).
- `/sw.js` 는 캐시하지 않는다.

## 4. 백업

DB 와 첨부 두 가지를 백업한다.

```bash
docker compose -f deploy/compose.prod.yaml exec -T db pg_dump -U wztodo -Fc wztodo > wztodo-$(date +%Y%m%d).dump
docker run --rm -v wz-todo_wztodo_data:/data -v "$PWD":/out busybox tar czf /out/uploads-$(date +%Y%m%d).tar.gz -C /data uploads
```

## 5. 업데이트

```bash
git pull
docker compose -f deploy/compose.prod.yaml --env-file .env.production up -d --build
```

스키마 변경은 기동할 때 자동으로 적용된다(`src/lib/schema.ts`). 업데이트 전에 백업을 먼저 한다.
