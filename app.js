/* ==========================================================
   班主任工作台 · 前端
   ========================================================== */
'use strict';

let S = null;            // 全量数据
let cur = 'home';        // 当前页
let curStudent = null;   // 学生档案当前选中
let dirty = false;
let saveTimer = null;

const NAV = [
  { group: '班级' },
  { id: 'home', ico: '🏠', name: '工作台首页' },
  { id: 'students', ico: '👥', name: '学生档案' },
  { id: 'seats', ico: '🪑', name: '座位与值日' },
  { group: '日常' },
  { id: 'timetable', ico: '📅', name: '我的课表' },
  { id: 'attendance', ico: '✅', name: '考勤与请假' },
  { id: 'discipline', ico: '📝', name: '违纪与谈话' },
  { id: 'scores', ico: '⭐', name: '德育量化' },
  { group: '家校' },
  { id: 'contacts', ico: '📇', name: '家长通讯录' },
  { id: 'visits', ico: '💬', name: '家访沟通' },
  { group: '心理与关怀' },
  { id: 'psych', ico: '🧠', name: '个体访谈' },
  { id: 'watch', ico: '🚦', name: '重点关注名单' },
  { id: 'profile', ico: '🗂', name: '学生情况册' },
  { group: '材料' },
  { id: 'meetings', ico: '📚', name: '班会与活动' },
  { id: 'ledger', ico: '🗂', name: '材料台账' },
  { group: '系统' },
  { id: 'settings', ico: '⚙️', name: '设置与备份' },
];

const TAGS = ['留守', '单亲', '低保', '残疾', '心理关注', '厌学', '身体疾病', '学困'];
const ATT_TYPES = ['迟到', '早退', '旷课', '事假', '病假', '请假'];
const ATT_CLASS = { '迟到': 'late', '早退': 'early', '旷课': 'absent', '事假': 'leave', '病假': 'leave', '请假': 'leave' };

/* ---------- 基础工具 ---------- */
const $ = (s, r) => (r || document).querySelector(s);
const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = (p) => (p || 'r') + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

function pad(n) { return n < 10 ? '0' + n : '' + n; }
function todayStr() { const d = new Date(); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
function nowStr() { const d = new Date(); return todayStr() + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds()); }
function weekdayName(d) { return ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][d.getDay()]; }
function weekNo(dateStr) {
  const start = new Date((S.settings.startDate || '2026-09-01') + 'T00:00:00');
  const d = new Date((dateStr || todayStr()) + 'T00:00:00');
  const diff = Math.floor((d - start) / 86400000);
  return Math.max(1, Math.floor(diff / 7) + 1);
}
function stuById(id) { return (S.students || []).find(s => s.id === id); }
function stuName(id) { const s = stuById(id); return s ? s.name : '（已删除）'; }
function byNo(arr) { return arr.slice().sort((a, b) => (a.no || 0) - (b.no || 0)); }

function toast(msg, ms) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(t._tm);
  t._tm = setTimeout(() => t.classList.remove('show'), ms || 2000);
}

/* ---------- 数据读写 ---------- */
async function api(path, body, method) {
  const opt = { method: method || (body ? 'POST' : 'GET'), headers: { 'Content-Type': 'application/json' } };
  if (body) opt.body = JSON.stringify(body);
  const r = await fetch(path, opt);
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return await r.json();
}

async function loadState() {
  S = await api('/api/state');
  if (!Array.isArray(S.students)) S.students = [];
  ['attendance', 'leaves', 'violations', 'talks', 'scores', 'visits', 'meetings', 'todos'].forEach(k => {
    if (!Array.isArray(S[k])) S[k] = [];
  });
  if (!S.duties) S.duties = {};
  if (!S.settings) S.settings = {};
  if (!Array.isArray(S.psychInterviews)) S.psychInterviews = [];
  if (!Array.isArray(S.psychWatch)) S.psychWatch = [];
  if (!S.profiles || typeof S.profiles !== 'object') S.profiles = {};
  normalizeTimetable();
}

function normalizeTimetable() {
  let tt = S.timetable;
  if (!tt || typeof tt !== 'object') tt = {};
  if (Array.isArray(tt.periods) && tt.cells && typeof tt.cells === 'object') {
    S.timetable = { periods: tt.periods, cells: tt.cells };
    return;
  }
  // 旧结构 { "1-1": "课程" } → 新结构
  const days = [1, 2, 3, 4, 5, 6, 7];
  const periods = [];
  for (let i = 1; i <= 8; i++) periods.push({ id: 'p' + i, label: '第' + i + '节', time: '' });
  const cells = {};
  Object.keys(tt).forEach(k => {
    const mt = k.match(/^(\d)-(\d+)$/);
    if (mt) cells[mt[1] + '-p' + mt[2]] = tt[k];
  });
  S.timetable = { periods: periods, cells: cells };
}

function markDirty() { dirty = true; $('#saveTip').textContent = '正在保存…'; }

function saveNow() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    try {
      S.currentClass = S.currentClass || '';
      S.classes = S.classes || [];
      await api('/api/save', { state: S });
      dirty = false;
      $('#saveTip').textContent = '已保存 ' + new Date().toTimeString().slice(0, 5);
    } catch (e) {
      $('#saveTip').textContent = '保存失败，请检查程序是否在运行';
      toast('保存失败：' + e.message);
    }
  }, 260);
}

async function save(render) {
  markDirty();
  saveNow();
  if (render) renderPage();
}

/* ---------- 弹窗 ---------- */
let modalOnClose = null;
function modal(title, bodyHTML, footHTML, opt) {
  opt = opt || {};
  const root = $('#modalRoot');
  root.innerHTML = '<div class="modal' + (opt.wide ? ' wide' : '') + '">' +
    '<div class="modal-head"><div class="modal-title">' + esc(title) + '</div>' +
    '<button class="modal-close" data-close>×</button></div>' +
    '<div class="modal-body">' + bodyHTML + '</div>' +
    '<div class="modal-foot">' + (footHTML || '<button class="btn" data-close>关闭</button>') + '</div></div>';
  root.classList.add('show');
  modalOnClose = opt.onClose || null;
  root.onclick = (e) => {
    if (e.target.hasAttribute('data-close') || e.target === root) closeModal();
  };
}
function closeModal() {
  $('#modalRoot').classList.remove('show');
  $('#modalRoot').innerHTML = '';
  if (modalOnClose) { const f = modalOnClose; modalOnClose = null; f(); }
}
function confirmBox(msg, onYes, yesText) {
  modal('请确认',
    '<p style="font-size:14px;line-height:1.9;padding:6px 0">' + esc(msg) + '</p>',
    '<button class="btn" data-close>取消</button><button class="btn danger" id="cfmYes">' + esc(yesText || '确定') + '</button>');
  $('#cfmYes').onclick = () => { closeModal(); onYes(); };
}

/* ---------- 导航 ---------- */
/* ---------- 班级切换 ---------- */
function renderClassSwitch() {
  const nameEl = $('#className');
  const menu = $('#classMenu');
  if (!nameEl || !menu) return;
  const list = S.classes || [];
  const curId = S.currentClass;
  const hit = list.find(c => c.id === curId);
  nameEl.textContent = hit ? hit.name : ((S.settings && S.settings.className) || '未命名');

  menu.innerHTML =
    list.map(c => `<div class="cs-item ${c.id === curId ? 'active' : ''}" onclick="switchClass('${c.id}')">
        <span>${c.id === curId ? '●' : '○'}</span>
        <span style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(c.name)}</span>
      </div>`).join('') +
    '<div class="cs-sep"></div>' +
    '<div class="cs-item cs-act" onclick="createClass()"><span>＋</span><span>新建班级</span></div>' +
    '<div class="cs-item cs-act" onclick="renameClass()"><span>✎</span><span>重命名当前班级</span></div>' +
    '<div class="cs-item cs-act" onclick="copyClass()"><span>⧉</span><span>复制当前班级（空资料）</span></div>' +
    (list.length > 1 ? '<div class="cs-item cs-act" style="color:var(--red)" onclick="deleteClass()"><span>🗑</span><span>删除当前班级</span></div>' : '');
}

function toggleClassMenu(e) {
  if (e) e.stopPropagation();
  const m = $('#classMenu');
  if (!m) return;
  m.classList.toggle('show');
}

async function reloadState() {
  S = await api('/api/state');
  ['attendance', 'leaves', 'violations', 'talks', 'scores', 'visits', 'meetings', 'todos'].forEach(k => {
    if (!Array.isArray(S[k])) S[k] = [];
  });
  if (!S.duties) S.duties = {};
  if (!S.settings) S.settings = {};
  if (!Array.isArray(S.psychInterviews)) S.psychInterviews = [];
  if (!Array.isArray(S.psychWatch)) S.psychWatch = [];
  if (!S.profiles || typeof S.profiles !== 'object') S.profiles = {};
  normalizeTimetable();
  curStudent = null;
  renderClassSwitch();
  $('#brandSub').textContent = S.settings.className || '';
  $('#teacherFoot').textContent = S.settings.teacher || '';
  $('#classMenu').classList.remove('show');
}

async function switchClass(cid) {
  if (!cid || cid === S.currentClass) { $('#classMenu').classList.remove('show'); return; }
  try {
    await api('/api/save', { state: S });   // 先保存当前班级
    const r = await api('/api/switch-class', { classId: cid });
    if (!r.ok) return toast(r.error || '切换失败');
    await reloadState();
    go('home');
    toast('已切换到「' + (S.settings.className || '') + '」');
  } catch (e) { toast('切换失败：' + e.message); }
}

function createClass() {
  $('#classMenu').classList.remove('show');
  modal('新建班级',
    `<div class="field"><label>班级名称</label>
       <input class="input" id="ncName" placeholder="例如：环境2601" autocomplete="off"></div>
     <div class="help">新建后是一个空班级，学生档案、考勤、座位都从零开始，互不影响。</div>`,
    '<button class="btn" data-close>取消</button><button class="btn primary" id="ncOk">创建</button>');
  const inp = $('#ncName');
  inp.focus();
  inp.onkeydown = (e) => { if (e.key === 'Enter') $('#ncOk').click(); };
  $('#ncOk').onclick = async () => {
    const name = inp.value.trim();
    if (!name) return toast('请填写班级名称');
    try {
      await api('/api/save', { state: S });
      const r = await api('/api/class/create', { name: name });
      if (!r.ok) return toast(r.error || '创建失败');
      await reloadState();
      go('home');
      toast('已创建「' + name + '」');
    } catch (e) { toast('创建失败：' + e.message); }
  };
}

function renameClass() {
  $('#classMenu').classList.remove('show');
  const cur2 = (S.classes || []).find(c => c.id === S.currentClass) || {};
  modal('重命名当前班级',
    `<div class="field"><label>班级名称</label>
       <input class="input" id="rnName" value="${esc(cur2.name || '')}"></div>`,
    '<button class="btn" data-close>取消</button><button class="btn primary" id="rnOk">保存</button>');
  $('#rnOk').onclick = async () => {
    const name = $('#rnName').value.trim();
    if (!name) return toast('名称不能为空');
    try {
      const r = await api('/api/class/rename', { classId: S.currentClass, name: name });
      if (!r.ok) return toast(r.error || '失败');
      S.settings.className = name;
      await reloadState();
      renderPage();
      toast('已重命名');
    } catch (e) { toast('失败：' + e.message); }
  };
}

function copyClass() {
  $('#classMenu').classList.remove('show');
  const cur2 = (S.classes || []).find(c => c.id === S.currentClass) || {};
  modal('复制当前班级',
    `<div class="field"><label>新班级名称</label>
       <input class="input" id="cpName" value="${esc((cur2.name || '') + ' 副本')}"></div>
     <div class="help">只复制班级设置（座位行列、值日分组等），<b>不复制</b>学生和记录。适合先建好框架再录入。</div>`,
    '<button class="btn" data-close>取消</button><button class="btn primary" id="cpOk">复制</button>');
  $('#cpOk').onclick = async () => {
    const name = $('#cpName').value.trim();
    if (!name) return toast('请填写名称');
    try {
      await api('/api/save', { state: S });
      const r = await api('/api/class/copy', { classId: S.currentClass, name: name });
      if (!r.ok) return toast(r.error || '失败');
      await reloadState();
      go('home');
      toast('已创建副本');
    } catch (e) { toast('失败：' + e.message); }
  };
}

function deleteClass() {
  $('#classMenu').classList.remove('show');
  const cur2 = (S.classes || []).find(c => c.id === S.currentClass) || {};
  confirmBox('确定删除班级「' + (cur2.name || '') + '」？该班全部学生和记录都会删除，且无法恢复。', async () => {
    try {
      const r = await api('/api/class/delete', { classId: S.currentClass });
      if (!r.ok) return toast(r.error || '删除失败');
      await reloadState();
      go('home');
      toast('已删除');
    } catch (e) { toast('删除失败：' + e.message); }
  }, '删除');
}

function buildNav() {
  const nav = $('#nav');
  nav.innerHTML = NAV.map(n => {
    if (n.group) return '<div class="nav-group">' + n.group + '</div>';
    return '<div class="nav-item" data-page="' + n.id + '">' +
      '<span class="ico">' + n.ico + '</span><span>' + n.name + '</span>' +
      (n.id === 'attendance' ? '<span class="badge" id="navAttBadge" style="display:none"></span>' : '') +
      '</div>';
  }).join('');
  nav.onclick = (e) => {
    const it = e.target.closest('.nav-item');
    if (it) go(it.dataset.page);
  };
}

function go(page) {
  cur = page;
  if (page === 'seats') seatTab = 'seat';
  if (page === 'attendance') attTab = 'roll';
  if (page === 'discipline') discTab = 'violation';
  $$('.nav-item').forEach(n => n.classList.toggle('active', n.dataset.page === page));
  const item = NAV.find(n => n.id === page);
  $('#crumb').textContent = item ? item.name : '工作台';
  window.scrollTo(0, 0);
  renderPage();
}

function renderPage() {
  const box = $('#page');
  const fn = PAGES[cur] || PAGES.home;
  box.innerHTML = fn();
  const after = AFTER[cur];
  if (after) after();
  updateBadges();
}

const PAGES = {};
const AFTER = {};

function updateBadges() {
  const el = $('#navAttBadge');
  if (!el) return;
  const n = pendingLeaves().length;
  el.style.display = n ? '' : 'none';
  el.textContent = n;
}

/* ---------- 业务小工具 ---------- */
function pendingLeaves() {
  const t = todayStr();
  return (S.leaves || []).filter(l => !l.returned && l.to >= t);
}

function ttPeriods() {
  if (!S.timetable) S.timetable = { periods: [], cells: {} };
  if (!Array.isArray(S.timetable.periods)) S.timetable.periods = [];
  if (!S.timetable.cells) S.timetable.cells = {};
  return S.timetable.periods;
}

function lessonsToday() {
  const d = new Date().getDay();
  const day = d === 0 ? 7 : d;
  const out = [];
  ttPeriods().forEach((per, i) => {
    const v = S.timetable.cells[day + '-' + per.id];
    if (v) out.push({ p: i + 1, label: per.label, time: per.time, text: v });
  });
  return out;
}

function watchList() {
  const out = [];
  const t = todayStr();
  const da = new Date(Date.now() - 6 * 86400000);
  const weekAgo = da.getFullYear() + '-' + pad(da.getMonth() + 1) + '-' + pad(da.getDate());
  (S.students || []).forEach(s => {
    // 连续迟到/旷课
    const recent = (S.attendance || []).filter(a => a.studentId === s.id && a.date >= weekAgo && a.date <= t);
    const bad = recent.filter(a => a.type === '迟到' || a.type === '旷课' || a.type === '早退').length;
    if (bad >= 2) out.push({ id: s.id, name: s.name, why: '本周考勤异常 ' + bad + ' 次' });
    // 重点标签未谈话
    if ((s.tags || []).some(x => x === '心理关注' || x === '厌学')) {
      const talked = (S.talks || []).some(x => x.studentId === s.id && x.date >= weekAgo);
      if (!talked) out.push({ id: s.id, name: s.name, why: '重点关注，本周未谈话' });
    }
  });
  // 重点关注名单到期未访谈
  const t2 = todayStr();
  (S.psychWatch || []).forEach(w => {
    const st = stuById(w.studentId);
    if (!st) return;
    if (w.nextDate && w.nextDate <= t2) {
      out.push({ id: st.id, name: st.name, why: (WATCH_LEVELS[w.level] || WATCH_LEVELS.yellow).name + '名单，该访谈了' });
    }
  });
  return out.slice(0, 10);
}

function scoreOf(sid) {
  return (S.scores || []).filter(r => r.studentId === sid).reduce((a, r) => a + (parseInt(r.delta, 10) || 0), 0);
}

function attendanceOn(date) {
  return (S.attendance || []).filter(a => a.date === date);
}

/* ==========================================================
   首页
   ========================================================== */
PAGES.home = function () {
  const st = S.settings || {};
  const h = new Date().getHours();
  const greet = h < 6 ? '凌晨好' : h < 11 ? '早上好' : h < 14 ? '中午好' : h < 18 ? '下午好' : '晚上好';
  const t = todayStr();
  const att = attendanceOn(t);
  const absent = att.filter(a => a.type === '旷课').length;
  const late = att.filter(a => a.type === '迟到').length;
  const onLeave = att.filter(a => ['事假', '病假', '请假'].includes(a.type)).length;
  const today = new Date();
  const ls = lessonsToday();
  const pend = pendingLeaves();
  const watch = watchList();
  const todos = (S.todos || []).filter(x => !x.done).slice(0, 5);

  return `
  <div class="hero">
    <div>
      <h2>${greet}，${esc(st.teacher || '老师')}</h2>
      <p>${today.getFullYear()}年${today.getMonth() + 1}月${today.getDate()}日 ${weekdayName(today)} · 第 ${weekNo()} 周 ·
        <b style="color:var(--brand-deep)">${esc(st.className || '')}</b>班${(S.classes || []).length > 1 ? ' · 右上角可切换班级' : ''}</p>
    </div>
    <div class="motto">${esc(st.motto || '一屋不扫，何以扫天下')}</div>
  </div>

  <div class="grid g4 mb12">
    <div class="stat brand" onclick="go('students')">
      <div class="k">👥 在班学生</div><div class="v">${(S.students || []).length}<small>人</small></div>
    </div>
    <div class="stat ${late ? 'warn' : ''}" onclick="go('attendance')">
      <div class="k">⏰ 今日异常</div><div class="v">${late + absent}<small>人次</small></div>
    </div>
    <div class="stat ${onLeave ? 'ok' : ''}" onclick="go('attendance')">
      <div class="k">📄 请假在假</div><div class="v">${onLeave}<small>人</small></div>
    </div>
    <div class="stat ${pend.length ? 'warn' : ''}" onclick="go('attendance')">
      <div class="k">🔔 待销假</div><div class="v">${pend.length}<small>人</small></div>
    </div>
  </div>

  <div class="grid g2">
    <div class="card">
      <div class="card-head">
        <div class="card-title">📅 今天我的课 <span class="card-sub">${ls.length ? ls.length + ' 节' : '今天没课'}</span></div>
        <button class="btn sm ghost" onclick="go('timetable')">课表</button>
      </div>
      <div class="today-list">
        ${ls.length ? ls.map(x => `<div class="today-item"><span class="time">${esc(x.label || ('第' + x.p + '节'))}${x.time ? '<br><span style="font-size:10px;color:var(--ink-3)">' + esc(x.time) + '</span>' : ''}</span><span class="dot"></span><span>${esc(x.text)}</span></div>`).join('')
      : '<div class="empty"><span class="ico">☕</span>今天没有安排课程</div>'}
      </div>
    </div>

    <div class="card">
      <div class="card-head">
        <div class="card-title">👀 需要关注 <span class="card-sub">${watch.length} 人</span></div>
        <button class="btn sm ghost" onclick="go('students')">档案</button>
      </div>
      ${watch.length ? `<div class="today-list">${watch.map(w => `
        <div class="today-item" style="cursor:pointer" onclick="openStudent('${w.id}')">
          <span class="dot" style="background:var(--red)"></span>
          <b>${esc(w.name)}</b><span style="color:var(--ink-soft);font-size:12.5px">${esc(w.why)}</span>
        </div>`).join('')}</div>`
      : '<div class="empty"><span class="ico">🌿</span>都很平稳，没有需要特别关注的学生</div>'}
    </div>
  </div>

  <div class="card mt16">
    <div class="card-head"><div class="card-title">⚡ 快捷操作</div></div>
    <div class="quick">
      <div class="quick-item" onclick="go('attendance')"><span class="ico">✅</span><span class="txt">今日点名</span></div>
      <div class="quick-item" onclick="openViolation()"><span class="ico">📝</span><span class="txt">记违纪</span></div>
      <div class="quick-item" onclick="openTalk()"><span class="ico">💬</span><span class="txt">记谈话</span></div>
      <div class="quick-item" onclick="openVisit()"><span class="ico">📞</span><span class="txt">家访沟通</span></div>
      <div class="quick-item" onclick="openScore()"><span class="ico">⭐</span><span class="txt">加扣分</span></div>
      <div class="quick-item" onclick="go('seats')"><span class="ico">🪑</span><span class="txt">座位表</span></div>
      <div class="quick-item" onclick="go('ledger')"><span class="ico">🗂</span><span class="txt">导台账</span></div>
      <div class="quick-item" onclick="go('settings')"><span class="ico">⚙️</span><span class="txt">备份</span></div>
    </div>
  </div>

  <div class="grid g2 mt16">
    <div class="card">
      <div class="card-head"><div class="card-title">📌 我的待办</div>
        <button class="btn sm" onclick="addTodo()">+ 添加</button></div>
      <div class="today-list">
        ${todos.length ? todos.map(x => `
        <div class="today-item">
          <input type="checkbox" onchange="toggleTodo('${x.id}', this.checked)" style="cursor:pointer">
          <span style="flex:1">${esc(x.text)}</span>
          ${x.due ? `<span style="font-size:11.5px;color:var(--ink-3)">${esc(x.due)}</span>` : ''}
        </div>`).join('') : '<div class="empty"><span class="ico">📭</span>暂无待办，点「添加」记一条</div>'}
      </div>
    </div>

    <div class="card">
      <div class="card-head">
        <div class="card-title">🚦 重点关注</div>
        <button class="btn sm ghost" onclick="go('watch')">名单</button>
      </div>
      ${(function () {
      const ws = (S.psychWatch || []).slice().sort((a, b) => ({ red: 0, yellow: 1, green: 2 }[a.level] ?? 9) - ({ red: 0, yellow: 1, green: 2 }[b.level] ?? 9));
      if (!ws.length) return '<div class="empty"><span class="ico">🌿</span>目前没有需要特别盯着的学生</div>';
      return '<div class="today-list">' + ws.slice(0, 6).map(w => {
        const st2 = stuById(w.studentId);
        if (!st2) return '';
        const lv = WATCH_LEVELS[w.level] || WATCH_LEVELS.yellow;
        const due = w.nextDate && w.nextDate <= todayStr();
        const lastTalk = (S.psychInterviews || []).filter(x => x.studentId === w.studentId)
          .sort((a, b) => (b.date || '').localeCompare(a.date || ''))[0];
        return `<div class="today-item" style="cursor:pointer" onclick="openStudent('${st2.id}')">
            <span class="tag ${lv.cls}">${lv.name}</span>
            <b>${esc(st2.name)}</b>
            <span style="color:var(--ink-soft);font-size:12.5px;flex:1">${esc(w.reason || '')}</span>
            <span style="font-size:11.5px;color:${due ? 'var(--red)' : 'var(--ink-3)'}">
              ${lastTalk ? '上次 ' + esc(lastTalk.date.slice(5)) : '未访谈'}${due ? ' · 到期' : ''}</span>
          </div>`;
      }).join('') + '</div>';
    })()}
    </div>

    <div class="card">
      <div class="card-head"><div class="card-title">🔔 待销假 / 提醒</div></div>
      <div class="today-list">
        ${pend.length ? pend.slice(0, 6).map(l => `
        <div class="today-item">
          <span class="dot" style="background:var(--sand)"></span>
          <b>${esc(stuName(l.studentId))}</b>
          <span style="color:var(--ink-soft);font-size:12.5px">${esc(l.type || '请假')} ${esc(l.from)} 至 ${esc(l.to)}</span>
          <button class="btn sm" style="margin-left:auto" onclick="doReturn('${l.id}')">销假</button>
        </div>`).join('') : '<div class="empty"><span class="ico">✨</span>没有待销假的请假条</div>'}
      </div>
    </div>
  </div>`;
};

function addTodo() {
  modal('添加待办',
    `<div class="field"><label>内容</label><input class="input" id="tdText" placeholder="例如：联系李国庆家长"></div>
     <div class="field"><label>截止日期（可不填）</label><input class="input" id="tdDue" type="date"></div>`,
    '<button class="btn" data-close>取消</button><button class="btn primary" id="tdOk">添加</button>');
  $('#tdText').focus();
  $('#tdOk').onclick = () => {
    const text = $('#tdText').value.trim();
    if (!text) return toast('请填写内容');
    S.todos.push({ id: uid('td'), text: text, due: $('#tdDue').value, done: false, createdAt: nowStr() });
    closeModal(); save(true);
  };
}

function toggleTodo(id, done) {
  const t = S.todos.find(x => x.id === id);
  if (t) { t.done = done; t.doneAt = done ? nowStr() : ''; save(true); }
}

/* ==========================================================
   学生档案
   ========================================================== */
let stuFilter = '';
let stuTagFilter = '';

PAGES.students = function () {
  const list = byNo(S.students);
  return `
  <div class="stu-layout">
    <div class="stu-list">
      <div class="search-wrap">
        <input class="input" id="stuSearch" placeholder="搜索姓名 / 标签" value="${esc(stuFilter)}" autocomplete="off">
        <div class="chip-row mt8">
          ${['全部', '重点关注', '留守', '单亲', '低保'].map(t =>
    `<span class="chip ${(stuTagFilter === t || (t === '全部' && !stuTagFilter)) ? 'on' : ''}"
              onclick="setStuTag('${t}')">${t}</span>`).join('')}
        </div>
      </div>
      <div class="stu-scroll" id="stuScroll">${stuListHTML()}</div>
    </div>
    <div class="stu-detail" id="stuDetail">${curStudent && stuById(curStudent) ? stuDetailHTML(curStudent) : stuEmptyHTML()}</div>
  </div>`;
};

AFTER.students = function () {
  const box = $('#stuSearch');
  if (!box) return;
  box.addEventListener('input', (e) => {
    if (e.isComposing) return;
    stuFilter = e.target.value.trim();
    $('#stuScroll').innerHTML = stuListHTML();
  });
};

function stuEmptyHTML() {
  return '<div class="empty" style="padding-top:110px"><span class="ico">👈</span>从左侧选择一名学生查看档案</div>';
}

function stuListHTML() {
  let list = byNo(S.students);
  if (stuFilter) list = list.filter(s => s.name.includes(stuFilter) || (s.tags || []).some(t => t.includes(stuFilter)));
  if (stuTagFilter && stuTagFilter !== '全部') {
    list = list.filter(s => (s.tags || []).some(t => t === stuTagFilter || (stuTagFilter === '重点关注' && ['心理关注', '厌学', '单亲', '低保', '留守'].includes(t))));
  }
  if (!list.length) return '<div class="empty"><span class="ico">🔍</span>没有匹配的学生</div>';
  return list.map(s => `
    <div class="stu-row ${curStudent === s.id ? 'active' : ''}" onclick="openStudent('${s.id}')">
      <span class="no">${s.no || ''}</span>
      <span class="nm">${esc(s.name)}</span>
      ${(s.tags || []).length ? `<span class="dot"></span>` : ''}
    </div>`).join('');
}

function setStuTag(t) {
  stuTagFilter = t === '全部' ? '' : t;
  renderPage();
}

function openStudent(id) {
  curStudent = id;
  if (cur !== 'students') { go('students'); return; }
  const detail = $('#stuDetail');
  if (detail) detail.innerHTML = stuDetailHTML(id);
  const scroll = $('#stuScroll');
  if (scroll) scroll.innerHTML = stuListHTML();
}

function stuTimeline(id) {
  const ev = [];
  (S.attendance || []).filter(a => a.studentId === id).forEach(a => ev.push({
    date: a.date, kind: 'warn', label: '考勤', text: `${a.type}${a.note ? '（' + a.note + '）' : ''}`,
  }));
  (S.violations || []).filter(a => a.studentId === id).forEach(a => ev.push({
    date: a.date, kind: 'warn', label: '违纪', text: `${a.type}${a.detail ? '：' + a.detail : ''}${a.handle ? '｜处理：' + a.handle : ''}`,
  }));
  (S.talks || []).filter(a => a.studentId === id).forEach(a => ev.push({
    date: a.date, kind: '', label: '谈话', text: `${a.type || '谈心'}：${a.content || ''}`,
  }));
  (S.visits || []).filter(a => a.studentId === id).forEach(a => ev.push({
    date: a.date, kind: 'home', label: '家校', text: `${a.type || '电话'}：${a.content || ''}`,
  }));
  (S.psychInterviews || []).filter(a => a.studentId === id).forEach(a => ev.push({
    date: a.date, kind: 'home', label: '心理访谈',
    text: `${a.reason || ''}｜${a.content || ''}${a.follow ? '（' + a.follow + '）' : ''}`,
  }));
  (S.scores || []).filter(a => a.studentId === id).forEach(a => ev.push({
    date: a.date, kind: (parseInt(a.delta, 10) || 0) >= 0 ? 'good' : 'warn',
    label: '德育', text: `${(parseInt(a.delta, 10) || 0) >= 0 ? '+' : ''}${a.delta} ${a.reason || ''}`,
  }));
  return ev.filter(e => e.date).sort((a, b) => (b.date || '').localeCompare(a.date || ''));
}

function stuDetailHTML(id) {
  const s = stuById(id);
  if (!s) return stuEmptyHTML();
  const ev = stuTimeline(id);
  const sc = scoreOf(id);
  const att = (S.attendance || []).filter(a => a.studentId === id);
  const attCount = {};
  att.forEach(a => { attCount[a.type] = (attCount[a.type] || 0) + 1; });
  const recentLeaves = (S.leaves || []).filter(l => l.studentId === id && !l.returned);

  return `
  <div class="stu-hero">
    <div class="avatar">${esc(s.name.slice(0, 1))}</div>
    <div style="flex:1">
      <div class="nm">${esc(s.name)}
        <span class="tag ${s.gender === '女' ? 'p' : 'b'}">${esc(s.gender || '')}</span>
        ${(s.tags || []).map(t => `<span class="tag s">${esc(t)}</span>`).join('')}
        ${recentLeaves.length ? `<span class="tag r">在假中</span>` : ''}
        ${(function () {
      const w = (S.psychWatch || []).find(x => x.studentId === id);
      if (!w) return '';
      const lv = WATCH_LEVELS[w.level] || WATCH_LEVELS.yellow;
      return `<span class="tag ${lv.cls}">${lv.name}关注</span>`;
    })()}
      </div>
      <div style="font-size:12.5px;color:var(--ink-soft)">
        学号 ${esc(s.no || '—')} · 累计德育分 <b style="color:${sc >= 0 ? 'var(--green-deep)' : 'var(--red)'}">${sc}</b>
        · 考勤异常 ${att.length} 次
      </div>
    </div>
    <div class="btn-row">
      <button class="btn sm" onclick="openStudentEdit('${id}')">编辑资料</button>
      <button class="btn sm" onclick="openPsych(null,'${id}')">+ 访谈</button>
      <button class="btn sm" onclick="openVisit(null,'${id}')">+ 家校</button>
      <button class="btn sm ghost" onclick="curProfile='${id}';go('profile')">情况册</button>
    </div>
  </div>

  <div class="stu-meta">
    <div><span>身份证号</span>${esc(s.idcard || '—')}</div>
    <div><span>出生日期</span>${esc(s.birth || '—')}</div>
    <div><span>本人电话</span>${esc(s.phone || '—')}</div>
    <div><span>监护人</span>${esc(s.guardian || '—')}${s.relation ? '（' + esc(s.relation) + '）' : ''}</div>
    <div><span>监护人电话</span>${esc(s.guardianPhone || '—')}</div>
    <div><span>住宿情况</span>${s.boarding ? '住宿' : '走读'}</div>
    <div style="grid-column:1/-1"><span>家庭住址</span>${esc(s.address || '—')}</div>
  </div>

  <div style="display:flex;gap:8px;margin-bottom:10px">
    <span class="tag b">考勤 ${att.length}</span>
    ${Object.keys(attCount).map(k => `<span class="tag">${esc(k)} ${attCount[k]}</span>`).join('')}
  </div>

  <div class="card-title" style="margin:16px 0 12px">📋 成长时间线 <span class="card-sub">${ev.length} 条记录</span></div>
  ${ev.length ? `<div class="timeline">${ev.slice(0, 40).map(e => `
    <div class="tl-item ${e.kind}">
      <div class="tl-head"><b>${esc(e.date)}</b>
        <span class="tag ${e.label === '德育' ? 'g' : e.label === '家校' ? 's' : e.label === '考勤' || e.label === '违纪' ? 'r' : 'b'}">${esc(e.label)}</span></div>
      <div class="tl-body">${esc(e.text)}</div>
    </div>`).join('')}</div>`
      : '<div class="empty"><span class="ico">🌱</span>还没有记录。谈话、家访、考勤、奖惩都会自动汇总到这里</div>'}

  ${s.note ? `<div class="card-title" style="margin:18px 0 8px">📝 备注</div><div style="font-size:13px;color:var(--ink-soft);white-space:pre-wrap">${esc(s.note)}</div>` : ''}
  `;
}

function openStudentEdit(id) {
  const s = stuById(id) || {};
  modal('编辑学生资料',
    `<div class="field-row">
      <div class="field"><label>姓名</label><input class="input" id="eName" value="${esc(s.name || '')}"></div>
      <div class="field"><label>性别</label>
        <select class="select" id="eGender">
          <option ${s.gender === '男' ? 'selected' : ''}>男</option>
          <option ${s.gender === '女' ? 'selected' : ''}>女</option>
        </select></div>
    </div>
    <div class="field-row">
      <div class="field"><label>序号</label><input class="input" id="eNo" type="number" value="${esc(s.no || '')}"></div>
      <div class="field"><label>身份证号</label><input class="input" id="eIdcard" value="${esc(s.idcard || '')}"></div>
    </div>
    <div class="field-row">
      <div class="field"><label>本人电话</label><input class="input" id="ePhone" value="${esc(s.phone || '')}"></div>
      <div class="field"><label>住宿情况</label>
        <select class="select" id="eBoard">
          <option value="1" ${s.boarding !== false ? 'selected' : ''}>住宿</option>
          <option value="0" ${s.boarding === false ? 'selected' : ''}>走读</option>
        </select></div>
    </div>
    <div class="field-row">
      <div class="field"><label>监护人</label><input class="input" id="eGuardian" value="${esc(s.guardian || '')}"></div>
      <div class="field"><label>关系</label><input class="input" id="eRelation" value="${esc(s.relation || '')}" placeholder="父子 / 母子 / 祖孙"></div>
    </div>
    <div class="field"><label>监护人电话</label><input class="input" id="eGPhone" value="${esc(s.guardianPhone || '')}"></div>
    <div class="field"><label>家庭住址</label><input class="input" id="eAddress" value="${esc(s.address || '')}"></div>
    <div class="field"><label>标签（可多选）</label>
      <div class="chip-row" id="eTags">${TAGS.map(t => `<span class="chip ${(s.tags || []).includes(t) ? 'on' : ''}" data-tag="${t}">${t}</span>`).join('')}</div>
    </div>
    <div class="field"><label>备注</label><textarea class="textarea" id="eNote">${esc(s.note || '')}</textarea></div>`,
    '<button class="btn" data-close>取消</button><button class="btn primary" id="eOk">保存</button>', { wide: true });

  $('#eTags').onclick = (e) => {
    const c = e.target.closest('.chip');
    if (c) c.classList.toggle('on');
  };
  $('#eOk').onclick = () => {
    const o = s.id ? s : { id: uid('s'), tags: [] };
    o.name = $('#eName').value.trim();
    if (!o.name) return toast('姓名不能为空');
    o.gender = $('#eGender').value;
    o.no = parseInt($('#eNo').value, 10) || 0;
    o.idcard = $('#eIdcard').value.trim();
    if (o.idcard.length === 18) o.birth = o.idcard.slice(6, 10) + '-' + o.idcard.slice(10, 12) + '-' + o.idcard.slice(12, 14);
    o.phone = $('#ePhone').value.trim();
    o.boarding = $('#eBoard').value === '1';
    o.guardian = $('#eGuardian').value.trim();
    o.relation = $('#eRelation').value.trim();
    o.guardianPhone = $('#eGPhone').value.trim();
    o.address = $('#eAddress').value.trim();
    o.tags = $$('#eTags .chip.on').map(c => c.dataset.tag);
    o.note = $('#eNote').value.trim();
    if (!s.id) { o.seat = {}; S.students.push(o); }
    closeModal();
    if (!curStudent) curStudent = o.id;
    save(true);
    toast('已保存');
  };
}

/* ==========================================================
   座位表（可拖动）+ 值日表
   ========================================================== */
let seatTab = 'seat';
let dragSrc = null;   // {studentId} 或 {fromGroup, fromRow}

PAGES.seats = function () {
  return `
  <div class="tabs">
    <div class="tab ${seatTab === 'seat' ? 'active' : ''}" onclick="seatTabSet('seat')">🪑 座位表</div>
    <div class="tab ${seatTab === 'duty' ? 'active' : ''}" onclick="seatTabSet('duty')">🧹 值日表</div>
  </div>
  <div id="seatPane">${seatTab === 'seat' ? seatPaneHTML() : dutyPaneHTML()}</div>`;
};

AFTER.seats = function () { bindSeatDnD(); };

function seatTabSet(t) { seatTab = t; renderPage(); }

function seatMap() {
  const m = {};
  (S.students || []).forEach(s => {
    const sea = s.seat || {};
    if (sea.group && sea.row) m[sea.group + '-' + sea.row] = s;
  });
  return m;
}

function seatPaneHTML() {
  const groups = parseInt(S.settings.seatGroups || 6, 10);
  const rows = parseInt(S.settings.seatRows || 7, 10);
  const m = seatMap();
  const unseated = (S.students || []).filter(s => !(s.seat && s.seat.group && s.seat.row));
  const total = (S.students || []).length;

  let head = '<div class="seat-gutter-h"></div>';
  for (let g = 1; g <= groups; g++) {
    head += `<div class="seat-col-head" draggable="true" data-col="${g}" title="按住拖到另一组可整列交换">
               <span class="col-name">${g}组</span><span class="col-grip">⋮⋮</span></div>`;
  }

  let body = '';
  for (let r = 1; r <= rows; r++) {
    body += `<div class="seat-row-head" draggable="true" data-row="${r}" title="按住拖到另一行可整行交换">
               <span class="row-grip">≡</span><span class="row-name">${r}</span></div>`;
    for (let g = 1; g <= groups; g++) {
      const key = g + '-' + r;
      const st = m[key];
      if (st) {
        body += `<div class="seat-cell filled ${st.gender === '女' ? 'female' : ''}" draggable="true"
                   data-key="${key}" data-sid="${st.id}" title="${esc(st.name)} · 双击查看档案">
                   <span class="sgroup">${st.no || ''}</span>
                   <span class="sname">${esc(st.name)}</span></div>`;
      } else {
        body += `<div class="seat-cell empty-slot" data-key="${key}">·</div>`;
      }
    }
  }

  return `
  <div class="card">
    <div class="card-head">
      <div class="card-title">🪑 ${esc(S.settings.className || '')}班座次表
        <span class="card-sub">${total - unseated.length} / ${total} 人已排座</span></div>
      <div class="btn-row">
        <button class="btn sm" onclick="seatAdjust()">调整行列</button>
        <button class="btn sm" onclick="seatAutoFill()">自动补齐</button>
        <button class="btn sm" onclick="exportSeat()">导出座次表</button>
      </div>
    </div>
    <div class="seat-stage">
      <div class="podium">讲 台</div>
      <div class="seat-grid" id="seatGrid"
           style="grid-template-columns:44px repeat(${groups},minmax(0,1fr))">
        ${head}
        ${body}
      </div>
      <div class="seat-side">前 门 &nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp; 后 门</div>
    </div>
    <div class="mt16">
      <div class="card-title" style="font-size:13px;margin-bottom:8px">未排座学生
        <span class="card-sub">${unseated.length} 人，拖进上方空格即可入座</span></div>
      <div class="seat-pool" id="seatPool">
        ${unseated.length ? unseated.map(st => `<span class="chip" draggable="true" data-sid="${st.id}">${esc(st.name)}</span>`).join('')
      : '<span class="hint">全部学生都已排好座位 ✓</span>'}
      </div>
    </div>
    <div class="help mt12">
      拖动学生 = 换座位（落到有人位置自动互换）；拖动上方「1组 2组」= 整组交换；
      拖动左侧行号 = 整行交换。改动自动保存。
    </div>
  </div>`;
}

function bindSeatDnD() {
  const grid = $('#seatGrid');
  if (!grid) return;
  let src = null;   // {kind:'cell'|'chip'|'col'|'row', sid, key, col, row}

  function clearMarks() {
    $$('.seat-cell, .seat-col-head, .seat-row-head').forEach(c =>
      c.classList.remove('dragging', 'drop-target'));
  }

  grid.addEventListener('dragstart', (e) => {
    const colH = e.target.closest('.seat-col-head');
    const rowH = e.target.closest('.seat-row-head');
    const cell = e.target.closest('.seat-cell');
    if (colH) {
      src = { kind: 'col', col: parseInt(colH.dataset.col, 10) };
      colH.classList.add('dragging');
    } else if (rowH) {
      src = { kind: 'row', row: parseInt(rowH.dataset.row, 10) };
      rowH.classList.add('dragging');
    } else if (cell && cell.dataset.sid) {
      src = { kind: 'cell', sid: cell.dataset.sid, key: cell.dataset.key };
      cell.classList.add('dragging');
    } else {
      e.preventDefault();
      return;
    }
    e.dataTransfer.effectAllowed = 'move';
    try { e.dataTransfer.setData('text/plain', 'x'); } catch (err) { }
  });

  grid.addEventListener('dragend', () => { clearMarks(); src = null; });

  grid.addEventListener('dragover', (e) => {
    const t = e.target.closest('.seat-cell, .seat-col-head, .seat-row-head');
    if (!t || !src) return;
    if (src.kind === 'col' && !t.classList.contains('seat-col-head')) return;
    if (src.kind === 'row' && !t.classList.contains('seat-row-head')) return;
    if ((src.kind === 'cell') && (t.classList.contains('seat-col-head') || t.classList.contains('seat-row-head'))) return;
    e.preventDefault();
    $$('.seat-cell, .seat-col-head, .seat-row-head').forEach(c => c.classList.remove('drop-target'));
    t.classList.add('drop-target');
  });

  grid.addEventListener('dragleave', (e) => {
    const t = e.target.closest('.seat-cell, .seat-col-head, .seat-row-head');
    if (t) t.classList.remove('drop-target');
  });

  grid.addEventListener('drop', (e) => {
    const t = e.target.closest('.seat-cell, .seat-col-head, .seat-row-head');
    if (!t || !src) return;
    e.preventDefault();
    if (src.kind === 'col' && t.classList.contains('seat-col-head')) {
      swapCols(src.col, parseInt(t.dataset.col, 10));
    } else if (src.kind === 'row' && t.classList.contains('seat-row-head')) {
      swapRows(src.row, parseInt(t.dataset.row, 10));
    } else if ((src.kind === 'cell' || src.kind === 'chip') && t.classList.contains('seat-cell')) {
      moveStudentTo(src.sid, t.dataset.key);
    }
    clearMarks();
    src = null;
  });

  const pool = $('#seatPool');
  if (pool) {
    pool.addEventListener('dragstart', (e) => {
      const chip = e.target.closest('.chip');
      if (!chip) return;
      src = { kind: 'chip', sid: chip.dataset.sid };
      e.dataTransfer.effectAllowed = 'move';
      try { e.dataTransfer.setData('text/plain', chip.dataset.sid); } catch (err) { }
    });
    pool.addEventListener('dragend', () => { src = null; });
  }
}

function parseKey(k) {
  const p = k.split('-').map(Number);
  return { group: p[0], row: p[1] };
}

function moveStudentTo(sid, toKey) {
  const target = parseKey(toKey);
  const m = seatMap();
  const occupant = m[toKey];
  const st = stuById(sid);
  if (!st) return;
  if (occupant && occupant.id === sid) return;
  const from = Object.assign({}, st.seat || {});
  if (occupant) occupant.seat = from;
  st.seat = { group: target.group, row: target.row };
  save(true);
  toast('已调整座位');
}

function swapCols(a, b) {
  if (!a || !b || a === b) return;
  (S.students || []).forEach(st => {
    const sea = st.seat || {};
    if (sea.group === a) sea.group = b;
    else if (sea.group === b) sea.group = a;
  });
  save(true);
  toast('已交换第 ' + a + ' 组和第 ' + b + ' 组');
}

function swapRows(a, b) {
  if (!a || !b || a === b) return;
  (S.students || []).forEach(st => {
    const sea = st.seat || {};
    if (sea.row === a) sea.row = b;
    else if (sea.row === b) sea.row = a;
  });
  save(true);
  toast('已交换第 ' + a + ' 行和第 ' + b + ' 行');
}

function seatAdjust() {
  modal('调整座位行列',
    `<div class="field-row">
      <div class="field"><label>组数（列）</label><input class="input" id="sgG" type="number" min="1" max="10" value="${S.settings.seatGroups || 6}"></div>
      <div class="field"><label>每列座位数（行）</label><input class="input" id="sgR" type="number" min="1" max="12" value="${S.settings.seatRows || 7}"></div>
    </div>
    <div class="help">调整后超出范围的座位会被移回「未排座」，不会丢学生。</div>`,
    '<button class="btn" data-close>取消</button><button class="btn primary" id="sgOk">应用</button>');
  $('#sgOk').onclick = () => {
    S.settings.seatGroups = Math.max(1, Math.min(10, parseInt($('#sgG').value, 10) || 6));
    S.settings.seatRows = Math.max(1, Math.min(12, parseInt($('#sgR').value, 10) || 7));
    (S.students || []).forEach(st => {
      const sea = st.seat || {};
      if (sea.group > S.settings.seatGroups || sea.row > S.settings.seatRows) st.seat = {};
    });
    closeModal(); save(true);
  };
}

function seatAutoFill() {
  const groups = parseInt(S.settings.seatGroups || 6, 10);
  const rows = parseInt(S.settings.seatRows || 7, 10);
  const m = {};
  (S.students || []).forEach(st => {
    if (st.seat && st.seat.group && st.seat.row) m[st.seat.group + '-' + st.seat.row] = st.id;
  });
  const free = [];
  for (let r = 1; r <= rows; r++) for (let g = 1; g <= groups; g++) {
    if (!m[g + '-' + r]) free.push({ group: g, row: r });
  }
  const unseated = (S.students || []).filter(st => !(st.seat && st.seat.group && st.seat.row));
  if (!unseated.length) return toast('没有未排座的学生');
  unseated.forEach((st, i) => {
    const spot = free[i];
    if (spot) st.seat = { group: spot.group, row: spot.row };
  });
  save(true);
  toast('已补齐 ' + Math.min(unseated.length, free.length) + ' 人');
}

function exportSeat() { doExport('seat'); }

/* ---- 值日表 ---- */
const WEEKDAYS = ['周一', '周二', '周三', '周四', '周五'];

function dutyPaneHTML() {
  const groups = parseInt(S.settings.seatGroups || 6, 10);
  const duties = S.duties || {};
  return `
  <div class="card">
    <div class="card-head">
      <div class="card-title">🧹 值日轮值表</div>
      <div class="btn-row">
        <button class="btn sm" onclick="dutyEdit()">编辑分组</button>
        <button class="btn sm" onclick="exportDuty()">导出值日表</button>
      </div>
    </div>
    <div class="tbl-wrap">
      <table class="tbl">
        <thead><tr><th>值日组</th><th>成员</th><th>负责人</th></tr></thead>
        <tbody>
        ${Array.from({ length: groups }, (_, i) => {
    const g = String(i + 1);
    const mem = duties[g] || [];
    return `<tr><td class="num">第 ${g} 组</td>
          <td>${mem.length ? mem.map(n => `<span class="tag">${esc(n)}</span>`).join('') : '<span style="color:var(--ink-3)">未分组</span>'}</td>
          <td>${esc(mem[0] || '—')}</td></tr>`;
  }).join('')}
        </tbody>
      </table>
    </div>
    <div class="card-title mt16" style="font-size:13px">本周轮值安排</div>
    <div class="tbl-wrap mt8">
      <table class="tbl">
        <thead><tr><th>日期</th>${WEEKDAYS.map(d => `<th>${d}</th>`).join('')}</tr></thead>
        <tbody>
          <tr><td><b>值日组</b></td>${WEEKDAYS.map((d, i) => `<td class="num">第 ${(i % groups) + 1} 组</td>`).join('')}</tr>
          <tr><td><b>成员</b></td>${WEEKDAYS.map((d, i) => {
    const mem = duties[String((i % groups) + 1)] || [];
    return `<td style="font-size:12px">${mem.length ? esc(mem.join('、')) : '—'}</td>`;
  }).join('')}</tr>
        </tbody>
      </table>
    </div>
    <div class="help mt12">每周从第 1 组开始轮，可按实际调整分组。</div>
  </div>`;
}

function dutyEdit() {
  const groups = parseInt(S.settings.seatGroups || 6, 10);
  const names = byNo(S.students).map(s => s.name);
  const body = Array.from({ length: groups }, (_, i) => {
    const g = String(i + 1);
    return `<div class="field"><label>第 ${g} 组（用「、」或逗号分隔）</label>
      <input class="input duty-g" data-g="${g}" value="${esc((S.duties[g] || []).join('、'))}" placeholder="从名单里挑 ${names.length} 人"></div>`;
  }).join('');
  modal('编辑值日分组', body + `<div class="help">可直接从名单复制姓名。留空的组视为未分组。</div>`,
    '<button class="btn" data-close>取消</button><button class="btn primary" id="dOk">保存</button>', { wide: true });
  $('#dOk').onclick = () => {
    const nd = {};
    $$('.duty-g').forEach(inp => {
      const arr = inp.value.split(/[、,，\s]+/).map(x => x.trim()).filter(Boolean);
      nd[inp.dataset.g] = arr;
    });
    S.duties = nd;
    closeModal(); save(true);
    toast('已保存值日分组');
  };
}

function exportDuty() {
  modal('导出值日表', '<p class="help">将导出为 Word 文档，可直接打印贴在教室。</p>',
    '<button class="btn" data-close>取消</button><button class="btn primary" id="edOk">导出</button>');
  $('#edOk').onclick = () => { closeModal(); doExport('duty'); };
}

/* ==========================================================
   我的课表
   ========================================================== */
const LESSON_TIMES = ['', '07:10', '08:30', '09:25', '10:35', '11:30', '14:30', '15:30'];
const DAY_NAMES = ['', '周一', '周二', '周三', '周四', '周五', '周六', '周日'];

PAGES.timetable = function () {
  const todayDow = new Date().getDay() === 0 ? 7 : new Date().getDay();
  const periods = ttPeriods();
  let rows = '';
  periods.forEach((per, i) => {
    rows += `<tr>
      <td class="period" title="点「节次管理」可增删排序">
        <div class="per-label">${esc(per.label || ('第' + (i + 1) + '节'))}</div>
        <div class="per-time">${esc(per.time || '')}</div>
      </td>`;
    for (let d = 1; d <= 7; d++) {
      const v = S.timetable.cells[d + '-' + per.id] || '';
      rows += `<td class="${v ? 'has' : ''} ${d === todayDow ? 'today' : ''}"
        data-day="${d}" data-pid="${per.id}"
        onclick="editLesson(${d},'${per.id}')"
        ondblclick="clearLesson(${d},'${per.id}')"
        title="${esc(v || '点击添加')}">${v ? esc(v) : '<span style="color:var(--ink-3);font-size:11px">+</span>'}</td>`;
    }
    rows += '</tr>';
  });
  const total = Object.keys(S.timetable.cells || {}).length;
  return `
  <div class="card">
    <div class="card-head">
      <div class="card-title">📅 我的周课表 <span class="card-sub">共 ${total} 节课 · 单击编辑，双击清空</span></div>
      <div class="btn-row">
        <button class="btn sm" onclick="periodManager()">节次管理</button>
        <button class="btn sm" onclick="ttClear()">清空</button>
        <button class="btn sm" onclick="exportTimetable()">导出课表</button>
      </div>
    </div>
    <div class="tt-wrap">
      <table class="tt">
        <thead><tr><th></th>${DAY_NAMES.slice(1).map(d => `<th>${d}</th>`).join('')}</tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
    <div class="help mt12">今天（${DAY_NAMES[todayDow]}）已高亮。点「节次管理」可增删节次、改上下课时间、调整顺序。</div>
  </div>`;
};

function editLesson(d, pid) {
  const key = d + '-' + pid;
  const cur2 = S.timetable.cells[key] || '';
  const per = ttPeriods().find(x => x.id === pid) || {};
  modal((DAY_NAMES[d] || '') + ' ' + (per.label || '') + (per.time ? '（' + per.time + '）' : ''),
    `<div class="field"><label>课程内容（可写课名 + 班级）</label>
      <input class="input" id="lsVal" value="${esc(cur2)}" placeholder="例如：基础化学 · 环境2601"></div>
     <div class="chip-row" id="lsQuick">
       ${['基础化学 · 环境2601', '心理健康 · 环境2601', '心理健康 · 电商2603', '班会', '晚自习', '社团'].map(v =>
      `<span class="chip" data-v="${esc(v)}">${esc(v)}</span>`).join('')}
     </div>`,
    '<button class="btn" data-close>取消</button><button class="btn primary" id="lsOk">保存</button>');
  const inp = $('#lsVal');
  inp.focus(); inp.select();
  $('#lsQuick').onclick = (e) => {
    const c = e.target.closest('.chip');
    if (c) inp.value = c.dataset.v;
  };
  $('#lsOk').onclick = () => {
    const v = inp.value.trim();
    if (v) S.timetable.cells[key] = v;
    else delete S.timetable.cells[key];
    closeModal(); save(true);
  };
}

function clearLesson(d, pid) {
  const key = d + '-' + pid;
  if (!S.timetable.cells[key]) return;
  delete S.timetable.cells[key];
  save(true);
  toast('已清空');
}

function ttClear() {
  confirmBox('确定清空整个课表吗？（节次设置保留，清空后不可恢复）', () => {
    S.timetable.cells = {};
    save(true);
  }, '清空');
}

function exportTimetable() { doExport('timetable'); }

/* ---- 节次管理：增删 / 改名 / 改时间 / 排序 ---- */
function periodManager() {
  const periods = ttPeriods();
  const rows = periods.map((per, i) => `
    <tr data-pid="${per.id}">
      <td style="text-align:center;color:var(--ink-3)">${i + 1}</td>
      <td><input class="input pm-label" value="${esc(per.label || '')}" placeholder="第${i + 1}节"></td>
      <td><input class="input pm-time" value="${esc(per.time || '')}" placeholder="08:30"></td>
      <td class="nowrap" style="text-align:center">
        <button class="btn sm ghost" onclick="periodMove('${per.id}',-1)" title="上移">↑</button>
        <button class="btn sm ghost" onclick="periodMove('${per.id}',1)" title="下移">↓</button>
        <button class="btn sm ghost" style="color:var(--red)" onclick="periodDelete('${per.id}')" title="删除">×</button>
      </td>
    </tr>`).join('');

  modal('节次管理',
    `<div class="tbl-wrap">
      <table class="tbl">
        <thead><tr><th style="width:44px">序号</th><th>节次名称</th><th style="width:120px">上课时间</th><th style="width:120px">操作</th></tr></thead>
        <tbody id="pmBody">${rows || '<tr><td colspan="4"><div class="empty">还没有节次，点下方「新增节次」</div></td></tr>'}</tbody>
      </table>
    </div>
    <div class="btn-row mt12">
      <button class="btn sm" onclick="periodAdd()">+ 新增节次</button>
      <button class="btn sm" onclick="periodReset()">恢复默认 7 节</button>
    </div>
    <div class="help mt12">改完点「保存」。删掉节次时，该节已排的课会一并清除。</div>`,
    '<button class="btn" data-close>取消</button><button class="btn primary" id="pmOk">保存</button>', { wide: true });

  $('#pmOk').onclick = () => {
    const out = [];
    $$('#pmBody tr[data-pid]').forEach(tr => {
      const pid = tr.dataset.pid;
      const label = tr.querySelector('.pm-label').value.trim();
      const time2 = tr.querySelector('.pm-time').value.trim();
      out.push({ id: pid, label: label || '一节课', time: time2 });
    });
    S.timetable.periods = out;
    closeModal(); save(true);
    toast('节次已更新');
  };
}

function periodAdd() {
  const body = $('#pmBody');
  if (!body) return;
  if (body.querySelector('.empty')) body.innerHTML = '';
  const pid = 'p' + Date.now().toString(36);
  const n = body.querySelectorAll('tr[data-pid]').length + 1;
  const tr = document.createElement('tr');
  tr.dataset.pid = pid;
  tr.innerHTML = `<td style="text-align:center;color:var(--ink-3)">${n}</td>
    <td><input class="input pm-label" value="第${n}节"></td>
    <td><input class="input pm-time" value=""></td>
    <td class="nowrap" style="text-align:center">
      <button class="btn sm ghost" onclick="periodMove('${pid}',-1)">↑</button>
      <button class="btn sm ghost" onclick="periodMove('${pid}',1)">↓</button>
      <button class="btn sm ghost" style="color:var(--red)" onclick="periodDelete('${pid}')">×</button>
    </td>`;
  body.appendChild(tr);
}

function periodMove(pid, dir) {
  const body = $('#pmBody');
  const tr = body.querySelector('tr[data-pid="' + pid + '"]');
  if (!tr) return;
  if (dir < 0 && tr.previousElementSibling) body.insertBefore(tr, tr.previousElementSibling);
  if (dir > 0 && tr.nextElementSibling) body.insertBefore(tr.nextElementSibling, tr);
  renumberPeriods();
}

function renumberPeriods() {
  $$('#pmBody tr[data-pid]').forEach((tr, i) => {
    tr.firstElementChild.textContent = i + 1;
    const lab = tr.querySelector('.pm-label');
    if (lab && /^第\d+节$/.test(lab.value)) lab.value = '第' + (i + 1) + '节';
  });
}

function periodDelete(pid) {
  const tr = $('#pmBody').querySelector('tr[data-pid="' + pid + '"]');
  if (!tr) return;
  Object.keys(S.timetable.cells).forEach(k => {
    if (k.endsWith('-' + pid)) delete S.timetable.cells[k];
  });
  tr.remove();
  renumberPeriods();
  toast('已删除该节（保存后生效）');
}

function periodReset() {
  confirmBox('恢复成默认 7 节（时间 07:10~15:30）？已排的课会按新节次顺序保留内容，可能错位。', () => {
    S.timetable.periods = [
      { id: 'p1', label: '第1节', time: '07:10' },
      { id: 'p2', label: '第2节', time: '08:30' },
      { id: 'p3', label: '第3节', time: '09:25' },
      { id: 'p4', label: '第4节', time: '10:35' },
      { id: 'p5', label: '第5节', time: '11:30' },
      { id: 'p6', label: '第6节', time: '14:30' },
      { id: 'p7', label: '第7节', time: '15:30' },
    ];
    save(true);
    toast('已恢复默认节次');
  }, '恢复');
}

/* ==========================================================
   考勤与请假
   ========================================================== */
let attDate = todayStr();
let attTab = 'roll';

PAGES.attendance = function () {
  return `
  <div class="tabs">
    <div class="tab ${attTab === 'roll' ? 'active' : ''}" onclick="attTabSet('roll')">✅ 每日考勤</div>
    <div class="tab ${attTab === 'leave' ? 'active' : ''}" onclick="attTabSet('leave')">📄 请假登记</div>
    <div class="tab ${attTab === 'stat' ? 'active' : ''}" onclick="attTabSet('stat')">📊 出勤统计</div>
  </div>
  <div id="attPane">${attTab === 'roll' ? rollPaneHTML() : attTab === 'leave' ? leavePaneHTML() : attStatHTML()}</div>`;
};

function attTabSet(t) { attTab = t; renderPage(); }

function rollPaneHTML() {
  const recs = attendanceOn(attDate);
  const map = {};
  recs.forEach(r => { map[r.studentId] = r; });
  const list = byNo(S.students);
  const abnormal = recs.length;
  return `
  <div class="card">
    <div class="card-head">
      <div class="card-title">✅ 每日考勤
        <span class="card-sub">默认全部到齐，只点异常的学生</span></div>
      <div class="btn-row">
        <input class="input" type="date" id="attDate" value="${attDate}" style="width:160px">
        <button class="btn sm" onclick="rollAllPresent()">全部到齐</button>
        <button class="btn sm" onclick="attExport()">导出出勤</button>
      </div>
    </div>
    <div class="fr mb12 fw">
      <div style="font-size:13px">${esc(S.settings.className || '')}班 · ${attDate} ${weekdayName(new Date(attDate + 'T00:00:00'))}
        <span class="tag b">异常 ${abnormal} 人次</span></div>
      <div class="chip-row">
        ${ATT_TYPES.map(t => `<span class="tag ${t === '旷课' ? 'r' : t === '迟到' ? 's' : 'b'}">${t}</span>`).join('')}
      </div>
    </div>
    <div class="att-grid">
      ${list.map(s => {
    const r = map[s.id];
    const cls = r ? (ATT_CLASS[r.type] || '') : '';
    return `<div class="att-cell ${cls}" data-sid="${s.id}" onclick="cycleAtt('${s.id}')" title="点击切换：正常→迟到→早退→旷课→事假→病假→正常">
          <div class="nm">${esc(s.name)}</div>
          <div class="st">${r ? esc(r.type) : '正常'}</div>
        </div>`;
  }).join('')}
    </div>
    <div class="help mt12">点一下切换状态，再点依次循环。修改自动保存。</div>
  </div>`;
}

AFTER.attendance = function () {
  const d = $('#attDate');
  if (d) d.onchange = () => { attDate = d.value || todayStr(); renderPage(); };
};

function cycleAtt(sid) {
  const idx = (S.attendance || []).findIndex(a => a.studentId === sid && a.date === attDate);
  const seq = ['', '迟到', '早退', '旷课', '事假', '病假'];
  let curType = idx >= 0 ? S.attendance[idx].type : '';
  let next = seq[(seq.indexOf(curType) + 1) % seq.length];
  if (idx >= 0) {
    if (!next) S.attendance.splice(idx, 1);
    else { S.attendance[idx].type = next; S.attendance[idx].updatedAt = nowStr(); }
  } else if (next) {
    S.attendance.push({ id: uid('at'), studentId: sid, date: attDate, type: next, note: '', createdAt: nowStr() });
  }
  save(true);
}

function rollAllPresent() {
  confirmBox('把 ' + attDate + ' 的所有异常记录清空（视为全部到齐）？', () => {
    S.attendance = (S.attendance || []).filter(a => a.date !== attDate);
    save(true);
    toast('已标记全部到齐');
  }, '全部到齐');
}

function attExport() {
  modal('导出出勤统计',
    `<div class="field"><label>统计月份</label><input class="input" type="month" id="exMonth" value="${attDate.slice(0, 7)}"></div>
     <div class="help">留空则导出全部记录；导出的文件会保存到「下载」文件夹。</div>`,
    '<button class="btn" data-close>取消</button><button class="btn primary" id="exOk">导出</button>');
  $('#exOk').onclick = () => {
    const month = $('#exMonth').value;
    closeModal();
    doExport('attendance', { month: month });
  };
}

/* ---- 请假 ---- */
function leavePaneHTML() {
  const list = (S.leaves || []).slice().sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
  const pend = pendingLeaves();
  return `
  <div class="card">
    <div class="card-head">
      <div class="card-title">📄 请假登记 <span class="card-sub">待销假 ${pend.length} 条</span></div>
      <button class="btn primary sm" onclick="openLeave()">+ 登记请假</button>
    </div>
    ${list.length ? `<div class="tbl-wrap"><table class="tbl">
      <thead><tr><th>学生</th><th>类型</th><th>起</th><th>止</th><th>事由</th><th>状态</th><th class="nowrap">操作</th></tr></thead>
      <tbody>${list.map(l => `
        <tr>
          <td><b>${esc(stuName(l.studentId))}</b></td>
          <td><span class="tag s">${esc(l.type || '请假')}</span></td>
          <td class="nowrap">${esc(l.from || '')}</td>
          <td class="nowrap">${esc(l.to || '')}</td>
          <td style="max-width:220px">${esc(l.reason || '')}</td>
          <td>${l.returned ? '<span class="tag g">已销假</span>' : (l.to < todayStr() ? '<span class="tag r">已过期未销</span>' : '<span class="tag b">在假中</span>')}</td>
          <td class="nowrap">${l.returned ? '' : `<button class="btn sm" onclick="doReturn('${l.id}')">销假</button>`}
            <button class="btn sm ghost" onclick="delLeave('${l.id}')">删除</button></td>
        </tr>`).join('')}</tbody></table></div>`
      : '<div class="empty"><span class="ico">📄</span>还没有请假记录</div>'}
  </div>`;
}

function openLeave(sid) {
  const sOpts = byNo(S.students).map(s => `<option value="${s.id}" ${sid === s.id ? 'selected' : ''}>${esc(s.name)}</option>`).join('');
  modal('登记请假',
    `<div class="field"><label>学生</label><select class="select" id="lvSid">${sOpts}</select></div>
     <div class="field-row">
       <div class="field"><label>类型</label>
         <select class="select" id="lvType">${['事假', '病假', '请假'].map(t => `<option>${t}</option>`).join('')}</select></div>
       <div class="field"><label>事由</label><input class="input" id="lvReason" placeholder="如：家中有事"></div>
     </div>
     <div class="field-row">
       <div class="field"><label>开始日期</label><input class="input" type="date" id="lvFrom" value="${todayStr()}"></div>
       <div class="field"><label>结束日期</label><input class="input" type="date" id="lvTo" value="${todayStr()}"></div>
     </div>
     <div class="field"><label>家长是否知情</label>
       <select class="select" id="lvKnown"><option>已电话确认</option><option>家长来校办理</option><option>未确认</option></select></div>`,
    '<button class="btn" data-close>取消</button><button class="btn primary" id="lvOk">登记</button>');
  $('#lvOk').onclick = () => {
    const sid2 = $('#lvSid').value;
    const from = $('#lvFrom').value, to = $('#lvTo').value;
    if (!sid2) return toast('请选择学生');
    if (!from || !to) return toast('请填写起止日期');
    if (to < from) return toast('结束日期不能早于开始日期');
    S.leaves.push({
      id: uid('lv'), studentId: sid2, type: $('#lvType').value, reason: $('#lvReason').value.trim(),
      from: from, to: to, known: $('#lvKnown').value, returned: false, createdAt: nowStr(),
    });
    // 同时记入考勤
    S.attendance.push({ id: uid('at'), studentId: sid2, date: from, type: $('#lvType').value, note: '请假', createdAt: nowStr() });
    closeModal(); save(true);
    toast('已登记请假');
  };
}

function doReturn(id) {
  const l = S.leaves.find(x => x.id === id);
  if (!l) return;
  l.returned = true;
  l.returnedAt = nowStr();
  save(true);
  toast('已销假');
}

function delLeave(id) {
  confirmBox('删除这条请假记录？', () => {
    S.leaves = S.leaves.filter(x => x.id !== id);
    save(true);
  }, '删除');
}

/* ---- 统计 ---- */
function attStatHTML() {
  const list = byNo(S.students);
  const curMonth = todayStr().slice(0, 7);
  const recs = (S.attendance || []).filter(a => (a.date || '').startsWith(curMonth));
  const agg = {};
  recs.forEach(r => {
    if (!agg[r.studentId]) agg[r.studentId] = {};
    agg[r.studentId][r.type] = (agg[r.studentId][r.type] || 0) + 1;
  });
  const rows = list.map(s => {
    const d = agg[s.id] || {};
    const tot = Object.values(d).reduce((a, b) => a + b, 0);
    return { s: s, d: d, tot: tot };
  }).filter(x => x.tot > 0).sort((a, b) => b.tot - a.tot);

  const typeTotals = {};
  recs.forEach(r => { typeTotals[r.type] = (typeTotals[r.type] || 0) + 1; });
  const maxV = Math.max(1, ...Object.values(typeTotals));

  return `
  <div class="card">
    <div class="card-head">
      <div class="card-title">📊 ${curMonth} 出勤统计 <span class="card-sub">共 ${recs.length} 条异常</span></div>
      <button class="btn sm" onclick="attExport()">导出</button>
    </div>
    <div class="grid g2">
      <div>
        <div class="card-title" style="font-size:13px;margin-bottom:10px">异常类型分布</div>
        ${Object.keys(typeTotals).length ? ATT_TYPES.filter(t => typeTotals[t]).map(t => `
          <div class="bar-row"><span class="bar-nm">${t}</span>
            <span class="bar"><i style="width:${Math.round(typeTotals[t] / maxV * 100)}%"></i></span>
            <span class="bar-v">${typeTotals[t]}</span></div>`).join('')
      : '<div class="empty" style="padding:20px">本月无异常</div>'}
      </div>
      <div>
        <div class="card-title" style="font-size:13px;margin-bottom:10px">需重点关注（异常 ≥ 3 次）</div>
        ${rows.filter(r => r.tot >= 3).length ? rows.filter(r => r.tot >= 3).map(r => `
          <div class="today-item" style="cursor:pointer" onclick="openStudent('${r.s.id}')">
            <b>${esc(r.s.name)}</b>
            <span style="color:var(--ink-soft);font-size:12.5px">${Object.keys(r.d).map(k => k + r.d[k]).join(' · ')}</span>
            <span class="tag r" style="margin-left:auto">${r.tot} 次</span>
          </div>`).join('') : '<div class="empty" style="padding:20px">没有异常次数偏多的学生</div>'}
      </div>
    </div>
    <div class="card-title mt16" style="font-size:13px;margin-bottom:8px">明细</div>
    <div class="tbl-wrap"><table class="tbl">
      <thead><tr><th>姓名</th>${ATT_TYPES.map(t => `<th class="num">${t}</th>`).join('')}<th class="num">合计</th></tr></thead>
      <tbody>${rows.length ? rows.map(r => `<tr>
        <td><b>${esc(r.s.name)}</b></td>
        ${ATT_TYPES.map(t => `<td class="num">${r.d[t] || ''}</td>`).join('')}
        <td class="num"><b>${r.tot}</b></td></tr>`).join('')
      : '<tr><td colspan="8"><div class="empty">本月还没有考勤记录</div></td></tr>'}</tbody>
    </table></div>
  </div>`;
}

/* ==========================================================
   违纪与谈话
   ========================================================== */
let discTab = 'violation';

PAGES.discipline = function () {
  return `
  <div class="tabs">
    <div class="tab ${discTab === 'violation' ? 'active' : ''}" onclick="discSet('violation')">⚠️ 违纪登记</div>
    <div class="tab ${discTab === 'talk' ? 'active' : ''}" onclick="discSet('talk')">💬 谈心谈话</div>
  </div>
  <div id="discPane">${discTab === 'violation' ? violationHTML() : talkHTML()}</div>`;
};

function discSet(t) { discTab = t; renderPage(); }

const VIO_TYPES = ['迟到', '早退', '旷课', '上课讲话', '玩手机', '顶撞老师', '打架', '抽烟', '仪容仪表', '宿舍违规', '其他'];

function violationHTML() {
  const list = (S.violations || []).slice().sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  return `
  <div class="card">
    <div class="card-head">
      <div class="card-title">⚠️ 违纪登记 <span class="card-sub">${list.length} 条</span></div>
      <button class="btn primary sm" onclick="openViolation()">+ 记录违纪</button>
    </div>
    ${list.length ? `<div class="tbl-wrap"><table class="tbl">
      <thead><tr><th>日期</th><th>学生</th><th>类型</th><th>详情</th><th>处理</th><th>扣分</th><th class="nowrap">操作</th></tr></thead>
      <tbody>${list.map(v => `<tr>
        <td class="nowrap">${esc(v.date || '')}</td>
        <td><b>${esc(stuName(v.studentId))}</b></td>
        <td><span class="tag r">${esc(v.type || '')}</span></td>
        <td style="max-width:260px">${esc(v.detail || '')}</td>
        <td style="max-width:200px">${esc(v.handle || '')}</td>
        <td class="num">${v.points ? '-' + v.points : ''}</td>
        <td class="nowrap"><button class="btn sm ghost" onclick="delViolation('${v.id}')">删除</button></td>
      </tr>`).join('')}</tbody></table></div>`
      : '<div class="empty"><span class="ico">🌿</span>还没有违纪记录</div>'}
  </div>`;
}

function openViolation(sid) {
  const sOpts = byNo(S.students).map(s => `<option value="${s.id}" ${sid === s.id ? 'selected' : ''}>${esc(s.name)}</option>`).join('');
  modal('记录违纪',
    `<div class="field-row">
       <div class="field"><label>学生</label><select class="select" id="viSid">${sOpts}</select></div>
       <div class="field"><label>日期</label><input class="input" type="date" id="viDate" value="${todayStr()}"></div>
     </div>
     <div class="field"><label>违纪类型</label>
       <select class="select" id="viType">${VIO_TYPES.map(t => `<option>${t}</option>`).join('')}</select></div>
     <div class="field"><label>具体情况</label><textarea class="textarea" id="viDetail" placeholder="时间、地点、经过"></textarea></div>
     <div class="field"><label>处理方式</label>
       <input class="input" id="viHandle" placeholder="如：批评教育、通知家长、写检讨"></div>
     <div class="field"><label>扣德育分</label>
       <input class="input" id="viPoints" type="number" value="2" min="0" max="50"></div>`,
    '<button class="btn" data-close>取消</button><button class="btn primary" id="viOk">保存</button>');
  $('#viOk').onclick = () => {
    const sid2 = $('#viSid').value;
    if (!sid2) return toast('请选择学生');
    const pts = parseInt($('#viPoints').value, 10) || 0;
    S.violations.push({
      id: uid('vi'), studentId: sid2, date: $('#viDate').value, type: $('#viType').value,
      detail: $('#viDetail').value.trim(), handle: $('#viHandle').value.trim(),
      points: pts, createdAt: nowStr(),
    });
    if (pts > 0) {
      S.scores.push({
        id: uid('sc'), studentId: sid2, date: $('#viDate').value, delta: -pts,
        reason: '违纪：' + $('#viType').value, refType: 'violation', createdAt: nowStr(),
      });
    }
    closeModal(); save(true);
    toast('已记录' + (pts > 0 ? '，同步扣 ' + pts + ' 分' : ''));
  };
}

function delViolation(id) {
  confirmBox('删除这条违纪记录？（关联的扣分不会自动撤销）', () => {
    S.violations = S.violations.filter(x => x.id !== id);
    save(true);
  }, '删除');
}

/* ---- 谈话 ---- */
const TALK_TYPES = ['日常谈心', '学习问题', '行为规范', '心理疏导', '家庭情况', '升学就业', '其他'];

function talkHTML() {
  const list = (S.talks || []).slice().sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  const month = todayStr().slice(0, 7);
  const thisMonth = list.filter(t => (t.date || '').startsWith(month)).length;
  return `
  <div class="card">
    <div class="card-head">
      <div class="card-title">💬 谈心谈话 <span class="card-sub">本月 ${thisMonth} 次 · 共 ${list.length} 次</span></div>
      <button class="btn primary sm" onclick="openTalk()">+ 记录谈话</button>
    </div>
    ${list.length ? `<div class="tbl-wrap"><table class="tbl">
      <thead><tr><th>日期</th><th>学生</th><th>类型</th><th>内容</th><th>效果</th><th class="nowrap">操作</th></tr></thead>
      <tbody>${list.map(t => `<tr>
        <td class="nowrap">${esc(t.date || '')}</td>
        <td><b>${esc(stuName(t.studentId))}</b></td>
        <td><span class="tag b">${esc(t.type || '')}</span></td>
        <td style="max-width:340px">${esc(t.content || '')}</td>
        <td style="max-width:180px">${esc(t.result || '')}</td>
        <td class="nowrap"><button class="btn sm ghost" onclick="delTalk('${t.id}')">删除</button></td>
      </tr>`).join('')}</tbody></table></div>`
      : '<div class="empty"><span class="ico">💬</span>还没有谈话记录</div>'}
  </div>`;
}

function openTalk(id, sid) {
  const sOpts = byNo(S.students).map(s => `<option value="${s.id}" ${sid === s.id ? 'selected' : ''}>${esc(s.name)}</option>`).join('');
  modal('记录谈心谈话',
    `<div class="field-row">
       <div class="field"><label>学生</label><select class="select" id="tkSid">${sOpts}</select></div>
       <div class="field"><label>日期</label><input class="input" type="date" id="tkDate" value="${todayStr()}"></div>
     </div>
     <div class="field"><label>谈话类型</label>
       <select class="select" id="tkType">${TALK_TYPES.map(t => `<option>${t}</option>`).join('')}</select></div>
     <div class="field"><label>谈话内容</label><textarea class="textarea" id="tkContent" placeholder="主要聊了什么、学生怎么回应"></textarea></div>
     <div class="field-row">
       <div class="field"><label>后续措施</label><input class="input" id="tkResult" placeholder="如：继续观察、联系家长"></div>
       <div class="field"><label>学生状态</label>
         <select class="select" id="tkState">
           <option>平稳</option><option>好转</option><option>仍需关注</option>
         </select></div>
     </div>`,
    '<button class="btn" data-close>取消</button><button class="btn primary" id="tkOk">保存</button>');
  $('#tkOk').onclick = () => {
    const sid2 = $('#tkSid').value;
    if (!sid2) return toast('请选择学生');
    const content = $('#tkContent').value.trim();
    if (!content) return toast('请填写谈话内容');
    S.talks.push({
      id: uid('tk'), studentId: sid2, date: $('#tkDate').value, type: $('#tkType').value,
      content: content, result: $('#tkResult').value.trim(), state: $('#tkState').value,
      createdAt: nowStr(),
    });
    closeModal(); save(true);
    toast('已保存谈话记录');
  };
}

function delTalk(id) {
  confirmBox('删除这条谈话记录？', () => {
    S.talks = S.talks.filter(x => x.id !== id);
    save(true);
  }, '删除');
}

/* ==========================================================
   德育量化
   ========================================================== */
PAGES.scores = function () {
  const list = byNo(S.students);
  const recs = S.scores || [];
  const agg = {};
  recs.forEach(r => { agg[r.studentId] = (agg[r.studentId] || 0) + (parseInt(r.delta, 10) || 0); });
  const ranked = list.map(s => ({ s: s, v: agg[s.id] || 0 })).sort((a, b) => b.v - a.v);
  const maxAbs = Math.max(1, ...ranked.map(r => Math.abs(r.v)));
  const recent = recs.slice().sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || '')).slice(0, 12);
  const base = 100;

  return `
  <div class="card">
    <div class="card-head">
      <div class="card-title">⭐ 德育量化积分 <span class="card-sub">基础分 ${base} · 加减分</span></div>
      <div class="btn-row">
        <button class="btn primary sm" onclick="openScore()">+ 加分 / 扣分</button>
        <button class="btn sm" onclick="scoreBatch()">批量操作</button>
      </div>
    </div>
    <div class="grid g2">
      <div>
        <div class="card-title" style="font-size:13px;margin-bottom:10px">积分排行</div>
        <div style="max-height:460px;overflow-y:auto">
        ${ranked.map((r, i) => `
          <div class="bar-row" style="cursor:pointer" onclick="openStudent('${r.s.id}')">
            <span class="bar-nm" style="width:24px;color:var(--ink-3)">${i + 1}</span>
            <span class="bar-nm">${esc(r.s.name)}</span>
            <span class="bar"><i style="width:${Math.round(Math.abs(r.v) / maxAbs * 100)}%;background:${r.v >= 0 ? 'var(--brand)' : 'var(--red)'}"></i></span>
            <span class="bar-v" style="color:${r.v >= 0 ? 'var(--green-deep)' : 'var(--red)'}">${r.v >= 0 ? '+' : ''}${r.v}</span>
          </div>`).join('')}
        </div>
      </div>
      <div>
        <div class="card-title" style="font-size:13px;margin-bottom:10px">最近加扣分</div>
        <div class="today-list">
          ${recent.length ? recent.map(r => `
            <div class="today-item">
              <b>${esc(stuName(r.studentId))}</b>
              <span class="tag ${(r.delta || 0) >= 0 ? 'g' : 'r'}">${(r.delta || 0) >= 0 ? '+' : ''}${r.delta}</span>
              <span style="color:var(--ink-soft);font-size:12.5px;flex:1">${esc(r.reason || '')}</span>
              <span style="font-size:11px;color:var(--ink-3)">${esc((r.date || '').slice(5))}</span>
              <button class="btn sm ghost" onclick="delScore('${r.id}')">×</button>
            </div>`).join('') : '<div class="empty"><span class="ico">⭐</span>还没有加扣分记录</div>'}
        </div>
      </div>
    </div>
    <div class="card-title mt16" style="font-size:13px;margin-bottom:8px">总表</div>
    <div class="tbl-wrap"><table class="tbl">
      <thead><tr><th>排名</th><th>姓名</th><th>性别</th><th class="num">加减分</th><th class="num">折算总分</th><th>主要加分</th><th>主要扣分</th></tr></thead>
      <tbody>${ranked.map((r, i) => {
    const plus = recs.filter(x => x.studentId === r.s.id && (x.delta || 0) > 0).reduce((a, b) => a + b.delta, 0);
    const minus = recs.filter(x => x.studentId === r.s.id && (x.delta || 0) < 0).reduce((a, b) => a + b.delta, 0);
    return `<tr>
        <td class="num">${i + 1}</td>
        <td><b>${esc(r.s.name)}</b></td>
        <td>${esc(r.s.gender || '')}</td>
        <td class="num" style="color:${r.v >= 0 ? 'var(--green-deep)' : 'var(--red)'}">${r.v >= 0 ? '+' : ''}${r.v}</td>
        <td class="num"><b>${base + r.v}</b></td>
        <td class="num" style="color:var(--green-deep)">${plus ? '+' + plus : ''}</td>
        <td class="num" style="color:var(--red)">${minus || ''}</td>
      </tr>`;
  }).join('')}</tbody>
    </table></div>
  </div>`;
};

const SCORE_REASONS = ['课堂表现好', '做好人好事', '值日认真', '活动积极', '学习进步', '助人为乐', '违纪扣分', '卫生不合格', '迟到扣分', '作业未交'];

function openScore(sid) {
  const sOpts = byNo(S.students).map(s => `<option value="${s.id}" ${sid === s.id ? 'selected' : ''}>${esc(s.name)}</option>`).join('');
  modal('德育加扣分',
    `<div class="field-row">
       <div class="field"><label>学生</label><select class="select" id="scSid">${sOpts}</select></div>
       <div class="field"><label>日期</label><input class="input" type="date" id="scDate" value="${todayStr()}"></div>
     </div>
     <div class="field"><label>分值（正数加分，负数扣分）</label>
       <input class="input" id="scDelta" type="number" value="2" step="1"></div>
     <div class="chip-row mb12" id="scQuick">
       ${[1, 2, 3, 5, -1, -2, -3, -5].map(v => `<span class="chip" data-v="${v}">${v > 0 ? '+' : ''}${v}</span>`).join('')}
     </div>
     <div class="field"><label>原因</label>
       <select class="select" id="scReason">${SCORE_REASONS.map(r => `<option>${r}</option>`).join('')}</select></div>
     <div class="field"><label>补充说明（可选）</label><input class="input" id="scNote"></div>`,
    '<button class="btn" data-close>取消</button><button class="btn primary" id="scOk">保存</button>');
  $('#scQuick').onclick = (e) => {
    const c = e.target.closest('.chip');
    if (c) $('#scDelta').value = c.dataset.v;
  };
  $('#scOk').onclick = () => {
    const sid2 = $('#scSid').value;
    const d = parseInt($('#scDelta').value, 10);
    if (!sid2) return toast('请选择学生');
    if (!d) return toast('分值不能为 0');
    S.scores.push({
      id: uid('sc'), studentId: sid2, date: $('#scDate').value, delta: d,
      reason: $('#scReason').value + ($('#scNote').value.trim() ? '（' + $('#scNote').value.trim() + '）' : ''),
      createdAt: nowStr(),
    });
    closeModal(); save(true);
    toast('已' + (d > 0 ? '加' : '扣') + Math.abs(d) + ' 分');
  };
}

function scoreBatch() {
  const body = byNo(S.students).map(s => `
    <label style="display:flex;align-items:center;gap:8px;padding:5px 8px;border-radius:8px;cursor:pointer">
      <input type="checkbox" class="bsel" value="${s.id}">
      <span style="flex:1">${esc(s.name)}</span>
    </label>`).join('');
  modal('批量加扣分',
    `<div class="grid g3" style="gap:6px;max-height:320px;overflow-y:auto;margin-bottom:14px">${body}</div>
     <div class="field-row">
       <div class="field"><label>分值</label><input class="input" id="bsDelta" type="number" value="2"></div>
       <div class="field"><label>原因</label><input class="input" id="bsReason" value="集体活动" ></div>
     </div>
     <div class="btn-row"><button class="btn sm" onclick="document.querySelectorAll('.bsel').forEach(function(c){c.checked=true})">全选</button>
       <button class="btn sm" onclick="document.querySelectorAll('.bsel').forEach(function(c){c.checked=false})">全不选</button></div>`,
    '<button class="btn" data-close>取消</button><button class="btn primary" id="bsOk">批量保存</button>', { wide: true });
  $('#bsOk').onclick = () => {
    const ids = $$('.bsel').filter(c => c.checked).map(c => c.value);
    const d = parseInt($('#bsDelta').value, 10);
    if (!ids.length) return toast('请选择学生');
    if (!d) return toast('分值不能为 0');
    ids.forEach(id => S.scores.push({
      id: uid('sc'), studentId: id, date: todayStr(), delta: d,
      reason: $('#bsReason').value, createdAt: nowStr(),
    }));
    closeModal(); save(true);
    toast('已为 ' + ids.length + ' 人记录');
  };
}

function delScore(id) {
  confirmBox('删除这条加扣分记录？', () => {
    S.scores = S.scores.filter(x => x.id !== id);
    save(true);
  }, '删除');
}

/* ==========================================================
   家长通讯录
   ========================================================== */
let contactFilter = '';

PAGES.contacts = function () {
  let list = byNo(S.students);
  if (contactFilter) list = list.filter(s => s.name.includes(contactFilter) ||
    (s.guardian || '').includes(contactFilter) || (s.guardianPhone || '').includes(contactFilter));
  const withPhone = list.filter(s => s.guardianPhone).length;
  return `
  <div class="card">
    <div class="card-head">
      <div class="card-title">📇 家长通讯录 <span class="card-sub">${list.length} 人 · ${withPhone} 人有监护人电话</span></div>
      <div class="btn-row">
        <input class="input" id="cSearch" placeholder="搜姓名 / 监护人 / 电话" value="${esc(contactFilter)}" style="width:220px">
        <button class="btn sm" onclick="exportRoster()">导出通讯录</button>
      </div>
    </div>
    <div class="tbl-wrap"><table class="tbl">
      <thead><tr><th>序号</th><th>学生</th><th>性别</th><th>监护人</th><th>关系</th><th>监护人电话</th><th>学生本人电话</th><th>住址</th><th class="nowrap">操作</th></tr></thead>
      <tbody>${list.map(s => `<tr>
        <td class="num">${s.no || ''}</td>
        <td><b>${esc(s.name)}</b>${s.boarding ? ' <span class="tag s">住宿</span>' : ''}</td>
        <td>${esc(s.gender || '')}</td>
        <td>${s.guardian ? esc(s.guardian) : '<span style="color:var(--ink-3)">未填</span>'}</td>
        <td>${esc(s.relation || '')}</td>
        <td class="nowrap">${s.guardianPhone ? `<a href="tel:${esc(s.guardianPhone)}">${esc(s.guardianPhone)}</a>` : '<span style="color:var(--ink-3)">—</span>'}</td>
        <td class="nowrap">${esc(s.phone || '')}</td>
        <td style="max-width:240px">${esc(s.address || '')}</td>
        <td class="nowrap"><button class="btn sm" onclick="openStudentEdit('${s.id}')">编辑</button></td>
      </tr>`).join('')}</tbody>
    </table></div>
    <div class="help mt12">点「编辑」可直接补充监护人信息；所有字段都能导出成 Excel 花名册。</div>
  </div>`;
};

AFTER.contacts = function () {
  const inp = $('#cSearch');
  if (inp) inp.addEventListener('input', (e) => {
    if (e.isComposing) return;
    contactFilter = e.target.value.trim();
    renderPage();
    const n = $('#cSearch'); if (n) { n.focus(); n.setSelectionRange(n.value.length, n.value.length); }
  });
};

function exportRoster() { doExport('roster'); }

/* ==========================================================
   家访沟通
   ========================================================== */
const VISIT_TYPES = ['电话沟通', '微信沟通', '上门家访', '家长来校', '家长会'];

PAGES.visits = function () {
  const list = (S.visits || []).slice().sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  const month = todayStr().slice(0, 7);
  const cnt = list.filter(v => (v.date || '').startsWith(month));
  const byType = {};
  cnt.forEach(v => { byType[v.type] = (byType[v.type] || 0) + 1; });
  return `
  <div class="card">
    <div class="card-head">
      <div class="card-title">💬 家访与家校沟通 <span class="card-sub">本月 ${cnt.length} 次 · 共 ${list.length} 次</span></div>
      <button class="btn primary sm" onclick="openVisit()">+ 记录沟通</button>
    </div>
    <div class="chip-row mb12">
      ${VISIT_TYPES.map(t => `<span class="tag ${byType[t] ? 'b' : ''}">${t} ${byType[t] || 0}</span>`).join('')}
    </div>
    ${list.length ? `<div class="tbl-wrap"><table class="tbl">
      <thead><tr><th>日期</th><th>学生</th><th>方式</th><th>沟通内容</th><th>家长反馈</th><th class="nowrap">操作</th></tr></thead>
      <tbody>${list.map(v => `<tr>
        <td class="nowrap">${esc(v.date || '')}</td>
        <td><b>${esc(stuName(v.studentId))}</b></td>
        <td><span class="tag s">${esc(v.type || '')}</span></td>
        <td style="max-width:340px">${esc(v.content || '')}</td>
        <td style="max-width:220px">${esc(v.result || '')}</td>
        <td class="nowrap"><button class="btn sm ghost" onclick="delVisit('${v.id}')">删除</button></td>
      </tr>`).join('')}</tbody></table></div>`
      : '<div class="empty"><span class="ico">📞</span>还没有家校沟通记录</div>'}
  </div>`;
};

function openVisit(id, sid) {
  const sOpts = byNo(S.students).map(s => `<option value="${s.id}" ${sid === s.id ? 'selected' : ''}>${esc(s.name)}</option>`).join('');
  modal('记录家校沟通',
    `<div class="field-row">
       <div class="field"><label>学生</label><select class="select" id="vsSid">${sOpts}</select></div>
       <div class="field"><label>日期</label><input class="input" type="date" id="vsDate" value="${todayStr()}"></div>
     </div>
     <div class="field"><label>沟通方式</label>
       <select class="select" id="vsType">${VISIT_TYPES.map(t => `<option>${t}</option>`).join('')}</select></div>
     <div class="field"><label>沟通内容</label><textarea class="textarea" id="vsContent" placeholder="跟家长说了什么、学生最近情况"></textarea></div>
     <div class="field"><label>家长反馈 / 后续</label><textarea class="textarea" id="vsResult" style="min-height:64px"></textarea></div>`,
    '<button class="btn" data-close>取消</button><button class="btn primary" id="vsOk">保存</button>');
  $('#vsOk').onclick = () => {
    const sid2 = $('#vsSid').value;
    const content = $('#vsContent').value.trim();
    if (!sid2) return toast('请选择学生');
    if (!content) return toast('请填写沟通内容');
    S.visits.push({
      id: uid('vs'), studentId: sid2, date: $('#vsDate').value, type: $('#vsType').value,
      content: content, result: $('#vsResult').value.trim(), createdAt: nowStr(),
    });
    closeModal(); save(true);
    toast('已保存');
  };
}

function delVisit(id) {
  confirmBox('删除这条沟通记录？', () => {
    S.visits = S.visits.filter(x => x.id !== id);
    save(true);
  }, '删除');
}

/* ==========================================================
   班会与活动
   ========================================================== */
PAGES.meetings = function () {
  const list = (S.meetings || []).slice().sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  return `
  <div class="card">
    <div class="card-head">
      <div class="card-title">📚 班会与班级活动 <span class="card-sub">${list.length} 次</span></div>
      <button class="btn primary sm" onclick="openMeeting()">+ 记录班会</button>
    </div>
    ${list.length ? `<div class="tbl-wrap"><table class="tbl">
      <thead><tr><th>日期</th><th>主题</th><th>形式</th><th>主要内容</th><th>参与</th><th class="nowrap">操作</th></tr></thead>
      <tbody>${list.map(m => `<tr>
        <td class="nowrap">${esc(m.date || '')}</td>
        <td><b>${esc(m.title || '')}</b></td>
        <td><span class="tag b">${esc(m.form || '')}</span></td>
        <td style="max-width:380px">${esc(m.content || '')}</td>
        <td class="num">${esc(m.joined || '')}</td>
        <td class="nowrap"><button class="btn sm ghost" onclick="delMeeting('${m.id}')">删除</button></td>
      </tr>`).join('')}</tbody></table></div>`
      : '<div class="empty"><span class="ico">📚</span>还没有班会记录</div>'}
  </div>`;
};

const MEET_FORMS = ['班会课', '主题班团活动', '班级活动', '安全教育', '心理健康教育', '家校会议'];
const MEET_TOPICS = ['安全教育', '手机管理', '期中总结', '文明礼仪', '心理健康', '防溺水', '法治教育', '感恩教育', '劳动教育'];

function openMeeting() {
  modal('记录班会 / 活动',
    `<div class="field-row">
       <div class="field"><label>日期</label><input class="input" type="date" id="mtDate" value="${todayStr()}"></div>
       <div class="field"><label>形式</label><select class="select" id="mtForm">${MEET_FORMS.map(f => `<option>${f}</option>`).join('')}</select></div>
     </div>
     <div class="field"><label>主题</label>
       <input class="input" id="mtTitle" placeholder="如：手机管理主题班会">
       <div class="chip-row mt8">${MEET_TOPICS.map(t => `<span class="chip" data-t="${t}">${t}</span>`).join('')}</div>
     </div>
     <div class="field"><label>主要内容 / 过程</label><textarea class="textarea" id="mtContent"></textarea></div>
     <div class="field"><label>参与人数 / 备注</label><input class="input" id="mtJoined" value="${(S.students || []).length}"></div>`,
    '<button class="btn" data-close>取消</button><button class="btn primary" id="mtOk">保存</button>');
  $$('#modalRoot .chip').forEach(c => c.onclick = () => { $('#mtTitle').value = c.dataset.t; });
  $('#mtOk').onclick = () => {
    const title = $('#mtTitle').value.trim();
    if (!title) return toast('请填写主题');
    S.meetings.push({
      id: uid('mt'), date: $('#mtDate').value, form: $('#mtForm').value,
      title: title, content: $('#mtContent').value.trim(),
      joined: $('#mtJoined').value, createdAt: nowStr(),
    });
    closeModal(); save(true);
    toast('已保存');
  };
}

function delMeeting(id) {
  confirmBox('删除这条班会记录？', () => {
    S.meetings = S.meetings.filter(x => x.id !== id);
    save(true);
  }, '删除');
}

/* ==========================================================
   材料台账
   ========================================================== */
/* ==========================================================
   心理与关怀 · 个体访谈
   ========================================================== */
const PSY_REASONS = ['学业压力', '情绪低落', '人际冲突', '家庭变故', '行为异常', '睡眠问题',
  '自我伤害倾向', '升学就业焦虑', '师生关系', '常规关怀', '其他'];
const PSY_MOOD = ['', '平稳', '偏低落', '焦虑', '烦躁', '封闭', '波动大'];
const PSY_FOLLOW = ['', '继续观察', '一周内再谈', '联系家长', '转介心理老师', '建议就医', '已结案'];

PAGES.psych = function () {
  const list = (S.psychInterviews || []).slice().sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  const month = todayStr().slice(0, 7);
  const thisMonth = list.filter(x => (x.date || '').startsWith(month)).length;
  const needFollow = list.filter(x => x.follow && x.follow !== '已结案' && x.follow !== '继续观察').length;
  return `
  <div class="card">
    <div class="card-head">
      <div class="card-title">🧠 个体访谈记录
        <span class="card-sub">本月 ${thisMonth} 次 · 累计 ${list.length} 次${needFollow ? ' · 待跟进 ' + needFollow + ' 条' : ''}</span></div>
      <button class="btn primary sm" onclick="openPsych()">+ 记录访谈</button>
    </div>
    <div class="help mb12">这里记的是<b>你作为班主任</b>看到和聊到的，和心理工作台的正式咨询档案各管各的，不重复也不冲突。</div>
    ${list.length ? `<div class="tbl-wrap"><table class="tbl">
      <thead><tr><th>日期</th><th>学生</th><th>事由</th><th>情绪状态</th><th>访谈内容</th><th>后续</th><th class="nowrap">操作</th></tr></thead>
      <tbody>${list.map(x => `<tr>
        <td class="nowrap">${esc(x.date || '')}</td>
        <td><b>${esc(stuName(x.studentId))}</b></td>
        <td><span class="tag b">${esc(x.reason || '')}</span></td>
        <td>${x.mood ? `<span class="tag ${x.mood === '平稳' ? 'g' : x.mood === '波动大' || x.mood === '封闭' ? 'r' : 's'}">${esc(x.mood)}</span>` : ''}</td>
        <td style="max-width:360px">${esc(x.content || '')}</td>
        <td>${x.follow ? `<span class="tag ${x.follow === '已结案' ? 'g' : x.follow === '转介心理老师' || x.follow === '建议就医' ? 'r' : 's'}">${esc(x.follow)}</span>` : ''}</td>
        <td class="nowrap">
          <button class="btn sm ghost" onclick="openPsych('${x.id}')">编辑</button>
          <button class="btn sm ghost" onclick="delPsych('${x.id}')">删除</button>
        </td>
      </tr>`).join('')}</tbody></table></div>`
      : '<div class="empty"><span class="ico">🧠</span>还没有访谈记录<br><span style="font-size:12px">点右上角「记录访谈」开始</span></div>'}
  </div>`;
};

function openPsych(id, sid) {
  const r = id ? (S.psychInterviews || []).find(x => x.id === id) : null;
  const g = r || { studentId: sid || '', date: todayStr(), reason: '常规关怀', mood: '平稳', content: '', follow: '继续观察', note: '' };
  const sOpts = byNo(S.students).map(s => `<option value="${s.id}" ${g.studentId === s.id ? 'selected' : ''}>${esc(s.name)}</option>`).join('');
  modal(r ? '编辑访谈记录' : '记录个体访谈',
    `<div class="field-row">
       <div class="field"><label>学生 <b style="color:var(--red)">*</b></label><select class="select" id="psSid">${sOpts}</select></div>
       <div class="field"><label>访谈日期</label><input class="input" type="date" id="psDate" value="${esc(g.date)}"></div>
     </div>
     <div class="field-row">
       <div class="field"><label>事由</label>
         <select class="select" id="psReason">${PSY_REASONS.map(x => `<option ${g.reason === x ? 'selected' : ''}>${x}</option>`).join('')}</select></div>
       <div class="field"><label>访谈时情绪状态</label>
         <select class="select" id="psMood">${PSY_MOOD.map(x => `<option value="${x}" ${g.mood === x ? 'selected' : ''}>${x || '（未记录）'}</option>`).join('')}</select></div>
     </div>
     <div class="field"><label>访谈内容 <b style="color:var(--red)">*</b></label>
       <textarea class="textarea" id="psContent" placeholder="学生说了什么、当时的状态、你观察到什么">${esc(g.content || '')}</textarea></div>
     <div class="field-row">
       <div class="field"><label>后续安排</label>
         <select class="select" id="psFollow">${PSY_FOLLOW.map(x => `<option value="${x}" ${g.follow === x ? 'selected' : ''}>${x || '（未定）'}</option>`).join('')}</select></div>
       <div class="field"><label>备注</label><input class="input" id="psNote" value="${esc(g.note || '')}"></div>
     </div>
     <div class="help">「转介心理老师 / 建议就医」会自动提示你同步到重点关注名单。</div>`,
    '<button class="btn" data-close>取消</button><button class="btn primary" id="psOk">保存</button>', { wide: true });
  $('#psOk').onclick = () => {
    const sidv = $('#psSid').value;
    const content = $('#psContent').value.trim();
    if (!sidv) return toast('请选择学生');
    if (!content) return toast('请填写访谈内容');
    const obj = r || { id: uid('pi'), createdAt: nowStr() };
    obj.studentId = sidv;
    obj.date = $('#psDate').value || todayStr();
    obj.reason = $('#psReason').value;
    obj.mood = $('#psMood').value;
    obj.content = content;
    obj.follow = $('#psFollow').value;
    obj.note = $('#psNote').value.trim();
    obj.updatedAt = nowStr();
    if (!r) S.psychInterviews.push(obj);
    closeModal(); save(true);
    const needWatch = obj.follow === '转介心理老师' || obj.follow === '建议就医' || obj.mood === '封闭' || obj.mood === '波动大';
    if (needWatch && !(S.psychWatch || []).some(w => w.studentId === obj.studentId)) {
      setTimeout(() => {
        confirmBox(stuName(obj.studentId) + ' 这次情况需要盯一下，加入重点关注名单吗？', () => {
          addToWatch(obj.studentId, 'yellow', obj.reason);
        }, '加入名单');
      }, 300);
    } else {
      toast('已保存');
    }
  };
}

function delPsych(id) {
  confirmBox('删除这条访谈记录？', () => {
    S.psychInterviews = S.psychInterviews.filter(x => x.id !== id);
    save(true);
  }, '删除');
}

/* ==========================================================
   心理与关怀 · 重点关注名单（红黄绿）
   ========================================================== */
const WATCH_LEVELS = {
  red: { name: '红色', desc: '高风险，需立即关注', cls: 'r' },
  yellow: { name: '黄色', desc: '观察期，定期访谈', cls: 's' },
  green: { name: '绿色', desc: '已稳定，维持关注', cls: 'g' },
};

PAGES.watch = function () {
  const list = (S.psychWatch || []).slice();
  const order = { red: 0, yellow: 1, green: 2 };
  list.sort((a, b) => (order[a.level] ?? 9) - (order[b.level] ?? 9));
  const cnt = { red: 0, yellow: 0, green: 0 };
  list.forEach(w => { if (cnt[w.level] != null) cnt[w.level]++; });

  const rows = list.map(w => {
    const s = stuById(w.studentId);
    const lv = WATCH_LEVELS[w.level] || WATCH_LEVELS.yellow;
    const due = w.nextDate && w.nextDate <= todayStr();
    const last = (S.psychInterviews || []).filter(x => x.studentId === w.studentId)
      .sort((a, b) => (b.date || '').localeCompare(a.date || ''))[0];
    return `<tr>
      <td><span class="tag ${lv.cls}">${lv.name}</span></td>
      <td><b>${esc(s ? s.name : '（已删除）')}</b></td>
      <td>${esc(w.reason || '')}</td>
      <td class="nowrap">${esc(w.addedAt || '')}</td>
      <td class="nowrap">${last ? esc(last.date) : '<span style="color:var(--ink-3)">未访谈</span>'}</td>
      <td class="nowrap">${w.nextDate ? `<span style="color:${due ? 'var(--red)' : 'inherit'}">${esc(w.nextDate)}${due ? ' ⚠' : ''}</span>` : ''}</td>
      <td class="nowrap">
        <button class="btn sm ghost" onclick="openWatch('${w.id}')">编辑</button>
        <button class="btn sm ghost" onclick="delWatch('${w.id}')">移除</button>
      </td>
    </tr>`;
  }).join('');

  return `
  <div class="card">
    <div class="card-head">
      <div class="card-title">🚦 重点关注名单 <span class="card-sub">共 ${list.length} 人</span></div>
      <div class="btn-row">
        <button class="btn primary sm" onclick="openWatch()">+ 加入名单</button>
      </div>
    </div>
    <div class="grid g3 mb12">
      <div class="stat ${cnt.red ? 'warn' : ''}"><div class="k">🔴 红色</div><div class="v">${cnt.red}<small>人</small></div></div>
      <div class="stat"><div class="k">🟡 黄色</div><div class="v">${cnt.yellow}<small>人</small></div></div>
      <div class="stat ok"><div class="k">🟢 绿色</div><div class="v">${cnt.green}<small>人</small></div></div>
    </div>
    <div class="help mb12">
      <b>红色</b>：情况较重或已转介，每周至少访谈一次 ·
      <b>黄色</b>：观察期，两周一次 ·
      <b>绿色</b>：已稳定，一个月一次即可。首页会提醒到期未访谈的人。
    </div>
    ${list.length ? `<div class="tbl-wrap"><table class="tbl">
      <thead><tr><th>级别</th><th>学生</th><th>关注原因</th><th>加入日期</th><th>最近访谈</th><th>下次访谈</th><th class="nowrap">操作</th></tr></thead>
      <tbody>${rows}</tbody></table></div>`
      : '<div class="empty"><span class="ico">🚦</span>名单还是空的<br><span style="font-size:12px">点「加入名单」把需要盯的学生放进来</span></div>'}
  </div>`;
};

function openWatch(id, sid) {
  const w = id ? (S.psychWatch || []).find(x => x.id === id) : null;
  const g = w || { studentId: sid || '', level: 'yellow', reason: '', nextDate: '' };
  const sOpts = byNo(S.students).map(s => `<option value="${s.id}" ${g.studentId === s.id ? 'selected' : ''}>${esc(s.name)}</option>`).join('');
  const d = new Date(Date.now() + 7 * 86400000);
  const weekLater = d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  modal(w ? '编辑关注名单' : '加入重点关注名单',
    `<div class="field-row">
       <div class="field"><label>学生 <b style="color:var(--red)">*</b></label><select class="select" id="wtSid">${sOpts}</select></div>
       <div class="field"><label>关注级别</label>
         <select class="select" id="wtLevel">
           ${Object.keys(WATCH_LEVELS).map(k => `<option value="${k}" ${g.level === k ? 'selected' : ''}>${WATCH_LEVELS[k].name} — ${WATCH_LEVELS[k].desc}</option>`).join('')}
         </select></div>
     </div>
     <div class="field"><label>关注原因</label>
       <input class="input" id="wtReason" value="${esc(g.reason || '')}" placeholder="如：家庭变故、情绪持续低落、已转介心理老师"></div>
     <div class="field"><label>下次访谈日期（到期首页会提醒）</label>
       <input class="input" type="date" id="wtNext" value="${esc(g.nextDate || weekLater)}"></div>
     <div class="field"><label>内部备注</label>
       <textarea class="textarea" id="wtNote" style="min-height:64px" placeholder="只有你自己看">${esc(g.note || '')}</textarea></div>`,
    '<button class="btn" data-close>取消</button><button class="btn primary" id="wtOk">保存</button>');
  $('#wtOk').onclick = () => {
    const sidv = $('#wtSid').value;
    if (!sidv) return toast('请选择学生');
    const obj = w || { id: uid('pw'), addedAt: todayStr() };
    if (!w) {
      const dup = (S.psychWatch || []).find(x => x.studentId === sidv);
      if (dup) return toast('该学生已在名单里，直接编辑即可');
      S.psychWatch.push(obj);
    }
    obj.studentId = sidv;
    obj.level = $('#wtLevel').value;
    obj.reason = $('#wtReason').value.trim();
    obj.nextDate = $('#wtNext').value;
    obj.note = $('#wtNote').value.trim();
    obj.updatedAt = nowStr();
    closeModal(); save(true);
    toast('已保存');
    if (obj.level === 'red' && !(stuById(sidv) || {}).tags?.includes('心理关注')) {
      const s = stuById(sidv);
      if (s) { s.tags = s.tags || []; if (!s.tags.includes('心理关注')) s.tags.push('心理关注'); save(); }
    }
  };
}

function addToWatch(sid, level, reason) {
  if ((S.psychWatch || []).some(w => w.studentId === sid)) { toast('已在名单里'); return; }
  const d = new Date(Date.now() + 7 * 86400000);
  S.psychWatch.push({
    id: uid('pw'), studentId: sid, level: level || 'yellow',
    reason: reason || '', addedAt: todayStr(),
    nextDate: d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()),
    note: '', updatedAt: nowStr(),
  });
  save(true);
  toast('已加入重点关注名单');
}

function delWatch(id) {
  const w = (S.psychWatch || []).find(x => x.id === id);
  confirmBox('把「' + (w ? stuName(w.studentId) : '') + '」移出重点关注名单？（访谈记录不受影响）', () => {
    S.psychWatch = S.psychWatch.filter(x => x.id !== id);
    save(true);
  }, '移出');
}


/* ==========================================================
   心理与关怀 · 学生情况册（借鉴一生一策的维度）
   ========================================================== */
const PF_BOOL = ['', '无', '有'];
const PF_FAMILY = {
  familyStructure: ['', '双亲家庭', '单亲家庭', '重组家庭', '留守家庭', '隔代抚养', '其他'],
  parentsRelation: ['', '亲密', '和睦', '一般', '冷淡', '分居', '离异'],
  familyAtmosphere: ['', '和谐', '普通', '沉闷', '紧张'],
  discipline: ['', '民主', '严格', '宽松', '放任', '溺爱'],
  parenting: ['', '民主型', '权威型', '专制型', '溺爱型', '忽视型'],
  parentChild: ['', '很好', '良好', '一般', '较差', '困难'],
  familyLike: ['', '喜欢', '一般', '不喜欢', '排斥', '敌对'],
};
const PF_LIFE_EVENTS = ['长期与父母分离', '远距离搬家', '遭受自然灾害', '重大生活挫折',
  '重大家庭变故', '父母感情破裂或离异', '家属重病或亡故', '其他'];
const PF_HEALTH = ['', '很好', '良好', '一般', '较差', '很差'];

PAGES.profile = function () {
  let list = byNo(S.students);
  const done = list.filter(s => S.profiles[s.id] && S.profiles[s.id].filled).length;
  return `
  <div class="card">
    <div class="card-head">
      <div class="card-title">🗂 学生情况册 <span class="card-sub">已填 ${done} / ${list.length} 人</span></div>
      <div class="btn-row">
        <select class="select" id="pfJump" style="width:180px" onchange="pfSelect(this.value)">
          <option value="">— 选择学生 —</option>
          ${list.map(s => `<option value="${s.id}" ${curProfile === s.id ? 'selected' : ''}>${esc(s.name)}${S.profiles[s.id] && S.profiles[s.id].filled ? ' ✓' : ''}</option>`).join('')}
        </select>
      </div>
    </div>
    <div class="help mb12">
      借鉴「一生一策」的维度，但只保留<b>班主任需要了解</b>的部分：个人状况、家庭结构、成长经历。
      医疗诊断、危机干预这些交给心理工作台，这里不重复记。
    </div>
    <div id="pfDetail">${curProfile ? pfDetailHTML(curProfile) : '<div class="empty" style="padding:48px"><span class="ico">👆</span>从上面选一个学生开始填写</div>'}</div>
  </div>`;
};

let curProfile = '';

function pfSelect(sid) {
  curProfile = sid;
  const box = $('#pfDetail');
  if (box) box.innerHTML = sid ? pfDetailHTML(sid) : '<div class="empty" style="padding:48px"><span class="ico">👆</span>从上面选一个学生开始填写</div>';
}

function pfDetailHTML(sid) {
  const s = stuById(sid);
  if (!s) return '<div class="empty">学生不存在</div>';
  const p = S.profiles[sid] || {};
  const ev = p.lifeEvents || {};
  const fill = p.filled;
  const opt = (arr, v) => arr.map(x => `<option value="${esc(x)}" ${v === x ? 'selected' : ''}>${esc(x) || '（未选）'}</option>`).join('');

  return `
  <div class="stu-hero" style="margin-bottom:12px">
    <div class="avatar">${esc(s.name.slice(0, 1))}</div>
    <div style="flex:1">
      <div class="nm">${esc(s.name)}
        ${fill ? '<span class="tag g">已填写</span>' : '<span class="tag s">未填写</span>'}
        ${(s.tags || []).map(t => `<span class="tag s">${esc(t)}</span>`).join('')}
      </div>
      <div style="font-size:12.5px;color:var(--ink-soft)">${esc(s.gender || '')} · 学号 ${esc(s.no || '—')} · ${s.boarding ? '住宿' : '走读'}</div>
    </div>
    <button class="btn sm ghost" onclick="openStudent('${sid}')">看档案</button>
  </div>

  <div class="card-title" style="font-size:13px;margin-bottom:8px">一、个人基本情况</div>
  <div class="field-row">
    <div class="field"><label>民族</label><input class="input" id="pfNation" value="${esc(p.nation || '')}"></div>
    <div class="field"><label>籍贯</label><input class="input" id="pfBirthplace" value="${esc(p.birthplace || '')}"></div>
  </div>
  <div class="field-row">
    <div class="field"><label>就读方式</label>
      <select class="select" id="pfMode">${opt(['', '寄宿', '通宿', '走读'], p.studyMode)}</select></div>
    <div class="field"><label>兴趣特长</label><input class="input" id="pfHobby" value="${esc(p.hobby || '')}"></div>
  </div>
  <div class="field-row">
    <div class="field"><label>休学经历</label>
      <select class="select" id="pfSuspend">${opt(PF_BOOL, p.suspend)}</select></div>
    <div class="field"><label>躯体健康状况</label>
      <select class="select" id="pfHealth">${opt(PF_HEALTH, p.health)}</select></div>
  </div>
  <div class="field-row">
    <div class="field"><label>躯体类疾病史</label>
      <select class="select" id="pfBody">${opt(PF_BOOL, p.bodyDisease)}</select></div>
    <div class="field"><label>具体说明</label><input class="input" id="pfBodyDesc" value="${esc(p.bodyDiseaseDesc || '')}"></div>
  </div>

  <div class="card-title" style="font-size:13px;margin:16px 0 8px">二、家庭情况</div>
  <div class="field-row">
    <div class="field"><label>家庭结构</label>
      <select class="select" id="pfFstruct">${opt(PF_FAMILY.familyStructure, p.familyStructure)}</select></div>
    <div class="field"><label>父母关系</label>
      <select class="select" id="pfParents">${opt(PF_FAMILY.parentsRelation, p.parentsRelation)}</select></div>
  </div>
  <div class="field-row">
    <div class="field"><label>家庭气氛</label>
      <select class="select" id="pfAtmo">${opt(PF_FAMILY.familyAtmosphere, p.familyAtmosphere)}</select></div>
    <div class="field"><label>管教态度</label>
      <select class="select" id="pfDisc">${opt(PF_FAMILY.discipline, p.discipline)}</select></div>
  </div>
  <div class="field-row">
    <div class="field"><label>养育方式</label>
      <select class="select" id="pfParenting">${opt(PF_FAMILY.parenting, p.parenting)}</select></div>
    <div class="field"><label>亲子关系</label>
      <select class="select" id="pfPC">${opt(PF_FAMILY.parentChild, p.parentChild)}</select></div>
  </div>
  <div class="field-row">
    <div class="field"><label>对家庭喜爱程度</label>
      <select class="select" id="pfLike">${opt(PF_FAMILY.familyLike, p.familyLike)}</select></div>
    <div class="field"><label>监护人（见档案）</label><input class="input" value="${esc(s.guardian || '')} ${esc(s.guardianPhone || '')}" readonly style="background:var(--panel-soft)"></div>
  </div>

  <div class="card-title" style="font-size:13px;margin:16px 0 8px">三、成长中的重要经历</div>
  <div class="tbl-wrap"><table class="tbl">
    <thead><tr><th style="width:210px">项目</th><th>经过简述（留空视为"无"）</th><th style="width:130px">发生时间</th></tr></thead>
    <tbody>${PF_LIFE_EVENTS.map((nm, i) => {
      const e = ev[i] || {};
      return `<tr><td style="font-size:12.5px">${esc(nm)}</td>
        <td><input class="input pf-ev-desc" data-i="${i}" value="${esc(e.desc || '')}"></td>
        <td><input class="input pf-ev-date" data-i="${i}" value="${esc(e.date || '')}" placeholder="如 2025-06"></td></tr>`;
    }).join('')}</tbody>
  </table></div>

  <div class="card-title" style="font-size:13px;margin:16px 0 8px">四、班主任观察</div>
  <div class="field"><label>带班印象 / 需要留意的地方</label>
    <textarea class="textarea" id="pfObserve" placeholder="如：性格内向，和同学关系还行，但家里长期没人管">${esc(p.observe || '')}</textarea></div>

  <div class="btn-row mt12">
    <button class="btn primary" onclick="saveProfile('${sid}')">保存情况册</button>
    <button class="btn" onclick="exportProfile('${sid}')">导出这份 (Word)</button>
  </div>`;
}

function saveProfile(sid) {
  const g = id => { const e = document.getElementById(id); return e ? e.value.trim() : ''; };
  const ev = {};
  $$('.pf-ev-desc').forEach(inp => {
    const i = inp.dataset.i;
    const d = inp.value.trim();
    const dt = ($$('.pf-ev-date').find(x => x.dataset.i === i) || {}).value || '';
    if (d || dt) ev[i] = { desc: d, date: dt.trim() };
  });
  S.profiles[sid] = {
    nation: g('pfNation'), birthplace: g('pfBirthplace'), studyMode: g('pfMode'),
    hobby: g('pfHobby'), suspend: g('pfSuspend'), health: g('pfHealth'),
    bodyDisease: g('pfBody'), bodyDiseaseDesc: g('pfBodyDesc'),
    familyStructure: g('pfFstruct'), parentsRelation: g('pfParents'),
    familyAtmosphere: g('pfAtmo'), discipline: g('pfDisc'),
    parenting: g('pfParenting'), parentChild: g('pfPC'), familyLike: g('pfLike'),
    lifeEvents: ev, observe: g('pfObserve'),
    filled: true, updatedAt: nowStr(),
  };
  save(true);
  pfSelect(sid);
  toast('情况册已保存');
}

function exportProfile(sid) { doExport('profile', { studentId: sid }); }
function exportProfileAll() { doExport('profile', {}); }

PAGES.ledger = function () {
  const month = todayStr().slice(0, 7);
  const c = {
    att: (S.attendance || []).filter(a => (a.date || '').startsWith(month)).length,
    talk: (S.talks || []).filter(a => (a.date || '').startsWith(month)).length,
    visit: (S.visits || []).filter(a => (a.date || '').startsWith(month)).length,
    meet: (S.meetings || []).filter(a => (a.date || '').startsWith(month)).length,
    psy: (S.psychInterviews || []).filter(a => (a.date || '').startsWith(month)).length,
  };
  return `
  <div class="card">
    <div class="card-head">
      <div class="card-title">🗂 材料台账 <span class="card-sub">本月已积累的记录</span></div>
    </div>
    <div class="grid g4 mb12">
      <div class="stat"><div class="k">考勤记录</div><div class="v">${c.att}<small>条</small></div></div>
      <div class="stat"><div class="k">谈话记录</div><div class="v">${c.talk}<small>条</small></div></div>
      <div class="stat"><div class="k">家校沟通</div><div class="v">${c.visit}<small>条</small></div></div>
      <div class="stat"><div class="k">班会活动</div><div class="v">${c.meet}<small>条</small></div></div>
      <div class="stat"><div class="k">个体访谈</div><div class="v">${c.psy}<small>条</small></div></div>
    </div>
  </div>

  <div class="card">
    <div class="card-head"><div class="card-title">📤 一键导出</div></div>
    <div class="grid g2">
      <div>
        <div class="card-title" style="font-size:13px;margin-bottom:10px">班主任工作手册（Word）</div>
        <p class="help mb12">包含班级概况、出勤统计、谈话记录、家校记录、班会记录、德育积分六大块，直接可交。</p>
        <div class="field-row">
          <div class="field"><label>统计月份</label><input class="input" type="month" id="lgMonth" value="${month}"></div>
          <div class="field" style="justify-content:flex-end"><button class="btn primary" onclick="exportLedger()">导出工作手册</button></div>
        </div>
      </div>
      <div>
        <div class="card-title" style="font-size:13px;margin-bottom:10px">其他常用表格</div>
        <div class="btn-row">
          <button class="btn" onclick="exportRoster()">学生花名册 (Excel)</button>
          <button class="btn" onclick="attExport()">出勤统计 (Excel)</button>
          <button class="btn" onclick="exportSeat()">座次表 (Word)</button>
          <button class="btn" onclick="exportTimetable()">我的课表 (Word)</button>
          <button class="btn" onclick="exportDuty()">值日表 (Word)</button>
          <button class="btn" onclick="exportProfileAll()">学生情况册 (Word)</button>
        </div>
        <p class="help mt12">导出的文件会保存到「下载」文件夹，并弹出提示可直接打开。</p>
      </div>
    </div>
  </div>

  <div class="card">
    <div class="card-head"><div class="card-title">📋 本月记录清单</div></div>
    <div class="tbl-wrap"><table class="tbl">
      <thead><tr><th>日期</th><th>类别</th><th>学生</th><th>内容摘要</th></tr></thead>
      <tbody>
        ${ledgerRows().slice(0, 40).map(r => `<tr>
          <td class="nowrap">${esc(r.date)}</td>
          <td><span class="tag ${r.cls}">${esc(r.kind)}</span></td>
          <td>${esc(r.name)}</td>
          <td style="max-width:520px">${esc(r.text)}</td>
        </tr>`).join('') || '<tr><td colspan="4"><div class="empty">本月还没有记录</div></td></tr>'}
      </tbody>
    </table></div>
  </div>`;
};

function ledgerRows() {
  const month = todayStr().slice(0, 7);
  const rows = [];
  (S.attendance || []).filter(a => (a.date || '').startsWith(month)).forEach(a => rows.push({
    date: a.date, kind: '考勤', cls: 's', name: stuName(a.studentId), text: a.type + (a.note ? '（' + a.note + '）' : ''),
  }));
  (S.talks || []).filter(a => (a.date || '').startsWith(month)).forEach(a => rows.push({
    date: a.date, kind: '谈话', cls: 'b', name: stuName(a.studentId), text: (a.type || '') + '：' + (a.content || ''),
  }));
  (S.visits || []).filter(a => (a.date || '').startsWith(month)).forEach(a => rows.push({
    date: a.date, kind: '家校', cls: 's', name: stuName(a.studentId), text: (a.type || '') + '：' + (a.content || ''),
  }));
  (S.violations || []).filter(a => (a.date || '').startsWith(month)).forEach(a => rows.push({
    date: a.date, kind: '违纪', cls: 'r', name: stuName(a.studentId), text: (a.type || '') + '：' + (a.detail || ''),
  }));
  (S.meetings || []).filter(a => (a.date || '').startsWith(month)).forEach(a => rows.push({
    date: a.date, kind: '班会', cls: 'g', name: '全班', text: (a.title || '') + '：' + (a.content || ''),
  }));
  (S.psychInterviews || []).filter(a => (a.date || '').startsWith(month)).forEach(a => rows.push({
    date: a.date, kind: '访谈', cls: 'p', name: stuName(a.studentId), text: (a.reason || '') + '：' + (a.content || ''),
  }));
  return rows.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
}

function exportLedger() {
  const m = ($('#lgMonth') || {}).value || todayStr().slice(0, 7);
  doExport('ledger', { month: m });
}

/* ==========================================================
   设置与备份
   ========================================================== */
PAGES.settings = function () {
  const st = S.settings || {};
  return `
  <div class="card">
    <div class="card-head"><div class="card-title">⚙️ 班级与个人信息</div></div>
    <div class="field-row">
      <div class="field"><label>班级名称</label><input class="input" id="stClass" value="${esc(st.className || '')}"></div>
      <div class="field"><label>班主任</label><input class="input" id="stTeacher" value="${esc(st.teacher || '')}"></div>
    </div>
    <div class="field-row">
      <div class="field"><label>学校</label><input class="input" id="stSchool" value="${esc(st.school || '')}"></div>
      <div class="field"><label>学期</label><input class="input" id="stTerm" value="${esc(st.term || '')}"></div>
    </div>
    <div class="field-row">
      <div class="field"><label>学期开始日期（用于计算周次）</label><input class="input" type="date" id="stStart" value="${esc(st.startDate || '')}"></div>
      <div class="field"><label>班级格言</label><input class="input" id="stMotto" value="${esc(st.motto || '')}"></div>
    </div>
    <button class="btn primary" id="stSave">保存设置</button>
  </div>

  <div class="card">
    <div class="card-head"><div class="card-title">🏫 班级管理</div></div>
    <p class="help mb12">每个班级的学生、考勤、座位、值日都是独立的一套资料。切换班级不会互相影响。</p>
    <div class="tbl-wrap"><table class="tbl">
      <thead><tr><th>班级</th><th class="num">学生数</th><th class="num">考勤记录</th><th class="nowrap">操作</th></tr></thead>
      <tbody>${(S.classes || []).map(c => `<tr>
        <td><b>${esc(c.name)}</b>${c.id === S.currentClass ? ' <span class="tag b">当前</span>' : ''}</td>
        <td class="num">${c.students != null ? c.students : '—'}</td>
        <td class="num">${c.attendance != null ? c.attendance : '—'}</td>
        <td class="nowrap">
          ${c.id === S.currentClass ? '<span style="color:var(--ink-3);font-size:12px">正在使用</span>'
      : `<button class="btn sm" onclick="switchClass('${c.id}')">切换</button>`}
        </td></tr>`).join('')}</tbody>
    </table></div>
    <div class="btn-row mt12">
      <button class="btn primary sm" onclick="createClass()">+ 新建班级</button>
      <button class="btn sm" onclick="renameClass()">重命名当前班级</button>
      <button class="btn sm" onclick="copyClass()">复制当前班级</button>
    </div>
  </div>

  <div class="card">
    <div class="card-head"><div class="card-title">💾 备份与恢复</div></div>
    <div class="btn-row mb12">
      <button class="btn primary" onclick="doBackup()">立即备份</button>
      <button class="btn" onclick="showBackups()">查看备份 / 恢复</button>
      <button class="btn" onclick="openDataFolder()">打开数据文件夹</button>
    </div>
    <p class="help">每天改动会自动留一份备份（保留最近 40 份）。换电脑时把「工作台数据」整个文件夹拷走即可。</p>
  </div>

  <div class="card">
    <div class="card-head"><div class="card-title">ℹ️ 关于与更新</div></div>
    <p class="help">
      班主任工作台 · 单机版<br>
      数据目录：<code id="dataDir">读取中…</code><br>
      所有数据仅保存在本机，不联网、不上传。<br>
      版本：<span id="appVer">—</span>
    </p>
    <div id="updBox" style="margin-top:10px"></div>
    <div class="btn-row mt12">
      <button class="btn" id="updCheck">检查更新</button>
      <button class="btn ghost" onclick="openReleasePage()">打开更新页</button>
      <button class="btn danger" onclick="quitApp()">退出程序</button>
    </div>
    <p class="help" style="margin-top:10px">
      更新会下载新的安装包并静默覆盖程序，<b>「工作台数据」不会被删除</b>。
      更新源：github.com/Limiluna/banzhuren-workbench
    </p>
  </div>`;
};

AFTER.settings = function () {
  const b = $('#stSave');
  if (b) b.onclick = () => {
    S.settings.className = $('#stClass').value.trim();
    S.settings.teacher = $('#stTeacher').value.trim();
    S.settings.school = $('#stSchool').value.trim();
    S.settings.term = $('#stTerm').value.trim();
    S.settings.startDate = $('#stStart').value;
    S.settings.motto = $('#stMotto').value.trim();
    $('#brandSub').textContent = S.settings.className;
    $('#teacherFoot').textContent = S.settings.teacher;
    save(true);
    toast('设置已保存');
  };
  api('/api/version').then(v => {
    const d = $('#dataDir'), a = $('#appVer');
    if (d) d.textContent = v.dataDir;
    if (a) a.textContent = v.version;
    window.APP_VERSION = v.version;
  }).catch(() => { });
  const ub = $('#updCheck');
  if (ub) ub.onclick = () => checkUpdate(true);
};

async function doBackup() {
  try {
    const r = await api('/api/backup', {});
    toast(r.ok ? '已备份：' + r.file : '备份失败');
  } catch (e) { toast('备份失败：' + e.message); }
}

async function showBackups() {
  let files = [];
  try { files = (await api('/api/backups')).files || []; } catch (e) { }
  modal('备份文件',
    files.length ? `<div style="max-height:380px;overflow-y:auto">${files.map(f => `
      <div class="today-item" style="margin-bottom:6px">
        <span style="flex:1;font-size:12.5px">${esc(f)}</span>
        <button class="btn sm" onclick="restoreBackup('${esc(f)}')">恢复此备份</button>
      </div>`).join('')}</div>`
      : '<div class="empty">还没有备份文件</div>',
    '<button class="btn" data-close>关闭</button>', { wide: true });
}

function restoreBackup(f) {
  confirmBox('用「' + f + '」恢复数据？当前数据会被覆盖（覆盖前会自动留一份备份）。', async () => {
    try {
      const r = await api('/api/restore', { file: f });
      if (r.ok) { await loadState(); renderPage(); toast('恢复成功'); }
      else toast(r.error || '恢复失败');
    } catch (e) { toast('恢复失败：' + e.message); }
  }, '恢复');
}

async function openDataFolder() {
  try { await api('/api/open-folder', {}); } catch (e) { }
}

function quitApp() {
  confirmBox('确定退出班主任工作台？（数据已自动保存）', async () => {
    try { await api('/api/quit', {}); } catch (e) { }
    setTimeout(() => window.close(), 300);
  }, '退出');
}

/* ==========================================================
   导出统一入口
   ========================================================== */
async function doExport(type, extra) {
  const body = Object.assign({ type: type }, extra || {});
  toast('正在生成文件…', 4000);
  try {
    const r = await api('/api/export', body);
    if (!r.ok) return toast('导出失败：' + (r.error || ''));
    modal('导出完成',
      `<p style="padding:6px 0;font-size:14px">文件已生成：</p>
       <p style="font-size:13px;color:var(--ink-soft);word-break:break-all">${esc(r.file)}</p>
       <p class="help mt8">已保存到「下载」文件夹，可直接打开查看。</p>`,
      '<button class="btn" data-close>好</button><button class="btn primary" onclick="openExportFolder()">打开文件夹</button>');
  } catch (e) {
    toast('导出失败：' + e.message);
  }
}

async function openExportFolder() {
  try { await api('/api/open-folder', {}); } catch (e) { }
}

/* ==========================================================
   启动
   ========================================================== */
async function boot() {
  buildNav();
  const d = new Date();
  $('#dateChip').textContent = d.getFullYear() + '/' + (d.getMonth() + 1) + '/' + d.getDate() + ' ' + weekdayName(d);
  try {
    await loadState();
  } catch (e) {
    $('#page').innerHTML = '<div class="card"><div class="empty"><span class="ico">⚠️</span>无法连接本地服务<br>' +
      '<span style="font-size:12px">请关闭后重新双击运行程序。' + esc(e.message) + '</span></div></div>';
    return;
  }
  $('#brandSub').textContent = (S.settings && S.settings.className) || '';
  $('#teacherFoot').textContent = (S.settings && S.settings.teacher) || '';
  renderClassSwitch();
  const cs = $('#classSwitch');
  if (cs) {
    cs.addEventListener('click', toggleClassMenu);
    document.addEventListener('click', (e) => {
      if (!e.target.closest('#classSwitch')) {
        const m = $('#classMenu');
        if (m) m.classList.remove('show');
      }
    });
  }
  go('home');
}

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && $('#modalRoot').classList.contains('show')) closeModal();
});
window.addEventListener('beforeunload', () => { if (dirty) { try { navigator.sendBeacon('/api/save', new Blob([JSON.stringify({ state: S })], { type: 'application/json' })); } catch (e) { } } });

boot();


/* ==========================================================
   检查更新（GitHub Releases）
   ========================================================== */
function fmtSize(n) {
  if (!n) return '';
  return (n / 1048576).toFixed(1) + ' MB';
}

async function checkUpdate(manual) {
  const box = $('#updBox');
  const btn = $('#updCheck');
  if (box) box.innerHTML = '<div class="help">正在检查更新…</div>';
  if (btn) { btn.disabled = true; btn.textContent = '检查中…'; }
  try {
    const r = await api('/api/update/check', {});
    if (!r.ok) {
      if (box) box.innerHTML = '<div class="help" style="color:var(--warn)">' + esc(r.error || '检查失败') + '</div>';
      if (manual) toast('检查更新失败');
      return;
    }
    if (!r.hasUpdate) {
      if (box) box.innerHTML = '<div class="help" style="color:var(--ok)">✓ 已是最新版本（' + esc(r.localVersion) + '）</div>';
      if (manual) toast('已是最新版本');
      return;
    }
    const a = r.asset || {};
    box.innerHTML =
      '<div class="upd-card">' +
      '<div class="upd-head">发现新版本 <b>v' + esc(r.remoteVersion) + '</b>' +
      '<span class="help">（当前 v' + esc(r.localVersion) + '）</span></div>' +
      (r.notes ? '<pre class="upd-notes">' + esc(r.notes.slice(0, 600)) + '</pre>' : '') +
      (a.name ? '<div class="help">安装包：' + esc(a.name) + ' ' + fmtSize(a.size) + '</div>' : '') +
      '<div class="btn-row mt12">' +
      (a.name ? '<button class="btn primary" id="updGo">下载并安装</button>' : '') +
      '<a class="btn ghost" href="' + esc(r.page || '') + '" target="_blank">在浏览器查看</a>' +
      '</div><div id="updProg" class="help"></div></div>';
    const g = $('#updGo');
    if (g) g.onclick = () => doUpdate(a);
  } catch (e) {
    if (box) box.innerHTML = '<div class="help" style="color:var(--warn)">' + esc(e.message) + '</div>';
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '检查更新'; }
  }
}

async function doUpdate(asset) {
  const prog = $('#updProg');
  const go = $('#updGo');
  if (go) { go.disabled = true; go.textContent = '下载中…'; }
  if (prog) prog.textContent = '正在下载安装包，请稍候（约 24MB，可能需要一两分钟）…';
  try {
    const r = await api('/api/update/download', { asset: asset });
    if (!r.ok) throw new Error(r.error || '下载失败');
    if (prog) prog.textContent = '下载完成，正在准备安装…程序会自动关闭，稍后重新打开。';
    await api('/api/update/apply', { path: r.path });
    toast('正在安装新版，请稍候…', 4000);
  } catch (e) {
    if (prog) prog.innerHTML = '<span style="color:var(--warn)">更新失败：' + esc(e.message) + '</span>';
    if (go) { go.disabled = false; go.textContent = '重试'; }
  }
}

function openReleasePage() {
  api('/api/update/open-page', { url: 'https://github.com/Limiluna/banzhuren-workbench/releases' }).catch(() => { });
}

/* 启动时静默检查一次（只在「设置」页，不打扰日常使用） */
setTimeout(() => {
  if (cur === 'settings' && $('#updBox') && !$('#updBox').innerHTML.trim()) checkUpdate(false);
}, 1200);
