-- 교사용 주소의 열쇠는 코드가 아니라 여기에 둠 (저장소가 공개여도 드러나지 않게)
CREATE TABLE IF NOT EXISTS config (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- 명렬: 공개 저장소에 학생 이름을 올리지 않으려고 코드가 아닌 DB에 둔다 (교사 화면에서 붙여넣어 바꿈)
CREATE TABLE IF NOT EXISTS roster (
  student_no TEXT PRIMARY KEY,
  name TEXT NOT NULL
);

-- 학생 한 명이 한 줄. 비밀번호는 그대로 두지 않고 소금을 섞은 해시만 저장
CREATE TABLE IF NOT EXISTS students (
  student_no TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  salt TEXT NOT NULL,
  hash TEXT NOT NULL,
  created_at TEXT NOT NULL
);

-- 활동 하나가 한 줄 (예: 1학기 진로 독서). questions는 항목 이름 배열(JSON)
CREATE TABLE IF NOT EXISTS activities (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  questions TEXT NOT NULL,
  open INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);

-- 학생 한 명이 활동마다 한 줄. answers는 항목 순서대로 적은 답 배열(JSON). 다시 내면 그 줄을 고친다
CREATE TABLE IF NOT EXISTS answers (
  activity_id INTEGER NOT NULL,
  student_no TEXT NOT NULL,
  name TEXT NOT NULL, -- 낸 때의 이름 (해가 바뀌어 같은 학번을 다른 학생이 써도 섞이지 않게)
  answers TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (activity_id, student_no)
);
