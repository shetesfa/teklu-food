/**
 * ተክሉ ምግብ ቤት — ፈጣን ምርት መቀበያ (ዛሬ / ትናንት / ሁሉም) + የምርት ለውጥ ታሪክ
 */
const RCV = { tab: 'today', kind: 'sale', rows: [], offset: 0, hasMore: false, counts: {}, loading: false };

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

function rcvProductKind(p) {
  return typeof productKindOf === 'function' ? productKindOf(p) : (p.product_kind === 'sale' ? 'sale' : 'ingredient');
}

function setRcvKindTab(kind, btn) {
  RCV.kind = (kind === 'ingredient') ? 'ingredient' : 'sale';
  document.querySelectorAll('#rcv-kind-tabs .btn').forEach((b) => b.classList.remove('active'));
  const activeBtn = btn || document.getElementById(RCV.kind === 'sale' ? 'rcv-kind-sale' : 'rcv-kind-ingredient');
  if (activeBtn) activeBtn.classList.add('active');

  const isSale = RCV.kind === 'sale';
  const stepEl = document.getElementById('rcv-step-title');
  if (stepEl) stepEl.textContent = isSale ? '➕ የሽያጭ ምርት መቀበያ' : '➕ የግብዓት ጥሬ እቃ መቀበያ';
  const addBtn = document.getElementById('rcv-btn-new-product');
  if (addBtn) addBtn.textContent = isSale ? '+ አዲስ የሽያጭ ምርት ጨምር' : '+ አዲስ ግብዓት ጨምር';
  const lbl = document.getElementById('rcv-product-label');
  if (lbl) lbl.textContent = isSale ? 'የሽያጭ ምርት ስም (ይምረጡ ወይም ይጻፉ)' : 'የግብዓት ጥሬ እቃ ስም (ይምረጡ ወይም ይጻፉ)';
  const inp = document.getElementById('rcv-product');
  if (inp) {
    inp.value = '';
    inp.placeholder = isSale ? 'ምሳሌ: ብስኩት፣ የታሸገ ውሃ...' : 'ምሳሌ: ጤፍ፣ ቀይ ሽንኩርት፣ ዘይት...';
  }
  const sellWrap = document.getElementById('rcv-sell-price-wrap');
  if (sellWrap) sellWrap.style.display = isSale ? 'block' : 'none';
  const newUnit = document.getElementById('rcv-new-unit');
  if (newUnit) newUnit.value = isSale ? 'piece' : 'kg';
  const newCat = document.getElementById('rcv-new-cat');
  if (newCat && typeof globalCategories !== 'undefined') {
    const cats = (globalCategories || []).filter((c) => c.type === 'product');
    newCat.innerHTML = cats.map((c) => `<option value="${c.id}">${escapeHtml(c.name_am)}</option>`).join('');
    const preset = isSale ? '2' : '1';
    if ([...newCat.options].some((o) => o.value === preset)) newCat.value = preset;
  }
  rcvRefreshProductList();
  rcvOnProduct();
}

function rcvRefreshProductList() {
  const all = globalProducts || [];
  const saleList = all.filter((p) => rcvProductKind(p) === 'sale' && p.category_id !== 4);
  const ingList = all.filter((p) => rcvProductKind(p) === 'ingredient');
  const sc = document.getElementById('rcv-kind-sale-count');
  if (sc) sc.textContent = saleList.length;
  const ic = document.getElementById('rcv-kind-ing-count');
  if (ic) ic.textContent = ingList.length;

  const list = RCV.kind === 'sale' ? saleList : ingList;
  const dl = document.getElementById('rcv-product-list');
  if (dl) dl.innerHTML = list.map((p) => `<option value="${escapeHtml(p.name_am)}"></option>`).join('');
}

function openNewProductFromReceiving() {
  if (typeof setStockKindTab === 'function') {
    stockKindTab = RCV.kind;
  }
  if (typeof openNewProductModal === 'function') {
    openNewProductModal();
  }
}

function initQuickReceive() {
  const whoDl = document.getElementById('rcv-who-list');
  if (whoDl && typeof globalSuppliers !== 'undefined') {
    whoDl.innerHTML = (globalSuppliers || []).map((s) => `<option value="${escapeHtml(s.name)}"></option>`).join('');
  }
  const accSel = document.getElementById('rcv-account');
  if (accSel && typeof globalAccounts !== 'undefined') {
    accSel.innerHTML = (globalAccounts || []).map((a) => `<option value="${a.id}">${escapeHtml(a.name_am)} (${formatMoney(a.current_balance)})</option>`).join('');
  }
  setRcvKindTab(RCV.kind || 'sale');
  rcvResetPaidManual();
  rcvOnSourceChange();
  rcvCalcTotals(true);
  loadRcvCounts();
  setRcvTab(RCV.tab, document.querySelector(`#rcv-tabs [data-t="${RCV.tab}"]`));
}

function rcvFindProduct() {
  const v = (document.getElementById('rcv-product').value || '').trim().toLowerCase();
  if (!v) return null;
  const matches = (globalProducts || []).filter((p) => (p.name_am || '').toLowerCase() === v || (p.name_en || '').toLowerCase() === v);
  if (!matches.length) return null;
  // የአሁኑን ክፍል (የሽያጭ/ግብዓት) ምርት ቀዳሚ አድርግ
  return matches.find((p) => rcvProductKind(p) === RCV.kind) || matches[0];
}

function rcvPaidEdited() {
  const paidEl = document.getElementById('rcv-paid');
  if (paidEl) paidEl.dataset.manual = '1';
  rcvCalcTotals(false);
}

function rcvResetPaidManual() {
  const paidEl = document.getElementById('rcv-paid');
  if (paidEl) paidEl.dataset.manual = '';
}

function rcvSelectedAccount() {
  const id = parseInt(document.getElementById('rcv-account')?.value || '0', 10);
  if (!id || typeof globalAccounts === 'undefined') return null;
  return (globalAccounts || []).find((a) => parseInt(a.id, 10) === id) || null;
}

function rcvFindRecipe(p) {
  if (!p || typeof globalFoodRecipes === 'undefined') return null;
  return (globalFoodRecipes || []).find((f) => parseInt(f.id, 10) === parseInt(p.id, 10) && Array.isArray(f.ingredients) && f.ingredients.length > 0) || null;
}

function rcvToggleUseRecipe() {
  const p = rcvFindProduct();
  const rcp = rcvFindRecipe(p);
  const chk = document.getElementById('rcv-use-recipe');
  const prev = document.getElementById('rcv-produce-preview');
  const qty = parseFloat(document.getElementById('rcv-qty')?.value) || 0;
  if (!prev) return;
  if (chk && chk.checked && rcp) {
    if (qty > 0) {
      prev.textContent = 'የሚቀነስ ግብዓት: ' + rcp.ingredients.map((i) => `${i.ingredient_name_am} -${(qty * parseFloat(i.quantity_needed)).toFixed(2)} ${i.unit}`).join(', ');
    } else {
      prev.textContent = 'ግብዓት: ' + rcp.ingredients.map((i) => `${i.ingredient_name_am} (${i.quantity_needed} ${i.unit}/1)`).join(', ');
    }
  } else {
    prev.textContent = rcp ? 'ይህን ከመረጡ የተጋገረው ከራስዎ ጥሬ እቃ ተቀንሶ ይመዘገባል' : '';
  }
}

function rcvOnProduct() {
  const val = (document.getElementById('rcv-product')?.value || '').trim();
  const p = rcvFindProduct();
  const newBox = document.getElementById('rcv-new-prod-box');
  if (newBox) newBox.style.display = (val.length > 0 && !p) ? 'block' : 'none';
  const rcp = rcvFindRecipe(p);
  const prodBox = document.getElementById('rcv-produce-box');
  const chk = document.getElementById('rcv-use-recipe');
  // መጋገር ለግብዓት ምርቶች ብቻ — የሚሸጥ ምግብ (ፍርፍር) በሽያጭ ጊዜ ይቀንሳል
  const canProduce = !!(rcp && p && rcvProductKind(p) === 'ingredient');
  if (prodBox) prodBox.style.display = canProduce ? 'block' : 'none';
  if (chk && !canProduce) chk.checked = false;
  rcvToggleUseRecipe();
  document.getElementById('rcv-unit-label').textContent = p ? `(${p.unit})` : '';
  const otherKind = p && rcvProductKind(p) !== RCV.kind;
  document.getElementById('rcv-stock-hint').textContent = p
    ? `አሁን ያለ ክምችት: ${p.total_stock} ${p.unit}` + (otherKind ? ' — ⚠️ ይህ ምርት በሌላው ክፍል ውስጥ አለ፤ መቀበያው በዚያ ምርት ላይ ይመዘገባል' : '')
    : (val.length > 0 ? 'አዲስ ምርት — ከታች ዋጋና መለኪያውን አስገብተው መቀበል ይችላሉ' : '');
  const spEl = document.getElementById('rcv-sell-price');
  if (spEl) {
    // ነባር ምርት: የመሸጫ ዋጋ እዚህ አይቀየርም (በክምችት ማስተካከያ ብቻ)
    spEl.readOnly = !!p;
    spEl.title = p ? 'ነባር ምርት — የመሸጫ ዋጋ በክምችት ገጽ ላይ ይቀየራል' : '';
  }
  if (p) {
    const bp = document.getElementById('rcv-buy-price');
    const sp = document.getElementById('rcv-sell-price');
    if (bp && (+bp.value === 0 || bp.dataset.autofill === '1')) {
      bp.value = p.purchase_cost || 0;
      bp.dataset.autofill = '1';
    }
    if (sp && (+sp.value === 0 || sp.dataset.autofill === '1')) {
      sp.value = p.selling_price || 0;
      sp.dataset.autofill = '1';
    }
    rcvCalcTotals(true);
  }
}

function rcvOnSourceChange() {
  const src = document.getElementById('rcv-source')?.value || 'purchase';
  const cusWrap = document.getElementById('rcv-custom-wrap');
  const cusInp = document.getElementById('rcv-custom');
  if (cusWrap) cusWrap.style.display = src === 'purchase' ? 'block' : 'none';
  if (cusInp) cusInp.required = (src === 'purchase');
}

function rcvCalcTotals(syncPaid) {
  const qty = parseFloat(document.getElementById('rcv-qty')?.value) || 0;
  const price = parseFloat(document.getElementById('rcv-buy-price')?.value) || 0;
  const total = Math.round(qty * price * 100) / 100;
  const paidEl = document.getElementById('rcv-paid');
  // ተጠቃሚው የተከፈለውን በእጅ ካስገባ በኋላ በራስ-ሰር አትቀይር
  if (syncPaid && paidEl && paidEl.dataset.manual !== '1') paidEl.value = total;
  const paid = Math.min(total, Math.max(0, parseFloat(paidEl?.value) || 0));
  const unpaid = Math.max(0, Math.round((total - paid) * 100) / 100);
  const gtEl = document.getElementById('rcv-grand-total');
  const upEl = document.getElementById('rcv-unpaid-total');
  if (gtEl) gtEl.textContent = formatMoney(total);
  if (upEl) upEl.textContent = formatMoney(unpaid);
  const accWrap = document.getElementById('rcv-account-wrap');
  if (accWrap) accWrap.style.display = paid > 0 ? 'block' : 'none';
  const warnEl = document.getElementById('rcv-balance-warn');
  if (warnEl) {
    const acc = rcvSelectedAccount();
    const bal = acc ? (parseFloat(acc.current_balance) || 0) : null;
    if (paid > 0 && bal !== null && paid > bal + 0.001) {
      warnEl.style.display = 'block';
      warnEl.textContent = `⚠️ የተከፈለው (${formatMoney(paid)}) ከአካውንቱ ቀሪ ገንዘብ (${formatMoney(bal)}) ይበልጣል — አካውንቱ ወደ አሉታዊ ይሄዳል`;
    } else {
      warnEl.style.display = 'none';
      warnEl.textContent = '';
    }
  }
  rcvToggleUseRecipe();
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
  const q = (document.getElementById('rcv-filter-who')?.value || '').trim().toLowerCase();
  const filtered = q
    ? RCV.rows.filter((r) => {
        const hay = `${r.product_name || ''} ${r.reason || ''} ${r.user_name || ''}`.toLowerCase();
        return hay.includes(q);
      })
    : RCV.rows;

  if (!filtered.length) {
    list.innerHTML = `<div class="hist-empty">📦<br>${q ? 'በዚህ ስም የተገኘ መዝገብ የለም' : (RCV.tab === 'today' ? 'ዛሬ ምንም አልተመዘገበም' : RCV.tab === 'yesterday' ? 'ትናንት ምንም አልተመዘገበም' : 'ምንም መዝገብ የለም')}</div>`;
    document.getElementById('rcv-log-more').style.display = 'none'; return;
  }
  list.innerHTML = '<div class="rcv-table">' + filtered.map((r) => {
    const src = rcvSourceOf(r.reason) || (r.movement_type === 'purchase' ? 'የተገዛ' : HIST_MOVE[r.movement_type] || '');
    return `<div class="rcv-row">
      <div class="rcv-main"><strong>${escapeHtml(r.product_name)}</strong>
        <span class="hist-amt" style="color:var(--primary)">+${r.quantity} ${escapeHtml(r.unit || '')}</span></div>
      <div class="hist-meta"><span>${histDate(r.created_at)}</span>
        ${src ? `<span class="badge-tag neutral">${escapeHtml(src)}</span>` : ''}
        <span>👤 ${escapeHtml(r.user_name)}</span></div>
      ${r.reason && r.movement_type === 'adjustment' ? `<div class="rec-note">📝 ${escapeHtml(String(r.reason).replace(/^ተቀብሎ · ምንጭ: [^·]*(· )?/, ''))}</div>` : ''}
    </div>`;
  }).join('') + '</div>';
  document.getElementById('rcv-log-more').style.display = (!q && RCV.hasMore) ? 'block' : 'none';
}

async function handleQuickReceive(e) {
  e.preventDefault();
  const prodName = (document.getElementById('rcv-product').value || '').trim();
  if (!prodName) { alert('የምርቱን ስም ያስገቡ'); return; }
  const qty = parseFloat(document.getElementById('rcv-qty').value);
  const buyPrice = parseFloat(document.getElementById('rcv-buy-price')?.value) || 0;
  const sellPrice = parseFloat(document.getElementById('rcv-sell-price')?.value) || 0;
  const source = document.getElementById('rcv-source').value;
  const customSrc = (document.getElementById('rcv-custom')?.value || '').trim();
  const total = Math.round(qty * buyPrice * 100) / 100;
  const paid = parseFloat(document.getElementById('rcv-paid')?.value) || 0;
  const unpaid = Math.max(0, Math.round((total - paid) * 100) / 100);
  const accountId = document.getElementById('rcv-account')?.value || '';
  const notes = (document.getElementById('rcv-notes')?.value || '').trim();

  const useRecipeChk = !!document.getElementById('rcv-use-recipe')?.checked;
  if (!(qty > 0) || !source) { alert('ብዛትና ምንጭ ያስገቡ'); return; }
  if (!useRecipeChk && source === 'purchase' && !customSrc) { alert('ከማን / ከየት እንደተገዛ ስም ይጻፉ'); return; }
  if (paid > total + 0.01) { alert('የተከፈለው ገንዘብ ከጠቅላላው ዋጋ መብለጥ የለበትም'); return; }
  if (paid > 0 && !accountId) { alert('የተከፈለበትን አካውንት ይምረጡ'); return; }
  const selAcc = rcvSelectedAccount();
  if (paid > 0 && selAcc && paid > (parseFloat(selAcc.current_balance) || 0) + 0.001) {
    const ok = await appConfirm(`የተከፈለው (${formatMoney(paid)}) ከ${selAcc.name_am} ቀሪ ገንዘብ (${formatMoney(selAcc.current_balance)}) ይበልጣል። አካውንቱ ወደ አሉታዊ ይሄዳል። መቀጠል ይፈልጋሉ?`);
    if (!ok) return;
  }
  if (!API.isOnline) { alert('ምርት ለመቀበል ኢንተርኔት ያስፈልጋል። ኢንተርኔት ሲመጣ እንደገና ይሞክሩ።'); return; }

  const btn = document.getElementById('rcv-submit');
  if (btn.disabled) return;
  btn.disabled = true;
  try {
    let p = rcvFindProduct();
    const useRecipe = document.getElementById('rcv-use-recipe')?.checked && rcvFindRecipe(p) && p && rcvProductKind(p) === 'ingredient';
    if (useRecipe && p) {
      const prodRes = await API.request('recipes.php?action=produce', {
        method: 'POST',
        body: JSON.stringify({ product_id: parseInt(p.id), quantity_produced: qty, notes }),
      });
      if (prodRes && prodRes.success) {
        document.getElementById('rcv-form').reset();
        rcvResetPaidManual();
        rcvOnSourceChange();
        rcvCalcTotals(true);
        await loadInitialData();
        initQuickReceive();
        alert(`✔ ${p.name_am}: ${qty} ${p.unit} ተመዝግቧል — ግብዓቱ በራሱ ከክምችት ተቀንሷል!`);
      } else {
        alert((prodRes && prodRes.error) || 'ማዘጋጀት አልተሳካም');
      }
      return;
    }
    if (!p) {
      if (RCV.kind === 'sale' && sellPrice <= 0) {
        alert('አዲስ የሽያጭ ምርት ስለሆነ የመሸጫ ዋጋ ያስገቡ');
        btn.disabled = false;
        return;
      }
      const createRes = await API.request('products.php?action=create', {
        method: 'POST',
        body: JSON.stringify({
          name_am: prodName,
          name_en: prodName,
          category_id: parseInt(document.getElementById('rcv-new-cat')?.value) || (RCV.kind === 'sale' ? 2 : 1),
          unit: document.getElementById('rcv-new-unit')?.value || (RCV.kind === 'sale' ? 'piece' : 'kg'),
          purchase_cost: buyPrice,
          selling_price: RCV.kind === 'sale' ? sellPrice : 0,
          product_kind: RCV.kind,
          opening_stock: 0,
          min_stock_level: 0,
        }),
      });
      if (!createRes || !createRes.success) {
        alert((createRes && createRes.error) || 'አዲሱን ምርት መመዝገብ አልተሳካም');
        btn.disabled = false;
        return;
      }
      await loadInitialData();
      p = (globalProducts || []).find((x) => (x.name_am || '').toLowerCase() === prodName.toLowerCase());
      if (!p) { alert('ምርቱ ተፈጥሯል ግን መለየት አልተቻለም'); btn.disabled = false; return; }
    }

    const srcLabel = source === 'farm' ? 'ከፋርም የተላከ' : `የተገዛ (${customSrc})`;
    const fullNote = [srcLabel, notes].filter(Boolean).join(' · ');
    // አቅራቢውን በስም አዛምድ — የፋርም አቅራቢም ጭምር (ድግግሞሽ እንዳይፈጠር)
    const supName = source === 'purchase' ? customSrc : (unpaid > 0 ? 'ከፋርም የተላከ' : '');
    const matchedSup = (supName && typeof globalSuppliers !== 'undefined')
      ? (globalSuppliers || []).find((s) => (s.name || '').trim().toLowerCase() === supName.toLowerCase())
      : null;

    const payload = {
      uuid: 'pur-' + bin2hex(8),
      supplier_id: matchedSup ? parseInt(matchedSup.id) : null,
      new_supplier_name: (!matchedSup && supName) ? supName : null,
      items: [{ product_id: parseInt(p.id), quantity: qty, unit_price: buyPrice }],
      additional_cost: 0,
      paid_amount: paid,
      payment_account_id: paid > 0 ? parseInt(accountId) : null,
      notes: fullNote,
    };

    const res = await API.request('purchases.php?action=create', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    if (res && res.success) {
      document.getElementById('rcv-form').reset();
      rcvResetPaidManual();
      rcvOnSourceChange();
      rcvCalcTotals(true);
      await loadInitialData();
      initQuickReceive();
      alert(`✔ ${p.name_am}: ${qty} ${p.unit} ተቀብሏል (ጠቅላላ: ${formatMoney(total)} | የተከፈለ: ${formatMoney(paid)} | ቀሪ ዕዳ: ${formatMoney(unpaid)})`);
    } else {
      alert((res && res.error) || 'መቀበል አልተሳካም');
    }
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
