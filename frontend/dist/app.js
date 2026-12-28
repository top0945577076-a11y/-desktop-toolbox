'use strict';
/* 花菜桌面工具箱 前端。无构建步骤，直接调用 Wails 注入的 window.go.main.App 与 window.runtime。 */

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => Array.from(el.querySelectorAll(s));
const API = () => (window.go && window.go.main && window.go.main.App) || window.__mockApi;
const RT = () => window.runtime || window.__mockRuntime;
const on = (ev, cb) => RT().EventsOn(ev, cb);
/* 平台：macOS 版（WKWebView）与 Windows 版（WebView2）共用同一套前端，仅少量文字/按键不同 */
const IS_MAC = /Mac/i.test(navigator.platform || '') || /Macintosh/.test(navigator.userAgent || '') || /[?&]mac=1/.test(location.search);
const FOLDER_LABEL = IS_MAC ? '在访达中显示' : '打开所在文件夹';
const PASTE_KEY = IS_MAC ? '⌘V' : 'Ctrl+V';
if (IS_MAC) {
  document.documentElement.classList.add('mac');
  // data-mac：替换文字；data-mac-html：替换 HTML
  document.querySelectorAll('[data-mac]').forEach(el => { el.textContent = el.dataset.mac; });
  document.querySelectorAll('[data-mac-html]').forEach(el => { el.innerHTML = el.dataset.macHtml; });
}
/* WKWebView 中 window.confirm() 不可用：macOS 版改用原生对话框 */
async function ask(msg) {
  if (IS_MAC && API() && API().Confirm) { try { return await API().Confirm(msg); } catch { return false; } }
  return confirm(msg);
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function errMsg(e) { return typeof e === 'string' ? e : (e && e.message) || String(e); }
function toast(msg, isErr = false, ms = 2600) {
  const t = document.createElement('div');
  t.className = 'toast' + (isErr ? ' error' : '');
  t.textContent = msg;
  $('#toasts').appendChild(t);
  setTimeout(() => t.remove(), isErr ? Math.max(ms, 5000) : ms);
}
async function call(name, ...args) {
  try {
    return await API()[name](...args);
  } catch (e) {
    toast(errMsg(e), true);
    throw e;
  }
}
function fmtSize(n) {
  if (n == null) return '';
  if (n < 1024) return n + ' B';
  if (n < 1048576) return (n / 1024).toFixed(1) + ' KB';
  if (n < 1073741824) return (n / 1048576).toFixed(1) + ' MB';
  return (n / 1073741824).toFixed(2) + ' GB';
}
function fmtTime(ms) {
  const d = new Date(ms), p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
function ago(ms) {
  const s = (Date.now() - ms) / 1000;
  if (s < 60) return '刚刚';
  if (s < 3600) return Math.floor(s / 60) + ' 分钟前';
  if (s < 86400) return Math.floor(s / 3600) + ' 小时前';
  if (s < 86400 * 7) return Math.floor(s / 86400) + ' 天前';
  return fmtTime(ms);
}
function baseName(p) { return String(p).split(/[\\/]/).pop(); }
function escRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
function fileIcon(name, isDir) {
  if (isDir) return '📁';
  const e = (name.split('.').pop() || '').toLowerCase();
  if (['doc', 'docx'].includes(e)) return '📘';
  if (['xls', 'xlsx', 'csv'].includes(e)) return '📗';
  if (['ppt', 'pptx'].includes(e)) return '📙';
  if (e === 'pdf') return '📕';
  if (['png', 'jpg', 'jpeg', 'gif', 'bmp', 'webp', 'svg'].includes(e)) return '🖼️';
  if (['mp4', 'mov', 'avi', 'mkv', 'mp3', 'wav'].includes(e)) return '🎬';
  if (['zip', 'rar', '7z'].includes(e)) return '🗜️';
  if (['exe', 'msi', 'bat', 'cmd'].includes(e)) return '⚙️';
  return '📄';
}

/* ------------------------------------------------------------ navigation */
let currentView = 'home';
function showView(v) {
  if (!v) return;
  currentView = v;
  $$('.nav-item').forEach(a => a.classList.toggle('active', a.dataset.view === v));
  $$('.view').forEach(s => s.classList.toggle('active', s.id === 'view-' + v));
  if (v === 'clipboard') { loadClips(); setTimeout(() => $('#clip-q').focus(), 50); }
  if (v === 'search') setTimeout(() => $('#kw').focus(), 50);
  if (v === 'settings') { loadInfo(); if (typeof loadAI === 'function') loadAI(); }
  if (v === 'home') renderHome();
  if (v === 'chat' && typeof chatOpen === 'function') chatOpen();
  if (v === 'seltr') { loadInfo(); setTimeout(() => $('#seltr-src').focus(), 50); }
}
$$('.nav-item').forEach(a => a.addEventListener('click', () => showView(a.dataset.view)));
document.addEventListener('click', e => { const g = e.target.closest('[data-goto]'); if (g) showView(g.dataset.goto); });

let popup = false;
on('ui:mode', m => {
  popup = !!m.popup;
  document.body.classList.toggle('popup', popup);
  if (popup) {
    showView('clipboard');
    $('#clip-q').value = '';
    clipFocus = 0;
    loadClips();
    setTimeout(() => $('#clip-q').focus(), 80);
  } else if (m.view) showView(m.view);
});

/* ------------------------------------------------------------ 文件搜索 */
const S = { id: 0, items: [], running: false, scope: 'all', folder: '', sort: null, asc: true, sel: -1, kws: [], phrase: '' };

$$('#scope .seg-btn').forEach(b => b.addEventListener('click', async () => {
  if (b.dataset.scope === 'folder') {
    const f = await call('PickFolder');
    if (!f) return;
    S.folder = f;
  }
  S.scope = b.dataset.scope;
  $$('#scope .seg-btn').forEach(x => x.classList.toggle('active', x === b));
  $('#folder-path').textContent = S.folder;
  $('#folder-path').classList.toggle('hidden', S.scope !== 'folder');
}));
$('#folder-path').addEventListener('click', async () => {
  const f = await call('PickFolder');
  if (f) { S.folder = f; $('#folder-path').textContent = f; }
});
$('#kw').addEventListener('keydown', e => { if (e.key === 'Enter') startSearch(); });
$('#btn-search').addEventListener('click', startSearch);
$('#btn-stop').addEventListener('click', () => API().CancelSearch());

function setSearching(b) {
  S.running = b;
  $('#btn-stop').classList.toggle('hidden', !b);
  $('#btn-search').textContent = b ? '重新搜索' : '搜索';
}

async function startSearch() {
  const kw = $('#kw').value.trim();
  if (!kw) { toast('请输入要搜索的关键词', true); return; }
  const content = $('#opt-content').checked;
  S.items = []; S.sel = -1; S.sort = null;
  S.phrase = kw;
  S.kws = kw.split(/\s+/).filter(Boolean);
  $$('.sortable').forEach(x => x.classList.remove('asc', 'desc'));
  $('#res-body').innerHTML = '';
  clearPreview();
  try {
    S.id = await call('StartSearch', { keyword: kw, folder: S.scope === 'folder' ? S.folder : '', content, exts: $('#opt-exts').value });
  } catch { return; }
  S.t0 = Date.now();
  setSearching(true);
  $('#search-status').textContent = (S.scope === 'folder' ? '正在搜索 ' + S.folder : (IS_MAC ? '正在搜索整台电脑' : '正在搜索所有磁盘')) + (content ? '（含文件内容，可能较慢）' : '') + '…';
}

function highlightName(name) {
  if (!S.kws.length) return esc(name);
  const re = new RegExp(S.kws.map(escRe).join('|'), 'gi');
  let out = '', last = 0, m;
  while ((m = re.exec(name))) {
    if (!m[0]) { re.lastIndex++; continue; }
    out += esc(name.slice(last, m.index)) + '<mark>' + esc(m[0]) + '</mark>';
    last = m.index + m[0].length;
  }
  return out + esc(name.slice(last));
}

function rowHtml(r, i) {
  const snip = r.match === 'content' && r.snippet ? `<div class="snip">${highlightSnippet(r.snippet)}</div>` : '';
  return `<div class="res-row" data-i="${i}" title="${esc(r.path)}">
    <span class="c-name"><span class="ficon">${fileIcon(r.name, r.isDir)}</span><span class="nm">${highlightName(r.name)}</span>${r.match === 'content' ? '<span class="tag">内容</span>' : ''}</span>
    <span class="c-dir">${esc(r.dir)}</span>
    <span class="c-size">${r.isDir ? '' : fmtSize(r.size)}</span>
    <span class="c-time">${fmtTime(r.modTime)}</span>${snip}</div>`;
}
function highlightSnippet(s) {
  const re = new RegExp(escRe(S.phrase), 'gi');
  let out = '', last = 0, m;
  while ((m = re.exec(s))) {
    if (!m[0]) { re.lastIndex++; continue; }
    out += esc(s.slice(last, m.index)) + '<mark>' + esc(m[0]) + '</mark>';
    last = m.index + m[0].length;
  }
  return out + esc(s.slice(last));
}

function appendRows(items) {
  const start = S.items.length;
  S.items.push(...items);
  if (S.sort) { renderAllRows(); return; }
  const html = items.map((r, k) => rowHtml(r, start + k)).join('');
  $('#res-body').insertAdjacentHTML('beforeend', html);
}
function renderAllRows() {
  $('#res-body').innerHTML = S.items.map(rowHtml).join('');
  if (S.sel >= 0) { const el = $(`.res-row[data-i="${S.sel}"]`); if (el) el.classList.add('sel'); }
}
function updateStatus(done, stats, ms) {
  const n = S.items.length;
  let s = done ? `找到 ${n.toLocaleString()} 项` : `已找到 ${n.toLocaleString()} 项…`;
  if (stats) {
    s += ` · 扫描 ${stats.dirs.toLocaleString()} 个文件夹、${stats.files.toLocaleString()} 个文件`;
    if (stats.scanned) s += `，读取 ${stats.scanned.toLocaleString()} 个文档内容`;
  }
  if (ms != null) s += ` · 用时 ${(ms / 1000).toFixed(1)} 秒`;
  if (stats && stats.truncated) s += ' · 结果过多，只显示前 5000 项，请输入更精确的关键词';
  if (stats && stats.canceled) s += ' · 已停止';
  $('#search-status').textContent = s;
}
on('search:batch', b => {
  if (b.id !== S.id) return;
  appendRows(b.items || []);
  updateStatus(false);
});
on('search:done', d => {
  if (d.id !== S.id) return;
  setSearching(false);
  updateStatus(true, d.stats, d.elapsedMs);
  if (!S.items.length) {
    $('#res-body').innerHTML = `<div class="empty"><div class="empty-icon">🫥</div><div>没有找到匹配的文件</div><div class="muted">${$('#opt-content').checked ? '可以尝试更短的关键词' : '可以勾选“搜索文件内容”在文档内容中查找'}</div></div>`;
  }
});

$$('.sortable').forEach(h => h.addEventListener('click', () => {
  const k = h.dataset.sort;
  S.asc = S.sort === k ? !S.asc : true;
  S.sort = k;
  $$('.sortable').forEach(x => x.classList.remove('asc', 'desc'));
  h.classList.add(S.asc ? 'asc' : 'desc');
  const selItem = S.items[S.sel];
  const f = { name: r => r.name.toLowerCase(), size: r => r.size, time: r => r.modTime }[k];
  S.items.sort((a, b) => { const x = f(a), y = f(b); return (x < y ? -1 : x > y ? 1 : 0) * (S.asc ? 1 : -1); });
  S.sel = selItem ? S.items.indexOf(selItem) : -1;
  renderAllRows();
}));

const resBody = $('#res-body');
resBody.addEventListener('click', e => {
  const row = e.target.closest('.res-row');
  if (row) selectRow(+row.dataset.i);
});
resBody.addEventListener('dblclick', e => {
  const row = e.target.closest('.res-row');
  if (row) call('OpenPath', S.items[+row.dataset.i].path).catch(() => {});
});
resBody.addEventListener('contextmenu', e => {
  const row = e.target.closest('.res-row');
  if (!row) return;
  e.preventDefault();
  selectRow(+row.dataset.i);
  const m = $('#ctx-menu');
  m.classList.remove('hidden');
  const w = 180, h = 110;
  m.style.left = Math.min(e.clientX, innerWidth - w) + 'px';
  m.style.top = Math.min(e.clientY, innerHeight - h) + 'px';
});
document.addEventListener('click', () => $('#ctx-menu').classList.add('hidden'));
$('#ctx-menu').addEventListener('click', e => {
  const act = e.target.dataset.act, r = S.items[S.sel];
  if (!r) return;
  if (act === 'open') call('OpenPath', r.path).catch(() => {});
  if (act === 'folder') call('ShowInFolder', r.path).catch(() => {});
  if (act === 'copy') call('CopyText', r.path).then(() => toast('已复制路径')).catch(() => {});
});
resBody.addEventListener('keydown', e => {
  if (e.key === 'ArrowDown' && S.sel < S.items.length - 1) { selectRow(S.sel + 1); e.preventDefault(); }
  if (e.key === 'ArrowUp' && S.sel > 0) { selectRow(S.sel - 1); e.preventDefault(); }
  if (e.key === 'Enter' && S.items[S.sel]) call('OpenPath', S.items[S.sel].path).catch(() => {});
});
resBody.tabIndex = 0;

let pvTimer = null;
function selectRow(i) {
  $$('.res-row.sel').forEach(x => x.classList.remove('sel'));
  S.sel = i;
  const el = $(`.res-row[data-i="${i}"]`);
  if (el) { el.classList.add('sel'); el.scrollIntoView({ block: 'nearest' }); }
  clearTimeout(pvTimer);
  pvTimer = setTimeout(() => loadPreview(S.items[i]), 120);
}

const PV = { marks: [], cur: -1, path: '' };
function clearPreview() {
  PV.marks = []; PV.cur = -1; PV.path = '';
  $('#pv-title').textContent = '预览';
  $('#pv-count').textContent = '';
  $('#pv-tools').classList.add('hidden');
  $('#pv-body').innerHTML = '<div class="empty"><div class="muted">选择一个结果，在这里预览文字内容并以黄色标出关键词（不会修改原文件）</div></div>';
}
async function loadPreview(r) {
  if (!r) return;
  PV.path = r.path;
  $('#pv-title').textContent = r.name;
  $('#pv-title').title = r.path;
  $('#pv-tools').classList.remove('hidden');
  $('#pv-count').textContent = '';
  if (r.isDir) { $('#pv-body').innerHTML = '<div class="empty"><div class="muted">这是一个文件夹</div></div>'; return; }
  $('#pv-body').innerHTML = '<div class="empty"><div class="muted">正在读取…</div></div>';
  let res;
  try { res = await API().Preview(r.path); } catch (e) { res = { error: errMsg(e) }; }
  if (PV.path !== r.path) return;
  if (res.error) { $('#pv-body').innerHTML = `<div class="empty"><div class="muted">${esc(res.error)}</div></div>`; return; }
  renderPreview(res.text, res.truncated);
}
const MAX_MARKS = 5000;
function renderPreview(text, truncated) {
  const terms = [S.phrase, ...S.kws].filter((v, i, a) => v && a.indexOf(v) === i).sort((a, b) => b.length - a.length);
  const re = terms.length ? new RegExp(terms.map(escRe).join('|'), 'gi') : null;
  let out = '', last = 0, n = 0, m;
  if (re) {
    while ((m = re.exec(text)) && n < MAX_MARKS) {
      if (!m[0]) { re.lastIndex++; continue; }
      out += esc(text.slice(last, m.index)) + `<mark data-n="${n}">` + esc(m[0]) + '</mark>';
      last = m.index + m[0].length; n++;
    }
  }
  out += esc(text.slice(last));
  let warn = '';
  if (truncated) warn += '<div class="pv-warn">文件较大，仅显示前 3MB 文字</div>';
  if (n >= MAX_MARKS) warn += `<div class="pv-warn">匹配过多，仅高亮前 ${MAX_MARKS} 处</div>`;
  $('#pv-body').innerHTML = warn + '<pre>' + out + '</pre>';
  PV.marks = $$('#pv-body mark');
  PV.cur = -1;
  $('#pv-count').textContent = n ? `${n} 处匹配` : '内容中无匹配';
  if (n) gotoMark(0);
}
function gotoMark(i) {
  if (!PV.marks.length) return;
  i = (i + PV.marks.length) % PV.marks.length;
  if (PV.cur >= 0 && PV.marks[PV.cur]) PV.marks[PV.cur].classList.remove('cur');
  PV.cur = i;
  const mk = PV.marks[i];
  mk.classList.add('cur');
  mk.scrollIntoView({ block: 'center' });
  $('#pv-count').textContent = `第 ${i + 1} / ${PV.marks.length} 处`;
}
$('#pv-next').addEventListener('click', () => gotoMark(PV.cur + 1));
$('#pv-prev').addEventListener('click', () => gotoMark(PV.cur - 1));
$('#pv-open').addEventListener('click', () => PV.path && call('OpenPath', PV.path).catch(() => {}));
$('#pv-folder').addEventListener('click', () => PV.path && call('ShowInFolder', PV.path).catch(() => {}));
document.addEventListener('keydown', e => {
  if (currentView === 'search' && e.key === 'F3') { gotoMark(PV.cur + (e.shiftKey ? -1 : 1)); e.preventDefault(); }
});

/* ------------------------------------------------------------ 截图 */
$('#btn-shot').addEventListener('click', () => API().StartScreenshot());
$('#btn-shot-ocr').addEventListener('click', () => API().StartOCRScreenshot());
$('#btn-img-ocr').addEventListener('click', async () => {
  const p = await call('PickImage'); if (!p) return;
  SA.path = p; SA.ocr = null;
  $('#shot-ai').classList.remove('hidden');
  $('#sa-img').src = await call('ReadImageDataURL', p);
  $('#sa-layer').innerHTML = ''; $('#sa-text').value = ''; $('#sa-res').value = ''; $('#sa-links').classList.add('hidden');
  shotOCR().catch(() => {});
});
on('shot:done', ev => {
  const box = $('#shot-result');
  if (ev.error) { toast(ev.error, true); return; }
  box.classList.remove('hidden');
  if (ev.action === 'copy') {
    box.innerHTML = `<span class="ok">✔</span><span class="grow">已复制 ${ev.width}×${ev.height} 截图到剪贴板，可直接在 Word 中粘贴（${PASTE_KEY}）</span>` +
      (ev.canSave ? '<button class="btn small" id="shot-saveas">另存为…</button>' : '');
    toast('截图已复制到剪贴板');
  } else if (ev.action === 'save') {
    box.innerHTML = `<span class="ok">✔</span><span class="grow" title="${esc(ev.path)}">已保存：${esc(ev.path)}</span>
      <button class="btn small" data-open="${esc(ev.path)}">打开</button><button class="btn small" data-folder="${esc(ev.path)}">${FOLDER_LABEL}</button>`;
    toast('截图已保存');
  }
});
document.addEventListener('click', async e => {
  if (e.target.id === 'shot-saveas') {
    try {
      const p = await API().SaveLastShot();
      if (p) {
        $('#shot-result').innerHTML = `<span class="ok">✔</span><span class="grow" title="${esc(p)}">已保存：${esc(p)}</span>
          <button class="btn small" data-open="${esc(p)}">打开</button><button class="btn small" data-folder="${esc(p)}">${FOLDER_LABEL}</button>`;
        toast('截图已保存');
      }
    } catch (err) { toast(errMsg(err), true); }
    return;
  }
  const o = e.target.closest('[data-open]'), f = e.target.closest('[data-folder]');
  if (o) call('OpenPath', o.dataset.open).catch(() => {});
  if (f) call('ShowInFolder', f.dataset.folder).catch(() => {});
});

/* ------------------------------------------------------------ 超级复制 */
let clips = [], clipFocus = 0, selectMode = false, picked = [];
let clipTimer = null;
$('#clip-q').addEventListener('input', () => { clearTimeout(clipTimer); clipTimer = setTimeout(() => { clipFocus = 0; loadClips(); }, 150); });
on('clip:changed', () => { if (currentView === 'clipboard') loadClips(); });

async function loadClips() {
  try { clips = await API().ClipList($('#clip-q').value) || []; } catch (e) { toast(errMsg(e), true); clips = []; }
  picked = picked.filter(id => clips.some(c => c.id === id));
  renderClips();
}
function renderClips() {
  const list = $('#clip-list');
  list.classList.toggle('select-mode', selectMode);
  if (!clips.length) {
    list.innerHTML = `<div class="card empty"><div class="empty-icon">📋</div><div>${$('#clip-q').value ? '没有匹配的记录' : '还没有记录'}</div><div class="muted">复制任意文字或图片后会出现在这里</div></div>`;
    updatePickBtn();
    return;
  }
  if (clipFocus >= clips.length) clipFocus = clips.length - 1;
  list.innerHTML = clips.map((c, i) => {
    const body = c.kind === 'image'
      ? `<img class="clip-img" src="${c.thumb}" alt="">`
      : `<div class="clip-text">${esc(c.preview)}${c.chars > 300 ? '…' : ''}</div>`;
    const meta = c.kind === 'image' ? `图片 ${c.width}×${c.height}` : `${c.chars} 字`;
    const pi = picked.indexOf(c.id);
    return `<div class="clip-item${c.pinned ? ' pinned' : ''}${i === clipFocus ? ' focus' : ''}${pi >= 0 ? ' picked' : ''}" data-i="${i}">
      <input type="checkbox" class="pick" ${pi >= 0 ? 'checked' : ''} tabindex="-1">
      <div class="clip-main">${body}<div class="clip-meta"><span>${ago(c.created)}</span><span>${meta}</span>${c.pinned ? '<span class="pin-badge">已置顶</span>' : ''}${pi >= 0 ? `<span class="pin-badge">第 ${pi + 1} 个</span>` : ''}</div></div>
      <div class="clip-ops"><button class="icon-btn pin-btn" data-op="pin" title="${c.pinned ? '取消置顶' : '置顶'}">📌</button><button class="icon-btn" data-op="del" title="删除">✕</button></div>
    </div>`;
  }).join('');
  updatePickBtn();
}
function updatePickBtn() {
  const b = $('#clip-copy-sel');
  b.classList.toggle('hidden', !selectMode);
  b.textContent = `复制所选 (${picked.length})`;
  b.disabled = !picked.length;
  $('#clip-select-mode').textContent = selectMode ? '取消多选' : '多选';
}
function togglePick(c) {
  const i = picked.indexOf(c.id);
  if (i >= 0) picked.splice(i, 1); else picked.push(c.id);
  renderClips();
}
async function copyClip(c) {
  try {
    await API().ClipCopy(c.id);
    toast(c.kind === 'image' ? '图片已复制' : '已复制');
    if (popup) setTimeout(() => API().HideWindow(), 150);
  } catch (e) { toast(errMsg(e), true); }
}
$('#clip-list').addEventListener('click', async e => {
  const item = e.target.closest('.clip-item');
  if (!item) return;
  const c = clips[+item.dataset.i];
  clipFocus = +item.dataset.i;
  const op = e.target.closest('[data-op]');
  if (op) {
    e.stopPropagation();
    if (op.dataset.op === 'pin') await API().ClipPin(c.id, !c.pinned);
    if (op.dataset.op === 'del') await API().ClipDelete(c.id);
    loadClips();
    return;
  }
  if (selectMode || e.ctrlKey || e.metaKey) {
    if (!selectMode) { selectMode = true; }
    togglePick(c);
    return;
  }
  copyClip(c);
});
$('#clip-select-mode').addEventListener('click', () => { selectMode = !selectMode; if (!selectMode) picked = []; renderClips(); });
$('#clip-copy-sel').addEventListener('click', async () => {
  if (!picked.length) return;
  try {
    const n = await API().ClipCopyMany(picked);
    toast(`已合并复制 ${n} 条文本（按选择顺序，换行分隔）`);
    picked = []; selectMode = false; loadClips();
    if (popup) setTimeout(() => API().HideWindow(), 200);
  } catch (e) { toast(errMsg(e), true); }
});
$('#clip-clear').addEventListener('click', async () => {
  if (!(await ask('确定清空剪贴板历史吗？（置顶的记录会保留）'))) return;
  await API().ClipClear(true);
  loadClips();
});
$('#clip-enabled').addEventListener('change', async e => {
  const onv = e.target.checked;
  try { await API().ClipSetEnabled(onv); } catch (err) { toast(errMsg(err), true); }
  $('.switch-label').textContent = onv ? '记录中' : '已暂停';
});
document.addEventListener('keydown', e => {
  if (currentView !== 'clipboard') return;
  if (e.key === 'Escape') {
    if (popup) API().HideWindow();
    else if (selectMode) { selectMode = false; picked = []; renderClips(); }
    return;
  }
  if (!clips.length) return;
  if (e.key === 'ArrowDown') { clipFocus = Math.min(clipFocus + 1, clips.length - 1); renderClips(); scrollFocus(); e.preventDefault(); }
  else if (e.key === 'ArrowUp') { clipFocus = Math.max(clipFocus - 1, 0); renderClips(); scrollFocus(); e.preventDefault(); }
  else if (e.key === 'Enter') {
    e.preventDefault();
    if (selectMode && picked.length) $('#clip-copy-sel').click(); else copyClip(clips[clipFocus]);
  } else if (e.key === ' ' && document.activeElement !== $('#clip-q')) {
    e.preventDefault(); selectMode = true; togglePick(clips[clipFocus]);
  }
});
function scrollFocus() { const el = $('.clip-item.focus'); if (el) el.scrollIntoView({ block: 'nearest' }); }

/* ------------------------------------------------------------ 格式转换 */
const C = { files: [], outMode: 'same', outDir: '', running: false };
function addConvFiles(paths) {
  let bad = 0;
  for (const p of paths || []) {
    if (!/\.(pdf|md|markdown|mdown|mkd)$/i.test(p)) { bad++; continue; }
    if (C.files.some(f => f.path === p)) continue;
    C.files.push({ path: p, status: 'wait', pct: 0, msg: '', output: '', error: '' });
  }
  if (bad) toast(`已忽略 ${bad} 个不支持的文件（仅支持 PDF 和 Markdown）`, true);
  renderConv();
}
function renderConv() {
  const list = $('#conv-list');
  if (!C.files.length) { list.innerHTML = '<div class="empty"><div class="muted">还没有添加文件</div></div>'; return; }
  list.innerHTML = C.files.map((f, i) => {
    const kind = /\.pdf$/i.test(f.path) ? 'PDF → Word' : 'Markdown → Word';
    let badge = '<span class="badge">等待</span>', sub = esc(f.path), extra = '';
    if (f.status === 'running') { badge = '<span class="badge run">转换中</span>'; sub = esc(f.msg || '处理中…'); extra = `<div class="bar"><i style="width:${f.pct}%"></i></div>`; }
    if (f.status === 'done') { badge = '<span class="badge ok">完成</span>'; sub = '已生成：' + esc(f.output); }
    if (f.status === 'error') { badge = '<span class="badge err">失败</span>'; sub = esc(f.error); }
    if (f.status === 'canceled') { badge = '<span class="badge">已取消</span>'; }
    const btns = f.status === 'done'
      ? `<button class="btn small primary" data-open="${esc(f.output)}">打开文件</button><button class="btn small" data-folder="${esc(f.output)}">所在文件夹</button>`
      : (C.running ? '' : `<button class="icon-btn" data-rm="${i}" title="移除">✕</button>`);
    return `<div class="conv-row"><div style="font-size:22px">${/\.pdf$/i.test(f.path) ? '📕' : '📝'}</div>
      <div class="conv-info"><div class="conv-name">${esc(baseName(f.path))} <span class="muted" style="font-weight:400;font-size:12px">${kind}</span></div>
      <div class="conv-sub ${f.status === 'error' ? 'err' : ''}" title="${esc(f.path)}">${sub}</div>${extra}</div>${badge}${btns}</div>`;
  }).join('');
}
$('#conv-list').addEventListener('click', e => {
  const rm = e.target.closest('[data-rm]');
  if (rm) { C.files.splice(+rm.dataset.rm, 1); renderConv(); }
});
$('#pick-files').addEventListener('click', async () => addConvFiles(await call('PickConvertFiles')));
$('#drop').addEventListener('click', async e => { if (e.target.id !== 'pick-files') addConvFiles(await call('PickConvertFiles')); });
function onFilesDropped(paths) {
  if (currentView === 'convert') { addConvFiles(paths); return; }
  if (currentView === 'search' && paths && paths.length) {
    // 拖入文件夹到搜索页：设为搜索范围
    S.folder = paths[0]; S.scope = 'folder';
    $$('#scope .seg-btn').forEach(x => x.classList.toggle('active', x.dataset.scope === 'folder'));
    $('#folder-path').textContent = S.folder; $('#folder-path').classList.remove('hidden');
    return;
  }
  showView('convert'); addConvFiles(paths);
}
// Wails 原生拖放：返回真实文件路径（WebView2 postMessageWithAdditionalObjects）
window.addEventListener('load', () => {
  if (window.runtime && window.runtime.OnFileDrop) window.runtime.OnFileDrop((x, y, paths) => onFilesDropped(paths), false);
});
['dragenter', 'dragover'].forEach(t => document.addEventListener(t, e => { e.preventDefault(); if (currentView === 'convert') $('#drop').classList.add('over'); }));
['dragleave', 'drop'].forEach(t => document.addEventListener(t, e => { e.preventDefault(); $('#drop').classList.remove('over'); }));

$$('#out-mode .seg-btn').forEach(b => b.addEventListener('click', async () => {
  if (b.dataset.out === 'dir') {
    const d = await call('PickOutputDir');
    if (!d) return;
    C.outDir = d;
  }
  C.outMode = b.dataset.out;
  $$('#out-mode .seg-btn').forEach(x => x.classList.toggle('active', x === b));
  $('#out-path').textContent = C.outDir;
  $('#out-path').classList.toggle('hidden', C.outMode !== 'dir');
}));
$('#out-path').addEventListener('click', async () => { const d = await call('PickOutputDir'); if (d) { C.outDir = d; $('#out-path').textContent = d; } });
$('#conv-clear').addEventListener('click', () => { if (!C.running) { C.files = []; renderConv(); } });
$('#conv-cancel').addEventListener('click', () => API().CancelConvert());
$('#conv-start').addEventListener('click', async () => {
  const todo = C.files.filter(f => f.status !== 'done');
  if (!todo.length) { toast(C.files.length ? '所有文件都已转换完成' : '请先添加 PDF 或 Markdown 文件', !C.files.length); return; }
  todo.forEach(f => { f.status = 'wait'; f.pct = 0; f.error = ''; });
  try {
    await call('StartConvert', todo.map(f => f.path), C.outMode === 'dir' ? C.outDir : '');
  } catch { return; }
  setConvRunning(true);
});
function setConvRunning(b) {
  C.running = b;
  $('#conv-cancel').classList.toggle('hidden', !b);
  $('#conv-start').disabled = b;
  $('#conv-start').textContent = b ? '转换中…' : '开始转换';
  renderConv();
}
on('convert:file', ev => {
  const f = C.files.find(x => x.path === ev.file);
  if (!f) return;
  Object.assign(f, { status: ev.status, pct: ev.pct || f.pct, msg: ev.msg || '', output: ev.output || f.output, error: ev.error || '' });
  if (ev.status === 'error' && ev.code === 'scanned') f.error = '⚠ ' + ev.error;
  renderConv();
});
on('convert:done', () => {
  setConvRunning(false);
  const ok = C.files.filter(f => f.status === 'done').length, bad = C.files.filter(f => f.status === 'error').length;
  toast(bad ? `转换结束：成功 ${ok} 个，失败 ${bad} 个` : `转换完成：${ok} 个文件`, bad > 0);
});

/* ------------------------------------------------------------ 录屏 */
const R = { mode: 'full', w: 0, h: 0, started: 0, timer: null, micLoaded: false };
const modeNotes = { full: '录制鼠标所在的整个显示器', region: IS_MAC ? '开始后在鼠标所在的显示器上拖动选择区域（单击 = 整个屏幕）' : '开始后拖动鼠标选择要录制的区域', preset: '开始后移动鼠标放置固定大小的录制框，单击确定' };
$$('#rec-mode .seg-btn').forEach(b => b.addEventListener('click', () => {
  R.mode = b.dataset.mode; R.w = +(b.dataset.w || 0); R.h = +(b.dataset.h || 0);
  $$('#rec-mode .seg-btn').forEach(x => x.classList.toggle('active', x === b));
  $('#rec-mode-note').textContent = modeNotes[R.mode];
}));
async function loadMics() {
  const sel = $('#rec-mic'), cur = sel.value;
  $('#rec-mic-refresh').disabled = true;
  try {
    const devs = await API().ListMicrophones();
    sel.innerHTML = '<option value="">不录制声音</option>' + devs.map(d => `<option value="${esc(d)}">${esc(d)}</option>`).join('');
    if (devs.includes(cur)) sel.value = cur;
    if (!devs.length) toast('没有检测到麦克风');
    R.micLoaded = true;
  } catch (e) { toast(errMsg(e), true); }
  $('#rec-mic-refresh').disabled = false;
}
$('#rec-mic-refresh').addEventListener('click', loadMics);
$('#rec-mic').addEventListener('focus', () => { if (!R.micLoaded) loadMics(); });
$('#rec-start').addEventListener('click', async () => {
  try {
    await API().StartRecording({ mode: R.mode, width: R.w, height: R.h, microphone: $('#rec-mic').value, cursor: $('#rec-cursor').checked, fps: +$('#rec-fps').value });
  } catch (e) { toast(errMsg(e), true); }
});
$('#rec-stop').addEventListener('click', () => API().StopRecording().catch(e => toast(errMsg(e), true)));
function setRecUI(rec, started) {
  $('#rec-start').classList.toggle('hidden', rec);
  $('#rec-live').classList.toggle('hidden', !rec);
  clearInterval(R.timer);
  if (rec) {
    R.started = started || Date.now();
    const tick = () => {
      const s = Math.floor((Date.now() - R.started) / 1000), p = n => String(n).padStart(2, '0');
      $('#rec-timer').textContent = `${p(Math.floor(s / 3600))}:${p(Math.floor(s / 60) % 60)}:${p(s % 60)}`;
    };
    tick(); R.timer = setInterval(tick, 500);
  }
}
on('rec:state', ev => {
  setRecUI(ev.recording, ev.started);
  if (ev.error) toast(ev.error, true);
});
on('rec:saved', ev => {
  setRecUI(false);
  const box = $('#rec-result');
  box.classList.remove('hidden');
  if (ev.error) {
    box.innerHTML = `<span class="err">✕</span><span class="grow" style="white-space:normal">${esc(ev.error)}</span>`;
    toast(ev.error, true);
    return;
  }
  box.innerHTML = `<span class="ok">✔</span><span class="grow" title="${esc(ev.output)}">已保存：${esc(ev.output)}</span>
    <button class="btn small primary" data-open="${esc(ev.output)}">播放</button><button class="btn small" data-folder="${esc(ev.output)}">${FOLDER_LABEL}</button>`;
  toast('录屏已保存到桌面');
});

/* ------------------------------------------------------------ 设置 */
let INFO = null;
async function loadInfo() {
  let info;
  try { info = await API().GetInfo(); } catch (e) { toast(errMsg(e), true); return; }
  INFO = info;
  renderHome(); renderShotKbd(); renderSeltrInfo();
  $('#ver').textContent = 'v' + info.version;
  $('#hk-list').innerHTML = info.hotkeys.map(h => `<div class="hk-row"><span>${esc(h.action)}</span><span>${h.keys.split('+').map(k => `<kbd>${esc(k)}</kbd>`).join(' + ')}
    ${h.ok ? '<span class="ok" style="margin-left:8px">已启用</span>' : '<span class="err" style="margin-left:8px">被其他程序占用</span>'}</span></div>`).join('');
  $('#set-autostart').checked = info.autostart;
  $('#clip-enabled').checked = info.clipOn;
  $('.switch-label').textContent = info.clipOn ? '记录中' : '已暂停';
  $('#comp-list').innerHTML =
    `<div class="comp-row"><span>格式转换组件（内置 Python + pdf2docx）</span>${info.hasPython ? '<span class="ok">正常</span>' : '<span class="err">缺失，请重新安装</span>'}</div>` +
    `<div class="comp-row"><span>转换组件自检（首次约需数秒）</span><button class="btn small" id="comp-test">检测</button></div>` +
    `<div class="comp-row"><span>录屏组件（内置 FFmpeg）</span>${info.hasFfmpeg ? '<span class="ok">正常</span>' : '<span class="err">缺失，请重新安装</span>'}</div>` +
    (info.platform === 'darwin' ?
      `<div class="comp-row"><span>“屏幕录制”权限（截图、录屏需要）</span><span>${info.screenOk ? '<span class="ok">已允许</span>' : '<span class="err">未允许</span>'}&nbsp;&nbsp;<button class="btn small" data-privacy="screen">打开系统设置</button></span></div>` +
      `<div class="comp-row"><span>“麦克风”权限（录屏时录制声音需要）</span><button class="btn small" data-privacy="microphone">打开系统设置</button></div>` : '');
  $('#init-errors').innerHTML = (info.initErrors || []).map(e => `<div class="pv-warn">${esc(e)}</div>`).join('');
  if ((info.initErrors || []).length && !loadInfo.warned) { loadInfo.warned = true; toast(info.initErrors.join('\n'), true); }
  const failed = info.hotkeys.filter(h => !h.ok);
  if (failed.length && !loadInfo.hkWarned) { loadInfo.hkWarned = true; toast('以下快捷键被其他程序占用：' + failed.map(h => h.keys).join('、'), true); }
}
$('#set-autostart').addEventListener('change', async e => {
  try { await API().SetAutostart(e.target.checked); toast(e.target.checked ? (IS_MAC ? '已设置登录时自动启动' : '已设置开机自启') : (IS_MAC ? '已取消自动启动' : '已取消开机自启')); }
  catch (err) { toast(errMsg(err), true); e.target.checked = !e.target.checked; }
});
document.addEventListener('click', async e => {
  if (e.target.id !== 'comp-test') return;
  e.target.disabled = true; e.target.textContent = '检测中…';
  try { await API().TestConverter(); toast('转换组件工作正常'); } catch (err) { toast(errMsg(err), true); }
  e.target.disabled = false; e.target.textContent = '检测';
});
document.addEventListener('click', e => {
  const b = e.target.closest('[data-privacy]');
  if (b) call('OpenPrivacySettings', b.dataset.privacy).catch(() => {});
});
$('#set-datadir').addEventListener('click', () => call('OpenDataDir').catch(() => {}));
$('#set-quit').addEventListener('click', async () => { if (await ask('退出后快捷键和剪贴板记录将停止，确定退出吗？')) API().Quit(); });

/* ------------------------------------------------------------ init */
document.addEventListener('contextmenu', e => { if (!e.target.closest('input, textarea, pre')) e.preventDefault(); });
window.addEventListener('load', () => {
  renderHome();
  loadInfo();
  API().IsRecording().then(r => r && setRecUI(true)).catch(() => {});
});

/* ------------------------------------------------------------ 离线 AI（识字 / 翻译 / 改写 / 转文档 / 去水印 / 会议记录） */
let aiJobSeq = 0;
const aiHandlers = {};
on('ai:job', ev => { const h = aiHandlers[ev.job]; if (h) h(ev); });
function aiProg(el, pct, msg) {
  if (!el) return;
  el.classList.remove('hidden');
  el.innerHTML = `${esc(msg || '')} <div class="ai-bar"><i style="width:${pct || 0}%"></i></div>`;
}
/* 检查组件；缺少时询问是否下载 */
async function aiReady(feature) {
  const miss = await API().AIMissing(feature);
  if (!miss || !miss.length) return true;
  const st = await API().GetAIStatus();
  const comps = st.components.filter(c => miss.includes(c.id));
  const size = comps.reduce((s, c) => s + c.size, 0);
  if (await ask(`此功能需要先下载离线 AI 组件：\n${comps.map(c => '· ' + c.name + '（' + fmtSize(c.size) + '）').join('\n')}\n共约 ${fmtSize(size)}，下载后完全离线使用。现在下载吗？`)) {
    await call('AIInstall', miss);
    toast('已开始下载，可在“设置与快捷键 → AI 模型”中查看进度');
    showView('settings');
  }
  return false;
}
async function aiRun(cmd, args, progEl, onPartial) {
  const job = 'j' + (++aiJobSeq);
  aiHandlers[job] = ev => {
    if (ev.event === 'progress') aiProg(progEl, ev.pct, ev.msg);
    if (ev.event === 'partial' && onPartial && ev.data) onPartial(ev.data);
  };
  aiProg(progEl, 1, '正在启动离线 AI 引擎…');
  try { return await API().AIRun(job, cmd, args); }
  catch (e) { toast(errMsg(e), true); throw e; }
  finally { delete aiHandlers[job]; if (progEl) progEl.classList.add('hidden'); }
}
document.addEventListener('click', e => {
  const b = e.target.closest('[data-copy]');
  if (b) { const t = $('#' + b.dataset.copy).value; if (t) call('CopyText', t).then(() => toast('已复制')); }
});

/* ---- 截图结果：存桌面 / 识字 / 翻译 / 改写 ---- */
const SA = { path: '', ocr: null };
async function openShotAI(autoOcr) {
  let s;
  try { s = await API().GetLastShot(); } catch { return; }
  SA.path = s.path; SA.ocr = null;
  $('#shot-ai').classList.remove('hidden');
  $('#sa-img').src = s.url; $('#sa-layer').innerHTML = ''; $('#sa-text').value = ''; $('#sa-res').value = ''; $('#sa-links').classList.add('hidden');
  if (autoOcr) shotOCR();
}
function renderTextLayer(r) {
  const img = $('#sa-img'), layer = $('#sa-layer');
  const sc = img.clientWidth / r.width;
  layer.innerHTML = '';
  for (const ln of r.lines) {
    const xs = ln.box.map(p => p[0]), ys = ln.box.map(p => p[1]);
    const x = Math.min(...xs) * sc, y = Math.min(...ys) * sc, w = (Math.max(...xs) - Math.min(...xs)) * sc, h = (Math.max(...ys) - Math.min(...ys)) * sc;
    const sp = document.createElement('span');
    sp.textContent = ln.text + '\n';
    sp.style.cssText = `left:${x}px;top:${y}px;font-size:${h * 0.9}px;height:${h}px`;
    layer.appendChild(sp);
    const nat = sp.getBoundingClientRect().width || 1;
    sp.style.transform = `scaleX(${w / nat})`;
  }
}
async function shotOCR() {
  if (!(await aiReady('ocr'))) return;
  const r = await aiRun('ocr', { path: SA.path }, $('#sa-prog'));
  SA.ocr = r;
  $('#sa-text').value = r.text;
  const links = (r.links || []).filter(l => l.url || l.text);
  $('#sa-links').innerHTML = links.length ? '链接：' + links.map(l => `<a data-url="${esc(linkURL(l))}" title="打开">${esc(l.text || l.url)}</a>`).join('') : '';
  $('#sa-links').classList.toggle('hidden', !links.length);
  if ($('#sa-img').complete) renderTextLayer(r); else $('#sa-img').onload = () => renderTextLayer(r);
  if (!r.text) toast('没有识别到文字');
}
async function shotText() {
  const sel = String(window.getSelection() || '').trim();
  if (sel) return sel;
  if (!$('#sa-text').value) await shotOCR();
  return $('#sa-text').value;
}
async function shotLLM(cmd, args) {
  const text = await shotText();
  if (!text) return;
  if (!(await aiReady(cmd === 'translate' ? 'translate' : 'rewrite'))) return;
  $('#sa-res').value = '';
  const r = await aiRun(cmd, Object.assign({ text }, args), $('#sa-prog'), d => { $('#sa-res').value = d.text || ''; });
  $('#sa-res').value = r.text;
}
$('#sa-desk').addEventListener('click', async () => { const p = await call('SaveShotToDesktop'); toast('已保存到桌面：' + baseName(p)); });
$('#sa-ocr').addEventListener('click', () => shotOCR().catch(() => {}));
$('#sa-tr-en').addEventListener('click', () => shotLLM('translate', { direction: 'en2zh' }).catch(() => {}));
$('#sa-tr-zh').addEventListener('click', () => shotLLM('translate', { direction: 'zh2en' }).catch(() => {}));
$('#sa-rw').addEventListener('click', () => shotLLM('rewrite', { preset: $('#sa-preset').value, instruction: $('#sa-instr').value }).catch(() => {}));
on('shot:done', async ev => {
  if (ev.action === 'ocr') { showView('shot'); openShotAI(true); }
  else if (ev.action === 'translate') {
    showView('shot'); await openShotAI(false);
    shotLLM('translate', { direction: 'auto' }).catch(() => {});
  } else if (ev.action === 'rewrite') {
    showView('shot'); await openShotAI(false);
    shotOCR().then(() => { $('#sa-preset').focus(); toast('选择改写方式（或填写自定义要求）后点“改写文字”'); }).catch(() => {});
  }
  else if (ev.action === 'copy' || ev.action === 'save' || ev.action === 'desktop') openShotAI(false);
  if (ev.action === 'desktop' && ev.path) toast('已保存到桌面：' + baseName(ev.path));
});

/* ---- 识字 / 转文档 ---- */
let ocrFile = '';
$('#ocr-pick').addEventListener('click', async () => { const p = await call('PickImage'); if (p) { ocrFile = p; $('#ocr-file').textContent = p; } });
$$('[data-ocr]').forEach(b => b.addEventListener('click', async () => {
  if (!ocrFile) { toast('请先选择图片', true); return; }
  const cmd = b.dataset.ocr;
  if (!(await aiReady(cmd === 'ocr' ? 'ocr' : 'doc'))) return;
  const out = $('#ocr-out');
  try {
    if (cmd === 'ocr') {
      const r = await aiRun('ocr', { path: ocrFile }, $('#ocr-prog'));
      out.innerHTML = `<div class="toolbar"><b class="grow">识别结果</b><button class="btn small" data-copy="ocr-text">复制全部</button></div><textarea class="ai-text" id="ocr-text"></textarea>`;
      $('#ocr-text').value = r.text;
    } else {
      const ext = cmd === 'image2docx' ? '.docx' : '.xlsx';
      const dst = ocrFile.replace(/\.[^.\\/]+$/, '') + ext;
      const r = await aiRun(cmd, { path: ocrFile, output: dst }, $('#ocr-prog'));
      out.innerHTML = `<span class="ok">✔</span> 已生成：${esc(r.output)} <button class="btn small" data-open="${esc(r.output)}">打开</button> <button class="btn small" data-folder="${esc(r.output)}">${FOLDER_LABEL}</button>`;
    }
    out.classList.remove('hidden');
  } catch { }
}));

/* ---- 去水印 ---- */
const IP = { file: '', drawing: false };
$('#ip-pick').addEventListener('click', async () => {
  const p = await call('PickImage'); if (!p) return;
  IP.file = p;
  const img = $('#ip-img');
  img.onload = () => { const c = $('#ip-canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight; c.getContext('2d').clearRect(0, 0, c.width, c.height); };
  img.src = await call('ReadImageDataURL', p);
  $('#ip-stage').classList.remove('hidden'); $('#ip-out').classList.add('hidden');
});
function ipDraw(e) {
  const c = $('#ip-canvas'), r = c.getBoundingClientRect(), k = c.width / r.width;
  const ctx = c.getContext('2d');
  ctx.fillStyle = 'rgba(255,40,40,1)';
  ctx.beginPath(); ctx.arc((e.clientX - r.left) * k, (e.clientY - r.top) * k, $('#ip-brush').value * k / 2, 0, Math.PI * 2); ctx.fill();
}
$('#ip-canvas').addEventListener('mousedown', e => { IP.drawing = true; ipDraw(e); });
$('#ip-canvas').addEventListener('mousemove', e => { if (IP.drawing) ipDraw(e); });
window.addEventListener('mouseup', () => { IP.drawing = false; });
$('#ip-clear').addEventListener('click', () => { const c = $('#ip-canvas'); c.getContext('2d').clearRect(0, 0, c.width, c.height); });
$('#ip-run').addEventListener('click', async () => {
  if (!IP.file) { toast('请先选择图片', true); return; }
  if (!(await aiReady('inpaint'))) return;
  const mask = await call('WriteTempPNG', $('#ip-canvas').toDataURL('image/png'));
  try {
    const r = await aiRun('inpaint', { path: IP.file, mask }, $('#ip-prog'));
    $('#ip-img').src = await call('ReadImageDataURL', r.output);
    $('#ip-clear').click();
    IP.file = r.output;
    const out = $('#ip-out');
    out.innerHTML = `<span class="ok">✔</span> 已保存：${esc(r.output)} <button class="btn small" data-open="${esc(r.output)}">打开</button> <button class="btn small" data-folder="${esc(r.output)}">${FOLDER_LABEL}</button> <span class="muted">（可继续涂抹残留处再次去除）</span>`;
    out.classList.remove('hidden');
  } catch { }
});

/* ---- 会议记录 ---- */
const MT = { file: '', res: null, minutes: '' };
$('#mt-pick').addEventListener('click', async () => { const p = await call('PickMedia'); if (p) { MT.file = p; $('#mt-file').textContent = p; } });
function fmtTs(s) { s = Math.floor(s); const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = s % 60, p = n => String(n).padStart(2, '0'); return (h ? p(h) + ':' : '') + p(m) + ':' + p(x); }
$('#mt-run').addEventListener('click', async () => {
  if (!MT.file) { toast('请先选择录音或录屏文件', true); return; }
  if (!(await aiReady('meeting'))) return;
  try {
    const r = await aiRun('transcribe', { path: MT.file, speakers: +$('#mt-spk').value }, $('#mt-prog'));
    MT.res = r; MT.minutes = '';
    $('#mt-trans').innerHTML = r.segments.map(s => `<div><span class="spk">说话人${s.speaker}</span><span class="ts">${fmtTs(s.start)}</span><div>${esc(s.text)}</div></div>`).join('');
    $('#mt-minutes').textContent = '（点“生成纪要”用本地大模型提炼摘要、要点和待办）';
    $('#mt-out').classList.remove('hidden');
    toast(`转写完成：${r.speakers} 位说话人`);
  } catch { }
});
$('#mt-sum').addEventListener('click', async () => {
  if (!MT.res) return;
  if (!(await aiReady('summary'))) return;
  try {
    const r = await aiRun('summarize', { segments: MT.res.segments }, $('#mt-prog'), d => { $('#mt-minutes').textContent = d.text || ''; });
    MT.minutes = r.markdown; $('#mt-minutes').textContent = r.markdown;
  } catch { }
});
async function mtExport(fmt) {
  if (!MT.res) return;
  const name = baseName(MT.file).replace(/\.[^.]+$/, '') + '_会议记录.' + fmt;
  const out = await call('SaveAs', '导出会议记录', name, fmt === 'md' ? '*.md' : '*.docx');
  if (!out) return;
  const r = await aiRun('export_minutes', { format: fmt, output: out, title: baseName(MT.file).replace(/\.[^.]+$/, '') + ' 会议记录', source: MT.file, duration: MT.res.duration, segments: MT.res.segments, minutes: MT.minutes });
  toast('已导出：' + baseName(r.output));
}
$('#mt-docx').addEventListener('click', () => mtExport('docx').catch(() => {}));
$('#mt-md').addEventListener('click', () => mtExport('md').catch(() => {}));

/* ---- 设置：AI 模型 ---- */
const aiDl = {};
async function loadAI() {
  let st; try { st = await API().GetAIStatus(); } catch (e) { return; }
  const names = { 'llm-8b': 'Qwen3-8B', 'llm-4b': 'Qwen3-4B', 'llm-1.7b': 'Qwen3-1.7B' };
  $('#ai-info').innerHTML = `本机内存 ${st.ramGB.toFixed(1)} GB，推荐大模型：${esc(names[st.recommend] || st.recommend)}。翻译 / 改写 / 纪要使用：
    <select class="input tiny" id="ai-llm" style="width:130px">${Object.keys(names).map(k => `<option value="${k}" ${k === st.llm ? 'selected' : ''}>${names[k]}</option>`).join('')}</select>
    <br>存放位置：${esc(st.root)}`;
  $('#ai-list').innerHTML = st.components.map(c => {
    const d = aiDl[c.id];
    const right = c.installed ? `<span class="ok">已安装 ${fmtSize(c.diskSize)}</span> <button class="btn small danger" data-ai-del="${c.id}">删除</button>`
      : (c.busy || d) ? `<div class="ai-bar"><i style="width:${d ? Math.floor(100 * d.done / Math.max(1, d.total)) : 0}%"></i></div><span class="muted">${d ? fmtSize(d.done) + ' / ' + fmtSize(d.total) + (d.speed ? '，' + fmtSize(d.speed) + '/s' : '') : '等待…'}</span> <button class="btn small" data-ai-cancel="${c.id}">取消</button>`
      : `<button class="btn small" data-ai-get="${c.id}">下载 ${fmtSize(c.size)}</button>`;
    return `<div class="ai-row"><div class="grow"><b>${esc(c.name)}</b><div class="muted">${esc(c.desc)}</div></div>${right}</div>`;
  }).join('');
}
on('ai:dl', p => {
  if (p.stage === 'done' || p.stage === 'error') { delete aiDl[p.component]; if (p.error) toast('下载失败：' + p.error, true); else toast('组件已就绪'); }
  else aiDl[p.component] = p;
  if (currentView === 'settings') { clearTimeout(loadAI.t); loadAI.t = setTimeout(loadAI, 300); }
});
document.addEventListener('click', async e => {
  const g = e.target.closest('[data-ai-get]'); if (g) { await call('AIInstall', [g.dataset.aiGet]); loadAI(); }
  const c = e.target.closest('[data-ai-cancel]'); if (c) { API().AICancelInstall(c.dataset.aiCancel); }
  const d = e.target.closest('[data-ai-del]'); if (d && await ask('删除该组件？以后使用时需要重新下载。')) { await call('AIRemove', d.dataset.aiDel); loadAI(); }
});
document.addEventListener('change', e => { if (e.target.id === 'ai-llm') call('SetAILLM', e.target.value).then(() => toast('已切换')); });

/* ============================================================ v0.2：首页 / 划词翻译 / AI 问答 */
function linkURL(l) {
  const t = String(l.url || l.text || '');
  if (l.kind === 'email' || (/^[^\s@]+@[^\s@]+$/.test(t) && !/^https?:/i.test(t))) return 'mailto:' + t;
  return /^[a-z]+:\/\//i.test(t) ? t : 'https://' + t;
}
function openURL(u) { try { RT().BrowserOpenURL(u); } catch (e) { toast(errMsg(e), true); } }
document.addEventListener('click', e => { const a = e.target.closest('[data-url]'); if (a) { e.preventDefault(); openURL(a.dataset.url); } });

/* 快捷键显示：macOS 用符号（⌘⇧A），Windows 用 Ctrl+Shift+A */
function hkShort(name) {
  if (!name) return '';
  if (!IS_MAC) return name;
  return name.replace(/⌘ Command/g, '⌘').replace(/⇧ Shift/g, '⇧').replace(/⌥ Option/g, '⌥').replace(/⌃ Control/g, '⌃')
    .replace(/\+/g, '').replace(/Space/, ' Space');
}
function hkFor(id) { return INFO && (INFO.hotkeys || []).find(h => h.id === id); }
function hkBadge(id) {
  const h = hkFor(id);
  if (!h) return '';
  return `<span class="hk-badge${h.ok ? '' : ' bad'}" title="${h.ok ? '全局快捷键' : '快捷键被其他程序占用'}">${esc(hkShort(h.keys))}</span>`;
}
function hkKbd(id) {
  const h = hkFor(id);
  if (!h) return '';
  return h.keys.split('+').map(k => `<kbd>${esc(k)}</kbd>`).join(' + ');
}

/* ---- 首页 ---- */
const ICONS = {
  shot: ['#0a84ff', '<path d="M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3"/><circle cx="12" cy="12" r="3"/>'],
  ocr: ['#34c759', '<path d="M4 7V5a1 1 0 0 1 1-1h2M17 4h2a1 1 0 0 1 1 1v2M20 17v2a1 1 0 0 1-1 1h-2M7 20H5a1 1 0 0 1-1-1v-2"/><path d="M8 9h8M12 9v7"/>'],
  show: ['#5e5ce6', '<circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/>'],
  clip: ['#ff9f0a', '<rect x="6" y="4" width="12" height="17" rx="2"/><path d="M9 4h6v3H9zM9 12h6M9 16h4"/>'],
  trans: ['#ff375f', '<path d="M4 5h8M8 3v2M6 5c0 4 2 7 6 8M10 5c-.5 3-2.5 6-6 8"/><path d="M13 21l4-9 4 9M14.5 18h5"/>'],
  chat: ['#af52de', '<path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"/><path d="M8.5 12h.01M12 12h.01M15.5 12h.01"/>'],
  record: ['#ff3b30', '<rect x="3" y="6" width="13" height="12" rx="2"/><path d="M16 10l5-3v10l-5-3z"/>'],
  convert: ['#007aff', '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 14h6M12 11l3 3-3 3"/>'],
  doc: ['#30b0c7', '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 10h18M9 10v10M15 10v10"/>'],
  inpaint: ['#a2845e', '<path d="M15 4l5 5-9 9H6v-5z"/><path d="M4 20h16"/>'],
  meeting: ['#64d2ff', '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>'],
};
const HOME_CARDS = [
  { id: 'shot', name: '截图保存', desc: '框选屏幕任意区域，一键复制、保存到桌面，或识字 / 翻译 / 改写', act: () => API().StartScreenshot() },
  { id: 'ocr', name: 'OCR 文字识别', desc: '截图后识别中英文和网址，文字可直接选中复制', pill: '本机离线', act: () => API().StartOCRScreenshot() },
  { id: 'show', name: '超级搜索', desc: '按文件名或文档内容搜索整台电脑，结果实时出现', extra: 'index', act: () => showView('search') },
  { id: 'clip', name: '超级复制', desc: '自动记录最近 100 条复制的文字和图片，随时找回', act: () => showView('clipboard') },
  { id: 'trans', name: '划词翻译', desc: '选中任意文字即可中英互译', pill: '本机离线', act: () => showView('seltr') },
  { id: 'chat', name: 'AI 问答', desc: '默认用本地大模型离线问答，也可接入豆包、DeepSeek 等', act: () => showView('chat') },
];
const MORE_CARDS = [
  { id: 'record', name: '录屏', desc: '录制全屏或区域，保存为 MP4', view: 'record' },
  { id: 'convert', name: '转 Word', desc: 'PDF、扫描件、Markdown 转 Word', view: 'convert' },
  { id: 'doc', name: '图片转 Word / Excel', desc: '保留排版，表格变成真实单元格', view: 'ocr' },
  { id: 'inpaint', name: '去水印', desc: '画笔涂抹，AI 自动修补', view: 'inpaint' },
  { id: 'meeting', name: '会议记录', desc: '录音转分角色逐字稿和纪要', view: 'meeting' },
];
let indexedCount = null;
function greeting() {
  const d = new Date(), h = d.getHours();
  const line = h < 5 ? '夜深了，早点休息' : h < 11 ? '早上好，今天也要元气满满' : h < 13 ? '中午好，记得休息一下' :
    h < 18 ? '下午好，来杯茶提提神' : '晚上好，辛苦了一天';
  const wk = '日一二三四五六'[d.getDay()];
  return `${line} · ${d.getMonth() + 1} 月 ${d.getDate()} 日 星期${wk}`;
}
function cardHtml(c, more) {
  const [color, path] = ICONS[c.id];
  let foot = '';
  if (!more) {
    foot = hkBadge(c.id);
    if (c.pill) foot += `<span class="pill">${c.pill}</span>`;
    if (c.extra === 'index') {
      const t = indexedCount == null ? '' : indexedCount >= 0 ? `已索引 ${indexedCount.toLocaleString()} 个文件` : '实时搜索，无需建索引';
      if (t) foot += `<span class="pill blue">${t}</span>`;
    }
  }
  return `<div class="home-card" data-card="${c.id}">
    <div class="hc-top"><div class="hc-icon" style="background:${color}"><svg viewBox="0 0 24 24">${path}</svg></div><div class="hc-name">${c.name}</div></div>
    <div class="hc-desc">${c.desc}</div>${foot ? `<div class="hc-foot">${foot}</div>` : ''}</div>`;
}
function renderHome() {
  $('#home-sub').textContent = greeting();
  $('#home-grid').innerHTML = HOME_CARDS.map(c => cardHtml(c, false)).join('');
  $('#home-more').innerHTML = MORE_CARDS.map(c => cardHtml(c, true)).join('');
  if (indexedCount == null && !renderHome.loading && API() && API().GetIndexedCount) {
    renderHome.loading = true;
    API().GetIndexedCount().then(n => { indexedCount = n; renderHome(); }).catch(() => { indexedCount = -2; });
  }
}
document.addEventListener('click', e => {
  const c = e.target.closest('[data-card]'); if (!c) return;
  const k = c.dataset.card;
  const hc = HOME_CARDS.find(x => x.id === k); if (hc) { hc.act(); return; }
  const mc = MORE_CARDS.find(x => x.id === k); if (mc) showView(mc.view);
});
setInterval(() => { if (currentView === 'home') $('#home-sub').textContent = greeting(); }, 60000);
function renderShotKbd() {
  const a = hkFor('shot'), o = hkFor('ocr');
  $('#shot-kbd').innerHTML = (a ? `随时按 ${hkKbd('shot')} 截图` : '') + (o ? `，${hkKbd('ocr')} 截图识字` : '');
}

/* ---- 划词翻译 ---- */
let seltrDir = 'auto';
const seltrHist = [];
function renderSeltrInfo() {
  if (!INFO) return;
  $('#seltr-on').checked = !!INFO.selTrans;
  $('#seltr-ax').innerHTML = INFO.axOk ? '<span class="ok">已允许</span>' : '<span class="err">未允许</span>';
  $('#seltr-ax-btn').classList.toggle('hidden', !!INFO.axOk);
  $('#seltr-hk').innerHTML = hkKbd('trans');
  if (!IS_MAC) $('#seltr-desc').textContent = '在任意程序中选中文字，按快捷键即可翻译，自动识别中文 ⇄ 英文。使用本机离线大模型，不联网';
}
$('#seltr-on').addEventListener('change', async e => {
  await call('SetSelTranslate', e.target.checked).catch(() => {});
  toast(e.target.checked ? '已开启：选中文字后会出现“译”按钮' : '已关闭“译”按钮（仍可用快捷键翻译）');
  setTimeout(loadInfo, 800);
});
$('#seltr-ax-btn').addEventListener('click', async () => {
  const ok = await call('RequestAccessibility').catch(() => false);
  if (!ok) toast('请在“系统设置 → 隐私与安全性 → 辅助功能”中打开“花菜桌面工具箱”，然后回到这里', false, 6000);
  setTimeout(loadInfo, 1500);
});
$$('#seltr-dir .seg-btn').forEach(b => b.addEventListener('click', () => {
  seltrDir = b.dataset.dir;
  $$('#seltr-dir .seg-btn').forEach(x => x.classList.toggle('active', x === b));
}));
async function seltrTranslate() {
  const text = $('#seltr-src').value.trim();
  if (!text) { toast('请输入要翻译的文字', true); return; }
  if (!(await aiReady('translate'))) return;
  $('#seltr-out').value = '';
  try {
    const r = await aiRun('translate', { text, direction: seltrDir }, $('#seltr-prog'), d => { $('#seltr-out').value = d.text || ''; });
    $('#seltr-out').value = r.text;
    addSeltrHist(text, r.text, r.direction);
  } catch { }
}
function addSeltrHist(src, out, dir) {
  seltrHist.unshift({ src, out, dir });
  seltrHist.length = Math.min(seltrHist.length, 10);
  $('#seltr-hist-card').classList.remove('hidden');
  $('#seltr-hist').innerHTML = seltrHist.map(h => `<div class="hist-row"><div class="src">${esc(h.src.slice(0, 200))}</div><div>${esc(h.out)}</div></div>`).join('');
}
$('#seltr-go').addEventListener('click', seltrTranslate);
$('#seltr-src').addEventListener('keydown', e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); seltrTranslate(); } });
on('seltr:text', ev => {
  showView('seltr');
  if (ev.error) { toast(ev.error, true); return; }
  $('#seltr-src').value = ev.text || '';
  seltrTranslate();
});
on('seltr:done', ev => addSeltrHist(ev.src, ev.text, ev.direction));

/* ---- AI 问答 ---- */
const CH = { id: '', conv: null, list: [], running: {}, cfg: null, streaming: '' };
function mdLite(t) {
  const parts = String(t || '').split(/```/);
  return parts.map((p, i) => {
    if (i % 2) { const nl = p.indexOf('\n'); return `<pre><code>${esc(nl >= 0 ? p.slice(nl + 1) : p)}</code></pre>`; }
    return esc(p).replace(/`([^`\n]+)`/g, '<code>$1</code>').replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>')
      .replace(/^#{1,6}\s*(.+)$/gm, '<b>$1</b>').replace(/\n/g, '<br>');
  }).join('');
}
async function chatLoadCfg() {
  try { CH.cfg = await API().ChatGetConfig(); } catch (e) { return; }
  const p = CH.cfg.providers.find(x => x.id === CH.cfg.provider) || CH.cfg.providers[0];
  const pr = CH.cfg.profiles[p.id] || {};
  $('#chat-model').textContent = p.local ? '本地模型（离线）' : `${p.name} · ${pr.model || ''}${pr.hasKey ? '' : '（未填写 API Key）'}`;
}
async function chatOpen() {
  chatLoadCfg();
  await chatLoadList();
  if (CH.id && !CH.list.find(x => x.id === CH.id) && !CH.running[CH.id]) CH.id = '';
  if (CH.id) await chatSelect(CH.id); else chatRender();
  setTimeout(() => $('#chat-text').focus(), 50);
}
async function chatLoadList() {
  try { CH.list = await API().ChatList() || []; } catch { CH.list = []; }
  $('#chat-list').innerHTML = CH.list.length ? CH.list.map(c => `<div class="chat-item${c.id === CH.id ? ' active' : ''}" data-chat="${esc(c.id)}">
    <span class="t">${esc(c.title)}</span><span class="d">${ago(c.updated)}</span><button class="x" data-chat-del="${esc(c.id)}" title="删除">✕</button></div>`).join('')
    : '<div class="chat-empty-list">还没有对话</div>';
}
async function chatSelect(id) {
  CH.id = id;
  try { CH.conv = await API().ChatLoad(id); } catch (e) { CH.conv = null; CH.id = ''; }
  CH.streaming = '';
  $$('.chat-item').forEach(x => x.classList.toggle('active', x.dataset.chat === CH.id));
  chatRender();
}
function chatRender() {
  const box = $('#chat-msgs');
  const msgs = (CH.conv && CH.conv.id === CH.id) ? CH.conv.messages : [];
  $('#chat-title').textContent = CH.conv && CH.conv.id === CH.id ? CH.conv.title : '新对话';
  if (!msgs.length && !CH.running[CH.id]) {
    box.innerHTML = `<div class="chat-welcome"><div class="big">💬</div><div>有什么可以帮你？</div>
      <div class="small-note">默认使用本机离线大模型；点右上角“模型与 API Key”可改用豆包、DeepSeek、通义千问等云端模型（需要你自己的 API Key）。</div></div>`;
  } else {
    box.innerHTML = msgs.map((m, i) => `<div class="msg ${m.role}"><div><div class="bubble${m.error ? ' err' : ''}">${m.role === 'user' ? esc(m.content) : mdLite(m.content)}</div>
      ${m.role === 'assistant' ? `<div class="meta"><span>${esc(m.model || '')}</span><a data-chat-copy="${i}">复制</a></div>` : ''}</div></div>`).join('') +
      (CH.running[CH.id] ? `<div class="msg assistant"><div><div class="bubble typing" id="chat-stream">${mdLite(CH.streaming)}</div></div></div>` : '');
  }
  box.scrollTop = box.scrollHeight;
  const run = !!CH.running[CH.id];
  $('#chat-send').classList.toggle('hidden', run);
  $('#chat-stop').classList.toggle('hidden', !run);
}
async function chatSend() {
  const t = $('#chat-text').value.trim();
  if (!t || CH.running[CH.id]) return;
  try {
    const id = await API().ChatSend(CH.id, t);
    $('#chat-text').value = '';
    CH.running[id] = true; CH.streaming = '';
    if (id !== CH.id) { CH.id = id; }
    CH.conv = await API().ChatLoad(id);
    chatRender();
    chatLoadList();
  } catch (e) { toast(errMsg(e), true); }
}
$('#chat-send').addEventListener('click', chatSend);
$('#chat-stop').addEventListener('click', () => { if (CH.id) API().ChatStop(CH.id); });
$('#chat-text').addEventListener('keydown', e => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); chatSend(); }
});
$('#chat-new').addEventListener('click', () => { CH.id = ''; CH.conv = null; CH.streaming = ''; $$('.chat-item').forEach(x => x.classList.remove('active')); chatRender(); $('#chat-text').focus(); });
on('chat:delta', ev => {
  if (ev.id !== CH.id) return;
  CH.streaming = ev.text || '';
  const el = $('#chat-stream');
  if (el) { el.innerHTML = mdLite(CH.streaming); const b = $('#chat-msgs'); b.scrollTop = b.scrollHeight; }
});
on('chat:done', async ev => {
  delete CH.running[ev.id];
  if (ev.error && ev.id === CH.id && currentView !== 'chat') toast(ev.error, true);
  if (ev.id === CH.id) { try { CH.conv = await API().ChatLoad(ev.id); } catch { } CH.streaming = ''; chatRender(); }
  if (currentView === 'chat') chatLoadList();
});
document.addEventListener('click', async e => {
  const del = e.target.closest('[data-chat-del]');
  if (del) {
    e.stopPropagation();
    if (!(await ask('删除这个对话？'))) return;
    await call('ChatDelete', del.dataset.chatDel).catch(() => {});
    if (del.dataset.chatDel === CH.id) { CH.id = ''; CH.conv = null; chatRender(); }
    chatLoadList(); return;
  }
  const it = e.target.closest('[data-chat]'); if (it) { chatSelect(it.dataset.chat); return; }
  const cp = e.target.closest('[data-chat-copy]');
  if (cp && CH.conv) { const m = CH.conv.messages[+cp.dataset.chatCopy]; if (m) call('CopyText', m.content).then(() => toast('已复制')); }
});

/* ---- 模型与 API Key ---- */
function cfgFill(pid) {
  const c = CH.cfg, p = c.providers.find(x => x.id === pid) || c.providers[0], pr = c.profiles[p.id] || {};
  $('#cfg-local-note').classList.toggle('hidden', !p.local);
  $('.cfg-cloud').classList.toggle('hidden', !!p.local);
  $('#cfg-key').value = '';
  $('#cfg-key').placeholder = pr.hasKey ? '已保存（不显示；留空则继续使用）' : '粘贴你的 API Key';
  $('#cfg-key-link').classList.toggle('hidden', !p.keyURL);
  $('#cfg-key-link').dataset.url = p.keyURL || '';
  $('#cfg-model').value = pr.model || p.model || '';
  $('#cfg-model').placeholder = p.modelHint || '';
  $('#cfg-url').value = pr.baseURL || p.baseURL || '';
  $('#cfg-url').placeholder = 'https://…/v1';
  $('#cfg-test').textContent = '';
}
async function cfgOpen() {
  await chatLoadCfg();
  if (!CH.cfg) return;
  $('#cfg-provider').innerHTML = CH.cfg.providers.map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join('');
  $('#cfg-provider').value = CH.cfg.provider;
  $('#cfg-system').value = CH.cfg.system || CH.cfg.defaultSystem;
  cfgFill(CH.cfg.provider);
  $('#cfg-modal').classList.remove('hidden');
}
function cfgReq() {
  return { provider: $('#cfg-provider').value, model: $('#cfg-model').value, baseURL: $('#cfg-url').value, system: $('#cfg-system').value, apiKey: $('#cfg-key').value };
}
$('#chat-cfg').addEventListener('click', cfgOpen);
$('#cfg-provider').addEventListener('change', e => cfgFill(e.target.value));
$('#cfg-cancel').addEventListener('click', () => $('#cfg-modal').classList.add('hidden'));
$('#cfg-modal').addEventListener('keydown', e => { if (e.key === 'Escape') $('#cfg-modal').classList.add('hidden'); });
$('#cfg-test-btn').addEventListener('click', async () => {
  const b = $('#cfg-test-btn'); b.disabled = true; b.textContent = '测试中…';
  $('#cfg-test').innerHTML = '正在连接…';
  try { const r = await API().ChatTest(cfgReq()); $('#cfg-test').innerHTML = `<span class="ok">✔ 连接成功</span>　${esc(r)}`; }
  catch (e) { $('#cfg-test').innerHTML = `<span class="err">✕ ${esc(errMsg(e))}</span>`; }
  b.disabled = false; b.textContent = '测试连接';
});
$('#cfg-save').addEventListener('click', async () => {
  try { await API().ChatSaveConfig(cfgReq()); } catch (e) { $('#cfg-test').innerHTML = `<span class="err">✕ ${esc(errMsg(e))}</span>`; return; }
  $('#cfg-modal').classList.add('hidden');
  toast('已保存');
  chatLoadCfg();
});
