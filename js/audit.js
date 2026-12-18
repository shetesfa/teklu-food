/**
 * ተክሉ ፉድ እና ቢዝነስ ማኔጅመንት — የእንቅስቃሴ ኦዲት ሎግ (Activity & Audit Log UI)
 */
const AUDIT = {
  preset: 'today',
  from: '',
  to: '',
  userId: '',
  actionType: '',
  rows: [],
  offset: 0,
  total: 0,
  hasMore: false,
  loading: false,
  users: [],
};

const AUDIT_ACTION_LABELS = {
  USER_LOGIN: '🔐 መግቢያ (Login)',
  USER_LOGOUT: '🚪 መውጫ (Logout)',
  PAGE_VIEW: '👁️ ገጽ መክፈት',
  SALE_CREATE: '🛒 ሽያጭ (POS)',
  SALE_CANCEL: '↩️ ሽያጭ ስረዛ',
  PURCHASE_CREATE: '📦 እቃ ርክክብ / ግዢ',
  PRODUCT_CREATE: '➕ አዲስ ምርት',
  PRODUCT_UPDATE: '✏️ ምርት ማስተካከያ',
  PRODUCT_DELETE: '🗑️ ምርት ስረዛ',
  STOCK_RECEIVE: '📥 ፈጣን እቃ መቀበያ',
  STOCK_ADJUSTMENT: '⚖️ ክምችት ማስተካከያ',
  RECIPE_SAVE: '🍲 ምግብ/ሬሲፒ ምዝገባ',
  RECIPE_DELETE: '🗑️ ሬሲፒ ስረዛ',
  EXPENSE_CREATE: '💸 ወጪ ምዝገባ',
  EXPENSE_DELETE: '🗑️ ወጪ ስረዛ',
  WITHDRAWAL_CREATE: '🏦 ገንዘብ መውጣት',
  WITHDRAWAL_DELETE: '🗑️ ገንዘብ መውጣት ስረዛ',
  CONTACT_CREATE: '👤 አዲስ አቅራቢ/ደንበኛ',
  CONTACT_UPDATE: '✏️ አቅራቢ/ደንበኛ ማስተካከያ',
  SUPPLIER_PAYMENT: '💳 የአቅራቢ ክፍያ',
  DAILY_CLOSING_LOCK: '🔒 ዕለታዊ ሂሳብ መዝጊያ',
  DAILY_CLOSING_REOPEN: '🔓 ዕለታዊ ሂሳብ ዳግም መክፈት',
  USER_CREATE: '👥 አዲስ ተጠቃሚ',
  USER_UPDATE_PERMISSIONS: '🛡️ የተጠቃሚ ሚና/ሁኔታ ለውጥ',
  USER_PASSWORD_RESET: '🔑 የይለፍ ቃል ሪሴት',
  USER_PASSWORD_CHANGE: '🔑 የራስ የይለፍ ቃል ለውጥ',
  USER_DELETE: '🗑️ ተጠቃሚ ስረዛ',
  CARD_CREATE: '🪪 አዲስ ቅድመ-ክፍያ ካርድ',
  CARD_TOPUP: '💰 የካርድ ገንዘብ መሙላት',
  CARD_BLOCK: '🚫 ካርድ ማገድ',
  CARD_AUTO_BLOCKED: '🚨 ካርድ በራስ-ሰር ታገደ',
  CARD_UNLOCK: '✅ ካርድ መክፈት',
  CARD_REPLACE: '🔄 ካርድ መተካት',
  BACKUP_EXPORT: '💾 ባክአፕ ማውረድ',
};

const PAGE_LABELS_AM = {
  'page-dashboard': 'ዳሽቦርድ',
  'page-pos': 'የሽያጭ ማዕከል (POS)',
  'page-history': 'የግብይት ታሪክ',
  'page-receiving': 'እቃ መረከቢያ',
  'page-recipes': 'ምግብ እና ሬሲፒ',
  'page-stock': 'ክምችት / ምርቶች',
  'page-withdrawals': 'ገንዘብ መውጣት',
  'page-expenses': 'ወጪዎች',
  'page-suppliers': 'አቅራቢዎች',
  'page-supplier-details': 'የአቅራቢ ሂሳብ መግለጫ',
  'page-users': 'የተጠቃሚዎች ቁጥጥር',
  'page-edit-history': 'የምርት ለውጥ ታሪክ',
  'page-prepaid-cards': 'የቅድመ-ክፍያ ካርዶች',
  'page-audit-log': 'የእንቅስቃሴ ኦዲት ሎግ',
  'page-more': 'ተጨማሪ ሞጁሎች',
};

let _lastLoggedPage = '';
let _lastLoggedAt = 0;

function logPageVisit(pageId) {
  if (!API.isOnline || !API.token || !pageId) return;
  const now = Date.now();
  if (_lastLoggedPage === pageId && now - _lastLoggedAt < 5000) return;
  _lastLoggedPage = pageId;
  _lastLoggedAt = now;
  API.request('audit.php?action=log_page', {
    method: 'POST',
    body: JSON.stringify({
      page_id: pageId,
      page_label: PAGE_LABELS_AM[pageId] || pageId,
    }),
  }).catch(() => {});
}

async function loadAuditLogPage() {
  if (!['super_admin', 'admin'].includes(currentRole())) {
    alert('የኦዲት ሎግ ገጽ ለአስተዳዳሪ እና ለዋና አስተዳዳሪ ብቻ ነው');
    return;
  }
  setAuditPreset(AUDIT.preset, null, true);
  await fetchAuditLogs(true);
}

function setAuditPreset(p, btn, silent) {
  AUDIT.preset = p;
  if (p !== 'custom' && typeof histRange === 'function') {
    [AUDIT.from, AUDIT.to] = histRange(p);
  }
  document.querySelectorAll('#audit-presets .btn').forEach((b) => b.classList.toggle('active', b.dataset.p === p));
  const f = document.getElementById('audit-from');
  const t = document.getElementById('audit-to');
  if (f) f.value = AUDIT.from;
  if (t) t.value = AUDIT.to;
  if (!silent) fetchAuditLogs(true);
}

function onAuditCustomDate() {
  AUDIT.from = document.getElementById('audit-from').value;
  AUDIT.to = document.getElementById('audit-to').value;
  AUDIT.preset = 'custom';
  document.querySelectorAll('#audit-presets .btn').forEach((b) => b.classList.toggle('active', b.dataset.p === 'custom'));
  fetchAuditLogs(true);
}

let _auditQT = null;
function onAuditSearch() {
  clearTimeout(_auditQT);
  _auditQT = setTimeout(() => fetchAuditLogs(true), 350);
}

function auditQueryUrl(offset, limit) {
  const p = new URLSearchParams({ action: 'list', limit: String(limit), offset: String(offset) });
  if (AUDIT.from) p.set('from', AUDIT.from);
  if (AUDIT.to) p.set('to', AUDIT.to);
  if (AUDIT.userId) p.set('user_id', AUDIT.userId);
  if (AUDIT.actionType) p.set('action_type', AUDIT.actionType);
  const q = (document.getElementById('audit-q')?.value || '').trim();
  if (q) p.set('q', q);
  return 'audit.php?' + p.toString();
}

function populateAuditFilters() {
  const userSel = document.getElementById('audit-user-filter');
  if (userSel && userSel.options.length <= 1 && AUDIT.users.length) {
    userSel.innerHTML = '<option value="">ሁሉም ተጠቃሚዎች</option>' +
      AUDIT.users.map((u) => `<option value="${u.id}">${escapeHtml(u.full_name)} (${escapeHtml(ROLE_LABEL[u.role] || u.role)})</option>`).join('');
  }
  const actSel = document.getElementById('audit-action-filter');
  if (actSel && actSel.options.length <= 1) {
    actSel.innerHTML = '<option value="">ሁሉም እንቅስቃሴዎች</option>' +
      Object.entries(AUDIT_ACTION_LABELS).map(([k, v]) => `<option value="${k}">${escapeHtml(v)}</option>`).join('');
  }
}

async function fetchAuditLogs(reset) {
  const list = document.getElementById('audit-list');
  if (!list) return;
  if (!API.isOnline) {
    list.innerHTML = '<p class="hist-empty">የኦዲት ሎግ ለማየት ኢንተርኔት ያስፈልጋል</p>';
    return;
  }
  if (AUDIT.loading) return;
  AUDIT.loading = true;
  if (reset) {
    AUDIT.offset = 0;
    AUDIT.rows = [];
    list.innerHTML = '<p class="hist-empty">በመጫን ላይ...</p>';
  }
  try {
    const res = await API.request(auditQueryUrl(AUDIT.offset, 100));
    if (!res || !res.success) {
      list.innerHTML = `<p class="hist-empty">${escapeHtml((res && res.error) || 'መጫን አልተሳካም')}</p>`;
      return;
    }
    AUDIT.rows = AUDIT.rows.concat(res.data.rows || []);
    AUDIT.offset = AUDIT.rows.length;
    AUDIT.total = res.data.total || 0;
    AUDIT.hasMore = !!res.data.has_more;
    if (res.data.users) AUDIT.users = res.data.users;
    populateAuditFilters();
    renderAuditLogs();
  } catch (e) {
    list.innerHTML = '<p class="hist-empty">ስህተት ተፈጥሯል</p>';
  } finally {
    AUDIT.loading = false;
  }
}

function formatAuditDetail(r) {
  if (r.action === 'PAGE_VIEW' && r.new && r.new.page_label) {
    return `የተከፈተ ገጽ: <strong>${escapeHtml(r.new.page_label)}</strong>`;
  }
  const parts = [];
  if (r.entity_type && r.entity_id) parts.push(`${escapeHtml(r.entity_type)} #${escapeHtml(r.entity_id)}`);
  if (r.new && typeof r.new === 'object') {
    const keys = Object.keys(r.new).filter((k) => !['password', 'password_hash', 'pin', 'card_pin'].includes(k)).slice(0, 4);
    keys.forEach((k) => {
      const v = r.new[k];
      if (v !== null && v !== undefined && typeof v !== 'object') {
        parts.push(`${escapeHtml(k)}: ${escapeHtml(String(v).slice(0, 60))}`);
      }
    });
  }
  return parts.join(' • ');
}

function renderAuditLogs() {
  const sumEl = document.getElementById('audit-summary');
  if (sumEl) sumEl.innerHTML = `<div class="stat-box highlight"><div class="stat-label">ጠቅላላ እንቅስቃሴዎች</div><div class="stat-value">${AUDIT.total}</div></div>`;
  const list = document.getElementById('audit-list');
  if (!AUDIT.rows.length) {
    list.innerHTML = '<p class="hist-empty">በዚህ ማጣሪያ ምንም እንቅስቃሴ አልተገኘም</p>';
    document.getElementById('audit-more').style.display = 'none';
    return;
  }
  list.innerHTML = AUDIT.rows.map((r) => {
    const isDanger = /DELETE|CANCEL|BLOCK/.test(r.action);
    const badgeCls = isDanger ? 'credit' : (r.action === 'PAGE_VIEW' ? 'neutral' : 'paid');
    const roleLbl = ROLE_LABEL[r.user_role] || r.user_role || '';
    const detail = formatAuditDetail(r);
    return `<div class="hist-row ${isDanger ? 'is-bad' : ''}">
      <div class="hist-top">
        <strong>👤 ${escapeHtml(r.user_name || 'ሲስተም')} ${roleLbl ? `<small style="color:var(--text-muted); font-weight:600;">(${escapeHtml(roleLbl)})</small>` : ''}</strong>
        <span class="badge-tag ${badgeCls}">${escapeHtml(AUDIT_ACTION_LABELS[r.action] || r.action)}</span>
      </div>
      ${detail ? `<div class="hist-items">${detail}</div>` : ''}
      <div class="hist-meta">
        <span>${typeof histDate === 'function' ? histDate(r.created_at) : escapeHtml(r.created_at)}</span>
        ${r.ip_address ? `<span>🌐 ${escapeHtml(r.ip_address)}</span>` : ''}
      </div>
    </div>`;
  }).join('');
  document.getElementById('audit-more').style.display = AUDIT.hasMore ? 'block' : 'none';
  const shown = document.getElementById('audit-shown');
  if (shown) shown.textContent = `${AUDIT.rows.length} / ${AUDIT.total}`;
}

async function exportAuditCsv() {
  if (!API.isOnline) { alert('ኢንተርኔት ያስፈልጋል'); return; }
  const res = await API.request(auditQueryUrl(0, 500));
  if (!res || !res.success) { alert('ማውረድ አልተሳካም'); return; }
  const esc = (v) => '"' + String(v ?? '').replace(/"/g, '""') + '"';
  const head = ['የኢትዮጵያ ቀን', 'ቀን', 'ተጠቃሚ', 'ሚና', 'እንቅስቃሴ', 'ዝርዝር', 'IP'];
  const lines = (res.data.rows || []).map((r) => [
    typeof ethDateTime === 'function' ? ethDateTime(r.created_at) : r.created_at,
    r.created_at,
    r.user_name || 'ሲስተም',
    ROLE_LABEL[r.user_role] || r.user_role || '',
    AUDIT_ACTION_LABELS[r.action] || r.action,
    (r.entity_type || '') + (r.entity_id ? ' #' + r.entity_id : ''),
    r.ip_address || '',
  ]);
  const csv = '\uFEFF' + [head, ...lines].map((l) => l.map(esc).join(',')).join('\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  a.download = `teklu-audit-log-${AUDIT.from || 'all'}_${AUDIT.to || 'all'}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
}
