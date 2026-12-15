/**
 * ተክሉ ምግብ ቤት — ፈጣን ምርት መቀበያ (ዛሬ / ትናንት / ሁሉም) + የምርት ለውጥ ታሪክ
 */
const RCV = { tab: 'today', rows: [], offset: 0, hasMore: false, counts: {}, loading: false };

function rcvDay(offset) {
  const s = localNow().slice(0, 10).split('-').map(Number);
  const d = new Date(s[0], s[1] - 1, s[2] + offset);
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
function rcvRange(tab) {
  if (tab === 'today') return [rcvDay(0), rcvDay(0)];
  if (tab === 'yesterday') return [rcvDay(-1), rcvDay(-1)];
  return ['', ''];
}
function rcvUrl(tab, offset, limit) {
  const [f, t] = rcvRange(tab);
  const p = new URLSearchParams({ type: 'stock', direction: 'in', limit: String(limit), offset: String(offset) });
  if (f) p.set('from', f);
  if (t) p.set('to', t);
  return 'history.php?' + p.toString();
}

function initQuickReceive() {
  const dl = document.getElementById('rcv-product-list');
  if (dl) dl.innerHTML = (globalProducts || []).map((p) => `<option value="${escapeHtml(p.name_am)}"></option>`).join('');
  loadRcvCounts();
  setRcvTab(RCV.tab, document.querySelector(`#rcv-tabs [data-t="${RCV.tab}"]`));
}

function rcvFindProduct() {
  const v = (document.getElementById('rcv-product').value || '').trim().toLowerCase();
  if (!v) return null;
  return (globalProducts || []).find((p) => (p.name_am || '').toLowerCase() === v || (p.name_en || '').toLowerCase() === v) || null;
}
function rcvOnProduct() {
  const p = rcvFindProduct();
  document.getElementById('rcv-unit-label').textContent = p ? `(${p.unit})` : '';
  document.getElementById('rcv-stock-hint').textContent = p ? `አሁን ያለ ክምችት: ${p.total_stock} ${p.unit}` : '';
}

async function loadRcvCounts() {
  if (!API.isOnline) return;
  for (const t of ['today', 'yesterday', 'all']) {
    try {
      const r = await API.request(rcvUrl(t, 0, 1));
      if (r && r.success) { RCV.counts[t] = r.data.summary.ins; const el = document.getElementById('rcv-c-' + t); if (el) el.textContent = r.data.summary.ins; }
    } catch (e) {}
  }
}

function setRcvTab(tab, btn) {
  RCV.tab = tab;
  document.querySelectorAll('#rcv-tabs .btn').forEach((b) => b.classList.toggle('active', b.dataset.t === tab));
  const isPur = tab === 'purchases';
  document.getElementById('rcv-log-pane').style.display = isPur ? 'none' : 'block';
  document.getElementById('rec-purchases-pane').style.display = isPur ? 'block' : 'none';
  if (!isPur) rcvFetch(true);
}

async function rcvFetch(reset) {
  const list = document.getElementById('rcv-log-list');
  if (!API.isOnline) { list.innerHTML = '<p class="hist-empty">የተቀበሉ እቃዎችን ለማየት ኢንተርኔት ያስፈልጋል</p>'; return; }
  if (RCV.loading) return;
  RCV.loading = true;
  if (reset) { RCV.rows = []; RCV.offset = 0; list.innerHTML = '<p class="hist-empty">በመጫን ላይ...</p>'; }
  try {
    const r = await API.request(rcvUrl(RCV.tab, RCV.offset, 50));
    if (!r || !r.success) { list.innerHTML = `<p class="hist-empty">${escapeHtml((r && r.error) || 'መጫን አልተሳካም')}</p>`; return; }
    RCV.rows = RCV.rows.concat(r.data.rows);
    RCV.offset = RCV.rows.length; RCV.hasMore = !!r.data.has_more;
    rcvRender();
  } catch (e) { list.innerHTML = '<p class="hist-empty">ስህተት ተፈጥሯል</p>'; } finally { RCV.loading = false; }
}
function rcvLoadMore() { rcvFetch(false); }

function rcvSourceOf(reason) {
  const m = String(reason || '').match(/ምንጭ:\s*([^·]+)/);
  return m ? m[1].trim() : '';
}

function rcvRender() {
  const list = document.getElementById('rcv-log-list');
  if (!RCV.rows.length) {
    list.innerHTML = `<div class="hist-empty">📦<br>${RCV.tab === 'today' ? 'ዛሬ ምንም አልተመዘገበም' : RCV.tab === 'yesterday' ? 'ትናንት ምንም አልተመዘገበም' : 'ምንም መዝገብ የለም'}</div>`;
    document.getElementById('rcv-log-more').style.display = 'none'; return;
  }
  list.innerHTML = '<div class="rcv-table">' + RCV.rows.map((r) => {
    const src = rcvSourceOf(r.reason) || (r.movement_type === 'purchase' ? 'የተገዛ (ከአቅራቢ)' : HIST_MOVE[r.movement_type] || '');
    return `<div class="rcv-row">
      <div class="rcv-main"><strong>${escapeHtml(r.product_name)}</strong>
        <span class="hist-amt" style="color:var(--primary)">+${r.quantity} ${escapeHtml(r.unit || '')}</span></div>
      <div class="hist-meta"><span>${histDate(r.created_at)}</span>
        ${src ? `<span class="badge-tag neutral">${escapeHtml(src)}</span>` : ''}
        <span>👤 ${escapeHtml(r.user_name)}</span></div>
      ${r.reason && r.movement_type === 'adjustment' ? `<div class="rec-note">📝 ${escapeHtml(String(r.reason).replace(/^ተቀብሎ · ምንጭ: [^·]*(· )?/, ''))}</div>` : ''}
    </div>`;
  }).join('') + '</div>';
  document.getElementById('rcv-log-more').style.display = RCV.hasMore ? 'block' : 'none';
}

async function handleQuickReceive(e) {
  e.preventDefault();
  const p = rcvFindProduct();
  if (!p) { alert('ከዝርዝሩ ውስጥ ትክክለኛ ምርት ይምረጡ። አዲስ ምርት ከሆነ መጀመሪያ በ"ክምችት" ገጽ ይመዝግቡ።'); return; }
  const qty = parseFloat(document.getElementById('rcv-qty').value);
  const source = document.getElementById('rcv-source').value;
  if (!(qty > 0) || !source) { alert('ብዛትና ምንጭ ያስገቡ'); return; }
  if (!API.isOnline) { alert('ምርት ለመቀበል ኢንተርኔት ያስፈልጋል። ኢንተርኔት ሲመጣ እንደገና ይሞክሩ።'); return; }
  const btn = document.getElementById('rcv-submit');
  if (btn.disabled) return;
  btn.disabled = true;
  try {
    const res = await API.request('products.php?action=receive_stock', {
      method: 'POST',
      body: JSON.stringify({
        uuid: 'rcv-' + bin2hex(8), product_id: parseInt(p.id), quantity: qty, source,
        custom_source: document.getElementById('rcv-custom').value, notes: document.getElementById('rcv-notes').value,
      }),
    });
    if (res.success) {
      document.getElementById('rcv-form').reset();
      document.getElementById('rcv-custom-wrap').style.display = 'none';
      rcvOnProduct();
      await loadInitialData();
      initQuickReceive();
      alert(`✔ ${p.name_am}: ${qty} ${p.unit} ተቀብሏል`);
    } else { alert(res.error || 'መቀበል አልተሳካም'); }
  } catch (err) { alert('ስህተት: ' + err.message); } finally { btn.disabled = false; }
}

async function rcvExportCsv() {
  if (!API.isOnline) { alert('ኢንተርኔት ያስፈልጋል'); return; }
  if (RCV.tab === 'purchases') { alert('የአቅራቢ ግዢ ዝርዝርን ለማውረድ "ታሪክ" ገጽ → "የተገዛ" → CSV ይጠቀሙ'); return; }
  const r = await API.request(rcvUrl(RCV.tab, 0, 500));
  if (!r || !r.success) { alert('ማውረድ አልተሳካም'); return; }
  const esc = (v) => '"' + String(v ?? '').replace(/"/g, '""') + '"';
  const lines = [['የኢትዮጵያ ቀን', 'ቀን', 'ምርት', 'ብዛት', 'መለኪያ', 'ምንጭ', 'ተቀባይ', 'ማስታወሻ']].concat(r.data.rows.map((x) =>
    [ethDateTime(x.created_at), x.created_at, x.product_name, x.quantity, x.unit, rcvSourceOf(x.reason), x.user_name, x.reason || '']));
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['﻿' + lines.map((l) => l.map(esc).join(',')).join('\n')], { type: 'text/csv;charset=utf-8' }));
  a.download = `teklu-received-${RCV.tab}.csv`;
  document.body.appendChild(a); a.click(); a.remove();
}

// ===================== የምርት ለውጥ ታሪክ =====================
const EH = { preset: 'today', from: '', to: '', filters: {}, rows: [], offset: 0, hasMore: false, count: 0, loading: false };
const EH_ACT = { PRODUCT_CREATE: 'አዲስ ምርት', PRODUCT_UPDATE: 'ማስተካከያ', PRODUCT_DELETE: 'ተሰርዟል', STOCK_ADJUSTMENT: 'ክምችት ማስተካከያ', STOCK_RECEIVE: 'ምርት ተቀብሏል' };
const EH_F = { name_am: 'ስም', name_en: 'የእንግሊዝኛ ስም', unit: 'መለኪያ', purchase_cost: 'የግዢ ዋጋ', selling_price: 'የመሸጫ ዋጋ', min_stock_level: 'ዝቅተኛ ክምችት' };

async function loadEditsPage() {
  if (!HIST.options && API.isOnline) {
    try { const r = await API.request('history.php?action=options'); if (r && r.success) HIST.options = r.data; } catch (e) {}
  }
  const o = HIST.options || { users: [], products: [] };
  document.getElementById('eh-filters').innerHTML =
    histSelectK('act', 'ሁሉም ዓይነት', Object.entries(EH_ACT), 'EH') +
    histSelectK('product_id', 'ሁሉም ምርቶች', o.products.map((p) => [p.id, p.name_am]), 'EH') +
    histSelectK('user_id', 'ሁሉም ሠራተኞች', o.users.map((u) => [u.id, u.full_name]), 'EH');
  setEditsPreset(EH.preset, null, true);
  fetchEdits(true);
}
function histSelectK(id, label, opts, ns) {
  const cur = (ns === 'EH' ? EH.filters[id] : '') || '';
  return `<select class="form-control" onchange="EH.filters['${id}']=this.value; fetchEdits(true)" style="flex:1; min-width:130px;"><option value="">${label}</option>${opts.map((o) => `<option value="${histEsc(o[0])}" ${String(o[0]) === String(cur) ? 'selected' : ''}>${histEsc(o[1])}</option>`).join('')}</select>`;
}
function setEditsPreset(p, btn, silent) {
  EH.preset = p; [EH.from, EH.to] = histRange(p);
  document.querySelectorAll('#eh-presets .btn').forEach((b) => b.classList.toggle('active', b.dataset.p === p));
  if (!silent) fetchEdits(true);
}
let _ehT = null;
function onEditsSearch() { clearTimeout(_ehT); _ehT = setTimeout(() => fetchEdits(true), 350); }

function editsUrl(offset, limit) {
  const p = new URLSearchParams({ type: 'edits', limit: String(limit), offset: String(offset) });
  if (EH.from) p.set('from', EH.from);
  if (EH.to) p.set('to', EH.to);
  const q = (document.getElementById('eh-q')?.value || '').trim(); if (q) p.set('q', q);
  Object.entries(EH.filters).forEach(([k, v]) => { if (v) p.set(k, v); });
  return 'history.php?' + p.toString();
}
async function fetchEdits(reset) {
  const list = document.getElementById('eh-list');
  if (!API.isOnline) { list.innerHTML = '<p class="hist-empty">ታሪክን ለማየት ኢንተርኔት ያስፈልጋል</p>'; return; }
  if (EH.loading) return;
  EH.loading = true;
  if (reset) { EH.rows = []; EH.offset = 0; list.innerHTML = '<p class="hist-empty">በመጫን ላይ...</p>'; }
  try {
    const r = await API.request(editsUrl(EH.offset, 50));
    if (!r || !r.success) { list.innerHTML = `<p class="hist-empty">${histEsc((r && r.error) || 'መጫን አልተሳካም')}</p>`; return; }
    EH.rows = EH.rows.concat(r.data.rows); EH.offset = EH.rows.length; EH.hasMore = !!r.data.has_more; EH.count = r.data.summary.count;
    renderEdits();
  } catch (e) { list.innerHTML = '<p class="hist-empty">ስህተት ተፈጥሯል</p>'; } finally { EH.loading = false; }
}

function ehChanges(r) {
  const o = r.old || {}, n = r.new || {};
  if (r.action === 'PRODUCT_UPDATE') {
    const out = [];
    Object.keys(EH_F).forEach((k) => {
      const num = /cost|price|level/.test(k);
      const nv = num ? parseFloat(n[k]) : String(n[k]), ov = num ? parseFloat(o[k]) : String(o[k]);
      if (n[k] !== undefined && o[k] !== undefined && nv !== ov) {
        const money = /cost|price/.test(k);
        out.push(`<div class="eh-chg"><b>${EH_F[k]}</b><span class="eh-old">${histEsc(money ? formatMoney(o[k]) : o[k])}</span> → <span class="eh-new">${histEsc(money ? formatMoney(n[k]) : n[k])}</span></div>`);
      }
    });
    return out.join('') || '<div class="eh-chg" style="color:var(--text-muted)">ምንም ለውጥ አልነበረም</div>';
  }
  if (r.action === 'PRODUCT_CREATE') return `<div class="eh-chg">መሸጫ ዋጋ <span class="eh-new">${formatMoney(n.selling_price || 0)}</span> · ግዢ ዋጋ ${formatMoney(n.purchase_cost || 0)}</div>`;
  if (r.action === 'STOCK_RECEIVE') return `<div class="eh-chg"><span class="eh-new">+${histEsc(n.quantity)}</span> · ምንጭ: ${histEsc(n.source || '')}${n.notes ? ' · ' + histEsc(n.notes) : ''}</div>`;
  if (r.action === 'STOCK_ADJUSTMENT') { const t = { increase: '+', decrease: '−', wastage: '− ብክነት' }[n.adjustment_type] || ''; return `<div class="eh-chg"><span class="${t === '+' ? 'eh-new' : 'eh-old'}">${t}${histEsc(n.quantity)}</span> · ${histEsc(n.reason || '')}</div>`; }
  if (r.action === 'PRODUCT_DELETE') return '<div class="eh-chg"><span class="eh-old">ምርቱ ከዝርዝር ተወግዷል</span></div>';
  return '';
}

function renderEdits() {
  document.getElementById('eh-summary').innerHTML = histTile('ጠቅላላ ለውጦች', EH.count, 'highlight');
  const list = document.getElementById('eh-list');
  if (!EH.rows.length) { list.innerHTML = '<p class="hist-empty">በዚህ ማጣሪያ ምንም ለውጥ አልተገኘም</p>'; document.getElementById('eh-more').style.display = 'none'; return; }
  list.innerHTML = EH.rows.map((r) => `<div class="hist-row">
    <div class="hist-top"><strong>${histEsc(r.product_name)}</strong><span class="badge-tag ${r.action === 'PRODUCT_DELETE' ? 'credit' : r.action === 'PRODUCT_UPDATE' ? 'partial' : 'paid'}">${EH_ACT[r.action] || r.action}</span></div>
    ${ehChanges(r)}
    <div class="hist-meta"><span>${histDate(r.created_at)}</span><span>👤 ${histEsc(r.user_name || 'ሲስተም')}</span></div></div>`).join('');
  document.getElementById('eh-more').style.display = EH.hasMore ? 'block' : 'none';
}

async function exportEditsCsv() {
  if (!API.isOnline) { alert('ኢንተርኔት ያስፈልጋል'); return; }
  const r = await API.request(editsUrl(0, 500));
  if (!r || !r.success) { alert('ማውረድ አልተሳካም'); return; }
  const esc = (v) => '"' + String(v ?? '').replace(/"/g, '""') + '"';
  const txt = (x) => { const o = x.old || {}, n = x.new || {}; return Object.keys(n).filter((k) => o[k] !== undefined ? String(o[k]) !== String(n[k]) : true).map((k) => `${EH_F[k] || k}: ${o[k] !== undefined ? o[k] + ' → ' : ''}${n[k]}`).join('; '); };
  const lines = [['የኢትዮጵያ ቀን', 'ቀን', 'ምርት', 'ዓይነት', 'ለውጥ', 'ሠራተኛ']].concat(r.data.rows.map((x) => [ethDateTime(x.created_at), x.created_at, x.product_name, EH_ACT[x.action] || x.action, txt(x), x.user_name || '']));
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['﻿' + lines.map((l) => l.map(esc).join(',')).join('\n')], { type: 'text/csv;charset=utf-8' }));
  a.download = 'teklu-product-changes.csv';
  document.body.appendChild(a); a.click(); a.remove();
}
