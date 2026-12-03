/* 中小学知识图谱 · 前端（公开版 / 私有版共用，无外部依赖） */
(() => {
  'use strict';

  // 公开版：由 public/index.html 的 <meta name="kg-public" content="1"> 标记
  const PUBLIC = Boolean(window.__KG_PUBLIC__)
    || (document.querySelector('meta[name="kg-public"]') || {}).content === '1';

  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const fmt = (n) => (n == null ? '—' : Number(n).toLocaleString('zh-CN'));
  const esc = (s) => String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

  const STAGES = { primary: '小学', junior: '初中', senior: '高中' };
  const STAGE_COLOR = { primary: '#0f9d8f', junior: '#3b6fd4', senior: '#b13bbf' };
  const TYPES = {
    conceptual: '概念', procedural: '方法', application: '应用',
    reasoning: '推理', modeling: '建模',
  };
  const QTYPE = { choice: '选择', numeric: '填空', short: '简答', self: '自评' };
  const DIFF = { basic: '基础', standard: '标准', challenge: '挑战', advanced: '进阶' };
  const CONF = { exact: '原文对应', inferred: '推断对应' };

  const state = {
    manifest: null,
    core: null,
    key: null,
    skillToken: '',
    view: 'home',
    filters: { subject: 'all', stage: 'all', grade: 'all', domain: 'all', q: '' },
    limit: 80,
    detail: null,
    graphId: null,
    graphZoom: 1,
    qcache: {},
    byId: new Map(),
    parents: new Map(),
    children: new Map(),
    qSubject: null,
  };

  /* ---------------- 基础工具 ---------------- */
  const local = {
    get(k) { try { return localStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); return true; } catch { return false; } },
    del(k) { try { localStorage.removeItem(k); } catch { /* ignore */ } },
  };
  const timeoutSignal = (ms) => (AbortSignal && AbortSignal.timeout ? AbortSignal.timeout(ms) : undefined);

  const b64ToU8 = (b64) => {
    const bin = atob(String(b64).replace(/-/g, '+').replace(/_/g, '/'));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  };
  const u8ToB64u = (u8) => {
    let s = '';
    for (let i = 0; i < u8.length; i++) s += String.fromCharCode(u8[i]);
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  };
  const stageOf = (g) => (g <= 6 ? 'primary' : g <= 9 ? 'junior' : 'senior');
  const subjectOf = (id) => state.core.subjects.find((s) => s.id === id) || { name: id, color: '#666', id };
  const gradeOf = (sub, g) => {
    const s = state.core.subjects.find((x) => x.id === sub);
    const gr = s && s.grades.find((x) => x.g === g);
    return gr || { g, label: `${g} 年级`, stage: stageOf(g) };
  };
  const fullGrade = (sub, t) => {
    const label = gradeOf(sub, t.g).label;
    return t.g <= 9 ? label + (t.s || '') : label;
  };

  let toastTimer = 0;
  function toast(msg) {
    const el = $('#toast');
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, 2200);
  }

  /* ---------------- IndexedDB 缓存 ---------------- */
  let dbPromise = null;
  function db() {
    if (!dbPromise) {
      dbPromise = new Promise((resolve) => {
        if (!('indexedDB' in window)) return resolve(null);
        const req = indexedDB.open('kg-cache', 1);
        req.onupgradeneeded = () => req.result.createObjectStore('kv');
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      });
    }
    return dbPromise;
  }
  async function idbGet(key) {
    const d = await db();
    if (!d) return null;
    return new Promise((resolve) => {
      try {
        const r = d.transaction('kv', 'readonly').objectStore('kv').get(key);
        r.onsuccess = () => resolve(r.result || null);
        r.onerror = () => resolve(null);
      } catch { resolve(null); }
    });
  }
  async function idbSet(key, val) {
    const d = await db();
    if (!d) return;
    return new Promise((resolve) => {
      try {
        const tx = d.transaction('kv', 'readwrite');
        tx.objectStore('kv').put(val, key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch { resolve(); }
    });
  }
  async function idbClear() {
    const d = await db();
    if (!d) return;
    try {
      const tx = d.transaction('kv', 'readwrite');
      tx.objectStore('kv').clear();
    } catch { /* ignore */ }
  }

  /* ---------------- 解密 ---------------- */
  async function decryptBytes(key, ivB64, buf) {
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: b64ToU8(ivB64) }, key, buf,
    );
    return new Uint8Array(plain);
  }
  async function gunzipJson(bytes) {
    if (typeof DecompressionStream === 'undefined') {
      throw new Error('这个浏览器版本太旧，请升级 Safari / Chrome 后再打开');
    }
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
    const text = await new Response(stream).text();
    return JSON.parse(text);
  }
  async function fetchData(name) {
    const meta = state.manifest.files[name];
    if (!meta) throw new Error('缺少数据文件：' + name);
    const url = `data/${name}.bin?v=${encodeURIComponent(state.manifest.built || '1')}`;
    const res = await fetch(url, { cache: 'no-cache', signal: timeoutSignal(90000) });
    if (!res.ok) throw new Error(`数据下载失败（HTTP ${res.status}）`);
    const buf = await res.arrayBuffer();
    return decryptBytes(state.key, meta.iv, buf);
  }

  async function loadCore() {
    const cacheKey = (PUBLIC ? 'public:' : 'core:') + state.manifest.built;
    let core = await idbGet(cacheKey);
    if (!core) {
      if (PUBLIC) {
        setLoading('正在加载 4,000+ 个知识点…');
        const res = await fetch(`data/core.json?v=${encodeURIComponent(state.manifest.built || '1')}`, {
          cache: 'no-cache', signal: timeoutSignal(90000),
        });
        if (!res.ok) throw new Error(`数据下载失败（HTTP ${res.status}）`);
        core = await res.json();
      } else {
        setLoading('正在下载并解密 4,000+ 个知识点…');
        const gz = await fetchData('core');
        setLoading('正在还原知识图谱…');
        core = await gunzipJson(gz);
      }
      await idbSet(cacheKey, core);
    }
    state.core = core;
    indexData();
  }

  function indexData() {
    const { topics, deps } = state.core;
    state.byId = new Map(topics.map((t) => [t.i, t]));
    state.parents = new Map();
    state.children = new Map();
    for (const [a, b, hard, reason] of deps) {
      if (!state.parents.has(a)) state.parents.set(a, []);
      if (!state.children.has(b)) state.children.set(b, []);
      state.parents.get(a).push({ id: b, hard: !!hard, reason });
      state.children.get(b).push({ id: a, hard: !!hard, reason });
    }
    for (const t of topics) {
      t._s = `${t.n} ${t.desc} ${t.c} ${t.d} ${t.i}`.toLowerCase();
      t._stage = stageOf(t.g);
    }
    skillInit();
  }

  async function loadQuestions(subject) {
    if (state.qcache[subject]) return state.qcache[subject];
    if (PUBLIC) {
      const res = await fetch(`data/q-${subject}.json?v=${encodeURIComponent(state.manifest.built || '1')}`, {
        cache: 'no-cache', signal: timeoutSignal(90000),
      });
      if (!res.ok) return [];
      const list = await res.json();
      state.qcache[subject] = list;
      return list;
    }
    if (!state.manifest.files['q-' + subject]) return [];
    const gz = await fetchData('q-' + subject);
    const list = await gunzipJson(gz);
    state.qcache[subject] = list;
    return list;
  }

  /* ---------------- 启动 / 解锁 ---------------- */
  function setLoading(text) {
    $('#lock').hidden = true;
    $('#app').hidden = true;
    $('#loading').hidden = false;
    $('#loading-text').textContent = text || '正在加载…';
  }
  function showLock(msg = '', pwd = '') {
    $('#loading').hidden = true;
    $('#app').hidden = true;
    $('#lock').hidden = false;
    $('#lock-error').textContent = msg;
    if (pwd) $('#lock-pwd').value = pwd;
    setTimeout(() => $('#lock-pwd').focus(), 60);
  }

  async function unlockWithRaw(raw, { persist = true } = {}) {
    state.key = await crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['decrypt', 'encrypt']);
    try {
      const digest = await crypto.subtle.digest('SHA-256', raw);
      state.skillToken = u8ToB64u(new Uint8Array(digest));
    } catch {
      state.skillToken = '';
    }
    setLoading('正在解密数据…');
    await loadCore();
    if (persist) local.set('kg.key', u8ToB64u(raw));
    else local.del('kg.key');
    startApp();
  }

  async function unlockWithPassword(password, { persist = true } = {}) {
    const m = state.manifest;
    const base = await crypto.subtle.importKey(
      'raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey'],
    );
    const kek = await crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt: b64ToU8(m.salt), iterations: m.iter, hash: 'SHA-256' },
      base, { name: 'AES-GCM', length: 256 }, false, ['decrypt'],
    );
    let raw;
    try {
      raw = new Uint8Array(await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: b64ToU8(m.wrap.iv) }, kek, b64ToU8(m.wrap.ct),
      ));
    } catch {
      throw new Error('口令不正确');
    }
    await unlockWithRaw(raw, { persist });
  }

  function startApp() {
    $('#lock').hidden = true;
    $('#loading').hidden = true;
    $('#app').hidden = false;
    if (!location.hash || location.hash === '#k' || location.hash === '#') {
      history.replaceState(null, '', location.pathname + '#/');
    }
    route();
  }

  function applyPublicAbout() {
    const body = $('.about-body');
    if (!body) return;
    body.innerHTML = `
      <p><b>中小学 11 学科知识图谱</b>：4,234 个知识点、6,671 条先修关系、17,104 道题；对齐国家课程标准与人教版 / 统编版教材，含沪教版等版本映射。这是公开的开源版本。</p>
      <h3>怎么用</h3>
      <ul>
        <li><b>技能树</b>：先选学科和年级。点卡片点亮知识点；先修没完成的卡片会锁住。完成本年级 25% 自动解锁下一年级。</li>
        <li><b>浏览</b>：按关键词、学科、年级筛选，点开知识点看详情和题库。</li>
        <li><b>图谱</b>：查看知识点之间的先修关系，点节点继续展开。</li>
        <li><b>进度</b>：技能树右上角「进度」可以看统计、导出/导入进度码、清空进度。</li>
      </ul>
      <p>不用注册也能用：进度默认只保存在本机浏览器。需要跨设备时，点右上角「同步」生成一串同步码，在另一台设备输入同一串码即可继续。服务器只保存加密后的进度密文，同步码不会上传。</p>
      <p>代码以 <b>MIT</b> 许可开源；知识点数据来自开源项目
        <a href="https://github.com/xiaoyang111222/cn-math-taxonomy" target="_blank" rel="noopener">cn-math-taxonomy</a>
        （作者 肖杨），按 <b>CC BY-NC 4.0</b> 许可使用，仅限非商业用途并保留署名。</p>
      <dl class="kv">
        <dt>数据构建</dt><dd>${esc((state.manifest.built || '').slice(0, 10).replace(/-/g, '/') || '—')}</dd>
        <dt>版本</dt><dd>开源版 · 公开数据</dd>
      </dl>
      <p class="fine">项目地址：<a href="https://github.com/xfhrv/k12-knowledge-graph" target="_blank" rel="noopener">github.com/xfhrv/k12-knowledge-graph</a></p>`;
  }

  async function initPublic() {
    try {
      setLoading('正在加载公开数据…');
      const res = await fetch('data/meta.json', { cache: 'no-cache' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      state.manifest = await res.json();
      await loadCore();
      applyPublicAbout();
      syncInit();
      $('#lock').hidden = true;
      $('#loading').hidden = true;
      $('#app').hidden = false;
      if (!location.hash || location.hash === '#') {
        history.replaceState(null, '', location.pathname + location.search + '#/');
      }
      route();
    } catch (err) {
      $('#loading').hidden = true;
      $('#lock').hidden = false;
      const card = $('.lock-card');
      if (card) {
        card.innerHTML = `<h1>加载失败</h1>
          <p class="lock-sub">${esc(err.message || '公开数据加载失败，请刷新重试')}</p>
          <a class="btn primary block" href="">刷新重试</a>`;
      }
    }
  }

  async function init() {
    if (PUBLIC) { await initPublic(); return; }
    try {
      const res = await fetch('data/manifest.json', { cache: 'no-cache' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      state.manifest = await res.json();
    } catch {
      showLock('页面资源加载失败，请刷新重试');
      return;
    }
    const aboutBuilt = $('#about-built');
    if (aboutBuilt) aboutBuilt.textContent = state.manifest.built
      ? state.manifest.built.slice(0, 10).replace(/-/g, '/')
      : '—';
    const subLine = $('#lock-sub');
    if (subLine && state.manifest.stats) {
      subLine.textContent = `${state.manifest.stats.subjects} 学科 · ${fmt(state.manifest.stats.topics)} 个知识点 · 私有访问`;
    }

    // 私钥链接 / 口令链接
    const hash = location.hash || '';
    let rawKey = null;
    let prefill = '';
    if (hash.startsWith('#k=')) {
      try { rawKey = b64ToU8(hash.slice(3)); } catch { rawKey = null; }
      history.replaceState(null, '', location.pathname + location.search + '#/');
    } else if (hash.startsWith('#p=')) {
      prefill = decodeURIComponent(hash.slice(3));
      history.replaceState(null, '', location.pathname + location.search + '#/');
    }
    const qp = new URLSearchParams(location.search);
    if (!prefill && qp.get('t')) prefill = qp.get('t');
    if (!prefill && qp.get('p')) prefill = qp.get('p');

    if (rawKey) {
      try { await unlockWithRaw(rawKey, { persist: true }); return; }
      catch { showLock('私钥链接无效，请向管理员索取新链接'); return; }
    }
    const saved = local.get('kg.key');
    if (saved) {
      try { await unlockWithRaw(b64ToU8(saved), { persist: true }); return; }
      catch { local.del('kg.key'); }
    }
    showLock('', prefill);
  }

  $('#lock-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const pwd = $('#lock-pwd').value.trim().toUpperCase();
    if (!pwd) { $('#lock-error').textContent = '请输入口令'; return; }
    const remember = $('#lock-remember').checked;
    $('#lock-go').disabled = true;
    $('#lock-go').textContent = '正在验证…';
    setLoading('正在校验口令…');
    try {
      await unlockWithPassword(pwd, { persist: remember });
    } catch (err) {
      $('#lock-go').disabled = false;
      $('#lock-go').textContent = '进入';
      showLock(err.message === '口令不正确' ? '口令不正确，请重试' : ('打开失败：' + err.message), pwd);
    }
  });

  /* ---------------- 路由 ---------------- */
  function go(hash) {
    if (location.hash === hash) route();
    else location.hash = hash;
  }

  function showView(name) {
    for (const v of ['home', 'browse', 'graph', 'skill']) $('#view-' + v).hidden = v !== name;
    $$('#tabs a, .tabbar a').forEach((a) => {
      if (a.dataset.nav === name) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    });
  }

  window.addEventListener('hashchange', () => { if (state.core) route(); });

  function route() {
    const h = decodeURIComponent(location.hash || '#/');
    if (!h.startsWith('#/skill')) {
      if (!$('#skill-sheet').hidden) skillCloseNode();
      if (!$('#skill-dialog').hidden) {
        $('#skill-dialog').hidden = true;
        document.body.style.overflow = '';
      }
    }
    if (h.startsWith('#/t/')) {
      const id = h.slice(4);
      if (!state.view) state.view = 'browse';
      showView(state.view === 'detail' ? 'browse' : state.view);
      openDetail(id, { fromRoute: true });
      return;
    }
    closeSheetDom();
    state.detail = null;
    if (h.startsWith('#/skill')) {
      const parts = h.split('/').slice(2);
      skillSwitchFromRoute(parts);
      return;
    }
    if (h.startsWith('#/g/')) {
      state.graphId = h.slice(4);
      state.view = 'graph';
      showView('graph');
      renderGraph();
      return;
    }
    if (h === '#/browse' || h.startsWith('#/browse?')) {
      state.view = 'browse';
      showView('browse');
      renderBrowse();
      return;
    }
    if (h === '#/graph') {
      state.graphId = null;
      state.view = 'graph';
      showView('graph');
      renderGraph();
      return;
    }
    state.view = 'skill';
    skillSwitchFromRoute([]);
  }

  /* ---------------- 首页 ---------------- */
  function renderHome() {
    const c = state.core;
    const s = c.stats;
    const subjects = c.subjects.filter((x) => x.count > 0);
    const cards = subjects.map((sub) => {
      const gs = sub.grades;
      const span = gs.length ? `${gs[0].label} – ${gs[gs.length - 1].label}` : '';
      return `<button class="subject-card" data-subject="${sub.id}">
        <div class="sc-top">
          <span class="sc-char" style="background:${esc(sub.color)}">${esc(sub.short)}</span>
          <span class="sc-count">${fmt(sub.count)} 点</span>
        </div>
        <b>${esc(sub.name)}</b>
        <span class="sc-grades">${esc(span)} · ${gs.length} 个册次</span>
      </button>`;
    }).join('');

    $('#view-home').innerHTML = `
      <section class="hero">
        <div class="eyebrow">K12 KNOWLEDGE GRAPH · 私有访问</div>
        <h1>把 11 门课，<br>织成一张可以走的地图。<small>知识点 · 先修关系 · 课标对应 · 配套题目</small></h1>
        <p class="lead">从小学到高中，${fmt(s.topics)} 个知识点与 ${fmt(s.deps)} 条先修关系连成一张图。找一个知识点，就能看见它需要什么、又通向哪里。</p>
        <form class="searchbar" id="home-search">
          <span aria-hidden="true">⌕</span>
          <input id="home-q" type="search" placeholder="搜知识点，例如「一元二次方程」「虚拟语气」" autocomplete="off" enterkeyhint="search">
          <button class="btn primary" type="submit">搜索</button>
        </form>
      </section>

      <div class="stats">
        <div class="stat"><b>${fmt(s.topics)}</b><span>知识点 · ${fmt(s.subjects)} 学科</span></div>
        <div class="stat"><b>${fmt(s.deps)}</b><span>先修关系 · 硬 ${fmt(s.hard)}</span></div>
        <div class="stat"><b>${fmt(s.questions)}</b><span>配套题目</span></div>
        <div class="stat"><b>${fmt(s.standards)}</b><span>课标条目（数学全文）</span></div>
      </div>

      <a class="tree-cta" href="#/skill">
        <span class="tc-icon" aria-hidden="true">
          <svg viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
            <path d="M16 27v-8M16 19l-7-5m7 5 7-5M9 14V6m14 8V6"/><circle cx="9" cy="5" r="2.4"/><circle cx="23" cy="5" r="2.4"/><circle cx="16" cy="27" r="2.4"/>
          </svg>
        </span>
        <span class="tc-text"><b>知识技能树</b><span>按年级一步一步点亮知识点${SKILL.mastered.size ? ` · 已掌握 ${fmt(SKILL.mastered.size)} 个` : ''}</span></span>
        <span class="tc-go">开始升级 <i>→</i></span>
      </a>

      <div class="section-head"><h2>按学科进入</h2><span>共 ${fmt(s.topics)} 个知识点</span></div>
      <div class="subject-grid">${cards}</div>

      <div class="home-note">
        <b>怎么用：</b>「技能树」按年级一步一步点亮知识点，进度自动保存在本机；「浏览」按学科、学段、年级和领域筛选；打开任意知识点，可以看掌握标准、课标条目、诊断题与配套练习，以及「先修 / 被依赖」关系。
        点「图谱」把它周围的路径画出来 —— 实线是必须掌握的硬先修，虚线是建议的软先修。
      </div>
    `;
  }

  /* ---------------- 浏览 ---------------- */
  function filteredTopics() {
    const f = state.filters;
    const q = f.q.trim().toLowerCase();
    const out = [];
    for (const t of state.core.topics) {
      if (f.subject !== 'all' && t.sub !== f.subject) continue;
      if (f.stage !== 'all' && t._stage !== f.stage) continue;
      if (f.grade !== 'all' && t.g !== Number(f.grade)) continue;
      if (f.domain !== 'all' && t.d !== f.domain) continue;
      if (q && !t._s.includes(q)) continue;
      out.push(t);
    }
    return out;
  }

  function renderBrowse() {
    const c = state.core;
    const f = state.filters;
    const subject = f.subject === 'all' ? null : c.subjects.find((s) => s.id === f.subject);
    const subjects = c.subjects.filter((s) => s.count > 0);

    const subjChips = [`<button class="chip" data-filter="subject" data-value="all" aria-pressed="${f.subject === 'all'}">全部学科</button>`]
      .concat(subjects.map((s) => `<button class="chip" data-filter="subject" data-value="${s.id}" aria-pressed="${f.subject === s.id}"><span class="dot" style="background:${esc(s.color)}"></span>${esc(s.name)}</button>`))
      .join('');

    const stageAvailable = (() => {
      if (!subject) return ['primary', 'junior', 'senior'];
      const set = new Set(subject.grades.map((g) => g.stage));
      return ['primary', 'junior', 'senior'].filter((st) => set.has(st));
    })();
    const stageChips = [`<button class="chip" data-filter="stage" data-value="all" aria-pressed="${f.stage === 'all'}">全部学段</button>`]
      .concat(stageAvailable.map((st) => `<button class="chip" data-filter="stage" data-value="${st}" aria-pressed="${f.stage === st}">${STAGES[st]}</button>`))
      .join('');

    let gradeChips = '';
    if (subject) {
      const grades = subject.grades.filter((g) => f.stage === 'all' || g.stage === f.stage);
      gradeChips = `<div class="chips">${[`<button class="chip" data-filter="grade" data-value="all" aria-pressed="${f.grade === 'all'}">全部册次</button>`]
        .concat(grades.map((g) => `<button class="chip" data-filter="grade" data-value="${g.g}" aria-pressed="${f.grade === String(g.g)}">${esc(g.label)}</button>`))
        .join('')}</div>`;
    }

    let domainChips = '';
    if (subject) {
      const domains = subject.domains;
      domainChips = `<div class="chips">${[`<button class="chip" data-filter="domain" data-value="all" aria-pressed="${f.domain === 'all'}">全部领域</button>`]
        .concat(domains.map((d) => `<button class="chip" data-filter="domain" data-value="${esc(d.name)}" aria-pressed="${f.domain === d.name}">${esc(d.name)}<span class="muted" style="font-size:10.5px;margin-left:4px">${d.n}</span></button>`))
        .join('')}</div>`;
    }

    $('#view-browse').innerHTML = `
      <div class="browse-tools">
        <form class="searchbar" id="browse-search">
          <span aria-hidden="true">⌕</span>
          <input id="browse-q" type="search" placeholder="在当前范围内搜索" value="${esc(f.q)}" autocomplete="off" enterkeyhint="search">
        </form>
        <div class="chips">${subjChips}</div>
        <div class="chips">${stageChips}</div>
        ${gradeChips}
        ${domainChips}
        <div class="filters-line">
          <span id="browse-count"></span>
          <button id="browse-reset" type="button">重置筛选</button>
        </div>
      </div>
      <div id="browse-list"></div>
    `;
    renderBrowseList();
  }

  function renderBrowseList() {
    const list = filteredTopics();
    const total = list.length;
    const shown = Math.min(state.limit, total);
    const parts = [];
    let lastKey = '';
    for (let i = 0; i < shown; i++) {
      const t = list[i];
      const key = `${t.sub}|${t.g}|${t.c}`;
      if (key !== lastKey) {
        if (lastKey) parts.push('</div>');
        const sub = subjectOf(t.sub);
        parts.push(`<div class="group"><div class="ghead"><b>${esc(t.c)}</b><span>${fmt(list.filter((x) => x.sub === t.sub && x.g === t.g && x.c === t.c).length)}</span></div>`);
        lastKey = key;
      }
      parts.push(`<button class="trow" data-topic="${esc(t.i)}">
        <span class="t-main">
          <span class="t-name">${esc(t.n)}</span>
          <span class="t-sub">${esc(t.d)} · ${esc(TYPES[t.y] || t.y)}</span>
        </span>
        <span class="t-meta">${esc(t.d)} · ${esc(TYPES[t.y] || t.y)}</span>
        <span class="arrow">›</span>
      </button>`);
    }
    if (lastKey) parts.push('</div>');

    const countEl = $('#browse-count');
    if (countEl) countEl.textContent = total ? `共 ${fmt(total)} 个知识点` : '没有匹配的知识点';

    let html = parts.join('');
    if (!total) {
      html = `<div class="empty"><b>没有找到</b>换个关键词，或把筛选条件放宽一些。</div>`;
    } else if (total > shown) {
      html += `<div class="more"><button class="btn" id="browse-more">显示更多（还有 ${fmt(total - shown)} 个）</button></div>`;
    }
    const el = $('#browse-list');
    if (el) el.innerHTML = html;
  }

  function resetFilters() {
    state.filters = { subject: 'all', stage: 'all', grade: 'all', domain: 'all', q: '' };
    state.limit = 80;
    renderBrowse();
  }

  /* ---------------- 详情 ---------------- */
  function relationChip(rel, dir) {
    const t = state.byId.get(rel.id);
    if (!t) return '';
    const mark = `<span class="mark ${rel.hard ? 'hard' : 'soft'}">${rel.hard ? '●' : '○'}</span>`;
    return `<button class="rel-chip" data-rel="${esc(rel.id)}" title="${esc(rel.hard ? '硬先修' : '软先修')}：${esc(rel.reason || '')}">${mark}${esc(t.n)}</button>`;
  }

  function openDetail(id, { fromRoute = false } = {}) {
    const t = state.byId.get(id);
    if (!t) { toast('找不到这个知识点'); return; }
    state.detail = id;
    const sub = subjectOf(t.sub);
    const grade = gradeOf(t.sub, t.g);
    const parents = (state.parents.get(id) || []).slice().sort((a, b) => b.hard - a.hard);
    const children = (state.children.get(id) || []).slice().sort((a, b) => b.hard - a.hard);
    const std = t.std || [];
    const stdSource = state.core.stdSources && state.core.stdSources[t.sub];

    const mc = (t.mc || []).map((x) => `<li>${esc(x)}</li>`).join('');
    const stdHtml = std.length ? std.map(([sid, conf, note]) => {
      const item = state.core.std && state.core.std[sid];
      const body = item && item.t ? esc(item.t) : (note ? esc(note) : '（本数据集未收录该条课标全文，可到开源仓库按编号查看）');
      const page = item && item.p ? `<span class="muted" style="font-size:11.5px"> · ${esc(item.p)}</span>` : '';
      return `<div class="std-item"><code>${esc(sid)}${conf ? ' · ' + esc(CONF[conf] || conf) : ''}${page}</code>${body}</div>`;
    }).join('') : '<p class="muted" style="font-size:13px">这个知识点没有单独对应课标条目。</p>';

    const dq = t.dq ? `<div class="qcard" data-q>
        <div class="q-type">诊断题</div>
        <div class="q">${esc(t.dq[0])}</div>
        <button class="reveal" data-reveal>显示答案</button>
        <div class="answer">${esc(t.dq[1])}</div>
      </div>` : '';

    $('#sheet-kicker').textContent = `${sub.name} · ${fullGrade(t.sub, t)} · ${t.d}`;
    $('#sheet-title').textContent = t.n;
    $('#sheet-body').innerHTML = `
      <div class="meta-chips">
        <span class="subject" style="background:${esc(sub.color)}">${esc(sub.name)}</span>
        <span>${esc(fullGrade(t.sub, t))}</span>
        <span>${esc(t.d)}</span>
        <span>${esc(TYPES[t.y] || t.y)}</span>
      </div>
      <p class="detail-desc">${esc(t.desc || '暂无描述。')}</p>

      ${mc ? `<section class="detail-sec"><h3>掌握标准</h3><ul class="mc">${mc}</ul></section>` : ''}

      ${dq ? `<section class="detail-sec"><h3>诊断一下</h3>${dq}</section>` : ''}

      <section class="detail-sec"><h3>配套练习</h3><div id="detail-qs" class="muted" style="font-size:13px">正在加载题目…</div></section>

      <section class="detail-sec"><h3>先修（需要先会）</h3>
        ${parents.length ? `<div class="chip-list">${parents.map((r) => relationChip(r, 'up')).join('')}</div>` : '<p class="muted" style="font-size:13px">没有记录先修关系，可以作为起点。</p>'}
      </section>

      <section class="detail-sec"><h3>被依赖（学会它之后）</h3>
        ${children.length ? `<div class="chip-list">${children.map((r) => relationChip(r, 'down')).join('')}</div>` : '<p class="muted" style="font-size:13px">暂时没有后续知识点指向它。</p>'}
      </section>

      <section class="detail-sec"><h3>课程标准</h3>
        <p class="fine">${esc(stdSource ? stdSource.title : `${sub.name} · 国家课程标准`)}</p>
        ${stdHtml}
      </section>

      <div class="detail-actions">
        <button class="btn primary" data-graph="${esc(t.i)}">看学习路径图</button>
        <button class="btn" data-copy="${esc(t.i)}">复制链接</button>
      </div>
      <button class="skill-jump" data-skill-jump="${esc(t.i)}">在技能树里点亮这个知识点 →</button>
      <p class="fine" style="margin-top:14px">知识点编号 ${esc(t.i)} · 教材位置：${esc(t.c)}</p>
    `;
    $('#sheet').hidden = false;
    document.body.style.overflow = 'hidden';

    loadQuestions(t.sub).then((list) => {
      if (state.detail !== id) return;
      const qs = (list || []).filter((q) => q.t === id);
      const box = $('#detail-qs');
      if (!box) return;
      if (!qs.length) {
        box.innerHTML = '<p class="muted" style="font-size:13px;margin:0">这个知识点暂时没有配套题目。</p>';
        return;
      }
      const filtered = t.dq ? qs.filter((q) => q.p !== t.dq[0]) : qs;
      if (!filtered.length && t.dq) {
        box.innerHTML = '<p class="muted" style="font-size:13px;margin:0">这个知识点只有上面的诊断题。</p>';
        return;
      }
      box.className = '';
      box.innerHTML = filtered.map((q) => {
        const choices = q.o ? `<ol type="A">${q.o.map((c) => `<li>${esc(c[1])}</li>`).join('')}</ol>` : '';
        let ans = q.a;
        if (q.o) {
          const hit = q.o.find((c) => c[0] === q.a);
          if (hit) ans = `${q.a}. ${hit[1]}`;
        }
        return `<div class="qcard">
          <div class="q-type">${esc(QTYPE[q.y] || q.y)} · ${esc(DIFF[q.d] || q.d)}</div>
          <div class="q">${esc(q.p)}</div>
          ${choices}
          <button class="reveal" data-reveal>显示答案</button>
          <div class="answer">${esc(ans)}${q.e ? `<div class="explain">${esc(q.e)}</div>` : ''}</div>
        </div>`;
      }).join('');
    }).catch(() => {
      const box = $('#detail-qs');
      if (box) box.textContent = '题目加载失败，请检查网络后重试。';
    });
  }

  function closeSheetDom() {
    $('#sheet').hidden = true;
    document.body.style.overflow = '';
  }

  function closeDetail() {
    state.detail = null;
    closeSheetDom();
    const back = state.view === 'graph' && state.graphId
      ? '#/g/' + state.graphId
      : '#/' + (state.view === 'home' ? '' : state.view);
    history.replaceState(null, '', back);
    route();
  }

  /* ---------------- 图谱 ---------------- */
  function collectRelated(id, dir, maxDepth, maxNodes) {
    const levels = new Map();
    const queue = [{ id, depth: 0 }];
    const seen = new Set([id]);
    while (queue.length) {
      const { id: cur, depth } = queue.shift();
      if (depth >= maxDepth) continue;
      const rels = (dir === 'up' ? state.parents : state.children).get(cur) || [];
      for (const r of rels) {
        if (seen.has(r.id)) continue;
        seen.add(r.id);
        levels.set(r.id, depth + 1);
        if (levels.size >= maxNodes) return levels;
        queue.push({ id: r.id, depth: depth + 1 });
      }
    }
    return levels;
  }

  function graphEmptyHtml() {
    const subjects = state.core.subjects.filter((s) => s.count > 0);
    const picks = subjects.slice(0, 6).map((s) => {
      const t = state.core.topics.find((x) => x.sub === s.id && (state.parents.get(x.i) || []).length > 0);
      return t ? `<button class="chip" data-graph="${esc(t.i)}">${esc(s.name)} · ${esc(t.n)}</button>` : '';
    }).join('');
    return `
      <div class="graph-empty">
        <svg width="72" height="72" viewBox="0 0 72 72" fill="none" stroke="currentColor" stroke-width="2">
          <circle cx="36" cy="16" r="7"/><circle cx="15" cy="50" r="7"/><circle cx="57" cy="50" r="7"/>
          <path d="M36 23v10M32 33l-12 10M40 33l12 10"/><circle cx="36" cy="39" r="5"/>
        </svg>
        <h2 class="serif" style="font-size:22px;margin:0 0 8px">先选一个知识点</h2>
        <p>图谱会画出它向上 3 层的先修链、向下 1 层的后继；点是节点就能继续走。</p>
        <form class="searchbar" id="graph-search" style="max-width:460px;margin:0 auto 16px">
          <span aria-hidden="true">⌕</span>
          <input id="graph-q" type="search" placeholder="搜索知识点…" autocomplete="off">
        </form>
        <div id="graph-suggest" class="chip-list" style="justify-content:center">${picks}</div>
      </div>`;
  }

  function renderGraph() {
    const el = $('#view-graph');
    const id = state.graphId;
    if (!id) { el.innerHTML = graphEmptyHtml(); return; }
    const t = state.byId.get(id);
    if (!t) { el.innerHTML = graphEmptyHtml(); return; }

    const up = collectRelated(id, 'up', 3, 26);
    const down = collectRelated(id, 'down', 1, 16);
    const nodes = [{ id, level: 0 }];
    for (const [nid, d] of up) nodes.push({ id: nid, level: -d });
    for (const [nid, d] of down) nodes.push({ id: nid, level: d });

    const NW = 156; const NH = 62; const GX = 46; const GY = 8; const PAD = 22;
    const levels = new Map();
    for (const n of nodes) {
      if (!levels.has(n.level)) levels.set(n.level, []);
      levels.get(n.level).push(n);
    }
    for (const arr of levels.values()) arr.sort((a, b) => (state.byId.get(a.id).k - state.byId.get(b.id).k));
    const levelKeys = [...levels.keys()].sort((a, b) => a - b);
    const minLevel = levelKeys[0];
    const maxRows = Math.max(...levelKeys.map((l) => levels.get(l).length));
    const height = PAD * 2 + maxRows * NH + (maxRows - 1) * GY;
    const width = PAD * 2 + levelKeys.length * NW + (levelKeys.length - 1) * GX;

    const pos = new Map();
    levelKeys.forEach((lv, ci) => {
      const arr = levels.get(lv);
      const x = PAD + ci * (NW + GX);
      const colH = arr.length * NH + (arr.length - 1) * GY;
      const off = (height - colH) / 2;
      arr.forEach((n, ri) => {
        pos.set(n.id, { x, y: off + ri * (NH + GY), t: state.byId.get(n.id) });
      });
    });

    const edges = [];
    const edgeSeen = new Set();
    for (const n of nodes) {
      const rels = state.parents.get(n.id) || [];
      for (const r of rels) {
        if (!pos.has(r.id)) continue;
        const a = pos.get(r.id); const b = pos.get(n.id);
        if (!a || !b || a === b) continue;
        const key = r.id + '>' + n.id;
        if (edgeSeen.has(key)) continue;
        edgeSeen.add(key);
        edges.push({ from: a, to: b, hard: r.hard });
      }
    }

    const svgEdges = edges.map((e) => {
      const x1 = e.from.x + NW; const y1 = e.from.y + NH / 2;
      const x2 = e.to.x; const y2 = e.to.y + NH / 2;
      const mx = (x1 + x2) / 2;
      const color = e.hard ? '#0f766e' : '#9aa39e';
      return `<path d="M${x1} ${y1} C${mx} ${y1}, ${mx} ${y2}, ${x2 - 6} ${y2}" fill="none" stroke="${color}" stroke-width="${e.hard ? 1.8 : 1.4}" ${e.hard ? '' : 'stroke-dasharray="5 4"'} marker-end="url(#${e.hard ? 'arrowHard' : 'arrowSoft'})" opacity=".85"/>`;
    }).join('');

    const nodesHtml = nodes.map((n) => {
      const p = pos.get(n.id);
      const nt = p.t;
      const sub = subjectOf(nt.sub);
      const grade = gradeOf(nt.sub, nt.g);
      return `<button class="gnode stage-${stageOf(nt.g)} ${n.id === id ? 'current' : ''}" data-graph="${esc(n.id)}"
        style="left:${p.x}px;top:${p.y}px" title="${esc(nt.n)}">
        <div class="name">${esc(nt.n)}</div>
        <div class="meta">${esc(sub.name)} · ${esc(grade.label)}${nt.g <= 9 ? esc(nt.s || '') : ''} · ${esc(nt.d)}</div>
      </button>`;
    }).join('');

    const upList = [...up.keys()].map((nid) => `<button class="rel-chip" data-graph="${esc(nid)}">${esc(state.byId.get(nid).n)}</button>`).join('');
    const downList = [...down.keys()].map((nid) => `<button class="rel-chip" data-graph="${esc(nid)}">${esc(state.byId.get(nid).n)}</button>`).join('');
    const sub = subjectOf(t.sub);
    const grade = gradeOf(t.sub, t.g);

    el.innerHTML = `
      <div class="graph-head">
        <div style="flex:1;min-width:0">
          <div class="kicker">${esc(sub.name)} · ${esc(fullGrade(t.sub, t))} · ${esc(t.d)}</div>
          <h1>${esc(t.n)}</h1>
          <p>${esc(t.c)}</p>
        </div>
        <button class="btn" data-topic="${esc(t.i)}">看详情</button>
      </div>
      <div class="graph-card">
        <div class="graph-toolbar">
          <span>先修 ${up.size} 个 · 后继 ${down.size} 个</span>
          <span class="graph-hint">· 左右拖动看图</span>
          <span class="spacer"></span>
          <button class="icon-btn" data-zoom="out" aria-label="缩小">−</button>
          <button class="icon-btn" data-zoom="in" aria-label="放大">＋</button>
          <button class="icon-btn" data-zoom="fit" aria-label="适配宽度">⤢</button>
        </div>
        <div class="graph-wrap" id="graph-wrap">
          <div class="graph-stage" id="graph-stage" data-w="${width}" data-h="${height}" style="width:${width}px;height:${height}px">
            <svg class="graph-edge" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
              <defs>
                <marker id="arrowHard" markerWidth="9" markerHeight="9" refX="7" refY="4.5" orient="auto">
                  <path d="M0 0 L9 4.5 L0 9 z" fill="#0f766e"/>
                </marker>
                <marker id="arrowSoft" markerWidth="9" markerHeight="9" refX="7" refY="4.5" orient="auto">
                  <path d="M0 0 L9 4.5 L0 9 z" fill="#9aa39e"/>
                </marker>
              </defs>
              ${svgEdges}
            </svg>
            ${nodesHtml}
          </div>
        </div>
        <div class="legend">
          <span><i style="background:${STAGE_COLOR.primary}"></i>小学</span>
          <span><i style="background:${STAGE_COLOR.junior}"></i>初中</span>
          <span><i style="background:${STAGE_COLOR.senior}"></i>高中</span>
          <span><span style="display:inline-block;width:18px;border-top:2px solid #0f766e;vertical-align:3px;margin-right:4px"></span>硬先修</span>
          <span><span class="dash"></span>软先修</span>
        </div>
      </div>
      <div class="detail-sec"><h3>直接先修</h3>${upList ? `<div class="chip-list">${upList}</div>` : '<p class="muted" style="font-size:13px">没有记录先修关系。</p>'}</div>
      <div class="detail-sec"><h3>指向它的后续</h3>${downList ? `<div class="chip-list">${downList}</div>` : '<p class="muted" style="font-size:13px">暂时没有。</p>'}</div>
    `;

    const wrap = $('#graph-wrap');
    const stage = $('#graph-stage');
    const maxH = Math.min(560, Math.max(320, window.innerHeight * 0.62));
    wrap.style.height = Math.min(maxH, Math.max(220, height + 10)) + 'px';
    state.graphZoom = 1;
    const cp = pos.get(id);
    applyZoom(stage, wrap, 1, cp);
    attachGraphPan(wrap);
  }

  function applyZoom(stage, wrap, zoom, focus) {
    if (!stage) return;
    state.graphZoom = Math.max(0.45, Math.min(1.6, zoom));
    stage.style.zoom = state.graphZoom;
    if (focus && focus.x != null) {
      requestAnimationFrame(() => {
        const nx = 156 * state.graphZoom;
        const px = window.innerWidth < 720 ? 0.34 : 0.5;
        const cx = focus.x * state.graphZoom + nx / 2;
        const cy = focus.y * state.graphZoom + (62 * state.graphZoom) / 2;
        wrap.scrollLeft = Math.max(0, cx - wrap.clientWidth * px);
        wrap.scrollTop = Math.max(0, cy - wrap.clientHeight / 2);
      });
    }
  }

  function attachGraphPan(wrap) {
    let down = false; let sx = 0; let sy = 0; let sl = 0; let st = 0;
    wrap.addEventListener('pointerdown', (e) => {
      if (e.target.closest('.gnode')) return;
      down = true; sx = e.clientX; sy = e.clientY; sl = wrap.scrollLeft; st = wrap.scrollTop;
      wrap.setPointerCapture(e.pointerId);
    });
    wrap.addEventListener('pointermove', (e) => {
      if (!down) return;
      wrap.scrollLeft = sl - (e.clientX - sx);
      wrap.scrollTop = st - (e.clientY - sy);
    });
    const up = () => { down = false; };
    wrap.addEventListener('pointerup', up);
    wrap.addEventListener('pointercancel', up);
  }

  /* ---------------- 技能树 ---------------- */
  const SKILL_LS = PUBLIC ? 'kg.public.skill.v1' : 'kg.skill.v1';
  const SKILL_IDB = PUBLIC ? 'public-progress' : 'progress';
  const SKILL_GATE = 0.25;
  const SKILL_MAX_COL = 13;
  const SKILL_COL_W = 212;
  const SKILL_COL_GAP = 28;
  const SKILL_NODE_W = 188;
  const SKILL_NODE_H = 44;
  const SKILL_NODE_GAP = 8;
  const SKILL_HEAD = 96;
  const SKILL_PAD = 16;
  const SKILL_DOMAIN_COLORS = ['#0f766e', '#2563eb', '#b45309', '#7c3aed', '#be123c', '#0891b2', '#4d7c0f', '#9333ea'];
  const SKILL_TYPE_W = { conceptual: 10, procedural: 14, application: 14, reasoning: 18, modeling: 22 };
  const SKILL_LEVELS = [
    { min: 20, name: '大师' }, { min: 15, name: '精通' }, { min: 10, name: '熟练' },
    { min: 6, name: '进阶' }, { min: 3, name: '学徒' }, { min: 1, name: '启蒙' },
  ];
  const SKILL_ICONS = {
    check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12.5 9.5 18 20 6.5"/></svg>',
    plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
    lock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><rect x="5" y="10" width="14" height="9.5" rx="2.4"/><path d="M8.2 10V7.2a3.8 3.8 0 0 1 7.6 0V10"/></svg>',
  };
  const SKILL_PREFIX = /^(?:(?:一|二|三|四|五|六|七|八|九)(?:年级)?(?:上册|下册|上|下)?|高一|高二|高三|选必[一二三]|选择性必修[一二三四]|必修(?:第?[一二三四]册|[一二三四]))\s+/;

  const SKILL = {
    ready: false,
    subject: 'math',
    grade: null,
    mastered: new Set(),
    free: false,
    zoom: 1,
    unitsFor: new Map(),
    unitMap: new Map(),
    topicUnit: new Map(),
    gradeTopics: new Map(),
    hardParents: new Map(),
    hardChildren: new Map(),
    softParents: new Map(),
    seq: new Set(),
    topo: new Map(),
    subjectOrder: null,
    xp: 0,
    selected: null,
    recommended: null,
    pendingNode: null,
    last: null,
    storageOK: true,
    savedAt: null,
    undoTimer: 0,
    lastData: null,
    sync: 'local',
    remoteTimer: 0,
    remoteDirty: false,
  };

  const SYNC = {
    code: '',
    token: '',
    key: null,
    ready: false,
    pulling: false,
    busy: false,
    status: 'off',
    timer: 0,
    last: '',
  };
  const SYNC_CODE_KEY = 'kg.public.sync.v1';
  const SYNC_LAST_KEY = 'kg.public.sync.last.v1';
  const SYNC_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

  function skillChapterName(c) {
    return String(c || '')
      .replace(SKILL_PREFIX, '')
      .replace(/\s+\d+(?:\.\d+)*$/, '')
      .replace(/\s+第[0-9一二三四五六七八九十]+课$/, '')
      .replace(/\s+\d+$/, '')
      .trim() || String(c || '');
  }

  function skillUnitShort(name) {
    return String(name)
      .replace(/^第[0-9一二三四五六七八九十]+(?:单元|章|节|课)\s*/, '')
      .trim() || name;
  }

  function skillGrades(sub) {
    const s = state.core.subjects.find((x) => x.id === sub);
    return s ? s.grades : [];
  }

  function skillSubjectList() {
    if (SKILL.subjectOrder) return SKILL.subjectOrder;
    const minGrade = new Map();
    for (const t of state.core.topics) {
      const g = Number(t.g);
      if (!minGrade.has(t.sub) || g < minGrade.get(t.sub)) minGrade.set(t.sub, g);
    }
    const index = new Map(state.core.subjects.map((s, i) => [s.id, i]));
    SKILL.subjectOrder = state.core.subjects
      .filter((s) => s.count > 0)
      .sort((a, b) => {
        const ga = minGrade.has(a.id) ? minGrade.get(a.id) : 999;
        const gb = minGrade.has(b.id) ? minGrade.get(b.id) : 999;
        if (ga !== gb) return ga - gb;
        // 同一年级起步时，语文固定排最前（一年级先学语文）
        if (ga === 1 && (a.id === 'chinese') !== (b.id === 'chinese')) {
          return a.id === 'chinese' ? -1 : 1;
        }
        return (index.get(a.id) ?? 999) - (index.get(b.id) ?? 999);
      });
    return SKILL.subjectOrder;
  }

  function skillXpOf(t) {
    return SKILL_TYPE_W[t.y] || 10;
  }

  function skillReach(start, target) {
    const stack = [start];
    const seen = new Set();
    while (stack.length) {
      const x = stack.pop();
      if (x === target) return true;
      if (seen.has(x)) continue;
      seen.add(x);
      for (const y of SKILL.hardChildren.get(x) || []) stack.push(y);
    }
    return false;
  }

  function skillInit() {
    if (SKILL.ready) return;
    const topics = state.core.topics;
    for (const [a, b, hard] of state.core.deps) {
      if (hard) {
        (SKILL.hardParents.get(a) || SKILL.hardParents.set(a, []).get(a)).push(b);
        (SKILL.hardChildren.get(b) || SKILL.hardChildren.set(b, []).get(b)).push(a);
      } else {
        (SKILL.softParents.get(a) || SKILL.softParents.set(a, []).get(a)).push(b);
      }
    }
    for (const t of topics) {
      if (!t._ch) t._ch = skillChapterName(t.c);
      const key = `${t.sub}|${t.g}|${t._ch}`;
      let u = SKILL.unitMap.get(key);
      if (!u) {
        u = { key, name: t._ch, short: skillUnitShort(t._ch), nodes: [], grade: t.g, subject: t.sub };
        SKILL.unitMap.set(key, u);
        (SKILL.unitsFor.get(`${t.sub}|${t.g}`) || SKILL.unitsFor.set(`${t.sub}|${t.g}`, []).get(`${t.sub}|${t.g}`)).push(u);
      }
      u.nodes.push(t);
      SKILL.topicUnit.set(t.i, u);
      (SKILL.gradeTopics.get(`${t.sub}|${t.g}`) || SKILL.gradeTopics.set(`${t.sub}|${t.g}`, []).get(`${t.sub}|${t.g}`)).push(t);
    }
    for (const arr of SKILL.unitsFor.values()) {
      arr.sort((a, b) => a.nodes[0].k - b.nodes[0].k);
      for (const u of arr) {
        u.nodes.sort((a, b) => a.k - b.k);
        u.minK = u.nodes[0].k;
      }
    }
    for (const u of SKILL.unitMap.values()) {
      for (let i = 1; i < u.nodes.length; i++) {
        const prev = u.nodes[i - 1].i;
        const cur = u.nodes[i].i;
        const hp = SKILL.hardParents.get(cur) || [];
        if (hp.includes(prev)) continue;
        if (skillReach(cur, prev)) continue;
        hp.push(prev);
        SKILL.hardParents.set(cur, hp);
        (SKILL.hardChildren.get(prev) || SKILL.hardChildren.set(prev, []).get(prev)).push(cur);
        SKILL.seq.add(prev + '|' + cur);
      }
    }
    skillBuildTopo();
    skillCheckStorage();
    skillLoadProgress();
    skillLoadProgressFromIDB();
    skillRemoteLoad();
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
    SKILL.ready = true;
  }

  function skillBuildTopo() {
    const heap = [];
    const push = (t) => {
      heap.push(t);
      let i = heap.length - 1;
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (heap[p].k <= heap[i].k) break;
        [heap[p], heap[i]] = [heap[i], heap[p]];
        i = p;
      }
    };
    const pop = () => {
      const top = heap[0];
      const last = heap.pop();
      if (heap.length) {
        heap[0] = last;
        let i = 0;
        for (;;) {
          const l = i * 2 + 1;
          const r = l + 1;
          let s = i;
          if (l < heap.length && heap[l].k < heap[s].k) s = l;
          if (r < heap.length && heap[r].k < heap[s].k) s = r;
          if (s === i) break;
          [heap[s], heap[i]] = [heap[i], heap[s]];
          i = s;
        }
      }
      return top;
    };
    const indeg = new Map();
    for (const t of state.core.topics) indeg.set(t.i, (SKILL.hardParents.get(t.i) || []).length);
    for (const t of state.core.topics) if (indeg.get(t.i) === 0) push(t);
    const seen = new Set();
    let rank = 0;
    while (heap.length) {
      const t = pop();
      if (seen.has(t.i)) continue;
      seen.add(t.i);
      SKILL.topo.set(t.i, rank++);
      for (const cid of SKILL.hardChildren.get(t.i) || []) {
        const left = (indeg.get(cid) || 0) - 1;
        indeg.set(cid, left);
        if (left === 0) {
          const child = state.byId.get(cid);
          if (child) push(child);
        }
      }
    }
    for (const t of state.core.topics) if (!seen.has(t.i)) SKILL.topo.set(t.i, rank++);
  }

  function skillLoadProgress() {
    let d = null;
    try { d = JSON.parse(local.get(SKILL_LS) || 'null'); } catch { d = null; }
    skillApplyProgress(d);
  }

  function skillApplyProgress(d) {
    if (!d || typeof d !== 'object') return false;
    if (!d.updatedAt) d.updatedAt = new Date().toISOString();
    const ids = Array.isArray(d.mastered) ? d.mastered : [];
    const next = new Set();
    for (const id of ids) if (state.byId.has(id)) next.add(id);
    SKILL.mastered = next;
    SKILL.free = Boolean(d.free);
    if (d.subject && skillGrades(d.subject).length) SKILL.subject = d.subject;
    if (Number.isFinite(Number(d.grade))) SKILL.grade = Number(d.grade);
    const gs = skillGrades(SKILL.subject);
    if (!gs.some((g) => g.g === SKILL.grade)) SKILL.grade = skillDefaultGrade(SKILL.subject);
    SKILL.savedAt = d.updatedAt || null;
    SKILL.lastData = d;
    skillRecomputeXp();
    return true;
  }

  async function skillLoadProgressFromIDB() {
    try {
      const d = await idbGet(SKILL_IDB);
      if (!d) return;
      let current = null;
      try { current = JSON.parse(local.get(SKILL_LS) || 'null'); } catch { current = null; }
      const newer = !current || String(d.updatedAt || '') > String(current.updatedAt || '');
      if (!newer) return;
      if (skillApplyProgress(d)) {
        skillPersist({ sync: false });
        if (!$('#view-skill').hidden) renderSkillView();
      }
    } catch { /* ignore */ }
  }

  function skillCheckStorage() {
    try {
      const k = 'kg.storage.test';
      localStorage.setItem(k, '1');
      localStorage.removeItem(k);
      SKILL.storageOK = true;
    } catch {
      SKILL.storageOK = false;
    }
    return SKILL.storageOK;
  }

  function skillRecomputeXp() {
    let xp = 0;
    for (const id of SKILL.mastered) {
      const t = state.byId.get(id);
      if (t) xp += skillXpOf(t);
    }
    SKILL.xp = xp;
  }

  function skillProgressData(touch = true) {
    return {
      v: 1,
      mastered: [...SKILL.mastered],
      free: SKILL.free,
      subject: SKILL.subject,
      grade: SKILL.grade,
      updatedAt: touch ? new Date().toISOString() : (SKILL.savedAt || new Date().toISOString()),
    };
  }

  /* ---------------- 公开版：免注册同步码 ---------------- */
  function syncNormalize(raw) {
    let s = String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (s.startsWith('KG') && s.length === 22) s = s.slice(2);
    if (s.length !== 20) throw new Error('同步码应为 20 位字母/数字');
    for (const ch of s) {
      if (!SYNC_ALPHABET.includes(ch)) throw new Error('同步码里有不认识的字符');
    }
    return s;
  }

  function syncDisplay(code) {
    const parts = [];
    for (let i = 0; i < code.length; i += 4) parts.push(code.slice(i, i + 4));
    return 'KG-' + parts.join('-');
  }

  function syncNewCode() {
    const bytes = crypto.getRandomValues(new Uint8Array(20));
    let code = '';
    for (const b of bytes) code += SYNC_ALPHABET[b % SYNC_ALPHABET.length];
    return code;
  }

  async function syncDerive(code) {
    const norm = syncNormalize(code);
    const enc = new TextEncoder();
    const [idHash, keyHash] = await Promise.all([
      crypto.subtle.digest('SHA-256', enc.encode('kg-sync-id-v1:' + norm)),
      crypto.subtle.digest('SHA-256', enc.encode('kg-sync-key-v1:' + norm)),
    ]);
    SYNC.code = norm;
    SYNC.token = u8ToB64u(new Uint8Array(idHash));
    SYNC.key = await crypto.subtle.importKey(
      'raw', keyHash, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt'],
    );
  }

  async function syncEncrypt(data) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const plain = new TextEncoder().encode(JSON.stringify(data));
    const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, SYNC.key, plain);
    return {
      v: 1,
      iv: u8ToB64u(iv),
      ct: u8ToB64u(new Uint8Array(ct)),
      updatedAt: data.updatedAt || new Date().toISOString(),
    };
  }

  async function syncDecrypt(blob) {
    if (!blob || typeof blob.iv !== 'string' || typeof blob.ct !== 'string') {
      throw new Error('同步数据格式不对');
    }
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: b64ToU8(blob.iv) }, SYNC.key, b64ToU8(blob.ct),
    );
    return JSON.parse(new TextDecoder().decode(plain));
  }

  function syncStatusText() {
    if (!SYNC.code) return '仅保存在本机';
    if (SYNC.status === 'synced') {
      const last = SYNC.last ? new Date(SYNC.last).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }) : '';
      return `已同步${last ? ' · ' + last : ''}`;
    }
    if (SYNC.status === 'syncing') return '正在同步…';
    if (SYNC.status === 'error') return '同步服务器未连接，进度仍在本地';
    return '同步码已设置';
  }

  function syncPaint() {
    const btn = $('#btn-sync');
    if (btn) {
      btn.classList.toggle('is-on', Boolean(SYNC.code));
      btn.title = SYNC.code ? syncStatusText() : '生成或输入同步码';
      btn.setAttribute('aria-label', btn.title);
    }
    const el = $('#skill-sync');
    if (el) {
      const label = skillSyncLabel();
      el.className = 'lv-sync ' + label.cls;
      const text = el.querySelector('span');
      if (text) text.textContent = label.text;
    }
    if (!$('#sync').hidden) syncRenderModal();
  }

  function syncSetStatus(status) {
    SYNC.status = status;
    syncPaint();
  }

  function syncOpenModal() {
    $('#sync').hidden = false;
    document.body.style.overflow = 'hidden';
    syncRenderModal();
  }

  function syncRenderModal() {
    const body = $('#sync-body');
    if (!body) return;
    if (!SYNC.code) {
      body.innerHTML = `
        <p>不用注册。生成一串同步码，在另一台设备输入同一串码，就能继续同一份进度。</p>
        <div class="sync-warning">同步码就是钥匙，请自己保存好。丢失后服务器上的进度无法找回。</div>
        <button class="btn primary block" data-sync-generate>生成同步码</button>
        <div class="sync-or"><span>或</span></div>
        <label class="sync-field"><span>已有同步码</span>
          <input id="sync-code-input" type="text" inputmode="text" autocomplete="off" spellcheck="false" placeholder="KG-XXXX-XXXX-XXXX-XXXX-XXXX">
        </label>
        <button class="btn block" data-sync-use>使用这个码</button>
        <p class="sync-error" id="sync-error"></p>`;
      return;
    }
    body.innerHTML = `
      <p>这台设备已绑定同步码。换设备时输入同一串码即可继续。</p>
      <div class="sync-code-box"><code>${esc(syncDisplay(SYNC.code))}</code></div>
      <div class="sync-actions">
        <button class="btn" data-sync-copy>复制同步码</button>
        <button class="btn primary" data-sync-now>立即同步</button>
      </div>
      <p class="sync-status">${esc(syncStatusText())}</p>
      <p class="fine">进度在服务器上是加密的，服务器只保存密文；同步码本身不会上传。</p>
      <button class="btn ghost block" data-sync-forget>停用同步（保留本机进度）</button>`;
  }

  async function syncAttach(raw, { pull = true } = {}) {
    const code = syncNormalize(raw);
    await syncDerive(code);
    SYNC.ready = true;
    local.set(SYNC_CODE_KEY, code);
    syncPaint();
    if (pull) await syncPull();
    else await syncPush();
  }

  async function syncPull() {
    if (!SYNC.ready || !SYNC.key || SYNC.pulling) return;
    SYNC.pulling = true;
    syncSetStatus('syncing');
    try {
      const res = await fetch('api/sync/' + SYNC.token, {
        cache: 'no-store', signal: timeoutSignal(12000),
      });
      if (res.status === 404) {
        if (SKILL.mastered.size || SKILL.free) await syncPush();
        else syncSetStatus('synced');
        return;
      }
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const blob = await res.json();
      const data = await syncDecrypt(blob);
      const localAt = String(SKILL.savedAt || '');
      const remoteAt = String(data.updatedAt || '');
      if (remoteAt > localAt) {
        skillApplyProgress(data);
        local.set(SKILL_LS, JSON.stringify(data));
        idbSet(SKILL_IDB, data);
        if (!$('#view-skill').hidden) renderSkillView();
      } else if (localAt > remoteAt) {
        await syncPush();
      }
      SYNC.last = new Date().toISOString();
      local.set(SYNC_LAST_KEY, SYNC.last);
      syncSetStatus('synced');
    } catch {
      syncSetStatus('error');
    } finally {
      SYNC.pulling = false;
    }
  }

  async function syncPush() {
    if (!SYNC.ready || !SYNC.key || SYNC.busy) return false;
    SYNC.busy = true;
    syncSetStatus('syncing');
    try {
      const data = skillProgressData(false);
      if (!data.updatedAt) data.updatedAt = new Date().toISOString();
      const blob = await syncEncrypt(data);
      const res = await fetch('api/sync/' + SYNC.token, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(blob),
        cache: 'no-store',
        signal: timeoutSignal(12000),
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      SYNC.last = new Date().toISOString();
      local.set(SYNC_LAST_KEY, SYNC.last);
      syncSetStatus('synced');
      return true;
    } catch {
      syncSetStatus('error');
      return false;
    } finally {
      SYNC.busy = false;
    }
  }

  function syncPushSoon() {
    if (!PUBLIC || !SYNC.ready || !SYNC.code || SYNC.pulling) return;
    clearTimeout(SYNC.timer);
    SYNC.timer = setTimeout(() => {
      if (SYNC.busy) { syncPushSoon(); return; }
      syncPush();
    }, 800);
  }

  async function syncInit() {
    if (!PUBLIC) return;
    SYNC.last = local.get(SYNC_LAST_KEY) || '';
    const saved = local.get(SYNC_CODE_KEY);
    if (saved) {
      try {
        await syncDerive(saved);
        SYNC.ready = true;
        syncPaint();
        syncPull();
        return;
      } catch {
        local.del(SYNC_CODE_KEY);
      }
    }
    syncPaint();
  }

  async function syncCopyCode() {
    const text = syncDisplay(SYNC.code);
    try {
      await navigator.clipboard.writeText(text);
      toast('同步码已复制');
    } catch {
      window.prompt('复制这串同步码：', text);
    }
  }

  function skillApiUrl() {
    return 'api/progress/' + encodeURIComponent(state.skillToken);
  }

  async function skillEncryptBlob(data) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const plain = new TextEncoder().encode(JSON.stringify(data));
    const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, state.key, plain);
    return {
      v: 1,
      iv: u8ToB64u(iv),
      ct: u8ToB64u(new Uint8Array(ct)),
      updatedAt: data.updatedAt,
    };
  }

  async function skillDecryptBlob(blob) {
    if (!blob || typeof blob.iv !== 'string' || typeof blob.ct !== 'string') return null;
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: b64ToU8(blob.iv) }, state.key, b64ToU8(blob.ct),
    );
    return JSON.parse(new TextDecoder().decode(plain));
  }

  function skillSyncLabel() {
    if (PUBLIC) {
      if (!SYNC.code) return { cls: 'local', text: '仅本机' };
      if (SYNC.status === 'synced') return { cls: 'synced', text: '已同步到同步码' };
      if (SYNC.status === 'syncing') return { cls: 'syncing', text: '同步中…' };
      if (SYNC.status === 'error') return { cls: 'local', text: '同步码 · 离线' };
      return { cls: 'local', text: '同步码已设置' };
    }
    if (!state.skillToken) return { cls: 'local', text: '仅本机' };
    if (SKILL.sync === 'synced') return { cls: 'synced', text: '云端已同步' };
    if (SKILL.sync === 'syncing') return { cls: 'syncing', text: '同步中…' };
    return { cls: 'local', text: '仅本机 · 离线' };
  }

  function skillSetSync(stateName) {
    SKILL.sync = stateName;
    const el = $('#skill-sync');
    if (el) {
      const label = skillSyncLabel();
      el.className = 'lv-sync ' + label.cls;
      const text = el.querySelector('span');
      if (text) text.textContent = label.text;
    }
    skillUpdateSaveNote();
  }

  async function skillRemoteLoad() {
    if (!state.skillToken || !state.key || !state.core) { skillSetSync('local'); return; }
    skillSetSync('syncing');
    try {
      const res = await fetch(skillApiUrl(), { cache: 'no-store', signal: timeoutSignal(10000) });
      if (res.status === 404) {
        if (SKILL.mastered.size || SKILL.free) await skillRemotePush();
        else skillSetSync('local');
        return;
      }
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const blob = await res.json();
      const data = await skillDecryptBlob(blob);
      if (!data || !Array.isArray(data.mastered)) throw new Error('empty');
      const remoteAt = String(data.updatedAt || '');
      const localAt = String(SKILL.savedAt || '');
      if (remoteAt > localAt) {
        const visible = !$('#view-skill').hidden;
        const keepSub = SKILL.subject;
        const keepGrade = SKILL.grade;
        const next = visible ? { ...data, subject: keepSub, grade: keepGrade } : data;
        skillApplyProgress(next);
        SKILL.lastData = next;
        local.set(SKILL_LS, JSON.stringify(next));
        idbSet(SKILL_IDB, next);
        if (visible) renderSkillView();
        skillSetSync('synced');
        if (visible) toast('已同步服务器上的进度');
      } else if (localAt > remoteAt) {
        await skillRemotePush();
      } else {
        skillSetSync('synced');
      }
    } catch {
      skillSetSync('local');
    }
  }

  async function skillRemotePush() {
    if (!state.skillToken || !state.key) { skillSetSync('local'); return false; }
    const data = SKILL.lastData || skillProgressData();
    if (!data.updatedAt) data.updatedAt = new Date().toISOString();
    SKILL.remoteDirty = false;
    skillSetSync('syncing');
    try {
      const blob = await skillEncryptBlob(data);
      const res = await fetch(skillApiUrl(), {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(blob),
        cache: 'no-store',
        keepalive: true,
        signal: timeoutSignal(12000),
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      skillSetSync('synced');
      return true;
    } catch {
      SKILL.remoteDirty = true;
      skillSetSync('local');
      return false;
    }
  }

  function skillRemotePushSoon() {
    if (!state.skillToken || !state.key) return;
    SKILL.remoteDirty = true;
    clearTimeout(SKILL.remoteTimer);
    SKILL.remoteTimer = setTimeout(() => { skillRemotePush(); }, 700);
  }

  let skillSaveTimer = 0;
  function skillPersist({ sync = true } = {}) {
    clearTimeout(skillSaveTimer);
    const data = skillProgressData(sync);
    SKILL.lastData = data;
    if (sync || !SKILL.savedAt) SKILL.savedAt = data.updatedAt;
    const ok = local.set(SKILL_LS, JSON.stringify(data));
    if (!ok) SKILL.storageOK = false;
    idbSet(SKILL_IDB, data);
    if (sync) skillRemotePushSoon();
    if (PUBLIC && sync) syncPushSoon();
    skillUpdateSaveNote();
  }
  function skillSaveSoon() {
    clearTimeout(skillSaveTimer);
    skillSaveTimer = setTimeout(skillPersist, 250);
  }

  function skillUpdateSaveNote() {
    const el = $('#skill-save-note');
    if (!el) return;
    const time = SKILL.savedAt
      ? new Date(SKILL.savedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
      : '';
    if (!SKILL.storageOK) {
      el.innerHTML = '⚠️ 浏览器不允许本地保存，请用进度码备份';
      return;
    }
    if (!state.skillToken) {
      el.textContent = `已保存到本机${time ? ' · ' + time : ''}`;
      return;
    }
    if (SKILL.sync === 'synced') {
      el.textContent = `已保存到本机并同步到服务器${time ? ' · ' + time : ''}`;
    } else if (SKILL.sync === 'syncing') {
      el.textContent = '已保存到本机，正在同步到服务器…';
    } else {
      el.textContent = '已保存到本机（服务器暂未连上，稍后自动重试）';
    }
  }

  function skillDefaultGrade(sub) {
    const gs = skillGrades(sub);
    if (!gs.length) return null;
    for (const g of gs) if (skillGradePct(sub, g.g) < 1) return g.g;
    return gs[gs.length - 1].g;
  }

  function skillGradeNodes(sub, g) {
    return SKILL.gradeTopics.get(`${sub}|${g}`) || [];
  }

  function skillGradeSorted(sub, g) {
    return skillGradeNodes(sub, g).slice().sort((a, b) => {
      const ra = SKILL.topo.has(a.i) ? SKILL.topo.get(a.i) : a.k;
      const rb = SKILL.topo.has(b.i) ? SKILL.topo.get(b.i) : b.k;
      return ra - rb || a.k - b.k;
    });
  }

  function skillGradeCount(sub, g) {
    const arr = skillGradeNodes(sub, g);
    let n = 0;
    for (const t of arr) if (SKILL.mastered.has(t.i)) n++;
    return { total: arr.length, done: n, pct: arr.length ? n / arr.length : 1 };
  }

  function skillGradePct(sub, g) {
    return skillGradeCount(sub, g).pct;
  }

  function skillPrevGrade(sub, g) {
    const gs = skillGrades(sub);
    const i = gs.findIndex((x) => x.g === g);
    return i > 0 ? gs[i - 1] : null;
  }

  function skillNextGrade(sub, g) {
    const gs = skillGrades(sub);
    const i = gs.findIndex((x) => x.g === g);
    return i >= 0 && i < gs.length - 1 ? gs[i + 1] : null;
  }

  function skillGradeUnlocked(sub, g) {
    if (SKILL.free) return true;
    const prev = skillPrevGrade(sub, g);
    if (!prev) return true;
    return skillGradePct(sub, prev.g) >= SKILL_GATE;
  }

  function skillNodeAvailable(t) {
    if (SKILL.mastered.has(t.i)) return false;
    if (!SKILL.free) {
      if (!skillGradeUnlocked(t.sub, t.g)) return false;
      for (const pid of SKILL.hardParents.get(t.i) || []) {
        if (!SKILL.mastered.has(pid)) return false;
      }
    }
    return true;
  }

  function skillNodeState(t) {
    if (SKILL.mastered.has(t.i)) return 'mastered';
    return skillNodeAvailable(t) ? 'available' : 'locked';
  }

  function skillAvailCount() {
    let n = 0;
    for (const t of skillGradeNodes(SKILL.subject, SKILL.grade)) if (skillNodeAvailable(t)) n++;
    return n;
  }

  function skillRecommended() {
    const pick = (list) => {
      let best = null;
      let bestScore = -Infinity;
      for (const t of list) {
        if (!skillNodeAvailable(t)) continue;
        const kids = (SKILL.hardChildren.get(t.i) || []).length;
        const score = kids * 10000 - (SKILL.topo.has(t.i) ? SKILL.topo.get(t.i) : t.k);
        if (score > bestScore) { bestScore = score; best = t; }
      }
      return best;
    };
    const inGrade = pick(skillGradeNodes(SKILL.subject, SKILL.grade));
    if (inGrade) return inGrade;
    const sameSubject = state.core.topics.filter((t) => t.sub === SKILL.subject);
    return pick(sameSubject);
  }

  function skillLevelInfo() {
    const xp = SKILL.xp;
    const level = Math.min(99, Math.floor(Math.sqrt(xp / 50)) + 1);
    const prevXp = 50 * (level - 1) * (level - 1);
    const nextXp = 50 * level * level;
    let title = '启蒙';
    for (const l of SKILL_LEVELS) {
      if (level >= l.min) { title = l.name; break; }
    }
    return {
      level, title, xp, nextXp, prevXp,
      pct: Math.max(0, Math.min(1, (xp - prevXp) / Math.max(1, nextXp - prevXp))),
      toNext: Math.max(0, nextXp - xp),
    };
  }

  function skillLevelHTML() {
    const lv = skillLevelInfo();
    const sync = skillSyncLabel();
    return `<div class="lv-top"><b>Lv.${lv.level}</b><span class="lv-title">${lv.title}</span></div>
      <div class="lv-bar"><i style="width:${Math.round(lv.pct * 100)}%"></i></div>
      <small>${fmt(lv.xp)} 学识<span class="lv-next"> · 再 ${fmt(lv.toNext)} 升级</span></small>
      <div class="lv-sync ${sync.cls}" id="skill-sync"><i></i><span>${sync.text}</span></div>`;
  }

  function skillColumns(sub, g) {
    const sorted = skillGradeSorted(sub, g);
    const cols = [];
    for (let i = 0; i < sorted.length; i += SKILL_MAX_COL) {
      cols.push({ nodes: sorted.slice(i, i + SKILL_MAX_COL) });
    }
    return cols;
  }

  function skillEraHTML() {
    const gs = skillGrades(SKILL.subject);
    let lastStage = null;
    return gs.map((g) => {
      let sep = '';
      if (g.stage !== lastStage) {
        if (lastStage) sep = '<span class="era-sep"></span>';
        lastStage = g.stage;
      }
      const c = skillGradeCount(SKILL.subject, g.g);
      const locked = !skillGradeUnlocked(SKILL.subject, g.g);
      const cur = g.g === SKILL.grade;
      const pct = Math.round(c.pct * 100);
      const prev = skillPrevGrade(SKILL.subject, g.g);
      const title = locked && prev
        ? `完成「${prev.label}」${Math.round(SKILL_GATE * 100)}% 解锁`
        : `${g.label} · ${c.done}/${c.total}`;
      return `${sep}<button class="era${locked ? ' locked' : ''}" data-era="${g.g}" aria-current="${cur}" title="${esc(title)}">
        <span class="era-ring" style="--p:${pct}%"><b>${pct}</b>${locked ? `<span class="era-lock">${SKILL_ICONS.lock}</span>` : ''}</span>
        <span class="era-name">${esc(g.label)}</span>
      </button>`;
    }).join('');
  }

  function skillIcon(st) {
    return SKILL_ICONS[st === 'mastered' ? 'check' : st === 'available' ? 'plus' : 'lock'];
  }

  function skillNodeHTML(t, p) {
    const st = skillNodeState(t);
    const sub = subjectOf(t.sub);
    const di = Math.max(0, sub.domains.findIndex((d) => d.name === t.d));
    const dot = SKILL_DOMAIN_COLORS[di % SKILL_DOMAIN_COLORS.length];
    const rec = t.i === SKILL.recommended ? ' rec' : '';
    return `<button class="snode state-${st}${rec}" data-skill-node="${t.i}" title="${esc(t.n)}"
      style="left:${p.x}px;top:${p.y}px;width:${SKILL_NODE_W}px">
      <span class="sdot" style="background:${dot}"></span>
      <span class="smain"><span class="sname">${esc(t.n)}</span><span class="smeta">${esc(TYPES[t.y] || t.y)} · ${esc(t.d)}</span></span>
      <span class="sico">${skillIcon(st)}</span>
    </button>`;
  }

  function skillEdgeHTML(from, to, type, faint) {
    const x1 = from.x + SKILL_NODE_W;
    const y1 = from.y + SKILL_NODE_H / 2;
    const x2 = to.x;
    const y2 = to.y + SKILL_NODE_H / 2;
    let d;
    if (x2 >= x1) {
      const dx = Math.max(28, (x2 - x1) * 0.45);
      d = `M${x1} ${y1} C${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
    } else {
      d = `M${x1} ${y1} C${x1 + 42} ${y1 + 34}, ${x2 - 42} ${y2 + 34}, ${x2} ${y2}`;
    }
    return `<path class="sedge type-${type}${faint ? ' faint' : ''}" data-from="${from.t.i}" data-to="${to.t.i}" d="${d}"/>`;
  }

  function skillCanvasHTML(sub, g) {
    const nodes = skillGradeNodes(sub, g);
    const cols = skillColumns(sub, g);
    const pos = new Map();
    let maxBottom = SKILL_HEAD;
    cols.forEach((c, ci) => {
      c.x = SKILL_PAD + ci * (SKILL_COL_W + SKILL_COL_GAP);
      c.ci = ci;
      c.dividers = [];
      let y = SKILL_HEAD;
      c.nodes.forEach((t, ri) => {
        const prev = ri > 0 ? c.nodes[ri - 1] : null;
        const unit = SKILL.topicUnit.get(t.i);
        if (prev && SKILL.topicUnit.get(prev.i) !== unit) {
          c.dividers.push({ y, name: unit ? unit.short : '' });
          y += 22;
        }
        pos.set(t.i, {
          x: c.x + (SKILL_COL_W - SKILL_NODE_W) / 2,
          y,
          t,
          col: c,
          row: ri,
        });
        y += SKILL_NODE_H + SKILL_NODE_GAP;
      });
      c.bottom = y;
      maxBottom = Math.max(maxBottom, y);
    });
    const width = SKILL_PAD * 2 + cols.length * (SKILL_COL_W + SKILL_COL_GAP) - SKILL_COL_GAP;
    const height = maxBottom + 10;
    SKILL.last = { cols, pos, width, height };

    const edgeSeen = new Set();
    const edges = [];
    for (const t of nodes) {
      const to = pos.get(t.i);
      if (!to) continue;
      const childReady = skillNodeState(t) !== 'locked';
      for (const pid of SKILL.hardParents.get(t.i) || []) {
        const from = pos.get(pid);
        if (!from) continue;
        const key = pid + '|' + t.i;
        if (edgeSeen.has(key)) continue;
        edgeSeen.add(key);
        const seq = SKILL.seq.has(key);
        if (seq && from.col === to.col) continue;
        const parentReady = SKILL.mastered.has(pid);
        edges.push(skillEdgeHTML(from, to, seq ? 'seq' : 'hard', !childReady && !parentReady));
      }
      for (const pid of SKILL.softParents.get(t.i) || []) {
        if (!childReady && !SKILL.mastered.has(pid)) continue;
        const from = pos.get(pid);
        if (!from) continue;
        const key = pid + '|' + t.i;
        if (edgeSeen.has(key)) continue;
        edgeSeen.add(key);
        edges.push(skillEdgeHTML(from, to, 'soft', !SKILL.mastered.has(pid)));
      }
    }

    let gaps = '';
    for (const c of cols) {
      for (let i = 0; i < c.nodes.length - 1; i++) {
        const a = pos.get(c.nodes[i].i);
        const b = pos.get(c.nodes[i + 1].i);
        if (SKILL.topicUnit.get(c.nodes[i].i) !== SKILL.topicUnit.get(c.nodes[i + 1].i)) continue;
        const x = a.x + SKILL_NODE_W / 2;
        const y1 = a.y + SKILL_NODE_H;
        const y2 = b.y;
        if (y2 > y1) gaps += `<line class="sgap" data-a="${c.nodes[i].i}" data-b="${c.nodes[i + 1].i}" x1="${x}" y1="${y1}" x2="${x}" y2="${y2}"/>`;
      }
    }

    const colHtml = cols.map((c) => (
      `<div class="scol" style="left:${c.x}px;width:${SKILL_COL_W}px;top:0;height:${height}px"></div>`
    )).join('');

    const headHtml = cols.map((c) => {
      const units = [];
      for (const t of c.nodes) {
        const u = SKILL.topicUnit.get(t.i);
        if (u && !units.includes(u)) units.push(u);
      }
      const first = units[0] || { short: '知识点' };
      const more = units.length > 1 ? `<em>等 ${units.length} 单元</em>` : '';
      const done = c.nodes.filter((t) => SKILL.mastered.has(t.i)).length;
      const pct = Math.round((done / c.nodes.length) * 100);
      return `<div class="scol-head" data-col="${c.ci}" style="left:${c.x}px;top:0;width:${SKILL_COL_W}px">
        <div class="scol-idx">${String(c.ci + 1).padStart(2, '0')}</div>
        <div class="scol-name">${esc(first.short || first.name)}${more}</div>
        <div class="scol-prog"><i style="width:${pct}%"></i></div>
        <div class="scol-meta">${done}/${c.nodes.length} 已掌握</div>
      </div>`;
    }).join('');

    const nodeHtml = cols.flatMap((c) => c.nodes).map((t) => (pos.has(t.i) ? skillNodeHTML(t, pos.get(t.i)) : '')).join('');
    const divHtml = cols.map((c) => c.dividers.map((d) => (
      `<div class="sunit" style="left:${c.x + 10}px;top:${d.y - 2}px;width:${SKILL_COL_W - 20}px"><span>${esc(d.name)}</span></div>`
    )).join('')).join('');

    return `<div class="skill-canvas" id="skill-canvas" data-w="${width}" data-h="${height}" style="width:${width}px;height:${height}px">
      ${colHtml}
      <svg class="skill-edges" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${gaps}${edges.join('')}</svg>
      ${headHtml}
      ${divHtml}
      ${nodeHtml}
    </div>`;
  }

  function skillBannerHTML() {
    if (!SKILL.storageOK) {
      return `<div class="skill-lock-banner warn"><span>⚠️ 这个浏览器不允许本地保存进度（可能是无痕模式），关闭页面后可能丢失。建议现在用「进度」里的进度码备份。</span><button class="btn" data-skill-progress>去备份</button></div>`;
    }
    if (SKILL.free) return '';
    const prev = skillPrevGrade(SKILL.subject, SKILL.grade);
    if (prev && !skillGradeUnlocked(SKILL.subject, SKILL.grade)) {
      const pct = Math.round(skillGradePct(SKILL.subject, prev.g) * 100);
      return `<div class="skill-lock-banner"><span>本年级尚未解锁：先把「${esc(prev.label)}」点亮到 ${Math.round(SKILL_GATE * 100)}%（现在 ${pct}%）。</span><button class="btn" data-era="${prev.g}">去${esc(prev.label)}</button></div>`;
    }
    if (SKILL.mastered.size === 0) {
      const rec = skillRecommended();
      if (rec) {
        return `<div class="skill-lock-banner start"><span>第一次来？先点亮「${esc(rec.n)}」</span><button class="btn" data-skill-recommend>带我去</button></div>`;
      }
    }
    return '';
  }

  function renderSkillView() {
    skillInit();
    const sub = subjectOf(SKILL.subject);
    const gs = skillGrades(SKILL.subject);
    if (!gs.length) {
      $('#view-skill').innerHTML = '<div class="empty"><b>这个学科还没有知识点</b></div>';
      return;
    }
    if (!gs.some((x) => x.g === SKILL.grade)) SKILL.grade = skillDefaultGrade(SKILL.subject);
    const gradeMeta = gs.find((x) => x.g === SKILL.grade);
    const nodes = skillGradeNodes(SKILL.subject, SKILL.grade);
    const cnt = skillGradeCount(SKILL.subject, SKILL.grade);
    const rec = skillRecommended();
    SKILL.recommended = rec ? rec.i : null;
    const canvas = skillCanvasHTML(SKILL.subject, SKILL.grade);

    const subjectChips = skillSubjectList().map((s) => (
      `<button class="chip" data-skill-subject="${s.id}" aria-pressed="${s.id === SKILL.subject}"><span class="dot" style="background:${esc(s.color)}"></span>${esc(s.name)}</button>`
    )).join('');

    $('#view-skill').innerHTML = `
      <div class="skill-hero">
        <div class="skill-hero-main">
          <div class="kicker">SKILL TREE · 知识技能树</div>
          <h1>从一年级，点亮到高三</h1>
          <p>选学科、选年级，沿着先修和课程顺序一步一步升级。进度自动存在这台设备上。</p>
        </div>
        <div class="level-card" id="skill-level">${skillLevelHTML()}</div>
      </div>
      <div class="chips skill-subjects">${subjectChips}</div>
      <div class="era-wrap"><div class="era-rail" id="era-rail">${skillEraHTML()}</div></div>
      <div class="skill-bar">
        <div class="grade-sum" id="skill-grade-sum"><b>${esc(gradeMeta.label)}</b><span>${fmt(nodes.length)} 个知识点 · 已掌握 ${cnt.done}（${Math.round(cnt.pct * 100)}%）</span></div>
        <div class="skill-actions">
          <button class="btn small" data-skill-recommend>推荐下一个${skillAvailCount() ? ` · ${skillAvailCount() > 99 ? '99+' : skillAvailCount()}` : ''}</button>
          <button class="icon-btn" data-skill-zoom="out" aria-label="缩小">−</button>
          <button class="icon-btn" data-skill-zoom="in" aria-label="放大">＋</button>
          <button class="icon-btn" data-skill-zoom="fit" aria-label="适配宽度">⤢</button>
          <button class="btn small ghost" data-skill-progress>进度</button>
        </div>
      </div>
      <div id="skill-banner">${skillBannerHTML()}</div>
      <div class="tree-scroll" id="tree-scroll">${canvas}</div>
      <div class="skill-legend">
        <span><i class="st av"></i>可点亮</span>
        <span><i class="st ma"></i>已掌握</span>
        <span><i class="st"></i>未解锁</span>
        <span class="legend-edge"><i class="ln"></i>先修</span>
        <span class="legend-edge"><i class="ln seq"></i>课程顺序</span>
        <span>点节点点亮 · 左右拖动</span>
      </div>
    `;
    $('#view-skill').style.setProperty('--sc', sub.color);
    requestAnimationFrame(skillSyncLayout);

    const wrap = $('#tree-scroll');
    if (wrap) {
      if (!SKILL.zoom) SKILL.zoom = window.innerWidth < 720 ? 0.86 : 1;
      const el = $('#skill-canvas');
      el.style.zoom = SKILL.zoom;
      attachSkillPan(wrap);
    }
    const rail = $('#era-rail');
    const curEra = rail && rail.querySelector('[aria-current="true"]');
    if (curEra) curEra.scrollIntoView({ inline: 'center', block: 'nearest' });

    const focus = SKILL.pendingNode;
    SKILL.pendingNode = null;
    if (focus) {
      requestAnimationFrame(() => skillScrollToNode(focus, false, false));
      if (SKILL.pendingOpen) {
        SKILL.pendingOpen = false;
        setTimeout(() => skillOpenNode(focus), 60);
      }
    }
  }

  function skillScrollToNode(id, smooth = true, centerY = true) {
    const wrap = $('#tree-scroll');
    const el = document.querySelector(`[data-skill-node="${id}"]`);
    if (!wrap || !el) return;
    const z = SKILL.zoom || 1;
    const cx = (el.offsetLeft + SKILL_NODE_W / 2) * z;
    const cy = (el.offsetTop + SKILL_NODE_H / 2) * z;
    wrap.scrollTo({
      left: Math.max(0, cx - wrap.clientWidth / 2),
      top: centerY ? Math.max(0, cy - wrap.clientHeight / 2) : 0,
      behavior: smooth ? 'smooth' : 'auto',
    });
  }

  function applySkillZoom(zoom) {
    const el = $('#skill-canvas');
    const wrap = $('#tree-scroll');
    if (!el || !wrap) return;
    SKILL.zoom = Math.max(0.4, Math.min(1.5, zoom));
    el.style.zoom = SKILL.zoom;
    if (SKILL.selected) skillScrollToNode(SKILL.selected, false);
  }

  function skillFitWidth() {
    const el = $('#skill-canvas');
    const wrap = $('#tree-scroll');
    if (!el || !wrap) return;
    const w = Number(el.dataset.w) || 1;
    SKILL.zoom = Math.max(0.4, Math.min(1.2, (wrap.clientWidth - 22) / w));
    el.style.zoom = SKILL.zoom;
    wrap.scrollLeft = 0;
    wrap.scrollTop = 0;
  }

  function attachSkillPan(wrap) {
    let down = false; let sx = 0; let sy = 0; let sl = 0; let st = 0;
    wrap.addEventListener('pointerdown', (e) => {
      if (e.pointerType !== 'mouse' || e.target.closest('.snode')) return;
      down = true; sx = e.clientX; sy = e.clientY; sl = wrap.scrollLeft; st = wrap.scrollTop;
      wrap.setPointerCapture(e.pointerId);
      wrap.style.cursor = 'grabbing';
    });
    wrap.addEventListener('pointermove', (e) => {
      if (!down) return;
      wrap.scrollLeft = sl - (e.clientX - sx);
      wrap.scrollTop = st - (e.clientY - sy);
    });
    const up = () => { down = false; wrap.style.cursor = ''; };
    wrap.addEventListener('pointerup', up);
    wrap.addEventListener('pointercancel', up);
  }

  function skillSyncUI(popId) {
    const rec = skillRecommended();
    SKILL.recommended = rec ? rec.i : null;
    for (const el of $$('[data-skill-node]')) {
      const id = el.dataset.skillNode;
      const t = state.byId.get(id);
      if (!t) continue;
      const st = skillNodeState(t);
      el.className = `snode state-${st}${id === SKILL.recommended ? ' rec' : ''}${popId === id ? ' just' : ''}`;
      const ico = el.querySelector('.sico');
      if (ico) ico.innerHTML = skillIcon(st);
    }
    for (const p of $$('.sedge')) {
      const fm = SKILL.mastered.has(p.dataset.from);
      const dm = SKILL.mastered.has(p.dataset.to);
      p.classList.toggle('done', fm && dm);
      p.classList.toggle('open', fm && !dm);
      const child = state.byId.get(p.dataset.to);
      p.classList.toggle('faint', Boolean(child) && skillNodeState(child) === 'locked' && !fm);
    }
    for (const g of $$('.sgap')) {
      g.classList.toggle('done', SKILL.mastered.has(g.dataset.a) && SKILL.mastered.has(g.dataset.b));
    }
    if (SKILL.last) {
      for (const h of $$('[data-col]')) {
        const c = SKILL.last.cols[Number(h.dataset.col)];
        if (!c) continue;
        const done = c.nodes.filter((t) => SKILL.mastered.has(t.i)).length;
        const bar = h.querySelector('.scol-prog i');
        if (bar) bar.style.width = `${Math.round((done / c.nodes.length) * 100)}%`;
        const meta = h.querySelector('.scol-meta');
        if (meta) meta.textContent = `${done}/${c.nodes.length} 已掌握`;
      }
    }
    const cnt = skillGradeCount(SKILL.subject, SKILL.grade);
    const sum = $('#skill-grade-sum span');
    if (sum) sum.textContent = `${fmt(cnt.total)} 个知识点 · 已掌握 ${cnt.done}（${Math.round(cnt.pct * 100)}%）`;
    const rail = $('#era-rail');
    if (rail) {
      const sl = rail.scrollLeft;
      rail.innerHTML = skillEraHTML();
      rail.scrollLeft = sl;
    }
    const recBtn = $('[data-skill-recommend]');
    if (recBtn) {
      const n = skillAvailCount();
      recBtn.textContent = `推荐下一个${n ? ` · ${n > 99 ? '99+' : n}` : ''}`;
    }
    const lv = $('#skill-level');
    if (lv) lv.innerHTML = skillLevelHTML();
    const banner = $('#skill-banner');
    if (banner) banner.innerHTML = skillBannerHTML();
    skillSyncLayout();
    skillHighlightEdges();
  }

  function skillSyncLayout() {
    const view = $('#view-skill');
    const banner = $('#skill-banner');
    if (!view || !banner) return;
    view.style.setProperty('--ban', banner.offsetHeight ? (banner.offsetHeight + 10) + 'px' : '0px');
  }

  function skillHighlightEdges() {    const sel = SKILL.selected;
    for (const p of $$('.sedge')) {
      const on = sel && (p.dataset.from === sel || p.dataset.to === sel);
      p.classList.toggle('active', Boolean(on));
      p.classList.toggle('dim', Boolean(sel) && !on);
    }
  }

  function skillSetGrade(g) {
    if (!$('#skill-sheet').hidden) skillCloseNode();
    if (!$('#skill-dialog').hidden) {
      $('#skill-dialog').hidden = true;
      document.body.style.overflow = '';
    }
    SKILL.grade = Number(g);
    SKILL.selected = null;
    skillPersist({ sync: false });
    history.replaceState(null, '', `#/skill/${SKILL.subject}/${SKILL.grade}`);
    renderSkillView();
  }

  function skillSetSubject(sub) {
    if (!skillGrades(sub).length) return;
    if (!$('#skill-sheet').hidden) skillCloseNode();
    if (!$('#skill-dialog').hidden) {
      $('#skill-dialog').hidden = true;
      document.body.style.overflow = '';
    }
    SKILL.subject = sub;
    SKILL.grade = skillDefaultGrade(sub);
    SKILL.selected = null;
    skillPersist({ sync: false });
    history.replaceState(null, '', `#/skill/${SKILL.subject}/${SKILL.grade}`);
    renderSkillView();
  }

  function skillJumpRecommend() {
    const rec = skillRecommended();
    if (!rec) { toast('这个学科的知识点都点亮了'); return; }
    if (rec.g !== SKILL.grade) {
      SKILL.grade = rec.g;
      SKILL.pendingNode = rec.i;
      SKILL.pendingOpen = true;
      skillPersist({ sync: false });
      history.replaceState(null, '', `#/skill/${SKILL.subject}/${SKILL.grade}`);
      renderSkillView();
      return;
    }
    skillScrollToNode(rec.i);
    skillOpenNode(rec.i);
  }

  function skillMaster(id, opts = {}) {
    const t = state.byId.get(id);
    if (!t) return;
    if (SKILL.mastered.has(id)) { skillUnmaster(id); return; }
    if (!SKILL.free && !skillNodeAvailable(t)) { toast('还有先修没点亮'); return; }
    const g = t.g;
    const before = skillGradePct(t.sub, g);
    const beforeLv = skillLevelInfo().level;
    const next = skillNextGrade(t.sub, g);
    const beforeUnlock = next ? skillGradeUnlocked(t.sub, next.g) : true;
    SKILL.mastered.add(id);
    SKILL.xp += skillXpOf(t);
    skillPersist();
    skillSyncUI(id);
    if (SKILL.selected === id) skillRenderSheet(id);
    const after = skillGradePct(t.sub, g);
    const afterLv = skillLevelInfo().level;
    let msg = `已点亮「${t.n}」 +${skillXpOf(t)} 学识`;
    if (before < 1 && after >= 1) {
      msg = `「${gradeOf(t.sub, g).label}」全部点亮 · Lv.${skillLevelInfo().level}`;
      skillConfetti();
    } else {
      if (afterLv > beforeLv) msg += ` · 升到 Lv.${afterLv} ${skillLevelInfo().title}`;
      if (next) {
        const afterUnlock = skillGradeUnlocked(t.sub, next.g);
        if (!beforeUnlock && afterUnlock) msg += ` · 解锁${next.label}`;
      }
    }
    msg += SKILL.storageOK ? ' · 已保存' : ' · 未能保存，请用进度码备份';
    if (opts.undo) skillShowUndo(id, msg);
    else toast(msg);
  }

  function skillShowUndo(id, msg) {
    const el = $('#skill-undo');
    if (!el) { toast(msg); return; }
    el.innerHTML = `<span>${esc(msg)}</span><button type="button" data-skill-undo="${id}">撤销</button>`;
    el.hidden = false;
    clearTimeout(SKILL.undoTimer);
    SKILL.undoTimer = setTimeout(() => { el.hidden = true; }, 4600);
  }

  function skillHideUndo() {
    const el = $('#skill-undo');
    if (el) el.hidden = true;
    clearTimeout(SKILL.undoTimer);
  }

  function skillUnmaster(id) {
    const t = state.byId.get(id);
    if (!t) return;
    SKILL.mastered.delete(id);
    SKILL.xp = Math.max(0, SKILL.xp - skillXpOf(t));
    skillPersist();
    skillSyncUI();
    if (SKILL.selected === id) skillRenderSheet(id);
    skillHideUndo();
    toast('已取消掌握');
  }

  function skillConfetti() {
    const box = document.createElement('div');
    box.className = 'confetti';
    const colors = ['#0f766e', '#3b6fd4', '#b13bbf', '#f59e0b', '#ef4444', '#14b8a6'];
    for (let i = 0; i < 28; i++) {
      const p = document.createElement('i');
      p.style.left = `${Math.random() * 100}%`;
      p.style.background = colors[i % colors.length];
      p.style.animationDelay = `${Math.random() * 0.35}s`;
      p.style.transform = `rotate(${Math.random() * 180}deg)`;
      box.appendChild(p);
    }
    document.body.appendChild(box);
    setTimeout(() => box.remove(), 2300);
  }

  function skillParentChip(pid, id) {
    const p = state.byId.get(pid);
    if (!p) return '';
    const ok = SKILL.mastered.has(pid);
    const seq = SKILL.seq.has(pid + '|' + id);
    return `<button class="rel-chip" data-skill-node="${pid}"><span class="mark ${ok ? 'hard' : 'soft'}">${ok ? '✓' : '○'}</span>${esc(p.n)}${seq ? '<em style="font-style:normal;color:var(--muted);font-size:10px;margin-left:4px">上一节</em>' : ''}</button>`;
  }

  function skillRenderSheet(id) {
    const t = state.byId.get(id);
    if (!t) return;
    const sub = subjectOf(t.sub);
    const grade = gradeOf(t.sub, t.g);
    const unit = SKILL.topicUnit.get(t.i);
    const st = skillNodeState(t);
    const parents = SKILL.hardParents.get(t.i) || [];
    const soft = (SKILL.softParents.get(t.i) || []).filter((pid) => !parents.includes(pid));
    const kids = SKILL.hardChildren.get(t.i) || [];
    const w = skillXpOf(t);
    const lockedGrade = !SKILL.free && !skillGradeUnlocked(t.sub, t.g);
    const prev = skillPrevGrade(t.sub, t.g);
    const mc = (t.mc || []).map((x) => `<li>${esc(x)}</li>`).join('');
    const missing = parents.filter((pid) => !SKILL.mastered.has(pid));

    let stateLine = '';
    if (st === 'mastered') stateLine = `<span class="skill-state-line">已掌握 · 学识 <b>+${w}</b></span>`;
    else if (st === 'available') stateLine = `<span class="skill-state-line">可以点亮 · 学识 <b>+${w}</b></span>`;
    else if (lockedGrade) stateLine = `<span class="skill-state-line">本年级未解锁：先完成「${esc(prev ? prev.label : '前一册')}」 ${Math.round(SKILL_GATE * 100)}%</span>`;
    else stateLine = `<span class="skill-state-line">还差 ${missing.length} 个先修 · 学识 <b>+${w}</b></span>`;

    const parentHtml = parents.length
      ? `<div class="chip-list">${parents.map((pid) => skillParentChip(pid, id)).join('')}</div>`
      : '<p class="muted" style="font-size:13px">没有记录先修，可以作为起点。</p>';
    const softHtml = soft.length
      ? `<div class="chip-list" style="margin-top:8px">${soft.map((pid) => skillParentChip(pid, id)).join('')}</div>`
      : '';
    const kidsHtml = kids.length
      ? `<div class="chip-list">${kids.slice(0, 8).map((cid) => {
        const k = state.byId.get(cid);
        return k ? `<button class="rel-chip" data-skill-node="${cid}">${esc(k.n)}</button>` : '';
      }).join('')}${kids.length > 8 ? `<span class="muted" style="font-size:12px;align-self:center">+${kids.length - 8}</span>` : ''}</div>`
      : '<p class="muted" style="font-size:13px">暂时没有后续。</p>';

    let action = '';
    if (st === 'mastered') {
      action = `<button class="btn" data-skill-unmaster="${id}">取消掌握</button>`;
    } else if (st === 'available' || SKILL.free) {
      action = `<button class="btn primary" data-skill-master="${id}">点亮它 · +${w} 学识</button>`;
    } else {
      action = `<button class="btn" disabled>先修未完成</button>`;
    }
    if (lockedGrade && prev) {
      action += `<button class="btn" data-era="${prev.g}">去${esc(prev.label)}</button>`;
    }

    $('#skill-kicker').textContent = `${sub.name} · ${grade.label}${t.g <= 9 ? (t.s || '') : ''} · ${unit ? unit.short : ''}`;
    $('#skill-title').textContent = t.n;
    $('#skill-body').innerHTML = `
      <div class="meta-chips">
        <span class="subject" style="background:${esc(sub.color)}">${esc(sub.name)}</span>
        <span>${esc(grade.label)}${t.g <= 9 ? esc(t.s || '') : ''}</span>
        <span>${esc(t.d)}</span>
        <span>${esc(TYPES[t.y] || t.y)}</span>
      </div>
      ${stateLine}
      <p class="detail-desc">${esc(t.desc || '暂无描述。')}</p>
      ${mc ? `<section class="detail-sec"><h3>掌握标准</h3><ul class="mc">${mc}</ul></section>` : ''}
      <section class="detail-sec"><h3>先修（需要先点亮）</h3>${parentHtml}${softHtml}</section>
      <section class="detail-sec"><h3>点亮后可解锁</h3>${kidsHtml}</section>
      <div class="detail-actions">${action}<button class="btn" data-skill-open-topic="${id}">浏览页详情</button></div>
      <p class="fine" style="margin-top:12px">${esc(t.c)}</p>
    `;
    $('#skill-sheet').hidden = false;
    document.body.style.overflow = 'hidden';
  }

  function skillOpenNode(id, { scroll = false } = {}) {
    if (!state.byId.has(id)) return;
    const changed = SKILL.selected !== id;
    SKILL.selected = id;
    skillRenderSheet(id);
    if (changed) $('#skill-body').scrollTop = 0;
    skillHighlightEdges();
    if (scroll) skillScrollToNode(id);
  }

  function skillCloseNode() {
    $('#skill-sheet').hidden = true;
    document.body.style.overflow = '';
    SKILL.selected = null;
    skillHighlightEdges();
  }

  function skillNextAvailableIn(sub, g) {
    for (const t of skillGradeNodes(sub, g)) if (skillNodeAvailable(t)) return t;
    return null;
  }

  function skillEncode() {
    const total = state.core.topics.length;
    const bytes = new Uint8Array(Math.ceil(total / 8));
    for (const id of SKILL.mastered) {
      const t = state.byId.get(id);
      if (t) bytes[t.k >> 3] |= 1 << (t.k & 7);
    }
    const pairs = [];
    let i = 0;
    while (i < bytes.length) {
      const v = bytes[i];
      let n = 1;
      while (i + n < bytes.length && bytes[i + n] === v && n < 255) n++;
      pairs.push(v, n);
      i += n;
    }
    return 'KG1-' + u8ToB64u(new Uint8Array(pairs));
  }

  function skillDecode(code) {
    const s = String(code || '').replace(/\s+/g, '');
    if (!s.startsWith('KG1-')) throw new Error('进度码格式不对');
    const u = b64ToU8(s.slice(4));
    const total = state.core.topics.length;
    const bytes = new Uint8Array(Math.ceil(total / 8));
    let bi = 0;
    for (let p = 0; p + 1 < u.length; p += 2) {
      const v = u[p];
      const n = u[p + 1] || 1;
      for (let k = 0; k < n && bi < bytes.length; k++) bytes[bi++] = v;
    }
    if (bi !== bytes.length) throw new Error('进度码长度不对');
    const out = new Set();
    for (let k = 0; k < total; k++) {
      if (bytes[k >> 3] & (1 << (k & 7))) {
        const t = state.core.topics[k];
        if (t) out.add(t.i);
      }
    }
    return out;
  }

  function skillImport(code) {
    const ids = skillDecode(code);
    SKILL.mastered = ids;
    skillRecomputeXp();
    skillPersist();
    skillSyncUI();
    renderSkillView();
    $('#skill-dialog').hidden = true;
    document.body.style.overflow = '';
    toast(`已导入进度：${ids.size} 个知识点`);
  }

  function skillOpenDialog() {
    const lv = skillLevelInfo();
    const total = state.core.topics.length;
    $('#skill-dialog-body').innerHTML = `
      <p style="font-size:14px;color:var(--ink-2);margin-top:0">进度会自动保存到本机，并用链接密钥加密后同步到服务器。换设备打开同一个链接就能继续；也可以把下面的进度码复制过去导入。</p>
      <dl class="kv">
        <dt>已掌握</dt><dd>${fmt(SKILL.mastered.size)} / ${fmt(total)} 个知识点</dd>
        <dt>学阶</dt><dd>Lv.${lv.level} · ${lv.title} · ${fmt(lv.xp)} 学识</dd>
        <dt>当前</dt><dd>${esc(subjectOf(SKILL.subject).name)} · ${esc((skillGrades(SKILL.subject).find((g) => g.g === SKILL.grade) || {}).label || '')}</dd>
      </dl>
      <p class="fine" id="skill-save-note"></p>
      <label class="skill-free-row"><input type="checkbox" id="skill-free" ${SKILL.free ? 'checked' : ''}> 自由模式（可越过先修和年级限制）</label>
      <div class="field"><span>进度码</span><textarea class="skill-code" id="skill-code" spellcheck="false">${esc(skillEncode())}</textarea></div>
      <div class="skill-code-actions">
        <button class="btn primary" data-skill-copy-code>复制进度码</button>
        <button class="btn" data-skill-import-code>导入粘贴的码</button>
        <button class="btn ghost" data-skill-reset>清空进度</button>
      </div>
      <p class="fine" style="margin-top:12px">进度码记录的是知识点编号，不含姓名、成绩或账号信息。</p>
    `;
    skillUpdateSaveNote();
    $('#skill-dialog').hidden = false;
    document.body.style.overflow = 'hidden';
  }

  function skillSwitchFromRoute(parts) {
    skillInit();
    let sub = parts[0] || SKILL.subject;
    if (!skillGrades(sub).length) sub = 'math';
    let g = Number(parts[1]);
    const gs = skillGrades(sub);
    if (!gs.some((x) => x.g === g)) g = skillDefaultGrade(sub);
    SKILL.subject = sub;
    SKILL.grade = g;
    SKILL.pendingNode = parts[2] ? decodeURIComponent(parts[2]) : null;
    SKILL.pendingOpen = Boolean(SKILL.pendingNode);
    state.view = 'skill';
    showView('skill');
    renderSkillView();
    history.replaceState(null, '', `#/skill/${sub}/${g}`);
  }

  /* ---------------- 事件 ---------------- */
  document.addEventListener('click', (e) => {
    const t = e.target;

    if (t.closest('#btn-sync')) { syncOpenModal(); return; }
    if (t.closest('[data-close-sync]')) {
      $('#sync').hidden = true;
      document.body.style.overflow = '';
      return;
    }
    const syncGenerate = t.closest('[data-sync-generate]');
    if (syncGenerate) {
      syncGenerate.disabled = true;
      syncAttach(syncNewCode(), { pull: false }).then(() => {
        syncRenderModal();
        toast('同步码已生成，请保存好');
      }).catch((err) => {
        syncGenerate.disabled = false;
        const errEl = $('#sync-error');
        if (errEl) errEl.textContent = err.message || '生成失败';
      });
      return;
    }
    const syncUse = t.closest('[data-sync-use]');
    if (syncUse) {
      const input = $('#sync-code-input');
      const errEl = $('#sync-error');
      syncUse.disabled = true;
      syncAttach(input ? input.value : '', { pull: true }).then(() => {
        syncRenderModal();
        toast('已接入这个同步码');
      }).catch((err) => {
        syncUse.disabled = false;
        if (errEl) errEl.textContent = err.message || '这个同步码不对';
      });
      return;
    }
    if (t.closest('[data-sync-copy]')) { syncCopyCode(); return; }
    if (t.closest('[data-sync-now]')) {
      syncPush().then((ok) => toast(ok ? '已同步' : '同步服务器未连接', ok ? '' : 'warn'));
      return;
    }
    if (t.closest('[data-sync-forget]')) {
      local.del(SYNC_CODE_KEY);
      local.del(SYNC_LAST_KEY);
      SYNC.code = '';
      SYNC.token = '';
      SYNC.key = null;
      SYNC.ready = false;
      SYNC.status = 'off';
      SYNC.last = '';
      syncPaint();
      syncRenderModal();
      toast('已停用同步，本机进度保留');
      return;
    }

    const closeSkill = t.closest('[data-close-skill]');
    if (closeSkill) { skillCloseNode(); return; }
    const closeSkillDialog = t.closest('[data-close-skill-dialog]');
    if (closeSkillDialog) {
      $('#skill-dialog').hidden = true;
      document.body.style.overflow = '';
      return;
    }

    const undoBtn = t.closest('[data-skill-undo]');
    if (undoBtn) { skillUnmaster(undoBtn.dataset.skillUndo); return; }

    const eraBtn = t.closest('[data-era]');
    if (eraBtn) { skillSetGrade(Number(eraBtn.dataset.era)); return; }

    const skillSub = t.closest('[data-skill-subject]');
    if (skillSub) { skillSetSubject(skillSub.dataset.skillSubject); return; }

    const skillNode = t.closest('[data-skill-node]');
    if (skillNode) {
      const id = skillNode.dataset.skillNode;
      const topic = state.byId.get(id);
      if (topic && skillNode.classList.contains('snode') && skillNodeState(topic) === 'available') {
        skillMaster(id, { undo: true });
      } else {
        skillOpenNode(id);
      }
      return;
    }

    const skillZoom = t.closest('[data-skill-zoom]');
    if (skillZoom) {
      const kind = skillZoom.dataset.skillZoom;
      if (kind === 'fit') skillFitWidth();
      else applySkillZoom(SKILL.zoom + (kind === 'in' ? 0.12 : -0.12));
      return;
    }

    if (t.closest('[data-skill-recommend]')) { skillJumpRecommend(); return; }
    if (t.closest('[data-skill-progress]')) { skillOpenDialog(); return; }

    const masterBtn = t.closest('[data-skill-master]');
    if (masterBtn) { skillMaster(masterBtn.dataset.skillMaster); return; }
    const unmasterBtn = t.closest('[data-skill-unmaster]');
    if (unmasterBtn) { skillUnmaster(unmasterBtn.dataset.skillUnmaster); return; }

    const openTopic = t.closest('[data-skill-open-topic]');
    if (openTopic) {
      skillCloseNode();
      go('#/t/' + openTopic.dataset.skillOpenTopic);
      return;
    }

    const jump = t.closest('[data-skill-jump]');
    if (jump) {
      const topic = state.byId.get(jump.dataset.skillJump);
      if (topic) go(`#/skill/${topic.sub}/${topic.g}/${encodeURIComponent(topic.i)}`);
      return;
    }

    if (t.closest('[data-skill-copy-code]')) {
      copyText(skillEncode(), '进度码已复制');
      return;
    }
    if (t.closest('[data-skill-import-code]')) {
      try { skillImport($('#skill-code').value); }
      catch (err) { toast(err.message || '进度码无法识别', true); }
      return;
    }
    const resetBtn = t.closest('[data-skill-reset]');
    if (resetBtn) {
      if (resetBtn.dataset.armed !== '1') {
        resetBtn.dataset.armed = '1';
        resetBtn.textContent = '再点一次确认清空';
        return;
      }
      SKILL.mastered.clear();
      SKILL.xp = 0;
      skillPersist();
      $('#skill-dialog').hidden = true;
      document.body.style.overflow = '';
      skillSyncUI();
      renderSkillView();
      toast('进度已清空');
      return;
    }

    const closer = t.closest('[data-close]');
    if (closer) {
      if (t.closest('#about')) { $('#about').hidden = true; return; }
      closeDetail();
      return;
    }

    const reveal = t.closest('[data-reveal]');
    if (reveal) {
      const card = reveal.closest('.qcard');
      card.classList.toggle('revealed');
      reveal.textContent = card.classList.contains('revealed') ? '收起答案' : '显示答案';
      return;
    }

    const zoomBtn = t.closest('[data-zoom]');
    if (zoomBtn) {
      const wrap = $('#graph-wrap'); const stage = $('#graph-stage');
      if (!wrap || !stage) return;
      if (zoomBtn.dataset.zoom === 'in') applyZoom(stage, wrap, state.graphZoom + 0.15);
      else if (zoomBtn.dataset.zoom === 'out') applyZoom(stage, wrap, state.graphZoom - 0.15);
      else {
        applyZoom(stage, wrap, Math.min(1.2, (wrap.clientWidth - 28) / Number(stage.dataset.w || stage.offsetWidth)));
        wrap.scrollLeft = 0;
        wrap.scrollTop = 0;
      }
      return;
    }

    const subj = t.closest('[data-subject]');
    if (subj) {
      state.filters = { subject: subj.dataset.subject, stage: 'all', grade: 'all', domain: 'all', q: '' };
      state.limit = 80;
      go('#/browse');
      return;
    }

    const chip = t.closest('.chip[data-filter]');
    if (chip) {
      const key = chip.dataset.filter;
      const val = chip.dataset.value;
      state.filters[key] = val;
      if (key === 'subject') {
        state.filters.grade = 'all';
        state.filters.domain = 'all';
        const s = state.core.subjects.find((x) => x.id === val);
        const stages = s ? new Set(s.grades.map((g) => g.stage)) : null;
        if (stages && state.filters.stage !== 'all' && !stages.has(state.filters.stage)) state.filters.stage = 'all';
      }
      if (key === 'stage') state.filters.grade = 'all';
      state.limit = 80;
      renderBrowse();
      return;
    }

    if (t.closest('#browse-reset')) { resetFilters(); return; }
    if (t.closest('#browse-more')) {
      state.limit += 120;
      renderBrowseList();
      return;
    }

    const row = t.closest('[data-topic]');
    if (row) {
      const id = row.dataset.topic;
      history.replaceState(null, '', '#/t/' + id);
      openDetail(id);
      return;
    }

    const rel = t.closest('[data-rel]');
    if (rel) {
      const nid = rel.dataset.rel;
      history.replaceState(null, '', '#/t/' + nid);
      openDetail(nid);
      return;
    }

    const graphBtn = t.closest('[data-graph]');
    if (graphBtn) {
      go('#/g/' + graphBtn.dataset.graph);
      return;
    }

    const copyBtn = t.closest('[data-copy]');
    if (copyBtn) {
      const url = location.origin + location.pathname + '#/t/' + copyBtn.dataset.copy;
      if (navigator.clipboard) {
        navigator.clipboard.writeText(url).then(() => toast('链接已复制')).catch(() => toast(url));
      } else {
        toast(url);
      }
      return;
    }

    if (t.closest('#btn-about')) { $('#about').hidden = false; return; }
    if (t.closest('#btn-forget')) {
      local.del('kg.key');
      idbClear();
      toast('已清除本机密钥');
      setTimeout(() => location.reload(), 500);
      return;
    }
  });

  document.addEventListener('submit', (e) => {
    if (e.target.id === 'home-search') {
      e.preventDefault();
      const q = $('#home-q').value.trim();
      state.filters = { subject: 'all', stage: 'all', grade: 'all', domain: 'all', q };
      state.limit = 80;
      go('#/browse');
      return;
    }
    if (e.target.id === 'browse-search') {
      e.preventDefault();
      $('#browse-q').blur();
      return;
    }
    if (e.target.id === 'graph-search') {
      e.preventDefault();
      const list = graphSearchResults($('#graph-q').value);
      if (list.length) go('#/g/' + list[0].i);
      return;
    }
  });

  let searchTimer = 0;
  document.addEventListener('input', (e) => {
    if (e.target.id === 'browse-q') {
      clearTimeout(searchTimer);
      const v = e.target.value;
      searchTimer = setTimeout(() => {
        state.filters.q = v;
        state.limit = 80;
        renderBrowseList();
      }, 160);
      return;
    }
    if (e.target.id === 'graph-q') {
      const box = $('#graph-suggest');
      if (!box) return;
      const list = graphSearchResults(e.target.value);
      box.innerHTML = list.length
        ? list.map((t) => `<button class="chip" data-graph="${esc(t.i)}">${esc(t.n)}<span class="muted" style="margin-left:6px;font-size:11px">${esc(subjectOf(t.sub).name)}</span></button>`).join('')
        : '<span class="muted" style="font-size:13px">没有匹配的知识点</span>';
    }
  });

  document.addEventListener('change', (e) => {
    if (e.target.id === 'skill-free') {
      SKILL.free = e.target.checked;
      skillPersist();
      skillSyncUI();
    }
  });

  function copyText(text, label) {
    if (navigator.clipboard) {
      navigator.clipboard.writeText(text)
        .then(() => toast(label || '已复制'))
        .catch(() => toast('复制失败，请手动选中'));
    } else {
      toast('这个浏览器不支持自动复制');
    }
  }

  function graphSearchResults(q) {
    const s = String(q || '').trim().toLowerCase();
    if (!s) return [];
    return state.core.topics.filter((t) => t.n.toLowerCase().includes(s) || t.i.includes(s)).slice(0, 8);
  }

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (!$('#sync').hidden) { $('#sync').hidden = true; document.body.style.overflow = ''; return; }
      if (!$('#about').hidden) { $('#about').hidden = true; return; }
      if (!$('#skill-dialog').hidden) {
        $('#skill-dialog').hidden = true;
        document.body.style.overflow = '';
        return;
      }
      if (!$('#skill-sheet').hidden) { skillCloseNode(); return; }
      if (!$('#sheet').hidden) closeDetail();
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && state.skillToken && state.core) skillRemoteLoad();
  });
  window.addEventListener('online', () => {
    if (state.skillToken && state.core) skillRemoteLoad();
  });
  window.addEventListener('pagehide', () => {
    if (SKILL.remoteDirty && state.skillToken && state.key) {
      clearTimeout(SKILL.remoteTimer);
      skillRemotePush();
    }
  });
  setInterval(() => {
    if (!document.hidden && !$('#view-skill').hidden && state.skillToken && state.core) skillRemoteLoad();
  }, 60000);

  init();
})();
