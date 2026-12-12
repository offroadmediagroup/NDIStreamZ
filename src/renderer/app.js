'use strict';

const $ = (sel, root = document) => root.querySelector(sel);
const feedsEl = $('#feeds');
const tpl = $('#feed-tpl');
const cards = new Map(); // id -> { el, snap }

const STATE_LABEL = { stopped: 'Stopped', starting: 'Starting…', live: 'Live', error: 'Error' };

function setNdiStatus(st) {
  const pill = $('#ndi-status');
  pill.classList.toggle('ok', st.ok);
  pill.classList.toggle('bad', !st.ok);
  pill.textContent = st.ok ? `NDI ready${st.version ? ' · ' + st.version.replace(/^NDI SDK\s*/i, '') : ''}` : 'NDI runtime missing';
  pill.title = st.ok ? st.path : st.error;
  $('#ndi-missing').classList.toggle('hidden', st.ok);
}

function sourceText(x) {
  if (!x || x.state === 'none') return 'waiting for a video';
  if (x.state === 'stream') return `video stream ${x.srcWidth}×${x.srcHeight}`;
  return 'page crop (this site blocks reading its video)';
}

function render(snap) {
  let card = cards.get(snap.id);
  if (!card) {
    const el = tpl.content.firstElementChild.cloneNode(true);
    card = { el, snap };
    cards.set(snap.id, card);
    feedsEl.appendChild(el);
    wire(card);
  }
  card.snap = snap;
  const { el } = card;
  el.dataset.state = snap.state;

  // Don't overwrite a field the user is typing in.
  const setVal = (node, v) => { if (document.activeElement !== node) node.value = v; };
  setVal($('.name', el), snap.name);
  setVal($('.url', el), snap.url);
  setVal($('.profile', el), snap.profile);
  $('.fps', el).value = String(snap.fps);
  $('.mode', el).value = snap.mode;
  $('.zoom', el).value = String(snap.zoom);
  $('.monitor', el).checked = !!snap.monitorAudio;
  $('.staylive', el).checked = !!snap.stayLive;
  setVal($('.offset', el), snap.audioOffsetMs || 0);
  $('.autostart', el).checked = !!snap.autoStart;
  $('.preset', el).value = [...$('.preset', el).options].some((o) => o.value && snap.url.startsWith(o.value)) ? [...$('.preset', el).options].find((o) => o.value && snap.url.startsWith(o.value)).value : '';

  const res = `${snap.width}x${snap.height}`;
  const resSel = $('.res', el);
  const known = [...resSel.options].some((o) => o.value === res);
  if (!el.dataset.customRes) resSel.value = known ? res : 'custom';
  $('.custom-res', el).classList.toggle('hidden', resSel.value !== 'custom');
  setVal($('.cw', el), snap.width);
  setVal($('.ch', el), snap.height);
  $('.preview', el).style.aspectRatio = `${snap.width} / ${snap.height}`;

  const running = snap.state === 'live' || snap.state === 'starting';
  $('.start', el).classList.toggle('hidden', running);
  $('.stop', el).classList.toggle('hidden', !running);
  $('.state', el).textContent = STATE_LABEL[snap.state] || snap.state;
  $('.stats', el).textContent = snap.state === 'live'
    ? `${snap.width}×${snap.height} @ ${snap.fps} · ${snap.stats.fps ?? 0} fps out · ${snap.stats.connections ?? 0} receiver${snap.stats.connections === 1 ? '' : 's'}` +
      (snap.stats.correctionPpm != null ? ` · A/V lock ${snap.stats.driftMs} ms, ${snap.stats.correctionPpm > 0 ? '+' : ''}${snap.stats.correctionPpm} ppm` : '') +
      (snap.mode === 'video' ? ' · ' + sourceText(snap.extract) : '')
    : '';
  $('.resync', el).disabled = !running;
  const err = $('.error', el);
  err.classList.toggle('hidden', !snap.error);
  err.textContent = snap.error || '';
  $('.current-url', el).textContent = running ? (snap.currentUrl || '') : '';
  if (!running) $('.preview img', el).removeAttribute('src');
}

function wire(card) {
  const { el } = card;
  const id = () => card.snap.id;
  const update = async (patch) => render(await ndz.update(id(), patch));

  for (const input of el.querySelectorAll('[data-k]')) {
    const k = input.dataset.k;
    if (k === 'url') continue; // applied with Go / Enter
    input.addEventListener('change', () => {
      let v = input.type === 'checkbox' ? input.checked : input.value;
      if (k === 'fps') v = Number(v);
      if (k === 'audioOffsetMs') v = Math.max(-2000, Math.min(2000, Math.round(Number(v) || 0)));
      if (k === 'zoom' && v !== 'auto') v = Number(v);
      if (k === 'name' || k === 'profile') v = v.trim() || card.snap[k];
      update({ [k]: v });
    });
  }

  const go = () => {
    let u = $('.url', el).value.trim();
    if (!u) return;
    if (!/^[a-z]+:\/\//i.test(u)) u = 'https://' + u;
    update({ url: u });
  };
  $('.go', el).addEventListener('click', go);
  $('.url', el).addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
  $('.preset', el).addEventListener('change', (e) => { if (e.target.value) update({ url: e.target.value }); });

  $('.res', el).addEventListener('change', (e) => {
    if (e.target.value === 'custom') {
      el.dataset.customRes = '1';
      $('.custom-res', el).classList.remove('hidden');
      return;
    }
    delete el.dataset.customRes;
    const [width, height] = e.target.value.split('x').map(Number);
    update({ width, height });
  });
  const customRes = () => {
    const width = Math.round(Number($('.cw', el).value) / 2) * 2;
    const height = Math.round(Number($('.ch', el).value) / 2) * 2;
    if (width >= 160 && height >= 120) update({ width, height });
  };
  $('.cw', el).addEventListener('change', customRes);
  $('.ch', el).addEventListener('change', customRes);

  $('.start', el).addEventListener('click', async () => render(await ndz.start(id())));
  $('.stop', el).addEventListener('click', async () => render(await ndz.stop(id())));
  $('.remove', el).addEventListener('click', async () => {
    await ndz.remove(id());
    cards.delete(id());
    el.remove();
  });
  $('.login', el).addEventListener('click', () => ndz.login(id()));
  $('.resync', el).addEventListener('click', () => ndz.command(id(), 'resync'));
  for (const b of el.querySelectorAll('[data-cmd]')) {
    b.addEventListener('click', () => ndz.command(id(), b.dataset.cmd));
  }

  // Remote interaction through the preview.
  const pv = $('.preview', el);
  const pos = (e) => {
    const r = pv.getBoundingClientRect();
    return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height];
  };
  pv.addEventListener('click', (e) => { pv.focus(); ndz.click(id(), ...pos(e)); });
  pv.addEventListener('wheel', (e) => { e.preventDefault(); ndz.scroll(id(), ...pos(e), e.deltaY); }, { passive: false });
  pv.addEventListener('keydown', (e) => {
    const special = { Enter: 'Return', Backspace: 'Backspace', Tab: 'Tab', Escape: 'Escape', ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right', ' ': 'Space', Delete: 'Delete' };
    if (e.metaKey || e.ctrlKey) return;
    e.preventDefault();
    if (e.key === ' ') ndz.type(id(), ' ');
    else if (special[e.key]) ndz.key(id(), special[e.key]);
    else if (e.key.length === 1) ndz.type(id(), e.key);
  });
}

ndz.onChanged(render);
ndz.onPreview(({ id, dataUrl }) => {
  const card = cards.get(id);
  if (card && (card.snap.state === 'live' || card.snap.state === 'starting')) $('.preview img', card.el).src = dataUrl;
});

$('#add-feed').addEventListener('click', async () => {
  const snap = await ndz.add({});
  render(snap);
  cards.get(snap.id).el.scrollIntoView({ behavior: 'smooth' });
});
$('#ndi-download').addEventListener('click', () => ndz.ndiDownload());
$('#ndi-recheck').addEventListener('click', async () => setNdiStatus(await ndz.ndiStatus()));

(async () => {
  const init = await ndz.init();
  setNdiStatus(init.ndi);
  init.feeds.forEach(render);
})();
