// 세특 자료 제출 사이트 (Cloudflare Worker + D1)
// 학생 화면은 public/index.html, 여기는 들어오기·저장과 교사 화면(/t/열쇠)만 맡는다.

// 새 활동을 만들 때 교사 화면에 미리 채워 두는 진로 독서 항목 (한 줄이 한 항목, 괄호 안은 학생에게 보이는 안내)
const DEFAULT_QUESTIONS = [
  '희망 진로 (예: 원전 설비 엔지니어)',
  '책 제목',
  '저자',
  '이 책을 고른 까닭 (희망 진로와 어떻게 이어지는지 한두 문장)',
  '주목한 문장이나 내용 (책 속 문장이나 내용을 구체적으로)',
  '그 내용을 진로와 연결해 정리한 것',
  '책을 읽고 한 활동 (감상문 쓰기, 발표, 자료 조사 중 무엇)',
  '활동 내용 (무엇을 어떻게 했는지, 어디서 발표했는지)',
  '실천한 것이나 실천 계획 (언제, 무엇을, 어떻게)',
];
const MAX_Q = 15;
const MAX_ANSWER = 2000;

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });

const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const clean = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
// 이름은 띄어쓰기 차이로 틀리지 않게 빈칸을 빼고 비교한다
const bare = (s) => String(s).replace(/\s+/g, '');
const now = () => new Date().toISOString();
const changes = (r) => (r.meta ? r.meta.changes : r.changes);

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    try {
      if (req.method === 'POST' && url.pathname === '/api/login') return await login(req, env);
      if (req.method === 'POST' && url.pathname === '/api/save') return await save(req, env);
      const m = url.pathname.match(/^\/t\/([A-Za-z0-9]+)(?:\/(xlsx|activity|toggle|reset|roster))?$/);
      if (m) {
        const row = await env.DB.prepare("SELECT value FROM config WHERE key = 'admin_key'").first();
        if (!row || row.value !== m[1]) return new Response('Not found', { status: 404 });
        const act = m[2];
        if (req.method === 'GET' && !act) return await teacherPage(env, m[1]);
        if (req.method === 'GET' && act === 'xlsx') return await excelFile(url, env);
        if (req.method === 'POST' && act && act !== 'xlsx') {
          const d = await readJson(req, 300000);
          if (!d) return json({ error: '잘못된 요청입니다.' }, 400);
          return await { activity: addActivity, toggle, reset: resetPw, roster: setRoster }[act](d, env);
        }
      }
      return new Response('Not found', { status: 404 });
    } catch (e) {
      console.error(e);
      return json({ error: '서버 오류가 났습니다. 잠시 뒤 다시 시도해 주세요.' }, 500);
    }
  },
};

async function readJson(req, max = 60000) {
  if (Number(req.headers.get('content-length') || 0) > max) return null;
  try {
    const t = await req.text();
    return t.length > max ? null : JSON.parse(t);
  } catch {
    return null;
  }
}

async function hashPw(salt, pw) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(salt + ':' + pw));
  return [...new Uint8Array(buf)].map((x) => x.toString(16).padStart(2, '0')).join('');
}

// 학번 + 비밀번호 확인. 처음이면 명렬의 이름과 맞을 때만 그 비밀번호로 등록한다
// (학번만 넣어 이름을 보여 주면 누구나 전교생 이름을 알아낼 수 있어, 처음 한 번은 이름을 직접 적게 한다)
// 최소구현: 틀린 횟수 제한이 없다. 장난으로 남을 잠그는 일을 막으려고 뺐다. 문제가 생기면 그때 보완한다.
async function auth(d, env) {
  const no = clean(d.student_no, 10);
  const pw = typeof d.password === 'string' ? d.password : '';
  if (!/^\d{4,5}$/.test(no)) return { err: json({ error: '학번 네 자리를 숫자로 적어 주세요. (예: 1203)' }, 400) };
  if (pw.length < 4 || pw.length > 20) return { err: json({ error: '비밀번호는 4~20자로 정해 주세요.' }, 400) };
  const ro = await env.DB.prepare('SELECT name FROM roster WHERE student_no = ?').bind(no).first();
  if (!ro) return { err: json({ error: '명렬에 없는 학번입니다. 학번을 다시 확인해 주세요.' }, 400) };
  const st = await env.DB.prepare('SELECT salt, hash FROM students WHERE student_no = ?').bind(no).first();
  if (st) {
    if ((await hashPw(st.salt, pw)) !== st.hash)
      return { err: json({ error: '비밀번호가 다릅니다. 처음 정한 비밀번호를 넣어 주세요. 잊었다면 선생님께 초기화를 부탁하세요.' }, 403) };
    return { no, name: ro.name };
  }
  const name = clean(d.name, 20);
  if (!name) return { err: json({ error: '처음 들어올 때는 이름도 적어 주세요.', first: true }, 400) };
  if (bare(name) !== bare(ro.name)) return { err: json({ error: '학번과 이름이 명렬과 다릅니다. 둘 다 다시 확인해 주세요.', first: true }, 400) };
  const salt = crypto.randomUUID();
  // 동시에 두 번 눌러도 먼저 들어간 비밀번호만 남는다
  await env.DB.prepare('INSERT INTO students (student_no, name, salt, hash, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING')
    .bind(no, ro.name, salt, await hashPw(salt, pw), now()).run();
  const saved = await env.DB.prepare('SELECT salt, hash FROM students WHERE student_no = ?').bind(no).first();
  if ((await hashPw(saved.salt, pw)) !== saved.hash) return { err: json({ error: '비밀번호가 다릅니다.' }, 403) };
  return { no, name: ro.name };
}

// 들어오기: 열려 있는 활동과 내가 낸 답을 돌려준다 (어느 기기에서든 같은 학번·비밀번호로 확인)
async function login(req, env) {
  const d = await readJson(req);
  if (!d) return json({ error: '잘못된 요청입니다.' }, 400);
  const a = await auth(d, env);
  if (a.err) return a.err;
  const { results } = await env.DB.prepare(
    `SELECT a.id, a.title, a.questions, w.answers, w.updated_at
     FROM activities a LEFT JOIN answers w ON w.activity_id = a.id AND w.student_no = ?
     WHERE a.open = 1 ORDER BY a.id DESC`
  ).bind(a.no).all();
  const activities = results.map((r) => ({
    id: r.id,
    title: r.title,
    questions: JSON.parse(r.questions),
    answers: r.answers ? JSON.parse(r.answers) : null,
    updated_at: r.updated_at,
  }));
  return json({ ok: true, student_no: a.no, name: a.name, activities });
}

// 저장: 활동마다 한 줄만 두고, 다시 내면 그 줄을 고친다. 마감된 활동에는 낼 수 없다
async function save(req, env) {
  const d = await readJson(req);
  if (!d) return json({ error: '잘못된 요청입니다.' }, 400);
  const a = await auth(d, env);
  if (a.err) return a.err;
  const act = await env.DB.prepare('SELECT questions, open FROM activities WHERE id = ?').bind(Number(d.activity_id)).first();
  if (!act || !act.open) return json({ error: '마감된 활동입니다. 선생님께 여쭤보세요.' }, 400);
  const qs = JSON.parse(act.questions);
  if (!Array.isArray(d.answers) || d.answers.length !== qs.length) return json({ error: '잘못된 요청입니다. 새로고침한 뒤 다시 내 주세요.' }, 400);
  const ans = d.answers.map((v) => (typeof v === 'string' ? v.trim() : ''));
  // 잘라서 저장하면 학생 글이 말없이 사라지므로 길면 돌려보낸다
  const long = ans.findIndex((v) => v.length > MAX_ANSWER);
  if (long >= 0) return json({ error: `${long + 1}번 항목이 너무 깁니다. ${MAX_ANSWER}자 이내로 줄여 주세요.`, at: long }, 400);
  const empty = ans.findIndex((v) => !v);
  if (empty >= 0) return json({ error: `${empty + 1}번 항목을 적어 주세요.`, at: empty }, 400);
  const t = now();
  await env.DB.prepare(
    `INSERT INTO answers (activity_id, student_no, name, answers, updated_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (activity_id, student_no) DO UPDATE SET name = excluded.name, answers = excluded.answers, updated_at = excluded.updated_at`
  ).bind(Number(d.activity_id), a.no, a.name, JSON.stringify(ans), t).run();
  return json({ ok: true, updated_at: t });
}

// ---------- 교사 화면 ----------
async function addActivity(d, env) {
  const title = clean(d.title, 60);
  const qs = Array.isArray(d.questions) ? d.questions.map((q) => clean(q, 200)).filter(Boolean) : [];
  if (!title) return json({ error: '활동 이름을 적어 주세요.' }, 400);
  if (!qs.length || qs.length > MAX_Q) return json({ error: `항목은 1~${MAX_Q}개로 적어 주세요.` }, 400);
  await env.DB.prepare('INSERT INTO activities (title, questions, open, created_at) VALUES (?, ?, 1, ?)').bind(title, JSON.stringify(qs), now()).run();
  return json({ ok: true });
}

async function toggle(d, env) {
  const r = await env.DB.prepare('UPDATE activities SET open = 1 - open WHERE id = ?').bind(Number(d.id)).run();
  return changes(r) ? json({ ok: true }) : json({ error: '활동을 찾지 못했습니다.' }, 404);
}

// 비밀번호 초기화: 학생 줄만 지운다. 낸 답은 학번으로 남아 있어 새 비밀번호로 들어오면 다시 보인다
async function resetPw(d, env) {
  const no = clean(d.student_no, 10);
  if (!/^\d{4,5}$/.test(no)) return json({ error: '학번을 숫자로 적어 주세요.' }, 400);
  const r = await env.DB.prepare('DELETE FROM students WHERE student_no = ?').bind(no).run();
  return changes(r) ? json({ ok: true }) : json({ error: `${no} 학번으로 들어온 기록이 없습니다.` }, 404);
}

// 명렬 바꾸기: 엑셀에서 학번·이름 두 열을 복사해 붙여넣은 글을 읽어 통째로 바꾼다
function parseRoster(text) {
  const map = new Map();
  const bad = [];
  for (const line of String(text).split(/\r?\n/)) {
    if (!line.trim()) continue;
    const m = line.match(/^\s*(\d{4,5})[\s,]+([가-힣A-Za-z][가-힣A-Za-z ]{0,19}?)\s*$/);
    if (m) map.set(m[1], m[2]);
    else bad.push(line.trim().slice(0, 30));
  }
  return { map, bad };
}

async function setRoster(d, env) {
  const { map, bad } = parseRoster(d.text);
  if (bad.length) return json({ error: `읽지 못한 줄이 ${bad.length}개 있습니다. 학번과 이름 두 칸만 붙여넣어 주세요. 예: ${bad.slice(0, 3).join(' / ')}` }, 400);
  if (!map.size) return json({ error: '붙여넣은 명렬이 없습니다.' }, 400);
  const ins = [...map].map(([no, name]) => env.DB.prepare('INSERT INTO roster (student_no, name) VALUES (?, ?)').bind(no, name));
  await env.DB.batch([
    env.DB.prepare('DELETE FROM roster'),
    ...ins,
    // 새 명렬에 없거나 이름이 달라진 학번의 비밀번호는 지운다 (해가 바뀌어 같은 학번을 다른 학생이 쓰게 될 때)
    env.DB.prepare('DELETE FROM students WHERE NOT EXISTS (SELECT 1 FROM roster r WHERE r.student_no = students.student_no AND r.name = students.name)'),
  ]);
  return json({ ok: true, count: map.size });
}

const kst = (iso) => new Date(new Date(iso).getTime() + 9 * 3600 * 1000).toISOString().slice(0, 16).replace('T', ' ');

async function teacherPage(env, key) {
  const { results } = await env.DB.prepare(
    'SELECT a.id, a.title, a.questions, a.open, a.created_at, (SELECT COUNT(*) FROM answers w WHERE w.activity_id = a.id) AS n FROM activities a ORDER BY a.id DESC'
  ).all();
  const rc = await env.DB.prepare('SELECT COUNT(*) AS n FROM roster').first();
  const rows = results
    .map(
      (a) => `<li class="act${a.open ? '' : ' closed'}">
<div class="act-head"><b>${esc(a.title)}</b><span class="pill">${a.open ? '받는 중' : '마감'}</span></div>
<p class="meta">${kst(a.created_at).slice(0, 10)} 만듦 · 제출 <b>${a.n}</b>명 · 항목 ${JSON.parse(a.questions).length}개</p>
<div class="btns"><a class="btn primary" href="/t/${key}/xlsx?id=${a.id}">엑셀 내려받기</a><button type="button" class="btn" data-toggle="${a.id}" data-open="${a.open}">${a.open ? '마감하기' : '다시 열기'}</button></div>
</li>`
    )
    .join('');
  const html = `<!doctype html>
<html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title>세특 제출 관리 (교사용)</title>
<link rel="stylesheet" href="https://cdn.jsdelivr.net/gh/orioncactus/pretendard@v1.3.9/dist/web/static/pretendard.min.css">
<link rel="stylesheet" href="/style.css">
</head><body><main>
<p class="eyebrow">울산에너지고 · 교사용</p>
<h1>세특 제출 관리</h1>
<p class="note">이 주소를 아는 사람은 누구나 학생 제출 내용을 볼 수 있습니다. 선생님들끼리만 공유해 주세요.</p>

<section class="card"><h2>활동 목록</h2>
<ul class="acts">${rows || '<li class="empty">아직 만든 활동이 없습니다. 아래에서 새 활동을 만들어 주세요.</li>'}</ul>
<p class="hint">학생 화면에는 '받는 중'인 활동만 보입니다. 마감해도 낸 내용은 그대로 남습니다.</p></section>

<section class="card"><h2>새 활동 만들기</h2>
<form id="newAct" novalidate>
<label>활동 이름<input name="title" maxlength="60" placeholder="예) 2027 1학기 진로 독서"></label>
<label>항목 <span class="hint">한 줄이 한 항목입니다. 괄호 안은 학생에게 작은 안내로 보입니다. 만든 뒤에는 바꿀 수 없습니다.</span>
<textarea name="questions" rows="11">${esc(DEFAULT_QUESTIONS.join('\n'))}</textarea></label>
<button class="btn primary wide">활동 만들기</button>
</form></section>

<section class="card"><h2>비밀번호 초기화</h2>
<form id="reset" class="inline" novalidate><input name="no" inputmode="numeric" maxlength="5" placeholder="학번" aria-label="초기화할 학번"><button class="btn">초기화</button></form>
<p class="hint">초기화한 뒤 학생은 학번·이름과 새 비밀번호로 들어오면 됩니다. 낸 내용은 그대로 남습니다.</p></section>

<section class="card"><h2>명렬 바꾸기 <small>지금 ${rc.n}명</small></h2>
<form id="roster" novalidate>
<label>학번 · 이름 <span class="hint">엑셀에서 학번 열과 이름 열 두 칸을 복사해 붙여넣으세요. 지금 명렬을 통째로 바꿉니다.</span>
<textarea name="text" rows="5" placeholder="1101	강나경&#10;1102	강민재"></textarea></label>
<button class="btn wide">명렬 바꾸기</button>
</form></section>
</main>
<script>
const post = async (path, body) => {
  const r = await fetch(location.pathname + '/' + path, { method: 'POST', body: JSON.stringify(body) });
  const d = await r.json().catch(() => ({ error: '응답을 읽지 못했습니다.' }));
  if (!r.ok) throw new Error(d.error);
  return d;
};
const run = (form, fn) => form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const b = form.querySelector('button');
  b.disabled = true;
  try { await fn(form); } catch (err) { alert(err.message); }
  b.disabled = false;
});
run(document.getElementById('newAct'), async (f) => {
  const questions = f.questions.value.split('\\n').map((s) => s.trim()).filter(Boolean);
  await post('activity', { title: f.title.value, questions });
  location.reload();
});
run(document.getElementById('reset'), async (f) => {
  const no = f.no.value.trim();
  if (!no || !confirm(no + ' 학생의 비밀번호를 초기화할까요?')) return;
  await post('reset', { student_no: no });
  alert(no + ' 초기화했습니다. 학생에게 새 비밀번호로 바로 들어오라고 알려 주세요.');
  f.no.value = '';
});
run(document.getElementById('roster'), async (f) => {
  if (!confirm('지금 명렬을 붙여넣은 명렬로 통째로 바꿀까요? 새 명렬에 없는 학생은 다시 들어올 때 비밀번호를 새로 정합니다.')) return;
  const d = await post('roster', { text: f.text.value });
  alert(d.count + '명으로 바꿨습니다.');
  location.reload();
});
document.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-toggle]');
  if (!b) return;
  if (b.dataset.open === '1' && !confirm('이 활동을 마감할까요? 학생 화면에서 사라집니다.')) return;
  b.disabled = true;
  try { await post('toggle', { id: Number(b.dataset.toggle) }); location.reload(); } catch (err) { alert(err.message); b.disabled = false; }
});
</script></body></html>`;
  return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
}

// ---------- 엑셀 내려받기 ----------
// 최소구현: 라이브러리 없이 압축하지 않은 zip으로 .xlsx를 만든다. 글자만 담기므로 크기는 문제되지 않는다.
const CRC = Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n >>> 0;
});
const crc32 = (b) => {
  let c = 0xffffffff;
  for (const x of b) c = CRC[(c ^ x) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};

function zip(files) {
  const enc = new TextEncoder();
  const head = (sig, size) => { const v = new DataView(new ArrayBuffer(size)); v.setUint32(0, sig, true); return v; };
  const out = [], dir = [];
  let off = 0;
  for (const [name, text] of files) {
    const n = enc.encode(name), d = enc.encode(text), crc = crc32(d);
    const L = head(0x04034b50, 30);
    L.setUint16(4, 20, true); L.setUint32(14, crc, true); L.setUint32(18, d.length, true); L.setUint32(22, d.length, true); L.setUint16(26, n.length, true);
    const C = head(0x02014b50, 46);
    C.setUint16(4, 20, true); C.setUint16(6, 20, true); C.setUint32(16, crc, true); C.setUint32(20, d.length, true); C.setUint32(24, d.length, true);
    C.setUint16(28, n.length, true); C.setUint32(42, off, true);
    out.push(new Uint8Array(L.buffer), n, d);
    dir.push(new Uint8Array(C.buffer), n);
    off += 30 + n.length + d.length;
  }
  const size = dir.reduce((s, x) => s + x.length, 0);
  const E = head(0x06054b50, 22);
  E.setUint16(8, files.length, true); E.setUint16(10, files.length, true); E.setUint32(12, size, true); E.setUint32(16, off, true);
  return new Blob([...out, ...dir, new Uint8Array(E.buffer)]);
}

// 엑셀이 못 읽는 제어문자는 빼고 XML 특수문자는 바꾼다 (셀은 모두 글자로만 넣어 수식으로 실행되지 않음)
const xml = (s) => esc(String(s).replace(/[^\t\n\r -퟿-�\u{10000}-\u{10FFFF}]/gu, ''));
const col = (i) => (i < 26 ? '' : String.fromCharCode(64 + Math.floor(i / 26))) + String.fromCharCode(65 + (i % 26));

async function excelFile(url, env) {
  const act = await env.DB.prepare('SELECT title, questions FROM activities WHERE id = ?').bind(Number(url.searchParams.get('id'))).first();
  if (!act) return new Response('Not found', { status: 404 });
  const { results } = await env.DB.prepare('SELECT student_no, name, answers, updated_at FROM answers WHERE activity_id = ? ORDER BY student_no')
    .bind(Number(url.searchParams.get('id'))).all();
  // 항목 이름은 괄호 안내를 빼고 머리글로 쓴다
  const qs = JSON.parse(act.questions).map((q) => q.replace(/\s*\(.*\)\s*$/, '') || q);
  const header = ['학번', '이름', ...qs, '마지막 제출'];
  const widths = [8, 10, ...qs.map(() => 40), 17];
  const rows = results.map((r) => [r.student_no, r.name, ...JSON.parse(r.answers), kst(r.updated_at)]);
  const cell = (v, r, i, s) => `<c r="${col(i)}${r}" t="inlineStr" s="${s}"><is><t xml:space="preserve">${xml(v ?? '')}</t></is></c>`;
  const sheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane xSplit="2" ySplit="1" topLeftCell="C2" activePane="bottomRight" state="frozen"/></sheetView></sheetViews>
<cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>
<sheetData>${[header, ...rows].map((row, r) => `<row r="${r + 1}">${row.map((v, i) => cell(v, r + 1, i, r ? 1 : 2)).join('')}</row>`).join('')}</sheetData>
<autoFilter ref="A1:${col(header.length - 1)}${rows.length + 1}"/></worksheet>`;
  // 시트 이름은 31자 이내, 엑셀이 막는 글자는 뺀다
  const sheetName = act.title.replace(/[\\/?*[\]:]/g, ' ').slice(0, 31) || '제출';
  const ns = 'http://schemas.openxmlformats.org';
  const files = [
    ['[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="${ns}/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`],
    ['_rels/.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="${ns}/package/2006/relationships"><Relationship Id="r1" Type="${ns}/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ['xl/workbook.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="${ns}/spreadsheetml/2006/main" xmlns:r="${ns}/officeDocument/2006/relationships"><sheets><sheet name="${xml(sheetName)}" sheetId="1" r:id="s1"/></sheets></workbook>`],
    ['xl/_rels/workbook.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="${ns}/package/2006/relationships"><Relationship Id="s1" Type="${ns}/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="st" Type="${ns}/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`],
    // 스타일 1: 줄바꿈+위 정렬(긴 글이 칸 안에서 보이게), 2: 머리글 굵게+회색 바탕
    ['xl/styles.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="${ns}/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="맑은 고딕"/></font><font><b/><sz val="11"/><name val="맑은 고딕"/></font></fonts>
<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFEEEEEE"/></patternFill></fill></fills>
<borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs>
<cellXfs count="3"><xf/><xf applyAlignment="1"><alignment wrapText="1" vertical="top"/></xf><xf fontId="1" fillId="2" applyFont="1" applyFill="1" applyAlignment="1"><alignment wrapText="1" vertical="top"/></xf></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`],
    ['xl/worksheets/sheet1.xml', sheet],
  ];
  const fname = encodeURIComponent(`${act.title}_제출_${kst(now()).slice(5, 10).replace('-', '')}.xlsx`);
  return new Response(zip(files), {
    headers: {
      'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'content-disposition': `attachment; filename="setuk.xlsx"; filename*=UTF-8''${fname}`,
      'cache-control': 'no-store',
    },
  });
}
