
// Safe string argument for inline onclick handlers: JSON-encode, then escape
// for the double-quoted HTML attribute. Prevents quote-breakout (e.g. a
// username containing ') from breaking or injecting into the handler JS.
function jsArg(v) {
  return JSON.stringify(String(v == null ? '' : v))
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/**
 * ተክሉ ምግብ ቤት (Teklu Food House)
 * የቅድመ-ክፍያ የደንበኛ ካርድ ሞጁል (POS QR Scanner, PIN Modal, Offline Wallet, Admin & PVC PDF)
 */

window.activePosCard = null;
window.globalPrepaidCards = [];
let _posQrScanner = null;
let _currentDesignCard = null;

function escHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// QR ውስጥ የሚታተመው ምስጢራዊ ቶከን ብቻ ነው (አድራሻ የለውም)፤ ማንኛውም ሰው በስልክ ካሜራ ቢቃኝ
// ፊደልና ቁጥር ብቻ ያያል። ሊከፍተው የሚችለው የPOS መተግበሪያ ውስጥ ያለው ስካነር ነው።
function buildCardQrUrl(qrToken) {
  return String(qrToken || '');
}

function extractQrToken(rawText) {
  const text = String(rawText || '').trim();
  if (!text) return '';
  let candidate = text;
  try {
    if (text.startsWith('http://') || text.startsWith('https://')) {
      const u = new URL(text);
      const t = u.searchParams.get('token');
      if (t) candidate = t.trim();
    }
  } catch (e) {}
  return /^TFHQR_[a-f0-9]{16,}$/i.test(candidate) ? candidate : '';
}

// =========================================================================
// 1. Offline Single-Device Prepaid Card Cache Sync
// =========================================================================
async function syncPrepaidCardsCache() {
  if (!API.isOnline || !API.token) return;
  try {
    const res = await API.request('cards.php?action=offline_cache');
    if (res && res.success && Array.isArray(res.data.cards)) {
      await DB.savePrepaidCards(res.data.cards);
    }
  } catch (e) {
    console.warn('Prepaid cards cache sync skipped:', e);
  }
}

async function refreshCardsAlertBadge() {
  const badge = document.getElementById('nav-cards-alert-badge');
  if (!badge) return;
  const role = typeof currentRole === 'function' ? currentRole() : '';
  if (role !== 'admin' && role !== 'super_admin') {
    badge.style.display = 'none';
    return;
  }
  if (!API.isOnline) return;
  try {
    const res = await API.request('cards.php?action=alerts&unresolved=1');
    if (res && res.success) {
      const cnt = parseInt(res.data.unresolved_count || 0);
      badge.textContent = String(cnt);
      badge.style.display = cnt > 0 ? 'inline-block' : 'none';
    }
  } catch (e) {}
}

// =========================================================================
// 2. POS QR ስካነር እና የካርድ መረጃ ማሳያ (QR Scan -> ወዲያውኑ ስም እና ቀሪ ሂሳብ)
// =========================================================================
function openPosQrScanner() {
  openModal('modal-qr-scanner');
  const msgEl = document.getElementById('pos-qr-scan-msg');
  if (msgEl) msgEl.textContent = 'ካሜራውን ወደ ደንበኛው ካርድ QR ኮድ ያቅርቡ';

  if (typeof Html5Qrcode === 'undefined') {
    if (msgEl) msgEl.textContent = 'ካሜራው አልተከፈተም፤ ከታች የካርድ ቁጥሩን ያስገቡ።';
    return;
  }

  try {
    if (_posQrScanner) {
      _posQrScanner.stop().catch(() => {});
    }
    _posQrScanner = new Html5Qrcode('pos-qr-reader');
    const camCfg = { facingMode: 'environment' };
    _posQrScanner.start(
      camCfg,
      { fps: 10, qrbox: { width: 220, height: 220 } },
      async (decodedText) => {
        const token = extractQrToken(decodedText);
        if (token) {
          await closePosQrScanner();
          await lookupPosCardByQr(token);
        }
      },
      () => {}
    ).catch(async () => {
      // የኋላ ካሜራ ካልተገኘ (ኮምፒውተር/ሌላ ስልክ) ማንኛውንም ካሜራ ሞክር
      try {
        const cams = await Html5Qrcode.getCameras();
        if (cams && cams.length > 0) {
          _posQrScanner = new Html5Qrcode('pos-qr-reader');
          await _posQrScanner.start(cams[cams.length - 1].id, { fps: 10, qrbox: { width: 220, height: 220 } },
            async (decodedText) => {
              const token = extractQrToken(decodedText);
              if (token) { await closePosQrScanner(); await lookupPosCardByQr(token); }
            }, () => {});
          return;
        }
      } catch (e2) {}
      const secure = window.isSecureContext;
      if (msgEl) msgEl.textContent = secure
        ? 'ካሜራ መክፈት አልተቻለም (ለአሳሹ የካሜራ ፈቃድ ይስጡ ወይም ከታች የካርድ ቁጥር ያስገቡ)'
        : 'ካሜራ የሚሰራው በ https ብቻ ነው፤ ከታች የካርድ ቁጥር ያስገቡ';
    });
  } catch (e) {
    if (msgEl) msgEl.textContent = 'ካሜራ አልተገኘም፤ ከታች የካርድ ቁጥር ያስገቡ።';
  }
}

async function closePosQrScanner() {
  if (_posQrScanner) {
    try {
      await _posQrScanner.stop();
    } catch (e) {}
    _posQrScanner = null;
  }
  closeModal('modal-qr-scanner');
}

async function lookupPosCardByQr(qrToken) {
  let card = null;
  if (API.isOnline) {
    const res = await API.request(`cards.php?action=lookup_qr&qr_token=${encodeURIComponent(qrToken)}`);
    if (res && res.success) {
      card = res.data.card;
    } else if (res && !res.offline) {
      showPosStatus(res.error || 'ካርዱ አልተገኘም', true);
      return;
    }
  }
  if (!card) {
    card = await DB.getPrepaidCardByQr(qrToken);
  }
  if (!card) {
    showPosStatus('ይህ ካርድ በስርዓቱ ውስጥ አልተገኘም', true);
    return;
  }
  if (typeof window.posScanCallback === 'function') { const cb = window.posScanCallback; cb(card); return; }
  if (window.splitPayActive && typeof splitAddCard === 'function') { splitAddCard(card); return; }
  setActivePosCard(card);
}

async function lookupPosCardByNumber(e) {
  e.preventDefault();
  const num = document.getElementById('pos-manual-card-num').value.trim();
  if (!num) return;

  let card = null;
  if (API.isOnline) {
    const res = await API.request(`cards.php?action=lookup_qr&card_number=${encodeURIComponent(num)}`);
    if (res && res.success) {
      card = res.data.card;
    } else if (res && !res.offline) {
      alert(res.error || 'ካርዱ አልተገኘም');
      return;
    }
  }
  if (!card) {
    card = await DB.getPrepaidCardByNumber(num);
  }
  if (!card) {
    alert('ይህ የካርድ ቁጥር አልተገኘም');
    return;
  }
  await closePosQrScanner();
  if (typeof window.posScanCallback === 'function') { const cb = window.posScanCallback; cb(card); return; }
  if (window.splitPayActive && typeof splitAddCard === 'function') { splitAddCard(card); return; }
  setActivePosCard(card);
}

function setActivePosCard(card) {
  window.activePosCard = card;
  document.getElementById('pos-prepaid-empty').style.display = 'none';
  document.getElementById('pos-prepaid-active').style.display = 'flex';
  document.getElementById('btn-pos-clear-card').style.display = 'inline-block';

  document.getElementById('pos-card-cust-name').textContent = card.customer_name || '';
  document.getElementById('pos-card-number').textContent = card.card_number || '';
  document.getElementById('pos-card-balance').textContent = `${Number(card.wallet_balance || 0).toFixed(2)} ETB`;

  const badge = document.getElementById('pos-card-status-badge');
  if (card.status === 'active') {
    badge.textContent = 'Active';
    badge.className = 'badge-tag success';
  } else {
    badge.textContent = card.status === 'blocked' ? 'BLOCKED' : 'INACTIVE';
    badge.className = 'badge-tag danger';
  }

  const img = document.getElementById('pos-card-photo');
  const av = document.getElementById('pos-card-avatar');
  if (card.photo_url) {
    img.src = './' + card.photo_url;
    img.style.display = 'block';
    av.style.display = 'none';
  } else {
    img.style.display = 'none';
    av.style.display = 'flex';
    av.textContent = (card.customer_name || '?').charAt(0).toUpperCase();
  }

  const pmSelect = document.getElementById('pos-payment-method');
  if (pmSelect) {
    pmSelect.value = 'prepaid_card';
    if (typeof togglePosPaymentDetails === 'function') togglePosPaymentDetails();
  }

  if (card.status !== 'active') {
    showPosStatus('ማስጠንቀቂያ፡ ይህ ካርድ ታግዷል! ግዢ መፈጸም አይቻልም።', true);
  } else {
    showPosStatus(`ካርድ ${card.card_number} ተመርጧል፤ ምግብ ይምረጡ።`, false);
  }
}

function clearPosPrepaidCard() {
  window.activePosCard = null;
  document.getElementById('pos-prepaid-empty').style.display = 'flex';
  document.getElementById('pos-prepaid-active').style.display = 'none';
  document.getElementById('btn-pos-clear-card').style.display = 'none';
  const pmSelect = document.getElementById('pos-payment-method');
  if (pmSelect && pmSelect.value === 'prepaid_card') {
    pmSelect.value = 'cash';
    if (typeof togglePosPaymentDetails === 'function') togglePosPaymentDetails();
  }
}

// Confirm Sale ሲጫን PIN መጠየቅ
async function refreshActivePosCard() {
  const card = window.activePosCard;
  if (!card || !API.isOnline) return card;
  try {
    const res = await API.request(`cards.php?action=lookup_qr&card_number=${encodeURIComponent(card.card_number)}`);
    if (res && res.success && res.data && res.data.card) {
      setActivePosCard(res.data.card);
      return res.data.card;
    }
  } catch (e) {}
  return card;
}

async function openPrepaidPinModal(grandTotal) {
  let card = window.activePosCard;
  if (!card) {
    showPosStatus('እባክዎ መጀመሪያ የደንበኛውን QR ካርድ ይቃኙ', true);
    openPosQrScanner();
    return false;
  }
  if (card.status !== 'active') {
    card = await refreshActivePosCard();
  }
  if (!card || card.status !== 'active') {
    showPosStatus('ይህ ካርድ ታግዷል! እባክዎ አስተዳዳሪውን ያነጋግሩ።', true);
    return false;
  }
  if (typeof checkTodayClosed === 'function' && await checkTodayClosed()) {
    showPosStatus(typeof CLOSED_DAY_MSG !== 'undefined' ? CLOSED_DAY_MSG : 'የዛሬው ሂሳብ ተዘግቷል', true);
    return false;
  }
  const bal = parseFloat(card.wallet_balance || 0);
  if (bal + 0.0001 < grandTotal) {
    showPosStatus(`በቂ ቀሪ ሂሳብ የለም! ያለው: ${bal.toFixed(2)} ETB፣ የሚያስፈልገው: ${grandTotal.toFixed(2)} ETB (ቅድመ-ክፍያ ብቻ)`, true);
    return false;
  }

  document.getElementById('pin-modal-cust-name').textContent = card.customer_name || '';
  document.getElementById('pin-modal-card-num').textContent = card.card_number || '';
  document.getElementById('pin-modal-amount').textContent = `${grandTotal.toFixed(2)} ETB`;
  document.getElementById('pos-card-pin-input').value = '';
  const errBox = document.getElementById('pos-pin-error');
  errBox.style.display = 'none';
  errBox.textContent = '';

  openModal('modal-card-pin');
  setTimeout(() => document.getElementById('pos-card-pin-input').focus(), 120);
  return true;
}

async function submitPrepaidCardPinAndSale(e) {
  e.preventDefault();
  const pin = document.getElementById('pos-card-pin-input').value.trim();
  if (!pin) return;

  const btn = document.getElementById('btn-confirm-card-pin');
  const errBox = document.getElementById('pos-pin-error');
  errBox.style.display = 'none';
  btn.disabled = true;
  btn.textContent = 'በማረጋገጥ ላይ...';

  try {
    if (typeof executePrepaidSaleWithPin === 'function') {
      const result = await executePrepaidSaleWithPin(pin);
      if (result && result.ok) {
        closeModal('modal-card-pin');
        clearPosPrepaidCard();
      } else {
        errBox.textContent = (result && result.error) ? result.error : 'ክፍያው አልተሳካም';
        errBox.style.display = 'block';
        document.getElementById('pos-card-pin-input').value = '';
        if (result && result.blocked && window.activePosCard) {
          window.activePosCard.status = 'blocked';
          setActivePosCard(window.activePosCard);
        }
      }
    }
  } finally {
    btn.disabled = false;
    btn.textContent = 'PIN ያረጋግጡ & ክፍያ ይፈጽሙ';
  }
}

// =========================================================================
// 3. የአስተዳዳሪ የቅድመ-ክፍያ ካርዶች ገጽ (Admin Management)
// =========================================================================
async function loadPrepaidCardsPage() {
  // Worker ዎችም ካርድ ማየት እና መመዝገብ ይችላሉ (Tesfa ውሳኔ Dec 20, 2026) —
  // block/unlock/replace/PIN reset እና alerts ለአስተዳዳሪ ብቻ ሆነው ይቆያሉ።
  const isAdminCardMgr = typeof currentRole === 'function' && ['super_admin', 'admin'].includes(currentRole());
  const [cardsRes, alertsRes, txRes] = await Promise.all([
    API.request('cards.php?action=list'),
    isAdminCardMgr ? API.request('cards.php?action=alerts&unresolved=1') : Promise.resolve(null),
    API.request('cards.php?action=transactions')
  ]);

  if (cardsRes && cardsRes._status === 403) {
    // ፍቃድ ከሌለ 403 አሳይቶ ወደ POS መመለስ — ባዶ ገጽ አይቀርም
    showToast('403 — ለዚህ ገጽ ፍቃድ የለዎትም', true);
    switchPage('page-pos');
    return;
  }

  if (cardsRes && cardsRes.success) {
    window.globalPrepaidCards = cardsRes.data.cards || [];
    renderPrepaidCardsSummary();
    renderPrepaidCardsList();
  } else {
    showToast((cardsRes && cardsRes.error) || 'ካርዶቹን መጫን አልተቻለም', true);
    const container = document.getElementById('prepaid-cards-list');
    if (container) container.innerHTML = '<p style="text-align:center; color:var(--danger); padding:16px;">ካርዶቹን መጫን አልተቻለም፤ እባክዎ እንደገና ይሞክሩ</p>';
  }

  if (alertsRes && alertsRes.success) {
    renderPrepaidCardAlerts(alertsRes.data.alerts || []);
    refreshCardsAlertBadge();
  }

  if (txRes && txRes.success) {
    renderPrepaidCardTransactions(txRes.data.transactions || []);
  }
}

function renderPrepaidCardsSummary() {
  const cards = window.globalPrepaidCards || [];
  let totalWal = 0;
  let activeCnt = 0;
  let blockedCnt = 0;
  const seenCust = new Set();

  cards.forEach((c) => {
    if (!seenCust.has(c.customer_id)) {
      totalWal += parseFloat(c.wallet_balance || 0);
      seenCust.add(c.customer_id);
    }
    if (c.status === 'active') activeCnt++;
    if (c.status === 'blocked') blockedCnt++;
  });

  document.getElementById('cards-total-wallet').textContent = `${totalWal.toFixed(2)} ETB`;
  document.getElementById('cards-active-count').textContent = String(activeCnt);
  document.getElementById('cards-blocked-count').textContent = String(blockedCnt);
  document.getElementById('cards-list-badge').textContent = `${cards.length} ካርዶች`;
}

function renderPrepaidCardAlerts(alerts) {
  const box = document.getElementById('cards-alerts-box');
  const list = document.getElementById('cards-alerts-list');
  if (!alerts || alerts.length === 0) {
    box.style.display = 'none';
    return;
  }
  box.style.display = 'block';
  list.innerHTML = alerts.map((a) => {
    const holderName = (a.customer_name || '').trim() || 'ስም የሌለው ካርድ';
    const isOffline = /offline/i.test(a.message || '');
    const isBlocked = a.card_status === 'blocked';
    const explain = isBlocked
      ? '10 ጊዜ የተሳሳተ PIN ሞክሯል። ካርዱ ታግዷል። እባክዎ ሰራተኛውን ይጠይቁ።'
      : (isOffline
        ? 'ከመስመር ውጭ 10 ጊዜ የተሳሳተ PIN እንደገባ መሳሪያው ሪፖርት አድርጓል። ካርዱ አልተዘጋም። እባክዎ ሰራተኛውን ይጠይቁ።'
        : '10 ጊዜ የተሳሳተ PIN ሞክሯል። ካርዱ አልተዘጋም። እባክዎ ሰራተኛውን ይጠይቁ።');
    return `
    <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; padding:8px 0; border-bottom:1px solid #fecaca;">
      <div style="font-size:0.83rem;">
        <div style="font-size:1rem; font-weight:800; color:#991b1b;">${escHtml(holderName)}</div>
        <div style="color:#7f1d1d;">${escHtml(explain)}</div>
        <div style="font-size:0.8rem; font-weight:700; color:${a.pin_reset_at ? '#166534' : '#991b1b'};">${a.pin_reset_at ? '✅ PIN ተቀይሯል (' + escHtml(a.pin_reset_at) + ')' : '⚠️ PIN ገና አልተቀየረም'}</div>
        <div style="font-size:0.75rem; color:#7f1d1d;">ካርድ: ${escHtml(a.card_number || '')} · ቀን: ${escHtml(a.created_at)}</div>
      </div>
      <div style="display:flex; gap:6px;">
        <button class="btn btn-primary btn-sm" onclick="openUnlockCardModal(${a.card_id}, ${jsArg(a.card_number)})">ይክፈቱ</button>
        <button class="btn btn-secondary btn-sm" onclick="openReplaceCardModal(${a.card_id}, ${jsArg(a.card_number)})">ተተኪ ይስጡ</button>
        <button class="btn btn-secondary btn-sm" onclick="markAlertReviewed(${a.id})">ተመልክቻለሁ</button>
      </div>
    </div>`;
  }).join('');
}


async function markAlertReviewed(alertId) {
  const res = await API.request('cards.php?action=resolve_alert', {
    method: 'POST',
    body: JSON.stringify({ alert_id: alertId })
  });
  if (!res.success) {
    alert(res.error || 'ማንቂያውን መዝጋት አልተሳካም');
    return;
  }
  await loadPrepaidCardsPage();
  refreshCardsAlertBadge();
}

function renderPrepaidCardsList() {
  const container = document.getElementById('prepaid-cards-list');
  const q = (document.getElementById('cards-search-input').value || '').toLowerCase().trim();
  const filtered = (window.globalPrepaidCards || []).filter((c) => {
    if (!q) return true;
    return (c.customer_name || '').toLowerCase().includes(q)
      || (c.customer_phone || '').toLowerCase().includes(q)
      || (c.card_number || '').toLowerCase().includes(q);
  });

  if (filtered.length === 0) {
    container.innerHTML = '<p style="text-align:center; color:var(--text-muted); padding:16px;">ምንም ካርድ አልተገኘም</p>';
    return;
  }

  container.innerHTML = filtered.map((c) => {
    const statusBadge = c.status === 'active'
      ? '<span class="badge-tag success">Active</span>'
      : (c.status === 'blocked' ? '<span class="badge-tag danger">Blocked</span>' : '<span class="badge-tag neutral">Deactivated</span>');
    const avatarHtml = c.photo_url
      ? `<img src="./${escHtml(c.photo_url)}" style="width:44px; height:44px; border-radius:50%; object-fit:cover; border:2px solid #059669;">`
      : `<div style="width:44px; height:44px; border-radius:50%; background:#059669; color:#fff; display:flex; align-items:center; justify-content:center; font-weight:800;">${escHtml((c.customer_name || '?').charAt(0).toUpperCase())}</div>`;

    return `
      <div style="border:1px solid var(--border-color); border-radius:12px; padding:10px; margin-bottom:8px; display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px;">
        <div style="display:flex; align-items:center; gap:10px;">
          ${avatarHtml}
          <div>
            <div style="font-weight:800; font-size:0.92rem;">${escHtml(c.customer_name)} ${statusBadge}</div>
            <div style="font-size:0.78rem; color:var(--text-muted);">${escHtml(c.card_number)} | ${escHtml(c.customer_phone || '')}</div>
            <div style="font-size:0.84rem; font-weight:800; color:#059669; margin-top:2px;">ቀሪ ሂሳብ: ${Number(c.wallet_balance || 0).toFixed(2)} ETB</div>
          </div>
        </div>
        <div style="display:flex; gap:6px; flex-wrap:wrap;">
          ${c.status !== 'deactivated' ? `<button class="btn btn-primary btn-sm" onclick="openTopupModal(${c.id})">+ ገንዘብ ይሙሉ</button>` : ''}
          <button class="btn btn-secondary btn-sm" onclick="openCardDesignModal(${c.id})">PVC ካርድ / PDF</button>
          ${(typeof currentRole === 'function' && ['super_admin', 'admin'].includes(currentRole())) ? `
            ${c.status === 'active' ? `<button class="btn btn-secondary btn-sm" style="color:#b91c1c;" onclick="blockCardPrompt(${c.id}, ${jsArg(c.card_number)})">አግድ</button>` : ''}
            ${c.status === 'blocked' ? `<button class="btn btn-secondary btn-sm" style="color:#059669;" onclick="openUnlockCardModal(${c.id}, ${jsArg(c.card_number)})">ይክፈቱ</button>` : ''}
            ${c.status !== 'deactivated' ? `<button class="btn btn-secondary btn-sm" onclick="openResetPinModal(${c.id}, ${jsArg(c.card_number)}, ${jsArg(c.customer_name)})">PIN ይቀይሩ</button>` : ''}
            ${c.status !== 'deactivated' ? `<button class="btn btn-secondary btn-sm" onclick="openReplaceCardModal(${c.id}, ${jsArg(c.card_number)})">ተተኪ</button>` : ''}
          ` : ''}
        </div>
      </div>
    `;
  }).join('');
}

function renderPrepaidCardTransactions(txs) {
  const container = document.getElementById('prepaid-cards-tx-list');
  if (!txs || txs.length === 0) {
    container.innerHTML = '<p style="text-align:center; color:var(--text-muted); padding:16px;">ምንም ግብይት የለም</p>';
    return;
  }
  container.innerHTML = txs.map((t) => {
    const isCredit = t.tx_type === 'topup' || t.tx_type === 'refund' || t.tx_type === 'transfer_in';
    const label = t.tx_type === 'topup' ? 'ገንዘብ መሙላት' : (t.tx_type === 'refund' ? 'ተመላሽ' : (t.tx_type === 'transfer_in' ? 'ከሌላ ካርድ ተቀበለ' : (t.tx_type === 'transfer_out' ? 'ወደ ሌላ ካርድ ላከ' : 'የምግብ ግዢ')));
    return `
      <div style="display:flex; justify-content:space-between; align-items:center; padding:8px 0; border-bottom:1px solid var(--border-color); font-size:0.82rem;">
        <div>
          <div style="font-weight:700;">${escHtml(t.customer_name)} (${escHtml(t.card_number)}) — ${label}</div>
          <div style="font-size:0.74rem; color:var(--text-muted);">
            ሰራተኛ: ${escHtml(t.cashier_name)} | ቀን: ${escHtml(t.tx_date)} ${t.receipt_number ? '| #' + escHtml(t.receipt_number) : ''}
          </div>
        </div>
        <div style="text-align:right;">
          <div style="font-weight:800; color:${isCredit ? '#059669' : '#dc2626'};">${isCredit ? '+' : '-'}${Number(t.amount).toFixed(2)} ETB</div>
          <div style="font-size:0.72rem; color:var(--text-muted);">ቀሪ: ${Number(t.balance_after).toFixed(2)}</div>
        </div>
      </div>
    `;
  }).join('');
}

// =========================================================================
// 4. Admin Modals: Create, Top-up, Block, Unlock, Replace
// =========================================================================
function openCreateCardModal() {
  const accSel = document.getElementById('card-create-account');
  accSel.innerHTML = '';
  (globalAccounts || []).forEach((a) => {
    accSel.innerHTML += `<option value="${a.id}">${escHtml(a.name_am || a.code)}</option>`;
  });

  document.getElementById('card-cust-name').value = '';
  document.getElementById('card-cust-phone').value = '';
  document.getElementById('card-cust-address').value = '';
  document.getElementById('card-cust-photo-file').value = '';
  document.getElementById('card-create-pin').value = '';
  document.getElementById('card-create-topup').value = '0';
  openModal('modal-create-card');
}

function readFileAsDataURL(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

async function handleCreatePrepaidCard(e) {
  e.preventDefault();
  const btn = document.getElementById('btn-save-new-card');
  btn.disabled = true;
  btn.textContent = 'በመፍጠር ላይ...';

  try {
    let photoUrl = '';
    const fileInput = document.getElementById('card-cust-photo-file');
    if (fileInput && fileInput.files && fileInput.files[0]) {
      const dataUrl = await readFileAsDataURL(fileInput.files[0]);
      const upRes = await API.request('cards.php?action=upload_photo', {
        method: 'POST',
        body: JSON.stringify({ image_data: dataUrl })
      });
      if (!upRes.success) {
        alert(upRes.error || 'ፎቶ መጫን አልተቻለም');
        return;
      }
      photoUrl = upRes.data.photo_url;
    }

    const payload = {
      name: document.getElementById('card-cust-name').value.trim(),
      phone: document.getElementById('card-cust-phone').value.trim(),
      address: document.getElementById('card-cust-address').value.trim(),
      photo_url: photoUrl,
      pin: document.getElementById('card-create-pin').value.trim(),
      initial_topup: parseFloat(document.getElementById('card-create-topup').value || '0'),
      account_id: parseInt(document.getElementById('card-create-account').value || '0'),
      uuid: 'ctx-' + (window.crypto && crypto.randomUUID
        ? crypto.randomUUID().replace(/-/g, '')
        : Date.now().toString(36) + Math.random().toString(36).slice(2, 12))
    };

    const res = await API.request('cards.php?action=create_card', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
    if (!res.success) {
      alert(res.error || 'ካርዱን መፍጠር አልተሳካም');
      return;
    }

    closeModal('modal-create-card');
    alert(`ካርዱን ፈጥረዋል! የካርድ ቁጥር: ${res.data.card_number}`);
    await loadPrepaidCardsPage();
    syncPrepaidCardsCache();
    if (typeof loadInitialData === 'function') loadInitialData();
  } finally {
    btn.disabled = false;
    btn.textContent = 'ካርዱን ይፍጠሩ';
  }
}

function openTopupModal(cardId) {
  const card = (window.globalPrepaidCards || []).find((c) => c.id === cardId);
  if (!card) return;
  document.getElementById('topup-card-id').value = card.id;
  document.getElementById('topup-cust-name').textContent = card.customer_name;
  document.getElementById('topup-card-num').textContent = card.card_number;
  document.getElementById('topup-amount').value = '';
  document.getElementById('topup-notes').value = '';

  const accSel = document.getElementById('topup-account-id');
  accSel.innerHTML = '';
  (globalAccounts || []).forEach((a) => {
    accSel.innerHTML += `<option value="${a.id}">${escHtml(a.name_am || a.code)}</option>`;
  });
  // One idempotency uuid per modal-open: a double-tap or retry after a
  // timeout replays the SAME uuid, so the server credits exactly once.
  window._topupUuid = 'ctx-' + (window.crypto && crypto.randomUUID
    ? crypto.randomUUID().replace(/-/g, '')
    : Date.now().toString(36) + Math.random().toString(36).slice(2, 12));
  openModal('modal-topup-card');
}

async function handleTopupCard(e) {
  e.preventDefault();
  if (window._topupInFlight) return;
  window._topupInFlight = true;
  const btn = e.submitter || document.querySelector('#modal-topup-card button[type="submit"]');
  if (btn) btn.disabled = true;
  try {
    const payload = {
      card_id: parseInt(document.getElementById('topup-card-id').value),
      amount: parseFloat(document.getElementById('topup-amount').value),
      account_id: parseInt(document.getElementById('topup-account-id').value),
      notes: document.getElementById('topup-notes').value.trim() || 'የካርድ ገንዘብ መሙያ',
      uuid: window._topupUuid || undefined
    };
    const res = await API.request('cards.php?action=topup', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
    if (!res.success) {
      alert(res.error || 'ገንዘብ መሙላት አልተሳካም');
      return;
    }
    window._topupUuid = null;
    closeModal('modal-topup-card');
    alert(`ገንዘቡን ሞልተዋል! አዲሱ ቀሪ ሂሳብ: ${Number(res.data.balance_after).toFixed(2)} ETB`);
    await loadPrepaidCardsPage();
    syncPrepaidCardsCache();
    if (typeof loadDashboard === 'function') loadDashboard('today');
  } finally {
    window._topupInFlight = false;
    if (btn) btn.disabled = false;
  }
}

async function blockCardPrompt(cardId, cardNumber) {
  const reason = await appPrompt(`ካርድ ${cardNumber} ለምን ይታገድ? (ምሳሌ፡ የጠፋ ካርድ)`, 'የጠፋ ካርድ');
  if (reason === null) return;
  const res = await API.request('cards.php?action=block', {
    method: 'POST',
    body: JSON.stringify({ card_id: cardId, reason })
  });
  if (!res.success) {
    alert(res.error || 'ካርዱን ማገድ አልተሳካም');
    return;
  }
  await loadPrepaidCardsPage();
  syncPrepaidCardsCache();
}

function openUnlockCardModal(cardId, cardNumber) {
  document.getElementById('unlock-card-id').value = cardId;
  document.getElementById('unlock-card-label').textContent = cardNumber;
  document.getElementById('unlock-new-pin').value = '';
  openModal('modal-card-unlock');
}

async function handleUnlockCard(e) {
  e.preventDefault();
  const payload = {
    card_id: parseInt(document.getElementById('unlock-card-id').value),
    new_pin: document.getElementById('unlock-new-pin').value.trim(),
    notes: document.getElementById('unlock-notes').value.trim()
  };
  const res = await API.request('cards.php?action=unlock', {
    method: 'POST',
    body: JSON.stringify(payload)
  });
  if (!res.success) {
    alert(res.error || 'ካርዱን መክፈት አልተሳካም');
    return;
  }
  closeModal('modal-card-unlock');
  alert('ካርዱን በተሳካ ሁኔታ ከፍተዋል');
  if (window.activePosCard && Number(window.activePosCard.id) === payload.card_id) {
    window.activePosCard.status = 'active';
    setActivePosCard(window.activePosCard);
  }
  await loadPrepaidCardsPage();
  syncPrepaidCardsCache();
}

function openResetPinModal(cardId, cardNumber, customerName) {
  document.getElementById('reset-pin-card-id').value = cardId;
  document.getElementById('reset-pin-card-label').textContent = `${customerName || ''} (${cardNumber})`;
  document.getElementById('reset-pin-new').value = '';
  document.getElementById('reset-pin-confirm').value = '';
  document.getElementById('reset-pin-admin-password').value = '';
  openModal('modal-card-reset-pin');
}

async function handleResetPin(e) {
  e.preventDefault();
  const newPin = document.getElementById('reset-pin-new').value.trim();
  const confirmPin = document.getElementById('reset-pin-confirm').value.trim();
  if (newPin !== confirmPin) {
    alert('አዲሱ PIN እና ማረጋገጫው አይመሳሰሉም፤ እባክዎ እንደገና ያስገቡ');
    return;
  }
  const payload = {
    card_id: parseInt(document.getElementById('reset-pin-card-id').value),
    new_pin: newPin,
    confirm_pin: confirmPin,
    admin_password: document.getElementById('reset-pin-admin-password').value
  };
  const res = await API.request('cards.php?action=reset_pin', {
    method: 'POST',
    body: JSON.stringify(payload)
  });
  if (!res.success) {
    alert(res.error || 'PIN መቀየር አልተሳካም');
    return;
  }
  closeModal('modal-card-reset-pin');
  alert('የካርዱን PIN በተሳካ ሁኔታ ቀይረዋል። ካርዱ እና ቀሪ ሂሳቡ እንዳሉ ቀርተዋል።');
  await loadPrepaidCardsPage();
  syncPrepaidCardsCache();
}

function openReplaceCardModal(cardId, cardNumber) {
  document.getElementById('replace-card-id').value = cardId;
  document.getElementById('replace-card-label').textContent = cardNumber;
  document.getElementById('replace-new-pin').value = '';
  openModal('modal-card-replace');
}

async function handleReplaceCard(e) {
  e.preventDefault();
  const payload = {
    card_id: parseInt(document.getElementById('replace-card-id').value),
    new_pin: document.getElementById('replace-new-pin').value.trim()
  };
  const res = await API.request('cards.php?action=replace', {
    method: 'POST',
    body: JSON.stringify(payload)
  });
  if (!res.success) {
    alert(res.error || 'ተተኪ ካርድ መስጠት አልተሳካም');
    return;
  }
  closeModal('modal-card-replace');
  alert(`አዲስ ተተኪ ካርድ ሰጥተዋል: ${res.data.new_card_number}`);
  await loadPrepaidCardsPage();
  syncPrepaidCardsCache();
}

// =========================================================================
// 5. PVC የፕላስቲክ ካርድ ዲዛይን እና CR80 Print-Ready PDF Generator
// =========================================================================
const CARD_PX_W = 1011; // 85.6mm @ 300dpi
const CARD_PX_H = 638;  // 53.98mm @ 300dpi
const CARD_FONT = '"Noto Sans Ethiopic","Abyssinica SIL","Nyala","Segoe UI",Roboto,Arial,sans-serif';

function _rr(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function _spaced(ctx, text, x, y, spacing, align) {
  if ('letterSpacing' in ctx) {
    ctx.letterSpacing = spacing + 'px';
    ctx.textAlign = align || 'left';
    ctx.fillText(text, x, y);
    ctx.letterSpacing = '0px';
  } else {
    ctx.textAlign = align || 'left';
    ctx.fillText(text, x, y);
  }
}

function _loadImg(url) {
  return new Promise((resolve) => {
    if (!url) return resolve(null);
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

function _makeQrCanvas(text, size) {
  return new Promise((resolve) => {
    if (typeof QRCode === 'undefined') return resolve(null);
    const holder = document.createElement('div');
    holder.style.cssText = 'position:fixed; left:-9999px; top:0;';
    document.body.appendChild(holder);
    new QRCode(holder, { text, width: size, height: size, colorDark: '#0b1220', colorLight: '#ffffff', correctLevel: QRCode.CorrectLevel.M });
    setTimeout(() => {
      const cv = holder.querySelector('canvas');
      const im = holder.querySelector('img');
      const done = (src) => { holder.remove(); resolve(src); };
      if (cv) return done(cv);
      if (im && im.complete) return done(im);
      if (im) { im.onload = () => done(im); return; }
      done(null);
    }, 60);
  });
}

// በካርዱ ጀርባ ላይ የሚታተም የድጋፍ መረጃ — እዚህ ጋር የምግብ ቤቱን እውነተኛ ስልክ/ድረ-ገጽ ያስገቡ (ባዶ ከሆነ አይታተምም)
const CARD_SUPPORT_PHONE = '';
const CARD_WEBSITE = '';

function _gold(ctx, x0, y0, x1, y1) {
  const g = ctx.createLinearGradient(x0, y0, x1, y1);
  g.addColorStop(0, '#fde68a'); g.addColorStop(0.5, '#facc15'); g.addColorStop(1, '#b8860b');
  return g;
}

function _swoosh(ctx, pts, width) {
  ctx.save();
  ctx.strokeStyle = _gold(ctx, pts[0], pts[1], pts[6], pts[7]);
  ctx.lineWidth = width; ctx.lineCap = 'round';
  ctx.beginPath(); ctx.moveTo(pts[0], pts[1]); ctx.bezierCurveTo(pts[2], pts[3], pts[4], pts[5], pts[6], pts[7]); ctx.stroke();
  ctx.restore();
}

function _leaf(ctx, x, y, s) {
  ctx.save(); ctx.translate(x, y); ctx.scale(s, s);
  ctx.fillStyle = '#4ade80';
  ctx.beginPath(); ctx.moveTo(0, 0); ctx.bezierCurveTo(-30, -10, -34, -46, -6, -62); ctx.bezierCurveTo(8, -34, 6, -12, 0, 0); ctx.fill();
  ctx.fillStyle = '#22c55e';
  ctx.beginPath(); ctx.moveTo(2, 0); ctx.bezierCurveTo(30, -8, 40, -40, 22, -58); ctx.bezierCurveTo(4, -40, 0, -16, 2, 0); ctx.fill();
  ctx.restore();
}

// ተክሉ ፉድ ሃውስ ሎጎ: ወርቃማ ጨረቃ ቀለበት + ቤት + ማንኪያና ሹካ
function _drawLogo(ctx, cx, cy, r) {
  ctx.save();
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  ctx.strokeStyle = _gold(ctx, cx - r, cy - r, cx + r, cy + r);
  ctx.lineWidth = r * 0.12;
  ctx.beginPath(); ctx.arc(cx, cy, r, Math.PI * 0.55, Math.PI * 2.1); ctx.stroke();
  // ቤት
  ctx.strokeStyle = '#ffffff'; ctx.lineWidth = r * 0.10;
  ctx.beginPath();
  ctx.moveTo(cx - r * 0.48, cy + r * 0.50); ctx.lineTo(cx - r * 0.48, cy - r * 0.02); ctx.lineTo(cx + r * 0.05, cy - r * 0.50);
  ctx.lineTo(cx + r * 0.58, cy - r * 0.02); ctx.lineTo(cx + r * 0.58, cy + r * 0.50); ctx.closePath(); ctx.stroke();
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(cx - r * 0.12, cy + r * 0.04, r * 0.16, r * 0.16);
  ctx.fillRect(cx + r * 0.10, cy + r * 0.04, r * 0.16, r * 0.16);
  ctx.fillRect(cx - r * 0.12, cy + r * 0.24, r * 0.16, r * 0.16);
  ctx.fillRect(cx + r * 0.10, cy + r * 0.24, r * 0.16, r * 0.16);
  // ማንኪያ እና ሹካ (ወርቃማ)
  ctx.fillStyle = '#facc15'; ctx.strokeStyle = '#facc15'; ctx.lineWidth = r * 0.07;
  ctx.beginPath(); ctx.ellipse(cx - r * 0.78, cy - r * 0.05, r * 0.10, r * 0.17, 0, 0, Math.PI * 2); ctx.fill();
  ctx.beginPath(); ctx.moveTo(cx - r * 0.78, cy + r * 0.10); ctx.lineTo(cx - r * 0.78, cy + r * 0.55); ctx.stroke();
  for (let k = -1; k <= 1; k++) { ctx.beginPath(); ctx.moveTo(cx - r * 0.52 + k * r * 0.07, cy - r * 0.2); ctx.lineTo(cx - r * 0.52 + k * r * 0.07, cy + r * 0.05); ctx.stroke(); }
  ctx.beginPath(); ctx.moveTo(cx - r * 0.52, cy + r * 0.05); ctx.lineTo(cx - r * 0.52, cy + r * 0.55); ctx.stroke();
  ctx.restore();
}

function _icon(ctx, kind, x, y, s) {
  ctx.save(); ctx.strokeStyle = '#facc15'; ctx.fillStyle = '#facc15'; ctx.lineWidth = s * 0.12; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  if (kind === 'qr') {
    const q = s * 0.36;
    [[0, 0], [s - q, 0], [0, s - q]].forEach(([dx, dy]) => { ctx.strokeRect(x + dx, y + dy, q, q); });
    ctx.fillRect(x + s * 0.62, y + s * 0.62, s * 0.3, s * 0.3);
  } else if (kind === 'lock') {
    _rr(ctx, x + s * 0.1, y + s * 0.42, s * 0.8, s * 0.56, s * 0.1); ctx.fill();
    ctx.beginPath(); ctx.arc(x + s * 0.5, y + s * 0.42, s * 0.26, Math.PI, 0); ctx.stroke();
  } else {
    ctx.beginPath(); ctx.arc(x + s / 2, y + s / 2, s * 0.48, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = '#064e3b'; ctx.lineWidth = s * 0.12;
    ctx.beginPath(); ctx.moveTo(x + s * 0.27, y + s * 0.52); ctx.lineTo(x + s * 0.44, y + s * 0.68); ctx.lineTo(x + s * 0.74, y + s * 0.34); ctx.stroke();
  }
  ctx.restore();
}

async function renderCardFace(card, side, rounded) {
  const W = CARD_PX_W, H = CARD_PX_H, R = rounded ? 38 : 0;
  const cv = document.createElement('canvas');
  cv.width = W; cv.height = H;
  const ctx = cv.getContext('2d');
  if (R) { _rr(ctx, 0, 0, W, H, R); ctx.clip(); }
  const bg = ctx.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, '#0b4a14'); bg.addColorStop(0.55, '#14611d'); bg.addColorStop(1, '#073d12');
  ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);
  // ለስላሳ ብርሃን
  const glow = ctx.createRadialGradient(W * 0.75, H * 0.35, 20, W * 0.75, H * 0.35, 420);
  glow.addColorStop(0, 'rgba(74,222,128,0.20)'); glow.addColorStop(1, 'rgba(74,222,128,0)');
  ctx.fillStyle = glow; ctx.fillRect(0, 0, W, H);
  const SANS = `"Segoe UI",Roboto,"Noto Sans Ethiopic","Nyala",Arial,sans-serif`;

  if (side === 'front') {
    // የምግብ ፎቶ (በቀኝ፣ ጠርዙ ይደበዝዛል)
    const food = await _loadImg('./img/card-food.jpg');
    if (food) {
      const fw = 400, fh = Math.round(400 * food.naturalHeight / food.naturalWidth), fx = W - fw + 10, fy = 236;
      const t = document.createElement('canvas'); t.width = fw; t.height = fh;
      const tc = t.getContext('2d'); tc.drawImage(food, 0, 0, fw, fh);
      tc.globalCompositeOperation = 'destination-in';
      const m = tc.createRadialGradient(fw * 0.62, fh * 0.55, fw * 0.18, fw * 0.62, fh * 0.55, fw * 0.62);
      m.addColorStop(0, 'rgba(0,0,0,1)'); m.addColorStop(0.7, 'rgba(0,0,0,1)'); m.addColorStop(1, 'rgba(0,0,0,0)');
      tc.fillStyle = m; tc.fillRect(0, 0, fw, fh);
      ctx.drawImage(t, fx, fy);
    }
    _swoosh(ctx, [W * 0.40, H * 0.80, W * 0.62, H * 0.64, W * 0.82, H * 0.50, W + 20, H * 0.46], 6);
    _swoosh(ctx, [W * 0.52, H + 10, W * 0.68, H * 0.90, W * 0.84, H * 0.84, W + 20, H * 0.82], 5);

    _drawLogo(ctx, 112, 112, 62);
    ctx.textAlign = 'left'; ctx.fillStyle = '#ffffff'; ctx.font = `800 70px ${SANS}`;
    ctx.fillText('Teklu', 206, 108);
    ctx.fillStyle = '#facc15'; ctx.font = `800 56px ${SANS}`;
    ctx.fillText('Food House', 206, 166);
    ctx.fillStyle = '#ffffff'; ctx.font = `italic 600 27px ${SANS}`;
    ctx.fillText('Good Food • Better Life', 208, 208);
    _swoosh(ctx, [206, 224, 280, 214, 360, 214, 430, 220], 4);

    // PREPAID
    _rr(ctx, W - 262, 44, 212, 62, 31);
    ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 3; ctx.stroke();
    ctx.fillStyle = '#ffffff'; ctx.font = `800 30px ${SANS}`; ctx.textAlign = 'center';
    _spaced(ctx, 'PREPAID', W - 156, 86, 2, 'center');

    // ቺፕ + contactless
    const cx = 62, cy = 262, cw = 112, ch = 84;
    _rr(ctx, cx, cy, cw, ch, 14); ctx.fillStyle = _gold(ctx, cx, cy, cx + cw, cy + ch); ctx.fill();
    ctx.strokeStyle = 'rgba(120,53,15,0.6)'; ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(cx, cy + ch / 3); ctx.lineTo(cx + cw, cy + ch / 3);
    ctx.moveTo(cx, cy + 2 * ch / 3); ctx.lineTo(cx + cw, cy + 2 * ch / 3);
    ctx.moveTo(cx + cw * 0.38, cy); ctx.lineTo(cx + cw * 0.38, cy + ch);
    ctx.moveTo(cx + cw * 0.62, cy); ctx.lineTo(cx + cw * 0.62, cy + ch);
    ctx.stroke();
    ctx.strokeStyle = '#facc15'; ctx.lineWidth = 6; ctx.lineCap = 'round';
    for (let k = 0; k < 3; k++) { ctx.beginPath(); ctx.arc(214, 304, 18 + k * 16, -Math.PI / 3, Math.PI / 3); ctx.stroke(); }

    // ቁጥር
    ctx.textAlign = 'left'; ctx.fillStyle = '#ffffff'; ctx.font = `800 58px ${SANS}`;
    ctx.shadowColor = 'rgba(0,0,0,0.4)'; ctx.shadowBlur = 8; ctx.shadowOffsetY = 3;
    _spaced(ctx, String(card.card_number || ''), 62, 424, 3, 'left');
    ctx.shadowColor = 'transparent'; ctx.shadowBlur = 0; ctx.shadowOffsetY = 0;

    ctx.fillStyle = 'rgba(255,255,255,0.85)'; ctx.font = `600 22px ${SANS}`;
    _spaced(ctx, 'CARD HOLDER · ባለካርድ', 62, 472, 1, 'left');
    ctx.fillStyle = '#ffffff'; ctx.font = `800 44px ${SANS}`;
    ctx.fillText(String(card.customer_name || '').toUpperCase().slice(0, 22), 62, 522);
    ctx.fillStyle = 'rgba(255,255,255,0.85)'; ctx.font = `500 24px ${SANS}`;
    ctx.fillText(String(card.customer_phone || ''), 62, 556);
    ctx.fillStyle = '#facc15'; ctx.font = `italic 700 30px ${SANS}`;
    ctx.fillText('Enjoy Your Delicious Experience!', 62, 604);

    // ታች-ቀኝ: የደንበኛ ፎቶ (ካለ) ወይም ቅጠል + ጽሑፍ
    const photo = card.photo_url ? await _loadImg('./' + card.photo_url) : null;
    if (photo) {
      const px = W - 84, py = 470, pr = 54;
      ctx.save(); ctx.beginPath(); ctx.arc(px, py, pr + 5, 0, Math.PI * 2); ctx.fillStyle = '#facc15'; ctx.fill();
      ctx.beginPath(); ctx.arc(px, py, pr, 0, Math.PI * 2); ctx.clip();
      const s = Math.max((pr * 2) / photo.naturalWidth, (pr * 2) / photo.naturalHeight);
      ctx.drawImage(photo, px - (photo.naturalWidth * s) / 2, py - (photo.naturalHeight * s) / 2, photo.naturalWidth * s, photo.naturalHeight * s);
      ctx.restore();
    } else {
      _leaf(ctx, W - 74, 520, 0.9);
    }
    ctx.textAlign = 'right'; ctx.fillStyle = '#ffffff'; ctx.font = `700 26px ${SANS}`;
    ctx.fillText('Teklu Food House', W - 40, 578);
    ctx.fillStyle = '#facc15'; ctx.font = `800 28px ${SANS}`;
    ctx.fillText('Prepaid Card', W - 40, 612);
  } else {
    // ጀርባ
    ctx.textAlign = 'left'; ctx.fillStyle = '#ffffff'; ctx.font = `italic 700 30px ${SANS}`;
    ctx.fillText('Teklu Food House – Fresh Taste, Always!', 56, 70);
    _leaf(ctx, W - 80, 86, 0.6);
    ctx.fillStyle = _gold(ctx, 0, 0, W, 0); ctx.fillRect(0, 98, W, 3);
    ctx.fillStyle = '#050505'; ctx.fillRect(0, 116, W, 100);
    // ፊርማ
    _rr(ctx, 56, 244, 560, 76, 14); ctx.fillStyle = '#f8fafc'; ctx.fill();
    ctx.fillStyle = '#0f3d1a'; ctx.font = `italic 700 30px ${SANS}`;
    ctx.fillText(String(card.customer_name || ''), 80, 292);
    ctx.fillStyle = '#64748b'; ctx.font = `500 15px ${SANS}`;
    ctx.fillText('AUTHORIZED SIGNATURE · ፊርማ', 80, 310);
    // 3 ደረጃዎች
    const steps = [['qr', 'Scan QR at POS', 'QR ኮዱን ያስቃኙ'], ['lock', 'Enter PIN for Payment', 'PIN ያስገቡ'], ['ok', 'Enjoy Your Purchase!', 'ይደሰቱ!']];
    steps.forEach((st, i) => {
      const yy = 352 + i * 56;
      _icon(ctx, st[0], 60, yy, 38);
      ctx.fillStyle = '#ffffff'; ctx.font = `600 29px ${SANS}`; ctx.fillText(st[1], 118, yy + 30);
      ctx.fillStyle = 'rgba(255,255,255,0.65)'; ctx.font = `500 20px ${SANS}`; ctx.fillText(st[2], 440, yy + 28);
    });
    // QR
    const qrSize = 212;
    _rr(ctx, W - 56 - qrSize - 28, 236, qrSize + 28, qrSize + 28, 20); ctx.fillStyle = '#ffffff'; ctx.fill();
    const qr = await _makeQrCanvas(buildCardQrUrl(card.qr_token), 256);
    if (qr) ctx.drawImage(qr, W - 56 - qrSize - 14, 250, qrSize, qrSize);
    ctx.fillStyle = '#ffffff'; ctx.font = `600 18px ${SANS}`; ctx.textAlign = 'center';
    ctx.fillText('ቀሪ ሂሳብ ለማየት ይቃኙ', W - 56 - (qrSize + 28) / 2, 490);
    // ግርጌ
    ctx.fillStyle = _gold(ctx, 0, 0, W, 0); ctx.fillRect(0, 528, W, 3);
    ctx.textAlign = 'left'; ctx.fillStyle = '#ffffff'; ctx.font = `600 24px ${SANS}`;
    const contact = [CARD_SUPPORT_PHONE ? 'Support: ' + CARD_SUPPORT_PHONE : '', CARD_WEBSITE].filter(Boolean).join('   |   ');
    ctx.fillText(contact || 'ካርዱ ከጠፋ ወዲያውኑ ለምግብ ቤቱ ያሳውቁ · Report a lost card immediately', 56, 568);
    ctx.fillStyle = '#facc15'; ctx.font = `700 22px "Courier New",monospace`;
    _spaced(ctx, 'ID: ' + String(card.card_number || ''), 56, 606, 2, 'left');
    ctx.textAlign = 'right'; ctx.fillStyle = '#facc15'; ctx.font = `italic 700 28px ${SANS}`;
    ctx.fillText('Good Food... Better Life!', W - 50, 604);
    _swoosh(ctx, [W * 0.45, H + 10, W * 0.62, H * 0.93, W * 0.8, H * 0.90, W + 20, H * 0.86], 5);
  }
  return cv;
}

async function openCardDesignModal(cardId) {
  const card = (window.globalPrepaidCards || []).find((c) => c.id === cardId);
  if (!card) return;
  _currentDesignCard = card;
  const wrap = document.getElementById('pvc-preview-wrap');
  wrap.innerHTML = '<div style="color:#64748b; font-size:0.85rem; padding:20px;">በመዘጋጀት ላይ...</div>';
  openModal('modal-card-design');
  const [front, back] = await Promise.all([renderCardFace(card, 'front', true), renderCardFace(card, 'back', true)]);
  wrap.innerHTML = '';
  [front, back].forEach((cv) => {
    cv.style.cssText = 'width:100%; max-width:400px; height:auto; border-radius:16px; box-shadow:0 12px 28px rgba(2,6,23,0.28);';
    wrap.appendChild(cv);
  });
}

async function downloadPvcCardPdf() {
  if (!_currentDesignCard) return;
  if (!window.jspdf || !window.jspdf.jsPDF) {
    alert('PDF ማዘጋጀት አልተቻለም');
    return;
  }
  const card = _currentDesignCard;
  const { jsPDF } = window.jspdf;
  // CR80 መደበኛ የፕላስቲክ ካርድ: 85.6mm × 53.98mm
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: [85.6, 53.98] });
  const front = await renderCardFace(card, 'front', false);
  doc.addImage(front.toDataURL('image/png'), 'PNG', 0, 0, 85.6, 53.98);
  doc.addPage([85.6, 53.98], 'landscape');
  const back = await renderCardFace(card, 'back', false);
  doc.addImage(back.toDataURL('image/png'), 'PNG', 0, 0, 85.6, 53.98);
  doc.save(`Teklu-Card-${card.card_number}.pdf`);
}


// =========================================================================
// ካርድ ወደ ካርድ ማስተላለፍ (ያለ ትዕዛዝ ለሌላ ሰው መክፈል) — ኢንተርኔት ሲኖር ብቻ
// ላኪ: ካርድ ስካን + PIN / ተቀባይ: ካርድ ስካን ብቻ
// =========================================================================
let xferState = { from: null, to: null, uuid: '' };

function openCardTransfer() {
  if (!API.isOnline) { showToast('ማስተላለፍ ኢንተርኔት ሲኖር ብቻ ይሰራል', true); return; }
  xferState = { from: null, to: null, uuid: 'xfer-' + bin2hex(8) };
  xferAllCards = null; // ሁልጊዜ አዲስ ዝርዝር ከዳታቤዝ
  renderCardTransfer();
  openModal('modal-card-transfer');
}

function closeCardTransfer() {
  window.posScanCallback = null;
  closeModal('modal-card-transfer');
}

function xferScan(which) {
  window.posScanCallback = (card) => {
    window.posScanCallback = null;
    if (!card || card.status !== 'active') { showToast('ይህ ካርድ ታግዷል ወይም አይሰራም', true); return; }
    const other = which === 'from' ? xferState.to : xferState.from;
    if (other && Number(other.id) === Number(card.id)) { showToast('ላኪ እና ተቀባይ ተመሳሳይ ካርድ መሆን አይችሉም', true); return; }
    xferState[which] = card;
    renderCardTransfer();
  };
  openPosQrScanner();
}

let xferAllCards = null;

async function xferLoadCards() {
  if (xferAllCards) return xferAllCards;
  const res = await API.request('cards.php?action=list');
  xferAllCards = (res && res.success && res.data && res.data.cards) ? res.data.cards : [];
  return xferAllCards;
}

// በስም / ስልክ / የካርድ ቁጥር መፈለግ (ስካን ሳያስፈልግ ከዳታቤዝ መምረጥ)
async function xferSearch(which, term) {
  const box = document.getElementById('xfer-results-' + which);
  if (!box) return;
  const t = String(term || '').trim().toLowerCase();
  const cards = await xferLoadCards();
  const other = which === 'from' ? xferState.to : xferState.from;
  const hits = cards.filter((c) => c.status === 'active' && (!other || Number(other.id) !== Number(c.id)) &&
    (t === '' || (c.customer_name || '').toLowerCase().includes(t) || (c.customer_phone || '').includes(t) || (c.card_number || '').toLowerCase().includes(t))).slice(0, 6);
  box.innerHTML = hits.length === 0
    ? '<div style="font-size:0.8rem; color:var(--text-muted); padding:4px;">ምንም አልተገኘም</div>'
    : hits.map((c) => `<button type="button" class="btn btn-secondary btn-sm" style="width:100%; text-align:left; margin-top:4px;" onclick="xferPick('${which}', ${c.id})">${escapeHtml(c.customer_name || '')} · ${escapeHtml(c.card_number || '')}${c.customer_phone ? ' · ' + escapeHtml(c.customer_phone) : ''}</button>`).join('');
}

async function xferPick(which, cardId) {
  const cards = await xferLoadCards();
  const card = cards.find((c) => Number(c.id) === Number(cardId));
  if (!card || card.status !== 'active') { showToast('ይህ ካርድ ታግዷል ወይም አይሰራም', true); return; }
  xferState[which] = card;
  renderCardTransfer();
}

function _xferCardBox(card, label, which) {
  if (!card) {
    if (which === 'from') {
      // ላኪ: የራሱን ካርድ ይቃኛል (ካርዱ በእጁ መኖር አለበት + PIN)
      return `<div style="border:1px dashed var(--border-color); border-radius:10px; padding:10px; margin-bottom:8px;">
        <div style="font-weight:700; font-size:0.85rem; margin-bottom:6px;">${label}</div>
        <button type="button" class="btn btn-primary btn-sm" onclick="xferScan('from')">የላኪውን ካርድ ስካን</button></div>`;
    }
    // ተቀባይ: ከዝርዝር በስም / ስልክ / ካርድ ቁጥር ይመረጣል (ስካን አያስፈልግም)
    return `<div style="border:1px dashed var(--border-color); border-radius:10px; padding:10px; margin-bottom:8px;">
      <div style="font-weight:700; font-size:0.85rem; margin-bottom:6px;">${label}</div>
      <input type="text" class="form-control" placeholder="ተቀባዩን በስም፣ ስልክ ወይም የካርድ ቁጥር ይፈልጉ..." oninput="xferSearch('to', this.value)" onfocus="xferSearch('to', ' ')" autocomplete="off">
      <div id="xfer-results-to"></div></div>`;
  }
  return `<div style="border:1px solid #a7f3d0; background:#ecfdf5; border-radius:10px; padding:10px; margin-bottom:8px; font-size:0.85rem;">
    <div style="font-weight:700;">${label}</div>
    <strong>${escapeHtml(card.customer_name || '')}</strong> · ${escapeHtml(card.card_number || '')}
    ${which === 'from' ? `<br>ቀሪ ሂሳብ: ${Number(card.wallet_balance || 0).toFixed(2)} ETB` : ''}
    <div><button type="button" class="btn btn-secondary btn-sm" style="margin-top:6px;" onclick="xferState.${which}=null; renderCardTransfer();">ይቀይሩ</button></div></div>`;
}

function renderCardTransfer() {
  const body = document.getElementById('card-transfer-body');
  if (!body) return;
  body.innerHTML = `
    ${_xferCardBox(xferState.from, '1. ላኪ (የሚከፍለው ሰው ካርዱን ይቃኛል)', 'from')}
    ${_xferCardBox(xferState.to, '2. ተቀባይ (ከዝርዝር ይምረጡ)', 'to')}
    <div class="form-group"><label class="form-label">መጠን (ETB)</label>
      <input type="number" id="xfer-amount" class="form-control" step="0.01" min="0.01" placeholder="0.00"></div>
    <div class="form-group"><label class="form-label">የላኪው PIN</label>
      <input type="password" id="xfer-pin" class="form-control" inputmode="numeric" maxlength="8" autocomplete="off" placeholder="••••" style="text-align:center; letter-spacing:0.4em;"></div>
    <div id="xfer-error" style="display:none; background:#fef2f2; color:#991b1b; border:1px solid #fecaca; padding:8px 10px; border-radius:8px; font-size:0.82rem; font-weight:700; margin-bottom:10px;"></div>
    <button type="button" id="btn-xfer-confirm" class="btn btn-primary" style="width:100%;" onclick="confirmCardTransfer()">ያስተላልፉ</button>`;
}

async function confirmCardTransfer() {
  if (window._xferInFlight) return;
  const errBox = document.getElementById('xfer-error');
  const showErr = (m) => { if (errBox) { errBox.textContent = m; errBox.style.display = 'block'; } };
  if (errBox) errBox.style.display = 'none';
  const amount = parseFloat(document.getElementById('xfer-amount').value);
  const pin = document.getElementById('xfer-pin').value.trim();
  if (!xferState.from || !xferState.to) { showErr('ሁለቱንም ካርዶች ይቃኙ'); return; }
  if (!xferState.from.qr_token) { showErr('የላኪውን ካርድ እንደገና ይቃኙ'); return; }
  if (!(amount > 0)) { showErr('መጠን ያስገቡ'); return; }
  if (!pin) { showErr('የላኪውን PIN ያስገቡ'); return; }
  if (amount > Number(xferState.from.wallet_balance || 0) + 0.0001) { showErr('በላኪው ካርድ በቂ ቀሪ ሂሳብ የለም'); return; }
  window._xferInFlight = true;
  const btn = document.getElementById('btn-xfer-confirm');
  if (btn) { btn.disabled = true; btn.textContent = 'በማስተላለፍ ላይ...'; }
  try {
    const res = await API.request('cards.php?action=transfer', {
      method: 'POST',
      body: JSON.stringify({ from_card_id: xferState.from.id, from_qr_token: xferState.from.qr_token, to_card_id: xferState.to.id, amount, pin, uuid: xferState.uuid })
    });
    if (res && res.success) {
      closeCardTransfer();
      showToast(`${amount.toFixed(2)} ETB ወደ ${res.data.receiver_name} አስተላልፈዋል`);
      if (typeof loadPrepaidCardsPage === 'function') loadPrepaidCardsPage();
    } else {
      showErr((res && res.error) || 'ማስተላለፉ አልተሳካም');
      const p = document.getElementById('xfer-pin'); if (p) p.value = '';
    }
  } catch (err) {
    showErr('ስህተት: ' + err.message);
  } finally {
    window._xferInFlight = false;
    const b2 = document.getElementById('btn-xfer-confirm');
    if (b2) { b2.disabled = false; b2.textContent = 'ያስተላልፉ'; }
  }
}
