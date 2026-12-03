// 构建公开版：清洗数据 → 输出 public/（明文 JSON，不加密、不依赖 private.json）
// 用法：node build-public.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(ROOT, 'public');
const SITE = path.join(ROOT, 'site');
const readJson = (f) => JSON.parse(fs.readFileSync(path.join(ROOT, f), 'utf8'));

const SUBJECTS = [
  { id: 'math', name: '数学', color: '#0f766e', short: '数' },
  { id: 'chinese', name: '语文', color: '#b91c1c', short: '语' },
  { id: 'english', name: '英语', color: '#1d4ed8', short: '英' },
  { id: 'physics', name: '物理', color: '#0369a1', short: '物' },
  { id: 'chemistry', name: '化学', color: '#7c3aed', short: '化' },
  { id: 'biology', name: '生物', color: '#15803d', short: '生' },
  { id: 'history', name: '历史', color: '#a16207', short: '史' },
  { id: 'geography', name: '地理', color: '#0891b2', short: '地' },
  { id: 'morality', name: '道德与法治', color: '#c2410c', short: '道' },
  { id: 'politics', name: '思想政治', color: '#be123c', short: '政' },
  { id: 'science', name: '科学', color: '#4d7c0f', short: '科' },
];

const SENIOR_LABELS = {
  math: { 10: '必修第一册', 11: '必修第二册', 12: '选必一', 13: '选必二', 14: '选必三' },
  chinese: { 10: '必修上', 11: '必修下', 12: '选必上', 13: '选必中', 14: '选必下' },
  english: { 10: '必修一', 11: '必修二', 12: '必修三', 13: '选必一', 14: '选必二', 15: '选必三', 16: '选必四' },
  physics: { 10: '必修一', 11: '必修二', 12: '必修三', 13: '选必一', 14: '选必二', 15: '选必三' },
  chemistry: { 10: '必修一', 11: '必修二', 12: '选必一', 13: '选必二', 14: '选必三' },
  biology: { 10: '必修一', 11: '必修二', 12: '选必一', 13: '选必二', 14: '选必三' },
  history: { 10: '必修一', 11: '必修二', 12: '选必一', 13: '选必二', 14: '选必三' },
  geography: { 10: '必修一', 11: '必修二', 12: '选必一', 13: '选必二', 14: '选必三' },
  politics: { 10: '必修一', 11: '必修二', 12: '必修三', 13: '必修四', 14: '选必一', 15: '选必二', 16: '选必三' },
  morality: {},
  science: {},
};

const CN_NUM = ['', '一', '二', '三', '四', '五', '六', '七', '八', '九'];

function gradeLabel(subject, grade) {
  const senior = SENIOR_LABELS[subject] || {};
  if (senior[grade]) return senior[grade];
  return `${CN_NUM[grade] || grade}年级`;
}

function stageOf(grade) {
  if (grade <= 6) return 'primary';
  if (grade <= 9) return 'junior';
  return 'senior';
}

function cleanTopics(raw) {
  return raw.map((t, idx) => {
    const subject = t.subject || 'math';
    const item = {
      k: idx,
      i: t.id,
      n: t.name,
      sub: subject,
      g: t.grade,
      s: t.semester || '',
      c: t.chapter,
      d: t.domain,
      y: t.type,
      desc: t.description || '',
      mc: t.mastery_criteria || [],
      std: (t.standards || []).map((s) => [s.id, s.confidence || '', s.note || '']),
    };
    if (t.diagnostic_question) item.dq = [t.diagnostic_question.question, t.diagnostic_question.answer];
    return item;
  });
}

function cleanDeps(raw, topicIds) {
  return raw
    .filter((d) => topicIds.has(d.topicId) && topicIds.has(d.prerequisiteId))
    .map((d) => [d.topicId, d.prerequisiteId, d.strength === 'hard' ? 1 : 0, d.reason || '']);
}

function cleanQuestions(raw) {
  return raw.map((q) => {
    const item = {
      i: q.id,
      t: q.topicId,
      y: q.type,
      d: q.difficulty,
      p: q.prompt,
      a: q.answer,
    };
    if (q.choices) item.o = q.choices.map((c) => [c.key, c.text]);
    else if (q.options) item.o = q.options;
    if (q.explanation) item.e = q.explanation;
    return item;
  });
}

console.log('读取数据…');
const rawTopics = readJson('data_topics.json');
const rawDeps = readJson('data_dependencies.json');
const stdFile = readJson('data_cn-curriculum-standards.json');
const qindex = readJson('data_questions_index.json');

const topics = cleanTopics(rawTopics);
const topicIds = new Set(topics.map((t) => t.i));
const deps = cleanDeps(rawDeps, topicIds);

const stdItems = {};
for (const item of stdFile.items || []) {
  stdItems[item.id] = { t: item.text, p: item.page_or_ref || '' };
}
const stdSources = {};
for (const [key, value] of Object.entries(stdFile)) {
  if (key === 'source' || key === 'items') continue;
  if (value && value.title) stdSources[key] = { title: value.title, year: value.year, note: value.note || '' };
}

const bySubject = {};
for (const subject of SUBJECTS) bySubject[subject.id] = { count: 0, grades: new Map(), domains: new Map() };
for (const topic of topics) {
  const bucket = bySubject[topic.sub];
  if (!bucket) continue;
  bucket.count += 1;
  bucket.grades.set(topic.g, (bucket.grades.get(topic.g) || 0) + 1);
  bucket.domains.set(topic.d, (bucket.domains.get(topic.d) || 0) + 1);
}

const subjects = SUBJECTS.map((subject) => {
  const bucket = bySubject[subject.id];
  return {
    ...subject,
    count: bucket.count,
    grades: [...bucket.grades.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([g, n]) => ({ g, label: gradeLabel(subject.id, g), stage: stageOf(g), n })),
    domains: [...bucket.domains.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([name, n]) => ({ name, n })),
  };
});

const built = new Date().toISOString();
const core = {
  v: 1,
  built,
  stats: {
    topics: topics.length,
    deps: deps.length,
    hard: deps.filter((d) => d[2] === 1).length,
    soft: deps.filter((d) => d[2] === 0).length,
    questions: qindex.total,
    standards: Object.keys(stdItems).length,
    subjects: subjects.length,
  },
  subjects,
  topics,
  deps,
  std: stdItems,
  stdSources,
  qindex: qindex.subjects,
};

fs.rmSync(PUBLIC, { recursive: true, force: true });
fs.mkdirSync(path.join(PUBLIC, 'data'), { recursive: true });
fs.mkdirSync(path.join(PUBLIC, 'assets'), { recursive: true });
fs.mkdirSync(path.join(PUBLIC, 'icons'), { recursive: true });

const coreText = JSON.stringify(core);
fs.writeFileSync(path.join(PUBLIC, 'data', 'core.json'), coreText);
console.log(`core.json: ${(Buffer.byteLength(coreText) / 1048576).toFixed(2)} MB · ${topics.length} 知识点`);

for (const subject of SUBJECTS) {
  const file = `data_questions_${subject.id}.json`;
  if (!fs.existsSync(path.join(ROOT, file))) continue;
  const questions = cleanQuestions(readJson(file));
  const text = JSON.stringify(questions);
  fs.writeFileSync(path.join(PUBLIC, 'data', `q-${subject.id}.json`), text);
  console.log(`q-${subject.id}.json: ${questions.length} 题 · ${(Buffer.byteLength(text) / 1024).toFixed(0)} KB`);
}

fs.writeFileSync(path.join(PUBLIC, 'data', 'meta.json'), JSON.stringify({
  name: '中小学知识图谱',
  version: 'open',
  built,
  stats: core.stats,
  subjects: subjects.map((s) => ({ id: s.id, name: s.name, color: s.color, count: s.count })),
}, null, 1));

const version = Date.now().toString(36);
let html = fs.readFileSync(path.join(SITE, 'index.html'), 'utf8');
html = html.replace('<title>中小学知识图谱</title>', '<title>知识图谱 K12 · 开源版</title>');
html = html.replace('<meta name="robots" content="noindex,nofollow">', '<meta name="robots" content="index,follow">\n<meta name="kg-public" content="1">');
html = html.replace('11 学科 · 4,234 个知识点 · 私有访问', '11 学科 · 4,234 个知识点 · 公开数据');
html = html.replace('口令由站点管理员提供 · 数据在浏览器本地解密', '公开数据 · 无需口令');
html = html.replace('assets/app.css', `assets/app.css?v=${version}`);
html = html.replace(
  '<script src="assets/app.js" defer></script>',
  `<script src="assets/app.js?v=${version}" defer></script>`,
);
fs.writeFileSync(path.join(PUBLIC, 'index.html'), html);

for (const [from, to] of [
  ['site/app.css', 'assets/app.css'],
  ['site/app.js', 'assets/app.js'],
  ['site/manifest.webmanifest', 'manifest.webmanifest'],
  ['site/robots.txt', 'robots.txt'],
]) {
  const src = path.join(ROOT, from);
  if (fs.existsSync(src)) fs.copyFileSync(src, path.join(PUBLIC, to));
}
if (fs.existsSync(path.join(SITE, 'icons'))) {
  fs.cpSync(path.join(SITE, 'icons'), path.join(PUBLIC, 'icons'), { recursive: true });
}
// 公开站允许搜索引擎收录（私有站保持 noindex）
fs.writeFileSync(path.join(PUBLIC, 'robots.txt'), 'User-agent: *\nAllow: /\n');

console.log('\n完成：public/');
console.log('本地预览：node serve-public.mjs');
