/**
 * ተክሉ ፉድ እና ቢዝነስ ማኔጅመንት (Teklu Food & Business Management)
 * ዋና የተጠቃሚ በይነገጽ ቁጥጥር ሞተር (App Controller)
 */

// ግሎባል ተለዋዋጮች
let globalProducts = [];
let globalCategories = [];
let globalAccounts = [];
let globalSuppliers = [];
let globalCustomers = [];
let globalFoodRecipes = [];

// prod-v12: የሽያጭ ምርት (sale) እና የግብዓት ጥሬ እቃ (ingredient) መለያየት
let stockKindTab = 'sale';
function productKindOf(p) {
  if (p && (p.product_kind === 'sale' || p.product_kind === 'ingredient')) return p.product_kind;
  // የድሮ cached ረድፎች kind የላቸውም — በመሸጫ ዋጋ ይለያሉ
  return ((parseFloat(p && p.selling_price) || 0) > 0) ? 'sale' : 'ingredient';
}

// prod-v14: ሬሲፒ ያለው ምግብ ምድቡ ምንም ይሁን በሽያጭ ጊዜ ይዘጋጃል — ክምችት 0
// ስለሆነ POS መከልከል የለበትም (ፍርፍር በምድብ 2 ተመዝግቦ POS ላይ ተከልክሎ ነበር)
// ክምችት የሚከታተል ምርት ነው? (ቀላል አሰራር: ነባሪ አይከታተልም)
function isStockTracked(p) {
  return !!p && parseInt(p.track_stock, 10) === 1;
}

function isRecipeDish(p) {
  if (!p) return false;
  if (parseInt(p.category_id, 10) === 4) return true;
  if (parseInt(p.has_recipe, 10) === 1) return true;
  // offline/cached ረድፎች has_recipe ላይኖራቸው ይችላል — ከሬሲፒ ዝርዝሩ አረጋግጥ
  return (globalFoodRecipes || []).some((f) => parseInt(f.id, 10) === parseInt(p.id, 10) && (f.ingredients || []).length > 0);
}
let globalAvailableIngredients = []; // from recipes.php list (raw materials + current stock)
let globalExpenseCategories = []; // from expenses.php list (type='expense')
let productsLoadError = false; // products.php list failed — lists show an error, not a fake "0"
let initialDataLoading = true; // true until the first loadInitialData() finishes
let initialServerSyncPending = false; // online boot: hold local render until first server fetch settles (no stale seed flash)
let globalCart = []; // [{product, quantity}]
let currentSupplierStatementData = null;

// 1. መተግበሪያውን ማስነሳት (App Initialization)
// ከQR ካርድ ገጽ (card.html) ለገባ ሠራተኛ የመጣ ቶከን — ካርዱን በPOS ውስጥ ይከፍታል
function captureScanParam() {
  try {
    const t = new URLSearchParams(location.search).get('scan');
    if (t) {
      sessionStorage.setItem('teklu_pending_scan', t);
      history.replaceState(null, '', location.pathname);
    }
  } catch (e) {}
}
async function handlePendingScan() {
  let t = '';
  try { t = sessionStorage.getItem('teklu_pending_scan') || ''; sessionStorage.removeItem('teklu_pending_scan'); } catch (e) {}
  if (!t || typeof lookupPosCardByQr !== 'function') return;
  switchPage('page-pos');
  await lookupPosCardByQr(t);
}

window.addEventListener('DOMContentLoaded', async () => {
  captureScanParam();
  API.init();
  I18N.applyTranslations();

  // የመግቢያ ገጹ መጀመሪያውኑ active ስለሆነ ትክክለኛ session እስኪረጋገጥ ድረስ ወደ ውስጥ አይገባም (Zero-Flash Login)
  if (!API.token) {
    const cached = await DB.getCachedAuth();
    if (cached && cached.token && cached.user) {
      API.token = cached.token;
      API.user = cached.user;
    } else {
      document.getElementById('login-screen').classList.add('active');
      showSessionExpiredMessage();
      return;
    }
  }

  // ኦንላይን ከሆነ ቶከኑ ትክክለኛ መሆኑን መጀመሪያ አረጋግጥ — ካለቀ ሳይገባ ሎጊን ላይ ይቆያል
  if (API.isOnline && API.token) {
    try {
      const meRes = await API.request('auth.php?action=me');
      if (meRes && meRes.success && meRes.data && meRes.data.user) {
        API.user = meRes.data.user;
        localStorage.setItem('teklu_user', JSON.stringify(API.user));
        initAppLayout();
        return;
      }
      if (meRes && !meRes.offline) {
        API.token = null;
        API.user = null;
        localStorage.removeItem('teklu_token');
        localStorage.removeItem('teklu_user');
        document.getElementById('login-screen').classList.add('active');
        showSessionExpiredMessage();
        return;
      }
    } catch (e) {}
  }

  // ኦፍላይን ከሆነ በተቀመጠው session ወደ ውስጥ ግባ
  initAppLayout();
});

// ሰርቨሩ ቶከኑን ሲreject ሲንክ ሲደረግ — reload ከተደረገ በኋላ በመግቢያ
// ስክሪን ላይ ግልጽ መልእክት አሳይ። ያልተመሳሰሉ ግብይቶች በ IndexedDB
// sync_queue ውስጥ ይቀመጣሉ — ምንም አይጠፋም፤ በሚቀጥለው ኦንላይን
// መግቢያ ይመሳሰላሉ።
function showSessionExpiredMessage() {
  let expired = false;
  try {
    expired = sessionStorage.getItem('teklu_session_expired') === '1';
    sessionStorage.removeItem('teklu_session_expired');
  } catch (e) {}
  if (!expired) return;
  const errBox = document.getElementById('login-error-alert');
  if (errBox) {
    errBox.textContent = 'ክፍለ ጊዜው አልቋል፤ እባክዎ ኦንላይን ሆነው እንደገና ይግቡ — ያልተመሳሰሉ ግብይቶችዎ ተቀምጠዋል';
    errBox.style.display = 'block';
  }
}

// የአሁኑ ተጠቃሚ role — 'manager' የሚለው አሮጌ role ወደ 'admin' ይቀየራል
// (migration 002: manager to admin; የድሮ cached session እስኪያልቅ ድረስ)
function currentRole() {
  const r = (API.user && API.user.role) || 'worker';
  if (r === 'manager') return 'admin';
  if (r === 'admin_worker') return 'worker';
  return r;
}

function initAppLayout() {
  setTimeout(handlePendingScan, 900);
  document.getElementById('login-screen').classList.remove('active');
  const user = API.user;
  if (user) {
    const titleEl = document.getElementById('app-title-el');
    if (titleEl) {
      titleEl.textContent = `ተክሉ ቢዝነስ (${user.full_name.split(' ')[0]})`;
    }
    // የፈቃድ ገደቦች — በ role (super_admin > admin > admin_worker > worker)
    const role = currentRole();
    const isSuperAdmin = role === 'super_admin';
    const isAdmin = isSuperAdmin || role === 'admin';
    const isAdminWorker = isAdmin || role === 'admin_worker';
    const hideEl = (id) => { const el = document.getElementById(id); if (el) el.style.display = 'none'; };
    // አስተዳዳሪ (Admin + Super Admin) ብቻ የሚያዩአቸው ገጾች እና ቁልፎች (worker: POS + ምግብ መመዝገብ + እቃ መረከቢያ + ክምችት ማየት ብቻ)
    if (!isAdmin) {
      [
        'btn-users-management', 'sidebar-users', 'sidebar-audit-log', 'btn-audit-log-menu',
        'btn-reports-menu', 'btn-closing-menu', 'btn-history-menu', 'btn-edit-history-menu',
        'btn-cash-withdrawal-menu', 'btn-expenses-menu', 'btn-suppliers-menu'
      ].forEach(hideEl);
      // ዳሽቦርድ፣ ወጪ፣ ገንዘብ ማውጣት፣ አቅራቢዎች፣ ታሪክ ከsidebar/bottom-nav ለworker መደበቅ
      document.querySelectorAll('[onclick*="page-dashboard"], [onclick*="page-history"], [onclick*="page-expenses"], [onclick*="page-withdrawals"], [onclick*="page-suppliers"], [onclick*="page-edit-history"], [onclick*="page-users"], [onclick*="page-audit-log"]').forEach((el) => {
        el.style.display = 'none';
      });
      // ክምችት ማስተካከያ ለአድሚን ብቻ፤ ምርት መጨመር workerም ይችላል (Tesfa Dec 17)
      document.querySelectorAll('#page-stock [onclick*="modal-adjust-stock"]').forEach((el) => {
        el.style.display = 'none';
      });
    }
    // ምትኬ: super_admin ብቻ
    if (!isSuperAdmin) hideEl('btn-backup-menu');
    // ዳሽቦርድ እና "ተጨማሪ" አሰሳ ለሁሉም ሚናዎች ክፍት ናቸው (worker ሪፖርት + መዝጊያ ስላለው)።
  }

  // የአሁኑን የተጠቃሚ role እና ሁኔታ ከሰርቨር ማረጋገጥ
  if (API.isOnline && API.token) {
    API.request('auth.php?action=me').then((meRes) => {
      if (meRes && meRes.success && meRes.data && meRes.data.user) {
        API.user = meRes.data.user;
        localStorage.setItem('teklu_user', JSON.stringify(API.user));
      }
    }).catch(() => {});
  }
  // የመነሻ ዳታዎችን መጫን
  loadInitialData();
  // መግቢያ/Refresh በኋላ: ቀድሞ የነበሩበት ገጽ ካለ እዚያው ይቆያሉ፤ ከሌለ worker ወደ POS፣ admin ወደ ዳሽቦርድ
  // የታደሰው ገጽ ትክክለኛ .page መሆኑን እና ለroleው የተፈቀደ መሆኑን ማረጋገጥ (blank page መከላከል)
  const pageIds = Array.from(document.querySelectorAll('.page')).map((p) => p.id);
  const roleDefaultPage = ['super_admin', 'admin'].includes(currentRole()) ? 'page-dashboard' : 'page-pos';
  const isRestorablePage = (pid) => pid && pageIds.includes(pid) && isPageAllowedForRole(pid);
  const hashPage = (window.location.hash || '').replace(/^#/, '');
  let savedPage = '';
  try { savedPage = sessionStorage.getItem('teklu_active_page') || ''; } catch (e) {}
  let restorePage = isRestorablePage(hashPage) ? hashPage
    : (isRestorablePage(savedPage) ? savedPage : '');
  if (restorePage === 'page-supplier-details') restorePage = 'page-suppliers';
  if (restorePage && restorePage !== 'page-dashboard') {
    switchPage(restorePage);
  } else if (roleDefaultPage === 'page-dashboard') {
    loadDashboard('today');
  } else {
    switchPage('page-pos');
  }
}

// 2. የመነሻ መረጃዎችን መጫን (Load Initial Base Data - Offline-First Cache & Sync)
async function loadInitialData() {
  initialDataLoading = true;
  productsLoadError = false;
  // ኦንላይን ስንሆን የሰርቨር ዳታ እስኪደርስ የአካባቢ (IndexedDB) ዝርዝሮችን አንሰራም —
  // ያለፈ የሙከራ/የድሮ ዳታ ለአፍታ ብልጭ እንዳይል። ከመስመር ውጭ ከሆንን የአካባቢው ዳታ
  // ወዲያውኑ ይታያል (ትክክለኛ offline ባህሪ)።
  initialServerSyncPending = !!(API.isOnline && API.token);

  // 1. መጀመሪያ ከአካባቢው (IndexedDB) በማንበብ ወዲያውኑ UI ማሳየት (Instant Local Render)
  // allSettled: one broken local read must not kill the rest or the server fetch.
  const localResults = await Promise.allSettled([
    DB.getLocalProducts(),
    DB.getLocalCategories(),
    DB.getLocalContacts('supplier'),
    DB.getLocalContacts('customer'),
    DB.getLocalAccounts(),
    DB.getLocalRecipes(),
    DB.getLocalExpenseCategories()
  ]);
  const localValue = (i) => (localResults[i] && localResults[i].status === 'fulfilled' ? localResults[i].value : null);
  const [localProds, localCats, localSups, localCusts, localAccs, localRecs, localExpCats] = [0, 1, 2, 3, 4, 5, 6].map(localValue);

  if (localProds && localProds.length > 0) {
    globalProducts = localProds;
    globalCategories = localCats || [];
    populateCategoryDropdowns();
    if (!initialServerSyncPending) {
      renderPosProducts();
      renderStockTable();
    }
  }
  if (localSups && localSups.length > 0) {
    globalSuppliers = localSups;
    populateSupplierDropdowns();
  }
  if (localCusts && localCusts.length > 0) {
    globalCustomers = localCusts;
  }
  if (localAccs && localAccs.length > 0) {
    globalAccounts = localAccs;
    populateAccountDropdowns();
  }
  if (localExpCats && localExpCats.length > 0) {
    globalExpenseCategories = localExpCats;
    populateExpenseDropdowns();
  }
  if (localRecs && localRecs.length > 0) {
    globalFoodRecipes = localRecs;
    if (!initialServerSyncPending) renderFoodRecipes(globalFoodRecipes);
  }

  // 2. ኦንላይን ከሆንን ከሰርቨር API አዲሱን ዳታ ማምጣት እና ማደስ
  // All 6 fetches run IN PARALLEL (they were sequential: ~10s before lists
  // populated) and each is isolated, so one failing endpoint can no longer
  // stop the others. Cache writes are fire-and-forget, not awaited before rendering.
  if (API.isOnline) {
    const [prodRes, supRes, custRes, accRes, recRes, expRes] = await Promise.allSettled([
      API.request('products.php?action=list'),
      API.request('contacts.php?action=list&type=supplier'),
      API.request('contacts.php?action=list&type=customer'),
      API.request('withdrawals.php?action=list'),
      API.request('recipes.php?action=list'),
      API.request('expenses.php?action=list')
    ]).then((results) => results.map((r) => (r.status === 'fulfilled' ? r.value : null)));

    // የሰርቨር ምላሽ ደርሷል (ተሳክቶም ሆነ አልተሳካም) — ከአሁን ጀምሮ ዝርዝሮች ይሰራሉ
    initialServerSyncPending = false;

    const ok = (res) => res && res.success;

    // ምርቶች
    if (ok(prodRes)) {
      globalProducts = prodRes.data.products || [];
      globalCategories = prodRes.data.categories || [];
      DB.cacheProducts(globalProducts).catch(() => {});
      DB.cacheCategories(globalCategories).catch(() => {});
      populateCategoryDropdowns();
      renderPosProducts();
      renderStockTable();
    } else if (prodRes && !prodRes.offline && globalProducts.length === 0) {
      // Server answered with an error (e.g. the old 500 from products.php):
      // show it instead of a fake "0 products".
      productsLoadError = true;
      console.error('Products load failed:', prodRes.error);
      renderPosProducts();
      renderStockTable();
    }

    // አቅራቢዎች
    if (ok(supRes)) {
      globalSuppliers = supRes.data.contacts || [];
      DB.cacheContacts(globalSuppliers).catch(() => {});
      populateSupplierDropdowns();
    }

    // ደንበኞች
    if (ok(custRes)) {
      globalCustomers = custRes.data.contacts || [];
      DB.cacheContacts(globalCustomers).catch(() => {});
      }

    // አካውንቶች
    if (ok(accRes)) {
      globalAccounts = accRes.data.accounts || [];
      DB.cacheAccounts(globalAccounts).catch(() => {});
      populateAccountDropdowns();
    }

    // ሬሲፒዎች
    if (ok(recRes)) {
      globalFoodRecipes = recRes.data.foods || [];
      globalAvailableIngredients = recRes.data.available_ingredients || [];
      DB.cacheRecipes(globalFoodRecipes).catch(() => {});
      // Boot-time fetch is the first post-sync server list: prune any
      // offline food whose UUID is now on the server (loadFoodRecipes
      // does the same on page visits — without this the ghost survived
      // a reload because nothing pruned here).
      DB.pruneLocalRecipes(globalFoodRecipes).catch(() => {});
      renderFoodRecipes(globalFoodRecipes);
    }

    // የወጪ ምድቦች — በ boot ጊዜ ማሞቅ: ምድቦቹ የሚመጡት ከ
    // expenses.php ምላሽ ብቻ ስለሆነ፣ የወጪ ገጽ ሳይከፈት
    // የወጪ ፎርሙ dropdown ባዶ ሆኖ ይቀራል (fresh profile ላይ
    // ኦንላይንም ቢሆን ወጪ መመዝገብ አይቻልም)።
    if (ok(expRes)) {
      globalExpenseCategories = expRes.data.categories || [];
      populateExpenseDropdowns();
      DB.cacheExpenseCategories(globalExpenseCategories).catch(() => {});
    }

    // የቅድመ-ክፍያ ካርዶች Offline መሸጎጫ እና የደህንነት ማንቂያ Badge
    if (typeof syncPrepaidCardsCache === 'function') syncPrepaidCardsCache();
    if (typeof refreshCardsAlertBadge === 'function') refreshCardsAlertBadge();
  }

  initialServerSyncPending = false;
  initialDataLoading = false;
  renderPosProducts();
  renderStockTable();
}

// 3. ገጾችን መቀየር (Page Switching - Mobile & Desktop Synced)
// ለአሁኑ role ገጹ የተፈቀደ መሆኑን ማረጋገጫ (switchPage እና hash-restore ይጠቀማሉ)
function isPageAllowedForRole(pageId) {
  const adminOnlyPages = [
    'page-dashboard', 'page-history', 'page-expenses', 'page-withdrawals',
    'page-suppliers', 'page-supplier-details', 'page-users', 'page-edit-history',
    'page-audit-log'
  ];
  if (!adminOnlyPages.includes(pageId)) return true;
  const role = currentRole();
  return role === 'super_admin' || role === 'admin';
}

// ቀላል አሰራር: ከምናሌ የተወገዱ ገጾች (ዳታቸው በዳታቤዝ ይቆያል)
const REMOVED_PAGES = ['page-receiving', 'page-recipes'];

function switchPage(pageId, btnEl) {
  if (REMOVED_PAGES.includes(pageId)) {
    pageId = ['super_admin', 'admin'].includes(currentRole()) ? 'page-dashboard' : 'page-pos';
    btnEl = null;
  }
  // የአስተዳዳሪ (Admin + Super Admin) ገጾች ቁጥጥር — ካልተፈቀደ ወደ role default
  // ገጽ ይሄዳል (ባዶ ገጽ እንዳይቀር)
  if (!isPageAllowedForRole(pageId)) {
    showToast('403 — ይህ ገጽ ለአስተዳዳሪ (Admin) እና ለዋና አስተዳዳሪ ብቻ የተፈቀደ ነው', true);
    pageId = ['super_admin', 'admin'].includes(currentRole()) ? 'page-dashboard' : 'page-pos';
    btnEl = null;
  }
  // ሁሉንም ገጾች ደብቅ
  document.querySelectorAll('.page').forEach((p) => p.classList.remove('active'));

  // የተመረጠውን ገጽ አሳይ
  const target = document.getElementById(pageId);
  if (target) {
    target.classList.add('active');
    window.scrollTo({ top: 0, behavior: 'smooth' });
    try { sessionStorage.setItem('teklu_active_page', pageId); } catch (e) {}
    if (window.location.hash !== '#' + pageId) {
      try { history.replaceState(null, '', '#' + pageId); } catch (e) {}
    }
  }

  // የታችኛው እና የጎን አሰሳ አዝራሮችን ማመሳሰል
  document.querySelectorAll('.bottom-nav .nav-item, .sidebar-nav .sidebar-link').forEach((b) => b.classList.remove('active'));

  if (btnEl) {
    btnEl.classList.add('active');
  } else {
    document.querySelectorAll(`.bottom-nav .nav-item[onclick*="'${pageId}'"], .sidebar-nav .sidebar-link[onclick*="'${pageId}'"]`)
      .forEach((b) => b.classList.add('active'));
  }

  // ገጹ ሲቀየር ተዛማጅ ዳታ ማደስ
  if (pageId === 'page-dashboard') loadDashboard('today');
  else if (pageId === 'page-pos') refreshPosProducts();
  else if (pageId === 'page-prepaid-cards') { if (typeof loadPrepaidCardsPage === 'function') loadPrepaidCardsPage(); }
  else if (pageId === 'page-receiving') { loadReceivingData(); if (typeof initQuickReceive === 'function') initQuickReceive(); }
  else if (pageId === 'page-users') loadUsers();
  else if (pageId === 'page-edit-history') { if (typeof loadEditsPage === 'function') loadEditsPage(); }
  else if (pageId === 'page-history') loadHistoryPage();
  else if (pageId === 'page-recipes') loadFoodRecipes();
  else if (pageId === 'page-stock') renderStockTable();
  else if (pageId === 'page-withdrawals') loadWithdrawals();
  else if (pageId === 'page-expenses') loadExpenses();
  else if (pageId === 'page-suppliers') loadSuppliers();
  else if (pageId === 'page-audit-log') { if (typeof loadAuditLogPage === 'function') loadAuditLogPage(); }

  // እያንዳንዱን የተከፈተ ገጽ በኦዲት ሎግ ውስጥ መመዝገብ
  if (typeof logPageVisit === 'function') logPageVisit(pageId);
}

// 4. መግቢያ ማስተናገድ (Login)
async function handleLogin(e) {
  e.preventDefault();
  const uInput = document.getElementById('login-username');
  const pInput = document.getElementById('login-password');
  const errBox = document.getElementById('login-error-alert');
  const submitBtn = document.getElementById('btn-login-submit');

  const u = uInput.value.trim();
  const p = pInput.value;

  if (errBox) errBox.style.display = 'none';
  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.textContent = 'በመግባት ላይ...';
  }

  try {
    const res = await API.login(u, p);
    if (res.success) {
      initAppLayout();
    } else {
      if (errBox) {
        errBox.textContent = res.error || 'የተሳሳተ የተጠቃሚ ስም ወይም የይለፍ ቃል';
        errBox.style.display = 'block';
      }
    }
  } catch (err) {
    if (errBox) {
      errBox.textContent = 'የኔትወርክ ወይም የሰርቨር ስህተት: ' + err.message;
      errBox.style.display = 'block';
    }
  } finally {
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.textContent = I18N.t('loginBtn');
    }
  }
}

function fillDemoCredentials() {}

function togglePasswordVisibility() {
  const p = document.getElementById('login-password');
  p.type = p.type === 'password' ? 'text' : 'password';
}

// =========================================================================
// 5. ዳሽቦርድ (Dashboard Controller - Offline-First Cache & Sync)
// =========================================================================
async function loadDashboard(filter = 'today', btnEl = null, customStartDate = null, customEndDate = null) {
  if (btnEl) {
    btnEl.parentElement.querySelectorAll('.btn').forEach((b) => b.classList.remove('active'));
    btnEl.classList.add('active');
  }

  // ባጅ ማዘመን
  const badgeMap = {
    today: 'የዛሬ',
    yesterday: 'የትናንት',
    week: 'የዚህ ሳምንት',
    month: 'የዚህ ወር',
    last_month: 'ያለፈው ወር',
    custom: 'የተመረጠ የቀን ገደብ'
  };
  const badgeEl = document.getElementById('dash-period-badge');
  if (badgeEl) badgeEl.textContent = badgeMap[filter] || filter;

  // 1. መጀመሪያ ከአካባቢው (IndexedDB) በማንበብ ወዲያውኑ UI ማሳየት (Instant Local Render)
  const cachedDash = await DB.getLocalDashboard(filter);
  if (cachedDash) {
    renderDashboardUI(cachedDash);
  }

  // 2. ኦንላይን ከሆንን ከሰርቨር API አዲሱን ዳታ ማምጣት እና ማደስ
  if (API.isOnline) {
    try {
      let url = `dashboard.php?filter=${filter}`;
      if (filter === 'custom' && customStartDate && customEndDate) {
        url += `&start_date=${customStartDate}&end_date=${customEndDate}`;
      }
      const res = await API.request(url);
      if (res.success) {
        const d = res.data;
        renderDashboardUI(d);
        await DB.cacheDashboard(filter, d);
      }
    } catch (e) {
      console.error('Dashboard load error:', e);
    }
  }
}

function toggleCustomDateFilter(btnEl) {
  const box = document.getElementById('dash-custom-date-box');
  if (!box) return;
  const isHidden = box.style.display === 'none' || !box.style.display;
  box.style.display = isHidden ? 'block' : 'none';
  if (isHidden && btnEl) {
    btnEl.parentElement.querySelectorAll('.btn').forEach((b) => b.classList.remove('active'));
    btnEl.classList.add('active');
  }
}

async function applyCustomDateDashboard() {
  const start = document.getElementById('dash-start-date').value;
  const end = document.getElementById('dash-end-date').value;
  if (!start || !end) {
    showToast('እባክዎ መነሻና መድረሻ ቀን ይምረጡ', true);
    return;
  }
  loadDashboard('custom', null, start, end);
}

function renderDashboardUI(d) {
  if (!d) return;

  // በእጅና በባንክ ያለ ገንዘብ
  if (d.actual_balances) {
    document.getElementById('dash-total-liquid').textContent = formatMoney(d.actual_balances.total_liquid);
    const walletLiabilityEl = document.getElementById('dash-wallet-liability');
    if (walletLiabilityEl) walletLiabilityEl.textContent = 'የካርድ ዋሌት ዕዳ (Wallet liability): ' + formatMoney(d.actual_balances.wallet_liability || 0);
    document.getElementById('dash-cash').textContent = formatMoney(d.actual_balances.cash);
    document.getElementById('dash-telebirr').textContent = formatMoney(d.actual_balances.telebirr);
    document.getElementById('dash-cbe').textContent = formatMoney(d.actual_balances.cbe);
    document.getElementById('dash-otherbanks').textContent = formatMoney(d.actual_balances.other_banks);
  }

  // የስራ ክንውኖች እና ትርፍ
  if (d.operations) {
    document.getElementById('dash-sales').textContent = formatMoney(d.operations.total_sales);
    document.getElementById('dash-purchases').textContent = formatMoney(d.operations.total_purchases);
    document.getElementById('dash-expenses').textContent = formatMoney(d.operations.total_expenses);
    document.getElementById('dash-withdrawals').textContent = formatMoney(d.operations.total_withdrawals);
    document.getElementById('dash-gross-profit').textContent = formatMoney(d.operations.gross_profit);
    document.getElementById('dash-net-profit').textContent = formatMoney(d.operations.net_profit);
  }

  // ክምችት
  if (d.stock) {
    document.getElementById('dash-stock-value').textContent = formatMoney(d.stock.total_value);
    renderLowStockAlerts(d.stock.low_stock_products || []);
  }

  // ዕዳዎች
  if (d.debts) {
    document.getElementById('dash-supplier-debt').textContent = formatMoney(d.debts.supplier_debt);
  }
}

function renderLowStockAlerts(items) {
  const container = document.getElementById('dash-low-stock-container');
  if (!items || items.length === 0) {
    container.innerHTML = `<p style="color:#059669; font-size:0.82rem; text-align:center; padding:6px; background:#ecfdf5; border-radius:var(--radius-sm);">ሁሉም ጥሬ እቃዎች በቂ ክምችት አላቸው</p>`;
    return;
  }

  let html = `<div style="display:flex; flex-direction:column; gap:6px;">`;
  items.forEach((it) => {
    html += `
      <div style="display:flex; justify-content:space-between; align-items:center; background:var(--warning-bg); border:1px solid #fde68a; padding:6px 10px; border-radius:var(--radius-sm); font-size:0.82rem;">
        <span style="font-weight:700; color:#92400e;">${escapeHtml(it.name_am)}</span>
        <span style="font-weight:800; color:#b45309;">ቀሪ፡ ${it.current_stock} ${it.unit} (ዝቅተኛ ማስጠንቀቂያ፡ ${it.min_stock_level})</span>
      </div>
    `;
  });
  html += `</div>`;
  container.innerHTML = html;
}

// =========================================================================
// 6. ሽያጭ / POS (Sales Controller)
// =========================================================================
let posCurrentCategory = 'all';

function filterPosCategory(cat, btnEl) {
  posCurrentCategory = cat;
  btnEl.parentElement.querySelectorAll('.btn').forEach((b) => b.classList.remove('active'));
  btnEl.classList.add('active');
  renderPosProducts();
}

function renderPosProducts() {
  const grid = document.getElementById('pos-products-grid');
  if (!grid) return;

  // Loading / error states instead of a misleading "nothing found".
  if (productsLoadError && globalProducts.length === 0) {
    grid.innerHTML = '<div class="empty-state">የምርቶች ዳታ መጫን አልተሳካም — ገጹን እንደገና ይጫኑ (Refresh)</div>';
    return;
  }
  if (initialDataLoading && globalProducts.length === 0) {
    grid.innerHTML = '<div class="empty-state">ምርቶች በመጫን ላይ...</div>';
    return;
  }
  if (initialServerSyncPending) {
    grid.innerHTML = '<div class="empty-state">ምርቶች በመጫን ላይ...</div>';
    return;
  }

  const search = (document.getElementById('pos-search-input')?.value || '').toLowerCase().trim();

  let filtered = globalProducts.filter((p) => {
    const matchSearch = p.name_am.toLowerCase().includes(search) || p.name_en.toLowerCase().includes(search);
    if (!matchSearch) return false;

    // POS sells only sales products: ingredient-kind items never appear,
    // and a sale item still needs a selling price.
    if (productKindOf(p) !== 'sale') return false;
    if ((parseFloat(p.selling_price) || 0) <= 0) return false;

    if (posCurrentCategory === 'all') return true;
    if (posCurrentCategory === 'food') return isRecipeDish(p);
    if (posCurrentCategory === 'packaged') return p.category_id === 2;
    if (posCurrentCategory === 'beverage') return p.category_id === 3;
    return true;
  });

  if (filtered.length === 0) {
    grid.innerHTML = `<p style="grid-column:span 2; color:var(--text-muted); text-align:center; padding:16px;">ምንም የተገኘ ምርት የለም</p>`;
    return;
  }

  let html = '';
  filtered.forEach((p) => {
    const tracked = isStockTracked(p);
    const isOutOfStock = tracked && !isRecipeDish(p) && p.total_stock <= 0;
    const stockText = !tracked ? '' : ((isRecipeDish(p) && p.total_stock <= 0) ? 'በሬሲፒ የሚዘጋጅ' : `ክምችት: ${p.total_stock} ${p.unit}`);

    html += `
      <div class="pos-prod-card ${isOutOfStock ? 'out-of-stock' : ''}" onclick="addToCart(${p.id})">
        <div>
          <div class="pos-prod-name">${escapeHtml(p.name_am)}</div>
          <div class="pos-prod-meta">${escapeHtml(p.name_en)}</div>
          <div class="pos-prod-meta" style="color:${isOutOfStock ? 'var(--danger)' : 'var(--text-muted)'}; font-weight:600;">${stockText}</div>
        </div>
        <div class="pos-prod-price">${formatMoney(p.selling_price)}</div>
      </div>
    `;
  });
  grid.innerHTML = html;
}

// POS grid: re-fetch the products list from the server so a food created
// (or edited) elsewhere in the session appears without a full page reload.
// (switchPage('page-pos') used to only re-render the stale in-memory list,
// so a just-saved food stayed invisible until reload.)
async function refreshPosProducts() {
  if (API.isOnline) {
    try {
      const res = await API.request('products.php?action=list');
      if (res.success) {
        globalProducts = res.data.products || [];
        globalCategories = res.data.categories || [];
        DB.cacheProducts(globalProducts).catch(() => {});
        DB.cacheCategories(globalCategories).catch(() => {});
        populateCategoryDropdowns();
        renderStockTable();
      }
    } catch (e) {
      console.error('POS products refresh error:', e);
    }
  }
  renderPosProducts();
}

function addToCart(productId) {
  const prod = globalProducts.find((p) => p.id === productId);
  if (!prod) return;
  if (isStockTracked(prod) && !isRecipeDish(prod) && parseFloat(prod.total_stock || 0) <= 0) {
    return;
  }

  const existing = globalCart.find((it) => it.product.id === productId);
  if (existing) {
    existing.quantity += 1;
  } else {
    globalCart.push({ product: prod, quantity: 1 });
  }
  renderCart();
}

function changeCartQty(productId, delta) {
  const idx = globalCart.findIndex((it) => it.product.id === productId);
  if (idx < 0) return;

  globalCart[idx].quantity += delta;
  if (globalCart[idx].quantity <= 0) {
    globalCart.splice(idx, 1);
  }
  renderCart();
}

function clearCart() {
  globalCart = [];
  const discEl = document.getElementById('cart-discount');
  if (discEl) discEl.value = 0;
  renderCart();
}

function renderCart() {
  const list = document.getElementById('cart-items-list');
  const countEl = document.getElementById('cart-items-count');
  countEl.textContent = globalCart.reduce((sum, it) => sum + it.quantity, 0);

  if (globalCart.length === 0) {
    list.innerHTML = `<p style="color:var(--text-muted); text-align:center; padding:16px; font-size:0.85rem;" data-i18n="emptyCart">ምንም የተመረጠ ዕቃ የለም</p>`;
    updateCartTotals();
    return;
  }

  let html = '';
  globalCart.forEach((it) => {
    const lineTotal = it.quantity * it.product.selling_price;
    html += `
      <div class="cart-item">
        <div class="cart-item-name">
          <div>${escapeHtml(it.product.name_am)}</div>
          <div style="font-size:0.75rem; color:var(--text-muted);">${formatMoney(it.product.selling_price)} × ${it.quantity}</div>
        </div>
        <div class="cart-qty-ctrl">
          <button class="btn-qty" onclick="changeCartQty(${it.product.id}, -1)">-</button>
          <span style="font-weight:700; min-width:20px; text-align:center;">${it.quantity}</span>
          <button class="btn-qty" onclick="changeCartQty(${it.product.id}, 1)">+</button>
        </div>
        <div style="font-weight:800; font-size:0.9rem; min-width:65px; text-align:right;">
          ${formatMoney(lineTotal)}
        </div>
      </div>
    `;
  });
  list.innerHTML = html;
  updateCartTotals();
}

function updateCartTotals() {
  const subtotal = globalCart.reduce((sum, it) => sum + (it.quantity * it.product.selling_price), 0);
  const discountInput = document.getElementById('cart-discount');
  const discount = Math.max(0, parseFloat(discountInput.value) || 0);
  const grandTotal = Math.max(0, subtotal - discount);

  document.getElementById('cart-subtotal').textContent = formatMoney(subtotal);
  document.getElementById('cart-grand-total').textContent = formatMoney(grandTotal);
}

function togglePosPaymentDetails() {
  const method = document.getElementById('pos-payment-method').value;
  const mixedBox = document.getElementById('pos-mixed-payment-box');
  mixedBox.style.display = method === 'mixed' ? 'block' : 'none';
}

// የሽያጭ ሁኔታን በገጹ ላይ ማሳየት (blocking alert() ምትክ — alert ሲከፈት
// የገጹ ዋና thread ይቆማል፤ ከመስመር ውጭ ባለው ፍሰት ውስጥ በተለይ ችግር ነው)።
function showPosStatus(msg, isError = false) {
  const el = document.getElementById('pos-status-msg');
  if (!el) return;
  el.textContent = msg;
  el.style.color = isError ? 'var(--danger, #b91c1c)' : 'var(--primary, #059669)';
}

// አጭር በገጽ ላይ መልእክት (toast) — alert() ሳይጠቀም፤ ለሁሉም ገጽ ይሰራል
function showToast(msg, isError = false) {
  let el = document.getElementById('app-toast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'app-toast';
    el.style.cssText = 'position:fixed; left:50%; bottom:24px; transform:translateX(-50%); z-index:9999; max-width:90vw; padding:10px 16px; border-radius:8px; font-size:0.85rem; font-weight:700; color:#fff; box-shadow:0 4px 16px rgba(0,0,0,.25);';
    document.body.appendChild(el);
  }
  el.textContent = msg;
  el.style.background = isError ? '#b91c1c' : '#059669';
  el.style.display = 'block';
  clearTimeout(el._t);
  el._t = setTimeout(() => { el.style.display = 'none'; }, 3500);
}

// ምርት መሰረዝ (ሁለት ጊዜ መጫን — የመጀመሪያው ማረጋገጫ ነው) — Admin ብቻ
async function deleteProduct(productId, btnEl) {
  if (!btnEl || btnEl.dataset.armed !== '1') {
    if (btnEl) {
      btnEl.dataset.armed = '1';
      btnEl.textContent = 'እርግጠኛ ነህ? ሰርዝ';
      setTimeout(() => { if (btnEl.isConnected) { btnEl.dataset.armed = ''; btnEl.textContent = 'ሰርዝ'; } }, 5000);
    }
    showToast('ምርቱን ለመሰረዝ እንደገና ሰርዝ የሚለውን ይጫኑ', true);
    return;
  }
  btnEl.disabled = true;
  const res = await API.request('products.php?action=delete', { method: 'POST', body: JSON.stringify({ id: productId }) });
  if (res.success) {
    showToast('ምርቱ ተሰርዟል');
    loadInitialData();
  } else {
    showToast(res.error || 'ምርቱን መሰረዝ አልተሳካም', true);
    btnEl.disabled = false;
    btnEl.dataset.armed = '';
    btnEl.textContent = 'ሰርዝ';
  }
}

const _activeSubmitLocks = new Set();

async function submitSale() {
  if (_activeSubmitLocks.has('sale')) return;
  if (globalCart.length === 0) {
    showPosStatus('እባክዎ ቢያንስ አንድ የሚሸጥ ዕቃ ይምረጡ', true);
    return;
  }
  _activeSubmitLocks.add('sale');

  if (await checkTodayClosed()) {
    _activeSubmitLocks.delete('sale');
    showPosStatus(CLOSED_DAY_MSG, true);
    return;
  }

  const subtotal = globalCart.reduce((sum, it) => sum + (it.quantity * it.product.selling_price), 0);
  const discount = Math.max(0, parseFloat(document.getElementById('cart-discount').value) || 0);
  const grandTotal = Math.max(0, subtotal - discount);

  const method = document.getElementById('pos-payment-method').value;

  if (method === 'split') {
    _activeSubmitLocks.delete('sale');
    openSplitPay(grandTotal);
    return;
  }

  if (method === 'prepaid_card') {
    _activeSubmitLocks.delete('sale');
    if (typeof openPrepaidPinModal === 'function') {
      openPrepaidPinModal(grandTotal);
    }
    return;
  }


  // ክፍያዎችን ማዘጋጀት
  let payments = [];
  const cashAcc = globalAccounts.find((a) => a.code === 'cash') || { id: 1 };
  const teleAcc = globalAccounts.find((a) => a.code === 'telebirr') || { id: 3 };
  const cbeAcc  = globalAccounts.find((a) => a.code === 'cbe') || { id: 2 };

  if (method === 'cash') {
    payments.push({ account_id: cashAcc.id, amount: grandTotal });
  } else if (method === 'telebirr') {
    payments.push({ account_id: teleAcc.id, amount: grandTotal });
  } else if (method === 'cbe') {
    payments.push({ account_id: cbeAcc.id, amount: grandTotal });
  } else if (method === 'mixed') {
    const mCash = parseFloat(document.getElementById('pos-mixed-cash').value) || 0;
    const mTele = parseFloat(document.getElementById('pos-mixed-telebirr').value) || 0;
    const mCbe  = parseFloat(document.getElementById('pos-mixed-cbe').value) || 0;
    if (mCash > 0) payments.push({ account_id: cashAcc.id, amount: mCash });
    if (mTele > 0) payments.push({ account_id: teleAcc.id, amount: mTele });
    if (mCbe > 0) payments.push({ account_id: cbeAcc.id, amount: mCbe });
  }

  const items = globalCart.map((it) => {
    const qty = it.quantity;
    const uPrice = it.product.selling_price;
    // sync.php (offline replay) needs per-item totals and costs;
    // sales.php recomputes them server-side, so these extra fields
    // are harmless on the online path.
    const unitCost = parseFloat(it.product.cost_per_serving ?? it.product.production_cost ?? it.product.purchase_cost ?? 0) || 0;
    return {
      product_id: it.product.id,
      quantity: qty,
      unit_price: uPrice,
      total_price: Math.round(qty * uPrice * 100) / 100,
      unit_cost: unitCost
    };
  });

  const paidAmount = payments.reduce((sum, p) => sum + (parseFloat(p.amount) || 0), 0);
  if (paidAmount < grandTotal - 0.005) {
    alert('ሙሉ ክፍያ ያስፈልጋል (ወይም የቅድመ-ክፍያ ካርድ ይጠቀሙ)');
    _activeSubmitLocks.delete('sale');
    return;
  }
  if (paidAmount > grandTotal + 0.005) {
    alert('የተከፈለው ገንዘብ ከጠቅላላ ድምር መብለጥ የለበትም');
    _activeSubmitLocks.delete('sale');
    return;
  }
  const payload = {
    uuid: 'sal-' + bin2hex(8),
    sale_date: localNow(),
    customer_id: null,
    customer_name: '',
    items,
    discount,
    subtotal,
    grand_total: grandTotal,
    paid_amount: paidAmount,
    unpaid_balance: 0,
    account_id: payments.length > 0 ? payments[0].account_id : null,
    payment_status: 'paid',
    payments,
    payment_method: method
  };

  const saleBtn = document.getElementById('btn-confirm-sale');
  if (saleBtn) { saleBtn.disabled = true; saleBtn.textContent = 'በመላክ ላይ...'; }
  try {
    const res = await API.request('sales.php?action=create', {
      method: 'POST',
      body: JSON.stringify(payload)
    });

    if (res.success) {
      alert('ሽያጩ በተሳካ ሁኔታ ተጠናቋል!');
      showReceipt(res.data, globalCart);
      clearCart();
      loadInitialData(); // ክምችቶችን ማደስ
      loadDashboard('today');
    } else {
      if (res.offline) {
        // ከመስመር ውጭ IndexedDB ውስጥ ክምችት መቀነስ፣ ደረሰኝ ማዘጋጀት እና ወረፋ መያዝ
        const offlineSale = await DB.applyOfflineSale(payload, globalFoodRecipes);
        API.updateStatusBadge();
        // No blocking alert(): a stuck alert parks the main thread
        // (and headless/automation flows); show the message in-page.
        showPosStatus('ኢንተርኔት የለም፤ ሽያጩ ከመስመር ውጭ በተሳካ ሁኔታ ተመዝግቧል! ክምችት ቀንሷል። ኢንተርኔት ሲመጣ በራስ-ሰር ይመሳሰላል።');
        showReceipt(offlineSale, globalCart);
        clearCart();
        loadInitialData(); // በአካባቢው የተቀነሰውን ክምችት ማደስ
        loadDashboard('today'); // ዳሽቦርዱን ማደስ
      } else {
        showPosStatus(res.error || 'ሽያጩ አልተሳካም', true);
      }
    }
  } catch (err) {
    showPosStatus('የሽያጭ ስህተት: ' + err.message, true);
  } finally {
    _activeSubmitLocks.delete('sale');
    if (saleBtn) { saleBtn.disabled = false; saleBtn.textContent = 'ሽያጩን አረጋግጥ'; }
  }
}

async function executePrepaidSaleWithPin(pin) {
  if (_activeSubmitLocks.has('sale')) return { ok: false, error: 'ክፍያ በሂደት ላይ ነው' };
  const card = window.activePosCard;
  if (!card || globalCart.length === 0) {
    return { ok: false, error: 'ካርድ ወይም ዕቃ አልተመረጠም' };
  }
  _activeSubmitLocks.add('sale');

  const subtotal = globalCart.reduce((sum, it) => sum + (it.quantity * it.product.selling_price), 0);
  const discount = Math.max(0, parseFloat(document.getElementById('cart-discount').value) || 0);
  const grandTotal = Math.max(0, subtotal - discount);

  const items = globalCart.map((it) => {
    const qty = it.quantity;
    const uPrice = it.product.selling_price;
    const unitCost = parseFloat(it.product.cost_per_serving ?? it.product.production_cost ?? it.product.purchase_cost ?? 0) || 0;
    return {
      product_id: it.product.id,
      quantity: qty,
      unit_price: uPrice,
      total_price: Math.round(qty * uPrice * 100) / 100,
      unit_cost: unitCost
    };
  });

  const payload = {
    uuid: 'sal-' + bin2hex(8),
    sale_date: localNow(),
    customer_id: card.customer_id,
    customer_name: card.customer_name || '',
    card_id: card.id,
    card_pin: pin,
    items,
    discount,
    subtotal,
    grand_total: grandTotal,
    paid_amount: grandTotal,
    unpaid_balance: 0,
    payment_status: 'paid',
    payments: [],
    payment_method: 'prepaid_card'
  };

  try {
    if (API.isOnline) {
      const res = await API.request('sales.php?action=create', {
        method: 'POST',
        body: JSON.stringify(payload)
      });
      if (res && res.success) {
        showReceipt(res.data, globalCart);
        clearCart();
        showPosStatus(`ክፍያው ተፈጽሟል! ቀሪ ሂሳብ: ${Number(res.data.card_balance_after).toFixed(2)} ETB`, false);
        syncPrepaidCardsCache();
        loadInitialData();
        loadDashboard('today');
        return { ok: true };
      }
      if (res && !res.offline) {
        const blocked = (res.error || '').includes('ታግዷል');
        return { ok: false, blocked, error: res.error || 'ክፍያው አልተሳካም' };
      }
    }

    // ከመስመር ውጭ (Offline Single-Device Prepaid Card Flow)
    const pinCheck = await DB.verifyOfflineCardPin(card.id, pin);
    if (!pinCheck.ok) {
      API.updateStatusBadge();
      return { ok: false, blocked: pinCheck.blocked, error: pinCheck.error };
    }

    const offlineSale = await DB.applyOfflinePrepaidSale(payload, globalFoodRecipes, card.id);
    API.updateStatusBadge();
    showPosStatus(`ኢንተርኔት የለም፤ በቅድመ-ክፍያ ካርድ ተከፍሏል (ቀሪ: ${offlineSale.card_balance_after.toFixed(2)} ETB)። ኢንተርኔት ሲመጣ ይመሳሰላል።`, false);
    showReceipt(offlineSale, globalCart);
    clearCart();
    loadInitialData();
    loadDashboard('today');
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.message || 'የክፍያ ስህተት' };
  } finally {
    _activeSubmitLocks.delete('sale');
  }
}

function showReceipt(saleData, cartItems) {
  const box = document.getElementById('receipt-content-box');
  let itemsHtml = '';
  cartItems.forEach((it) => {
    itemsHtml += `
      <div style="display:flex; justify-content:space-between; margin:3px 0;">
        <span>${escapeHtml(it.product.name_am)} (${it.quantity} × ${formatMoney(it.product.selling_price)})</span>
        <span>${formatMoney(it.quantity * it.product.selling_price)}</span>
      </div>
    `;
  });

  box.innerHTML = `
    <div style="text-align:center; margin-bottom:10px;">
      <h3 style="margin:0; font-size:1.1rem;">ተክሉ ፉድ እና ቢዝነስ</h3>
      <p style="margin:2px 0; font-size:0.8rem; color:#64748b;">የሽያጭ ደረሰኝ</p>
      <p style="margin:0; font-size:0.75rem;">ደረሰኝ #: <strong>${saleData.receipt_number || 'REC-XXXX'}</strong></p>
      <p style="margin:0; font-size:0.75rem;">ቀን: ${typeof ethDateTime === 'function' ? escapeHtml(ethDateTime(saleData.sale_date || localNow())) : new Date().toLocaleString('am-ET')}</p>
      ${saleData.seller_name ? `<p style="margin:0; font-size:0.74rem; color:#475569;">ሻጭ: ${escapeHtml(saleData.seller_name)}</p>` : ''}
      ${saleData.customer_name ? `<p style="margin:0; font-size:0.74rem; color:#475569;">ደንበኛ: ${escapeHtml(saleData.customer_name)}</p>` : ''}
    </div>
    <hr style="border:none; border-top:1px dashed #cbd5e1; margin:8px 0;">
    <div>${itemsHtml}</div>
    <hr style="border:none; border-top:1px dashed #cbd5e1; margin:8px 0;">
    ${Number(saleData.discount || 0) > 0 ? `
      <div style="display:flex; justify-content:space-between; font-size:0.84rem; color:#d97706;">
        <span>ቅናሽ:</span>
        <span>−${formatMoney(saleData.discount)}</span>
      </div>
    ` : ''}
    <div style="display:flex; justify-content:space-between; font-weight:700;">
      <span>ጠቅላላ ድምር:</span>
      <span>${formatMoney(saleData.grand_total)}</span>
    </div>
    ${saleData.payment_method ? `
      <div style="display:flex; justify-content:space-between; font-size:0.82rem; color:#475569;">
        <span>የክፍያ ዓይነት:</span>
        <span>${escapeHtml((typeof HIST_METHOD !== 'undefined' && HIST_METHOD[saleData.payment_method]) || saleData.payment_method)}</span>
      </div>
    ` : ''}
    <div style="display:flex; justify-content:space-between; font-size:0.85rem; color:#059669;">
      <span>የተከፈለ:</span>
      <span>${formatMoney(saleData.total_paid)}</span>
    </div>
    ${saleData.card_number ? `
      <div style="background:#ecfdf5; border:1px solid #a7f3d0; padding:6px 8px; border-radius:6px; margin-top:6px; font-size:0.82rem;">
        <div><strong>የቅድመ-ክፍያ ካርድ:</strong> ${saleData.card_number}</div>
        <div><strong>ቀሪ ሂሳብ:</strong> <span style="color:#059669; font-weight:800;">${formatMoney(saleData.card_balance_after)}</span></div>
      </div>
    ` : ''}
    ${saleData.unpaid_balance > 0 ? `
      <div style="display:flex; justify-content:space-between; font-size:0.85rem; color:#ef4444; font-weight:700;">
        <span>የቀረ ዕዳ:</span>
        <span>${formatMoney(saleData.unpaid_balance)}</span>
      </div>
    ` : ''}
    <div style="text-align:center; margin-top:12px; font-size:0.8rem; color:#64748b;">
      እናመሰግናለን! እንደገና ይጎብኙን።
    </div>
  `;
  openModal('modal-receipt');
}

// =========================================================================
// 7. እቃ መረከቢያ (Goods Receiving Controller - Offline-First Cache & Sync)
// =========================================================================
let _recAll = [];
let _recPreset = 'all';

async function loadReceivingData() {
  const localList = await DB.getLocalPurchases();
  if (localList && localList.length > 0) { _recAll = localList; refreshRecSuppliers(); renderReceivingList(); }
  else { renderReceivingList(); }

  if (API.isOnline) {
    try {
      const res = await API.request('purchases.php?action=list');
      if (res.success) {
        _recAll = res.data.purchases || [];
        await DB.cachePurchases(_recAll);
        refreshRecSuppliers();
        renderReceivingList();
      }
    } catch (e) {
      console.error('Receiving list error:', e);
    }
  }
}

function refreshRecSuppliers() {
  const sel = document.getElementById('rec-filter-supplier');
  if (!sel) return;
  const cur = sel.value;
  const names = [...new Set(_recAll.map((p) => p.supplier_name || 'ተራ አቅራቢ'))].sort();
  sel.innerHTML = '<option value="">ሁሉም አቅራቢዎች</option>' + names.map((n) => `<option value="${escapeHtml(n)}">${escapeHtml(n)}</option>`).join('');
  sel.value = names.includes(cur) ? cur : '';
}

function setRecPreset(p, btn) {
  _recPreset = p;
  document.querySelectorAll('#rec-presets .btn').forEach((b) => b.classList.toggle('active', b.dataset.p === p));
  renderReceivingList();
}

function _recInPreset(dateStr) {
  if (_recPreset === 'all') return true;
  const today = localNow().slice(0, 10);
  const d = String(dateStr || '').slice(0, 10);
  if (_recPreset === 'today') return d === today;
  const t = new Date(today + 'T00:00:00');
  if (_recPreset === 'week') { const dow = (t.getDay() + 6) % 7; t.setDate(t.getDate() - dow); return d >= localDayStr(t); }
  if (_recPreset === 'month') return d >= today.slice(0, 8) + '01';
  return true;
}
function localDayStr(d) { return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }

function renderReceivingList() {
  const container = document.getElementById('receiving-list-container');
  const countBadge = document.getElementById('receiving-count-badge');
  if (!container) return;
  const q = (document.getElementById('rec-search')?.value || '').trim().toLowerCase();
  const sup = document.getElementById('rec-filter-supplier')?.value || '';
  const st = document.getElementById('rec-filter-status')?.value || '';

  const purchases = _recAll.filter((p) => {
    if (!_recInPreset(p.purchase_date)) return false;
    if (sup && (p.supplier_name || 'ተራ አቅራቢ') !== sup) return false;
    if (st && p.payment_status !== st) return false;
    if (q) {
      const hay = ((p.supplier_name || '') + ' ' + (p.notes || '') + ' ' + (p.items || []).map((i) => i.product_name_am || '').join(' ')).toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  // ማጠቃለያ
  const tot = purchases.reduce((a, p) => ({ g: a.g + (+p.grand_total || 0), paid: a.paid + (+p.paid_amount || 0), un: a.un + (+p.unpaid_balance || 0) }), { g: 0, paid: 0, un: 0 });
  const sumEl = document.getElementById('rec-summary');
  if (sumEl) {
    sumEl.innerHTML = `
      <div class="stat-box"><div class="stat-label">ርክክቦች</div><div class="stat-value">${purchases.length}</div></div>
      <div class="stat-box highlight"><div class="stat-label">ጠቅላላ ግዢ</div><div class="stat-value primary">${formatMoney(tot.g)}</div></div>
      <div class="stat-box"><div class="stat-label">የተከፈለ</div><div class="stat-value">${formatMoney(tot.paid)}</div></div>
      <div class="stat-box ${tot.un > 0 ? 'danger-highlight' : ''}"><div class="stat-label">ያልተከፈለ ዕዳ</div><div class="stat-value ${tot.un > 0 ? 'danger' : ''}">${formatMoney(tot.un)}</div></div>`;
  }
  countBadge.textContent = `${purchases.length} ርክክቦች`;

  if (purchases.length === 0) {
    container.innerHTML = `<div class="hist-empty">📦<br>ምንም የእቃ ርክክብ አልተገኘም<br><small>ማጣሪያውን ይቀይሩ ወይም "+ አዲስ ርክክብ" ይጫኑ</small></div>`;
    return;
  }

  container.innerHTML = purchases.map((p) => {
    const statusClass = p.payment_status === 'paid' ? 'paid' : (p.payment_status === 'partial' ? 'partial' : 'credit');
    const statusLabel = p.payment_status === 'paid' ? 'ሙሉ ተከፍሏል' : (p.payment_status === 'partial' ? 'በከፊል' : 'ያልተከፈለ');
    const total = +p.grand_total || 0;
    const pct = total > 0 ? Math.min(100, Math.round(((+p.paid_amount || 0) / total) * 100)) : 100;
    const chips = (p.items || []).map((it) => `<span class="rec-chip">${escapeHtml(it.product_name_am || '')} · ${it.quantity} ${escapeHtml(it.unit || it.product_unit || '')}</span>`).join('');
    const name = p.supplier_name || 'ተራ አቅራቢ';
    return `
      <div class="rec-card">
        <div class="rec-card-top">
          <div class="rec-avatar">${escapeHtml(name.trim().charAt(0).toUpperCase())}</div>
          <div class="rec-card-main">
            <div class="rec-card-name">${escapeHtml(name)}</div>
            <div class="rec-card-date">${escapeHtml(String(p.purchase_date || '').slice(0, 16))}${p.receiver_name ? ' · ' + escapeHtml(p.receiver_name) : ''}</div>
          </div>
          <div class="rec-card-amt">${formatMoney(total)}<span class="badge-tag ${statusClass}">${statusLabel}</span></div>
        </div>
        <div class="rec-chips">${chips || '<span class="rec-chip">እቃዎች</span>'}</div>
        <div class="rec-bar"><div style="width:${pct}%"></div></div>
        <div class="rec-card-foot">
          <span>የተከፈለ <strong>${formatMoney(p.paid_amount)}</strong></span>
          ${p.unpaid_balance > 0 ? `<span style="color:var(--danger); font-weight:700;">ዕዳ ${formatMoney(p.unpaid_balance)}</span>` : '<span style="color:var(--primary);">✔ ዕዳ የለም</span>'}
        </div>
        ${p.notes ? `<div class="rec-note">📝 ${escapeHtml(p.notes)}</div>` : ''}
      </div>`;
  }).join('');
}

function resetReceiveForm() {
  document.getElementById('rec-items-container').innerHTML = '';
  ['rec-paid-amount', 'rec-notes', 'rec-new-sup-name', 'rec-new-sup-phone', 'rec-new-sup-address'].forEach((id) => {
    const el = document.getElementById(id); if (el) el.value = id === 'rec-paid-amount' ? '0' : '';
  });
  const sel = document.getElementById('rec-supplier-select'); if (sel) sel.value = '';
  toggleNewSupplierInputs();
  calculateReceivingTotals();
}

function openReceiveModal() {
  if (!document.querySelector('#rec-items-container > div')) addReceivingItemRow();
  openModal('modal-receive-goods');
}

function addReceivingItemRow() {
  const container = document.getElementById('rec-items-container');
  const rowId = 'rec-row-' + Date.now();

  let prodOptions = '<option value="">-- ምርት ይምረጡ --</option>';
  globalProducts.forEach((p) => {
    prodOptions += `<option value="${p.id}" data-cost="${p.purchase_cost}" data-unit="${p.unit}">${escapeHtml(p.name_am)} (${escapeHtml(p.name_en)})</option>`;
  });

  const rowHtml = `
    <div id="${rowId}" class="rec-item">
      <select class="form-control rec-item-prod" onchange="handleReceivingProductChange(this)" required>
        ${prodOptions}
      </select>
      <div class="rec-item-nums">
        <label>መጠን<input type="number" class="form-control rec-item-qty" placeholder="0" step="0.01" min="0" inputmode="decimal" oninput="calculateReceivingTotals()" required></label>
        <label>የአንዱ ዋጋ<input type="number" class="form-control rec-item-cost" placeholder="0.00" step="0.01" min="0" inputmode="decimal" oninput="calculateReceivingTotals()" required></label>
        <div class="rec-item-line"><span>ድምር</span><strong class="rec-line-total">0.00 ETB</strong></div>
        <button type="button" class="rec-item-del" title="ሰርዝ" onclick="removeReceivingItemRow('${rowId}')">🗑</button>
      </div>
    </div>
  `;
  container.insertAdjacentHTML('beforeend', rowHtml);
}

function removeReceivingItemRow(rowId) {
  document.getElementById(rowId)?.remove();
  calculateReceivingTotals();
}

function handleReceivingProductChange(selectEl) {
  const selectedOpt = selectEl.options[selectEl.selectedIndex];
  const cost = selectedOpt.getAttribute('data-cost') || '0';
  const parent = selectEl.parentElement;
  const costInput = parent.querySelector('.rec-item-cost');
  if (costInput && (!costInput.value || parseFloat(costInput.value) === 0)) {
    costInput.value = cost;
  }
  calculateReceivingTotals();
}

function calculateReceivingTotals() {
  const rows = document.querySelectorAll('#rec-items-container > div');
  let grandTotal = 0;

  rows.forEach((row) => {
    const qty = parseFloat(row.querySelector('.rec-item-qty')?.value) || 0;
    const cost = parseFloat(row.querySelector('.rec-item-cost')?.value) || 0;
    grandTotal += (qty * cost);
    const lt = row.querySelector('.rec-line-total'); if (lt) lt.textContent = formatMoney(qty * cost);
  });

  document.getElementById('rec-grand-total-display').textContent = formatMoney(grandTotal);
  calculateReceivingDebt();
}

function calculateReceivingDebt() {
  const grandText = document.getElementById('rec-grand-total-display').textContent.replace(/[^\d.]/g, '');
  const grandTotal = parseFloat(grandText) || 0;
  const paidInput = document.getElementById('rec-paid-amount');
  const paid = Math.max(0, parseFloat(paidInput.value) || 0);

  const unpaidDebt = Math.max(0, grandTotal - paid);
  document.getElementById('rec-unpaid-debt-display').textContent = formatMoney(unpaidDebt);
}

function toggleNewSupplierInputs() {
  const val = document.getElementById('rec-supplier-select').value;
  const box = document.getElementById('new-supplier-box');
  box.style.display = val === 'NEW' ? 'block' : 'none';
}

async function handleReceiveGoods(e) {
  e.preventDefault();
  const supVal = document.getElementById('rec-supplier-select').value;
  let supplierId = supVal && supVal !== 'NEW' ? parseInt(supVal) : null;
  let newSupName = supVal === 'NEW' ? document.getElementById('rec-new-sup-name').value.trim() : null;
  let newSupPhone = supVal === 'NEW' ? document.getElementById('rec-new-sup-phone').value.trim() : null;
  let newSupAddress = supVal === 'NEW' ? document.getElementById('rec-new-sup-address').value.trim() : null;

  if (!supplierId && !newSupName) {
    alert('እባክዎ አቅራቢ ይምረጡ ወይም አዲስ አቅራቢ ስም ያስገቡ');
    return;
  }

  const rows = document.querySelectorAll('#rec-items-container > div');
  if (rows.length === 0) {
    alert('እባክዎ ቢያንስ አንድ የሚረከቡት ዕቃ ያስገቡ');
    return;
  }

  let items = [];
  rows.forEach((row) => {
    const prodId = parseInt(row.querySelector('.rec-item-prod')?.value) || 0;
    const qty = parseFloat(row.querySelector('.rec-item-qty')?.value) || 0;
    const cost = parseFloat(row.querySelector('.rec-item-cost')?.value) || 0;
    if (prodId > 0 && qty > 0) {
      items.push({ product_id: prodId, quantity: qty, unit_price: cost });
    }
  });

  if (items.length === 0) {
    alert('እባክዎ ትክክለኛ እቃዎችንና መጠናቸውን ያስገቡ');
    return;
  }

  const recTotal = Math.round(items.reduce((t, i) => t + i.quantity * i.unit_price, 0) * 100) / 100;
  const paidAmount = parseFloat(document.getElementById('rec-paid-amount').value) || 0;
  if (paidAmount > recTotal) { alert('የተከፈለው ገንዘብ ከጠቅላላ የግዢ ዋጋ መብለጥ የለበትም'); return; }
  const paymentAccId = document.getElementById('rec-payment-account').value;
  const notes = document.getElementById('rec-notes').value.trim();

  if (paidAmount > 0 && !paymentAccId) {
    alert('የተከፈለ ገንዘብ ካለ የተከፈለበትን አካውንት ይምረጡ');
    return;
  }

  const payload = {
    uuid: 'pur-' + bin2hex(8),
    supplier_id: supplierId,
    new_supplier_name: newSupName,
    new_supplier_phone: newSupPhone,
    new_supplier_address: newSupAddress,
    purchase_date: localNow(),
    paid_amount: paidAmount,
    payment_account_id: paymentAccId ? parseInt(paymentAccId) : null,
    account_id: paymentAccId ? parseInt(paymentAccId) : null,
    supplier_name: supVal === 'NEW' ? newSupName : ((document.getElementById('rec-supplier-select').selectedOptions[0] || {}).text || ''),
    total_amount: recTotal,
    grand_total: recTotal,
    unpaid_balance: Math.max(0, Math.round((recTotal - paidAmount) * 100) / 100),
    payment_status: paidAmount >= recTotal ? 'paid' : (paidAmount > 0 ? 'partial' : 'credit'),
    notes,
    items
  };

  try {
    const res = await API.request('purchases.php?action=create', {
      method: 'POST',
      body: JSON.stringify(payload)
    });

    if (res.success) {
      alert(`እቃው በተሳካ ሁኔታ ተረክቧል! ክምችት ጨምሯል።\nየአቅራቢው አሁን ያለ ጠቅላላ ዕዳ: ${formatMoney(res.data.supplier_total_debt)}`);
      closeModal('modal-receive-goods');
      resetReceiveForm();
      loadReceivingData();
      loadInitialData(); // ክምችቶችን ማደስ
      loadDashboard('today');
    } else {
      if (res.offline) {
        // ከመስመር ውጭ እቃዎችን በክምችት መደመር፣ የአቅራቢ ዕዳ ማስላት እና ወረፋ መያዝ
        const offlineRec = await DB.applyOfflineReceiving(payload);
        API.updateStatusBadge();
        alert('ኢንተርኔት የለም፤ እቃ ርክክቡ ከመስመር ውጭ በተሳካ ሁኔታ ተመዝግቧል! ክምችት ጨምሯል፤ የአቅራቢ ዕዳ ታድሷል። ኢንተርኔት ሲመጣ በራስ-ሰር ይመሳሰላል።');
        closeModal('modal-receive-goods');
        resetReceiveForm();
        loadReceivingData(); // በአካባቢው የተመዘገበውን ርክክብ ማሳየት
        loadInitialData(); // በአካባቢው የጨመረውን ክምችት ማደስ
        loadDashboard('today'); // ዳሽቦርድ ማደስ
      } else {
        alert(res.error || 'እቃውን መረከብ አልተሳካም');
      }
    }
  } catch (err) {
    alert('የርክክብ ስህተት: ' + err.message);
  }
}

// =========================================================================
// 8. የአቅራቢ ሂሳብ ዝርዝር እና ታሪክ (Supplier Statement & Ledger - Offline-First Cache & Sync)
// =========================================================================
async function viewSupplierStatement(supplierId) {
  // 1. መጀመሪያ ከአካባቢው (IndexedDB) በማዘጋጀት ወዲያውኑ ማሳየት
  const [localPurchases, localContacts] = await Promise.all([
    DB.getLocalPurchases(),
    DB.getLocalContacts('supplier')
  ]);

  const sup = (localContacts || []).find((c) => parseInt(c.id) === parseInt(supplierId));
  if (sup) {
    const supPurchases = (localPurchases || []).filter((p) => parseInt(p.supplier_id) === parseInt(supplierId));
    let totalPurchases = 0;
    let totalPaid = 0;
    let totalUnits = 0;

    supPurchases.forEach((p) => {
      totalPurchases += parseFloat(p.grand_total || 0);
      totalPaid += parseFloat(p.paid_amount || 0);
      if (p.items) {
        p.items.forEach((it) => { totalUnits += parseFloat(it.quantity || 0); });
      }
    });

    const localData = {
      supplier: {
        id: sup.id,
        name: sup.name,
        phone: sup.phone,
        address: sup.address,
        outstanding_balance: parseFloat(sup.current_balance || (totalPurchases - totalPaid))
      },
      summary: {
        total_goods_received_units: totalUnits,
        total_purchase_amount: totalPurchases,
        total_payments_made: totalPaid,
        outstanding_balance: parseFloat(sup.current_balance || (totalPurchases - totalPaid))
      },
      purchases: supPurchases,
      payments: []
    };

    currentSupplierStatementData = localData;
    renderSupplierStatement(localData);
    switchPage('page-supplier-details');
  }

  // 2. ኦንላይን ከሆንን ከሰርቨር API አዲሱን ዳታ ማምጣት እና ማደስ
  if (API.isOnline) {
    try {
      const res = await API.request(`contacts.php?action=supplier_statement&supplier_id=${supplierId}`);
      if (res.success) {
        currentSupplierStatementData = res.data;
        renderSupplierStatement(res.data);
      }
    } catch (err) {
      console.error('Supplier statement online error:', err);
    }
  }
}

function renderSupplierStatement(data) {
  const sup = data.supplier;
  const sm = data.summary;

  document.getElementById('stmt-supplier-name').textContent = sup.name;
  document.getElementById('stmt-supplier-phone').textContent = `ስልክ፡ ${sup.phone || '-'}`;
  document.getElementById('stmt-supplier-address').textContent = `አድራሻ፡ ${sup.address || '-'}`;

  document.getElementById('stmt-goods-units').textContent = sm.total_goods_received_units;
  document.getElementById('stmt-total-purchase').textContent = formatMoney(sm.total_purchase_amount);
  document.getElementById('stmt-total-paid').textContent = formatMoney(sm.total_payments_made);
  document.getElementById('stmt-outstanding-balance').textContent = formatMoney(sm.outstanding_balance);

  // ርክክቦችን ማሳየት
  renderStatementPurchases(data.purchases);
  // ክፍያዎችን ማሳየት
  renderStatementPayments(data.payments);
}

function renderStatementPurchases(purchases) {
  const container = document.getElementById('stmt-purchases-container');
  if (!purchases || purchases.length === 0) {
    container.innerHTML = `<p style="color:var(--text-muted); text-align:center; padding:12px;">ምንም የእቃ ርክክብ የለም</p>`;
    return;
  }

  let html = '';
  purchases.forEach((p) => {
    let itemsText = p.items.map((it) => `${escapeHtml(it.product_name_am)} (${it.quantity} × ${formatMoney(it.unit_price)})`).join(', ');
    const statusClass = p.payment_status === 'paid' ? 'paid' : (p.payment_status === 'partial' ? 'partial' : 'credit');
    const statusLabel = p.payment_status === 'paid' ? 'ሙሉ የተከፈለ' : (p.payment_status === 'partial' ? 'በከፊል' : 'በብድር / ያልተከፈለ');
    const ethD = typeof ethDateTime === 'function' ? ethDateTime(p.purchase_date) : p.purchase_date;

    html += `
      <div class="trx-card" style="cursor:pointer;" onclick="openPurchaseFlowModal(${p.id})">
        <div class="trx-row">
          <span class="trx-title">ርክክብ #${p.id}</span>
          <span class="badge-tag ${statusClass}">${statusLabel}</span>
        </div>
        <div class="trx-items-summary">${itemsText}</div>
        <div class="trx-row">
          <span class="trx-date">${escapeHtml(ethD || p.purchase_date)} <small style="color:var(--text-muted);">(${escapeHtml(String(p.purchase_date || '').slice(0, 10))})</small></span>
          <span class="trx-amount">${formatMoney(p.grand_total)}</span>
        </div>
        <div class="trx-row" style="font-size:0.75rem; border-top:1px dashed var(--border-color); padding-top:4px;">
          <span>የተከፈለ፡ <strong>${formatMoney(p.paid_amount)}</strong></span>
          ${p.unpaid_balance > 0
            ? `<span style="color:var(--danger); font-weight:700;">የቀረ ዕዳ፡ ${formatMoney(p.unpaid_balance)}</span>`
            : `<span style="color:var(--primary); font-weight:700;">✔ ሙሉ ተከፍሏል</span>`}
        </div>
        <div style="text-align:right; font-size:0.72rem; color:var(--primary); font-weight:700; margin-top:4px;">የክፍያ ፍሰት እና ደረሰኝ እይ ▸</div>
      </div>
    `;
  });
  container.innerHTML = html;
}

function renderStatementPayments(payments) {
  const container = document.getElementById('stmt-payments-container');
  if (!payments || payments.length === 0) {
    container.innerHTML = `<p style="color:var(--text-muted); text-align:center; padding:12px;">ምንም የተመዘገበ ክፍያ የለም</p>`;
    return;
  }

  let html = '';
  payments.forEach((py) => {
    const ethD = typeof ethDateTime === 'function' ? ethDateTime(py.payment_date) : py.payment_date;
    html += `
      <div class="trx-card" style="border-left:3px solid var(--primary);">
        <div class="trx-row">
          <span class="trx-title">የተከፈለ ክፍያ</span>
          <span class="badge-tag paid">ተከፍሏል</span>
        </div>
        <div class="trx-row">
          <span style="font-size:0.8rem; color:var(--text-secondary);">${escapeHtml(py.account_name_am || 'ባንክ/ጥሬ ገንዘብ')} - ${escapeHtml(py.notes || '')}</span>
          <span style="font-weight:800; color:var(--primary); font-size:0.95rem;">${formatMoney(py.amount)}</span>
        </div>
        <div class="trx-row">
          <span class="trx-date">${escapeHtml(ethD || py.payment_date)} <small style="color:var(--text-muted);">(${escapeHtml(String(py.payment_date || '').slice(0, 10))})</small></span>
          <span style="font-size:0.72rem; color:var(--text-muted);">ፈጻሚ: ${escapeHtml(py.paid_by_name || 'Admin')}</span>
        </div>
      </div>
    `;
  });
  container.innerHTML = html;
}

function openEditSupplierModal() {
  if (!currentSupplierStatementData || !currentSupplierStatementData.supplier) return;
  const sup = currentSupplierStatementData.supplier;
  document.getElementById('edit-sup-id').value = sup.id;
  document.getElementById('edit-sup-name').value = sup.name || '';
  document.getElementById('edit-sup-phone').value = sup.phone || '';
  document.getElementById('edit-sup-address').value = sup.address || '';
  document.getElementById('edit-sup-notes').value = sup.notes || '';
  openModal('modal-edit-supplier');
}

async function handleUpdateSupplier(e) {
  e.preventDefault();
  const id = parseInt(document.getElementById('edit-sup-id').value, 10);
  const name = document.getElementById('edit-sup-name').value.trim();
  const phone = document.getElementById('edit-sup-phone').value.trim();
  const address = document.getElementById('edit-sup-address').value.trim();
  const notes = document.getElementById('edit-sup-notes').value.trim();
  if (!id || !name) { showToast('የአቅራቢ ስም ያስገቡ', true); return; }
  try {
    const res = await API.request('contacts.php?action=update', {
      method: 'POST',
      body: JSON.stringify({ id, name, phone, address, notes })
    });
    if (res.success) {
      closeModal('modal-edit-supplier');
      await viewSupplierStatement(id);
      loadSuppliers();
      showToast('የአቅራቢው መረጃ ተስተካክሏል!');
    } else {
      showToast(res.error || 'ማስተካከል አልተሳካም', true);
    }
  } catch (err) {
    showToast('ስህተት: ' + err.message, true);
  }
}

function getPaymentsForPurchaseFlow(p) {
  const data = currentSupplierStatementData || {};
  const allPay = data.payments || [];
  const purchases = (data.purchases || []).slice().sort((a, b) =>
    String(a.purchase_date).localeCompare(String(b.purchase_date)) || (parseInt(a.id, 10) - parseInt(b.id, 10)));
  const settlements = allPay
    .filter((py) => py.transaction_type === 'supplier_debt_settlement')
    .slice().sort((a, b) => String(a.payment_date).localeCompare(String(b.payment_date)));

  // የዕዳ ክፍያዎችን (settlements) በFIFO ቅደም ተከተል በርክክቦች ላይ መመደብ —
  // እያንዳንዱ ርክክብ የራሱን ክፍያዎች ብቻ ያሳያል (የሌላ ርክክብ ክፍያ አይቀላቀልም)
  const attributed = {}; // purchaseId -> [payment slices]
  const settlementLeft = settlements.map((py) => ({ py, left: parseFloat(py.amount) || 0 }));
  purchases.forEach((pur) => {
    const directPaid = allPay
      .filter((py) => py.transaction_type === 'purchase' && py.reference_id === (pur.uuid || ''))
      .reduce((sum, py) => sum + (parseFloat(py.amount) || 0), 0);
    let need = Math.max(0, (parseFloat(pur.grand_total) || 0) - directPaid);
    attributed[pur.id] = [];
    for (const s of settlementLeft) {
      if (need <= 0.004) break;
      if (s.left <= 0.004) continue;
      const take = Math.min(s.left, need);
      attributed[pur.id].push(Object.assign({}, s.py, { amount: Math.round(take * 100) / 100, _fifo_slice: take < (parseFloat(s.py.amount) || 0) - 0.004 }));
      s.left = Math.round((s.left - take) * 100) / 100;
      need = Math.round((need - take) * 100) / 100;
    }
  });

  const direct = allPay.filter((py) => py.transaction_type === 'purchase' && py.reference_id === (p.uuid || ''));
  return direct.concat(attributed[p.id] || [])
    .slice().sort((a, b) => String(a.payment_date).localeCompare(String(b.payment_date)));
}

function openPurchaseFlowModal(purchaseId) {
  if (!currentSupplierStatementData) return;
  const sup = currentSupplierStatementData.supplier;
  const p = (currentSupplierStatementData.purchases || []).find((x) => parseInt(x.id, 10) === parseInt(purchaseId, 10));
  if (!p) return;

  const ethPurDate = typeof ethDateTime === 'function' ? ethDateTime(p.purchase_date) : p.purchase_date;
  const flowPayments = getPaymentsForPurchaseFlow(p);
  const itemsRows = (p.items || []).map((it) => `
    <div style="display:flex; justify-content:space-between; padding:4px 0; border-bottom:1px dashed var(--border-color); font-size:0.84rem;">
      <span>${escapeHtml(it.product_name_am)} (${it.quantity} × ${formatMoney(it.unit_price)})</span>
      <strong>${formatMoney(it.total_price)}</strong>
    </div>
  `).join('');

  const payRows = flowPayments.length > 0
    ? flowPayments.map((py, idx) => {
        const dEth = typeof ethDateTime === 'function' ? ethDateTime(py.payment_date) : py.payment_date;
        return `
          <div style="display:flex; justify-content:space-between; align-items:center; padding:6px 8px; background:var(--bg-subtle); border-left:3px solid var(--primary); border-radius:6px; margin-bottom:6px; font-size:0.82rem;">
            <div>
              <div style="font-weight:700;">${idx + 1}ኛ ክፍያ — ${escapeHtml(py.account_name_am || '')}${py._fifo_slice ? ' <span style="font-weight:400; color:var(--text-muted);">(የጠቅላላ ክፍያው ክፍል)</span>' : ''}</div>
              <div style="font-size:0.74rem; color:var(--text-muted);">${escapeHtml(dEth)} (${escapeHtml(String(py.payment_date || '').slice(0, 10))})</div>
            </div>
            <strong style="color:var(--primary);">${formatMoney(py.amount)}</strong>
          </div>
        `;
      }).join('')
    : `<p style="color:var(--text-muted); font-size:0.82rem;">እስካሁን ምንም ክፍያ አልተፈጸመም</p>`;

  const finished = p.unpaid_balance <= 0.004;
  document.getElementById('pf-modal-title').textContent = `📦 ርክክብ #${p.id} — ${sup.name}`;
  document.getElementById('pf-modal-body').innerHTML = `
    <div style="font-size:0.82rem; color:var(--text-secondary); margin-bottom:10px;">
      <div><strong>አቅራቢ:</strong> ${escapeHtml(sup.name)} ${sup.phone ? `(${escapeHtml(sup.phone)})` : ''}</div>
      <div><strong>የመጣበት ቀን:</strong> ${escapeHtml(ethPurDate)} (${escapeHtml(String(p.purchase_date || '').slice(0, 10))})</div>
    </div>
    <div style="margin-bottom:12px;">
      <div style="font-weight:800; font-size:0.85rem; margin-bottom:4px;">የተረከቡት እቃዎች</div>
      ${itemsRows}
    </div>
    <div style="margin-bottom:12px;">
      <div style="font-weight:800; font-size:0.85rem; margin-bottom:6px;">የክፍያ ፍሰት (${flowPayments.length} ክፍያዎች)</div>
      ${payRows}
    </div>
    <div style="background:${finished ? '#ecfdf5' : '#fef2f2'}; border:1px solid ${finished ? '#a7f3d0' : '#fecaca'}; border-radius:10px; padding:10px; margin-bottom:12px; font-size:0.86rem;">
      <div style="display:flex; justify-content:space-between;"><span>ጠቅላላ ዋጋ:</span><strong>${formatMoney(p.grand_total)}</strong></div>
      <div style="display:flex; justify-content:space-between;"><span>የተከፈለ:</span><strong style="color:var(--primary);">${formatMoney(p.paid_amount)}</strong></div>
      <div style="display:flex; justify-content:space-between; margin-top:4px; padding-top:4px; border-top:1px dashed var(--border-color);">
        <span>ውጤት / ቀሪ ዕዳ:</span>
        <strong style="color:${finished ? 'var(--primary)' : 'var(--danger)'};">
          ${finished ? '✔ ሙሉ ተከፍሏል (0.00 ETB)' : formatMoney(p.unpaid_balance)}
        </strong>
      </div>
    </div>
    <button type="button" class="btn btn-primary" style="width:100%;" onclick="printSupplierPurchaseReceipt(${p.id})">🖨️ ለአቅራቢ ደረሰኝ አትም (Print Receipt)</button>
  `;
  openModal('modal-purchase-flow');
}

function printSupplierPurchaseReceipt(purchaseId) {
  if (!currentSupplierStatementData) return;
  const sup = currentSupplierStatementData.supplier;
  const p = (currentSupplierStatementData.purchases || []).find((x) => parseInt(x.id, 10) === parseInt(purchaseId, 10));
  if (!p) return;

  const ethPurDate = typeof ethDateTime === 'function' ? ethDateTime(p.purchase_date) : p.purchase_date;
  const flowPayments = getPaymentsForPurchaseFlow(p);
  const finished = p.unpaid_balance <= 0.004;

  const itemsHtml = (p.items || []).map((it) => `
    <div style="display:flex; justify-content:space-between; margin:3px 0;">
      <span>${escapeHtml(it.product_name_am)} (${it.quantity} × ${formatMoney(it.unit_price)})</span>
      <span>${formatMoney(it.total_price)}</span>
    </div>
  `).join('');

  const payHtml = flowPayments.map((py, idx) => {
    const dEth = typeof ethDateTime === 'function' ? ethDateTime(py.payment_date) : py.payment_date;
    return `
      <div style="display:flex; justify-content:space-between; margin:3px 0; font-size:0.78rem;">
        <span>${idx + 1}. ${escapeHtml(dEth)} (${escapeHtml(py.account_name_am || '')})${py._fifo_slice ? ' (የክፍያው ክፍል)' : ''}</span>
        <strong>${formatMoney(py.amount)}</strong>
      </div>
    `;
  }).join('') || '<div style="font-size:0.78rem; color:#64748b;">ምንም ክፍያ አልተፈጸመም</div>';

  const box = document.getElementById('receipt-content-box');
  if (!box) return;
  box.innerHTML = `
    <div style="text-align:center; margin-bottom:10px;">
      <h3 style="margin:0; font-size:1.1rem;">ተክሉ ፉድ እና ቢዝነስ</h3>
      <p style="margin:2px 0; font-size:0.8rem; color:#64748b;">የአቅራቢ ርክክብ እና ክፍያ ደረሰኝ</p>
    </div>
    <div style="border-top:1px dashed #cbd5e1; border-bottom:1px dashed #cbd5e1; padding:6px 0; font-size:0.8rem; margin-bottom:8px;">
      <div><strong>ርክክብ ቁጥር:</strong> #${p.id}</div>
      <div><strong>አቅራቢ:</strong> ${escapeHtml(sup.name)} ${sup.phone ? `(${escapeHtml(sup.phone)})` : ''}</div>
      <div><strong>የመጣበት ቀን (ኢት.):</strong> ${escapeHtml(ethPurDate)}</div>
    </div>
    <div style="font-size:0.8rem; margin-bottom:8px;">
      <div style="font-weight:700; margin-bottom:3px;">እቃዎች:</div>
      ${itemsHtml}
    </div>
    <div style="border-top:1px dashed #cbd5e1; padding-top:6px; margin-bottom:8px;">
      <div style="font-weight:700; font-size:0.8rem; margin-bottom:3px;">የክፍያ ታሪክ:</div>
      ${payHtml}
    </div>
    <div style="border-top:1px solid #0f172a; padding-top:6px; font-size:0.85rem;">
      <div style="display:flex; justify-content:space-between;"><span>ጠቅላላ ዋጋ:</span><strong>${formatMoney(p.grand_total)}</strong></div>
      <div style="display:flex; justify-content:space-between;"><span>ጠቅላላ የተከፈለ:</span><strong>${formatMoney(p.paid_amount)}</strong></div>
      <div style="display:flex; justify-content:space-between; font-size:0.95rem; margin-top:4px;">
        <span>ቀሪ ዕዳ / ሁኔታ:</span>
        <strong>${finished ? '✔ ሙሉ ተከፍሏል (0.00 ETB)' : formatMoney(p.unpaid_balance)}</strong>
      </div>
    </div>
  `;
  closeModal('modal-purchase-flow');
  openModal('modal-receipt');
}

function printSupplierFullReceipt() {
  if (!currentSupplierStatementData) return;
  const sup = currentSupplierStatementData.supplier;
  const sm = currentSupplierStatementData.summary;
  const payments = (currentSupplierStatementData.payments || []).slice().reverse();
  const nowEth = typeof ethDateTime === 'function' ? ethDateTime(localNow()) : localNow();
  const finished = sm.outstanding_balance <= 0.004;

  const payHtml = payments.map((py, idx) => {
    const dEth = typeof ethDateTime === 'function' ? ethDateTime(py.payment_date) : py.payment_date;
    return `
      <div style="display:flex; justify-content:space-between; margin:3px 0; font-size:0.78rem;">
        <span>${idx + 1}. ${escapeHtml(dEth)} (${escapeHtml(py.account_name_am || '')})</span>
        <strong>${formatMoney(py.amount)}</strong>
      </div>
    `;
  }).join('') || '<div style="font-size:0.78rem; color:#64748b;">ምንም ክፍያ አልተፈጸመም</div>';

  const box = document.getElementById('receipt-content-box');
  if (!box) return;
  box.innerHTML = `
    <div style="text-align:center; margin-bottom:10px;">
      <h3 style="margin:0; font-size:1.1rem;">ተክሉ ፉድ እና ቢዝነስ</h3>
      <p style="margin:2px 0; font-size:0.8rem; color:#64748b;">የአቅራቢ ጠቅላላ ሂሳብ ደረሰኝ</p>
    </div>
    <div style="border-top:1px dashed #cbd5e1; border-bottom:1px dashed #cbd5e1; padding:6px 0; font-size:0.8rem; margin-bottom:8px;">
      <div><strong>አቅራቢ:</strong> ${escapeHtml(sup.name)}</div>
      <div><strong>ስልክ:</strong> ${escapeHtml(sup.phone || '-')} | <strong>አድራሻ:</strong> ${escapeHtml(sup.address || '-')}</div>
      <div><strong>የህትመት ቀን (ኢት.):</strong> ${escapeHtml(nowEth)}</div>
    </div>
    <div style="margin-bottom:8px;">
      <div style="font-weight:700; font-size:0.8rem; margin-bottom:3px;">የተፈጸሙ ክፍያዎች (${payments.length}):</div>
      ${payHtml}
    </div>
    <div style="border-top:1px solid #0f172a; padding-top:6px; font-size:0.85rem;">
      <div style="display:flex; justify-content:space-between;"><span>ጠቅላላ የግዢ መጠን:</span><strong>${formatMoney(sm.total_purchase_amount)}</strong></div>
      <div style="display:flex; justify-content:space-between;"><span>ጠቅላላ የተከፈለ:</span><strong>${formatMoney(sm.total_payments_made)}</strong></div>
      <div style="display:flex; justify-content:space-between; font-size:0.95rem; margin-top:4px;">
        <span>ቀሪ ዕዳ / ውጤት:</span>
        <strong>${finished ? '✔ ሙሉ ተከፍሏል (0.00 ETB)' : formatMoney(sm.outstanding_balance)}</strong>
      </div>
    </div>
  `;
  openModal('modal-receipt');
}

function filterSupplierTx(status, btnEl) {
  btnEl.parentElement.querySelectorAll('.btn').forEach((b) => b.classList.remove('active'));
  btnEl.classList.add('active');

  if (!currentSupplierStatementData) return;
  let allP = currentSupplierStatementData.purchases;

  if (status === 'paid') allP = allP.filter((p) => p.payment_status === 'paid');
  else if (status === 'partial') allP = allP.filter((p) => p.payment_status === 'partial');
  else if (status === 'unpaid') allP = allP.filter((p) => p.payment_status === 'credit' || p.unpaid_balance > 0);

  renderStatementPurchases(allP);
}

function openSupplierPaymentModal() {
  if (!currentSupplierStatementData) return;
  const sup = currentSupplierStatementData.supplier;
  document.getElementById('sp-supplier-id').value = sup.id;
  document.getElementById('sp-supplier-name').value = sup.name;
  document.getElementById('sp-current-debt').value = formatMoney(sup.outstanding_balance);
  document.getElementById('sp-amount').value = '';
  document.getElementById('sp-new-debt').value = formatMoney(sup.outstanding_balance);
  document.getElementById('sp-notes').value = '';
  openModal('modal-supplier-payment');
}

function calculateRemainingSupplierDebt() {
  if (!currentSupplierStatementData) return;
  const currentDebt = currentSupplierStatementData.supplier.outstanding_balance;
  const amt = parseFloat(document.getElementById('sp-amount').value) || 0;
  const newDebt = Math.max(0, currentDebt - amt);
  document.getElementById('sp-new-debt').value = formatMoney(newDebt);
}

async function handleSupplierPayment(e) {
  e.preventDefault();
  if (_activeSubmitLocks.has('supplier_pay')) return;
  const submitBtn = e.target.querySelector('button[type="submit"]');
  const supplierId = parseInt(document.getElementById('sp-supplier-id').value);
  const accountId = parseInt(document.getElementById('sp-account-id').value);
  const amount = parseFloat(document.getElementById('sp-amount').value) || 0;
  const notes = document.getElementById('sp-notes').value.trim();

  if (amount <= 0 || !accountId) {
    alert('እባክዎ ትክክለኛ የክፍያ መጠን እና አካውንት ይምረጡ');
    return;
  }
  _activeSubmitLocks.add('supplier_pay');
  if (submitBtn) submitBtn.disabled = true;

  const payload = {
    supplier_id: supplierId,
    account_id: accountId,
    amount,
    payment_date: localNow(),
    notes
  };

  try {
    const res = await API.request('contacts.php?action=make_payment', {
      method: 'POST',
      body: JSON.stringify(payload)
    });

    if (res.success) {
      alert(`ክፍያው በተሳካ ሁኔታ ተፈጽሟል!\nየአቅራቢው አዲሱ ቀሪ ዕዳ: ${formatMoney(res.data.new_balance)}`);
      closeModal('modal-supplier-payment');
      viewSupplierStatement(supplierId); // ሂሳቡን ማደስ
      loadDashboard('today');
    } else {
      if (res.offline) {
        payload.uuid = 'sup-pay-' + supplierId + '-' + bin2hex(6);
        await DB.applyOfflineSupplierPayment({
          ...payload,
          contact_id: supplierId
        });
        API.updateStatusBadge();
        alert('ኢንተርኔት የለም፤ ክፍያው ከመስመር ውጭ በተሳካ ሁኔታ ተመዝግቧል! የአቅራቢው ዕዳ እና የሂሳብ ሚዛን ቀንሷል። ኢንተርኔት ሲመጣ በራስ-ሰር ይመሳሰላል።');
        closeModal('modal-supplier-payment');
        viewSupplierStatement(supplierId); // በአካባቢው የዘመነውን ሂሳብ ማሳየት
        loadDashboard('today');
      } else {
        alert(res.error || 'ክፍያውን መመዝገብ አልተሳካም');
      }
    }
  } catch (err) {
    alert('የክፍያ ስህተት: ' + err.message);
  } finally {
    _activeSubmitLocks.delete('supplier_pay');
    if (submitBtn) submitBtn.disabled = false;
  }
}

// =========================================================================
// 9. የምግብ ፈጠራ እና ሬሲፒ (Food Creation & Recipes - Offline-First Cache & Sync)
// =========================================================================
async function loadFoodRecipes(skipLocal = false) {
  // 1. መጀመሪያ ከአካባቢው (IndexedDB) በማንበብ ወዲያውኑ UI ማሳየት
  // skipLocal=true (just after a save): the cached list is stale by
  // definition, so go straight to the server instead of flashing it.
  if (!skipLocal) {
    const localRecs = await DB.getLocalRecipes();
    if (localRecs && localRecs.length > 0) {
      globalFoodRecipes = localRecs;
      renderFoodRecipes(globalFoodRecipes);
    }
  }

  // 2. ኦንላይን ከሆንን ከሰርቨር API አዲሱን ዳታ ማምጣት እና ማደስ
  if (API.isOnline) {
    try {
      const res = await API.request('recipes.php?action=list');
      if (res.success) {
        globalFoodRecipes = res.data.foods || [];
        globalAvailableIngredients = res.data.available_ingredients || [];
        renderFoodRecipes(globalFoodRecipes);
        DB.cacheRecipes(globalFoodRecipes).catch(() => {});
        // ከመስመር ውጭ የተፈጠረ ምግብ ከተመሳሰለ በኋላ፣ የአካባቢው
        // 'local-food-*' ቅጂ ከሰርቨር ዝርዝር ጋር እንዳይደገም አጽዳ።
        DB.pruneLocalRecipes(globalFoodRecipes).catch(() => {});
      }
    } catch (e) {
      console.error('Recipes load error:', e);
    }
  }
}

function renderFoodRecipes(foods) {
  const container = document.getElementById('food-recipes-cards-container');
  const countBadge = document.getElementById('recipes-count-badge');
  countBadge.textContent = `${foods.length} ምግቦች`;

  if (foods.length === 0) {
    container.innerHTML = `<p style="color:var(--text-muted); text-align:center; padding:16px;">ምንም የተመዘገበ ምግብ ወይም ሬሲፒ የለም</p>`;
    return;
  }

  let html = '';
  foods.forEach((f) => {
    let ingBadges = (f.ingredients || []).map((ing) => `
      <span style="background:var(--bg-subtle); border:1px solid var(--border-color); padding:2px 6px; border-radius:4px; font-size:0.75rem; white-space:nowrap;">
        ${ing.ingredient_name_am}: <strong>${fmtQty(ing.quantity_needed)} ${ing.unit}</strong>
      </span>
    `).join(' ');

    const servingsColor = f.max_servings > 5 ? 'var(--primary)' : (f.max_servings > 0 ? 'var(--warning)' : 'var(--danger)');

    html += `
      <div class="trx-card" style="margin-bottom:12px; padding:12px;">
        <div class="trx-row">
          <div>
            <div style="font-size:1.05rem; font-weight:800; color:var(--text-main);">${escapeHtml(f.name_am)}</div>
            <div style="font-size:0.75rem; color:var(--text-muted);">${escapeHtml(f.name_en)}</div>
          </div>
          <div style="text-align:right;">
            ${productKindOf(f) === 'sale'
              ? `<div style="font-size:1.1rem; font-weight:800; color:var(--primary);">${formatMoney(f.selling_price)}</div>
                 <div style="font-size:0.7rem; color:var(--text-secondary);">የመሸጫ ዋጋ</div>`
              : `<span class="badge-tag neutral">🧅 ግብዓት ነው</span>`}
          </div>
        </div>

        <div style="margin:8px 0; display:flex; flex-wrap:wrap; gap:4px;">
          ${ingBadges || '<span style="color:var(--text-muted); font-size:0.75rem;">ግብዓቶች አልተያያዙም</span>'}
        </div>

        <div style="display:grid; grid-template-columns:1fr 1fr 1fr; gap:6px; background:var(--bg-subtle); padding:8px; border-radius:var(--radius-sm); font-size:0.75rem; text-align:center;">
          <div>
            <div style="color:var(--text-muted);">የአንድ ሰሃን ማዘጋጃ ወጪ</div>
            <div style="font-weight:700; color:var(--text-main);">${formatMoney(f.cost_per_serving)}</div>
          </div>
          <div>
            <div style="color:var(--text-muted);">የሚጠበቅ ትርፍ</div>
            <div style="font-weight:700; color:var(--primary);">${productKindOf(f) === 'sale' ? formatMoney(f.estimated_profit) : '—'}</div>
          </div>
          <div>
            <div style="color:var(--text-muted);">ሊዘጋጅ የሚችል</div>
            <div style="font-weight:800; color:${servingsColor};">${f.max_servings} ሰርቪንግ</div>
          </div>
        </div>

        <div style="display:flex; justify-content:flex-end; gap:6px; margin-top:8px;">
          <button class="btn btn-secondary btn-sm" onclick="editFoodRecipe(${f.id})">አድስ</button>
          <button class="btn btn-secondary btn-sm" style="color:var(--danger);" style="display:${['super_admin','admin'].includes(currentRole()) ? 'inline-flex' : 'none'};" onclick="deleteFoodRecipe(${f.id})">ሰርዝ</button>
        </div>
      </div>
    `;
  });
  container.innerHTML = html;
}

// MySQL FLOAT values (e.g. 0.2) come back as 0.20000000298023224 — round
// quantities to 6 decimals wherever they are shown or put in a form field
// (0.166667 teff-per-injera must survive an edit round-trip, prod-v14).
function fmtQty(v) {
  const n = parseFloat(v);
  return Number.isFinite(n) ? parseFloat(n.toFixed(6)) : v;
}

function addRecipeIngredientRow(selectedIngId = '', qty = '') {
  const container = document.getElementById('recipe-ingredients-container');
  const rowId = 'rcp-ing-row-' + Date.now() + Math.random().toString(36).substring(2, 5);

  let ingOptions = '<option value="">-- ጥሬ እቃ ይምረጡ --</option>';
  // Prefer the dedicated ingredient list from recipes.php (it carries
  // current_stock); fall back to the full product list.
  const ingSource = (globalAvailableIngredients && globalAvailableIngredients.length > 0) ? globalAvailableIngredients : globalProducts;
  ingSource.forEach((p) => {
    const isSel = p.id === parseInt(selectedIngId) ? 'selected' : '';
    ingOptions += `<option value="${p.id}" data-unit="${p.unit}" data-cost="${p.purchase_cost}" ${isSel}>${escapeHtml(p.name_am)} - ${p.unit}</option>`;
  });

  const rowHtml = `
    <div id="${rowId}" style="display:flex; gap:6px; align-items:center; margin-bottom:8px; background:var(--bg-subtle); padding:6px; border-radius:var(--radius-sm);">
      <select class="form-control rcp-ing-select" style="flex:2;" onchange="calculateRecipeProfit()">
        ${ingOptions}
      </select>
      <input type="number" class="form-control rcp-ing-qty" placeholder="መጠን" step="any" min="0" style="flex:1;" value="${fmtQty(qty)}" oninput="calculateRecipeProfit()">
      <button type="button" class="btn btn-secondary btn-sm" style="color:var(--danger);" onclick="document.getElementById('${rowId}').remove(); calculateRecipeProfit();">ሰርዝ</button>
    </div>
  `;
  container.insertAdjacentHTML('beforeend', rowHtml);
}

function calculateRecipeProfit() {
  const rows = document.querySelectorAll('#recipe-ingredients-container > div');
  let totalCost = 0;

  rows.forEach((row) => {
    const select = row.querySelector('.rcp-ing-select');
    const qty = parseFloat(row.querySelector('.rcp-ing-qty')?.value) || 0;
    if (select && select.selectedIndex > 0) {
      const opt = select.options[select.selectedIndex];
      const cost = parseFloat(opt.getAttribute('data-cost')) || 0;
      totalCost += (qty * cost);
    }
  });

  const batchYield = Math.max(0.0001, parseFloat(document.getElementById('rcp-batch-yield')?.value) || 1);
  const costPerUnit = totalCost / batchYield;

  const sellingPrice = parseFloat(document.getElementById('rcp-selling-price')?.value) || 0;
  const profit = Math.max(0, sellingPrice - costPerUnit);

  const costEl = document.getElementById('rcp-cost-per-serving');
  const profitEl = document.getElementById('rcp-estimated-profit');
  if (costEl) costEl.textContent = formatMoney(costPerUnit);
  if (profitEl) profitEl.textContent = formatMoney(profit);
}

async function handleSaveFoodRecipe(e) {
  e.preventDefault();
  const foodId = document.getElementById('recipe-food-id').value;
  const nameAm = document.getElementById('rcp-food-name-am').value.trim();
  const nameEnInput = document.getElementById('rcp-food-name-en');
  const nameEn = (nameEnInput && nameEnInput.value.trim()) ? nameEnInput.value.trim() : nameAm;
  const foodKind = document.getElementById('rcp-product-kind')?.value || 'sale';
  const sellingPrice = foodKind === 'sale'
    ? (parseFloat(document.getElementById('rcp-selling-price').value) || 0)
    : 0;
  if (foodKind === 'sale' && sellingPrice <= 0) {
    alert('የሽያጭ ምርት የመሸጫ ዋጋ ማስገባት አለበት');
    return;
  }

  const rows = document.querySelectorAll('#recipe-ingredients-container > div');
  if (rows.length === 0) {
    alert('እባክዎ ቢያንስ አንድ ጥሬ እቃ ይምረጡ');
    return;
  }

  const batchYield = Math.max(0.0001, parseFloat(document.getElementById('rcp-batch-yield')?.value) || 1);
  let ingredients = [];
  rows.forEach((row) => {
    const select = row.querySelector('.rcp-ing-select');
    const qty = parseFloat(row.querySelector('.rcp-ing-qty')?.value) || 0;
    if (select && select.selectedIndex > 0 && qty > 0) {
      const opt = select.options[select.selectedIndex];
      let perUnit = Number((qty / batchYield).toFixed(6));
      if (!(perUnit > 0)) perUnit = qty / batchYield; // በጣም ትንሽ መጠን ወደ 0 እንዳይጠጋጋ
      ingredients.push({
        ingredient_product_id: parseInt(select.value),
        quantity_needed: perUnit,
        unit: opt.getAttribute('data-unit') || 'kg'
      });
    }
  });

  if (ingredients.length === 0) {
    alert('እባክዎ ትክክለኛ ግብዓቶችንና መጠናቸውን ያስገቡ');
    return;
  }

  const existingFood = foodId ? (globalFoodRecipes || []).find((f) => f.id === parseInt(foodId)) : null;
  // ነባር ምርት ሲገናኝ የራሱን መለኪያና ምድብ አቆይ (ከምርት ዝርዝሩ) — ወደ plate/ምድብ 4 አትቀይር
  const existingProduct = foodId
    ? ((globalProducts || []).find((p) => parseInt(p.id, 10) === parseInt(foodId, 10)) || existingFood)
    : null;
  const payload = {
    uuid: 'food-' + bin2hex(8),
    food_id: foodId ? parseInt(foodId) : null,
    name_am: nameAm,
    name_en: nameEn,
    selling_price: sellingPrice,
    product_kind: foodKind,
    unit: existingProduct ? (existingProduct.unit || (foodKind === 'ingredient' ? 'piece' : 'plate')) : (foodKind === 'ingredient' ? 'piece' : 'plate'),
    category_id: (existingProduct && existingProduct.category_id)
      ? parseInt(existingProduct.category_id, 10)
      : (foodKind === 'ingredient' ? 1 : 4), // ግብዓት: ጥሬ እቃዎች / የሚሸጥ: የተዘጋጁ ምግቦች
    ingredients
  };

  const submitBtn = e.submitter;
  if (submitBtn) { submitBtn.disabled = true; submitBtn.textContent = 'በመቀመጥ ላይ...'; }
  try {
    const res = await API.request('recipes.php?action=save_recipe', {
      method: 'POST',
      body: JSON.stringify(payload)
    });

    if (res.success) {
      alert('የምግብ ማገናኛው በተሳካ ሁኔታ ተቀምጧል!');
      closeModal('modal-create-food-recipe');
      loadFoodRecipes(true);
      refreshPosProducts(); // አዲሱ ምግብ በ POS grid ውስጥ ወዲያውኑ ይታይ (reload ሳያስፈልግ)
    } else if (res.offline) {
      // ከመስመር ውጭ: ምግቡ በአካባቢው ዝርዝር ውስጥ ወዲያውኑ ይታያል፤
      // ኢንተርኔት ሲመጣ 'create_recipe' ተብሎ ወደ ሰርቨር ይመሳሰላል።
      const ingSource = (globalAvailableIngredients && globalAvailableIngredients.length > 0)
        ? globalAvailableIngredients
        : globalProducts;
      await DB.applyOfflineRecipe(payload, ingSource);
      API.updateStatusBadge();
      alert('ኢንተርኔት የለም፤ ምግቡ ከመስመር ውጭ በተሳካ ሁኔታ ተመዝግቧል! ኢንተርኔት ሲመጣ በራስ-ሰር ይመሳሰላል።');
      closeModal('modal-create-food-recipe');
      loadFoodRecipes(); // በአካባቢው የተመዘገበውን ምግብ ማሳየት
    } else {
      alert(res.error || 'ማስቀመጥ አልተሳካም');
    }
  } catch (err) {
    alert('ስህተት: ' + err.message);
  } finally {
    if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = 'ምግቡን አገናኝ'; }
  }
}

function editFoodRecipe(foodId) {
  const food = globalFoodRecipes.find((f) => f.id === foodId);
  if (!food) return;

  // የConnect modal ሁኔታን ሙሉ በሙሉ ዳግም አስጀምር — የድሮ yield/required select
  // የሬሲፒ መጠኖችን እንዳይበላሽ
  const exWrap = document.getElementById('rcp-existing-wrap');
  if (exWrap) exWrap.style.display = 'none';
  const exSel = document.getElementById('rcp-existing-product');
  if (exSel) { exSel.required = false; exSel.value = ''; }
  const newFields = document.getElementById('rcp-new-food-fields');
  if (newFields) newFields.style.display = 'block';
  const cpBox = document.getElementById('rcp-cost-profit-box');
  if (cpBox) cpBox.style.display = 'block';
  const yieldEl = document.getElementById('rcp-batch-yield');
  if (yieldEl) yieldEl.value = '1';

  document.getElementById('recipe-food-id').value = food.id;
  document.getElementById('rcp-food-name-am').value = food.name_am;
  const nameEnEl = document.getElementById('rcp-food-name-en');
  if (nameEnEl) nameEnEl.value = food.name_en || '';
  document.getElementById('rcp-selling-price').value = food.selling_price;
  const kindSel = document.getElementById('rcp-product-kind');
  if (kindSel) kindSel.value = productKindOf(food);
  onFoodKindChange();

  const container = document.getElementById('recipe-ingredients-container');
  container.innerHTML = '';
  (food.ingredients || []).forEach((ing) => {
    addRecipeIngredientRow(ing.ingredient_product_id, ing.quantity_needed);
  });
  calculateRecipeProfit();
  const titleEl = document.getElementById('food-modal-title');
  if (titleEl) titleEl.textContent = 'ምግብ አድስ';
  openModal('modal-create-food-recipe');
}

// "New food" must start from a blank form: the modal keeps the previous
// edit's values otherwise. Resets the hidden id, names, price, cost/profit
// display and ingredient rows, restores the "new" title, then opens it.
function onSelectExistingRecipeProduct() {
  const sel = document.getElementById('rcp-existing-product');
  const pid = parseInt(sel?.value || '0', 10);
  const newFields = document.getElementById('rcp-new-food-fields');
  if (!pid) {
    if (newFields) newFields.style.display = 'block';
    document.getElementById('recipe-food-id').value = '';
    document.getElementById('rcp-food-name-am').value = '';
    document.getElementById('rcp-selling-price').value = '';
    onFoodKindChange();
    return;
  }
  const p = (globalProducts || []).find((x) => parseInt(x.id, 10) === pid);
  if (!p) return;
  if (newFields) newFields.style.display = 'none';
  document.getElementById('recipe-food-id').value = String(p.id);
  document.getElementById('rcp-food-name-am').value = p.name_am || '';
  const kindSel = document.getElementById('rcp-product-kind');
  if (kindSel) kindSel.value = productKindOf(p);
  document.getElementById('rcp-selling-price').value = p.selling_price > 0 ? p.selling_price : '';
  onFoodKindChange();
}

function openConnectProductsModal() {
  document.getElementById('recipe-food-id').value = '';
  const exWrap = document.getElementById('rcp-existing-wrap');
  if (exWrap) exWrap.style.display = 'grid';
  const newFields = document.getElementById('rcp-new-food-fields');
  if (newFields) newFields.style.display = 'none';
  const cpBox = document.getElementById('rcp-cost-profit-box');
  if (cpBox) cpBox.style.display = 'none';
  const exSel = document.getElementById('rcp-existing-product');
  if (exSel) {
    exSel.required = true;
    exSel.innerHTML = '<option value="">-- ምርት ይምረጡ (ምሳሌ: እንጀራ) --</option>' +
      (globalProducts || []).map((p) => `<option value="${p.id}">${escapeHtml(p.name_am)} (${productKindOf(p) === 'sale' ? 'የሽያጭ' : 'ግብዓት'} · ${escapeHtml(p.unit)})</option>`).join('');
    exSel.value = '';
  }
  document.getElementById('rcp-food-name-am').value = '';
  document.getElementById('rcp-selling-price').value = '';
  const yieldEl = document.getElementById('rcp-batch-yield');
  if (yieldEl) yieldEl.value = '1';
  const costEl = document.getElementById('rcp-cost-per-serving');
  if (costEl) costEl.textContent = '0.00 ETB';
  const profitEl = document.getElementById('rcp-estimated-profit');
  if (profitEl) profitEl.textContent = '0.00 ETB';
  const titleEl = document.getElementById('food-modal-title');
  if (titleEl) titleEl.textContent = '🔗 ምርቶችን አገናኝ';
  const container = document.getElementById('recipe-ingredients-container');
  if (container) container.innerHTML = '';
  if (typeof addRecipeIngredientRow === 'function') addRecipeIngredientRow();
  openModal('modal-create-food-recipe');
}

function openNewFoodModal() {
  document.getElementById('recipe-food-id').value = '';
  const exWrap = document.getElementById('rcp-existing-wrap');
  if (exWrap) exWrap.style.display = 'none';
  const newFields = document.getElementById('rcp-new-food-fields');
  if (newFields) newFields.style.display = 'block';
  const cpBox = document.getElementById('rcp-cost-profit-box');
  if (cpBox) cpBox.style.display = 'block';
  const exSel = document.getElementById('rcp-existing-product');
  if (exSel) {
    exSel.required = false;
    exSel.value = '';
  }
  document.getElementById('rcp-food-name-am').value = '';
  const nameEnEl = document.getElementById('rcp-food-name-en');
  if (nameEnEl) nameEnEl.value = '';
  document.getElementById('rcp-selling-price').value = '';
  const yieldEl = document.getElementById('rcp-batch-yield');
  if (yieldEl) yieldEl.value = '1';
  const costEl = document.getElementById('rcp-cost-per-serving');
  if (costEl) costEl.textContent = '0.00 ETB';
  const profitEl = document.getElementById('rcp-estimated-profit');
  if (profitEl) profitEl.textContent = '0.00 ETB';
  const kindSel = document.getElementById('rcp-product-kind');
  if (kindSel) kindSel.value = 'sale';
  onFoodKindChange();
  const titleEl = document.getElementById('food-modal-title');
  if (titleEl) titleEl.textContent = 'አዲስ ምግብ አገናኝ';
  const container = document.getElementById('recipe-ingredients-container');
  if (container) container.innerHTML = '';
  if (typeof addRecipeIngredientRow === 'function') addRecipeIngredientRow();
  openModal('modal-create-food-recipe');
}

async function deleteFoodRecipe(foodId) {
  if (!(await appConfirm('ይህንን የምግብ ሬሲፒ መሰረዝ ይፈልጋሉ?'))) return;
  try {
    const res = await API.request('recipes.php?action=delete', {
      method: 'POST',
      body: JSON.stringify({ food_id: foodId })
    });
    if (res.success) {
      alert('ሬሲፒው ተሰርዟል');
      loadFoodRecipes(true);
    } else {
      alert(res.error || 'መሰረዝ አልተሳካም');
    }
  } catch (e) {
    alert('ስህተት: ' + e.message);
  }
}

// =========================================================================
// 10. ክምችት እና ምርቶች (Inventory Controller)
// =========================================================================
function setStockKindTab(kind, btn) {
  stockKindTab = (kind === 'ingredient') ? 'ingredient' : 'sale';
  document.querySelectorAll('#stock-kind-tabs .btn').forEach((b) => b.classList.remove('active'));
  const activeBtn = btn || document.getElementById(stockKindTab === 'sale' ? 'stock-tab-sale' : 'stock-tab-ingredient');
  if (activeBtn) activeBtn.classList.add('active');
  const addBtn = document.getElementById('btn-add-product');
  if (addBtn) addBtn.textContent = stockKindTab === 'sale' ? '+ የሽያጭ ምርት ጨምር' : '+ ግብዓት ጨምር';
  const titleEl = document.getElementById('stock-list-title');
  if (titleEl) titleEl.textContent = stockKindTab === 'sale' ? '🛒 የሽያጭ ምርቶች' : '🧅 የግብዓት ጥሬ እቃዎች';
  renderStockTable();
}

function openNewProductModal() {
  const kindSel = document.getElementById('np-kind');
  if (kindSel) kindSel.value = 'sale'; // ቀላል አሰራር: ሁሉም አዲስ ምርት የሚሸጥ ነው
  const unitSel = document.getElementById('np-unit');
  if (unitSel) unitSel.value = 'piece';
  const trackEl = document.getElementById('np-track-stock');
  if (trackEl) trackEl.checked = false;
  const catSel = document.getElementById('np-category');
  if (catSel) {
    // ምግብ ወይም መጠጥ ብቻ
    catSel.innerHTML = '<option value="4">🍽 ምግብ</option><option value="3">🥤 መጠጥ</option>';
    catSel.value = '4';
  }
  ['np-name-am', 'np-name-en'].forEach((id) => { const el = document.getElementById(id); if (el) el.value = ''; });
  ['np-purchase-cost', 'np-selling-price', 'np-opening-stock', 'np-min-stock'].forEach((id) => { const el = document.getElementById(id); if (el) el.value = '0'; });
  const titleEl = document.getElementById('np-modal-title');
  if (titleEl) titleEl.textContent = stockKindTab === 'sale' ? 'የሽያጭ ምርት መመዝገብ' : 'የግብዓት ጥሬ እቃ መመዝገብ';
  onProductKindChange();
  openModal('modal-new-product');
}

function onProductKindChange() {
  const kind = document.getElementById('np-kind')?.value || 'sale';
  const grp = document.getElementById('np-selling-price-group');
  const priceEl = document.getElementById('np-selling-price');
  if (grp) grp.style.display = kind === 'sale' ? '' : 'none';
  if (priceEl) {
    priceEl.required = kind === 'sale';
    if (kind !== 'sale') priceEl.value = '0';
  }
  const titleEl = document.getElementById('np-modal-title');
  if (titleEl) titleEl.textContent = kind === 'sale' ? 'የሽያጭ ምርት መመዝገብ' : 'የግብዓት ጥሬ እቃ መመዝገብ';
}

function onEditProductKindChange() {
  const kind = document.getElementById('edit-prod-kind')?.value || 'sale';
  const grp = document.getElementById('edit-prod-price-group');
  const priceEl = document.getElementById('edit-prod-price');
  if (grp) grp.style.display = kind === 'sale' ? '' : 'none';
  if (priceEl) {
    priceEl.required = kind === 'sale';
    if (kind !== 'sale') priceEl.value = '0';
  }
}

function onFoodKindChange() {
  const kind = document.getElementById('rcp-product-kind')?.value || 'sale';
  const grp = document.getElementById('rcp-selling-price-group');
  const priceEl = document.getElementById('rcp-selling-price');
  if (grp) grp.style.display = kind === 'sale' ? '' : 'none';
  if (priceEl) {
    priceEl.required = kind === 'sale';
    if (kind !== 'sale') priceEl.value = '';
  }
  calculateRecipeProfit();
}

function renderStockTable() {
  const container = document.getElementById('stock-cards-container');
  const countBadge = document.getElementById('products-count-badge');
  const saleCount = globalProducts.filter((p) => productKindOf(p) === 'sale').length;
  const ingCount = globalProducts.length - saleCount;
  const saleBadge = document.getElementById('stock-tab-sale-count');
  if (saleBadge) saleBadge.textContent = saleCount;
  const ingBadge = document.getElementById('stock-tab-ingredient-count');
  if (ingBadge) ingBadge.textContent = ingCount;
  const tabCount = stockKindTab === 'sale' ? saleCount : ingCount;
  countBadge.textContent = (initialDataLoading && globalProducts.length === 0) ? 'በመጫን ላይ...' : `${tabCount} ምርቶች`;

  // Loading / error states instead of a misleading "0 products".
  if (productsLoadError && globalProducts.length === 0) {
    container.innerHTML = `<p style="color:var(--danger); text-align:center; padding:16px;">የምርቶች ዳታ መጫን አልተሳካም — ገጹን እንደገና ይጫኑ (Refresh)</p>`;
    return;
  }
  if (initialDataLoading && globalProducts.length === 0) {
    container.innerHTML = `<p style="color:var(--text-muted); text-align:center; padding:16px;">ምርቶች በመጫን ላይ...</p>`;
    return;
  }
  if (initialServerSyncPending) {
    container.innerHTML = `<p style="color:var(--text-muted); text-align:center; padding:16px;">ምርቶች በመጫን ላይ...</p>`;
    return;
  }

  const search = (document.getElementById('stock-search-input')?.value || '').toLowerCase().trim();

  let filtered = globalProducts.filter((p) => {
    if (productKindOf(p) !== stockKindTab) return false;
    return p.name_am.toLowerCase().includes(search) || p.name_en.toLowerCase().includes(search) || (p.category_name_am || '').toLowerCase().includes(search);
  });

  if (filtered.length === 0) {
    container.innerHTML = `<p style="color:var(--text-muted); text-align:center; padding:16px;">${stockKindTab === 'sale' ? 'ምንም የሽያጭ ምርት የለም — «+ የሽያጭ ምርት ጨምር» ንካ' : 'ምንም የግብዓት ጥሬ እቃ የለም — «+ ግብዓት ጨምር» ንካ'}</p>`;
    return;
  }

  const canManageProducts = ['super_admin', 'admin'].includes(currentRole());
  let html = '';
  filtered.forEach((p) => {
    const isLow = p.is_low_stock;
    const catLabel = p.category_name_am || 'ምድብ';

    html += `
      <div class="trx-card" style="${isLow ? 'border-left:3px solid var(--danger);' : ''}">
        <div class="trx-row">
          <div>
            <span class="trx-title">${escapeHtml(p.name_am)}</span>
            <span style="font-size:0.75rem; color:var(--text-muted);"> (${escapeHtml(p.name_en)})</span>
          </div>
          <span class="badge-tag neutral">${catLabel}</span>
        </div>
        <div class="trx-row">
          <span style="font-size:0.8rem; color:var(--text-secondary);">${productKindOf(p) === 'sale' ? `ግዢ፡ ${formatMoney(p.purchase_cost)} | መሸጫ፡ ${formatMoney(p.selling_price)}` : `ግዢ፡ ${formatMoney(p.purchase_cost)}`}</span>
          <span style="font-weight:800; font-size:0.95rem; color:${isLow ? 'var(--danger)' : 'var(--text-main)'};">
            ${isStockTracked(p) ? `${p.total_stock} ${p.unit}` : ''}
          </span>
        </div>
        ${isLow ? `
          <div style="font-size:0.72rem; color:var(--danger); font-weight:700;">
            ዝቅተኛ ክምችት ማስጠንቀቂያ! (ዝቅተኛ ገደብ: ${p.min_stock_level} ${p.unit})
          </div>
        ` : ''}
        ${canManageProducts ? `
          <div style="display:flex; justify-content:flex-end; gap:6px; margin-top:6px;">
            <button class="btn btn-secondary btn-sm" onclick="openEditProductModal(${p.id})" style="padding:2px 10px; font-size:0.75rem;">✏️ አስተካክል</button>
            <button class="btn btn-outline-danger btn-sm" onclick="deleteProduct(${p.id}, this)" style="padding:2px 10px; font-size:0.75rem;">ሰርዝ</button>
          </div>
        ` : ''}
      </div>
    `;
  });
  container.innerHTML = html;
}

async function handleCreateProduct(e) {
  e.preventDefault();
  const nameAm = document.getElementById('np-name-am').value.trim();
  const nameEnInput = document.getElementById('np-name-en');
  const nameEn = (nameEnInput && nameEnInput.value.trim()) ? nameEnInput.value.trim() : nameAm;
  const categoryId = parseInt(document.getElementById('np-category').value);
  const unit = document.getElementById('np-unit').value;
  const pCost = parseFloat(document.getElementById('np-purchase-cost')?.value) || 0;
  const sPriceInput = document.getElementById('np-selling-price');
  const sPrice = sPriceInput ? (parseFloat(sPriceInput.value) || 0) : 0;
  const opStock = parseFloat(document.getElementById('np-opening-stock')?.value) || 0;
  const minStock = parseFloat(document.getElementById('np-min-stock')?.value) || 0;

  const kind = document.getElementById('np-kind')?.value || stockKindTab;
  if (kind === 'sale' && sPrice <= 0) {
    alert('የሽያጭ ምርት የመሸጫ ዋጋ ማስገባት አለበት');
    return;
  }

  const payload = {
    name_am: nameAm,
    name_en: nameEn,
    category_id: categoryId,
    unit: unit,
    purchase_cost: pCost,
    selling_price: kind === 'sale' ? sPrice : 0,
    product_kind: kind,
    opening_stock: opStock,
    min_stock_level: minStock,
    track_stock: document.getElementById('np-track-stock')?.checked ? 1 : 0
  };

  try {
    const res = await API.request('products.php?action=create', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
    if (res.success) {
      alert('ምርቱ በተሳካ ሁኔታ ተመዝግቧል!');
      closeModal('modal-new-product');
      await loadInitialData();
      setStockKindTab(kind);
      if (typeof setRcvKindTab === 'function' && document.getElementById('page-receiving')?.classList.contains('active')) {
        setRcvKindTab(kind);
        const rcvInp = document.getElementById('rcv-product');
        if (rcvInp) {
          rcvInp.value = nameAm;
          if (typeof rcvOnProduct === 'function') rcvOnProduct();
        }
      } else if (typeof rcvRefreshProductList === 'function') {
        rcvRefreshProductList();
      }
    } else {
      alert(res.error || 'ምርቱን መመዝገብ አልተሳካም');
    }
  } catch (err) {
    alert('ስህተት: ' + err.message);
  }
}

async function handleAdjustStock(e) {
  e.preventDefault();
  const prodId = parseInt(document.getElementById('adj-product').value);
  const adjType = document.getElementById('adj-type').value;
  const qty = parseFloat(document.getElementById('adj-qty').value) || 0;
  const reason = document.getElementById('adj-reason').value.trim();

  if (!prodId || qty <= 0 || !reason) {
    alert('እባክዎ ሁሉንም መስኮች በትክክል ያስገቡ');
    return;
  }

  try {
    const res = await API.request('products.php?action=adjust_stock', {
      method: 'POST',
      body: JSON.stringify({ product_id: prodId, adjustment_type: adjType, quantity: qty, reason })
    });
    if (res.success) {
      alert('የክምችት ማስተካከያው ተመዝግቧል!');
      closeModal('modal-adjust-stock');
      loadInitialData();
    } else {
      alert(res.error || 'ማስተካከያው አልተሳካም');
    }
  } catch (err) {
    alert('ስህተት: ' + err.message);
  }
}

// =========================================================================
// 11. ገንዘብ መውጣት (Withdrawals Controller - Offline-First Cache & Sync)
// =========================================================================
async function loadWithdrawals() {
  const search = (document.getElementById('wth-search-input')?.value || '').trim();

  // 1. መጀመሪያ ከአካባቢው (IndexedDB) በማንበብ ወዲያውኑ UI ማሳየት
  const localList = await DB.getLocalWithdrawals();
  if (localList && localList.length > 0) {
    const filtered = search ? localList.filter((w) => (w.recipient_name || '').toLowerCase().includes(search.toLowerCase())) : localList;
    renderWithdrawalsList(filtered);
    const sum = filtered.reduce((acc, it) => acc + parseFloat(it.amount || 0), 0);
    document.getElementById('withdrawals-total-badge').textContent = formatMoney(sum);
  }

  // 2. ኦንላይን ከሆንን ከሰርቨር API አዲሱን ዳታ ማምጣት እና ማደስ
  if (API.isOnline) {
    try {
      const res = await API.request(`withdrawals.php?action=list&recipient=${encodeURIComponent(search)}`);
      if (res.success) {
        const list = res.data.withdrawals || [];
        renderWithdrawalsList(list);
        document.getElementById('withdrawals-total-badge').textContent = formatMoney(res.data.total_amount);
        await DB.cacheWithdrawals(list);
      }
    } catch (e) {
      console.error('Withdrawals error:', e);
    }
  }
}

function renderWithdrawalsList(withdrawals) {
  const container = document.getElementById('withdrawals-list-container');
  if (withdrawals.length === 0) {
    container.innerHTML = `<p style="color:var(--text-muted); text-align:center; padding:16px;">ምንም የወጣ ገንዘብ አልተመዘገበም</p>`;
    return;
  }

  let html = '';
  withdrawals.forEach((w) => {
    html += `
      <div class="trx-card" style="border-left:3px solid var(--warning);">
        <div class="trx-row">
          <span class="trx-title">ተቀባይ፡ ${escapeHtml(w.recipient_name)}</span>
          <span class="trx-amount" style="color:var(--warning);">${formatMoney(w.amount)}</span>
        </div>
        <div class="trx-row">
          <span style="font-size:0.8rem; color:var(--text-secondary);">ምክንያት፡ ${escapeHtml(w.reason)}</span>
          <span class="badge-tag neutral">${w.account_name_am || 'አካውንት'}</span>
        </div>
        <div class="trx-row">
          <span class="trx-date">${w.withdrawal_date}</span>
          <span style="font-size:0.72rem; color:var(--text-muted);">መዝጋቢ: ${w.created_by_name || 'Admin'}</span>
        </div>
        ${['super_admin', 'admin'].includes(currentRole()) && w.id ? `<div style="text-align:right; margin-top:6px;"><button type="button" class="btn btn-outline-danger btn-sm" style="padding:2px 10px; font-size:0.74rem;" onclick="deleteWithdrawalItem(${w.id})">ሰርዝ</button></div>` : ''}
      </div>
    `;
  });
  container.innerHTML = html;
}

async function handleCreateWithdrawal(e) {
  e.preventDefault();
  if (_activeSubmitLocks.has('withdrawal')) return;
  const submitBtn = e.target.querySelector('button[type="submit"]');
  const accId = parseInt(document.getElementById('wth-account').value);
  const amt = parseFloat(document.getElementById('wth-amount').value) || 0;
  const rec = document.getElementById('wth-recipient').value.trim();
  const reason = document.getElementById('wth-reason').value.trim();
  const notes = document.getElementById('wth-notes').value.trim();

  if (!accId || amt <= 0 || !rec || !reason) {
    alert('እባክዎ ሁሉንም መስኮች በትክክል ያስገቡ');
    return;
  }
  _activeSubmitLocks.add('withdrawal');
  if (submitBtn) submitBtn.disabled = true;

  const payload = {
    uuid: 'wth-' + bin2hex(8),
    account_id: accId,
    amount: amt,
    recipient_name: rec,
    reason: reason,
    notes: notes,
    withdrawal_date: localNow()
  };

  try {
    const res = await API.request('withdrawals.php?action=create', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
    if (res.success) {
      alert('ገንዘብ መውጣቱ ተመዝግቧል፤ የአካውንቱ ሂሳብ ቀንሷል');
      closeModal('modal-new-withdrawal');
      loadWithdrawals();
      loadDashboard('today');
    } else {
      if (res.offline) {
        const accObj = (globalAccounts || []).find((a) => parseInt(a.id) === accId);
        await DB.applyOfflineWithdrawal({
          ...payload,
          account_name: accObj ? (accObj.name_am || accObj.name_en) : 'ጥሬ ገንዘብ'
        });
        API.updateStatusBadge();
        alert('ኢንተርኔት የለም፤ ገንዘብ መውጣቱ ከመስመር ውጭ በተሳካ ሁኔታ ተመዝግቧል! የአካውንቱ ሂሳብ ቀንሷል። ኢንተርኔት ሲመጣ በራስ-ሰር ይመሳሰላል።');
        closeModal('modal-new-withdrawal');
        loadWithdrawals(); // በአካባቢው የተመዘገበውን ማሳየት
        loadDashboard('today'); // ዳሽቦርድ ማደስ
      } else {
        alert(res.error || 'መመዝገብ አልተሳካም');
      }
    }
  } catch (err) {
    alert('ስህተት: ' + err.message);
  } finally {
    _activeSubmitLocks.delete('withdrawal');
    if (submitBtn) submitBtn.disabled = false;
  }
}

// =========================================================================
// 12. የስራ ማስኬጃ ወጪዎች (Expenses Controller - Offline-First Cache & Sync)
// =========================================================================
async function loadExpenses(skipLocal = false) {
  const search = (document.getElementById('exp-search-input')?.value || '').trim();

  // 1. መጀመሪያ ከአካባቢው (IndexedDB) በማንበብ ወዲያውኑ UI ማሳየት
  // skipLocal=true (just after a save): the cached list is stale by
  // definition, so go straight to the server instead of flashing it.
  if (!skipLocal) {
    const localList = await DB.getLocalExpenses();
    if (localList && localList.length > 0) {
      const filtered = search ? localList.filter((ex) => (ex.description || '').toLowerCase().includes(search.toLowerCase())) : localList;
      renderExpensesList(filtered);
      const sum = filtered.reduce((acc, it) => acc + parseFloat(it.amount || 0), 0);
      document.getElementById('expenses-total-badge').textContent = formatMoney(sum);
    }
  }

  // ከመስመር ውጭ: የወጪ ምድቦች ከሰርቨር ምላሽ ብቻ ይመጡ ነበር — እዚህ
  // ከተቀመጡት (IndexedDB) መልሰው ማምጣት ካልተደረገ የወጪ ፎርሙ
  // dropdown ባዶ ሆኖ ወጪ መመዝገብ አይቻልም (globalAccounts የሚደረገው
  // ተመሳሳይ ንድፍ ነው)።
  if (!API.isOnline && globalExpenseCategories.length === 0) {
    const cachedCats = await DB.getLocalExpenseCategories().catch(() => []);
    if (cachedCats && cachedCats.length > 0) {
      globalExpenseCategories = cachedCats;
      populateExpenseDropdowns();
    }
  }

  // 2. ኦንላይን ከሆንን ከሰርቨር API አዲሱን ዳታ ማምጣት እና ማደስ
  if (API.isOnline) {
    try {
      const res = await API.request(`expenses.php?action=list&search=${encodeURIComponent(search)}`);
      // ጥያቄው ራሱ ከመስመር ውጭ መልስ ከሰጠ (SW offline JSON) — በገጽ
      // መግቢያ ላይ API.isOnline ገና true ስለነበር የላይኛው
      // fallback አልሰራም። እዚህ ምድቦቹን ከተቀመጡት መልሰው አምጣ።
      if (res.offline && globalExpenseCategories.length === 0) {
        const cachedCats = await DB.getLocalExpenseCategories().catch(() => []);
        if (cachedCats && cachedCats.length > 0) {
          globalExpenseCategories = cachedCats;
          populateExpenseDropdowns();
        }
      }
      if (res.success) {
        const list = res.data.expenses || [];
        renderExpensesList(list);
        document.getElementById('expenses-total-badge').textContent = formatMoney(res.data.total_expenses);
        // The expense form's dropdowns come from THIS response:
        // products.php only returns type='product' categories, so
        // exp-category stayed empty forever.
        globalExpenseCategories = res.data.categories || [];
        if (res.data.accounts && res.data.accounts.length > 0) {
          globalAccounts = res.data.accounts;
        }
        populateExpenseDropdowns();
        populateAccountDropdowns();
        DB.cacheExpenses(list).catch(() => {});
        DB.cacheExpenseCategories(globalExpenseCategories).catch(() => {});
      }
    } catch (e) {
      console.error('Expenses error:', e);
    }
  }
}

function renderExpensesList(expenses) {
  const container = document.getElementById('expenses-list-container');
  if (expenses.length === 0) {
    container.innerHTML = `<p style="color:var(--text-muted); text-align:center; padding:16px;">ምንም የስራ ማስኬጃ ወጪ የለም</p>`;
    return;
  }

  let html = '';
  expenses.forEach((ex) => {
    html += `
      <div class="trx-card" style="border-left:3px solid var(--danger);">
        <div class="trx-row">
          <span class="trx-title">${ex.category_name_am || 'ወጪ'}</span>
          <span class="trx-amount" style="color:var(--danger);">${formatMoney(ex.amount)}</span>
        </div>
        <div class="trx-row">
          <span style="font-size:0.8rem; color:var(--text-secondary);">${escapeHtml(ex.description)}</span>
          <span class="badge-tag neutral">${ex.account_name_am || 'አካውንት'}</span>
        </div>
        <div class="trx-row">
          <span class="trx-date">${ex.expense_date}</span>
          <span style="font-size:0.72rem; color:var(--text-muted);">መዝጋቢ: ${ex.created_by_name || 'Admin'}</span>
        </div>
        ${['super_admin', 'admin'].includes(currentRole()) && ex.id ? `<div style="text-align:right; margin-top:6px;"><button type="button" class="btn btn-outline-danger btn-sm" style="padding:2px 10px; font-size:0.74rem;" onclick="deleteExpenseItem(${ex.id})">ሰርዝ</button></div>` : ''}
      </div>
    `;
  });
  container.innerHTML = html;
}

async function handleCreateExpense(e) {
  e.preventDefault();
  if (_activeSubmitLocks.has('expense')) return;
  const catId = parseInt(document.getElementById('exp-category').value);
  const accId = parseInt(document.getElementById('exp-account').value);
  const amt = parseFloat(document.getElementById('exp-amount').value) || 0;
  const desc = document.getElementById('exp-desc').value.trim();

  if (!catId || !accId || amt <= 0 || !desc) {
    alert('እባክዎ ሁሉንም መስኮች በትክክል ያስገቡ');
    return;
  }
  _activeSubmitLocks.add('expense');

  const payload = {
    uuid: 'exp-' + bin2hex(8),
    category_id: catId,
    account_id: accId,
    amount: amt,
    description: desc,
    expense_date: localNow()
  };

  const submitBtn = e.submitter;
  if (submitBtn) { submitBtn.disabled = true; submitBtn.textContent = 'በመቀመጥ ላይ...'; }
  try {
    const res = await API.request('expenses.php?action=create', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
    if (res.success) {
      alert('የስራ ማስኬጃ ወጪው ተመዝግቧል');
      closeModal('modal-new-expense');
      loadExpenses(true);
      loadDashboard('today');
    } else {
      if (res.offline) {
        const catSelect = document.getElementById('exp-category');
        const catText = catSelect.options[catSelect.selectedIndex]?.text || 'የስራ ማስኬጃ';
        const accObj = (globalAccounts || []).find((a) => parseInt(a.id) === accId);
        await DB.applyOfflineExpense({
          ...payload,
          category_name: catText,
          account_name: accObj ? (accObj.name_am || accObj.name_en) : 'ጥሬ ገንዘብ'
        });
        API.updateStatusBadge();
        alert('ኢንተርኔት የለም፤ ወጪው ከመስመር ውጭ በተሳካ ሁኔታ ተመዝግቧል! የአካውንቱ ሂሳብ ቀንሷል። ኢንተርኔት ሲመጣ በራስ-ሰር ይመሳሰላል።');
        closeModal('modal-new-expense');
        loadExpenses(); // በአካባቢው የተመዘገበውን ማሳየት
        loadDashboard('today'); // ዳሽቦርድ ማደስ
      } else {
        alert(res.error || 'መመዝገብ አልተሳካም');
      }
    }
  } catch (err) {
    alert('ስህተት: ' + err.message);
  } finally {
    _activeSubmitLocks.delete('expense');
    if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = 'ወጪውን መዝግብ'; }
  }
}

// =========================================================================
// 13. አቅራቢዎች እና ደንበኞች (Suppliers & Customers - Offline-First Cache & Sync)
// =========================================================================
async function loadSuppliers() {
  // 1. መጀመሪያ ከአካባቢው (IndexedDB) በማንበብ ወዲያውኑ UI ማሳየት
  const localSups = await DB.getLocalContacts('supplier');
  if (localSups && localSups.length > 0) {
    globalSuppliers = localSups;
    renderSuppliersCards(globalSuppliers);
    populateSupplierDropdowns();
  }

  // 2. ኦንላይን ከሆንን ከሰርቨር API አዲሱን ዳታ ማምጣት እና ማደስ
  if (API.isOnline) {
    try {
      const res = await API.request('contacts.php?action=list&type=supplier');
      if (res.success) {
        globalSuppliers = res.data.contacts || [];
        renderSuppliersCards(globalSuppliers);
        populateSupplierDropdowns();
        await DB.cacheContacts(globalSuppliers);
      }
    } catch (e) {
      console.error('Suppliers error:', e);
    }
  }
}

function renderSuppliersCards(suppliers) {
  const container = document.getElementById('suppliers-cards-container');
  const countBadge = document.getElementById('suppliers-count-badge');
  countBadge.textContent = `${suppliers.length} አቅራቢዎች`;

  if (suppliers.length === 0) {
    container.innerHTML = `<p style="color:var(--text-muted); text-align:center; padding:16px;">ምንም የተመዘገበ አቅራቢ የለም</p>`;
    return;
  }

  let html = '';
  suppliers.forEach((s) => {
    const hasDebt = s.outstanding_balance > 0;
    html += `
      <div class="trx-card" style="cursor:pointer;" onclick="viewSupplierStatement(${s.id})">
        <div class="trx-row">
          <span class="trx-title">${escapeHtml(s.name)}</span>
          <span class="badge-tag ${hasDebt ? 'unpaid' : 'paid'}">
            ${hasDebt ? 'ያልተከፈለ ዕዳ አለበት' : 'ዕዳ የለበትም'}
          </span>
        </div>
        <div class="trx-row">
          <span style="font-size:0.8rem; color:var(--text-secondary);">${s.phone || '-'} | ${s.address || '-'}</span>
          <span style="font-weight:800; font-size:1rem; color:${hasDebt ? 'var(--danger)' : 'var(--primary)'};">
            ${formatMoney(s.outstanding_balance)}
          </span>
        </div>
        <div style="text-align:right; font-size:0.75rem; color:var(--primary); font-weight:700; margin-top:2px;">
          ዝርዝር ሂሳብ እና ክፍያ እይ
        </div>
      </div>
    `;
  });
  container.innerHTML = html;
}

async function handleCreateSupplier(e) {
  e.preventDefault();
  const name = document.getElementById('sup-name').value.trim();
  const phone = document.getElementById('sup-phone').value.trim();
  const address = document.getElementById('sup-address').value.trim();
  const notes = document.getElementById('sup-notes').value.trim();

  try {
    const res = await API.request('contacts.php?action=create', {
      method: 'POST',
      body: JSON.stringify({ type: 'supplier', name, phone, address, notes })
    });
    if (res.success) {
      alert('አቅራቢው ተመዝግቧል');
      closeModal('modal-new-supplier');
      loadSuppliers();
    } else {
      alert(res.error || 'መመዝገብ አልተሳካም');
    }
  } catch (err) {
    alert('ስህተት: ' + err.message);
  }
}

async function handleCreateCustomer(e) {
  e.preventDefault();
  const name = document.getElementById('cust-name').value.trim();
  const phone = document.getElementById('cust-phone').value.trim();
  const address = document.getElementById('cust-address').value.trim();

  if (!name) {
    alert('እባክዎ የደንበኛ ስም ያስገቡ');
    return;
  }

  let createdId = null;
  const payload = { type: 'customer', name, phone, address, outstanding_balance: 0 };

  try {
    if (API.isOnline) {
      const res = await API.request('contacts.php?action=create', {
        method: 'POST',
        body: JSON.stringify(payload)
      });
      if (res.success) {
        createdId = res.data.contact_id;
        payload.id = createdId;
      } else {
        alert(res.error || 'ደንበኛውን መመዝገብ አልተሳካም');
        return;
      }
    } else {
      // ከመስመር ውጭ ምዝገባ (Offline)
      const saved = await DB.saveLocalCustomer(payload);
      createdId = saved.id;
    }

    // ወደ አካባቢያዊ መሸጎጫ ማከል
    if (!globalCustomers.some((c) => c.id === createdId)) {
      globalCustomers.unshift(payload);
      await DB.cacheContacts(globalCustomers);
    }

    alert('ደንበኛው ' + name + ' በተሳካ ሁኔታ ተመዝግቧል');
    closeModal('modal-new-customer');

    // ፎርሙን ማጽዳት
    document.getElementById('cust-name').value = '';
    document.getElementById('cust-phone').value = '';
    document.getElementById('cust-address').value = '';

  } catch (err) {
    alert('ስህተት: ' + err.message);
  }
}

// =========================================================================
// 14. ተጠቃሚዎች እና ተጨማሪ ሞጁሎች (Users, Closing, Reports)
// =========================================================================
function showSubModule(subId) {
  // የ role ጥበቃ — የተደበቀ አዝራር ቢጫን ወይም በቀጥታ ቢጠራ እንኳ መክፈት አይፈቀድም
  const role = currentRole();
  const isSuperAdmin = role === 'super_admin';
  const isAdmin = isSuperAdmin || role === 'admin';
  const isAdminWorker = isAdmin || role === 'admin_worker';
  const isWorker = role === 'worker';
  const allowed =
    (subId === 'sub-reports') ||
    (subId === 'sub-closing') ||
    (subId === 'sub-backup' && isSuperAdmin) ||
    (subId === 'sub-sync-conflicts');
  if (!allowed) {
    showToast('ይህን ሞጁል ለመክፈት ፈቃድ የለዎትም', true);
    return;
  }
  document.querySelectorAll('.sub-module').forEach((sm) => sm.style.display = 'none');
  const target = document.getElementById(subId);
  if (target) {
    target.style.display = 'block';
    target.scrollIntoView({ behavior: 'smooth' });
    if (subId === 'sub-closing') {
      const cashAcc = (globalAccounts || []).find((a) => a.name_en === 'Cash' || (a.name_am || '').includes('ገንዘብ'));
      const sysCashEl = document.getElementById('closing-system-cash');
      if (cashAcc && sysCashEl && !sysCashEl.value) {
        sysCashEl.value = formatMoney(cashAcc.current_balance);
        calculateClosingDiff();
      }
      loadDailyClosingStatus();
    }
    else if (subId === 'sub-reports') loadReport('overview');
    else if (subId === 'sub-sync-conflicts') loadSyncQueuePanel();
  }
}

function hideSubModules() {
  document.querySelectorAll('.sub-module').forEach((sm) => sm.style.display = 'none');
}

// የመረጃ ምትኬ ማውረድ (Download Backup): the endpoint is Bearer-only auth,
// so a plain <a href> navigation sends no Authorization header and the
// server answers 401 (verified live). Fetch with the token via API.request
// (same auth as every other call) and trigger a blob download of the JSON.
async function downloadBackup() {
  const btn = document.getElementById('btn-export-backup');
  const originalLabel = btn ? btn.textContent : '';
  if (btn) { btn.disabled = true; btn.textContent = 'እያወረደ ነው...'; }
  try {
    const res = await API.request('backup.php?action=export_json');
    if (!res || res.success === false) {
      alert(res && res.error ? res.error : 'ምትኬውን ማውረድ አልተሳካም');
      return;
    }
    const now = new Date();
    const stamp = now.getFullYear()
      + String(now.getMonth() + 1).padStart(2, '0')
      + String(now.getDate()).padStart(2, '0');
    const blob = new Blob([JSON.stringify(res, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'teklu-backup-' + stamp + '.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (err) {
    alert('ስህተት: ' + err.message);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = originalLabel; }
  }
}

const ROLE_LABEL = { super_admin: 'ዋና አስተዳዳሪ', admin: 'አስተዳዳሪ', worker: 'ሠራተኛ' };

async function loadUsers() {
  const container = document.getElementById('users-list-container');
  if (!container) return;
  try {
    const res = await API.request('auth.php?action=users');
    if (!res.success) { container.innerHTML = `<p class="hist-empty">${escapeHtml(res.error || 'መጫን አልተሳካም')}</p>`; return; }
    const users = res.data.users || [];
    const actorIsSuper = currentRole() === 'super_admin';
    const myId = API.user ? parseInt(API.user.id) : 0;
    const roleOpts = [['worker', 'ሠራተኛ'], ['admin', 'አስተዳዳሪ'], ['super_admin', 'ዋና አስተዳዳሪ']]
      .filter(([v]) => actorIsSuper || v === 'worker');
    const active = users.filter((u) => parseInt(u.is_active) === 1).length;
    document.getElementById('users-summary').innerHTML =
      `<div class="stat-box highlight"><div class="stat-label">ጠቅላላ ተጠቃሚዎች</div><div class="stat-value">${users.length}</div></div>` +
      `<div class="stat-box"><div class="stat-label">ንቁ</div><div class="stat-value">${active}</div></div>` +
      `<div class="stat-box ${users.length - active ? 'danger-highlight' : ''}"><div class="stat-label">የታገዱ</div><div class="stat-value">${users.length - active}</div></div>`;
    container.innerHTML = users.map((u) => {
      const isMe = parseInt(u.id) === myId, on = parseInt(u.is_active) === 1;
      const canEditRole = !isMe && (actorIsSuper || u.role === 'worker' || u.role === 'admin_worker');
      const opts = roleOpts.map(([v, label]) => `<option value="${v}"${u.role === v ? ' selected' : ''}>${label}</option>`).join('');
      return `<div class="rec-card user-card ${on ? '' : 'is-off'}">
        <div class="rec-card-top">
          <div class="rec-avatar">${escapeHtml((u.full_name || '?').trim().charAt(0).toUpperCase())}</div>
          <div class="rec-card-main">
            <div class="rec-card-name">${escapeHtml(u.full_name)} ${isMe ? '<span class="badge-tag paid">እርስዎ</span>' : ''}</div>
            <div class="rec-card-date">@${escapeHtml(u.username)} · ${escapeHtml(String(u.created_at || '').slice(0, 10))}</div>
          </div>
          <div class="rec-card-amt"><span class="badge-tag ${u.role === 'super_admin' || u.role === 'admin' ? 'paid' : 'neutral'}">${ROLE_LABEL[u.role] || u.role}</span>
            <span class="badge-tag ${on ? 'paid' : 'credit'}">${on ? 'ንቁ' : 'ታግዷል'}</span></div>
        </div>
        <div class="user-actions">
          ${canEditRole ? `<select class="form-control" onchange="updateUserRole(${u.id}, this.value, this)">${opts}</select>` : ''}
          <button class="btn btn-secondary btn-sm" onclick="resetUserPassword(${u.id}, ${jsArg(u.username)})">🔑 የይለፍ ቃል</button>
          ${isMe ? '' : `<button class="btn btn-secondary btn-sm" onclick="toggleUserActive(${u.id}, ${on ? 0 : 1})">${on ? '⛔ እገድ' : '✅ አንቃ'}</button>
          <button class="btn btn-secondary btn-sm" style="color:var(--danger);" onclick="deleteUser(${u.id}, ${jsArg(u.username)})">🗑</button>`}
        </div></div>`;
    }).join('') || '<p class="hist-empty">ምንም ተጠቃሚ የለም</p>';
  } catch (e) {
    console.error('Users load error:', e);
    container.innerHTML = '<p class="hist-empty">ስህተት ተፈጥሯል</p>';
  }
}

async function toggleUserActive(userId, isActive) {
  if (!(await appConfirm(isActive ? 'ተጠቃሚውን ማንቃት ይፈልጋሉ?' : 'ተጠቃሚውን ማገድ ይፈልጋሉ? ከዚያ በኋላ መግባት አይችልም።'))) return;
  const res = await API.request('auth.php?action=update_permissions', { method: 'POST', body: JSON.stringify({ user_id: userId, is_active: isActive }) });
  if (!res.success) alert(res.error || 'አልተሳካም');
  loadUsers();
}

async function resetUserPassword(userId, username) {
  const pw = await appPrompt('ለ @' + username + ' አዲስ የይለፍ ቃል ያስገቡ (ቢያንስ 6 ፊደል/ቁጥር):');
  if (pw === null) return;
  if (pw.length < 6) { alert('የይለፍ ቃል ቢያንስ 6 ፊደል/ቁጥር መሆን አለበት'); return; }
  const res = await API.request('auth.php?action=reset_password', { method: 'POST', body: JSON.stringify({ user_id: userId, new_password: pw }) });
  alert(res.success ? 'የይለፍ ቃል ተቀይሯል። ለተጠቃሚው ይንገሩት።' : (res.error || 'አልተሳካም'));
}

// የአዲስ ተጠቃሚ ሞዳል መክፈት — role dropdown በኣክተሩ role ይጣራል:
// admin የሚያየው worker + admin_worker ብቻ ነው (admin/super_admin መፍጠር super_admin ብቻ ነው)
function openNewUserModal() {
  const sel = document.getElementById('nu-role');
  if (sel) {
    const actorIsSuper = currentRole() === 'super_admin';
    const opts = [
      ['worker', 'ሠራተኛ (Worker)'],
      ['admin', 'አስተዳዳሪ (Admin)'],
      ['super_admin', 'ዋና አስተዳዳሪ (Super Admin)']
    ].filter(([v]) => actorIsSuper || v === 'worker');
    sel.innerHTML = opts.map(([v, label]) => `<option value="${v}"${v === 'worker' ? ' selected' : ''}>${label}</option>`).join('');
  }
  openModal('modal-new-user');
}

// የተጠቃሚ role መቀየር (server ያረጋግጣል — admin admin/super_admin መስጠት አይችልም)
async function updateUserRole(userId, newRole, selEl) {
  const label = selEl && selEl.options[selEl.selectedIndex] ? selEl.options[selEl.selectedIndex].text : newRole;
  if (!(await appConfirm('የተጠቃሚውን ሚና ወደ "' + label + '" መቀየር ይፈልጋሉ?'))) { loadUsers(); return; }
  try {
    const res = await API.request('auth.php?action=update_permissions', {
      method: 'POST',
      body: JSON.stringify({ user_id: userId, role: newRole })
    });
    if (res.success) {
      alert('ሚናው ተቀይሯል');
    } else {
      alert(res.error || 'መቀየር አልተሳካም');
    }
    loadUsers();
  } catch (err) {
    alert('ስህተት: ' + err.message);
    loadUsers();
  }
}

// ተጠቃሚ መሰረዝ (server ያረጋግጣል — የራስ አካውንት እና admin/super_admin አይሰረዝም)
async function deleteUser(userId, username) {
  if (!(await appConfirm('ተጠቃሚ @' + username + ' ን በእርግጥ መሰረዝ ይፈልጋሉ?'))) return;
  try {
    const res = await API.request('auth.php?action=delete_user', {
      method: 'POST',
      body: JSON.stringify({ user_id: userId })
    });
    if (res.success) {
      alert('ተጠቃሚው ተሰርዟል');
      loadUsers();
    } else {
      alert(res.error || 'መሰረዝ አልተሳካም');
    }
  } catch (err) {
    alert('ስህተት: ' + err.message);
  }
}

async function handleCreateUser(e) {
  e.preventDefault();
  const fullName = document.getElementById('nu-fullname').value.trim();
  const username = document.getElementById('nu-username').value.trim();
  const password = document.getElementById('nu-password').value;
  const role = document.getElementById('nu-role').value;

  try {
    const res = await API.request('auth.php?action=create_user', {
      method: 'POST',
      body: JSON.stringify({ full_name: fullName, username, password, role })
    });
    if (res.success) {
      alert('ተጠቃሚው ተፈጥሯል');
      closeModal('modal-new-user');
      loadUsers();
    } else {
      alert(res.error || 'መፍጠር አልተሳካም');
    }
  } catch (err) {
    alert('ስህተት: ' + err.message);
  }
}

async function loadDailyClosingStatus() {
  try {
    const dateEl = document.getElementById('closing-date');
    if (dateEl && !dateEl.value) dateEl.value = localNow().slice(0, 10);
    const chosenDate = (dateEl && dateEl.value) ? dateEl.value : localNow().slice(0, 10);
    const res = await API.request('daily_closing.php?action=status&date=' + encodeURIComponent(chosenDate));
    if (res.success) {
      const d = res.data;
      document.getElementById('closing-system-cash').value = formatMoney(d.system_balances.cash);
      const cbeHint = document.getElementById('closing-system-cbe-hint');
      const teleHint = document.getElementById('closing-system-telebirr-hint');
      if (cbeHint) cbeHint.textContent = '(ሲስተም: ' + formatMoney(d.system_balances.cbe) + ')';
      if (teleHint) teleHint.textContent = '(ሲስተም: ' + formatMoney(d.system_balances.telebirr) + ')';
      calculateClosingDiff();
      const btn = document.getElementById('btn-close-day');
      const reopenBtn = document.getElementById('btn-reopen-day');
      if (d.is_closed) {
        const by = d.closing_record && d.closing_record.closed_by_name ? ' (' + d.closing_record.closed_by_name + ')' : '';
        showClosingMsg('የ' + chosenDate + ' ሂሳብ ተዘግቷል' + by, true);
        if (btn) btn.disabled = true;
        if (reopenBtn) reopenBtn.style.display = currentRole() === 'super_admin' ? 'inline-flex' : 'none';
      } else {
        showClosingMsg('', true);
        if (btn) btn.disabled = false;
        if (reopenBtn) reopenBtn.style.display = 'none';
      }
    } else {
      showClosingMsg('የዕለቱን ሁኔታ ማግኘት አልተሳካም: ' + (res.error || ''), false);
    }
  } catch (e) {
    console.error('Closing status error:', e);
    showClosingMsg('የዕለቱን ሁኔታ ማግኘት አልተሳካም: ' + e.message, false);
  }
}

function showClosingMsg(msg, ok) {
  const el = document.getElementById('closing-status-msg');
  if (el) {
    el.textContent = msg;
    el.style.color = ok ? 'var(--primary)' : 'var(--danger)';
  }
}

function calculateClosingDiff() {
  const actual = parseFloat(document.getElementById('closing-actual-cash').value) || 0;
  const sysText = document.getElementById('closing-system-cash').value.replace(/[^\d.-]/g, '');
  const system = parseFloat(sysText) || 0;
  const diff = actual - system;

  const diffEl = document.getElementById('closing-diff');
  diffEl.value = (diff >= 0 ? '+' : '') + formatMoney(diff);
  diffEl.style.color = Math.abs(diff) < 0.01 ? 'var(--primary)' : 'var(--danger)';
}

async function submitDailyClosing() {
  const btn = document.getElementById('btn-close-day');
  const dateEl = document.getElementById('closing-date');
  const chosenDate = (dateEl && dateEl.value) ? dateEl.value : localNow().slice(0, 10);
  const actualCash = parseFloat(document.getElementById('closing-actual-cash').value) || 0;
  const actualCbe = parseFloat(document.getElementById('closing-actual-cbe').value) || 0;
  const actualTele = parseFloat(document.getElementById('closing-actual-telebirr').value) || 0;
  const reason = document.getElementById('closing-discrepancy-reason').value.trim();

  if (btn) { btn.disabled = true; btn.textContent = 'በመዝጋት ላይ...'; }
  showClosingMsg('የዕለቱ ሂሳብ በመዘጋት ላይ...', true);
  let closedOk = false;
  try {
    const res = await API.request('daily_closing.php?action=close&date=' + encodeURIComponent(chosenDate), {
      method: 'POST',
      body: JSON.stringify({
        actual_cash: actualCash,
        actual_cbe: actualCbe,
        actual_telebirr: actualTele,
        discrepancy_reason: reason
      })
    });
    if (res.success) {
      closedOk = true;
      showClosingMsg('የዕለቱ ሂሳብ በተሳካ ሁኔታ ተዘግቷል!', true);
      alert('የዕለቱ ሂሳብ በተሳካ ሁኔታ ተዘግቷል!');
      await loadDailyClosingStatus();
    } else {
      showClosingMsg('' + (res.error || 'ሂሳብ መዝጋት አልተሳካም'), false);
      alert(res.error || 'ሂሳብ መዝጋት አልተሳካም');
    }
  } catch (err) {
    showClosingMsg('ስህተት: ' + err.message, false);
    alert('ስህተት: ' + err.message);
  } finally {
    if (btn) { btn.textContent = 'የዕለቱን ሂሳብ ዝጋ'; if (!closedOk) btn.disabled = false; }
  }
}

async function reopenDailyClosing() {
  const dateEl = document.getElementById('closing-date');
  const chosenDate = (dateEl && dateEl.value) ? dateEl.value : localNow().slice(0, 10);
  const reason = await appPrompt(`የ${chosenDate} ሂሳብን ዳግም ለመክፈት ምክንያት ያስገቡ፦`);
  if (!reason || !reason.trim()) return;
  try {
    const res = await API.request('daily_closing.php?action=reopen&date=' + encodeURIComponent(chosenDate), {
      method: 'POST',
      body: JSON.stringify({ reopened_reason: reason.trim() })
    });
    if (res && res.success) {
      alert('የዕለቱ ሂሳብ ዳግም ተከፍቷል');
      await loadDailyClosingStatus();
    } else {
      alert((res && res.error) || 'ዳግም መክፈት አልተሳካም');
    }
  } catch (err) {
    alert('ስህተት: ' + err.message);
  }
}

let reportRange = null;
let reportReqId = 0;
let currentReportType = 'overview';

function updateEthLabels(prefix) {
  if (typeof ethDateTime !== 'function') return;
  const f = document.getElementById(prefix + '-from')?.value;
  const t = document.getElementById(prefix + '-to')?.value;
  const fl = document.getElementById(prefix + '-eth-from-lbl');
  const tl = document.getElementById(prefix + '-eth-to-lbl');
  if (fl && f) fl.textContent = '📅 ' + ethDateTime(f, false);
  if (tl && t) tl.textContent = '📅 ' + ethDateTime(t, false);
}

function setReportPreset(preset) {
  const now = new Date();
  const today = modernDateStr(now);
  if (!reportRange) reportRange = { preset, start: today, end: today };
  reportRange.preset = preset;
  if (preset === 'today') { reportRange.start = today; reportRange.end = today; }
  else if (preset === 'week') {
    const day = now.getDay() === 0 ? 7 : now.getDay();
    const monday = new Date(now); monday.setDate(now.getDate() - (day - 1));
    reportRange.start = modernDateStr(monday); reportRange.end = today;
  } else if (preset === 'month') {
    if (typeof gregToEth === 'function' && typeof ethToGreg === 'function') {
      const e = gregToEth(now.getFullYear(), now.getMonth() + 1, now.getDate());
      reportRange.start = ethToGreg(e.year, e.month, 1);
    } else {
      reportRange.start = modernDateStr(new Date(now.getFullYear(), now.getMonth(), 1));
    }
    reportRange.end = today;
  }
  loadReport(currentReportType);
}

// የኢትዮጵያ ወር ከፍተኛ ቀን: ጳጉሜ 5 (በዝለት ዓመት 6 — year % 4 === 3)፣ ሌሎች ወራት 30
function ethMaxDay(year, month) {
  if (month === 13) return (year % 4 === 3) ? 6 : 5;
  return 30;
}

// ወር/ዓመት ሲቀየር የቀን ምርጫዎችን እንደገና ገንባና ቀኑን ወደ ትክክለኛው ወሰን አጣብቅ
function onEthPickerChange(prefix) {
  const y = +document.getElementById(prefix + '-y')?.value;
  const m = +document.getElementById(prefix + '-m')?.value;
  const dEl = document.getElementById(prefix + '-d');
  if (y && m && dEl) {
    const maxDay = ethMaxDay(y, m);
    const cur = Math.min(Math.max(1, +dEl.value || 1), maxDay);
    let opts = '';
    for (let d = 1; d <= maxDay; d++) {
      opts += `<option value="${d}" ${d === cur ? 'selected' : ''}>${d}</option>`;
    }
    dEl.innerHTML = opts;
    dEl.value = String(cur);
  }
  onReportDateChange();
}

function onReportDateChange() {
  const fy = +document.getElementById('rp-eth-from-y')?.value;
  const fm = +document.getElementById('rp-eth-from-m')?.value;
  const fd = Math.min(+document.getElementById('rp-eth-from-d')?.value || 0, ethMaxDay(fy, fm));
  const ty = +document.getElementById('rp-eth-to-y')?.value;
  const tm = +document.getElementById('rp-eth-to-m')?.value;
  const td = Math.min(+document.getElementById('rp-eth-to-d')?.value || 0, ethMaxDay(ty, tm));
  if (!fy || !fm || !fd || !ty || !tm || !td || typeof ethToGreg !== 'function') return;
  reportRange.preset = 'custom';
  reportRange.start = ethToGreg(fy, fm, fd);
  reportRange.end = ethToGreg(ty, tm, td);
  loadReport(currentReportType);
}

function renderEthDatePickerHtml(prefix, gregStr) {
  if (typeof gregToEth !== 'function' || typeof ETH_MONTHS === 'undefined') return '';
  const [gy, gm, gd] = String(gregStr || modernDateStr(new Date())).split('-').map(Number);
  const e = gregToEth(gy, gm, gd);
  const years = [];
  for (let y = e.year - 5; y <= e.year + 1; y++) {
    years.push(`<option value="${y}" ${y === e.year ? 'selected' : ''}>${y}</option>`);
  }
  const months = ETH_MONTHS.map((name, idx) => `<option value="${idx + 1}" ${idx + 1 === e.month ? 'selected' : ''}>${name}</option>`).join('');
  const maxDay = ethMaxDay(e.year, e.month);
  const days = [];
  for (let d = 1; d <= maxDay; d++) {
    days.push(`<option value="${d}" ${d === e.day ? 'selected' : ''}>${d}</option>`);
  }
  return `
    <div style="display:grid; grid-template-columns:1.4fr 1fr 1fr; gap:4px;">
      <select id="${prefix}-m" class="form-control" style="padding:4px; font-size:0.8rem;" onchange="onEthPickerChange('${prefix}')">${months}</select>
      <select id="${prefix}-d" class="form-control" style="padding:4px; font-size:0.8rem;" onchange="onReportDateChange()">${days.join('')}</select>
      <select id="${prefix}-y" class="form-control" style="padding:4px; font-size:0.8rem;" onchange="onEthPickerChange('${prefix}')">${years.join('')}</select>
    </div>`;
}

async function loadReport(reportType, btnEl = null) {
  if (btnEl) {
    document.querySelectorAll('#sub-reports .btn').forEach((b) => b.classList.remove('active'));
    btnEl.classList.add('active');
  }

  currentReportType = reportType;
  if (!reportRange) {
    const n = new Date();
    const startEth = (typeof gregToEth === 'function' && typeof ethToGreg === 'function')
      ? ethToGreg(gregToEth(n.getFullYear(), n.getMonth() + 1, n.getDate()).year, gregToEth(n.getFullYear(), n.getMonth() + 1, n.getDate()).month, 1)
      : modernDateStr(new Date(n.getFullYear(), n.getMonth(), 1));
    reportRange = { preset: 'month', start: startEth, end: modernDateStr(n) };
  }
  const root = document.getElementById('reports-content-container');
  const pb = (k, label) => `<button class="btn btn-secondary btn-sm ${reportRange.preset === k ? 'active' : ''}" onclick="setReportPreset('${k}')">${label}</button>`;
  const ethFromLbl = typeof ethDateTime === 'function' ? ethDateTime(reportRange.start, false) : reportRange.start;
  const ethToLbl = typeof ethDateTime === 'function' ? ethDateTime(reportRange.end, false) : reportRange.end;
  root.innerHTML = `
    <div style="background:var(--bg-subtle); padding:10px; border-radius:var(--radius-sm); margin-bottom:12px;">
      <div style="display:flex; flex-wrap:wrap; gap:6px; margin-bottom:8px;">
        ${pb('today', 'ዛሬ')}${pb('week', 'ይህ ሳምንት')}${pb('month', 'ይህ ወር (ኢትዮጵያ)')}${pb('custom', 'ብጁ ቀን')}
      </div>
      <div style="display:grid; grid-template-columns:1fr; gap:6px;">
        <div class="form-group" style="margin:0;"><label class="form-label" style="font-size:0.75rem;">ከ (የኢትዮጵያ ቀን)</label>${renderEthDatePickerHtml('rp-eth-from', reportRange.start)}</div>
        <div class="form-group" style="margin:0;"><label class="form-label" style="font-size:0.75rem;">እስከ (የኢትዮጵያ ቀን)</label>${renderEthDatePickerHtml('rp-eth-to', reportRange.end)}</div>
      </div>
      <div style="font-size:0.78rem; font-weight:700; color:var(--primary-dark); margin-top:8px;">📅 የኢትዮጵያ ቀን፡ ${escapeHtml(ethFromLbl)} → ${escapeHtml(ethToLbl)}</div>
    </div>
    <div id="rp-results"></div>`;
  const container = document.getElementById('rp-results');
  container.innerHTML = '<p style="color:var(--text-muted); text-align:center; padding:16px;">በመጫን ላይ...</p>';
  const myReq = ++reportReqId;
  try {
    if (reportRange.start > reportRange.end) {
      container.innerHTML = '<p style="color:var(--danger); text-align:center; padding:16px;">የሚጀምርበት ቀን ከሚያልቀው ቀን መብለጥ የለበትም</p>';
      return;
    }
    const res = await API.request(`reports.php?type=${encodeURIComponent(reportType === 'overview' ? 'modern' : reportType)}&start_date=${reportRange.start}&end_date=${reportRange.end}`);
    if (myReq !== reportReqId) return; // a newer request replaced this one
    if (res.offline) {
      container.innerHTML = '<p style="color:var(--text-muted); text-align:center; padding:16px;">ከመስመር ውጭ ነዎት — ሪፖርቱ ኢንተርኔት ሲመጣ ብቻ ነው የሚታየው። እባክዎ ኦንላይን ሆነው እንደገና ይሞክሩ።</p>';
    } else if (res.success) {
      if (reportType === 'overview') {
        renderOverviewReport(container, res.data);
      } else if (reportType === 'pl') {
        const s = res.data.statement;
        const rev = parseFloat(s.gross_revenue || 0);
        const cogs = parseFloat(s.cost_of_goods_sold || 0);
        const exp = parseFloat(s.operating_expenses || 0);
        const net = parseFloat(s.net_profit || 0);
        const maxVal = Math.max(rev, cogs + exp, Math.abs(net), 1);
        const wRev = Math.round((rev / maxVal) * 100);
        const wCogs = Math.round((cogs / maxVal) * 100);
        const wExp = Math.round((exp / maxVal) * 100);
        const wNet = Math.round((Math.max(0, net) / maxVal) * 100);

        container.innerHTML = `
          <div style="background:linear-gradient(135deg, #0f172a 0%, #064e3b 100%); color:#ffffff; border-radius:16px; padding:16px; margin-bottom:12px; box-shadow:0 10px 25px rgba(6,78,59,0.2);">
            <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:6px;">
              <span style="font-size:0.78rem; opacity:0.85; font-weight:600;">የተጣራ ትርፍ (Net Profit)</span>
              <span style="background:${net >= 0 ? 'rgba(16,185,129,0.22)' : 'rgba(239,68,68,0.28)'}; color:${net >= 0 ? '#6ee7b7' : '#fca5a5'}; padding:3px 10px; border-radius:999px; font-size:0.72rem; font-weight:700;">${s.net_margin_percentage}% ${net >= 0 ? 'ትርፍ' : 'ኪሳራ'}</span>
            </div>
            <div style="font-size:1.75rem; font-weight:800; letter-spacing:-0.02em; margin-bottom:10px;">${formatMoney(s.net_profit)}</div>
            <div style="display:grid; grid-template-columns:1fr 1fr; gap:8px; border-top:1px solid rgba(255,255,255,0.14); padding-top:10px;">
              <div>
                <div style="font-size:0.7rem; opacity:0.8;">ጠቅላላ ገቢ</div>
                <div style="font-size:0.95rem; font-weight:700; color:#6ee7b7;">${formatMoney(s.gross_revenue)}</div>
              </div>
              <div>
                <div style="font-size:0.7rem; opacity:0.8;">ጠቅላላ ትርፍ (${s.gross_margin_percentage}%)</div>
                <div style="font-size:0.95rem; font-weight:700;">${formatMoney(s.gross_profit)}</div>
              </div>
            </div>
          </div>

          <div style="display:grid; grid-template-columns:1fr 1fr; gap:8px; margin-bottom:12px;">
            <div style="background:#fff; border:1px solid #e2e8f0; border-top:3px solid #ef4444; border-radius:12px; padding:10px; box-shadow:0 2px 8px rgba(0,0,0,0.03);">
              <div style="font-size:0.72rem; color:#64748b; font-weight:600;">የምግብ/እቃ ወጪ</div>
              <div style="font-size:1rem; font-weight:800; color:#dc2626; margin-top:2px;">${formatMoney(s.cost_of_goods_sold)}</div>
            </div>
            <div style="background:#fff; border:1px solid #e2e8f0; border-top:3px solid #f59e0b; border-radius:12px; padding:10px; box-shadow:0 2px 8px rgba(0,0,0,0.03);">
              <div style="font-size:0.72rem; color:#64748b; font-weight:600;">የስራ ማስኬጃ ወጪ</div>
              <div style="font-size:1rem; font-weight:800; color:#d97706; margin-top:2px;">${formatMoney(s.operating_expenses)}</div>
            </div>
          </div>

          <div style="background:#fffbeb; border:1px solid #fde68a; padding:10px 12px; border-radius:12px; margin-bottom:12px; font-size:0.85rem; display:flex; justify-content:space-between;">
            <span>ወጪ ÷ ሽያጭ (ድንገት ከፍ ካለ ይመርምሩ)</span>
            <strong>${rev > 0 ? (((cogs + exp) / rev) * 100).toFixed(1) : '0.0'}%</strong>
          </div>

          <div style="background:#f8fafc; border:1px solid #e2e8f0; padding:12px; border-radius:14px;">
            <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:10px;">
              <span style="font-size:0.84rem; font-weight:800; color:#0f172a;">የገቢና የወጪ ንጽጽር</span>
              <span style="font-size:0.75rem; color:#64748b;">ቅናሽ፡ ${formatMoney(s.discounts)} · የባለቤት መውጣት፡ ${formatMoney(s.owner_withdrawals)}</span>
            </div>
            <div style="display:flex; flex-direction:column; gap:10px; font-size:0.78rem;">
              <div>
                <div style="display:flex; justify-content:space-between; margin-bottom:3px;"><span style="font-weight:600;">ገቢ</span><strong>${formatMoney(rev)}</strong></div>
                <div style="background:#e2e8f0; border-radius:999px; height:8px; overflow:hidden;"><div style="width:${wRev}%; background:linear-gradient(90deg,#10b981,#059669); height:100%; border-radius:999px;"></div></div>
              </div>
              <div>
                <div style="display:flex; justify-content:space-between; margin-bottom:3px;"><span style="font-weight:600;">የምግብ/እቃ ወጪ</span><strong>${formatMoney(cogs)}</strong></div>
                <div style="background:#e2e8f0; border-radius:999px; height:8px; overflow:hidden;"><div style="width:${wCogs}%; background:linear-gradient(90deg,#f87171,#ef4444); height:100%; border-radius:999px;"></div></div>
              </div>
              <div>
                <div style="display:flex; justify-content:space-between; margin-bottom:3px;"><span style="font-weight:600;">የስራ ማስኬጃ ወጪ</span><strong>${formatMoney(exp)}</strong></div>
                <div style="background:#e2e8f0; border-radius:999px; height:8px; overflow:hidden;"><div style="width:${wExp}%; background:linear-gradient(90deg,#fbbf24,#f59e0b); height:100%; border-radius:999px;"></div></div>
              </div>
              <div>
                <div style="display:flex; justify-content:space-between; margin-bottom:3px;"><span style="font-weight:600;">${net >= 0 ? 'የተጣራ ትርፍ' : 'የተጣራ ኪሳራ'}</span><strong style="color:${net >= 0 ? 'inherit' : '#dc2626'};">${formatMoney(net)}</strong></div>
                <div style="background:#e2e8f0; border-radius:999px; height:8px; overflow:hidden;"><div style="width:${net >= 0 ? wNet : Math.round((Math.abs(net) / maxVal) * 100)}%; background:${net >= 0 ? 'linear-gradient(90deg,#38bdf8,#0284c7)' : 'linear-gradient(90deg,#f87171,#dc2626)'}; height:100%; border-radius:999px;"></div></div>
              </div>
            </div>
          </div>
        `;
      } else if (reportType === 'product_profitability') {
        const items = res.data.product_profitability || [];
        if (items.length === 0) {
          container.innerHTML = '<p style="color:var(--text-muted); text-align:center; padding:20px;">ምንም የተሸጠ ምርት የለም</p>';
        } else {
          let html = '<div style="display:flex; flex-direction:column; gap:8px;">';
          items.forEach((p) => {
            const salesVal = parseFloat(p.total_sales || 0);
            const profitVal = parseFloat(p.profit || 0);
            const margin = salesVal > 0 ? Math.round((profitVal / salesVal) * 100) : 0;
            html += `
              <div class="trx-card" style="padding:10px; border-left:4px solid ${profitVal >= 0 ? 'var(--primary)' : 'var(--danger)'};">
                <div style="display:flex; justify-content:space-between; align-items:center;">
                  <strong style="font-size:0.92rem;">${escapeHtml(p.name_am)}</strong>
                  <span class="badge-tag ${profitVal >= 0 ? 'paid' : 'unpaid'}">${margin}% ትርፍ</span>
                </div>
                <div style="display:flex; justify-content:space-between; font-size:0.8rem; color:var(--text-secondary); margin-top:6px;">
                  <span>የተሸጠ፡ <strong>${p.sold_qty} ${escapeHtml(p.unit)}</strong></span>
                  <span>ሽያጭ፡ <strong>${formatMoney(salesVal)}</strong></span>
                  <span style="color:var(--primary); font-weight:800;">ትርፍ፡ ${formatMoney(profitVal)}</span>
                </div>
              </div>
            `;
          });
          html += '</div>';
          container.innerHTML = html;
        }
      } else if (reportType === 'cashflow') {
        const d = res.data;
        const inflow = parseFloat(d.total_inflow || 0);
        const outflow = parseFloat(d.total_outflow || 0);
        const netCf = parseFloat(d.net_cash_flow || 0);
        container.innerHTML = `
          <div class="stats-grid" style="margin-bottom:10px;">
            <div class="stat-box highlight">
              <div class="stat-label">ጠቅላላ የገባ ገንዘብ (Inflow)</div>
              <div class="stat-value primary">${formatMoney(inflow)}</div>
            </div>
            <div class="stat-box danger-highlight">
              <div class="stat-label">ጠቅላላ የወጣ ገንዘብ (Outflow)</div>
              <div class="stat-value danger">${formatMoney(outflow)}</div>
            </div>
          </div>
          <div class="stat-box ${netCf >= 0 ? 'info-highlight' : 'danger-highlight'}" style="padding:14px; text-align:center;">
            <div class="stat-label" style="font-size:0.85rem;">የተጣራ የገንዘብ ፍሰት (Net Cash Flow)</div>
            <div class="stat-value ${netCf >= 0 ? 'info' : 'danger'}" style="font-size:1.35rem;">${formatMoney(netCf)}</div>
          </div>
        `;
      }
    } else {
      container.innerHTML = '<p style="color:var(--danger); text-align:center; padding:16px;">' + escapeHtml(res.error || 'ሪፖርት መጫን አልተሳካም') + '</p>';
    }
  } catch (e) {
    console.error('Report error:', e);
    if (myReq === reportReqId) container.innerHTML = '<p style="color:var(--danger); text-align:center; padding:16px;">ሪፖርት መጫን አልተሳካም — እባክዎ እንደገና ይሞክሩ</p>';
  }
}

// =========================================================================
// ዘመናዊ ሪፖርት (Modern Reports) — ብዙ ማጣሪያዎች: ቀን, ምድብ, ምርት, አካውንት, ክፍያ, ሠራተኛ
// super_admin + admin ብቻ (Reports ሞጁል ራሱ ለ admin+ ብቻ ነው)።
// =========================================================================

// =========================================================================
// ዘመናዊ የሪፖርት ማጠቃለያ ገጽ (Modern Overview) — KPI ካርዶች፣ የቀን ሽያጭ ግራፍ፣ ከፍተኛ ምግቦች፣ ወጪ በምድብ፣ CSV/አትም
// ዳታው ከ reports.php?type=modern ነው (ሰርቨር አልተቀየረም)።
// =========================================================================
let _overviewData = null;

function renderOverviewReport(container, d) {
  _overviewData = d;
  const sm = d.summary || {};
  const rev = +sm.revenue || 0, cogs = +sm.cogs || 0, gp = +sm.gross_profit || 0;
  const exp = +sm.expenses || 0, wd = +sm.withdrawals || 0, cnt = +sm.sales_count || 0;
  const net = sm.net_profit === null || sm.net_profit === undefined ? null : +sm.net_profit;
  const avg = cnt > 0 ? rev / cnt : 0;
  const margin = rev > 0 ? Math.round((gp / rev) * 100) : 0;
  const kpi = (label, val, color, sub) => `
    <div style="background:var(--bg-card,#fff); border:1px solid var(--border-color,#e2e8f0); border-radius:14px; padding:12px; box-shadow:0 2px 8px rgba(15,23,42,0.04);">
      <div style="font-size:0.72rem; color:#64748b; font-weight:600;">${label}</div>
      <div style="font-size:1.12rem; font-weight:800; color:${color}; margin-top:3px; letter-spacing:-0.01em;">${val}</div>
      ${sub ? `<div style="font-size:0.7rem; color:#94a3b8; margin-top:2px;">${sub}</div>` : ''}
    </div>`;

  const netVal = net === null ? '—' : formatMoney(net);
  const netColor = net === null ? '#64748b' : (net >= 0 ? '#6ee7b7' : '#fca5a5');
  const hero = `
    <div style="background:linear-gradient(135deg,#0f172a 0%,#064e3b 100%); color:#fff; border-radius:18px; padding:16px; margin-bottom:12px; box-shadow:0 10px 25px rgba(6,78,59,0.22);">
      <div style="font-size:0.78rem; opacity:.85; font-weight:600;">${net !== null && net < 0 ? 'የተጣራ ኪሳራ' : 'የተጣራ ትርፍ'}</div>
      <div style="font-size:1.9rem; font-weight:800; letter-spacing:-0.02em; color:${netColor}; margin:2px 0 10px;">${netVal}</div>
      <div style="display:grid; grid-template-columns:repeat(3,1fr); gap:8px; border-top:1px solid rgba(255,255,255,.15); padding-top:10px;">
        <div><div style="font-size:.68rem; opacity:.75;">ጠቅላላ ሽያጭ</div><div style="font-weight:700; font-size:.92rem;">${formatMoney(rev)}</div></div>
        <div><div style="font-size:.68rem; opacity:.75;">ጠቅላላ ትርፍ</div><div style="font-weight:700; font-size:.92rem;">${formatMoney(gp)}</div></div>
        <div><div style="font-size:.68rem; opacity:.75;">ትርፍ %</div><div style="font-weight:700; font-size:.92rem;">${margin}%</div></div>
      </div>
    </div>`;

  const kpis = `
    <div style="display:grid; grid-template-columns:repeat(2,1fr); gap:8px; margin-bottom:12px;">
      ${kpi('የሽያጭ ብዛት', cnt, '#0f172a', 'ደረሰኞች')}
      ${kpi('አማካይ ሽያጭ', formatMoney(avg), '#0f172a', 'በአንድ ደረሰኝ')}
      ${kpi('የምግብ/እቃ ወጪ', formatMoney(cogs), '#dc2626')}
      ${kpi('የስራ ማስኬጃ ወጪ', formatMoney(exp), '#d97706')}
      ${kpi('ቅናሽ', formatMoney(sm.discounts), '#64748b')}
      ${kpi('የባለቤት መውጣት', formatMoney(wd), '#7c3aed', 'ከትርፍ የተለየ')}
    </div>`;

  // የቀን ሽያጭ ግራፍ (SVG)
  const days = d.sales_by_day || [];
  let chart = '';
  if (days.length === 0) {
    chart = '<p style="text-align:center; color:#94a3b8; padding:18px; font-size:.85rem;">በዚህ ጊዜ ምንም ሽያጭ የለም</p>';
  } else {
    const W = 320, H = 130, pad = 18, n = days.length;
    const max = Math.max(...days.map((x) => +x.revenue), 1);
    const bw = Math.max(3, Math.min(28, (W - pad * 2) / n - 4));
    const step = n > 1 ? (W - pad * 2 - bw) / (n - 1) : 0;
    let bars = '';
    days.forEach((x, i) => {
      const h = Math.max(2, ((+x.revenue) / max) * (H - 34));
      const bx = pad + (n > 1 ? i * step : (W - bw) / 2 - pad);
      const by = H - 18 - h;
      const ethLbl = typeof ethShortDate === 'function' ? ethShortDate(x.day) : String(x.day).slice(5);
      const ethFull = typeof ethDateTime === 'function' ? ethDateTime(x.day, false) : x.day;
      bars += `<rect x="${bx.toFixed(1)}" y="${by.toFixed(1)}" width="${bw}" height="${h.toFixed(1)}" rx="3" fill="#10b981"><title>${escapeHtml(ethFull)}: ${formatMoney(x.revenue)}</title></rect>`;
      if (n <= 10 || i === 0 || i === n - 1 || i % Math.ceil(n / 6) === 0) {
        bars += `<text x="${(bx + bw / 2).toFixed(1)}" y="${H - 5}" font-size="8" text-anchor="middle" fill="#94a3b8">${escapeHtml(ethLbl)}</text>`;
      }
    });
    const best = days.reduce((a, b) => (+b.revenue > +a.revenue ? b : a), days[0]);
    const bestEth = typeof ethDateTime === 'function' ? ethDateTime(best.day, false) : best.day;
    chart = `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="የቀን ሽያጭ">${bars}</svg>
      <div style="font-size:.74rem; color:#64748b; margin-top:4px;">ከፍተኛው ቀን፡ <strong>${escapeHtml(bestEth)}</strong> — ${formatMoney(best.revenue)}</div>`;
  }
  const chartCard = `<div style="background:#fff; border:1px solid #e2e8f0; border-radius:16px; padding:12px; margin-bottom:12px;">
      <div style="font-size:.86rem; font-weight:800; margin-bottom:8px;">የቀን ሽያጭ</div>${chart}</div>`;

  // ከፍተኛ ምግቦች
  const tp = d.top_products || [];
  const tpMax = Math.max(...tp.map((x) => +x.total_sales), 1);
  const topCard = `<div style="background:#fff; border:1px solid #e2e8f0; border-radius:16px; padding:12px; margin-bottom:12px;">
      <div style="font-size:.86rem; font-weight:800; margin-bottom:8px;">ከፍተኛ የተሸጡ ምግቦች/ምርቶች</div>
      ${tp.length === 0 ? '<p style="color:#94a3b8; font-size:.82rem;">ምንም የለም</p>' : tp.map((x, i) => `
        <div style="margin-bottom:9px;">
          <div style="display:flex; justify-content:space-between; font-size:.8rem;"><span><strong>${i + 1}.</strong> ${escapeHtml(x.name_am)} <span style="color:#94a3b8;">(${+x.sold_qty} ${escapeHtml(x.unit)})</span></span><strong>${formatMoney(x.total_sales)}</strong></div>
          <div style="background:#e2e8f0; border-radius:999px; height:7px; margin-top:3px; overflow:hidden;"><div style="width:${Math.round((+x.total_sales / tpMax) * 100)}%; height:100%; background:linear-gradient(90deg,#10b981,#059669);"></div></div>
          <div style="font-size:.7rem; color:${+x.profit >= 0 ? '#059669' : '#dc2626'}; margin-top:2px;">ትርፍ፡ ${formatMoney(x.profit)}</div>
        </div>`).join('')}</div>`;

  // ወጪ በምድብ
  const ec = d.expenses_by_category || [];
  const ecMax = Math.max(...ec.map((x) => +x.total_amount), 1);
  const expCard = `<div style="background:#fff; border:1px solid #e2e8f0; border-radius:16px; padding:12px; margin-bottom:12px;">
      <div style="font-size:.86rem; font-weight:800; margin-bottom:8px;">ወጪ በምድብ</div>
      ${ec.length === 0 ? '<p style="color:#94a3b8; font-size:.82rem;">ምንም ወጪ የለም</p>' : ec.map((x) => `
        <div style="margin-bottom:8px;">
          <div style="display:flex; justify-content:space-between; font-size:.8rem;"><span>${escapeHtml(x.category_name)} <span style="color:#94a3b8;">(${+x.cnt})</span></span><strong>${formatMoney(x.total_amount)}</strong></div>
          <div style="background:#e2e8f0; border-radius:999px; height:7px; margin-top:3px; overflow:hidden;"><div style="width:${Math.round((+x.total_amount / ecMax) * 100)}%; height:100%; background:linear-gradient(90deg,#fbbf24,#f59e0b);"></div></div>
        </div>`).join('')}</div>`;

  const actions = `<div style="display:flex; gap:8px; margin-bottom:6px;">
      <button class="btn btn-primary btn-sm" style="flex:1;" onclick="exportOverviewCsv()">Excel (CSV) አውርድ</button>
      <button class="btn btn-secondary btn-sm" style="flex:1;" onclick="window.print()">አትም</button></div>`;

  container.innerHTML = hero + kpis + chartCard + topCard + expCard + actions;
}

function exportOverviewCsv() {
  const d = _overviewData;
  if (!d) return;
  const q = (v) => '"' + String(v ?? '').replace(/"/g, '""') + '"';
  const sm = d.summary || {};
  const rows = [
    ['ሪፖርት', d.period.start_date + ' → ' + d.period.end_date], [],
    ['ጠቅላላ ሽያጭ', sm.revenue], ['የምግብ/እቃ ወጪ', sm.cogs], ['ጠቅላላ ትርፍ', sm.gross_profit],
    ['የስራ ማስኬጃ ወጪ', sm.expenses], ['የተጣራ ትርፍ', sm.net_profit ?? ''], ['የባለቤት መውጣት', sm.withdrawals], ['የሽያጭ ብዛት', sm.sales_count], [],
    ['ቀን', 'ሽያጭ', 'ብዛት']
  ];
  (d.sales_by_day || []).forEach((x) => rows.push([x.day, x.revenue, x.sales_count]));
  rows.push([], ['ምርት', 'የተሸጠ ብዛት', 'ሽያጭ', 'ትርፍ']);
  (d.top_products || []).forEach((x) => rows.push([x.name_am, x.sold_qty, x.total_sales, x.profit]));
  rows.push([], ['የወጪ ምድብ', 'መጠን']);
  (d.expenses_by_category || []).forEach((x) => rows.push([x.category_name, x.total_amount]));
  const csv = '﻿' + rows.map((r) => r.map(q).join(',')).join('\r\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  a.download = `teklu-report-${d.period.start_date}_${d.period.end_date}.csv`;
  document.body.appendChild(a); a.click(); a.remove();
}

let modernStaffList = null; // ከ auth.php?action=users (lazy)

function modernDateStr(d) {
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

function loadModernReport(btnEl = null) {
  reportReqId++;
  if (btnEl) {
    btnEl.parentElement.querySelectorAll('.btn').forEach((b) => b.classList.remove('active'));
    btnEl.classList.add('active');
  }
  const container = document.getElementById('reports-content-container');
  const prodCats = (globalCategories || []).filter((c) => !c.type || c.type === 'product');
  const sellable = (globalProducts || []).filter((p) => parseFloat(p.selling_price || 0) > 0);
  container.innerHTML = `
    <div style="background:var(--bg-subtle); padding:12px; border-radius:var(--radius-sm); margin-top:10px;">
      <div style="display:flex; flex-wrap:wrap; gap:6px; margin-bottom:10px;">
        <button class="btn btn-secondary btn-sm" data-preset="today" onclick="applyModernPreset('today', this)">ዛሬ</button>
        <button class="btn btn-secondary btn-sm" data-preset="week" onclick="applyModernPreset('week', this)">ይህ ሳምንት</button>
        <button class="btn btn-secondary btn-sm active" data-preset="month" onclick="applyModernPreset('month', this)">ይህ ወር</button>
        <button class="btn btn-secondary btn-sm" data-preset="custom" onclick="applyModernPreset('custom', this)">ብጁ</button>
      </div>
      <div style="display:grid; grid-template-columns:1fr 1fr; gap:8px;">
        <div class="form-group"><label class="form-label">ከ (From) <span id="mr-eth-from-lbl" style="color:var(--primary); font-weight:700;"></span></label><input type="date" id="mr-from" class="form-control" onchange="updateEthLabels('mr'); runModernReport()"></div>
        <div class="form-group"><label class="form-label">እስከ (To) <span id="mr-eth-to-lbl" style="color:var(--primary); font-weight:700;"></span></label><input type="date" id="mr-to" class="form-control" onchange="updateEthLabels('mr'); runModernReport()"></div>
        <div class="form-group"><label class="form-label">ምድብ (Category)</label><select id="mr-category" class="form-control" onchange="runModernReport()"><option value="">ሁሉም ምድቦች</option>${prodCats.map((c) => `<option value="${c.id}">${escapeHtml(c.name_am)}</option>`).join('')}</select></div>
        <div class="form-group"><label class="form-label">ምግብ/ምርት (Product)</label><select id="mr-product" class="form-control" onchange="runModernReport()"><option value="">ሁሉም ምርቶች</option>${sellable.map((p) => `<option value="${p.id}">${escapeHtml(p.name_am)}</option>`).join('')}</select></div>
        <div class="form-group"><label class="form-label">አካውንት (Account)</label><select id="mr-account" class="form-control" onchange="runModernReport()"><option value="">ሁሉም አካውንቶች</option>${(globalAccounts || []).map((a) => `<option value="${a.id}">${escapeHtml(a.name_am)}</option>`).join('')}</select></div>
        <div class="form-group"><label class="form-label">የክፍያ ዘዴ (Payment)</label><select id="mr-payment" class="form-control" onchange="runModernReport()"><option value="all">ሁሉም</option><option value="cash">ጥሬ ገንዘብ (Cash)</option><option value="mixed">ድብልቅ (Mixed)</option><option value="prepaid">ቅድመ-ክፍያ ካርድ (Prepaid)</option></select></div>
        <div class="form-group"><label class="form-label">ሠራተኛ (Staff)</label><select id="mr-staff" class="form-control" onchange="runModernReport()"><option value="">ሁሉም ሠራተኞች</option></select></div>
      </div>
      <button class="btn btn-primary btn-sm" onclick="runModernReport()">ሪፖርቱን አሳይ (Show Report)</button>
      <div id="mr-results" style="margin-top:12px;"></div>
    </div>
  `;
  // የዚህ ወር ቀኖች (ነባሪ)
  const now = new Date();
  document.getElementById('mr-from').value = modernDateStr(new Date(now.getFullYear(), now.getMonth(), 1));
  document.getElementById('mr-to').value = modernDateStr(now);
  // ሠራተኞች (lazy — admin+ ብቻ ነው የሚያየው)
  const fillStaff = () => {
    const sel = document.getElementById('mr-staff');
    if (sel && modernStaffList) sel.innerHTML = '<option value="">ሁሉም ሠራተኞች</option>' + modernStaffList.map((u) => `<option value="${u.id}">${escapeHtml(u.full_name)} (@${escapeHtml(u.username)})</option>`).join('');
  };
  if (!modernStaffList && ['super_admin', 'admin'].includes(currentRole())) {
    API.request('auth.php?action=users').then((res) => {
      if (res && res.success) { modernStaffList = res.data.users || []; fillStaff(); }
    }).catch(() => {});
  } else {
    fillStaff();
  }
  runModernReport();
}

function applyModernPreset(preset, btnEl) {
  if (btnEl) {
    btnEl.parentElement.querySelectorAll('.btn').forEach((b) => b.classList.remove('active'));
    btnEl.classList.add('active');
  }
  const fromEl = document.getElementById('mr-from');
  const toEl = document.getElementById('mr-to');
  if (!fromEl || !toEl) return;
  const now = new Date();
  const today = modernDateStr(now);
  if (preset === 'today') {
    fromEl.value = today; toEl.value = today;
  } else if (preset === 'week') {
    const day = now.getDay() === 0 ? 7 : now.getDay(); // ሰኞ = 1
    const monday = new Date(now); monday.setDate(now.getDate() - (day - 1));
    fromEl.value = modernDateStr(monday); toEl.value = today;
  } else if (preset === 'month') {
    fromEl.value = modernDateStr(new Date(now.getFullYear(), now.getMonth(), 1)); toEl.value = today;
  }
  // custom: ቀኖቹን እንደነበሩ ይተዋቸዋል — ተጠቃሚው በእጅ ይለውጣል
  runModernReport();
}

async function runModernReport() {
  const box = document.getElementById('mr-results');
  const fromEl = document.getElementById('mr-from');
  const toEl = document.getElementById('mr-to');
  if (!box || !fromEl || !toEl) return;
  const q = new URLSearchParams({
    type: 'modern',
    start_date: fromEl.value,
    end_date: toEl.value,
    category_id: document.getElementById('mr-category').value,
    product_id: document.getElementById('mr-product').value,
    account_id: document.getElementById('mr-account').value,
    payment_method: document.getElementById('mr-payment').value,
    staff_id: document.getElementById('mr-staff').value
  });
  box.innerHTML = '<p style="color:var(--text-muted); text-align:center; padding:16px;">በመጫን ላይ...</p>';
  const myReq = ++reportReqId;
  try {
    const res = await API.request('reports.php?' + q.toString());
    if (myReq !== reportReqId) return;
    if (res.offline) { box.innerHTML = '<p style="color:var(--text-muted); text-align:center; padding:16px;">ከመስመር ውጭ ነዎት — ዘመናዊ ሪፖርቱ ኢንተርኔት ሲመጣ ብቻ ነው የሚታየው። እባክዎ ኦንላይን ሆነው እንደገና ይሞክሩ።</p>'; return; }
    if (!res.success) { box.innerHTML = '<p style="color:var(--danger); text-align:center;">' + escapeHtml(res.error || 'ሪፖርት መጫን አልተሳካም') + '</p>'; return; }
    const s = res.data.summary;
    const payLabel = { cash: 'ጥሬ ገንዘብ', credit: 'ብድር', mixed: 'ድብልቅ', prepaid: 'ቅድመ-ክፍያ (Prepaid)' };

    const days = res.data.sales_by_day || [];
    const maxDayRev = Math.max(...days.map((d) => parseFloat(d.revenue || 0)), 1);
    const dayCards = days.length === 0
      ? '<p style="color:var(--text-muted); text-align:center; padding:12px; font-size:0.82rem;">ዳታ የለም</p>'
      : days.map((d) => {
          const r = parseFloat(d.revenue || 0);
          const pct = Math.round((r / maxDayRev) * 100);
          return `
            <div style="background:#fff; border:1px solid var(--border-color); border-radius:8px; padding:8px 10px;">
              <div style="display:flex; justify-content:space-between; font-size:0.82rem; margin-bottom:4px;">
                <span style="font-weight:700;">${escapeHtml(d.day)} (${d.sales_count} ሽያጭ)</span>
                <strong style="color:var(--primary);">${formatMoney(r)}</strong>
              </div>
              <div style="background:#e2e8f0; border-radius:4px; height:6px; overflow:hidden;"><div style="width:${pct}%; background:var(--primary); height:100%;"></div></div>
            </div>`;
        }).join('');

    const tops = res.data.top_products || [];
    const topCards = tops.length === 0
      ? '<p style="color:var(--text-muted); text-align:center; padding:12px; font-size:0.82rem;">ዳታ የለም</p>'
      : tops.map((p) => `
          <div class="trx-card" style="padding:8px 10px; border-left:4px solid var(--primary);">
            <div style="display:flex; justify-content:space-between; align-items:center;">
              <strong style="font-size:0.88rem;">${escapeHtml(p.name_am)}</strong>
              <span class="badge-tag paid">ትርፍ፡ ${formatMoney(p.profit)}</span>
            </div>
            <div style="display:flex; justify-content:space-between; font-size:0.78rem; color:var(--text-secondary); margin-top:4px;">
              <span>የተሸጠ፡ <strong>${p.sold_qty} ${escapeHtml(p.unit)}</strong></span>
              <span>ሽያጭ፡ <strong>${formatMoney(p.total_sales)}</strong></span>
            </div>
          </div>`).join('');

    const exps = res.data.expenses_by_category || [];
    const maxExp = Math.max(...exps.map((e) => parseFloat(e.total_amount || 0)), 1);
    const expCards = exps.length === 0
      ? '<p style="color:var(--text-muted); text-align:center; padding:12px; font-size:0.82rem;">ዳታ የለም</p>'
      : exps.map((e) => {
          const amt = parseFloat(e.total_amount || 0);
          const pct = Math.round((amt / maxExp) * 100);
          return `
            <div style="background:#fff; border:1px solid var(--border-color); border-radius:8px; padding:8px 10px;">
              <div style="display:flex; justify-content:space-between; font-size:0.82rem; margin-bottom:4px;">
                <span style="font-weight:700;">${escapeHtml(e.category_name)} (${e.cnt})</span>
                <strong style="color:var(--danger);">${formatMoney(amt)}</strong>
              </div>
              <div style="background:#fee2e2; border-radius:4px; height:6px; overflow:hidden;"><div style="width:${pct}%; background:var(--danger); height:100%;"></div></div>
            </div>`;
        }).join('');

    const salesList = res.data.sales_list || [];
    const saleCards = salesList.length === 0
      ? '<p style="color:var(--text-muted); text-align:center; padding:12px; font-size:0.82rem;">ዳታ የለም</p>'
      : salesList.map((sl) => `
          <div class="trx-card" style="padding:8px 10px;">
            <div style="display:flex; justify-content:space-between; align-items:center;">
              <strong style="font-size:0.85rem;">#${escapeHtml(sl.receipt_number)}</strong>
              <strong style="color:var(--primary); font-size:0.9rem;">${formatMoney(sl.grand_total)}</strong>
            </div>
            <div style="display:flex; justify-content:space-between; font-size:0.75rem; color:var(--text-muted); margin-top:4px;">
              <span>${(sl.sale_date || '').slice(0, 16).replace('T', ' ')} | ${escapeHtml(sl.customer_name || 'ተራ ደንበኛ')}</span>
              <span>${escapeHtml(payLabel[sl.pay_method] || sl.pay_method)}</span>
            </div>
          </div>`).join('');

    box.innerHTML = `
      <div class="stats-grid" style="margin-bottom:12px;">
        <div class="stat-box highlight"><div class="stat-label">ገቢ</div><div class="stat-value primary">${formatMoney(s.revenue)}</div></div>
        <div class="stat-box"><div class="stat-label">የምግብ/እቃ ወጪ</div><div class="stat-value">${formatMoney(s.cogs)}</div></div>
        <div class="stat-box highlight"><div class="stat-label">ጠቅላላ ትርፍ</div><div class="stat-value primary">${formatMoney(s.gross_profit)}</div></div>
        <div class="stat-box danger-highlight"><div class="stat-label">ወጪ</div><div class="stat-value danger">${formatMoney(s.expenses)}</div></div>
        <div class="stat-box warning-highlight"><div class="stat-label">መውጣት</div><div class="stat-value warning">${formatMoney(s.withdrawals)}</div></div>
        <div class="stat-box info-highlight"><div class="stat-label">የተጣራ ትርፍ${s.net_profit_applicable === false ? ' (በምርት ሲጣራ አይሰላም)' : ''}</div><div class="stat-value info">${s.net_profit === null || s.net_profit === undefined ? '—' : formatMoney(s.net_profit)}</div></div>
        <div class="stat-box"><div class="stat-label">የሽያጭ ብዛት</div><div class="stat-value">${s.sales_count}</div></div>
        <div class="stat-box"><div class="stat-label">ቅናሽ</div><div class="stat-value">${formatMoney(s.discounts)}</div></div>
      </div>
      <div style="font-weight:700; font-size:0.88rem; margin:12px 0 6px;">በቀን ሽያጭ</div>
      <div style="display:flex; flex-direction:column; gap:6px;">${dayCards}</div>
      <div style="font-weight:700; font-size:0.88rem; margin:12px 0 6px;">ከፍተኛ ምርቶች በገቢ</div>
      <div style="display:flex; flex-direction:column; gap:6px;">${topCards}</div>
      <div style="font-weight:700; font-size:0.88rem; margin:12px 0 6px;">ወጪ በምድብ</div>
      <div style="display:flex; flex-direction:column; gap:6px;">${expCards}</div>
      <div style="font-weight:700; font-size:0.88rem; margin:12px 0 6px;">የሽያጭ ዝርዝር (የቅርብ 50)</div>
      <div style="display:flex; flex-direction:column; gap:6px;">${saleCards}</div>
    `;
  } catch (e) {
    console.error('Modern report error:', e);
    box.innerHTML = '<p style="color:var(--danger); text-align:center;">ስህተት: ' + e.message + '</p>';
  }
}

// =========================================================================
// 15. ረዳት ተግባራት (Helpers & Dropdown Fillers)
// =========================================================================
function populateCategoryDropdowns() {
  const npCat = document.getElementById('np-category');
  if (npCat) {
    npCat.innerHTML = globalCategories.map((c) => `<option value="${c.id}">${escapeHtml(c.name_am)} (${escapeHtml(c.name_en)})</option>`).join('');
  }
  populateExpenseDropdowns();
}

// የወጪ ፎርም dropdowns: ምድቦች ከ expenses.php (type='expense')፣ አካውንቶች ከ globalAccounts
function populateExpenseDropdowns() {
  const expCat = document.getElementById('exp-category');
  if (expCat) {
    expCat.innerHTML = globalExpenseCategories.map((c) => `<option value="${c.id}">${escapeHtml(c.name_am)}</option>`).join('');
  }
  const expAcc = document.getElementById('exp-account');
  if (expAcc) {
    expAcc.innerHTML = globalAccounts.map((a) => `<option value="${a.id}">${escapeHtml(a.name_am)} (${formatMoney(a.current_balance)})</option>`).join('');
  }
}

function populateSupplierDropdowns() {
  const sel = document.getElementById('rec-supplier-select');
  if (sel) {
    let opts = '<option value="">-- ነባር አቅራቢ ይምረጡ --</option>';
    globalSuppliers.forEach((s) => {
      opts += `<option value="${s.id}">${escapeHtml(s.name)} (${s.phone || 'ስልክ የለም'})</option>`;
    });
    opts += '<option value="NEW">+ አዲስ አቅራቢ መመዝገብ</option>';
    sel.innerHTML = opts;
  }
}

function populateAccountDropdowns() {
  const ids = ['rec-payment-account', 'sp-account-id', 'wth-account', 'exp-account'];
  const accOptions = globalAccounts.map((a) => `<option value="${a.id}">${escapeHtml(a.name_am)} (${formatMoney(a.current_balance)})</option>`).join('');

  ids.forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.innerHTML = accOptions;
  });

  const adjProd = document.getElementById('adj-product');
  if (adjProd) {
    adjProd.innerHTML = globalProducts.map((p) => `<option value="${p.id}">${escapeHtml(p.name_am)} (ያለ: ${p.total_stock} ${p.unit})</option>`).join('');
  }
}


// ---- In-app confirm/prompt (replace native dialogs: work everywhere, testable) ----
function _appDialog({ message, input = false, defValue = '', okLabel = 'እሺ', cancelLabel = 'ሰርዝ' }) {
  return new Promise((resolve) => {
    let ov = document.getElementById('modal-app-dialog');
    if (!ov) {
      ov = document.createElement('div');
      ov.id = 'modal-app-dialog';
      ov.className = 'modal-overlay';
      ov.innerHTML = `<div class="modal-content" style="max-width:420px;">
        <p id="app-dialog-msg" style="white-space:pre-line;margin:4px 0 14px;"></p>
        <input id="app-dialog-input" type="text" style="width:100%;padding:10px;border:1px solid #cbd5e1;border-radius:8px;margin-bottom:14px;">
        <div style="display:flex;gap:10px;justify-content:flex-end;">
          <button id="app-dialog-cancel" class="btn btn-secondary">ሰርዝ</button>
          <button id="app-dialog-ok" class="btn btn-primary">እሺ</button>
        </div></div>`;
      document.body.appendChild(ov);
    }
    const msg = ov.querySelector('#app-dialog-msg');
    const inp = ov.querySelector('#app-dialog-input');
    const ok = ov.querySelector('#app-dialog-ok');
    const cancel = ov.querySelector('#app-dialog-cancel');
    msg.textContent = message;
    inp.style.display = input ? 'block' : 'none';
    inp.value = defValue || '';
    ok.textContent = okLabel; cancel.textContent = cancelLabel;
    ov.classList.add('open'); ov.style.display = 'flex';
    const done = (val) => { ov.classList.remove('open'); ov.style.display = 'none'; ok.onclick = null; cancel.onclick = null; resolve(val); };
    ok.onclick = () => done(input ? inp.value : true);
    cancel.onclick = () => done(input ? null : false);
    if (input) setTimeout(() => inp.focus(), 80);
  });
}
function appConfirm(message) { return _appDialog({ message }); }
function appPrompt(message, defValue = '') { return _appDialog({ message, input: true, defValue }); }

// ---- Closed-day guard for POS ----
async function checkTodayClosed() {
  if (!API.isOnline) return false;
  try {
    const today = localNow().slice(0, 10);
    const res = await API.request('daily_closing.php?action=status&date=' + encodeURIComponent(today));
    return !!(res && res.success && res.data && (res.data.closed || res.data.is_closed || res.data.status === 'closed'));
  } catch (e) { return false; }
}
const CLOSED_DAY_MSG = 'የዛሬው ሂሳብ ተዘግቷል፤ ሽያጭ መመዝገብ አይቻልም። ዋና አስተዳዳሪ ቀኑን ዳግም መክፈት አለበት።';

function openModal(id) {
  const modal = document.getElementById(id);
  if (modal) {
    modal.classList.add('active');
    if (id === 'modal-create-food-recipe') {
      const container = document.getElementById('recipe-ingredients-container');
      if (container && container.children.length === 0) {
        addRecipeIngredientRow();
      }
    }
    if (id === 'modal-new-expense') {
      // Refresh the expense dropdowns every time the form opens, so they
      // are never empty even if the page was opened before data loaded.
      populateExpenseDropdowns();
      populateAccountDropdowns();
    }
  }
}

function closeModal(id) {
  document.getElementById(id)?.classList.remove('active');
}

function escapeHtml(v) {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// Safe string argument for inline onclick handlers: JSON-encode, then escape
// for the double-quoted HTML attribute. Prevents quote-breakout (e.g. a
// username containing ') from breaking or injecting into the handler JS.
function jsArg(v) {
  return JSON.stringify(String(v == null ? '' : v))
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function formatMoney(val) {
  const num = parseFloat(val) || 0;
  return num.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' ETB';
}

function bin2hex(length) {
  let result = '';
  const characters = 'abcdef0123456789';
  for (let i = 0; i < length * 2; i++) {
    result += characters.charAt(Math.floor(Math.random() * characters.length));
  }
  return result;
}

// =========================================================================
// 16. PWA እና የሞባይል ጭነት ቁጥጥር (PWA Phone Installation & Service Worker)
// =========================================================================
let deferredInstallPrompt = null;

// Service Worker ምዝገባ
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js')
      .then((reg) => {
        console.log('Teklu Food Service Worker registered with scope:', reg.scope);
      })
      .catch((err) => {
        console.warn('Service Worker registration failed:', err);
      });
  });
}

// አንድሮይድ / የሞባይል አሳሽ ጭነት ጥያቄ (Install Prompt)
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredInstallPrompt = e;

  // የመጫኛ አዝራሮችንና ባነሮችን አሳይ
  const installBtn = document.getElementById('btn-install-pwa');
  if (installBtn) installBtn.style.display = 'inline-flex';

  const banner = document.getElementById('pwa-install-banner');
  if (banner && !sessionStorage.getItem('pwa_banner_dismissed')) {
    banner.style.display = 'flex';
  }
});

// አፕሊኬሽኑን በስልክ ላይ መጫን
async function triggerPwaInstall() {
  if (!deferredInstallPrompt) {
    alert('በስልክዎ አሳሽ (Chrome/Edge) የላይኛው 3 ነጥቦች (⋮) በመንካት "Add to Home Screen" ወይም "Install App" የሚለውን ይጫኑ።');
    return;
  }

  deferredInstallPrompt.prompt();
  const choiceResult = await deferredInstallPrompt.userChoice;
  if (choiceResult.outcome === 'accepted') {
    console.log('User accepted the PWA install prompt');
    dismissPwaBanner();
  }
  deferredInstallPrompt = null;
}

function dismissPwaBanner() {
  const banner = document.getElementById('pwa-install-banner');
  if (banner) banner.style.display = 'none';
  sessionStorage.setItem('pwa_banner_dismissed', 'true');
}

window.addEventListener('appinstalled', () => {
  console.log('Teklu Food App was installed successfully');
  dismissPwaBanner();
  const installBtn = document.getElementById('btn-install-pwa');
  if (installBtn) installBtn.style.display = 'none';
});


// =========================================================================
// 16. ምርት ማስተካከያ፣ የይለፍ ቃል መቀየሪያ፣ የኦፍላይን ግብይቶች መቆጣጠሪያ እና መሰረዣዎች
// =========================================================================
function openEditProductModal(productId) {
  const p = (globalProducts || []).find((x) => Number(x.id) === Number(productId));
  if (!p) return;
  document.getElementById('edit-prod-id').value = p.id;
  document.getElementById('edit-prod-name-am').value = p.name_am || '';
  const editEn = document.getElementById('edit-prod-name-en');
  if (editEn) editEn.value = p.name_en || '';
  const catSel = document.getElementById('edit-prod-category');
  if (catSel) {
    catSel.innerHTML = (globalCategories || []).map((c) => `<option value="${c.id}" ${Number(c.id) === Number(p.category_id) ? 'selected' : ''}>${escapeHtml(c.name_am)}</option>`).join('');
  }
  document.getElementById('edit-prod-unit').value = p.unit || 'piece';
  document.getElementById('edit-prod-cost').value = p.purchase_cost ?? 0;
  document.getElementById('edit-prod-price').value = p.selling_price ?? 0;
  const kindSel = document.getElementById('edit-prod-kind');
  if (kindSel) kindSel.value = productKindOf(p);
  onEditProductKindChange();
  document.getElementById('edit-prod-min-stock').value = p.min_stock_level ?? 0;
  const trackEdit = document.getElementById('edit-prod-track');
  if (trackEdit) trackEdit.checked = isStockTracked(p);
  openModal('modal-edit-product');
}

async function handleUpdateProduct(e) {
  e.preventDefault();
  if (!API.isOnline) { alert('ምርት ለማስተካከል ኢንተርኔት ያስፈልጋል'); return; }
  const kind = document.getElementById('edit-prod-kind')?.value || 'ingredient';
  const sellingPrice = kind === 'sale'
    ? (parseFloat(document.getElementById('edit-prod-price').value) || 0)
    : 0;
  if (kind === 'sale' && sellingPrice <= 0) {
    alert('የሽያጭ ምርት የመሸጫ ዋጋ ማስገባት አለበት');
    return;
  }
  const payload = {
    id: parseInt(document.getElementById('edit-prod-id').value),
    name_am: document.getElementById('edit-prod-name-am').value.trim(),
    name_en: (document.getElementById('edit-prod-name-en')?.value || '').trim() || document.getElementById('edit-prod-name-am').value.trim(),
    category_id: parseInt(document.getElementById('edit-prod-category').value),
    unit: document.getElementById('edit-prod-unit').value.trim(),
    purchase_cost: parseFloat(document.getElementById('edit-prod-cost').value) || 0,
    selling_price: sellingPrice,
    product_kind: kind,
    min_stock_level: parseFloat(document.getElementById('edit-prod-min-stock').value) || 0,
    track_stock: document.getElementById('edit-prod-track')?.checked ? 1 : 0
  };
  try {
    const res = await API.request('products.php?action=update', { method: 'POST', body: JSON.stringify(payload) });
    if (res && res.success) {
      closeModal('modal-edit-product');
      await loadInitialData();
      renderStockTable();
      alert('የምርቱ መረጃ በተሳካ ሁኔታ ተስተካክሏል');
    } else {
      alert((res && res.error) || 'ማስተካከል አልተሳካም');
    }
  } catch (err) {
    alert('ስህተት: ' + err.message);
  }
}

async function handleChangePassword(e) {
  e.preventDefault();
  const cur = document.getElementById('cp-current').value;
  const nw = document.getElementById('cp-new').value;
  const cf = document.getElementById('cp-confirm').value;
  if (nw.length < 6) { alert('አዲሱ የይለፍ ቃል ቢያንስ 6 ፊደል/ቁጥር መሆን አለበት'); return; }
  if (nw !== cf) { alert('አዲሱ የይለፍ ቃል እና ማረጋገጫው አይመሳሰሉም'); return; }
  try {
    const res = await API.request('auth.php?action=change_password', {
      method: 'POST',
      body: JSON.stringify({ current_password: cur, new_password: nw })
    });
    if (res && res.success) {
      document.getElementById('form-change-password').reset();
      closeModal('modal-change-password');
      if (API.user && API.user.username) {
        API.cacheOfflineCredentials(API.user.username, nw, API.user).catch(() => {});
      }
      alert('የይለፍ ቃልዎ በተሳካ ሁኔታ ተቀይሯል!');
    } else {
      alert((res && res.error) || 'መቀየር አልተሳካም');
    }
  } catch (err) {
    alert('ስህተት: ' + err.message);
  }
}

async function loadSyncQueuePanel() {
  const box = document.getElementById('sync-queue-list');
  if (!box) return;
  const pending = await DB.getPendingTransactions();
  if (!pending.length) {
    box.innerHTML = '<p style="color:var(--primary); font-weight:700; text-align:center; padding:12px;">✔ ሁሉም ግብይቶች ተመሳስለዋል — የሚጠብቅ የለም</p>';
    return;
  }
  const typeLabel = {
    sale: 'ሽያጭ (POS)', purchase: 'እቃ ርክክብ', expense: 'ወጪ',
    withdrawal: 'ገንዘብ መውጣት', supplier_payment: 'የአቅራቢ ክፍያ',
    create_customer: 'አዲስ ደንበኛ', create_recipe: 'አዲስ ምግብ/ሬሲፒ', card_pin_lock: 'የካርድ መቆለፊያ'
  };
  box.innerHTML = pending.map((tx) => {
    const err = (API.lastSyncErrors && API.lastSyncErrors[tx.uuid]) || '';
    return `<div class="trx-card" style="margin-bottom:8px; ${err ? 'border-left:3px solid var(--danger);' : ''}">
      <div class="trx-row">
        <strong>${escapeHtml(typeLabel[tx.type] || tx.type)}</strong>
        <span style="font-size:0.75rem; color:var(--text-muted);">${escapeHtml(String(tx.created_at || '').slice(0, 19).replace('T', ' '))}</span>
      </div>
      ${err ? `<div style="color:var(--danger); font-size:0.8rem; margin-top:4px;">⚠️ ${escapeHtml(err)}</div>` : ''}
      <div style="text-align:right; margin-top:6px;">
        <button type="button" class="btn btn-outline-danger btn-sm" style="padding:2px 10px; font-size:0.75rem;" onclick="discardSyncItem(${jsArg(tx.uuid)})">አስወግድ (Discard)</button>
      </div>
    </div>`;
  }).join('');
}

async function retrySyncNow() {
  if (!API.isOnline) { alert('ኢንተርኔት የለም'); return; }
  await API.syncPending();
  await loadSyncQueuePanel();
}

async function discardSyncItem(uuid) {
  if (!(await appConfirm('ይህን ያልተመሳሰለ ግብይት ከመሳሪያው ማስወገድ ይፈልጋሉ? (ወደ ሰርቨር አይላክም)'))) return;
  await DB.deletePendingTransaction(uuid);
  if (API.lastSyncErrors) delete API.lastSyncErrors[uuid];
  await API.updateStatusBadge();
  await loadSyncQueuePanel();
}

async function deleteExpenseItem(id) {
  if (!API.isOnline) { alert('ኢንተርኔት ያስፈልጋል'); return; }
  if (!(await appConfirm('ይህን ወጪ መሰረዝ ይፈልጋሉ? ገንዘቡ ወደ አካውንቱ ይመለሳል።'))) return;
  const res = await API.request('expenses.php?action=delete', { method: 'POST', body: JSON.stringify({ id: Number(id) }) });
  if (res && res.success) { alert(res.message); loadExpenses(true); loadInitialData(); }
  else alert((res && res.error) || 'መሰረዝ አልተሳካም');
}

async function deleteWithdrawalItem(id) {
  if (!API.isOnline) { alert('ኢንተርኔት ያስፈልጋል'); return; }
  if (!(await appConfirm('ይህን የገንዘብ መውጣት መዝገብ መሰረዝ ይፈልጋሉ? ገንዘቡ ወደ አካውንቱ ይመለሳል።'))) return;
  const res = await API.request('withdrawals.php?action=delete', { method: 'POST', body: JSON.stringify({ id: Number(id) }) });
  if (res && res.success) { alert(res.message); loadWithdrawals(); loadInitialData(); }
  else alert((res && res.error) || 'መሰረዝ አልተሳካም');
}

// =========================================================================
// 17. የግብዓት አጠቃቀም ዝርዝር ሪፖርት (Advanced Ingredient Usage Report)
// =========================================================================
let _lastIngUsageData = null;

function loadIngredientUsageReport(btnEl = null) {
  if (btnEl) {
    document.querySelectorAll('#reports-tab-group .btn').forEach((b) => b.classList.remove('active'));
    btnEl.classList.add('active');
  }
  const container = document.getElementById('reports-content-container');
  const now = new Date();
  const monthStart = modernDateStr(new Date(now.getFullYear(), now.getMonth(), 1));
  const today = modernDateStr(now);

  container.innerHTML = `
    <div style="display:flex; flex-direction:column; gap:10px;">
      <div style="font-weight:800; color:#0f172a;">🧅 የግብዓት አጠቃቀም እና የምግብ ማገናኛ ሪፖርት</div>
      <div style="font-size:0.8rem; color:#64748b;">ምን ያህል ሽንኩርት፣ ዘይት፣ በርበሬ ወይም ሌላ ግብዓት በየትኛው ምግብ ላይ እንደዋለ በዝርዝር ይመልከቱ።</div>
      <div style="display:flex; gap:6px; flex-wrap:wrap;">
        <button type="button" class="btn btn-secondary btn-sm" onclick="setIngPreset('today')">ዛሬ</button>
        <button type="button" class="btn btn-secondary btn-sm" onclick="setIngPreset('week')">በዚህ ሳምንት</button>
        <button type="button" class="btn btn-secondary btn-sm active" onclick="setIngPreset('month')">በዚህ ወር</button>
      </div>
      <div style="display:grid; grid-template-columns:1fr 1fr; gap:8px;">
        <div><div id="ing-eth-from-lbl" style="font-size:0.75rem; color:var(--primary); font-weight:700; margin-bottom:2px;"></div><input type="date" id="ing-from" class="form-control" value="${monthStart}" onchange="updateEthLabels('ing'); runIngredientUsageReport()"></div>
        <div><div id="ing-eth-to-lbl" style="font-size:0.75rem; color:var(--primary); font-weight:700; margin-bottom:2px;"></div><input type="date" id="ing-to" class="form-control" value="${today}" onchange="updateEthLabels('ing'); runIngredientUsageReport()"></div>
      </div>
      <div style="display:grid; grid-template-columns:1fr 1fr; gap:8px;">
        <select id="ing-filter-ingredient" class="form-control" onchange="runIngredientUsageReport()">
          <option value="">ሁሉም ግብዓቶች (ሽንኩርት፣ ዘይት...)</option>
        </select>
        <select id="ing-filter-dish" class="form-control" onchange="runIngredientUsageReport()">
          <option value="">ሁሉም ምግቦች (ፍርፍር...)</option>
        </select>
      </div>
      <div style="display:flex; gap:8px;">
        <button type="button" class="btn btn-primary btn-sm" onclick="runIngredientUsageReport()">🔍 ሪፖርት አውጣ</button>
        <button type="button" class="btn btn-outline-primary btn-sm" onclick="exportIngredientUsageCsv()">⬇️ CSV አውርድ</button>
      </div>
      <div id="ing-usage-results"></div>
    </div>
  `;
  runIngredientUsageReport();
}

function setIngPreset(preset) {
  const now = new Date();
  const today = modernDateStr(now);
  let from = today;
  if (preset === 'week') {
    const day = now.getDay() === 0 ? 7 : now.getDay();
    const monday = new Date(now); monday.setDate(now.getDate() - (day - 1));
    from = modernDateStr(monday);
  } else if (preset === 'month') {
    from = modernDateStr(new Date(now.getFullYear(), now.getMonth(), 1));
  }
  const f = document.getElementById('ing-from');
  const t = document.getElementById('ing-to');
  if (f) f.value = from;
  if (t) t.value = today;
  runIngredientUsageReport();
}

async function runIngredientUsageReport() {
  const box = document.getElementById('ing-usage-results');
  if (!box) return;
  box.innerHTML = '<p style="text-align:center; color:#64748b; padding:12px;">በመጫን ላይ...</p>';
  const q = new URLSearchParams({
    type: 'ingredient_usage',
    start_date: document.getElementById('ing-from')?.value || modernDateStr(new Date()),
    end_date: document.getElementById('ing-to')?.value || modernDateStr(new Date()),
  });
  const ingId = document.getElementById('ing-filter-ingredient')?.value || '';
  const dishId = document.getElementById('ing-filter-dish')?.value || '';
  if (ingId) q.set('ingredient_id', ingId);
  if (dishId) q.set('product_id', dishId);

  try {
    const res = await API.request('reports.php?' + q.toString());
    if (!res || !res.success) {
      box.innerHTML = `<p style="color:var(--danger);">${escapeHtml((res && res.error) || 'መጫን አልተሳካም')}</p>`;
      return;
    }
    const d = res.data;
    _lastIngUsageData = d;

    const ingSel = document.getElementById('ing-filter-ingredient');
    if (ingSel && ingSel.options.length <= 1 && d.options && d.options.ingredients) {
      ingSel.innerHTML = '<option value="">ሁሉም ግብዓቶች</option>' +
        d.options.ingredients.map((i) => `<option value="${i.id}">${escapeHtml(i.name_am)} (${escapeHtml(i.unit)})</option>`).join('');
      if (ingId) ingSel.value = ingId;
    }
    const dishSel = document.getElementById('ing-filter-dish');
    if (dishSel && dishSel.options.length <= 1 && d.options && d.options.dishes) {
      dishSel.innerHTML = '<option value="">ሁሉም ምግቦች</option>' +
        d.options.dishes.map((m) => `<option value="${m.id}">${escapeHtml(m.name_am)}</option>`).join('');
      if (dishId) dishSel.value = dishId;
    }

    const totalsHtml = (d.ingredient_totals || []).length
      ? d.ingredient_totals.map((it) => `
          <div class="trx-card" style="margin-bottom:6px; border-left:3px solid var(--primary);">
            <div class="trx-row">
              <strong>${escapeHtml(it.ingredient_name_am)}</strong>
              <span style="font-weight:800; color:var(--primary);">${it.total_used} ${escapeHtml(it.unit)}</span>
            </div>
            <div class="trx-row" style="font-size:0.78rem; color:var(--text-secondary);">
              <span>የግብዓት ወጪ: <b>${formatMoney(it.estimated_cost)}</b></span>
              <span>ቀሪ ክምችት: <b>${it.current_stock} ${escapeHtml(it.unit)}</b> • በ ${it.dishes_count} ምግብ ውሏል</span>
            </div>
          </div>`).join('')
      : '<p style="color:var(--text-muted); text-align:center; padding:10px;">በዚህ ጊዜ ውስጥ የተጠቀመ ግብዓት አልተገኘም</p>';

    const breakHtml = (d.dish_breakdown || []).length
      ? d.dish_breakdown.map((b) => `
          <div class="trx-card" style="margin-bottom:6px;">
            <div class="trx-row">
              <strong>🍲 ${escapeHtml(b.dish_name_am)} <small style="color:var(--text-muted);">(${b.servings_sold} ተሸጠ)</small></strong>
              <span style="font-weight:700;">${escapeHtml(b.ingredient_name_am)}: ${b.ingredient_used} ${escapeHtml(b.unit)}</span>
            </div>
            <div style="font-size:0.76rem; color:var(--text-secondary); text-align:right;">የተገመተ ወጪ: ${formatMoney(b.estimated_cost)}</div>
          </div>`).join('')
      : '';

    box.innerHTML = `
      <div class="stats-grid" style="margin:10px 0;">
        <div class="stat-box highlight"><div class="stat-label">ጠቅላላ የግብዓት ወጪ</div><div class="stat-value">${formatMoney(d.summary.total_ingredient_cost)}</div></div>
        <div class="stat-box"><div class="stat-label">የተጠቀሙ ግብዓቶች ዓይነት</div><div class="stat-value">${d.summary.unique_ingredients}</div></div>
      </div>
      <div style="font-weight:800; margin:10px 0 6px;">📊 የእያንዳንዱ ግብዓት ጠቅላላ አጠቃቀም</div>
      ${totalsHtml}
      ${breakHtml ? `<div style="font-weight:800; margin:14px 0 6px;">🍲 በየምግቡ የተጠቀመው ግብዓት ዝርዝር</div>${breakHtml}` : ''}
    `;
  } catch (e) {
    box.innerHTML = '<p style="color:var(--danger);">ስህተት ተፈጥሯል</p>';
  }
}

function exportIngredientUsageCsv() {
  if (!_lastIngUsageData) { alert('መጀመሪያ ሪፖርቱን ያውጡ'); return; }
  const esc = (v) => '"' + String(v ?? '').replace(/"/g, '""') + '"';
  const head = ['ምግብ', 'የተሸጠ ብዛት', 'ግብዓት', 'የተጠቀመ መጠን', 'መለኪያ', 'የተገመተ ወጪ (ETB)'];
  const lines = (_lastIngUsageData.dish_breakdown || []).map((b) => [
    b.dish_name_am, b.servings_sold, b.ingredient_name_am, b.ingredient_used, b.unit, b.estimated_cost
  ]);
  const csv = '\uFEFF' + [head, ...lines].map((l) => l.map(esc).join(',')).join('\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  a.download = `teklu-ingredient-usage-${_lastIngUsageData.period.start_date}_${_lastIngUsageData.period.end_date}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
}


// =========================================================================
// ግብዓት ማዘጋጀት / መጋገር (Ingredient Production: ጤፍ -> እንጀራ፤ የሚሸጡ ምግቦች አይዘጋጁም)
// =========================================================================
function openProduceModal() {
  const sel = document.getElementById('prod-batch-product');
  const qtyEl = document.getElementById('prod-batch-qty');
  const notesEl = document.getElementById('prod-batch-notes');
  const prevEl = document.getElementById('prod-batch-preview');
  if (!sel) return;

  // ሬሲፒ ያለው ማንኛውም ምርት (ለምሳሌ እንጀራ ← ጤፍ) መጋገር/መዘጋጀት ይችላል
  const foodsWithRecipes = (globalFoodRecipes || []).filter((f) =>
    Array.isArray(f.ingredients) && f.ingredients.length > 0);
  if (foodsWithRecipes.length === 0) {
    alert('መጀመሪያ በማገናኛ ገጽ ምርት ከግብዓት ጋር ያገናኙ (ለምሳሌ እንጀራ ← ጤፍ)።');
    return;
  }

  sel.innerHTML = foodsWithRecipes.map((f) =>
    `<option value="${f.id}">${escapeHtml(f.name_am)} (${escapeHtml(f.unit || 'ቁጥር')} · ከፍተኛው የሚዘጋጅ: ${f.max_servings ?? 0})</option>`
  ).join('');
  if (qtyEl) qtyEl.value = '';
  if (notesEl) notesEl.value = '';
  if (prevEl) { prevEl.style.display = 'none'; prevEl.innerHTML = ''; }
  openModal('modal-produce-batch');
}

function updateProducePreview() {
  const sel = document.getElementById('prod-batch-product');
  const qty = parseFloat(document.getElementById('prod-batch-qty')?.value || '0');
  const prevEl = document.getElementById('prod-batch-preview');
  if (!sel || !prevEl) return;

  const fid = parseInt(sel.value || '0', 10);
  const food = (globalFoodRecipes || []).find((f) => parseInt(f.id, 10) === fid);
  if (!food || !qty || qty <= 0) {
    prevEl.style.display = 'none';
    return;
  }

  let hasShortage = false;
  const lines = (food.ingredients || []).map((ing) => {
    const needed = Math.round((parseFloat(ing.quantity_needed || 0) * qty) * 1000) / 1000;
    const avail = parseFloat(ing.current_stock || 0);
    const ok = avail + 0.0001 >= needed;
    if (!ok) hasShortage = true;
    return `<div style="display:flex; justify-content:space-between; padding:3px 0; color:${ok ? 'var(--text-main)' : '#b91c1c'};">
      <span>− ${escapeHtml(ing.ingredient_name_am)}</span>
      <strong>${needed} ${escapeHtml(ing.ingredient_unit || '')} <small style="font-weight:400;">(ያለው: ${avail})</small></strong>
    </div>`;
  }).join('');

  prevEl.style.display = 'block';
  prevEl.innerHTML = `
    <div style="font-weight:800; color:var(--primary); margin-bottom:4px;">+ ${qty} ${escapeHtml(food.unit || '')} ${escapeHtml(food.name_am)} ወደ ክምችት ይጨመራል</div>
    <div style="font-size:0.78rem; color:var(--text-muted); margin-bottom:4px;">የሚቀነሱ ጥሬ እቃዎች፦</div>
    ${lines}
    ${hasShortage ? '<div style="margin-top:6px; color:#b91c1c; font-weight:700;">⚠️ በቂ ጥሬ እቃ የለም!</div>' : ''}
  `;
}

async function handleProduceBatch(e) {
  e.preventDefault();
  if (!API.isOnline) {
    alert('ግብዓት ማዘጋጀት ኢንተርኔት ሲኖር ብቻ ይሰራል');
    return;
  }
  const product_id = parseInt(document.getElementById('prod-batch-product')?.value || '0', 10);
  const quantity_produced = parseFloat(document.getElementById('prod-batch-qty')?.value || '0');
  const notes = (document.getElementById('prod-batch-notes')?.value || '').trim();
  if (!product_id || !quantity_produced || quantity_produced <= 0) {
    alert('እባክዎ ትክክለኛ ምርት እና መጠን ያስገቡ');
    return;
  }

  const btn = document.getElementById('btn-submit-produce');
  if (btn) { btn.disabled = true; btn.textContent = 'በመመዝገብ ላይ...'; }
  try {
    const res = await API.request('recipes.php?action=produce', {
      method: 'POST',
      body: JSON.stringify({ product_id, quantity_produced, notes })
    });
    if (res && res.success) {
      closeModal('modal-produce-batch');
      alert(res.message || 'ምርቱ ተመዝግቦ ጥሬ እቃው ተቀንሷል!');
      await loadInitialData();
    } else {
      alert((res && res.error) || 'ግብዓት ማዘጋጀት አልተሳካም');
    }
  } catch (err) {
    alert('ስህተት ተፈጥሯል፤ እንደገና ይሞክሩ');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '✓ አዘጋጅ እና ጥሬ እቃውን ቀንስ'; }
  }
}


// =========================================================================
// የተከፋፈለ ክፍያ (Split Payment): ብዙ ካርድ + (አማራጭ) ጥሬ ገንዘብ — ኢንተርኔት ሲኖር ብቻ
// =========================================================================
let splitState = { total: 0, parts: [], cash: 0 };
window.splitPayActive = false;

function openSplitPay(grandTotal) {
  if (!API.isOnline) {
    showPosStatus('የተከፋፈለ ክፍያ ኢንተርኔት ሲኖር ብቻ ይሰራል', true);
    return;
  }
  if (!(grandTotal > 0)) {
    showPosStatus('የሚከፈል መጠን የለም', true);
    return;
  }
  splitState = { total: Math.round(grandTotal * 100) / 100, parts: [], cash: 0, uuid: 'sal-' + bin2hex(8) };
  window.splitPayActive = true;
  renderSplitPay();
  openModal('modal-split-pay');
}

function closeSplitPay() {
  window.splitPayActive = false;
  splitState.parts.forEach((p) => { p.pin = ''; });
  closeModal('modal-split-pay');
}

function splitAddCard(card) {
  if (!card) return;
  if (card.status !== 'active') {
    showToast('ይህ ካርድ ታግዷል ወይም አይሰራም', true);
    return;
  }
  if (splitState.parts.some((p) => Number(p.card.id) === Number(card.id))) {
    showToast('ይህ ካርድ አስቀድሞ ተመርጧል', true);
    return;
  }
  splitState.parts.push({ card, pin: '', amount: 0 });
  splitEqual(); // አዲስ ካርድ ሲጨመር እኩል ያከፋፍላል (መጠኑን በኋላ ማስተካከል ይቻላል)
}

function splitRemaining() {
  const cardSum = splitState.parts.reduce((s, p) => s + (Number(p.amount) || 0), 0);
  return Math.round((splitState.total - cardSum - (Number(splitState.cash) || 0)) * 100) / 100;
}

// ከጥሬ ገንዘቡ የቀረውን ለካርዶች እኩል ማከፋፈል (የመጨረሻው ሳንቲም ለመጀመሪያው ካርድ)
function splitEqual() {
  const n = splitState.parts.length;
  if (n === 0) { renderSplitPay(); return; }
  const base = Math.max(0, splitState.total - (Number(splitState.cash) || 0));
  const each = Math.floor((base / n) * 100) / 100;
  splitState.parts.forEach((p) => { p.amount = each; });
  const diff = Math.round((base - each * n) * 100) / 100;
  splitState.parts[0].amount = Math.round((each + diff) * 100) / 100;
  renderSplitPay();
}

function splitSetPercent(i, pct) {
  const v = Math.max(0, Math.min(100, parseFloat(pct) || 0));
  splitState.parts[i].amount = Math.round(splitState.total * v) / 100;
  renderSplitPay();
}

function splitSetAmount(i, val) {
  splitState.parts[i].amount = Math.max(0, Math.round((parseFloat(val) || 0) * 100) / 100);
  renderSplitPay();
}

function splitSetCash(val) {
  splitState.cash = Math.max(0, Math.round((parseFloat(val) || 0) * 100) / 100);
  renderSplitPay();
}

function splitSetPin(i, val) {
  splitState.parts[i].pin = val;
  updateSplitConfirmState();
}

function splitRemoveCard(i) {
  splitState.parts.splice(i, 1);
  renderSplitPay();
}

function splitValidation() {
  const rem = splitRemaining();
  if (splitState.parts.length === 0 && !(splitState.cash > 0)) return 'ካርድ ወይም ጥሬ ገንዘብ ይጨምሩ';
  if (Math.abs(rem) > 0.005) return rem > 0 ? `ገና ${rem.toFixed(2)} ETB አልተከፈለም` : `${(-rem).toFixed(2)} ETB ከመጠን በላይ ነው`;
  for (const p of splitState.parts) {
    if (!(p.amount > 0)) return 'የእያንዳንዱ ካርድ መጠን ከ0 በላይ መሆን አለበት';
    if (p.amount > Number(p.card.wallet_balance || 0) + 0.0001) return `ካርድ ${p.card.card_number}: በቂ ቀሪ ሂሳብ የለም (ያለው ${Number(p.card.wallet_balance || 0).toFixed(2)})`;
    if (!String(p.pin || '').trim()) return `ካርድ ${p.card.card_number}: PIN ያስገቡ`;
  }
  return '';
}

function updateSplitConfirmState() {
  const msg = splitValidation();
  const btn = document.getElementById('btn-split-confirm');
  const note = document.getElementById('split-pay-note');
  if (btn) btn.disabled = !!msg;
  if (note) note.textContent = msg;
}

function renderSplitPay() {
  const body = document.getElementById('split-pay-body');
  if (!body) return;
  const rows = splitState.parts.map((p, i) => `
    <div style="border:1px solid var(--border-color); border-radius:10px; padding:8px; margin-bottom:8px;">
      <div style="display:flex; justify-content:space-between; align-items:center; font-size:0.85rem;">
        <div><strong>${escapeHtml(p.card.customer_name || '')}</strong> · ${escapeHtml(p.card.card_number || '')}<br>
          <span style="color:var(--text-muted);">ቀሪ ሂሳብ: ${Number(p.card.wallet_balance || 0).toFixed(2)} ETB</span></div>
        <button type="button" class="btn btn-secondary btn-sm" style="color:var(--danger);" onclick="splitRemoveCard(${i})">አስወግድ</button>
      </div>
      <div style="display:grid; grid-template-columns:1.2fr 0.8fr 1fr; gap:6px; margin-top:6px;">
        <div><label class="form-label" style="font-size:0.7rem;">መጠን (ETB)</label>
          <input type="number" class="form-control" step="0.01" min="0" value="${p.amount}" onchange="splitSetAmount(${i}, this.value)"></div>
        <div><label class="form-label" style="font-size:0.7rem;">%</label>
          <input type="number" class="form-control" step="1" min="0" max="100" value="${splitState.total > 0 ? Math.round((p.amount / splitState.total) * 10000) / 100 : 0}" onchange="splitSetPercent(${i}, this.value)"></div>
        <div><label class="form-label" style="font-size:0.7rem;">PIN</label>
          <input type="password" class="form-control" inputmode="numeric" maxlength="8" autocomplete="off" value="${escapeHtml(p.pin || '')}" oninput="splitSetPin(${i}, this.value)"></div>
      </div>
    </div>`).join('');
  const rem = splitRemaining();
  body.innerHTML = `
    <div style="background:#ecfdf5; border:1px solid #a7f3d0; border-radius:10px; padding:10px; margin-bottom:10px; display:flex; justify-content:space-between; font-weight:800;">
      <span>ጠቅላላ የሚከፈል</span><span>${formatMoney(splitState.total)}</span>
    </div>
    ${rows || '<p style="color:var(--text-muted); font-size:0.85rem;">ገና ካርድ አልተጨመረም — "ካርድ ጨምር" ይጫኑ</p>'}
    <div style="display:flex; gap:6px; flex-wrap:wrap; margin-bottom:10px;">
      <button type="button" class="btn btn-primary btn-sm" onclick="openPosQrScanner()">+ ካርድ ጨምር (ስካን)</button>
      <button type="button" class="btn btn-secondary btn-sm" onclick="splitEqual()">እኩል ከፋፍል</button>
    </div>
    <div class="form-group">
      <label class="form-label">በጥሬ ገንዘብ የሚከፈል (አማራጭ)</label>
      <input type="number" class="form-control" step="0.01" min="0" value="${splitState.cash || 0}" onchange="splitSetCash(this.value)">
    </div>
    <div style="display:flex; justify-content:space-between; font-weight:800; margin-bottom:6px; color:${Math.abs(rem) <= 0.005 ? '#059669' : '#b91c1c'};">
      <span>ቀሪ (ያልተከፈለ)</span><span>${rem.toFixed(2)} ETB</span>
    </div>
    <div id="split-pay-note" style="font-size:0.8rem; color:#b91c1c; min-height:18px; margin-bottom:8px;"></div>
    <div id="split-pay-error" style="display:none; background:#fef2f2; color:#991b1b; border:1px solid #fecaca; padding:8px 10px; border-radius:8px; font-size:0.82rem; font-weight:700; margin-bottom:10px;"></div>
    <button type="button" id="btn-split-confirm" class="btn btn-primary" style="width:100%;" onclick="confirmSplitPay()">ክፍያውን ፈጽም</button>`;
  updateSplitConfirmState();
}

async function confirmSplitPay() {
  if (_activeSubmitLocks.has('sale')) return;
  const msg = splitValidation();
  if (msg) { showToast(msg, true); return; }
  if (!API.isOnline) { showToast('ኢንተርኔት ያስፈልጋል', true); return; }
  _activeSubmitLocks.add('sale');
  const btn = document.getElementById('btn-split-confirm');
  const errBox = document.getElementById('split-pay-error');
  if (btn) { btn.disabled = true; btn.textContent = 'በማረጋገጥ ላይ...'; }
  if (errBox) errBox.style.display = 'none';

  const subtotal = globalCart.reduce((sum, it) => sum + (it.quantity * it.product.selling_price), 0);
  const discount = Math.max(0, parseFloat(document.getElementById('cart-discount').value) || 0);
  const grandTotal = Math.max(0, subtotal - discount);
  const items = globalCart.map((it) => ({
    product_id: it.product.id,
    quantity: it.quantity,
    unit_price: it.product.selling_price,
    total_price: Math.round(it.quantity * it.product.selling_price * 100) / 100,
    unit_cost: 0
  }));
  const cashAcc = globalAccounts.find((a) => a.code === 'cash') || { id: 1 };
  const payload = {
    uuid: splitState.uuid, // በአንድ ክፍያ ክፍለ-ጊዜ አንድ ነው — ኔትወርክ ቢቋረጥና ቢደገም ድርብ አይቀንስም
    sale_date: localNow(),
    customer_id: null,
    items,
    discount,
    subtotal,
    grand_total: grandTotal,
    payment_status: 'paid',
    payments: splitState.cash > 0 ? [{ account_id: cashAcc.id, amount: splitState.cash }] : [],
    card_payments: splitState.parts.map((p) => ({ card_id: p.card.id, card_pin: String(p.pin).trim(), amount: p.amount })),
    payment_method: 'split'
  };

  try {
    const res = await API.request('sales.php?action=create', { method: 'POST', body: JSON.stringify(payload) });
    if (res && res.success) {
      closeSplitPay();
      showReceipt(res.data, globalCart);
      clearCart();
      showPosStatus('የተከፋፈለው ክፍያ በተሳካ ሁኔታ ተፈጽሟል!', false);
      if (typeof syncPrepaidCardsCache === 'function') syncPrepaidCardsCache();
      loadInitialData();
      loadDashboard('today');
    } else {
      const text = (res && res.error) ? res.error : 'ክፍያው አልተሳካም';
      if (errBox) { errBox.textContent = text; errBox.style.display = 'block'; }
      splitState.parts.forEach((p) => { p.pin = ''; });
      // PIN ባዶ ሆኖ ቅጹ እንደገና ይሳላል (ሌላው ሁሉ ይቆያል)
      const keep = text;
      renderSplitPay();
      const eb = document.getElementById('split-pay-error');
      if (eb) { eb.textContent = keep; eb.style.display = 'block'; }
    }
  } catch (err) {
    if (errBox) { errBox.textContent = 'ስህተት: ' + err.message; errBox.style.display = 'block'; }
  } finally {
    _activeSubmitLocks.delete('sale');
    const b2 = document.getElementById('btn-split-confirm');
    if (b2) { b2.textContent = 'ክፍያውን ፈጽም'; updateSplitConfirmState(); }
  }
}
