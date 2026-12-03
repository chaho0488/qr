// 자체 점검: D1을 흉내 낸 메모리 DB로 명렬 → 활동 만들기 → 들어오기 → 제출 → 고치기 → 마감 → 엑셀까지 돌려 본다
// 실행: node test.mjs
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import worker from './src/index.js';

const db = new DatabaseSync(':memory:');
db.exec(readFileSync('./schema.sql', 'utf8'));
db.exec("INSERT INTO config VALUES ('admin_key', 'key1')");
const stmt = (sql, args = []) => ({
  sql, args,
  bind: (...a) => stmt(sql, a),
  first: async () => db.prepare(sql).get(...args) ?? null,
  all: async () => ({ results: db.prepare(sql).all(...args) }),
  run: async () => db.prepare(sql).run(...args),
});
// batch는 한 덩어리로 (하나라도 실패하면 모두 되돌림)
const batch = async (list) => { db.exec('BEGIN'); try { for (const s of list) db.prepare(s.sql).run(...s.args); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; } };
const env = { DB: { prepare: (sql) => stmt(sql), batch } };
const call = (path, init) => worker.fetch(new Request('https://qr.test' + path, init), env);
const post = (path, d) => call(path, { method: 'POST', body: JSON.stringify(d) });
const T = '/t/key1/';

// 1. 교사 화면: 틀린 열쇠는 404, 명렬 붙여넣기(탭 구분), 잘못된 줄은 거절
assert.equal((await call('/t/nope')).status, 404);
assert.equal((await call('/t/key1')).status, 200);
assert.equal((await post(T + 'roster', { text: '1203\t김도훈\n학번 이름' })).status, 400);
assert.equal((await (await post(T + 'roster', { text: '1203\t김도훈\r\n1204\t남 현수\n\n1612, 이채영' })).json()).count, 3);

// 2. 활동 만들기
assert.equal((await post(T + 'activity', { title: '', questions: ['a'] })).status, 400);
assert.equal((await post(T + 'activity', { title: 'x', questions: [] })).status, 400);
assert.equal((await post(T + 'activity', { title: '1학기 진로 독서', questions: ['희망 진로 (예: 엔지니어)', '읽은 책'] })).status, 200);
const actId = db.prepare('SELECT id FROM activities').get().id;

// 3. 들어오기: 명렬에 없는 학번 거절, 처음엔 이름이 명렬과 맞아야 하고, 그때 비밀번호가 정해진다
const A = { student_no: '1203', password: '4321' };
assert.equal((await post('/api/login', { ...A, student_no: '9999', name: '김도훈' })).status, 400);
assert.equal((await (await post('/api/login', A)).json()).first, true);
assert.equal((await post('/api/login', { ...A, name: '홍길동' })).status, 400);
let r = await (await post('/api/login', { ...A, name: '김 도훈' })).json();
assert.equal(r.name, '김도훈');
assert.equal(r.activities.length, 1);
assert.equal(r.activities[0].answers, null);
assert.equal((await post('/api/login', { ...A, password: '0000' })).status, 403);
assert.equal((await post('/api/login', A)).status, 200);
assert.ok(!JSON.stringify(db.prepare('SELECT * FROM students').all()).includes('4321'));

// 4. 제출: 빈 항목·개수 틀림·너무 긴 글·틀린 비밀번호 거절, 다시 내면 같은 줄을 고침
const save = (answers, d = {}) => post('/api/save', { ...A, activity_id: actId, answers, ...d });
assert.equal((await save(['엔지니어', ''])).status, 400);
assert.equal((await save(['엔지니어'])).status, 400);
assert.equal((await save(['엔지니어', '가'.repeat(2001)])).status, 400);
assert.equal((await save(['엔지니어', '책'], { password: '0000' })).status, 403);
assert.equal((await save(['  원전 설비 <b>엔지니어</b> ', '반도체 =SUM(1)'])).status, 200);
assert.equal((await save(['원전 설비 엔지니어', '반도체 이야기'])).status, 200);
assert.equal(db.prepare('SELECT COUNT(*) AS n FROM answers').get().n, 1);
r = await (await post('/api/login', A)).json();
assert.deepEqual(r.activities[0].answers, ['원전 설비 엔지니어', '반도체 이야기']);

// 5. 엑셀: 머리글은 괄호 안내를 뺀 항목 이름, 글자는 그대로 들어감
let x = await call(T + `xlsx?id=${actId}`);
assert.equal(x.status, 200);
let body = new TextDecoder().decode(await x.arrayBuffer());
assert.ok(body.includes('>희망 진로<') && body.includes('원전 설비 엔지니어') && body.includes('김도훈'));
assert.ok(decodeURIComponent(x.headers.get('content-disposition')).includes('1학기 진로 독서_제출_'));
const buf = Buffer.from(await (await call(T + `xlsx?id=${actId}`)).arrayBuffer());
(await import('node:fs')).writeFileSync('/tmp/qr-test.xlsx', buf);

// 6. 마감하면 학생 목록에서 사라지고 낼 수 없다. 다시 열면 낸 내용이 그대로
assert.equal((await post(T + 'toggle', { id: actId })).status, 200);
assert.equal((await (await post('/api/login', A)).json()).activities.length, 0);
assert.equal((await save(['a', 'b'])).status, 400);
await post(T + 'toggle', { id: actId });
assert.equal((await (await post('/api/login', A)).json()).activities[0].answers[0], '원전 설비 엔지니어');

// 7. 비밀번호 초기화: 새 비밀번호로 들어오면 낸 내용이 다시 보인다
assert.equal((await post(T + 'reset', { student_no: '1111' })).status, 404);
assert.equal((await post(T + 'reset', { student_no: '1203' })).status, 200);
r = await (await post('/api/login', { student_no: '1203', password: 'new1', name: '김도훈' })).json();
assert.equal(r.activities[0].answers[1], '반도체 이야기');

// 8. 명렬을 바꿔 같은 학번을 다른 학생이 쓰게 되면 예전 비밀번호는 지워지고, 낸 내용엔 예전 이름이 남는다
await post(T + 'roster', { text: '1203\t박새봄' });
assert.equal(db.prepare('SELECT COUNT(*) AS n FROM students').get().n, 0);
assert.equal(db.prepare('SELECT name FROM answers').get().name, '김도훈');

// 9. 교사 화면에 활동 이름이 글자로만 들어감 (태그로 실행되지 않음)
await post(T + 'activity', { title: '<script>x</script>', questions: ['a'] });
assert.ok((await (await call('/t/key1')).text()).includes('&lt;script&gt;x'));
console.log('모든 점검 통과');
