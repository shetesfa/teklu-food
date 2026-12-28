/**
 * ተክሉ ምግብ ቤት — የኤስኤምኤስ ማሳወቂያ (አስተዳዳሪ ገጽ + ዳራ ማንቃት)
 * መልዕክት ከካርድ እንቅስቃሴ በሰርቨሩ ይዘጋጃል፤ ይህ ፋይል ሰርቨሩን በየ45 ሰከንዱ ያነቃል (tick)
 * እና የአስተዳዳሪውን ዝርዝር ያሳያል። ሽያጭን በፍጹም አይነካም።
 */
const SMS_STATUS_LABELS = {
  preview: '👁 ቅድመ-እይታ (አልተላከም)',
  pending: '⏳ ሊላክ ነው',
  sending: '📤 በመላክ ላይ',
  sent: '✅ ተልኳል',
  failed: '❌ አልተላከም',
  skipped: '⏭ ተዘሏል',
};
let _smsFilter = '';

function smsTick() {
  try {
    if (typeof API === 'undefined' || !API.token || !API.isOnline || document.hidden) return;
    API.request('sms.php?action=tick').catch(() => {});
  } catch (e) { /* ሽያጭን አያስተጓጉልም */ }
}
setInterval(smsTick, 45000);
setTimeout(smsTick, 8000);

function smsSetFilter(status) {
  _smsFilter = status || '';
  loadSmsPanel();
}

async function loadSmsPanel() {
  const box = document.getElementById('sms-panel-body');
  if (!box) return;
  box.innerHTML = '<p style="color:var(--text-secondary);">በመጫን ላይ…</p>';
  try {
    const res = await API.request('sms.php?action=list' + (_smsFilter ? '&status=' + encodeURIComponent(_smsFilter) : ''));
    if (!res || !res.success) {
      box.innerHTML = '<p style="color:var(--danger);">' + escapeHtml((res && res.error) || 'መጫን አልተቻለም') + '</p>';
      return;
    }
    const d = res.data;
    if (!d.tables_ready) {
      box.innerHTML = '<div class="card" style="background:#fff7e6;border:1px solid #f0c36d;padding:12px;">የኤስኤምኤስ ሠንጠረዥ ገና አልተፈጠረም። የዳታቤዝ ስክሪፕቱን (007_sms_notifications.sql) አንድ ጊዜ ያስኪዱ።</div>';
      return;
    }
    const c = d.counts || {};
    const n = (k) => (c[k] ? c[k].count : 0);
    const partsOf = (k) => (c[k] ? (c[k].parts || 0) : 0);
    const partsWaiting = partsOf('preview') + partsOf('pending') + partsOf('sending');
    const partsSent = partsOf('sent');
    const mode = d.live
      ? '<b style="color:var(--success);">🟢 ቀጥታ — መልዕክቶች ይላካሉ</b>'
      : '<b style="color:#b26a00;">🟡 ሙከራ — መልዕክት አይላክም</b> (ደንበኛው የሚቀበለውን ጽሑፍ ብቻ ያሳያል)';
    const chips = ['', 'preview', 'pending', 'sending', 'sent', 'failed', 'skipped'].map((k) => {
      const label = k ? (SMS_STATUS_LABELS[k] + ' ' + n(k)) : 'ሁሉም';
      const active = (_smsFilter === k);
      return '<button type="button" class="btn btn-sm ' + (active ? 'btn-primary' : 'btn-secondary') + '" onclick="smsSetFilter(\'' + k + '\')">' + label + '</button>';
    }).join(' ');
    const rows = (d.rows || []).map((r) => {
      return '<div class="card" style="padding:10px;margin-bottom:8px;">'
        + '<div style="display:flex;justify-content:space-between;gap:8px;font-size:0.78rem;color:var(--text-secondary);">'
        + '<span>' + escapeHtml(typeof ethDateTime === 'function' ? ethDateTime(r.created_at) : (r.created_at || '')) + '</span><span>' + escapeHtml(SMS_STATUS_LABELS[r.status] || r.status || '') + '</span></div>'
        + '<div style="margin:6px 0;font-size:0.95rem;line-height:1.45;">' + escapeHtml(r.message || '—') + '</div>'
        + '<div style="font-size:0.78rem;color:var(--text-secondary);">'
        + escapeHtml(r.customer_name || '') + (r.phone_masked ? ' · ' + escapeHtml(r.phone_masked) : '')
        + (r.parts ? ' · ' + r.parts + ' ኤስኤምኤስ' : '')
        + (r.last_error ? ' · ' + escapeHtml(r.last_error) : '') + '</div></div>';
    }).join('');
    box.innerHTML =
      '<p style="font-size:0.85rem;margin-bottom:8px;">' + mode + '</p>'
      + '<p style="font-size:0.78rem;color:var(--text-secondary);margin-bottom:10px;">ሊላክ/ቅድመ-እይታ ' + partsWaiting + ' ኤስኤምኤስ ክፍል · የተላከ ' + partsSent + ' ክፍል (አማርኛ መልዕክት በአንድ ክፍል እስከ 70 ፊደል፤ ረጅም መልዕክት 2 ክፍል ሊሆን ይችላል)። ስልክ ቁጥር ከሌለው ካርድ መልዕክት አይላክም — «ተዘሏል» ይላል።</p>'
      + '<div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:12px;">' + chips + '</div>'
      + (rows || '<p style="color:var(--text-secondary);">እስካሁን ምንም መልዕክት የለም። የካርድ ክፍያ ወይም ብር መሙላት ሲኖር እዚህ ይታያል።</p>');
  } catch (e) {
    box.innerHTML = '<p style="color:var(--danger);">መጫን አልተቻለም</p>';
  }
}
