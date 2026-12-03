# 세특 자료 제출 (26qr)

학생이 QR로 들어와 학번·비밀번호로 세특 자료(진로 독서 등)를 내는 사이트. Cloudflare Worker + D1.

- 학생 화면: `public/index.html`
- 교사 화면: `/t/<열쇠>` (열쇠는 D1 `config` 표의 `admin_key`)
- 명렬은 D1 `roster` 표에 있음 (공개 저장소에 이름을 두지 않으려고). 교사 화면 '명렬 바꾸기'로 바꿈
- 점검: `node test.mjs`
