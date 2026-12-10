import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';
import { SUPABASE_URL, SUPABASE_KEY } from './config.js';
import { cartoonize } from './cartoon.js';

const sb = createClient(SUPABASE_URL, SUPABASE_KEY);
const BUCKET = 'puzzles';
const MAX_SIDE = 1280;
const MISS_PENALTY_MS = 2000;
const $app = document.getElementById('app');

const imgUrl = (id) => `${SUPABASE_URL}/storage/v1/object/public/${BUCKET}/${id}.jpg`;
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (ms) => (ms / 1000).toFixed(1) + 's';
const $ = (id) => document.getElementById(id);

// Same nickname (case-insensitive) = same player: keep only their best time. Each "Anonymous" stays separate.
function bestPerPlayer(rows, n) {
  const seen = new Set();
  const out = [];
  for (const r of rows || []) {
    const key = (r.nickname || '').trim().toLowerCase();
    if (key !== 'anonymous') { if (seen.has(key)) continue; seen.add(key); }
    out.push(r);
    if (out.length >= n) break;
  }
  return out;
}

function getName() { try { return localStorage.getItem('stm_name') || ''; } catch { return ''; } }
function setName(n) { try { localStorage.setItem('stm_name', n); } catch { /* ignore */ } }

// Auto nickname so nobody has to type anything. Tap the chip to change it.
const ADJ = ['Kopi', 'Kaya', 'Chili', 'Laksa', 'Satay', 'Durian', 'Pandan', 'Milo', 'Teh', 'Prata', 'Rojak', 'Chendol'];
const ANI = ['Otter', 'Tiger', 'Hornbill', 'Pangolin', 'Macaque', 'Kingfisher', 'Lion', 'Gecko', 'Turtle', 'Peacock'];
const pick = (a) => a[Math.floor(Math.random() * a.length)];
let sessionName = '';
function playerName() {
  if (sessionName) return sessionName;
  let n = getName();
  if (!n) { n = `${pick(ADJ)} ${pick(ANI)} ${Math.floor(Math.random() * 90 + 10)}`; setName(n); }
  sessionName = n;
  return n;
}
function nameChip() { return `<button type="button" class="chip" id="chip">🙂 ${esc(playerName())} <span>✎</span></button>`; }
function bindChip() {
  const c = $('chip');
  if (!c) return;
  c.onclick = () => {
    const inp = document.createElement('input');
    inp.className = 'chip-input';
    inp.maxLength = 20;
    inp.value = playerName();
    c.replaceWith(inp);
    inp.focus();
    inp.select();
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      const v = inp.value.trim();
      if (v) { sessionName = v; setName(v); }
      inp.insertAdjacentHTML('afterend', nameChip());
      inp.remove();
      bindChip();
    };
    inp.onblur = finish;
    inp.onkeydown = (e) => { if (e.key === 'Enter') finish(); };
  };
}

// The photo picker opens straight from any "Hide" button (direct user tap, works on iOS/Android).
let pendingFile = null;
let autoStart = false; // set when the player picked a puzzle from inside the app: skip the Start screen
function pickerHtml(label, cls = 'btn primary big file') {
  return `<label class="${cls}">📸 ${label}<input type="file" accept="image/*" class="pick"></label>`;
}
function bindPicker() {
  document.querySelectorAll('.pick').forEach((i) => {
    i.onchange = (e) => {
      const f = e.target.files[0];
      if (!f) return;
      pendingFile = f;
      if (location.hash.startsWith('#/new')) route();
      else location.hash = '#/new';
    };
  });
}

function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.remove('show'), 2800);
}

const merlionImg = new Image();
merlionImg.src = 'merlion.svg';
const merlionReady = merlionImg.decode().catch(() => {});

// ---------- router ----------
let cleanup = null;
function route() {
  if (cleanup) { cleanup(); cleanup = null; }
  window.scrollTo(0, 0);
  const h = location.hash;
  const m = h.match(/^#\/p\/([0-9a-f-]{36})/i);
  if (m) return playView(m[1]);
  if (h.startsWith('#/new')) return newView();
  return homeView();
}
window.addEventListener('hashchange', route);
route();

// ---------- home ----------
async function homeView() {
  $app.innerHTML = `
    <header class="hero">
      <img src="merlion.svg" class="hero-logo" alt="">
      <h1>Spot the Merlion</h1>
      <p class="tag">Snap a photo. Hide a Merlion.<br>Who finds it fastest?</p>
      <div class="cta">
        <div class="hide-wrap">
          ${pickerHtml('Hide a Merlion', 'btn primary big file-inline')}
          <div class="qr-pop"><img id="hideqr" alt=""><span>Scan to hide one<br>with your phone</span></div>
        </div>
        <button class="btn big" id="random">🎲 Find one now</button>
      </div>
      ${nameChip()}
    </header>
    <section>
      <h2>Fresh puzzles</h2>
      <div class="grid" id="grid"><p class="muted">Loading…</p></div>
    </section>
    <section>
      <h2>🏆 Fastest spotters</h2>
      <ol class="board" id="board"><li class="muted">Loading…</li></ol>
    </section>`;
  bindPicker();
  bindChip();
  qrDataUrl(location.origin + location.pathname + '#/new', 360).then((u) => { const q = $('hideqr'); if (q && u) q.src = u; });

  const [pz, top] = await Promise.all([
    sb.from('puzzles').select('id,creator,difficulty,created_at,finds(count)').eq('ready', true).order('created_at', { ascending: false }).limit(24),
    sb.from('finds').select('nickname,time_ms,puzzle_id').order('time_ms').limit(300),
  ]);
  const grid = $('grid');
  if (!grid) return;
  const puzzles = pz.data || [];
  if (pz.error) grid.innerHTML = `<p class="muted">Couldn't load puzzles right now.</p>`;
  else if (!puzzles.length) grid.innerHTML = `<p class="muted">No puzzles yet — be the first to hide one!</p>`;
  else grid.innerHTML = puzzles.map((p) => `
      <a class="card" href="#/p/${p.id}">
        <img loading="lazy" src="${imgUrl(p.id)}" alt="Puzzle by ${esc(p.creator)}">
        <span><b>${esc(p.creator)}</b> · found ${p.finds?.[0]?.count ?? 0}×</span>
      </a>`).join('');

  $('random').onclick = () => {
    if (!puzzles.length) { location.hash = '#/new'; return; }
    autoStart = true;
    location.hash = '#/p/' + puzzles[Math.floor(Math.random() * puzzles.length)].id;
  };
  grid.onclick = (e) => { if (e.target.closest('.card')) autoStart = true; };
  const rows = bestPerPlayer(top.data, 10);
  $('board').innerHTML = rows.length
    ? rows.map((f) => `<li><a href="#/p/${f.puzzle_id}">${esc(f.nickname)}</a><b>${fmt(f.time_ms)}</b></li>`).join('')
    : `<li class="muted">Nobody yet — go set the record.</li>`;
}

// ---------- hide (create) ----------
function newView() {
  const file = pendingFile;
  pendingFile = null;
  let current = null; // { canvas, id }
  $app.innerHTML = `<a class="back" href="#/">← Home</a><div id="stage"></div>`;
  const stage = $('stage');

  if (!file) {
    stage.innerHTML = `<h1>Hide a Merlion</h1>${pickerHtml('Choose a photo')}`;
    bindPicker();
    return;
  }

  let photo = null;
  stage.innerHTML = `<p class="working">Hiding the Merlion…</p>`;
  loadImage(file).then((im) => { photo = im; hide(); }).catch((err) => {
    stage.innerHTML = `<p class="err">${esc(err.message)}</p>${pickerHtml('Choose another photo')}`;
    bindPicker();
  });

  async function hide() {
    stage.innerHTML = `<p class="working">Hiding the Merlion…</p>`;
    const { w, h } = fitSize(photo.naturalWidth || photo.width, photo.naturalHeight || photo.height);
    const { data: p, error } = await sb.rpc('create_puzzle', { p_creator: playerName(), p_aspect: w / h, p_difficulty: 'normal' });
    if (error || !p) { stage.innerHTML = `<p class="err">Something went wrong — try again.</p>${pickerHtml('Choose a photo')}`; bindPicker(); return; }
    await merlionReady;
    await new Promise((r) => setTimeout(r, 30)); // let the "working" text paint
    const canvas = compose(photo, w, h, p);
    current = { canvas, id: p.id };

    stage.innerHTML = `
      <h2 class="center">The Merlion is hiding in here somewhere 👀</h2>
      <div class="pic-wrap" id="prev"></div>
      <div class="row">
        <button class="btn" id="again">🔀 Move it</button>
        <button class="btn primary big" id="publish">🚀 Publish</button>
      </div>`;
    $('prev').appendChild(canvas);
    $('again').onclick = hide;
    $('publish').onclick = publish;
  }

  async function publish() {
    const btn = $('publish');
    btn.disabled = true;
    btn.textContent = 'Publishing…';
    const { canvas, id } = current;
    const blob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', 0.85));
    const up = await sb.storage.from(BUCKET).upload(`${id}.jpg`, blob, { contentType: 'image/jpeg', upsert: false });
    const rd = up.error ? null : await sb.rpc('mark_ready', { p_id: id });
    if (up.error || rd.error || !rd.data) { btn.disabled = false; btn.textContent = '🚀 Publish'; toast('Upload failed — tap Publish again'); return; }

    const link = `${location.origin}${location.pathname}#/p/${id}`;
    stage.innerHTML = `
      <div class="share">
        <h2>Hidden! Now challenge your friends 🎉</h2>
        <img id="qr" alt="QR code" class="qr">
        <div class="row">
          <button class="btn primary big" id="native">📤 Share</button>
          ${pickerHtml('Hide another', 'btn file-inline')}
          <a class="btn" href="#/">🏠 Home</a>
        </div>
      </div>`;
    bindPicker();
    $('native').onclick = async () => {
      if (navigator.share) { navigator.share({ title: 'Spot the Merlion', text: 'Can you spot my hidden Merlion? 🦁', url: link }).catch(() => {}); return; }
      try { await navigator.clipboard.writeText(link); toast('Link copied!'); } catch { toast(link); }
    };
    qrDataUrl(link, 240).then((u) => { const q = $('qr'); if (!q) return; if (u) q.src = u; else q.remove(); });
  }
}

async function qrDataUrl(text, width) {
  try {
    const QR = (await import('https://cdn.jsdelivr.net/npm/qrcode@1.5.4/+esm')).default;
    return await QR.toDataURL(text, { margin: 1, width });
  } catch { return null; }
}

function loadImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const im = new Image();
    im.onload = () => resolve(im);
    im.onerror = () => reject(new Error("Couldn't read that image — try a JPG or PNG."));
    im.src = url;
  });
}

function fitSize(w, h) {
  const s = Math.min(1, MAX_SIDE / Math.max(w, h));
  return { w: Math.round(w * s), h: Math.round(h * s) };
}

function compose(photo, w, h, p) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(photo, 0, 0, w, h);

  const mw = p.size * w, mh = mw * 1.2;
  const cx = p.x * w, cy = p.y * h;

  // Sample the surrounding colour so the Merlion blends into the scene.
  const sx = Math.max(0, Math.round(cx - mw)), sy = Math.max(0, Math.round(cy - mh));
  const sw = Math.max(1, Math.min(w - sx, Math.round(mw * 2))), sh = Math.max(1, Math.min(h - sy, Math.round(mh * 2)));
  const px = ctx.getImageData(sx, sy, sw, sh).data;
  let r = 0, g = 0, b = 0, k = 0;
  for (let i = 0; i < px.length; i += 16) { r += px[i]; g += px[i + 1]; b += px[i + 2]; k++; }
  r = Math.round(r / k); g = Math.round(g / k); b = Math.round(b / k);

  const m = document.createElement('canvas');
  m.width = Math.max(1, Math.ceil(mw)); m.height = Math.max(1, Math.ceil(mh));
  const mc = m.getContext('2d');
  mc.drawImage(merlionImg, 0, 0, m.width, m.height);
  mc.globalCompositeOperation = 'source-atop';
  mc.fillStyle = `rgba(${r},${g},${b},${p.tint})`;
  mc.fillRect(0, 0, m.width, m.height);

  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate((p.rotation * Math.PI) / 180);
  if (p.flip) ctx.scale(-1, 1);
  ctx.drawImage(m, -mw / 2, -mh / 2, mw, mh);
  ctx.restore();

  // Cartoonize AFTER compositing so the Merlion shares the scene's style.
  cartoonize(ctx, w, h);
  return c;
}

function ringAt(x, y, size, cls = '') {
  const ring = document.createElement('div');
  ring.className = 'ring ' + cls;
  ring.style.left = x * 100 + '%';
  ring.style.top = y * 100 + '%';
  ring.style.width = size * 160 + '%';
  return ring;
}

// ---------- play (find) ----------
async function randomPuzzle(excludeId) {
  const { data } = await sb.from('puzzles').select('id').eq('ready', true).order('created_at', { ascending: false }).limit(60);
  const ids = (data || []).map((p) => p.id).filter((x) => x !== excludeId);
  if (!ids.length) { location.hash = '#/'; return; }
  autoStart = true;
  location.hash = '#/p/' + ids[Math.floor(Math.random() * ids.length)];
}

async function playView(id) {
  const auto = autoStart;
  autoStart = false;
  $app.innerHTML = `
    <a class="back" href="#/">← Home</a>
    <div class="hud"><span id="timer">0.0s</span><span id="miss"></span></div>
    <div class="pic-wrap play" id="wrap">
      <img id="pic" alt="Find the Merlion" class="veiled">
      <div class="start" id="start">
        <h2>Find the Merlion!</h2>
        <p id="by" class="muted"></p>
        <p>Tap it as fast as you can. Wrong taps cost +2s.</p>
        <button class="btn primary big" id="go" disabled>Loading…</button>
      </div>
    </div>
    <div id="after"></div>
    <section>
      <h2>Leaderboard</h2>
      <ol class="board" id="board"><li class="muted">Loading…</li></ol>
    </section>`;

  let running = false, busy = false, misses = 0, t0 = 0, raf = 0, myName = '', myTime = -1;
  const channel = sb.channel('finds-' + id)
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'finds', filter: `puzzle_id=eq.${id}` }, (payload) => {
      const f = payload.new;
      if (!(f.nickname === myName && f.time_ms === myTime)) toast(`⚡ ${f.nickname} just spotted it in ${fmt(f.time_ms)}`);
      loadBoard();
    })
    .subscribe();
  cleanup = () => { cancelAnimationFrame(raf); sb.removeChannel(channel); };

  async function loadBoard() {
    const { data: all } = await sb.from('finds').select('nickname,time_ms,misses').eq('puzzle_id', id).order('time_ms').limit(300);
    const data = bestPerPlayer(all, 10);
    const el = $('board');
    if (!el) return;
    el.innerHTML = data?.length
      ? data.map((f) => `<li><span>${esc(f.nickname)}</span><b>${fmt(f.time_ms)}</b></li>`).join('')
      : `<li class="muted">No one has found it yet.</li>`;
  }

  const { data: p } = await sb.from('puzzles').select('id,creator,difficulty').eq('id', id).maybeSingle();
  if (!$('start')) return;
  if (!p) {
    $('wrap').innerHTML = `<p class="err">This puzzle doesn't exist (yet).</p>`;
    return;
  }
  $('by').textContent = `Hidden by ${p.creator}`;
  if (!auto) { $('go').insertAdjacentHTML('afterend', nameChip()); bindChip(); }
  loadBoard();

  const pic = $('pic');
  pic.src = imgUrl(id);
  try { await pic.decode(); } catch { /* still try */ }
  const go = $('go');
  go.disabled = false;
  go.textContent = '▶ Start';

  const tick = () => {
    const el = $('timer');
    if (!running || !el) return;
    el.textContent = fmt(performance.now() - t0 + misses * MISS_PENALTY_MS);
    raf = requestAnimationFrame(tick);
  };

  go.onclick = () => {
    myName = playerName();
    $('start').remove();
    pic.classList.remove('veiled');
    t0 = performance.now();
    running = true;
    tick();
  };
  if (auto) go.onclick();

  pic.addEventListener('click', async (e) => {
    if (!running || busy) return;
    const rect = pic.getBoundingClientRect();
    const gx = (e.clientX - rect.left) / rect.width;
    const gy = (e.clientY - rect.top) / rect.height;
    const timeMs = Math.round(performance.now() - t0 + misses * MISS_PENALTY_MS);
    busy = true;
    myTime = Math.max(timeMs, 300);
    const { data, error } = await sb.rpc('guess', { p_puzzle: id, p_x: gx, p_y: gy, p_nickname: myName, p_time_ms: timeMs, p_misses: misses });
    busy = false;
    if (error) { toast('Network hiccup — tap again'); return; }
    const wrap = $('wrap');
    if (!data.found) {
      misses++;
      $('miss').textContent = `❌ ${misses} · +${misses * 2}s`;
      const x = document.createElement('div');
      x.className = 'miss-mark';
      x.style.left = gx * 100 + '%';
      x.style.top = gy * 100 + '%';
      x.textContent = '✕';
      wrap.appendChild(x);
      setTimeout(() => x.remove(), 700);
      return;
    }
    running = false;
    cancelAnimationFrame(raf);
    $('timer').textContent = fmt(timeMs);
    wrap.appendChild(ringAt(data.x, data.y, data.size, 'found'));
    $('after').innerHTML = `
      <div class="result">
        <h2>🎉 Found it in ${fmt(timeMs)}!</h2>
        <p>You're <b>#${data.rank}</b> of ${data.total} spotter${data.total > 1 ? 's' : ''}${misses ? ` · ${misses} miss${misses > 1 ? 'es' : ''}` : ''}.</p>
        <div class="row">
          ${pickerHtml('Hide your own', 'btn primary file-inline')}
          <button class="btn" id="challenge">🔗 Challenge a friend</button>
          <button class="btn" id="next">🎲 Next one</button>
        </div>
      </div>`;
    bindPicker();
    $('next').onclick = () => randomPuzzle(id);
    $('challenge').onclick = async () => {
      const link = location.href;
      const text = `I spotted the Merlion in ${fmt(timeMs)} — can you beat me? 🦁`;
      if (navigator.share) navigator.share({ title: 'Spot the Merlion', text, url: link }).catch(() => {});
      else { try { await navigator.clipboard.writeText(`${text} ${link}`); toast('Challenge copied!'); } catch { toast(link); } }
    };
    $('after').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  });
}
