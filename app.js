// The task list is published encrypted. The key is the part of the address after #, which browsers
// never send to the server. Ticks stay on this device until the list published by Aside has them too.
const app = document.getElementById('app');
const copy = document.getElementById('copy');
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

function note(text) {
  const out = el('div', { className: 'note' });
  for (const raw of text.split('\n').filter(Boolean)) {
    const p = el('p');
    if (/^□/.test(raw)) p.className = 'item';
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

function render() {
  if (!project) return;
  const { tasks } = project;
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const done = (t) => t.done || ticks.has(t.id);
  const waitsFor = (t) => t.after.map((id) => byId.get(id)).filter((x) => x && !done(x));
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
          onclick: () => { ticks.has(t.id) ? ticks.delete(t.id) : ticks.add(t.id); opened.delete(t.id); store.set('ticks', [...ticks]); render(); } }, el('i'))
      : null;
    return el('li', { className: kind }, el('div', { className: 'row' }, tick, title), text && opened.has(t.id) ? note(text) : null);
  };
  const list = (items, kind) => el('ul', {}, ...items.map((t) => row(t, kind)));
  const mine = (t) => !t.title.startsWith('Aside：');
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
