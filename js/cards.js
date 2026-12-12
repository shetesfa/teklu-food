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

function buildCardQrUrl(qrToken) {
  const basePath = window.location.pathname.replace(/\/[^/]*$/, '');
  return `${window.location.origin}${basePath}/card.html?token=${encodeURIComponent(qrToken)}`;
}

function extractQrToken(rawText) {
  const text = String(rawText || '').trim();
  if (!text) return '';
  try {
    if (text.startsWith('http://') || text.startsWith('https://')) {
      const u = new URL(text);
      const t = u.searchParams.get('token');
      if (t) return t.trim();
    }
  } catch (e) {}
  return text;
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
    if (msgEl) msgEl.textContent = 'የካሜራ ስካነር ላይብረሪ አልተጫነም፤ ከታች የካርድ ቁጥሩን ያስገቡ።';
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
    showPosStatus('ይህ ካርድ በሲስተሙ ውስጥ አልተገኘም', true);
    return;
  }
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
function openPrepaidPinModal(grandTotal) {
  const card = window.activePosCard;
  if (!card) {
    showPosStatus('እባክዎ መጀመሪያ የደንበኛውን QR ካርድ ይቃኙ', true);
    openPosQrScanner();
    return false;
  }
  if (card.status !== 'active') {
    showPosStatus('ይህ ካርድ ታግዷል! እባክዎ አስተዳዳሪውን ያነጋግሩ።', true);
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
    btn.textContent = 'PIN አረጋግጥ & ክፍያ ፈጽም';
  }
}

// =========================================================================
// 3. የአስተዳዳሪ የቅድመ-ክፍያ ካርዶች ገጽ (Admin Management)
// =========================================================================
async function loadPrepaidCardsPage() {
  const role = typeof currentRole === 'function' ? currentRole() : '';
  if (role !== 'admin' && role !== 'super_admin') {
    alert('ይህ ገጽ ለአስተዳዳሪ (Admin / Super Admin) ብቻ የተፈቀደ ነው');
    return;
  }

  const [cardsRes, alertsRes, txRes] = await Promise.all([
    API.request('cards.php?action=list'),
    API.request('cards.php?action=alerts&unresolved=1'),
    API.request('cards.php?action=transactions')
  ]);

  if (cardsRes && cardsRes.success) {
    window.globalPrepaidCards = cardsRes.data.cards || [];
    renderPrepaidCardsSummary();
    renderPrepaidCardsList();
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
  list.innerHTML = alerts.map((a) => `
    <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; padding:8px 0; border-bottom:1px solid #fecaca;">
      <div style="font-size:0.83rem;">
        <div style="font-weight:800; color:#991b1b;">${escHtml(a.message)}</div>
        <div style="font-size:0.75rem; color:#7f1d1d;">ቀን: ${escHtml(a.created_at)}</div>
      </div>
      <div style="display:flex; gap:6px;">
        <button class="btn btn-primary btn-sm" onclick="openUnlockCardModal(${a.card_id}, '${escHtml(a.card_number)}')">ክፈት (Unlock)</button>
        <button class="btn btn-secondary btn-sm" onclick="openReplaceCardModal(${a.card_id}, '${escHtml(a.card_number)}')">ተተኪ ስጥ</button>
      </div>
    </div>
  `).join('');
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
          ${c.status !== 'deactivated' ? `<button class="btn btn-primary btn-sm" onclick="openTopupModal(${c.id})">+ ገንዘብ ሙላ</button>` : ''}
          <button class="btn btn-secondary btn-sm" onclick="openCardDesignModal(${c.id})">PVC ካርድ / PDF</button>
          ${c.status === 'active' ? `<button class="btn btn-secondary btn-sm" style="color:#b91c1c;" onclick="blockCardPrompt(${c.id}, '${escHtml(c.card_number)}')">አግድ</button>` : ''}
          ${c.status === 'blocked' ? `<button class="btn btn-secondary btn-sm" style="color:#059669;" onclick="openUnlockCardModal(${c.id}, '${escHtml(c.card_number)}')">ክፈት</button>` : ''}
          ${c.status !== 'deactivated' ? `<button class="btn btn-secondary btn-sm" onclick="openReplaceCardModal(${c.id}, '${escHtml(c.card_number)}')">ተተኪ</button>` : ''}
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
    const isCredit = t.tx_type === 'topup' || t.tx_type === 'refund';
    const label = t.tx_type === 'topup' ? 'ገንዘብ መሙላት' : (t.tx_type === 'refund' ? 'ተመላሽ' : 'የምግብ ግዢ');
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
  const sel = document.getElementById('card-existing-customer');
  sel.innerHTML = '<option value="0">+ አዲስ ደንበኛ መዝግብ</option>';
  (globalCustomers || []).forEach((c) => {
    sel.innerHTML += `<option value="${c.id}">${escHtml(c.name)} (${escHtml(c.phone || '')})</option>`;
  });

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
  toggleNewCardCustomerFields();
  openModal('modal-create-card');
}

function toggleNewCardCustomerFields() {
  const val = parseInt(document.getElementById('card-existing-customer').value || '0');
  document.getElementById('card-new-cust-fields').style.display = val > 0 ? 'none' : 'block';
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
      customer_id: parseInt(document.getElementById('card-existing-customer').value || '0'),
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
    alert(`ካርዱ ተፈጥሯል! የካርድ ቁጥር: ${res.data.card_number}`);
    await loadPrepaidCardsPage();
    syncPrepaidCardsCache();
    if (typeof loadInitialData === 'function') loadInitialData();
  } finally {
    btn.disabled = false;
    btn.textContent = 'ካርዱን ፍጠር';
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
      notes: document.getElementById('topup-notes').value.trim() || 'የዋሌት ገንዘብ መሙያ',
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
    alert(`ገንዘቡ ተሞልቷል! አዲሱ ቀሪ ሂሳብ: ${Number(res.data.balance_after).toFixed(2)} ETB`);
    await loadPrepaidCardsPage();
    syncPrepaidCardsCache();
    if (typeof loadDashboard === 'function') loadDashboard('today');
  } finally {
    window._topupInFlight = false;
    if (btn) btn.disabled = false;
  }
}

async function blockCardPrompt(cardId, cardNumber) {
  const reason = prompt(`ካርድ ${cardNumber} ለምን ይታገድ? (ምሳሌ፡ የጠፋ ካርድ)`, 'የጠፋ ካርድ');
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
  alert('ካርዱ በተሳካ ሁኔታ ተከፍቷል');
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
  alert(`አዲስ ተተኪ ካርድ ተፈጥሯል: ${res.data.new_card_number}`);
  await loadPrepaidCardsPage();
  syncPrepaidCardsCache();
}

// =========================================================================
// 5. PVC የፕላስቲክ ካርድ ዲዛይን እና CR80 Print-Ready PDF Generator
// =========================================================================
function openCardDesignModal(cardId) {
  const card = (window.globalPrepaidCards || []).find((c) => c.id === cardId);
  if (!card) return;
  _currentDesignCard = card;

  document.getElementById('preview-card-name').textContent = card.customer_name || '';
  document.getElementById('preview-card-phone').textContent = card.customer_phone || '';
  document.getElementById('preview-card-number').textContent = card.card_number || '';

  const img = document.getElementById('preview-card-photo');
  const av = document.getElementById('preview-card-avatar');
  if (card.photo_url) {
    img.src = './' + card.photo_url;
    img.style.display = 'block';
    av.style.display = 'none';
  } else {
    img.style.display = 'none';
    av.style.display = 'flex';
    av.textContent = (card.customer_name || '?').charAt(0).toUpperCase();
  }

  const qrEl = document.getElementById('preview-card-qr');
  qrEl.innerHTML = '';
  if (typeof QRCode !== 'undefined') {
    new QRCode(qrEl, {
      text: buildCardQrUrl(card.qr_token),
      width: 66,
      height: 66,
      colorDark: '#0f172a',
      colorLight: '#ffffff',
      correctLevel: QRCode.CorrectLevel.M
    });
  }

  openModal('modal-card-design');
}

function _loadImgAsDataUrl(url) {
  return new Promise((resolve) => {
    if (!url) return resolve(null);
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      const c = document.createElement('canvas');
      c.width = img.naturalWidth;
      c.height = img.naturalHeight;
      c.getContext('2d').drawImage(img, 0, 0);
      resolve(c.toDataURL('image/jpeg', 0.92));
    };
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

async function downloadPvcCardPdf() {
  if (!_currentDesignCard) return;
  if (!window.jspdf || !window.jspdf.jsPDF) {
    alert('የPDF ላይብረሪ አልተጫነም');
    return;
  }

  const card = _currentDesignCard;
  const { jsPDF } = window.jspdf;
  // CR80 መደበኛ የፕላስቲክ ባንክ ካርድ መጠን: 85.6mm × 53.98mm
  const doc = new jsPDF({
    orientation: 'landscape',
    unit: 'mm',
    format: [85.6, 53.98]
  });

  // --- ገጽ 1: የካርዱ ፊት (Front Side) ---
  doc.setFillColor(6, 78, 59); // Deep Emerald
  doc.rect(0, 0, 85.6, 53.98, 'F');
  doc.setFillColor(5, 150, 105);
  doc.rect(0, 0, 85.6, 15, 'F');

  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10.5);
  doc.text('TEKLU FOOD HOUSE', 5, 7.5);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(6.5);
  doc.text('PREPAID MEMBERSHIP CARD', 5, 11.8);

  doc.setFillColor(255, 255, 255);
  doc.roundedRect(64, 4, 17, 6, 1.5, 1.5, 'F');
  doc.setTextColor(6, 78, 59);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(6.5);
  doc.text('PREPAID', 66.5, 8.1);

  // የደንበኛ ፎቶ
  if (card.photo_url) {
    const photoData = await _loadImgAsDataUrl('./' + card.photo_url);
    if (photoData) {
      doc.setFillColor(255, 255, 255);
      doc.roundedRect(4.5, 19.5, 19, 22, 2, 2, 'F');
      doc.addImage(photoData, 'JPEG', 5, 20, 18, 21);
    }
  } else {
    doc.setFillColor(16, 185, 129);
    doc.roundedRect(5, 20, 18, 21, 2, 2, 'F');
    doc.setTextColor(255, 255, 255);
    doc.setFontSize(14);
    doc.text((card.customer_name || '?').charAt(0).toUpperCase(), 11.5, 33);
  }

  // የደንበኛ መረጃ
  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.text(String(card.customer_name || ''), 26, 25, { maxWidth: 34 });

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.5);
  doc.setTextColor(209, 250, 229);
  doc.text(String(card.customer_phone || ''), 26, 31);

  doc.setFont('courier', 'bold');
  doc.setFontSize(8.2);
  doc.setTextColor(167, 243, 208);
  doc.text(String(card.card_number || ''), 26, 39);

  // QR ኮድ (ከ Preview canvas ወይም img)
  const qrCanvas = document.querySelector('#preview-card-qr canvas');
  const qrImg = document.querySelector('#preview-card-qr img');
  let qrDataUrl = null;
  if (qrCanvas) qrDataUrl = qrCanvas.toDataURL('image/png');
  else if (qrImg && qrImg.src) qrDataUrl = qrImg.src;

  if (qrDataUrl) {
    doc.setFillColor(255, 255, 255);
    doc.roundedRect(61.5, 19, 20, 20, 1.5, 1.5, 'F');
    doc.addImage(qrDataUrl, 'PNG', 62.5, 20, 18, 18);
  }

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(5.8);
  doc.setTextColor(167, 243, 208);
  doc.text('Scan QR to check balance with PIN | Valid at Teklu Food House', 5, 49.5);

  // --- ገጽ 2: የካርዱ ጀርባ (Back Side) ---
  doc.addPage([85.6, 53.98], 'landscape');
  doc.setFillColor(15, 23, 42);
  doc.rect(0, 0, 85.6, 53.98, 'F');
  doc.setFillColor(30, 41, 59);
  doc.rect(0, 6, 85.6, 9, 'F');

  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.text('TEKLU FOOD HOUSE - PREPAID CARD', 5, 22);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(6.5);
  doc.setTextColor(203, 213, 225);
  doc.text('1. This card is strictly PREPAID ONLY (No credit/postpaid).', 5, 28);
  doc.text('2. Keep your PIN confidential. 10 wrong PINs will block the card.', 5, 32.5);
  doc.text('3. If lost, contact Teklu Food House immediately to block & replace.', 5, 37);

  doc.setFont('courier', 'bold');
  doc.setFontSize(8);
  doc.setTextColor(52, 211, 153);
  doc.text(`CARD ID: ${card.card_number}`, 5, 47);

  doc.save(`Teklu-Card-${card.card_number}.pdf`);
}
