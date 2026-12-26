function localNow() {
  const n = new Date();
  const p = (v) => String(v).padStart(2, '0');
  return n.getFullYear() + '-' + p(n.getMonth() + 1) + '-' + p(n.getDate()) + ' ' + p(n.getHours()) + ':' + p(n.getMinutes()) + ':' + p(n.getSeconds());
}

/**
 * ተክሉ ፉድ እና ቢዝነስ ማኔጅመንት (Teklu Food & Business Management)
 * የአካባቢ ዳታቤዝ እና የኦፍላይን ማከማቻ ሞተር (IndexedDB Manager - Offline-First)
 * ኦንላይንም ሆነ ኦፍላይን ሁልጊዜ አንድ ዓይነት እይታ (Same View Always) እንዲኖር ዋስትና ይሰጣል
 */

const DB = {
  dbName: 'TekluBusinessDB',
  dbVersion: 5,
  instance: null,
  _initPromise: null,

  async init() {
    if (this.instance) return this.instance;
    // Single-flight: loadInitialData() used to open the DB 6 times at once
    // (one per lazy getLocal* call), racing and leaving stale connections
    // that later threw "The database connection is closing" on transaction().
    if (this._initPromise) return this._initPromise;

    this._initPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(this.dbName, this.dbVersion);

      request.onupgradeneeded = (event) => {
        const db = event.target.result;

        // 1. ምርቶች እና ጥሬ ዕቃዎች
        if (!db.objectStoreNames.contains('products')) {
          db.createObjectStore('products', { keyPath: 'id' });
        }

        // 2. የምርት ምድቦች
        if (!db.objectStoreNames.contains('categories')) {
          db.createObjectStore('categories', { keyPath: 'id' });
        }

        // 3. የምግብ ሬሲፒዎች እና ግብዓቶቻቸው
        if (!db.objectStoreNames.contains('recipes')) {
          db.createObjectStore('recipes', { keyPath: 'id' });
        }

        // 4. ደንበኞች እና አቅራቢዎች (Contacts)
        if (!db.objectStoreNames.contains('contacts')) {
          const contactStore = db.createObjectStore('contacts', { keyPath: 'id' });
          contactStore.createIndex('type', 'type', { unique: false });
        }

        // 5. የፋይናንስ ሂሳቦች (ካሽ፣ ባንክ፣ ቴሌብር)
        if (!db.objectStoreNames.contains('financial_accounts')) {
          db.createObjectStore('financial_accounts', { keyPath: 'id' });
        }

        // 6. የእቃ መረከቢያ ታሪክ (Purchases)
        if (!db.objectStoreNames.contains('purchases')) {
          db.createObjectStore('purchases', { keyPath: 'id' });
        }

        // 7. የሽያጭ ታሪክ (Sales)
        if (!db.objectStoreNames.contains('sales')) {
          db.createObjectStore('sales', { keyPath: 'id' });
        }

        // 8. የገንዘብ መውጣት ታሪክ (Withdrawals)
        if (!db.objectStoreNames.contains('withdrawals')) {
          db.createObjectStore('withdrawals', { keyPath: 'id' });
        }

        // 9. የስራ ማስኬጃ ወጪዎች ታሪክ (Expenses)
        if (!db.objectStoreNames.contains('expenses')) {
          db.createObjectStore('expenses', { keyPath: 'id' });
        }

        // 10. የዳሽቦርድ ስታቲስቲክስ መሸጎጫ (Dashboard Summary)
        if (!db.objectStoreNames.contains('dashboard_summary')) {
          db.createObjectStore('dashboard_summary', { keyPath: 'filter' });
        }

        // 11. ከመስመር ውጭ የማመሳሰያ ወረፋ (Offline Sync Queue)
        if (!db.objectStoreNames.contains('sync_queue')) {
          const syncStore = db.createObjectStore('sync_queue', { keyPath: 'uuid' });
          syncStore.createIndex('status', 'status', { unique: false });
          syncStore.createIndex('created_at', 'created_at', { unique: false });
        }

        // 12. የተጠቃሚ ምስክር ወረቀት (Auth Cache)
        if (!db.objectStoreNames.contains('auth_cache')) {
          db.createObjectStore('auth_cache', { keyPath: 'key' });
        }

        // 13. የስራ ማስኬጃ ወጪ ምድቦች (Expense Categories — type='expense')
        // ከ 'categories' (የምርት ምድቦች) ተለይቶ — በአንድ store ቢቀመጡ
        // የወጪ ምድቦች በአዲስ ምርት ፎርም ውስጥ ይታያሉ።
        if (!db.objectStoreNames.contains('expense_categories')) {
          db.createObjectStore('expense_categories', { keyPath: 'id' });
        }

        // 14. የቅድመ-ክፍያ የደንበኛ ካርዶች (Prepaid Customer Cards - Single Device Offline Cache)
        // v5: raw qr_token ከመሣሪያ ተወግዷል — qr_token_hash (SHA-256) ብቻ።
        // መሸጎጫው disposable ነው፤ የድሮ store (raw token ያለው) ይሰረዛል።
        if (db.objectStoreNames.contains('prepaid_cards')) {
          db.deleteObjectStore('prepaid_cards');
        }
        const cardStore = db.createObjectStore('prepaid_cards', { keyPath: 'id' });
        cardStore.createIndex('qr_token_hash', 'qr_token_hash', { unique: true });
        cardStore.createIndex('card_number', 'card_number', { unique: true });
      };

      request.onsuccess = (event) => {
        this.instance = event.target.result;
        // If another tab upgrades the DB, the browser closes this
        // connection: drop it so the next call re-opens a fresh one
        // instead of throwing "The database connection is closing".
        this.instance.onversionchange = () => { this.instance.close(); this.instance = null; };
        this.instance.onclose = () => { this.instance = null; };
        resolve(this.instance);
      };

      request.onerror = (event) => {
        this._initPromise = null;
        reject(event.target.error);
      };

      request.onblocked = () => {
        console.warn('IndexedDB open blocked by another tab');
      };
    });
    return this._initPromise;
  },

  // =========================================================================
  // ረዳት ተግባራት - ሁለንተናዊ CRUD ለ IndexedDB
  // =========================================================================
  async _getAll(storeName) {
    if (!this.instance) await this.init();
    return new Promise((resolve, reject) => {
      const tx = this.instance.transaction(storeName, 'readonly');
      const store = tx.objectStore(storeName);
      const req = store.getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
  },

  async _putAll(storeName, items) {
    if (!this.instance) await this.init();
    if (!Array.isArray(items) || items.length === 0) return;
    return new Promise((resolve, reject) => {
      const tx = this.instance.transaction(storeName, 'readwrite');
      const store = tx.objectStore(storeName);
      for (const item of items) {
        store.put(item);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  },

  async _putOne(storeName, item) {
    if (!this.instance) await this.init();
    return new Promise((resolve, reject) => {
      const tx = this.instance.transaction(storeName, 'readwrite');
      const store = tx.objectStore(storeName);
      const req = store.put(item);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  },

  async _getOne(storeName, key) {
    if (!this.instance) await this.init();
    return new Promise((resolve) => {
      const tx = this.instance.transaction(storeName, 'readonly');
      const store = tx.objectStore(storeName);
      const req = store.get(key);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
    });
  },

  async _deleteOne(storeName, key) {
    if (!this.instance) await this.init();
    return new Promise((resolve, reject) => {
      const tx = this.instance.transaction(storeName, 'readwrite');
      const store = tx.objectStore(storeName);
      const req = store.delete(key);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  },

  // =========================================================================
  // 1. ምርቶች እና ምድቦች (Products & Categories)
  // =========================================================================
  async cacheProducts(products) {
    return this._putAll('products', products);
  },

  async getLocalProducts() {
    return this._getAll('products');
  },

  async cacheCategories(categories) {
    return this._putAll('categories', categories);
  },

  async getLocalCategories() {
    return this._getAll('categories');
  },

  // =========================================================================
  // 3. ደንበኞች እና አቅራቢዎች (Contacts)
  // =========================================================================
  async cacheContacts(contacts) {
    return this._putAll('contacts', contacts);
  },

  async getLocalContacts(type = null) {
    const all = await this._getAll('contacts');
    if (!type) return all;
    return all.filter((c) => c.type === type);
  },

  // =========================================================================
  // 4. የፋይናንስ ሂሳቦች (Financial Accounts)
  // =========================================================================
  async cacheAccounts(accounts) {
    return this._putAll('financial_accounts', accounts);
  },

  async getLocalAccounts() {
    return this._getAll('financial_accounts');
  },

  // =========================================================================
  // 5. እቃ መረከቢያ (Purchases / Receiving)
  // =========================================================================
  async cachePurchases(purchases) {
    return this._putAll('purchases', purchases);
  },

  async getLocalPurchases() {
    const list = await this._getAll('purchases');
    // በቅርብ ጊዜ ቅደም ተከተል
    return list.sort((a, b) => new Date(b.created_at || b.purchase_date) - new Date(a.created_at || a.purchase_date));
  },

  // =========================================================================
  // 6. ሽያጭ (Sales)
  // =========================================================================
  async cacheSales(sales) {
    return this._putAll('sales', sales);
  },

  async getLocalSales() {
    const list = await this._getAll('sales');
    return list.sort((a, b) => new Date(b.created_at || b.sale_date) - new Date(a.created_at || a.sale_date));
  },

  // =========================================================================
  // 7. ገንዘብ መውጣት (Withdrawals)
  // =========================================================================
  async cacheWithdrawals(withdrawals) {
    return this._putAll('withdrawals', withdrawals);
  },

  async getLocalWithdrawals() {
    const list = await this._getAll('withdrawals');
    return list.sort((a, b) => new Date(b.created_at || b.withdrawal_date) - new Date(a.created_at || a.withdrawal_date));
  },

  // =========================================================================
  // 8. የስራ ማስኬጃ ወጪዎች (Expenses)
  // =========================================================================
  // የወጪ ምድቦች (type='expense') ከ expenses.php list ምላሽ ብቻ ናቸው —
  // ከመስመር ውጭ የወጪ ፎርሙ dropdown ባዶ እንዳይሆን እዚህ ይቀመጣሉ።
  async cacheExpenseCategories(categories) {
    return this._putAll('expense_categories', categories);
  },

  async getLocalExpenseCategories() {
    return this._getAll('expense_categories');
  },

  async cacheExpenses(expenses) {
    return this._putAll('expenses', expenses);
  },

  async getLocalExpenses() {
    const list = await this._getAll('expenses');
    return list.sort((a, b) => new Date(b.created_at || b.expense_date) - new Date(a.created_at || a.expense_date));
  },

  // =========================================================================
  // 9. የዳሽቦርድ ስታቲስቲክስ (Dashboard Summary)
  // =========================================================================
  async cacheDashboard(filter, data) {
    return this._putOne('dashboard_summary', { filter, data, updated_at: Date.now() });
  },

  async getLocalDashboard(filter = 'today') {
    const row = await this._getOne('dashboard_summary', filter);
    return row ? row.data : null;
  },

  // =========================================================================
  // 10. ከመስመር ውጭ የማመሳሰያ ወረፋ (Sync Queue)
  // =========================================================================
  async enqueueTransaction(type, payload) {
    if (!this.instance) await this.init();
    const uuid = payload.uuid || ('offline-' + type + '-' + Date.now() + '-' + Math.random().toString(36).substring(2, 9));
    payload.uuid = uuid;

    const item = {
      uuid: uuid,
      type: type,
      payload: payload,
      status: 'pending',
      created_at: new Date().toISOString()
    };

    return new Promise((resolve, reject) => {
      const tx = this.instance.transaction('sync_queue', 'readwrite');
      const store = tx.objectStore('sync_queue');
      const req = store.put(item);
      req.onsuccess = () => resolve(item);
      req.onerror = () => reject(req.error);
    });
  },

  async getPendingTransactions() {
    if (!this.instance) await this.init();
    return new Promise((resolve, reject) => {
      const tx = this.instance.transaction('sync_queue', 'readonly');
      const store = tx.objectStore('sync_queue');
      const req = store.getAll();
      req.onsuccess = () => {
        const all = req.result || [];
        resolve(all.filter((it) => it.status === 'pending'));
      };
      req.onerror = () => reject(req.error);
    });
  },

  async deletePendingTransaction(uuid) {
    if (!this.instance) await this.open();
    return new Promise((resolve, reject) => {
      const tx = this.instance.transaction('sync_queue', 'readwrite');
      const store = tx.objectStore('sync_queue');
      store.delete(uuid);
      tx.oncomplete = () => resolve(true);
      tx.onerror = (e) => reject(e.target.error);
    });
  },

  async markTransactionsSynced(syncedUuids) {
    if (!this.instance || !syncedUuids || syncedUuids.length === 0) return;
    return new Promise((resolve, reject) => {
      const tx = this.instance.transaction('sync_queue', 'readwrite');
      const store = tx.objectStore('sync_queue');
      for (const uuid of syncedUuids) {
        store.delete(uuid);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  },

  async getPendingCount() {
    const pending = await this.getPendingTransactions();
    return pending.length;
  },

  // =========================================================================
  // 11. የተጠቃሚ ምስክር ወረቀት (Auth Cache)
  // =========================================================================
  async cacheAuth(token, user) {
    if (!this.instance) await this.init();
    return this._putOne('auth_cache', { key: 'current_auth', token, user, saved_at: Date.now() });
  },

  async getCachedAuth() {
    return this._getOne('auth_cache', 'current_auth');
  },

  // Logout must remove the cached session too: the boot code restores a
  // cached session when no localStorage token exists, so clearing only
  // localStorage left the user signed in again after the reload.
  async clearCachedAuth() {
    return this._deleteOne('auth_cache', 'current_auth');
  },

  // =========================================================================
  // 11b. ከመስመር ውጭ መግቢያ ማረጋገጫ (Offline Login Verifier)
  // =========================================================================
  // ሰርቨር ከሌለ (ኦፍላይን) የይለፍ ቃል ማረጋገጥ አይቻልም — ስለዚህ በተሳካ
  // ኦንላይን መግቢያ በኋላ የይለፍ ቃሉን SHA-256 ማረጋገጫ (verifier) ብቻ
  // እንቀምጣለን፤ የተጠቃሚ ስም እንደ salt ይጠቀማል። የይለፍ ቃሉ ራሱ
  // በጭራሽ አይቀመጥም። የተጠቃሚው role እና ሙሉ ስምም ከ verifier ጋር
  // ይቀመጣሉ፣ ከመስመር ውጭ ሲገቡ የ UI የፈቃድ ገደቦች በተመሳሳይ
  // እንዲሰሩ። የተቀመጠው verifier ከመግቢያ ሲወጡ አይሰረዝም — መሣሪያው
  // አንድ ጊዜ ኦንላይን ከገባ በኋላ ከመስመር ውጭም መግባት እንዲቻል ነው፤
  // ያለ ትክክለኛ የይለፍ ቃል ማንኛውም መግቢያ አይቻልም። የይለፍ ቃል
  // ሲቀየር አዲስ ኦንላይን መግቢያ verifier-ውን ያድሳል።
  async cacheOfflineCredentials(username, verifier, user) {
    if (!this.instance) await this.init();
    return this._putOne('auth_cache', {
      key: 'offline_creds_' + String(username).toLowerCase(),
      username: String(username).toLowerCase(),
      verifier,
      user_id: user.id,
      role: user.role,
      full_name: user.full_name,
      saved_at: Date.now()
    });
  },

  async getOfflineCredentials(username) {
    return this._getOne('auth_cache', 'offline_creds_' + String(username || '').toLowerCase());
  },

  async clearOfflineCredentials(username) {
    return this._deleteOne('auth_cache', 'offline_creds_' + String(username || '').toLowerCase());
  },

  // =========================================================================
  // 12. ከመስመር ውጭ በቅጽበት እይታን ማደሻ (Optimistic Offline Local Updates)
  // =========================================================================

  /**
   * ከመስመር ውጭ የተከናወነን ሽያጭ በአካባቢው ዳታቤዝ ላይ ወዲያውኑ ማስተካከል
   */
  async applyOfflineSale(salePayload, recipeList) {
    if (!this.instance) await this.init();

    // 1. ምርቶችን እና ጥሬ ዕቃዎችን ከክምችት መቀነስ
    for (const item of salePayload.items) {
      const pId = parseInt(item.product_id);
      const qty = parseFloat(item.quantity);

      // ሬሲፒ አለው ወይ?
      const recipe = (recipeList || []).find((r) => parseInt(r.product_id) === pId || parseInt(r.id) === pId);
      if (recipe && recipe.ingredients && recipe.ingredients.length > 0) {
        // የሬሲፒ ግብዓቶችን መቀነስ
        for (const ing of recipe.ingredients) {
          // recipes.php returns ingredient_product_id / quantity_needed
          // (older payloads used product_id / quantity) — accept both.
          // The old field names made parseInt(undefined) = NaN, and
          // store.get(NaN) threw DataError before anything was saved
          // or queued, so the whole offline sale was lost.
          const ingProdId = parseInt(ing.ingredient_product_id ?? ing.product_id);
          const reqQty = parseFloat(ing.quantity_needed ?? ing.quantity) * qty;
          if (Number.isFinite(ingProdId) && Number.isFinite(reqQty)) {
            await this._adjustProductStock(ingProdId, -reqQty);
          }
        }
      } else {
        // ተራ ምርት
        await this._adjustProductStock(pId, -qty);
      }
    }

    // 2. የተከፈለውን ወደ ፋይናንስ አካውንቶች መደመር (ድብልቅ ክፍያም ጭምር)
    const paid = parseFloat(salePayload.paid_amount || 0);
    if (Array.isArray(salePayload.payments) && salePayload.payments.length > 0) {
      for (const pay of salePayload.payments) {
        const payAmt = parseFloat(pay.amount || 0);
        if (payAmt > 0 && pay.account_id) {
          await this._adjustAccountBalance(parseInt(pay.account_id), payAmt);
        }
      }
    } else if (paid > 0 && salePayload.account_id) {
      await this._adjustAccountBalance(parseInt(salePayload.account_id), paid);
    }

    const unpaid = parseFloat(salePayload.grand_total) - paid;

    // 4. ሽያጩን በአካባቢው የሽያጭ ታሪክ መዝገብ ማስቀመጥ
    const offlineSaleRecord = {
      id: 'local-' + Date.now(),
      receipt_number: 'REC-OFF-' + Math.floor(1000 + Math.random() * 9000),
      sale_date: localNow(),
      grand_total: parseFloat(salePayload.grand_total),
      paid_amount: paid,
      total_paid: paid, // showReceipt() reads total_paid for the receipt
      unpaid_balance: unpaid,
      payment_method: salePayload.payment_method || 'cash',
      payment_status: 'paid',
      customer_name: salePayload.customer_name || 'ተራ ደንበኛ',
      items: salePayload.items,
      is_offline: true,
      created_at: new Date().toISOString()
    };
    await this._putOne('sales', offlineSaleRecord);

    // 5. ዳሽቦርድ ላይ የቀኑን ሽያጭ መደመር
    await this._adjustDashboardMetrics({
      sales: parseFloat(salePayload.grand_total),
      liquid: paid
    });

    // 6. ግብይቱን ወደ ወረፋ ማስገባት
    await this.enqueueTransaction('sale', salePayload);

    return offlineSaleRecord;
  },

  /**
   * ከመስመር ውጭ የተከናወነን እቃ መረከቢያ በአካባቢው ዳታቤዝ ላይ ወዲያውኑ ማስተካከል
   */
  async applyOfflineReceiving(receivingPayload) {
    if (!this.instance) await this.init();

    // 1. የተረከቧቸውን ምርቶች ክምችት መደመር
    for (const item of receivingPayload.items) {
      const pId = parseInt(item.product_id);
      const qty = parseFloat(item.quantity);
      await this._adjustProductStock(pId, qty);
    }

    // 2. የተከፈለውን ከፋይናንስ አካውንት መቀነስ
    const paid = parseFloat(receivingPayload.paid_amount || 0);
    if (paid > 0 && (receivingPayload.account_id || receivingPayload.payment_account_id)) {
      await this._adjustAccountBalance(parseInt(receivingPayload.account_id || receivingPayload.payment_account_id), -paid);
    }

    // 3. ያልተከፈለውን ዕዳ በአቅራቢው ላይ መደመር
    const unpaid = parseFloat(receivingPayload.grand_total) - paid;
    if (unpaid > 0 && receivingPayload.supplier_id) {
      await this._adjustContactBalance(parseInt(receivingPayload.supplier_id), unpaid);
    }

    // 4. በርክክብ ታሪክ ውስጥ መመዝገብ
    const offlineRecRecord = {
      id: 'local-rec-' + Date.now(),
      supplier_name: receivingPayload.supplier_name || 'አቅራቢ',
      supplier_id: receivingPayload.supplier_id,
      purchase_date: localNow(),
      grand_total: parseFloat(receivingPayload.grand_total),
      paid_amount: paid,
      unpaid_balance: unpaid,
      payment_status: unpaid <= 0 ? 'paid' : (paid > 0 ? 'partial' : 'credit'),
      items: receivingPayload.items,
      is_offline: true,
      created_at: new Date().toISOString()
    };
    await this._putOne('purchases', offlineRecRecord);

    // 5. ዳሽቦርድ ላይ የቀኑን ግዢ እና የአቅራቢ ዕዳ ማዘመን
    await this._adjustDashboardMetrics({
      purchases: parseFloat(receivingPayload.grand_total),
      liquid: -paid,
      supplier_debt: unpaid
    });

    // 6. ወደ ወረፋ ማስገባት
    await this.enqueueTransaction('purchase', receivingPayload);

    return offlineRecRecord;
  },

  /**
   * ከመስመር ውጭ ገንዘብ መውጣትን በአካባቢው ማስተካከል
   */
  async applyOfflineWithdrawal(withdrawalPayload) {
    if (!this.instance) await this.init();

    const amount = parseFloat(withdrawalPayload.amount);

    // 1. ከአካውንቱ መቀነስ
    if (withdrawalPayload.account_id) {
      await this._adjustAccountBalance(parseInt(withdrawalPayload.account_id), -amount);
    }

    // 2. በገንዘብ መውጣት ታሪክ ውስጥ መመዝገብ
    const offlineWithRecord = {
      id: 'local-with-' + Date.now(),
      amount: amount,
      recipient_name: withdrawalPayload.recipient_name,
      reason: withdrawalPayload.reason,
      account_name: withdrawalPayload.account_name || 'ጥሬ ገንዘብ',
      withdrawal_date: localNow(),
      is_offline: true,
      created_at: new Date().toISOString()
    };
    await this._putOne('withdrawals', offlineWithRecord);

    // 3. ዳሽቦርድ ማዘመን
    await this._adjustDashboardMetrics({
      withdrawals: amount,
      liquid: -amount
    });

    // 4. ወደ ወረፋ ማስገባት
    await this.enqueueTransaction('withdrawal', withdrawalPayload);

    return offlineWithRecord;
  },

  /**
   * ከመስመር ውጭ የስራ ማስኬጃ ወጪን በአካባቢው ማስተካከል
   */
  async applyOfflineExpense(expensePayload) {
    if (!this.instance) await this.init();

    const amount = parseFloat(expensePayload.amount);

    // 1. ከአካውንቱ መቀነስ
    if (expensePayload.account_id) {
      await this._adjustAccountBalance(parseInt(expensePayload.account_id), -amount);
    }

    // 2. በወጪ ታሪክ ውስጥ መመዝገብ
    const offlineExpRecord = {
      id: 'local-exp-' + Date.now(),
      amount: amount,
      category_name: expensePayload.category_name || 'የስራ ማስኬጃ',
      description: expensePayload.description,
      account_name: expensePayload.account_name || 'ጥሬ ገንዘብ',
      expense_date: localNow(),
      is_offline: true,
      created_at: new Date().toISOString()
    };
    await this._putOne('expenses', offlineExpRecord);

    // 3. ዳሽቦርድ ማዘመን
    await this._adjustDashboardMetrics({
      expenses: amount,
      liquid: -amount
    });

    // 4. ወደ ወረፋ ማስገባት
    await this.enqueueTransaction('expense', expensePayload);

    return offlineExpRecord;
  },

  /**
   * ለአቅራቢ ከመስመር ውጭ ክፍያ መክፈል
   */
  async applyOfflineSupplierPayment(paymentPayload) {
    if (!this.instance) await this.init();

    const amount = parseFloat(paymentPayload.amount);

    // 1. ከአካውንቱ መቀነስ
    if (paymentPayload.account_id) {
      await this._adjustAccountBalance(parseInt(paymentPayload.account_id), -amount);
    }

    // 2. ከአቅራቢው ዕዳ መቀነስ
    if (paymentPayload.contact_id) {
      await this._adjustContactBalance(parseInt(paymentPayload.contact_id), -amount);
    }

    // 3. ዳሽቦርድ ላይ የአቅራቢ ዕዳ መቀነስ
    await this._adjustDashboardMetrics({
      supplier_debt: -amount,
      liquid: -amount
    });

    // 4. ወደ ወረፋ ማስገባት
    await this.enqueueTransaction('supplier_payment', paymentPayload);
  },

  async saveLocalCustomer(customerData) {
    if (!this.instance) await this.init();
    const id = customerData.id || ('cust-off-' + Date.now());
    customerData.id = id;
    customerData.type = 'customer';
    customerData.outstanding_balance = customerData.outstanding_balance || 0;
    customerData.is_active = 1;
    await this._putOne('contacts', customerData);
    await this.enqueueTransaction('create_customer', customerData);
    return customerData;
  },

  /**
   * ከመስመር ውጭ አዲስ ምግብ/ሬሲፒ መፍጠር (ወይም ነባር ምግብን ማደስ) —
   * ምግቡ በአካባቢው ዝርዝር ውስጥ ወዲያውኑ ይታያል፤ ኢንተርኔት ሲመጣ
   * 'create_recipe' ተብሎ ወደ ሰርቨር ይመሳሰላል (api/sync.php)።
   * ingredientSource: available-ingredients / products list, for the
   * names, units, purchase costs and stock of each ingredient.
   */
  async applyOfflineRecipe(recipePayload, ingredientSource) {
    if (!this.instance) await this.init();

    const source = ingredientSource || [];
    const findIng = (id) => source.find((p) => parseInt(p.id) === parseInt(id));

    let costPerServing = 0;
    let maxServings = null;
    const ingredients = (recipePayload.ingredients || []).map((ing) => {
      const src = findIng(ing.ingredient_product_id);
      const qty = parseFloat(ing.quantity_needed) || 0;
      const unitCost = src ? parseFloat(src.purchase_cost || 0) : 0;
      const lineCost = Math.round(qty * unitCost * 100) / 100;
      costPerServing += lineCost;
      const stock = src ? parseFloat(src.current_stock || 0) : 0;
      if (qty > 0) {
        const possible = Math.floor(stock / qty);
        if (maxServings === null || possible < maxServings) maxServings = possible;
      }
      return {
        ingredient_product_id: parseInt(ing.ingredient_product_id),
        quantity_needed: qty,
        unit: ing.unit || (src ? src.unit : 'kg'),
        ingredient_name_am: src ? src.name_am : '',
        ingredient_name_en: src ? src.name_en : '',
        ingredient_unit: src ? src.unit : (ing.unit || 'kg'),
        ingredient_purchase_cost: unitCost,
        current_stock: stock,
        line_cost: lineCost
      };
    });

    const sellingPrice = parseFloat(recipePayload.selling_price) || 0;
    const foodId = recipePayload.food_id ? parseInt(recipePayload.food_id) : 0;
    // Edit of an existing food keeps its numeric id (the next server
    // fetch overwrites it); a new food gets a local id until it syncs.
    const localFood = {
      id: foodId > 0 ? foodId : ('local-food-' + Date.now()),
      uuid: recipePayload.uuid || ('food-' + Date.now()),
      name_am: recipePayload.name_am,
      name_en: recipePayload.name_en || recipePayload.name_am,
      category_id: parseInt(recipePayload.category_id) || 4,
      category_name_am: 'የተዘጋጁ ምግቦች',
      category_name_en: 'Prepared Foods',
      unit: recipePayload.unit || 'plate',
      product_kind: recipePayload.product_kind || (sellingPrice > 0 ? 'sale' : 'ingredient'),
      selling_price: sellingPrice,
      cost_per_serving: Math.round(costPerServing * 100) / 100,
      estimated_profit: Math.max(0, Math.round((sellingPrice - costPerServing) * 100) / 100),
      max_servings: Math.max(0, maxServings === null ? 0 : maxServings),
      ingredients,
      ingredients_count: ingredients.length,
      is_offline: true,
      created_at: new Date().toISOString()
    };
    await this._putOne('recipes', localFood);

    // The original save_recipe payload is the queue item, so sync.php
    // can replay exactly what the user entered once back online.
    await this.enqueueTransaction('create_recipe', recipePayload);

    return localFood;
  },

  /**
   * ከሰርቨር ከተመሳሰለ በኋላ ከአካባቢው ዝርዝር ውስጥ ያሉ የተባዙ (ghost)
   * ምግቦችን ማጽዳት — የአካባቢው 'local-food-*' መዝገብ UUID-ው ከሰርቨር
   * ምግብ ጋር ከተገናኘ፣ ሰርቨሩ እሱን አስቀምጧል ማለት ነው።
   */
  async pruneLocalRecipes(serverFoods) {
    if (!this.instance) await this.init();
    if (!Array.isArray(serverFoods) || serverFoods.length === 0) return;
    const serverUuids = new Set(serverFoods.map((f) => f.uuid).filter(Boolean));
    if (serverUuids.size === 0) return;
    const local = await this._getAll('recipes');
    for (const rec of local) {
      if (typeof rec.id === 'string' && rec.id.indexOf('local-food-') === 0 && serverUuids.has(rec.uuid)) {
        await this._deleteOne('recipes', rec.id);
      }
    }
  },

  /**
   * sync.php ካረጋገጠ በኋላ የአካባቢው 'local-food-*' ቅጂ ማጽዳት —
   * UUID-ው በተመሳሰሉት (synced_uuids) ውስጥ እና በ errors ውስጥ ከሌለ፣
   * ሰርቨሩ እሱን አስቀምጧል ማለት ነው። pruneLocalRecipes ከሰርቨር ዝርዝር
   * ጋር የሚያደርገው ተመሳሳይ ማረጋገጫ ነው።
   */
  async pruneLocalRecipesByUuids(uuids) {
    if (!this.instance) await this.init();
    if (!Array.isArray(uuids) || uuids.length === 0) return;
    const uuidSet = new Set(uuids.filter(Boolean));
    if (uuidSet.size === 0) return;
    const local = await this._getAll('recipes');
    for (const rec of local) {
      if (typeof rec.id === 'string' && rec.id.indexOf('local-food-') === 0 && uuidSet.has(rec.uuid)) {
        await this._deleteOne('recipes', rec.id);
      }
    }
  },

  // -------------------------------------------------------------------------
  // የውስጥ ረዳት አሰራሮች (Internal Updaters)
  // -------------------------------------------------------------------------
  async _adjustProductStock(productId, delta) {
    // A non-finite key (NaN) makes store.get() throw DataError
    // synchronously and aborts the whole offline operation — skip it
    // instead of losing the sale/receiving that is being applied.
    if (!Number.isFinite(productId)) return;
    const prod = await this._getOne('products', productId);
    if (prod) {
      prod.total_stock = Math.max(0, parseFloat((parseFloat(prod.total_stock || 0) + delta).toFixed(3)));
      await this._putOne('products', prod);
    }
  },

  async _adjustAccountBalance(accountId, delta) {
    const acc = await this._getOne('financial_accounts', accountId);
    if (acc) {
      acc.current_balance = parseFloat((parseFloat(acc.current_balance || 0) + delta).toFixed(2));
      await this._putOne('financial_accounts', acc);
    }
  },

  async _adjustContactBalance(contactId, delta) {
    const contact = await this._getOne('contacts', contactId);
    if (contact) {
      const curBal = parseFloat(contact.outstanding_balance !== undefined ? contact.outstanding_balance : (contact.current_balance || 0));
      contact.outstanding_balance = Math.max(0, parseFloat((curBal + delta).toFixed(2)));
      contact.current_balance = contact.outstanding_balance;
      await this._putOne('contacts', contact);
    }
  },

  async _adjustDashboardMetrics(changes) {
    const d = await this.getLocalDashboard('today');
    if (!d) return;

    if (changes.sales) d.operations.total_sales = (parseFloat(d.operations.total_sales || 0) + changes.sales).toFixed(2);
    if (changes.purchases) d.operations.total_purchases = (parseFloat(d.operations.total_purchases || 0) + changes.purchases).toFixed(2);
    if (changes.expenses) d.operations.total_expenses = (parseFloat(d.operations.total_expenses || 0) + changes.expenses).toFixed(2);
    if (changes.withdrawals) d.operations.total_withdrawals = (parseFloat(d.operations.total_withdrawals || 0) + changes.withdrawals).toFixed(2);
    if (changes.supplier_debt) d.debts.supplier_debt = (parseFloat(d.debts.supplier_debt || 0) + changes.supplier_debt).toFixed(2);
    if (changes.liquid) {
      d.actual_balances.total_liquid = (parseFloat(d.actual_balances.total_liquid || 0) + changes.liquid).toFixed(2);
      d.actual_balances.cash = (parseFloat(d.actual_balances.cash || 0) + changes.liquid).toFixed(2);
    }

    // ትርፍ ስሌት
    d.operations.gross_profit = (parseFloat(d.operations.total_sales || 0) * 0.35).toFixed(2); // ግምት
    d.operations.net_profit = (parseFloat(d.operations.gross_profit) - parseFloat(d.operations.total_expenses || 0)).toFixed(2);

    await this.cacheDashboard('today', d);
  },

  // -------------------------------------------------------------------------
  // የቅድመ-ክፍያ ካርድ ከመስመር ውጭ አሰራር (Prepaid Cards Offline Single-Device)
  // -------------------------------------------------------------------------
  async savePrepaidCards(cards) {
    if (!this.instance) await this.init();
    if (!Array.isArray(cards)) return;
    // ያልተመሳሰሉ የአካባቢ ለውጦች ካሉ (ለምሳሌ ገና ወደ ሰርቨር ያልተላከ ሽያጭ ወይም እገዳ)
    // በዚህ መሳሪያ ላይ የተቀነሰውን ሚዛን እንዳይበላሽ እንጠብቃለን
    const pendingQueue = await this.getPendingTransactions();
    const hasPendingCardTx = pendingQueue.some((q) => q.type === 'sale' && q.payload && q.payload.payment_method === 'prepaid_card');
    const hasPendingLocks = new Set(
      pendingQueue.filter((q) => q.type === 'card_pin_lock' && q.payload).map((q) => parseInt(q.payload.card_id))
    );

    if (hasPendingCardTx) {
      // ያልተመሳሰለ የካርድ ሽያጭ እስካለ ድረስ የአካባቢውን ሚዛን አንተካም
      return;
    }

    const cachedAt = Date.now();
    for (const c of cards) { c.cached_at = cachedAt; delete c.qr_token; delete c.customer_phone; }
    const tx = this.instance.transaction('prepaid_cards', 'readwrite');
    const store = tx.objectStore('prepaid_cards');
    store.clear();
    for (const c of cards) {
      if (hasPendingLocks.has(parseInt(c.id))) {
        c.status = 'blocked';
        c.failed_pin_attempts = 10;
      }
      store.put(c);
    }
    return new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error);
    });
  },

  async getLocalPrepaidCards() {
    if (!this.instance) await this.init();
    return this._getAll('prepaid_cards');
  },

  async getPrepaidCardById(cardId) {
    if (!this.instance) await this.init();
    return this._getOne('prepaid_cards', parseInt(cardId));
  },

  async getPrepaidCardByQr(qrToken) {
    const cards = await this.getLocalPrepaidCards();
    const h = await this._sha256Hex(String(qrToken || ''));
    return cards.find((c) => c.qr_token_hash && c.qr_token_hash === h) || null;
  },

  // መሸጎጫው ከ72 ሰዓት በላይ ከቆየ offline አጠቃቀም ይቆማል (online sync ያድሰዋል)
  _prepaidCacheExpired(card) {
    return !card || !card.cached_at || (Date.now() - card.cached_at) > 72 * 3600 * 1000;
  },

  async clearPrepaidCardsCache() {
    if (!this.instance) await this.init();
    const tx = this.instance.transaction('prepaid_cards', 'readwrite');
    tx.objectStore('prepaid_cards').clear();
    return new Promise((resolve) => { tx.oncomplete = () => resolve(true); tx.onerror = () => resolve(false); });
  },

  async getPrepaidCardByNumber(cardNumber) {
    const cards = await this.getLocalPrepaidCards();
    return cards.find((c) => c.card_number === cardNumber) || null;
  },

  async _sha256Hex(str) {
    const enc = new TextEncoder().encode(str);
    const buf = await crypto.subtle.digest('SHA-256', enc);
    return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
  },

  async _pbkdf2Sha256Hex(pin, salt, iterations = 100000) {
    const enc = new TextEncoder();
    const keyMaterial = await crypto.subtle.importKey(
      'raw',
      enc.encode(String(pin)),
      { name: 'PBKDF2' },
      false,
      ['deriveBits']
    );
    const bits = await crypto.subtle.deriveBits(
      { name: 'PBKDF2', salt: enc.encode(String(salt)), iterations, hash: 'SHA-256' },
      keyMaterial,
      256
    );
    return Array.from(new Uint8Array(bits)).map((b) => b.toString(16).padStart(2, '0')).join('');
  },

  async verifyOfflineCardPin(cardId, pin) {
    const card = await this.getPrepaidCardById(cardId);
    if (!card) {
      return { ok: false, blocked: false, error: 'ካርዱ በአካባቢው መሸጎጫ ውስጥ አልተገኘም' };
    }
    if (card.status === 'blocked') {
      return { ok: false, blocked: true, error: 'ይህ ካርድ ታግዷል! እባክዎ አስተዳዳሪውን ያነጋግሩ።' };
    }
    if (card.status !== 'active') {
      return { ok: false, blocked: true, error: 'ይህ ካርድ አገልግሎት ላይ አይደለም።' };
    }
    if (this._prepaidCacheExpired(card)) {
      return { ok: false, blocked: false, error: 'የካርድ መሸጎጫው ጊዜው አልቋል (72 ሰዓት)፤ አንድ ጊዜ ኢንተርኔት ሲኖር ይግቡ' };
    }
    if (card.needs_online_activation || !card.pin_offline_hash) {
      return {
        ok: false,
        blocked: false,
        error: 'ይህ ካርድ ያለ ኢንተርኔት ለመስራት አንድ ጊዜ ኢንተርኔት ሲኖር ይጠቀሙበት (ከዚያ በኋላ ሙሉ በሙሉ ያለ ኢንተርኔት ይሰራል)'
      };
    }

    let computed = '';
    if (String(card.pin_salt || '').startsWith('p3$')) {
      computed = await this._pbkdf2Sha256Hex(pin, card.pin_salt, 600000);
    } else if (String(card.pin_salt || '').startsWith('p2$')) {
      computed = await this._pbkdf2Sha256Hex(pin, card.pin_salt, 100000);
    } else {
      return { ok: false, blocked: false, error: 'ይህ ካርድ ያለ ኢንተርኔት ለመስራት አንድ ጊዜ ኢንተርኔት ሲኖር ይጠቀሙበት' };
    }
    if (computed === card.pin_offline_hash) {
      if ((card.failed_pin_attempts || 0) > 0) {
        card.failed_pin_attempts = 0;
        await this._putOne('prepaid_cards', card);
      }
      return { ok: true, blocked: false, card };
    }

    card.failed_pin_attempts = (parseInt(card.failed_pin_attempts || 0)) + 1;
    const maxAttempts = 10;
    if (card.failed_pin_attempts >= maxAttempts) {
      card.status = 'blocked';
      await this._putOne('prepaid_cards', card);
      await this.enqueueTransaction('card_pin_lock', {
        card_id: card.id,
        card_number: card.card_number,
        locked_at: new Date().toISOString()
      });
      return {
        ok: false,
        blocked: true,
        error: 'የተሳሳተ PIN 10 ጊዜ ስለገባ ካርዱ በራስ-ሰር ታግዷል! ኢንተርኔት ሲመጣ ለአስተዳዳሪ ማሳወቂያ ይላካል።'
      };
    }

    await this._putOne('prepaid_cards', card);
    const rem = maxAttempts - card.failed_pin_attempts;
    return {
      ok: false,
      blocked: false,
      error: `የተሳሳተ PIN! የቀረዎት ሙከራ: ${rem} / ${maxAttempts}`
    };
  },

  async applyOfflinePrepaidSale(salePayload, recipes, cardId) {
    if (!this.instance) await this.init();
    const card = await this.getPrepaidCardById(cardId);
    if (!card) throw new Error('የደንበኛ ካርድ አልተገኘም');
    if (card.status !== 'active') throw new Error('ይህ ካርድ ታግዷል ወይም አይሰራም');

    const grandTotal = parseFloat(salePayload.grand_total || 0);
    const balBefore = parseFloat(card.wallet_balance || 0);
    if (balBefore + 0.0001 < grandTotal) {
      throw new Error(`በቂ ቀሪ ሂሳብ የለም! ያለው: ${balBefore.toFixed(2)} ETB፣ የሚያስፈልገው: ${grandTotal.toFixed(2)} ETB (ቅድመ-ክፍያ ብቻ)`);
    }

    const balAfter = Math.round((balBefore - grandTotal) * 100) / 100;
    card.wallet_balance = balAfter;
    await this._putOne('prepaid_cards', card);

    // ክምችት መቀነስ እና የሽያጭ መዝገብ (ያለ ፋይናንስ አካውንት መጨመር፣ ምክንያቱም Top-up ሲደረግ ተጨምሯል)
    const cleanPayload = { ...salePayload, card_id: card.id };
    // card_pin stays in the queued payload ONLY so the server can verify
    // it on sync (card_id+amount alone must never drain a wallet). It is
    // removed from the queue once synced; until then it sits in this
    // device's IndexedDB — a trusted-device risk, documented in the review.
    cleanPayload.payments = [];
    cleanPayload.payment_status = 'paid';
    cleanPayload.unpaid_balance = 0;

    const rec = await this.applyOfflineSale(cleanPayload, recipes);
    rec.card_number = card.card_number;
    rec.card_balance_before = balBefore;
    rec.card_balance_after = balAfter;
    rec.payment_method = 'prepaid_card';
    return rec;
  }
};
