
// Safe string argument for inline onclick handlers: JSON-encode, then escape
// for the double-quoted HTML attribute. Prevents quote-breakout (e.g. a
// username containing ') from breaking or injecting into the handler JS.
function jsArg(v) {
  return JSON.stringify(String(v == null ? '' : v))
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/**
 * ተክሉ ምግብ ቤት — የታሪክ ገጽ (ሽያጭ / ግዢ / ክምችት እንቅስቃሴ)
 * ቀን + ብዙ ማጣሪያዎች፣ ማጠቃለያ፣ ዝርዝር፣ CSV ማውረድ
 */
const HIST = {
  tab: 'sales', preset: 'today', from: '', to: '',
  filters: {}, rows: [], offset: 0, pageSize: 100, hasMore: false, options: null, loading: false, summary: null,
};

const HIST_METHOD = { cash: 'ጥሬ ገንዘብ', prepaid_card: 'ቅድመ-ክፍያ ካርድ', cbe: 'CBE', telebirr: 'ቴሌብር', bank: 'ባንክ', split: 'ድብልቅ', mixed: 'ድብልቅ', credit: 'ብድር' };
const HIST_MOVE = { opening: 'መነሻ ክምችት', purchase: 'ግዢ / ርክክብ', production: 'ምርት', sale: 'ሽያጭ', adjustment: 'ማስተካከያ', wastage: 'ብክነት', return: 'ተመላሽ' };
const HIST_PSTATUS = { paid: 'ሙሉ ተከፍሏል', partial: 'በከፊል', credit: 'ያልተከፈለ' };
const HIST_TX = { topup: 'ገንዘብ መሙላት', purchase: 'ግዢ (ሽያጭ)', refund: 'ተመላሽ', adjustment: 'ማስተካከያ', transfer_out: 'ወደ ሌላ ካርድ ላከ', transfer_in: 'ከሌላ ካርድ ተቀበለ' };


// ===== የኢትዮጵያ ቀን (ትክክለኛ የጁሊያን-ቀን ስሌት፤ ጳጉሜንና የዘመን መለወጫ ዕለቶችን ያስተናግዳል) =====
const ETH_MONTHS = ['መስከረም', 'ጥቅምት', 'ኅዳር', 'ታኅሣሥ', 'ጥር', 'የካቲት', 'መጋቢት', 'ሚያዝያ', 'ግንቦት', 'ሰኔ', 'ሐምሌ', 'ነሐሴ', 'ጳጉሜ'];
function gregToEth(y, m, d) {
  const a = Math.floor((14 - m) / 12), yy = y + 4800 - a, mm = m + 12 * a - 3;
  const jdn = d + Math.floor((153 * mm + 2) / 5) + 365 * yy + Math.floor(yy / 4) - Math.floor(yy / 100) + Math.floor(yy / 400) - 32045;
  const r = (jdn - 1723856) % 1461, n = (r % 365) + 365 * Math.floor(r / 1460);
  return { year: 4 * Math.floor((jdn - 1723856) / 1461) + Math.floor(r / 365) - Math.floor(r / 1460), month: Math.floor(n / 30) + 1, day: (n % 30) + 1 };
}
// የኢትዮጵያ ቀን -> ግሪጎሪያን (YYYY-MM-DD)
function ethToGreg(ey, em, ed) {
  const jdn = 1723856 + 365 * ey + Math.floor(ey / 4) + 30 * (em - 1) + (ed - 1);
  const a = jdn + 32044;
  const b = Math.floor((4 * a + 3) / 146097);
  const c = a - Math.floor((146097 * b) / 4);
  const d = Math.floor((4 * c + 3) / 1461);
  const e = c - Math.floor((1461 * d) / 4);
  const m = Math.floor((5 * e + 2) / 153);
  const day = e - Math.floor((153 * m + 2) / 5) + 1;
  const month = m + 3 - 12 * Math.floor(m / 10);
  const year = 100 * b + d - 4800 + Math.floor(m / 10);
  return year + '-' + String(month).padStart(2, '0') + '-' + String(day).padStart(2, '0');
}
function ethShortDate(s) {
  const m = String(s || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return String(s || '');
  const e = gregToEth(+m[1], +m[2], +m[3]);
  return `${ETH_MONTHS[e.month - 1].slice(0, 3)} ${e.day}`;
}
// "2026-12-15 15:25:00" -> "ታኅሣሥ 6 2019 · 03:25 PM"
function ethDateTime(s, withTime = true) {
  const m = String(s || '').match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}))?/);
  if (!m) return '';
  const e = gregToEth(+m[1], +m[2], +m[3]);
  let out = `${ETH_MONTHS[e.month - 1]} ${e.day} ${e.year}`;
  if (withTime && m[4] !== undefined) {
    const hh = +m[4], h12 = hh % 12 === 0 ? 12 : hh % 12;
    out += ` · ${String(h12).padStart(2, '0')}:${m[5]} ${hh >= 12 ? 'PM' : 'AM'}`;
  }
  return out;
}

function histEsc(v) { return typeof escapeHtml === 'function' ? escapeHtml(String(v ?? '')) : String(v ?? ''); }
function histDay(d) { return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
function histToday() {
  // "ዛሬ" ሁልጊዜ በኢትዮጵያ (Africa/Addis_Ababa) ቀን ይቆጠራል — መሣሪያው
  // በሌላ timezone ቢሆንም ከሰርቨሩ DATE(created_at) ጋር ይስማማል።
  try {
    const s = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Addis_Ababa', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d);
  } catch (e) {
    const s = (typeof localNow === 'function' ? localNow() : new Date().toISOString()).slice(0, 10);
    const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d);
  }
}

function histRange(preset) {
  const t = histToday(); const y = t.getFullYear(), m = t.getMonth();
  const add = (n) => { const d = new Date(t); d.setDate(d.getDate() + n); return d; };
  switch (preset) {
    case 'today': return [histDay(t), histDay(t)];
    case 'yesterday': return [histDay(add(-1)), histDay(add(-1))];
    case 'week': { const dow = (t.getDay() + 6) % 7; return [histDay(add(-dow)), histDay(t)]; }
    case 'month': return [histDay(new Date(y, m, 1)), histDay(t)];
    case 'last_month': return [histDay(new Date(y, m - 1, 1)), histDay(new Date(y, m, 0))];
    case 'year': return [histDay(new Date(y, 0, 1)), histDay(t)];
    case 'all': return ['', ''];
    default: return [HIST.from, HIST.to];
  }
}

async function loadHistoryPage() {
  if (!HIST.options && API.isOnline) {
    try {
      const r = await API.request('history.php?action=options');
      if (r && r.success) HIST.options = r.data;
    } catch (e) {}
  }
  setHistoryPreset(HIST.preset, null, true);
  renderHistoryFilters();
  fetchHistory(true);
}

function setHistoryTab(tab, btn) {
  HIST.tab = tab; HIST.filters = {};
  document.querySelectorAll('#hist-tabs .btn').forEach((b) => b.classList.remove('active'));
  if (btn) btn.classList.add('active');
  const q = document.getElementById('hist-q'); if (q) q.value = '';
  renderHistoryFilters();
  fetchHistory(true);
}

function setHistoryPreset(p, btn, silent) {
  HIST.preset = p;
  if (p !== 'custom') { [HIST.from, HIST.to] = histRange(p); }
  document.querySelectorAll('#hist-presets .btn').forEach((b) => b.classList.toggle('active', b.dataset.p === p));
  const f = document.getElementById('hist-from'), t = document.getElementById('hist-to');
  if (f) f.value = HIST.from; if (t) t.value = HIST.to;
  if (!silent) fetchHistory(true);
}

function onHistoryCustomDate() {
  HIST.from = document.getElementById('hist-from').value;
  HIST.to = document.getElementById('hist-to').value;
  HIST.preset = 'custom';
  document.querySelectorAll('#hist-presets .btn').forEach((b) => b.classList.toggle('active', b.dataset.p === 'custom'));
  fetchHistory(true);
}

function histSelect(id, label, opts) {
  const cur = HIST.filters[id] || '';
  return `<select class="form-control hist-f" data-k="${id}" onchange="onHistoryFilter(this)" style="flex:1; min-width:130px;">
    <option value="">${label}</option>${opts.map((o) => `<option value="${histEsc(o[0])}" ${String(o[0]) === String(cur) ? 'selected' : ''}>${histEsc(o[1])}</option>`).join('')}</select>`;
}

function renderHistoryFilters() {
  const o = HIST.options || { users: [], products: [], suppliers: [] };
  const users = histSelect('user_id', 'ሁሉም ሠራተኞች', o.users.map((u) => [u.id, u.full_name]));
  const prods = histSelect('product_id', 'ሁሉም ምርቶች', o.products.map((p) => [p.id, p.name_am]));
  let h = '';
  if (HIST.tab === 'sales') {
    h = histSelect('method', 'ሁሉም የክፍያ ዓይነት', Object.entries(HIST_METHOD).filter(([k]) => k !== 'split')) +
        histSelect('status', 'ሁሉም ሁኔታ', [['completed', 'የተጠናቀቀ'], ['cancelled', 'የተሰረዘ'], ['refunded', 'የተመለሰ']]) + prods + users;
  } else if (HIST.tab === 'purchases') {
    h = histSelect('supplier_id', 'ሁሉም አቅራቢዎች', o.suppliers.map((s) => [s.id, s.name])) +
        histSelect('status', 'ሁሉም የክፍያ ሁኔታ', Object.entries(HIST_PSTATUS)) + prods + users;
  } else if (HIST.tab === 'cards') {
    h = histSelect('tx_type', 'ሁሉም የካርድ እንቅስቃሴ', Object.entries(HIST_TX)) + users;
  } else {
    h = histSelect('direction', 'የገባ እና የወጣ', [['in', 'የገባ (+)'], ['out', 'የወጣ (−)']]) +
        histSelect('move_type', 'ሁሉም ዓይነት', Object.entries(HIST_MOVE)) + prods + users;
  }
  document.getElementById('hist-filters').innerHTML = h;
}

function onHistoryFilter(el) { HIST.filters[el.dataset.k] = el.value; fetchHistory(true); }
let _histQT = null;
function onHistorySearch() { clearTimeout(_histQT); _histQT = setTimeout(() => fetchHistory(true), 350); }

function clearHistoryFilters() {
  HIST.filters = {}; document.getElementById('hist-q').value = '';
  setHistoryPreset('today', null, true); renderHistoryFilters(); fetchHistory(true);
}

function histQuery(offset, limit) {
  const p = new URLSearchParams({ type: HIST.tab, limit: String(limit), offset: String(offset) });
  if (HIST.from) p.set('from', HIST.from);
  if (HIST.to) p.set('to', HIST.to);
  const q = (document.getElementById('hist-q')?.value || '').trim();
  if (q) p.set('q', q);
  Object.entries(HIST.filters).forEach(([k, v]) => { if (v) p.set(k, v); });
  return 'history.php?' + p.toString();
}

async function getOfflineSalesForHistory() {
  try {
    if (typeof DB === 'undefined' || typeof DB.getLocalSales !== 'function') return [];
    const localSales = await DB.getLocalSales();
    return (localSales || []).filter((s) => s && s.is_offline).map((s) => ({
      id: 0,
      is_offline: true,
      receipt_number: s.receipt_number || 'OFFLINE',
      sale_date: s.sale_date || s.created_at || localNow(),
      grand_total: parseFloat(s.grand_total || 0),
      discount: parseFloat(s.discount || 0),
      payment_method: s.payment_method || (s.card_id ? 'prepaid_card' : 'cash'),
      status: 'completed',
      user_name: (API.user && API.user.full_name) || 'ሠራተኛ',
      customer_name: s.customer_name || '',
      items: (s.items || []).map((it) => ({
        name: it.name_am || it.product_name || ('#' + it.product_id),
        qty: parseFloat(it.quantity || 0),
        unit: it.unit || '',
        price: parseFloat(it.unit_price || 0)
      }))
    }));
  } catch (e) {
    return [];
  }
}

async function fetchHistory(reset) {
  const list = document.getElementById('hist-list');
  const offlineSales = (HIST.tab === 'sales' && reset) ? await getOfflineSalesForHistory() : [];
  if (!API.isOnline) {
    if (HIST.tab === 'sales' && offlineSales.length > 0) {
      HIST.rows = offlineSales;
      HIST.hasMore = false;
      HIST.summary = {
        count: offlineSales.length,
        total: offlineSales.reduce((a, b) => a + b.grand_total, 0),
        discount: offlineSales.reduce((a, b) => a + b.discount, 0),
        cancelled: 0,
        withdrawn: 0,
        by_method: [],
        daily: []
      };
      renderHistorySummary();
      renderHistoryList();
      return;
    }
    list.innerHTML = '<p class="hist-empty">ኢንተርኔት የለም — ያልተላከ ሽያጭም አልተገኘም</p>';
    return;
  }
  // Filter/preset clicked while a fetch is in flight must not be dropped:
  // queue one refetch so the newest filter always wins (Dec 30 bug:
  // Yesterday clicked during Today load showed Today 0 as Yesterday).
  if (HIST.loading) { HIST.pendingReset = true; return; }
  HIST.loading = true;
  if (reset) { HIST.offset = 0; HIST.rows = []; list.innerHTML = '<p class="hist-empty">በመጫን ላይ...</p>'; }
  try {
    const res = await API.request(histQuery(HIST.offset, HIST.pageSize));
    if (!res || !res.success) { list.innerHTML = `<p class="hist-empty">${histEsc((res && res.error) || 'መጫን አልተሳካም')}</p>`; return; }
    HIST.rows = (reset ? offlineSales : HIST.rows).concat(res.data.rows);
    HIST.offset = HIST.rows.length; HIST.hasMore = !!res.data.has_more; HIST.summary = res.data.summary;
    renderHistorySummary(); renderHistoryList();
  } catch (e) {
    list.innerHTML = '<p class="hist-empty">ስህተት ተፈጥሯል፤ እንደገና ይሞክሩ</p>';
  } finally {
    HIST.loading = false;
    if (HIST.pendingReset) { HIST.pendingReset = false; fetchHistory(true); }
  }
}

function histTile(label, value, cls) { return `<div class="stat-box ${cls || ''}"><div class="stat-label">${label}</div><div class="stat-value">${value}</div></div>`; }

function renderHistorySummary() {
  const s = HIST.summary || {}; let h = '';
  if (HIST.tab === 'sales') {
    h = histTile('የሽያጭ ብዛት', s.count, '') + histTile('ጠቅላላ ሽያጭ', formatMoney(s.total), 'highlight') +
        histTile('የተሰጠ ቅናሽ', formatMoney(s.discount), '') + histTile('የተሰረዙ', s.cancelled || 0, s.cancelled ? 'danger-highlight' : '') +
        ((typeof currentRole === 'function' && ['super_admin', 'admin'].includes(currentRole()))
          ? histTile('ገንዘብ ማውጣት (በዚህ ጊዜ)', formatMoney(s.withdrawn || 0), 'warning-highlight') +
            histTile('ሽያጭ − ማውጣት', formatMoney((s.total || 0) - (s.withdrawn || 0)), 'info-highlight')
          : '');
    const maxM = Math.max(1, ...(s.by_method || []).map((b) => b.total));
    const bm = (s.by_method || []).map((b) => `<div class="hbar"><span>${histEsc(HIST_METHOD[b.method] || b.method)}</span><div><i style="width:${Math.round((b.total / maxM) * 100)}%"></i></div><b>${formatMoney(b.total)}</b></div>`).join('');
    const maxD = Math.max(1, ...(s.daily || []).map((d) => d.total));
    const tr = (s.daily || []).length > 1 ? `<div class="hist-chart"><div class="hist-chart-t">📈 የዕለት ሽያጭ</div><div class="hist-cols">${(s.daily || []).map((d) => `<div title="${histEsc(ethDateTime(d.d + ' 00:00', false))}: ${formatMoney(d.total)}"><i style="height:${Math.max(4, Math.round((d.total / maxD) * 100))}%"></i><small>${histEsc(String(d.d).slice(8))}</small></div>`).join('')}</div></div>` : '';
    document.getElementById('hist-extra').innerHTML = (bm ? `<div class="hist-chart"><div class="hist-chart-t">💳 የክፍያ መንገዶች</div>${bm}</div>` : '') + tr;
  } else if (HIST.tab === 'purchases') {
    h = histTile('የርክክብ ብዛት', s.count, '') + histTile('ጠቅላላ ግዢ', formatMoney(s.total), 'highlight') +
        histTile('የተከፈለ', formatMoney(s.paid), '') + histTile('ያልተከፈለ ዕዳ', formatMoney(s.unpaid), s.unpaid > 0 ? 'danger-highlight' : '');
    document.getElementById('hist-extra').innerHTML = '';
  } else if (HIST.tab === 'cards') {
    h = histTile('ጠቅላላ እንቅስቃሴ', s.count || 0, '') + histTile('የተሞላ ገንዘብ', formatMoney(s.topups), 'highlight') +
        histTile('በካርድ የተገዛ', formatMoney(s.purchases), '') + histTile('ተመላሽ', formatMoney(s.refunds), '') +
        histTile('በካርዶች ያለ ቀሪ ሂሳብ', formatMoney(s.live_balance), 'info-highlight') +
        histTile('ንቁ ካርዶች', s.live_cards || 0, s.live_blocked ? 'warning-highlight' : '');
    document.getElementById('hist-extra').innerHTML = '';
  } else {
    h = histTile('ጠቅላላ እንቅስቃሴ', s.count, '') + histTile('የገባ (+)', s.ins, 'highlight') + histTile('የወጣ (−)', s.outs, s.outs ? 'warning-highlight' : '');
    document.getElementById('hist-extra').innerHTML = '';
  }
  document.getElementById('hist-summary').innerHTML = h;
}

function histItemsText(items) { return (items || []).map((it) => `${histEsc(it.name)} ${it.qty} ${histEsc(it.unit || '')} × ${formatMoney(it.price)}`).join(' • '); }
function histDate(s) { const e = ethDateTime(s); return histEsc(e || String(s || '').slice(0, 16)) + `<span class="hist-greg"> (${histEsc(String(s || '').slice(0, 10))})</span>`; }

function renderHistoryList() {
  const list = document.getElementById('hist-list');
  if (!HIST.rows.length) { list.innerHTML = '<p class="hist-empty">በዚህ ማጣሪያ ምንም መረጃ አልተገኘም</p>'; document.getElementById('hist-more').style.display = 'none'; return; }
  let h = '';
  HIST.rows.forEach((r) => {
    if (HIST.tab === 'sales') {
      const bad = r.status !== 'completed';
      h += `<div class="hist-row ${bad ? 'is-bad' : ''}" ${r.is_offline ? 'style="border-left:4px solid #f59e0b; background:#fffbeb;"' : ''}>
        <div class="hist-top"><strong class="hist-items-big">${histItemsText(r.items) || '-'}</strong>
          <span class="hist-amt">${formatMoney(r.grand_total)}</span></div>
        <div class="hist-meta"><span>${histDate(r.sale_date)}</span>
          <span class="hist-receipt-no">#${histEsc(r.receipt_number)}</span>${r.is_offline ? '<span class="badge-tag partial">📡 ያልተላከ</span>' : ''}
          <span class="badge-tag neutral">${histEsc(HIST_METHOD[r.payment_method] || r.payment_method || 'ጥሬ ገንዘብ')}</span>
          ${bad ? `<span class="badge-tag credit">${r.status === 'cancelled' ? 'ተሰርዟል' : 'ተመልሷል'}</span>` : ''}
          ${r.discount > 0 ? `<span class="badge-tag partial">ቅናሽ ${formatMoney(r.discount)}</span>` : ''}
          <span>👤 ${histEsc(r.user_name)}</span>${r.customer_name ? `<span>🪪 ${histEsc(r.customer_name)}</span>` : ''}</div>
        ${r.is_offline ? '' : `<div style="display:flex; gap:6px; justify-content:flex-end; margin-top:8px;">
          <button type="button" class="btn btn-secondary btn-sm" style="padding:4px 10px; font-size:0.76rem;" onclick="reprintHistorySale(${r.id})">🖨️ ደረሰኝ</button>
          ${!bad && typeof currentRole === 'function' && ['super_admin', 'admin'].includes(currentRole())
            ? `<button type="button" class="btn btn-outline-danger btn-sm" style="padding:4px 10px; font-size:0.76rem;" onclick="cancelHistorySale(${r.id}, ${jsArg(r.receipt_number)})">↩️ ይሰርዙ</button>`
            : ''}
        </div>`}</div>`;
    } else if (HIST.tab === 'purchases') {
      const cls = r.payment_status === 'paid' ? 'paid' : (r.payment_status === 'partial' ? 'partial' : 'credit');
      h += `<div class="hist-row">
        <div class="hist-top"><strong>${histEsc(r.supplier_name || 'ተራ አቅራቢ')}</strong><span class="hist-amt">${formatMoney(r.grand_total)}</span></div>
        <div class="hist-items">${histItemsText(r.items) || '-'}</div>
        <div class="hist-meta"><span>${histDate(r.purchase_date)}</span><span class="badge-tag ${cls}">${HIST_PSTATUS[r.payment_status] || ''}</span>
          <span>የተከፈለ ${formatMoney(r.paid_amount)}</span>${r.unpaid_balance > 0 ? `<span style="color:var(--danger);font-weight:700;">ዕዳ ${formatMoney(r.unpaid_balance)}</span>` : ''}
          <span>👤 ${histEsc(r.user_name)}</span>${r.notes ? `<span>📝 ${histEsc(r.notes)}</span>` : ''}</div></div>`;
    } else if (HIST.tab === 'cards') {
      const inn = ['topup', 'refund', 'transfer_in'].includes(r.tx_type) || (r.tx_type === 'adjustment' && Number(r.amount) >= 0);
      h += `<div class="hist-row">
        <div class="hist-top"><strong>${histEsc(r.customer_name || '—')} <small style="color:var(--text-muted);">${histEsc(r.card_number || '')}</small></strong>
          <span class="hist-amt" style="color:${inn ? 'var(--primary)' : 'var(--danger)'}">${inn ? '+' : '−'}${formatMoney(Math.abs(Number(r.amount) || 0))}</span></div>
        <div class="hist-meta"><span>${histDate(r.tx_date)}</span><span class="badge-tag ${inn ? 'paid' : 'partial'}">${histEsc(HIST_TX[r.tx_type] || r.tx_type || '')}</span>
          <span>ቀሪ ሂሳብ ${formatMoney(r.balance_after)}</span>
          <span>👤 ${histEsc(r.user_name || '')}</span>${r.notes ? `<span>📝 ${histEsc(r.notes)}</span>` : ''}</div></div>`;
    } else {
      const inn = r.direction === 'in';
      h += `<div class="hist-row">
        <div class="hist-top"><strong>${histEsc(r.product_name)}</strong>
          <span class="hist-amt" style="color:${inn ? 'var(--primary)' : 'var(--danger)'}">${inn ? '+' : '−'}${r.quantity} ${histEsc(r.unit || '')}</span></div>
        <div class="hist-meta"><span>${histDate(r.created_at)}</span><span class="badge-tag neutral">${histEsc(HIST_MOVE[r.movement_type] || r.movement_type)}</span>
          <span class="badge-tag ${inn ? 'paid' : 'partial'}">${inn ? 'የገባ' : 'የወጣ'}</span>
          ${r.total_cost ? `<span>${formatMoney(r.total_cost)}</span>` : ''}<span>👤 ${histEsc(r.user_name)}</span>${r.reason ? `<span>📝 ${histEsc(r.reason)}</span>` : ''}</div></div>`;
    }
  });
  list.innerHTML = h;
  const more = document.getElementById('hist-more');
  more.style.display = HIST.hasMore ? 'block' : 'none';
  document.getElementById('hist-shown').textContent = `${HIST.rows.length} / ${HIST.summary ? HIST.summary.count : HIST.rows.length}`;
}

function histMore() { fetchHistory(false); }

async function exportHistoryCsv() {
  if (!API.isOnline) { alert('ኢንተርኔት ያስፈልጋል'); return; }
  const res = await API.request(histQuery(0, 500));
  if (!res || !res.success) { alert('ማውረድ አልተሳካም'); return; }
  const esc = (v) => '"' + String(v ?? '').replace(/"/g, '""') + '"';
  let head, lines;
  if (HIST.tab === 'sales') {
    head = ['ቀን', 'ደረሰኝ', 'እቃዎች', 'ጠቅላላ', 'ቅናሽ', 'የክፍያ ዓይነት', 'ሁኔታ', 'ሠራተኛ', 'ደንበኛ'];
    lines = res.data.rows.map((r) => [r.sale_date, r.receipt_number, (r.items || []).map((i) => `${i.name} x${i.qty}`).join('; '), r.grand_total, r.discount, HIST_METHOD[r.payment_method] || r.payment_method, r.status, r.user_name, r.customer_name || '']);
  } else if (HIST.tab === 'purchases') {
    head = ['ቀን', 'አቅራቢ', 'እቃዎች', 'ጠቅላላ', 'የተከፈለ', 'ዕዳ', 'ሁኔታ', 'ሠራተኛ', 'ማስታወሻ'];
    lines = res.data.rows.map((r) => [r.purchase_date, r.supplier_name || '', (r.items || []).map((i) => `${i.name} x${i.qty} @${i.price}`).join('; '), r.grand_total, r.paid_amount, r.unpaid_balance, HIST_PSTATUS[r.payment_status] || '', r.user_name, r.notes || '']);
  } else if (HIST.tab === 'cards') {
    head = ['ቀን', 'ደንበኛ', 'ካርድ', 'ዓይነት', 'መጠን', 'ቀሪ ሂሳብ', 'ሠራተኛ', 'ማስታወሻ'];
    lines = res.data.rows.map((r) => [r.tx_date, r.customer_name || '', r.card_number || '', HIST_TX[r.tx_type] || r.tx_type, r.amount, r.balance_after, r.user_name, r.notes || '']);
  } else {
    head = ['ቀን', 'ምርት', 'ዓይነት', 'አቅጣጫ', 'መጠን', 'ዋጋ', 'ሠራተኛ', 'ምክንያት'];
    lines = res.data.rows.map((r) => [r.created_at, r.product_name, HIST_MOVE[r.movement_type] || r.movement_type, r.direction === 'in' ? 'የገባ' : 'የወጣ', r.quantity, r.total_cost, r.user_name, r.reason || '']);
  }
  const csv = '﻿' + [head, ...lines].map((l) => l.map(esc).join(',')).join('\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  a.download = `teklu-${HIST.tab}-${HIST.from || 'all'}_${HIST.to || 'all'}.csv`;
  document.body.appendChild(a); a.click(); a.remove();
  if (res.data.has_more) alert('ማሳሰቢያ: በአንድ ጊዜ እስከ 500 ረድፍ ተወርዷል። ቀኑን በማጥበብ ቀሪውን ያውርዱ።');
}

function reprintHistorySale(saleId) {
  const row = (HIST.rows || []).find((x) => Number(x.id) === Number(saleId));
  if (!row || typeof showReceipt !== 'function') return;
  const cartItems = (row.items || []).map((it) => ({
    product: { name_am: it.name, selling_price: it.price },
    quantity: it.qty
  }));
  showReceipt({
    receipt_number: row.receipt_number,
    sale_date: row.sale_date,
    subtotal: row.subtotal,
    discount: row.discount,
    grand_total: row.grand_total,
    total_paid: row.grand_total,
    unpaid_balance: 0,
    payment_method: row.payment_method,
    seller_name: row.user_name,
    customer_name: row.customer_name
  }, cartItems);
}

async function cancelHistorySale(saleId, receiptNum) {
  if (!API.isOnline) { alert('ሽያጭ ለመሰረዝ ኢንተርኔት ያስፈልጋል'); return; }
  const reason = await appPrompt(`ደረሰኝ #${receiptNum}ን ለመሰረዝ (እና ግብዓቶችን ወደ ክምችት ለመመለስ) ምክንያት ያስገቡ፦`, 'የሽያጭ ስረዛ / ተመላሽ');
  if (reason === null) return;
  if (!(await appConfirm(`እርግጠኛ ነዎት ደረሰኝ #${receiptNum} ይሰረዝ? ሁሉም ግብዓቶችና ክፍያዎች ወደ ነበሩበት ይመለሳሉ።`))) return;
  try {
    const res = await API.request('sales.php?action=cancel', {
      method: 'POST',
      body: JSON.stringify({ sale_id: Number(saleId), reason: reason.trim() || 'የሽያጭ ስረዛ' })
    });
    if (res && res.success) {
      alert(res.message || 'ሽያጩን ሰርዘዋል');
      fetchHistory(true);
      if (typeof loadInitialData === 'function') loadInitialData();
    } else {
      alert((res && res.error) || 'ሽያጩን መሰረዝ አልተሳካም');
    }
  } catch (err) {
    alert('ስህተት: ' + err.message);
  }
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
  if (EH.loading) { EH.pendingReset = true; return; }
  EH.loading = true;
  if (reset) { EH.rows = []; EH.offset = 0; list.innerHTML = '<p class="hist-empty">በመጫን ላይ...</p>'; }
  try {
    const r = await API.request(editsUrl(EH.offset, 50));
    if (!r || !r.success) { list.innerHTML = `<p class="hist-empty">${histEsc((r && r.error) || 'መጫን አልተሳካም')}</p>`; return; }
    EH.rows = EH.rows.concat(r.data.rows); EH.offset = EH.rows.length; EH.hasMore = !!r.data.has_more; EH.count = r.data.summary.count;
    renderEdits();
  } catch (e) { list.innerHTML = '<p class="hist-empty">ስህተት ተፈጥሯል</p>'; } finally { EH.loading = false; if (EH.pendingReset) { EH.pendingReset = false; fetchEdits(true); } }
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
  if (r.action === 'PRODUCT_CREATE') return `<div class="eh-chg">መሸጫ ዋጋ <span class="eh-new">${formatMoney(n.selling_price || 0)}</span>${(n.purchase_cost || 0) > 0 ? ` · ግዢ ዋጋ ${formatMoney(n.purchase_cost)}` : ''}</div>`;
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
    <div class="hist-meta"><span>${histDate(r.created_at)}</span><span>👤 ${histEsc(r.user_name || 'ስርዓቱ')}</span></div></div>`).join('');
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
