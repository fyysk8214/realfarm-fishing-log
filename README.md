# 레알팜 낚시 기록실

NestJS 서버에서 입력 폼, 해역별 통계 화면과 API를 제공한다. 개발 환경에서는 SQLite를 사용하고, 운영 환경에서는 PostgreSQL에 기록을 저장한다. 데이터베이스 테이블은 서버가 시작할 때 생성된다.

## 로컬 실행

Node.js 24가 필요하다.

```sh
npm ci
npm run build
npm start
```

브라우저에서 `http://localhost:3000`을 연다. SQLite 파일은 기본적으로 `data/fishing.sqlite`에 저장된다.

## Git 연동 배포

Render에서 이 저장소를 Blueprint로 연결하면 `render.yaml`에 따라 Node 웹 서비스와 PostgreSQL이 구성된다. 웹 서비스는 무료 플랜, PostgreSQL은 기록을 계속 보관할 수 있는 유료 플랜으로 설정되어 있으므로 적용 화면에서 요금을 확인한다.

다른 호스팅 서비스에서는 `npm ci --include=dev && npm run build`로 빌드하고 `npm start`로 실행한다. 운영 환경 변수로 `NODE_ENV=production`과 영구 PostgreSQL의 `DATABASE_URL`을 설정한다. 플랫폼에서 지정하는 `PORT`를 사용하며, 상태 확인 경로는 `/api/health`다. 고정 리버스 프록시를 사용할 때는 호스팅 환경에서 확인한 프록시 홉 수를 `FISHING_PROXY_HOPS`에 설정할 수 있다.

클라우드타입처럼 비밀번호를 별도 시크릿으로 제공하는 환경에서는 `DATABASE_URL` 대신 `PGHOST`, `PGUSER`, `PGDATABASE`, `PGPASSWORD`를 설정한다. PostgreSQL 포트가 5432와 다르면 `PGPORT`도 설정한다.

## 기록 및 통계 기준

- 해역별 어종 목록은 제공된 게임 내 도감 이미지의 이름을 사용한다. 근해 바다와 외해·먼바다는 목록을 채우면 입력이 열린다.
- 전체 정보에는 모든 기록을 집계한다. 아이디와 코드를 둘 다 입력하면 같은 조합으로 내 정보를 조회할 수 있다. 같은 아이디라도 코드를 다르게 입력하면 별도 입력자로 집계한다.
- 랭킹은 해역 전체의 입력 건수 기준 상위 10개 조합의 아이디와 건수만 공개한다. 예전 공용 코드 기록과 익명 기록은 전체 통계에 포함된다.
- 새 코드는 평문으로 저장하지 않는다. 데이터베이스 백업에는 기존 조합을 계속 조회할 수 있도록 `fishing_settings` 테이블을 포함해야 한다.
- 공개 운영자 탭은 서버 환경 변수 `FISHING_OPERATOR_ID`와 `FISHING_OPERATOR_CODE`에 지정한 조합의 기록을 해역별로 표시한다. 로컬은 `.env`에, Render는 서비스 환경 변수에 값을 설정한다.
- 낚시 레벨 25 안내는 입력 화면 상단에 표시된다. 게임 계정 연동을 통한 레벨 확인은 포함되지 않는다.
- 획득률은 해당 해역과 보기 범위에서 해당 보상을 1개 이상 얻은 기록 수를 전체 포획 기록 수로 나눈 값이다.
