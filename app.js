// The task list is published encrypted. The key is the part of the address after #, which browsers
// never send to the server. Ticks stay on this device until the list published by Aside has them too.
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
  return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes(box.iv) }, k, bytes(box.data))));
}

function note(text, shown = []) {
  const out = el('div', { className: 'note' });
  for (const raw of text.split('\n').filter((l) => l && !shown.some((d) => d.url === l.trim()))) {
    const p = el('p');
    if (/^(□|\d+\.\s)/.test(raw)) p.className = 'item';
    else if (/^[^，。：]{2,14}：$/.test(raw)) p.className = 'head';
    let end = 0;
    const line = raw.replace(/^□\s*/, '・');
    for (const m of line.matchAll(/https?:\/\/[^\s，。；：）」]+/g)) {
      p.append(line.slice(end, m.index), el('a', { href: m[0], target: '_blank', rel: 'noreferrer', textContent: new URL(m[0]).hostname.replace(/^www\./, '') }));
      end = m.index + m[0].length;
    }
    p.append(line.slice(end));
    out.append(p);
  }
  return out;
}

const pics = (t) => (t.pics ?? []).filter((n) => project.pics?.[n]).map((n) => el('img', { className: 'pic', src: project.pics[n], alt: '' }));

const done = (t) => t.done || ticks.has(t.id);
const before = (t) => t.after.map((id) => project.tasks.find((x) => x.id === id)).filter(Boolean);
const waitsFor = (t) => before(t).filter((x) => !done(x));
const mine = (t) => !t.title.startsWith('Aside：');
function toggle(t) {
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

function details(t) {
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
    t.note ? note(t.note, docs) : null,
    ...links('要先做', before(t)),
    ...links('做完之後', after),
    ...docs.flatMap((d) => [el('h3', { textContent: d.title }), markdown(d)]));
  sheet.replaceChildren(...[
    el('div', { className: 'top' },
      el('div', {}, el('h2', { textContent: t.title }), el('small', { textContent: [t.stage, state].filter(Boolean).join('・') })),
      el('button', { type: 'button', className: 'close', attrs: { 'aria-label': '關閉' }, onclick: () => sheet.close() })),
    body,
    !t.done && mine(t) && (free || done(t))
      ? el('button', { type: 'button', className: 'finish', textContent: done(t) ? '取消做完' : '做完了', onclick: () => { toggle(t); sheet.close(); } })
      : null].filter(Boolean));
  if (!sheet.open) { fromSheet = false; sheet.showModal(); }
  body.scrollTop = 0;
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
// Letting go after a long press must not also tick or unfold the task.
app.addEventListener('click', (e) => { if (held) { held = false; e.preventDefault(); e.stopPropagation(); } }, true);

function render() {
  if (!project) return;
  const { tasks } = project;
  const row = (t, kind) => {
    const text = t.note ?? '';
    const waiting = kind === 'wait' ? waitsFor(t).map((x) => x.title) : [];
    const title = el('button', { type: 'button', className: 'open' }, el('strong', { textContent: t.title }),
      waiting.length ? el('small', { textContent: `先做：${waiting.join('、')}` }) : kind === 'ready' && t.stage ? el('small', { textContent: t.stage }) : null);
    if (text) {
      title.setAttribute('aria-expanded', opened.has(t.id));
      title.onclick = () => { opened.has(t.id) ? opened.delete(t.id) : opened.add(t.id); render(); };
    }
    const tick = kind === 'ready' || (kind === 'done' && !t.done)
      ? el('button', { type: 'button', className: 'tick', attrs: { role: 'checkbox', 'aria-checked': kind === 'done', 'aria-label': t.title },
          onclick: () => toggle(t) }, el('i'))
      : null;
    return el('li', { className: kind }, holdable(el('div', { className: 'row' }, tick, title), t), ...(text && opened.has(t.id) ? [el('div', { className: 'more' }, ...pics(t), note(text))] : []));
  };
  const list = (items, kind) => el('ul', {}, ...items.map((t) => row(t, kind)));
  const open = tasks.filter((t) => !done(t));
  const free = open.filter((t) => !waitsFor(t).length);
  const ready = free.filter(mine);
  const aside = free.filter((t) => !mine(t));
  const later = open.filter((t) => waitsFor(t).length);
  const finished = tasks.filter(done);
  const wasOpen = app.querySelector('details')?.open;

  app.replaceChildren(
    el('header', {}, el('h1', { textContent: project.title }), el('span', { className: 'count', textContent: `${finished.length}/${tasks.length}` })),
    el('div', { className: 'bar' }, el('i')),
    ...(ready.length ? [el('h2', { textContent: '現在能做' }), list(ready, 'ready')] : []),
    ...(aside.length ? [el('h2', { textContent: '等 Aside 做' }), list(aside, 'wait')] : []),
    ...[...new Set(later.map((t) => t.stage))].flatMap((stage) => [
      el('h2', { textContent: stage ?? '之後' }), list(later.filter((t) => t.stage === stage), 'wait')]),
    ...(finished.length ? [el('details', { open: !!wasOpen }, el('summary', { textContent: `做完了 ${finished.length}` }), list(finished, 'done'))] : []),
  );
  app.querySelector('.bar i').style.width = `${(finished.length / tasks.length) * 100}%`;

  const fresh = tasks.filter((t) => !t.done && ticks.has(t.id));
  copy.hidden = !fresh.length;
  copy.textContent = `複製做完的 ${fresh.length} 件`;
  copy.onclick = async () => {
    const text = `同步 ${project.title}，做完了：\n${fresh.map((t) => `- ${t.title}`).join('\n')}`;
    try { await navigator.clipboard.writeText(text); copy.textContent = '已複製'; } catch { prompt('', text); }
    setTimeout(render, 1500);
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

async function load() {
  const key = keyIn(location.hash) ?? store.get('key', null);
  if (!key) return askKey();
  let box;
  try {
    const res = await fetch('tasks.json', { cache: 'no-cache' });
    if (!res.ok) throw new Error(res.status);
    box = await res.json();
  } catch {
    if (!project) app.replaceChildren(el('p', { className: 'msg', textContent: '現在連不上，等一下再開。' }));
    return;
  }
  try { project = await decrypt(box, key); } catch { return askKey('這條連結打不開清單。'); }
  store.set('key', key);
  // Ticks the published list already has, or whose task is gone, are no longer needed here.
  const live = new Set(project.tasks.filter((t) => !t.done).map((t) => t.id));
  for (const id of ticks) if (!live.has(id)) ticks.delete(id);
  store.set('ticks', [...ticks]);
  render();
}

addEventListener('hashchange', load);
document.addEventListener('visibilitychange', () => { if (!document.hidden) load(); });
load();
navigator.serviceWorker?.register('sw.js');
navigator.storage?.persist?.();
