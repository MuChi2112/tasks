// The task list is published encrypted. The key is the part of the address after #, which browsers
// never send to the server. With sync.json published, the page shows what the home system sent to the
// `sync` branch (live.json) and sends ticks back through ticks.json; phone-sync.mjs is the other end.
// Without it, the list published by Aside is shown and ticks stay on this device.
const app = document.getElementById('app');
const copy = document.getElementById('copy');
const sheet = document.getElementById('sheet');
const store = {
  get: (k, fallback) => { try { return JSON.parse(localStorage.getItem(k)) ?? fallback; } catch { return fallback; } },
  set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } },
};
const ticks = new Set(store.get('ticks', []));
const opened = new Set();
let project = null;

const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  for (const [k, v] of Object.entries(props.attrs ?? {})) node.setAttribute(k, v);
  node.append(...children.filter((c) => c !== null && c !== undefined));
  return node;
};
const bytes = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const keyIn = (text) => /(?:#|^)([\w-]{43})$/.exec(text.trim())?.[1] ?? null;

async function decrypt(box, key) {
  const k = await crypto.subtle.importKey('raw', bytes(key), 'AES-GCM', false, ['decrypt']);
  const data = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes(box.iv) }, k, bytes(box.data));
  return box.v === 2 ? new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('gzip'))).json() : JSON.parse(new TextDecoder().decode(data));
}
const base64 = (buffer) => { let out = ''; for (const b of new Uint8Array(buffer)) out += String.fromCharCode(b); return btoa(out); };
async function encrypt(value, key) {
  const k = await crypto.subtle.importKey('raw', bytes(key), 'AES-GCM', false, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plain = await new Response(new Blob([JSON.stringify(value)]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
  const url = (b) => base64(b).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return JSON.stringify({ v: 2, iv: url(iv), data: url(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, k, plain)) });
}

// ---- Live sync with the home system ----

const API = 'https://api.github.com/repos/MuChi2112/tasks/contents/';
let bundle = null; // tasks.json: the 796 pictures, documents and forms
let live = null; // live.json: today, tomorrow and every project
let token = null; // from sync.json, kept in memory only
let beat = 0;
let trouble = '';
let view = store.get('view', 'today');
let queue = store.get('queue', []); // ticks the home system has not confirmed yet
let notices = store.get('notices', []); // ticks it refused
const nodeOf = (id) => id.replace(/^flowtree:/, '');
const activeKey = () => keyIn(location.hash) ?? store.get('key', null);

async function github(name, { method = 'GET', body, type = 'json' } = {}) {
  const res = await fetch(API + name + (body ? '' : '?ref=sync'), {
    method, cache: 'no-store', signal: AbortSignal.timeout(15000), ...(body ? { body: JSON.stringify({ branch: 'sync', ...body }) } : {}),
    headers: { authorization: `Bearer ${token}`, accept: `application/vnd.github.${type === 'raw' ? 'raw+json' : 'json'}` },
  });
  if (res.status === 404 && !body) return null;
  if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
  return res.json();
}

function takeLive(next) {
  live = next;
  const acked = new Set(live.acked);
  const mineNow = new Set(queue.map((e) => e.id));
  for (const r of live.refused ?? []) if (mineNow.has(r.id) && !notices.some((n) => n.id === r.id)) notices.push(r);
  queue = queue.filter((e) => !acked.has(e.id));
  // Ticks made on this phone before it could sync.
  const all = new Map(live.projects.flatMap((p) => p.tasks).map((t) => [t.id, t]));
  for (const id of ticks) if (all.has(id) && !all.get(id).done) addEvent({ kind: 'task', node: id, done: true, title: all.get(id).title });
  ticks.clear();
  store.set('ticks', []); store.set('queue', queue); store.set('notices', notices);
}
function addEvent(e) {
  queue.push({ id: crypto.randomUUID(), at: Math.max(Date.now(), (queue.at(-1)?.at ?? 0) + 1), ...e });
  store.set('queue', queue);
}

let sending = false;
async function send() {
  if (sending || !token || !queue.length) return;
  sending = true;
  try {
    for (let i = 0; ; i++) {
      const old = await github('ticks.json');
      let events = [];
      if (old) try { events = (await decrypt(JSON.parse(atob(old.content)), activeKey())).events ?? []; } catch { /* unreadable: start over */ }
      const have = new Set(events.map((e) => e.id));
      const fresh = queue.filter((e) => !have.has(e.id));
      if (!fresh.length) break;
      const acked = new Set(live?.acked ?? []);
      const content = btoa(await encrypt({ events: [...events.filter((e) => !acked.has(e.id)), ...fresh] }, activeKey()));
      try { await github('ticks.json', { method: 'PUT', body: { message: 'Ticks', content, ...(old ? { sha: old.sha } : {}) } }); break; }
      catch (e) { if (i >= 4 || ![409, 422].includes(e.status)) throw e; }
    }
    trouble = '';
  } catch { trouble = 'send'; }
  sending = false;
  paintStatus();
}
let soon;
const sendSoon = () => { clearTimeout(soon); soon = setTimeout(send, 700); };

async function pull() {
  if (!token) return false;
  try {
    const box = await github('live.json', { type: 'raw' });
    if (box) { takeLive(await decrypt(box, activeKey())); store.set('live', box); }
    beat = Math.max(live?.at ?? 0, (await github('beat.json', { type: 'raw' }))?.at ?? 0);
    trouble = '';
  } catch { trouble = 'load'; }
  return !!live;
}
const typing = () => app.contains(document.activeElement) && document.activeElement.tagName === 'INPUT';
async function refresh() {
  if (document.hidden || !token) return;
  const before = live?.at, waiting = queue.length;
  await pull();
  await send();
  if (live && (live.at !== before || queue.length !== waiting) && !typing() && !sheet.open) render(); else paintStatus();
}
setInterval(refresh, 30000);
addEventListener('online', refresh);

const clock = (at) => new Date(at).toLocaleString('zh-TW', { ...(Date.now() - at > 64800000 ? { month: 'numeric', day: 'numeric' } : {}), hour: '2-digit', minute: '2-digit', hour12: false });
function paintStatus() {
  const node = document.getElementById('status');
  if (!node || !live) return;
  const old = beat && Date.now() - beat > 2.5 * 3600000;
  node.dataset.kind = trouble || old ? 'warn' : queue.length ? 'wait' : 'ok';
  node.textContent = trouble ? `現在連不上，顯示 ${clock(live.at)} 的內容${queue.length ? `，${queue.length} 件等連上再送` : ''}`
    : old ? `家裡主機從 ${clock(beat)} 起沒有更新`
    : queue.length ? `${queue.length} 件送出中` : '已同步';
}

// What the chosen view shows, in the shape the rest of the page uses.
function shape() {
  const extra = new Map((bundle?.tasks ?? []).map((t) => [t.id, t]));
  const full = (t) => { const x = extra.get(t.id); return x ? { ...t, pics: x.pics, form: x.form, answers: x.answers, note: x.form ? x.note : t.note } : t; };
  const media = { docs: bundle?.docs, pics: bundle?.pics };
  const picked = live.projects.find((p) => p.id === view);
  if (picked) { project = { ...picked, ...media, tasks: picked.tasks.map(full) }; return; }
  const d = live.days[view === 'tomorrow' ? 1 : 0];
  const tasks = live.projects.flatMap((p) => p.tasks).map(full);
  const byId = new Map(tasks.map((t) => [t.id, t]));
  project = {
    title: view === 'tomorrow' ? '明天' : '今天', ...media, tasks,
    day: d.items.map((i) => {
      const late = i.late > 0 && !i.repeat && i.section !== 'flowtree' ? `拖了 ${i.late} 天` : null;
      return { after: [], note: '', ...(i.task ? byId.get(i.task) : {}), id: i.task ?? i.id, node: i.id, day: d.date, title: i.title, done: i.done,
        stage: [i.project, i.stage, late, i.start].filter(Boolean).join('・') || null, repeat: i.repeat, priority: i.priority, flow: !!i.project, later: view === 'tomorrow' };
    }),
  };
}
function nav() {
  const tab = (id, label) => el('button', { type: 'button', textContent: label, attrs: { 'aria-pressed': view === id }, onclick: () => { view = id; store.set('view', id); opened.clear(); render(); scrollTo(0, 0); } });
  const bar = el('nav', {}, tab('today', '今天'), tab('tomorrow', '明天'), ...live.projects.map((p) => tab(p.id, p.title.split(/[：（]/)[0])));
  return bar;
}

// ---- What the user fills in: numbers, choices, text and checklists (forms.json in the skill) ----

const answers = store.get('answers', {}); // { taskId: { label: value } }, newer than the published ones
const checks = store.get('checks', {}); // { taskId: [label] }
const painters = new Set();
const answer = (t, label) => answers[t.id]?.[label] ?? t.answers?.[label] ?? '';
const fieldsOf = (t) => (t.form ?? []).flatMap((s) => s.fields ?? []);
const checksOf = (t) => (t.form ?? []).flatMap((s) => s.checks ?? []);
const checked = (t, label) => done(t) && !checks[t.id] ? true : !!checks[t.id]?.includes(label);
const missing = (t) => fieldsOf(t).filter((f) => !f.opt && !answer(t, f.label)).length + checksOf(t).filter((c) => !checked(t, c)).length;
const number = (v) => /^\d*[.,]?\d+[.,]?$/.test(v.trim()) ? parseFloat(v.replace(',', '.')) : NaN;

// What the value means: { say, kind: 'ok' | 'warn' | 'stop' }. A stop keeps the task from being finished.
function verdict(t, f) {
  const v = answer(t, f.label);
  if (!v) return null;
  if (f.type === 'choice') {
    if (f.distinct && fieldsOf(t).some((x) => x !== f && x.distinct && answer(t, x.label) === v)) return { say: '重複了，再看一次', kind: 'stop' };
    const o = f.options.find((x) => x.v === v);
    return o?.say ? { say: o.say, kind: o.kind ?? 'ok' } : null;
  }
  if (f.type !== 'number') return null;
  const n = number(v);
  if (Number.isNaN(n)) return { say: '只填數字', kind: 'warn' };
  if (f.near && Math.abs(n - f.near) > f.near * 0.3) return { say: `照片估約 ${f.near}，再量一次`, kind: 'warn' };
  const hit = f.ranges?.find((x) => x.below === undefined || n < x.below);
  return hit?.say ? { say: hit.say, kind: hit.kind ?? 'ok' } : null;
}
const stopped = (t) => fieldsOf(t).some((f) => verdict(t, f)?.kind === 'stop');

function changed(t) {
  if (stopped(t) && ticks.delete(t.id)) { store.set('ticks', [...ticks]); render(); }
  for (const p of painters) p.el.isConnected ? p.paint() : painters.delete(p);
  paintCopy();
}
function setAnswer(t, label, value) {
  const mine = { ...answers[t.id], [label]: value };
  if (value === (t.answers?.[label] ?? '')) delete mine[label];
  Object.keys(mine).length ? answers[t.id] = mine : delete answers[t.id];
  store.set('answers', answers);
  changed(t);
}
function paintWith(node, paint) { painters.add({ el: node, paint }); paint(); return node; }

function field(t, f) {
  const say = el('small', { className: 'say', attrs: { 'aria-live': 'polite' } });
  const showSay = () => { const v = verdict(t, f); say.textContent = v?.say ?? ''; say.dataset.kind = v?.kind ?? ''; };
  const label = el('span', { className: 'label' }, f.label, f.hint ? el('small', { textContent: f.hint }) : null);
  if (f.type === 'choice') {
    const buttons = f.options.map((o) => el('button', { type: 'button', textContent: o.v, attrs: { role: 'radio' }, onclick: () => setAnswer(t, f.label, answer(t, f.label) === o.v ? '' : o.v) }));
    return paintWith(el('div', { className: 'field choice' }, label, el('div', { className: 'options', attrs: { role: 'radiogroup', 'aria-label': f.label } }, ...buttons), say), () => {
      buttons.forEach((b, i) => b.setAttribute('aria-checked', answer(t, f.label) === f.options[i].v));
      showSay();
    });
  }
  const input = el('input', { type: 'text', value: answer(t, f.label), autocomplete: 'off', attrs: { inputmode: f.type === 'number' ? 'decimal' : 'text', 'aria-label': f.label } });
  input.oninput = () => setAnswer(t, f.label, input.value.trim());
  return paintWith(el('label', { className: `field ${f.type}` }, label, el('span', { className: 'box' }, input, f.unit ? el('i', { textContent: f.unit }) : null), say), () => {
    if (document.activeElement !== input) input.value = answer(t, f.label);
    showSay();
  });
}
function checkbox(t, label, text) {
  const b = el('button', { type: 'button', className: 'check', attrs: { role: 'checkbox' } }, el('i'), el('span', { textContent: text }));
  b.onclick = () => {
    const now = new Set(checksOf(t).filter((c) => checked(t, c)));
    now.has(label) ? now.delete(label) : now.add(label);
    checks[t.id] = [...now];
    store.set('checks', checks);
    changed(t);
  };
  return paintWith(b, () => b.setAttribute('aria-checked', checked(t, label)));
}
// Answers from an earlier task, where a later one needs them.
function results(id) {
  const t = project.tasks.find((x) => x.id === id);
  return el('div', { className: 'results' }, ...fieldsOf(t).filter((f) => answer(t, f.label) || !f.opt).map((f) => {
    const v = verdict(t, f);
    return el('p', {}, `${f.label}：`, el('b', { textContent: answer(t, f.label) ? `${answer(t, f.label)} ${f.unit ?? ''}` : '還沒填' }), v ? `　${v.say}` : null);
  }));
}

function note(t, shown = []) {
  const out = el('div', { className: 'note' });
  const lines = (t.note ?? '').split('\n').filter((l) => !shown.some((d) => d.url === l.trim()));
  const add = (raw, head) => {
    if (!raw) return;
    const p = el('p');
    if (/^(□|\d+\.\s)/.test(raw)) p.className = 'item';
    else if (head || /^[^，。：]{2,14}：$/.test(raw)) p.className = 'head';
    let end = 0;
    const line = raw.replace(/^□\s*/, '・');
    for (const m of line.matchAll(/https?:\/\/[^\s，。；：）」]+/g)) {
      p.append(line.slice(end, m.index), el('a', { href: m[0], target: '_blank', rel: 'noreferrer', textContent: new URL(m[0]).hostname.replace(/^www\./, '') }));
      end = m.index + m[0].length;
    }
    p.append(line.slice(end));
    out.append(p);
  };
  for (let i = 0; i < lines.length; i++) {
    const part = t.form?.find((s) => s.at === lines[i]);
    add(lines[i], part && lines[i].endsWith('：'));
    if (!part) continue;
    // The lines below the heading, up to the next blank one, are the ones the form is about.
    while (lines[i + 1] === '') i++;
    let c = 0;
    for (; lines[i + 1]; i++) {
      const raw = lines[i + 1];
      if (part.checks && raw.startsWith('□')) out.append(checkbox(t, part.checks[c++], raw.replace(/^□\s*/, '')));
      else if (part.checks || part.keep) add(raw);
    }
    for (const id of part.show ?? []) out.append(results(id));
    if (part.fields) out.append(el('div', { className: 'fields' }, ...part.fields.map((f) => field(t, f))));
  }
  return out;
}

const pics = (t) => (t.pics ?? []).filter((n) => project.pics?.[n]).map((n) => el('img', { className: 'pic', src: project.pics[n], alt: '' }));

const done = (t) => {
  if (!live) return t.done || ticks.has(t.id);
  const last = queue.findLast((e) => nodeOf(e.node) === nodeOf(t.id));
  return last ? last.done : t.done;
};
const canUndo = (t) => live || !t.done;
const before = (t) => t.after.map((id) => project.tasks.find((x) => x.id === id)).filter(Boolean);
const waitsFor = (t) => before(t).filter((x) => !done(x));
const mine = (t) => !t.title.startsWith('Aside：');
function toggle(t) {
  if (!live && !ticks.has(t.id) && stopped(t)) return;
  if (live) {
    if (!done(t) && stopped(t)) return;
    addEvent({ kind: t.day ? 'day' : 'task', node: t.node ?? t.id, ...(t.day ? { date: t.day } : {}), done: !done(t), title: t.title });
    opened.delete(t.id);
    sendSoon();
    return render();
  }
  ticks.has(t.id) ? ticks.delete(t.id) : ticks.add(t.id);
  opened.delete(t.id);
  store.set('ticks', [...ticks]);
  render();
}

// ---- Long press: everything known about one task ----

// The Markdown Aside's project documents use. Builds nodes, never HTML from text.
function inline(text, doc) {
  const out = [];
  let end = 0;
  for (const m of text.matchAll(/!\[([^\]]*)\]\(([^)]+)\)|\[([^\]]+)\]\(([^)]+)\)|\*\*(.+?)\*\*|`([^`]+)`/g)) {
    out.push(text.slice(end, m.index));
    end = m.index + m[0].length;
    if (m[2]) { if (doc.images[m[2]]) out.push(el('img', { src: doc.images[m[2]], alt: m[1] })); }
    else if (m[4]) {
      const url = new URL(m[4], doc.url);
      out.push(url.protocol === 'https:' ? el('a', { href: url.href, target: '_blank', rel: 'noreferrer', textContent: m[3] }) : m[3]);
    } else if (m[5]) out.push(el('b', {}, ...inline(m[5], doc)));
    else out.push(el('code', { textContent: m[6] }));
  }
  out.push(text.slice(end));
  return out;
}
function markdown(doc) {
  const out = el('div', { className: 'doc' });
  const lines = doc.text.split(/\r?\n/);
  const cells = (l) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim() || /^#\s/.test(line)) continue;
    const head = /^#{2,}\s+(.*)/.exec(line);
    if (head) { out.append(el('h4', {}, ...inline(head[1], doc))); continue; }
    if (/^\|/.test(line)) {
      const table = el('table');
      const first = i;
      for (; /^\|/.test(lines[i] ?? ''); i++)
        if (i !== first + 1) table.append(el('tr', {}, ...cells(lines[i]).map((c) => el(i === first ? 'th' : 'td', {}, ...inline(c, doc)))));
      i--;
      out.append(el('div', { className: 'wide' }, table));
      continue;
    }
    const item = /^\s*(?:[-*]|(\d+)\.)\s+(?:\[[ x]\]\s+)?(.*)/.exec(line);
    if (item) { out.append(el('p', { className: 'item' }, item[1] ? `${item[1]}. ` : '・', ...inline(item[2], doc))); continue; }
    const text = line.replace(/^>\s?/, '');
    if (text && !/^\[!\w+\]$/.test(text)) out.append(el('p', {}, ...inline(text, doc)));
  }
  return out;
}

function details(t, fill = false) {
  const after = project.tasks.filter((x) => x.after.includes(t.id));
  const free = !waitsFor(t).length;
  const state = done(t) ? '做完了' : free ? (mine(t) ? '現在能做' : '等 Aside 做') : '還不能做';
  const links = (title, items) => items.length
    ? [el('h3', { textContent: title }), el('ul', {}, ...items.map((x) => el('li', {}, el('button', { type: 'button', className: 'link', onclick: () => details(x) },
        el('span', { textContent: x.title }), done(x) ? el('small', { textContent: '做完了' }) : null))))]
    : [];
  const docs = Object.values(project.docs ?? {}).filter((d) => (t.note ?? '').includes(d.url));
  const body = el('div', { className: 'body' },
    ...pics(t),
    t.note ? note(t, docs) : null,
    ...links('要先做', before(t)),
    ...links('做完之後', after),
    ...docs.flatMap((d) => [el('h3', { textContent: d.title }), markdown(d)]));
  const finish = canUndo(t) && !t.later && mine(t) && (free || done(t))
    ? el('button', { type: 'button', className: 'finish', onclick: () => { toggle(t); sheet.close(); } })
    : null;
  sheet.replaceChildren(...[
    el('div', { className: 'top' },
      el('div', {}, el('h2', { textContent: t.title }), el('small', { textContent: [t.stage, state].filter(Boolean).join('・') })),
      el('button', { type: 'button', className: 'close', attrs: { 'aria-label': '關閉' }, onclick: () => sheet.close() })),
    body,
    finish].filter(Boolean));
  if (finish) paintWith(finish, () => {
    const left = missing(t);
    finish.disabled = stopped(t);
    finish.textContent = done(t) ? '取消做完' : stopped(t) ? '還不能算做完' : left ? `做完了（${left} 項沒填）` : '做完了';
  });
  if (!sheet.open) { fromSheet = false; sheet.showModal(); }
  body.scrollTop = 0;
  if (fill) body.querySelector('.field, .check[aria-checked="false"]')?.scrollIntoView({ block: 'center' });
}
// The finger that opened the sheet is still down; only a press that starts outside closes it.
let fromSheet = false;
const outside = (e) => { const r = sheet.getBoundingClientRect(); return e.clientY < r.top || e.clientX < r.left || e.clientX > r.right; };
sheet.addEventListener('pointerdown', (e) => {
  fromSheet = outside(e);
  if (outside(e) || !e.target.closest('.top') || e.target.closest('button')) return;
  const y = e.clientY;
  sheet.setPointerCapture(e.pointerId);
  const move = (m) => { sheet.style.transform = `translateY(${Math.max(0, m.clientY - y)}px)`; };
  const up = (m) => {
    sheet.removeEventListener('pointermove', move);
    sheet.style.transform = '';
    if (m.type === 'pointerup' && m.clientY - y > 80) sheet.close();
  };
  sheet.addEventListener('pointermove', move);
  sheet.addEventListener('pointerup', up, { once: true });
  sheet.addEventListener('pointercancel', up, { once: true });
});
sheet.addEventListener('click', (e) => { if (fromSheet && outside(e)) sheet.close(); });

let held = false;
function holdable(row, t) {
  let timer, x, y;
  const stop = () => clearTimeout(timer);
  const show = () => { stop(); if (sheet.open) return; held = true; navigator.vibrate?.(10); details(t); };
  row.addEventListener('pointerdown', (e) => {
    if (e.button) return;
    held = false;
    [x, y] = [e.clientX, e.clientY];
    stop();
    timer = setTimeout(show, 450);
  });
  row.addEventListener('pointermove', (e) => { if (Math.hypot(e.clientX - x, e.clientY - y) > 10) stop(); });
  for (const type of ['pointerup', 'pointercancel', 'pointerleave']) row.addEventListener(type, stop);
  row.addEventListener('contextmenu', (e) => { e.preventDefault(); show(); });
  return row;
}
addEventListener('pointerdown', () => { held = false; }, true);
// Letting go after a long press must not also tick or unfold the task.
app.addEventListener('click', (e) => { if (held) { held = false; e.preventDefault(); e.stopPropagation(); } }, true);

function render() {
  if (live) shape();
  if (!project) return;
  const tasks = project.day ?? project.tasks;
  const at = app.querySelector('nav')?.scrollLeft ?? 0;
  const row = (t, kind) => {
    const text = t.note ?? '';
    const waiting = kind === 'wait' ? waitsFor(t).map((x) => x.title) : [];
    const title = el('button', { type: 'button', className: 'open' }, el('strong', { textContent: t.title }),
      waiting.length ? el('small', { textContent: `先做：${waiting.join('、')}` }) : kind === 'ready' && t.stage ? el('small', { textContent: t.stage }) : null);
    if (text) {
      title.setAttribute('aria-expanded', opened.has(t.id));
      title.onclick = () => { opened.has(t.id) ? opened.delete(t.id) : opened.add(t.id); render(); };
    }
    const tick = !t.later && (kind === 'ready' || (kind === 'done' && canUndo(t) && mine(t)))
      ? el('button', { type: 'button', className: 'tick', attrs: { role: 'checkbox', 'aria-checked': kind === 'done', 'aria-label': t.title },
          // Ticking a task that still wants numbers or answers opens it instead.
          onclick: () => !done(t) && (missing(t) || stopped(t)) ? details(t, true) : toggle(t) }, el('i'))
      : null;
    return el('li', { className: kind }, holdable(el('div', { className: 'row' }, tick, title), t), ...(text && opened.has(t.id) ? [el('div', { className: 'more' }, ...pics(t), note(t))] : []));
  };
  const list = (items, kind) => el('ul', {}, ...items.map((t) => row(t, kind)));
  const top = live ? [nav(), el('p', { id: 'status', attrs: { role: 'status' } }),
    ...notices.map((n) => el('button', { type: 'button', className: 'notice', textContent: `沒寫進去：${n.title}（${n.why}）`, onclick: () => { notices = notices.filter((x) => x !== n); store.set('notices', notices); render(); } }))] : [];
  const open = tasks.filter((t) => !done(t));
  const free = project.day ? open : open.filter((t) => !waitsFor(t).length);
  const ready = free.filter(mine);
  const aside = free.filter((t) => !mine(t));
  const later = project.day ? [] : open.filter((t) => waitsFor(t).length);
  const finished = tasks.filter(done);
  const wasOpen = app.querySelector('details')?.open;

  app.replaceChildren(...top,
    el('header', {}, el('h1', { textContent: project.title }), el('span', { className: 'count', textContent: `${finished.length}/${tasks.length}` })),
    el('div', { className: 'bar' }, el('i')),
    ...(project.day ? [['優先處理', ready.filter((t) => t.priority)],
      [view === 'tomorrow' ? '明天要做' : '今天一定要做', ready.filter((t) => !t.priority && !t.repeat && !t.flow)],
      ['每天的事', ready.filter((t) => !t.priority && t.repeat)],
      ['各專案現在能做的', ready.filter((t) => !t.priority && t.flow)]].flatMap(([name, items]) => items.length ? [el('h2', { textContent: name }), list(items, 'ready')] : [])
      : ready.length ? [el('h2', { textContent: '現在能做' }), list(ready, 'ready')] : []),
    ...(aside.length ? [el('h2', { textContent: '等 Aside 做' }), list(aside, 'wait')] : []),
    ...[...new Set(later.map((t) => t.stage))].flatMap((stage) => [
      el('h2', { textContent: stage ?? '之後' }), list(later.filter((t) => t.stage === stage), 'wait')]),
    ...(finished.length ? [el('details', { open: !!wasOpen }, el('summary', { textContent: `做完了 ${finished.length}` }), list(finished, 'done'))] : []),
  );
  app.querySelector('.bar i').style.width = `${tasks.length ? (finished.length / tasks.length) * 100 : 0}%`;
  const bar = app.querySelector('nav');
  if (bar) bar.scrollLeft = at;
  paintStatus();

  paintCopy();
}

function paintCopy() {
  if (!project) return;
  const fresh = project.tasks.filter((t) => !t.done && ticks.has(t.id));
  const filled = project.tasks.filter((t) => !fresh.includes(t) && answers[t.id]);
  copy.hidden = !fresh.length && !filled.length;
  copy.textContent = fresh.length ? `複製做完的 ${fresh.length} 件` : '複製填好的結果';
  copy.onclick = async () => {
    const lines = (t) => [`- ${t.title}`,
      ...fieldsOf(t).filter((f) => answer(t, f.label)).map((f) => `  ${f.label}：${answer(t, f.label)}${f.unit ? ` ${f.unit}` : ''}`),
      ...(checksOf(t).some((c) => !checked(t, c)) && fresh.includes(t) ? [`  沒打勾：${checksOf(t).filter((c) => !checked(t, c)).join('；')}`] : [])];
    const text = [
      ...(fresh.length ? [`同步 ${project.title}，做完了：`, ...fresh.flatMap(lines)] : [`同步 ${project.title}`]),
      ...(filled.length ? ['填了但還沒做完：', ...filled.flatMap(lines)] : []),
    ].join('\n');
    try { await navigator.clipboard.writeText(text); copy.textContent = '已複製'; } catch { prompt('', text); }
    setTimeout(paintCopy, 1500);
  };
}

function askKey(message) {
  project = null;
  if (sheet.open) sheet.close();
  copy.hidden = true;
  const input = el('input', { type: 'text', placeholder: '貼上你的連結', autocapitalize: 'off', autocomplete: 'off', spellcheck: false, attrs: { 'aria-label': '貼上你的連結' } });
  input.oninput = () => { const k = keyIn(input.value); if (k) { store.set('key', k); load(); } };
  app.replaceChildren(el('div', { className: 'key' }, message ? el('p', { className: 'msg', textContent: message }) : null, input));
}

// True when the home system's list is on screen: fresh, or the last one seen when offline.
async function goLive(key) {
  try {
    const res = await fetch('sync.json', { cache: 'no-cache' });
    if (res.ok) token = (await decrypt(await res.json(), key)).token;
  } catch { trouble = 'load'; }
  if (!token && !store.get('live', null)) return false;
  if (!live) try { takeLive(await decrypt(store.get('live', null), key)); } catch { /* nothing kept yet */ }
  if (live && !typing()) render();
  if (!token) { trouble = 'load'; paintStatus(); return !!live; }
  if (!(await pull())) return false;
  if (!typing()) render();
  send();
  return true;
}

async function load() {
  const key = keyIn(location.hash) ?? store.get('key', null);
  if (!key) return askKey();
  let box;
  try {
    const res = await fetch('tasks.json', { cache: 'no-cache' });
    if (!res.ok) throw new Error(res.status);
    box = await res.json();
  } catch {
    if (!project && !(await goLive(key))) app.replaceChildren(el('p', { className: 'msg', textContent: '現在連不上，等一下再開。' }));
    return;
  }
  try { project = bundle = await decrypt(box, key); } catch { return askKey('這條連結打不開清單。'); }
  store.set('key', key);
  if (await goLive(key)) return;
  // Ticks the published list already has, or whose task is gone, are no longer needed here.
  const live = new Set(project.tasks.filter((t) => !t.done).map((t) => t.id));
  for (const id of ticks) if (!live.has(id)) ticks.delete(id);
  store.set('ticks', [...ticks]);
  for (const t of project.tasks)
    for (const [k, v] of Object.entries(answers[t.id] ?? {})) if (v === t.answers?.[k]) delete answers[t.id][k];
  for (const id of Object.keys(answers)) if (!Object.keys(answers[id]).length || !project.tasks.some((t) => t.id === id)) delete answers[id];
  store.set('answers', answers);
  // Coming back to the app must not take away the box being typed in.
  if (!app.contains(document.activeElement) || document.activeElement.tagName !== 'INPUT') render();
}

// Keep the sheet above the keyboard.
visualViewport?.addEventListener('resize', () => {
  const gap = innerHeight - visualViewport.height;
  sheet.style.bottom = gap > 80 ? `${gap}px` : '';
  sheet.style.maxHeight = gap > 80 ? `${visualViewport.height - 12}px` : '';
});

addEventListener('hashchange', load);
document.addEventListener('visibilitychange', () => { if (!document.hidden) load(); });
load();
navigator.serviceWorker?.register('sw.js');
navigator.storage?.persist?.();
