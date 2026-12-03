// ============================================
// STOCKPROFIT – RESELLING MANAGER
// ============================================

// Supabase-Verbindung (öffentlicher Publishable Key)
const SUPABASE_URL = "https://yhdtkxwilugoawlpiisq.supabase.co";
// Öffentliche Benutzer-ID des App-Erstellers; die echte Zugriffssperre liegt zusätzlich in Supabase RLS.
const STOCKPROFIT_ADMIN_UID = "3f18fcd9-c161-466d-aa7b-4d8efecc1b27";
const SUPABASE_ANON_KEY = "sb_publishable_LwMTBa4haDxsq5ZD9Zd5nw_p3lO5V76";
const supabaseClient = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

// Alte, nicht nutzerbezogene Schlüssel: werden nur noch einmalig beim
// ersten Login übernommen und danach gelöscht.
const LEGACY_KEYS = ["stockprofit_data_v1", "flipledger_data_v1"];
// Lokaler Zwischenspeicher, pro Konto getrennt.
const CACHE_PREFIX = "stockprofit_cache_v2_";
const GUEST_DATA_KEY = "stockprofit_guest_data_v1";
const GUEST_COUNT_KEY = "stockprofit_guest_created_count_v1";
const GUEST_LIMIT = 5;
let isGuest = false;

function qrEnabled() {
  const key = `stockprofit_qr_enabled_${currentUser?.id || "guest"}`;
  return localStorage.getItem(key) !== "0";
}
function setQREnabled(enabled) {
  const key = `stockprofit_qr_enabled_${currentUser?.id || "guest"}`;
  localStorage.setItem(key, enabled ? "1" : "0");
  document.querySelectorAll('[data-action="qr"]').forEach(button => button.hidden = !enabled);
}

function emptyData() {
  return { items: [], sales: [], expenses: [] };
}

function normalizeData(raw) {
  return {
    items: Array.isArray(raw?.items) ? raw.items : [],
    sales: Array.isArray(raw?.sales) ? raw.sales : [],
    expenses: Array.isArray(raw?.expenses) ? raw.expenses : []
  };
}

function readJSON(key) {
  try {
    return JSON.parse(localStorage.getItem(key));
  } catch {
    return null;
  }
}

function cacheKey(userId) {
  return CACHE_PREFIX + userId;
}

function readLegacyData() {
  for (const key of LEGACY_KEYS) {
    const value = readJSON(key);
    if (value) return normalizeData(value);
  }
  return null;
}

function clearLegacyData() {
  LEGACY_KEYS.forEach(key => localStorage.removeItem(key));
}

let data = emptyData();
let currentUser = null;
let cloudReady = false;      // true, wenn Cloud-Daten erfolgreich geladen wurden
let loadedUserId = null;     // Konto, dessen Daten aktuell geladen sind
let loadPromise = null;      // verhindert paralleles Mehrfach-Laden
let saveQueue = Promise.resolve();
let passwordRecoveryActive = false;

function writeCache() {
  if (!currentUser) return;
  try {
    localStorage.setItem(cacheKey(currentUser.id), JSON.stringify(data));
  } catch (error) {
    console.warn("Lokaler Zwischenspeicher nicht verfügbar:", error);
  }
}

// Speichert lokal, aktualisiert sofort die Anzeige und schreibt danach in die Cloud.
function save() {
  if (isGuest) {
    try { localStorage.setItem(GUEST_DATA_KEY, JSON.stringify(data)); }
    catch (error) { notify("Der lokale Speicher ist voll. Bitte exportiere ein Backup."); }
    renderAll();
    updateGuestCounter();
    return Promise.resolve();
  }
  writeCache();
  renderAll();

  if (!currentUser) return Promise.resolve();

  if (!cloudReady) {
    notify("Cloud nicht verfügbar – nur lokal gespeichert.");
    return Promise.resolve();
  }

  const userId = currentUser.id;
  const snapshot = JSON.parse(JSON.stringify(data));

  // Speichervorgänge nacheinander ausführen, damit sie sich nicht überholen.
  saveQueue = saveQueue.then(async () => {
    const { error } = await supabaseClient
      .from("user_data")
      .upsert({
        user_id: userId,
        data: snapshot,
        updated_at: new Date().toISOString()
      });

    if (error) {
      console.error("Cloud-Speicherung fehlgeschlagen:", error);
      notify("Lokal gespeichert – Cloud-Speicherung fehlgeschlagen.");
    }
  });

  return saveQueue;
}

function mergeDatasets(primary, secondary) {
  const merge = (a, b) => {
    const seen = new Set((a || []).map(x => x?.id).filter(Boolean));
    return [...(a || []), ...(b || []).filter(x => x && x.id && !seen.has(x.id))];
  };
  return { items: merge(primary?.items, secondary?.items), sales: merge(primary?.sales, secondary?.sales), expenses: merge(primary?.expenses, secondary?.expenses) };
}

async function loadUserData(user) {
  currentUser = user;
  isGuest = false;
  cloudReady = false;

  const { data: row, error } = await supabaseClient
    .from("user_data")
    .select("data")
    .eq("user_id", user.id)
    .maybeSingle();

  if (error) {
    console.error("Daten konnten nicht geladen werden:", error);
    // Nur der eigene Zwischenspeicher dieses Kontos, niemals Daten anderer Nutzer.
    data = normalizeData(readJSON(cacheKey(user.id)));
    notify("Cloud nicht erreichbar – Änderungen werden vorerst nur lokal gespeichert.");
    renderAll();
    return false;
  }

  const guestData = normalizeData(readJSON(GUEST_DATA_KEY) || emptyData());
  if (row && row.data) {
    data = mergeDatasets(normalizeData(row.data), guestData);
    cloudReady = true;
    if (guestData.items.length || guestData.sales.length || guestData.expenses.length) {
      const { error: mergeError } = await supabaseClient.from("user_data").upsert({ user_id: user.id, data, updated_at: new Date().toISOString() });
      if (mergeError) { console.error("Gastdaten konnten nicht übernommen werden:", mergeError); notify("Deine Gastdaten bleiben vorerst auf diesem Gerät. Bitte später erneut anmelden."); cloudReady = false; }
      else { localStorage.removeItem(GUEST_DATA_KEY); localStorage.removeItem(GUEST_COUNT_KEY); }
    }
  } else {
    // Erster Login: vorhandene lokale Altdaten einmalig übernehmen
    data = mergeDatasets(readLegacyData() || emptyData(), guestData);

    const { error: insertError } = await supabaseClient
      .from("user_data")
      .upsert({
        user_id: user.id,
        data,
        updated_at: new Date().toISOString()
      });

    if (insertError) {
      console.error("Erste Cloud-Speicherung fehlgeschlagen:", insertError);
      notify("Cloud-Daten konnten nicht angelegt werden.");
    } else {
      cloudReady = true;
      clearLegacyData(); // damit sie nie in ein anderes Konto gelangen
      localStorage.removeItem(GUEST_DATA_KEY);
      localStorage.removeItem(GUEST_COUNT_KEY);
    }
  }

  if (cloudReady) loadedUserId = user.id;

  writeCache();
  renderAll();
  return cloudReady;
}

function showAuthMessage(message, isError = false) {
  const el = document.getElementById("auth-message");
  if (!el) return;
  el.textContent = message;
  el.className = isError ? "auth-message error" : "auth-message";
}

function showAuthMode(mode) {
  const choice = document.getElementById("auth-choice");
  if (choice) choice.hidden = mode !== "choice";
  document.getElementById("auth-login").hidden = mode !== "login";
  document.getElementById("auth-signup").hidden = mode !== "signup";
  document.getElementById("auth-reset").hidden = mode !== "reset";
  document.getElementById("auth-update-password").hidden = mode !== "update-password";
  showAuthMessage("");

  const titles = {
    choice: "Willkommen bei StockProfit",
    login: "Willkommen zurück",
    signup: "Konto erstellen",
    reset: "Passwort zurücksetzen",
    "update-password": "Neues Passwort festlegen"
  };
  document.getElementById("auth-title").textContent = titles[mode];
}

function updateGuestCounter() {
  const counter = document.getElementById("guest-listing-counter");
  if (!counter) return;
  const used = Math.min(GUEST_LIMIT, Number(localStorage.getItem(GUEST_COUNT_KEY) || data.items.length));
  counter.textContent = `Gast · ${Math.max(0, GUEST_LIMIT - used)} Listings frei`;
  counter.hidden = !isGuest;
}

function startGuestMode() {
  isGuest = true;
  currentUser = null;
  cloudReady = false;
  loadedUserId = null;
  data = normalizeData(readJSON(GUEST_DATA_KEY) || emptyData());
  if (localStorage.getItem(GUEST_COUNT_KEY) === null) localStorage.setItem(GUEST_COUNT_KEY, String(data.items.length));
  localStorage.setItem("stockprofit_guest_active", "1");
  document.getElementById("auth-screen").hidden = true;
  document.querySelector(".app").hidden = false;
  updateAccountUI(null);
  document.getElementById("auth-user-email").textContent = "Gastmodus";
  document.getElementById("logout-button").textContent = "Anmelden";
  updateGuestCounter();
  renderAll();
  const target = new URLSearchParams(location.search).get("item");
  if (target) setTimeout(() => openItemDetail(target), 250);
}

function updateAccountUI(user) {
  const email = user?.email || "";
  document.getElementById("auth-user-email").textContent = email;
  document.getElementById("avatar").textContent =
    email ? email.charAt(0).toUpperCase() : (isGuest ? "G" : "?");
  const counter = document.getElementById("guest-listing-counter");
  if (counter) counter.hidden = !isGuest;
  const supportNav = document.getElementById("support-nav");
  if (supportNav) supportNav.hidden = isGuest;
  const deleteAccountButton = document.getElementById("delete-account-button");
  if (deleteAccountButton) deleteAccountButton.hidden = !user;
}

// Alles zurücksetzen, sobald niemand angemeldet ist.
function resetSession() {
  currentUser = null;
  isGuest = false;
  cloudReady = false;
  loadedUserId = null;
  data = emptyData();

  updateAccountUI(null);
  document.getElementById("login-password").value = "";
  showPage("dashboard");
}

async function handleAuthSession(session) {
  const authScreen = document.getElementById("auth-screen");
  const app = document.querySelector(".app");

  if (!session) {
    if (passwordRecoveryActive) { document.querySelector(".app").hidden = true; document.getElementById("auth-screen").hidden = false; showAuthMode("update-password"); return; }
    resetSession();
    if (localStorage.getItem("stockprofit_guest_active") === "1") { startGuestMode(); return; }
    app.hidden = true;
    authScreen.hidden = false;
    showAuthMode("choice");
    return;
  }

  // Nur laden, wenn für dieses Konto noch keine Daten geladen sind.
  // Token-Refresh oder Tab-Wechsel lösen dadurch kein erneutes Laden aus.
  if (loadedUserId !== session.user.id) {
    if (!loadPromise) {
      loadPromise = loadUserData(session.user).finally(() => {
        loadPromise = null;
      });
    }
    await loadPromise;
  }

  localStorage.removeItem("stockprofit_guest_active");
  updateAccountUI(session.user);
  document.getElementById("logout-button").textContent = "Abmelden";
  authScreen.hidden = true;
  app.hidden = false;
  const target = new URLSearchParams(location.search).get("item");
  if (target) setTimeout(() => openItemDetail(target), 250);
}

async function initAuthentication() {
  document.getElementById("choose-login")?.addEventListener("click", () => showAuthMode("login"));
  document.getElementById("choose-guest")?.addEventListener("click", startGuestMode);
  document.getElementById("auth-login").addEventListener("submit", async event => {
    event.preventDefault();
    const email = document.getElementById("login-email").value.trim();
    const password = document.getElementById("login-password").value;
    const button = event.submitter;
    if (button) button.disabled = true;

    const { error } = await supabaseClient.auth.signInWithPassword({ email, password });
    if (error) showAuthMessage(error.message, true);
    if (button) button.disabled = false;
  });

  document.getElementById("auth-signup").addEventListener("submit", async event => {
    event.preventDefault();
    const email = document.getElementById("signup-email").value.trim();
    const password = document.getElementById("signup-password").value;
    if (password.length < 8) {
      showAuthMessage("Dein Passwort muss mindestens 8 Zeichen haben.", true);
      return;
    }

    const { data: result, error } = await supabaseClient.auth.signUp({
      email,
      password,
      options: { emailRedirectTo: window.location.origin + window.location.pathname }
    });

    if (error) {
      showAuthMessage(error.message, true);
    } else if (result.session) {
      showAuthMessage("Konto erstellt! Du wirst angemeldet.");
    } else {
      showAuthMessage("Konto erstellt! Bitte bestätige deine E-Mail-Adresse über den Link in deinem Postfach.");
    }
  });

  document.getElementById("auth-reset").addEventListener("submit", async event => {
    event.preventDefault();
    const email = document.getElementById("reset-email").value.trim();
    const resetUrl = new URL(window.location.href);
    resetUrl.search = "?auth=recovery";
    resetUrl.hash = "";
    const button = event.submitter;
    if (button) button.disabled = true;
    const { error } = await supabaseClient.auth.resetPasswordForEmail(email, {
      redirectTo: resetUrl.toString()
    });
    showAuthMessage(
      error ? (error.message.includes("rate limit") ? "Zu viele Reset-E-Mails angefordert. Bitte warte etwas und versuche es später erneut." : error.message) : "Wenn ein Konto zu dieser E-Mail existiert, erhältst du eine Nachricht zum Zurücksetzen. Öffne den neuesten Link möglichst direkt nach Erhalt.",
      !!error
    );
    if (button) button.disabled = false;
  });

  document.getElementById("show-signup").addEventListener("click", () => showAuthMode("signup"));
  document.getElementById("show-login-from-signup").addEventListener("click", () => showAuthMode("login"));
  document.getElementById("show-reset").addEventListener("click", () => showAuthMode("reset"));
  document.getElementById("show-login-from-reset").addEventListener("click", () => showAuthMode("login"));

  document.getElementById("auth-update-password").addEventListener("submit", async event => {
    event.preventDefault();
    const password = document.getElementById("new-password").value;
    const confirmation = document.getElementById("confirm-new-password").value;
    if (password.length < 8) return showAuthMessage("Das Passwort muss mindestens 8 Zeichen haben.", true);
    if (password !== confirmation) return showAuthMessage("Die Passwörter stimmen nicht überein.", true);
    const { error } = await supabaseClient.auth.updateUser({ password });
    if (error) {
      const message = /session/i.test(error.message || "") ? "Die Passwort-Reset-Sitzung ist abgelaufen. Fordere bitte einen neuen Link an und öffne ihn direkt nach Erhalt." : error.message;
      return showAuthMessage(message, true);
    }
    showAuthMessage("Passwort erfolgreich geändert. Du kannst dich jetzt anmelden.");
    passwordRecoveryActive = false;
    history.replaceState(null, "", window.location.pathname);
    await supabaseClient.auth.signOut();
    showAuthMode("login");
  });

  document.getElementById("logout-button").addEventListener("click", async () => {
    if (isGuest) {
      localStorage.removeItem("stockprofit_guest_active");
      document.querySelector(".app").hidden = true;
      document.getElementById("auth-screen").hidden = false;
      showAuthMode("choice");
      return;
    }
    const { error } = await supabaseClient.auth.signOut();
    if (error) notify("Abmelden fehlgeschlagen.");
  });

  // Wichtig: im Callback keine Supabase-Aufrufe direkt abwarten (Deadlock-Gefahr),
  // deshalb per setTimeout entkoppelt.
  supabaseClient.auth.onAuthStateChange((event, session) => {
    if (event === "PASSWORD_RECOVERY") {
      passwordRecoveryActive = true;
      const authScreen = document.getElementById("auth-screen");
      document.querySelector(".app").hidden = true;
      authScreen.hidden = false;
      showAuthMode("update-password");
      return;
    }
    setTimeout(() => handleAuthSession(session), 0);
  });

  const { data: sessionData } = await supabaseClient.auth.getSession();
  // Recovery-Hinweis aus der URL auch dann erkennen, wenn der Auth-Callback
  // bereits vor Registrierung des Listeners verarbeitet wurde.
  const recoveryParams = new URLSearchParams(window.location.search);
  const recoveryUrl = recoveryParams.get("auth") === "recovery" ||
    /(?:^|[&#])type=recovery(?:&|$)/i.test(window.location.hash) ||
    recoveryParams.get("type") === "recovery";
  if (recoveryUrl && sessionData.session) {
    passwordRecoveryActive = true;
    document.querySelector(".app").hidden = true;
    document.getElementById("auth-screen").hidden = false;
    showAuthMode("update-password");
  } else if (recoveryUrl && !sessionData.session) {
    document.querySelector(".app").hidden = true;
    document.getElementById("auth-screen").hidden = false;
    showAuthMode("reset");
    showAuthMessage("Der Passwort-Link ist abgelaufen oder konnte nicht bestätigt werden. Fordere bitte einen neuen Link an.", true);
  } else if (!passwordRecoveryActive) {
    await handleAuthSession(sessionData.session);
  }
}

function money(value) {
  return Number(value || 0).toLocaleString("de-DE", {
    style: "currency",
    currency: "EUR"
  });
}

function today() {
  const d = new Date();
  return [
    d.getFullYear(),
    String(d.getMonth() + 1).padStart(2, "0"),
    String(d.getDate()).padStart(2, "0")
  ].join("-");
}

function escapeHTML(value) {
  return String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#039;"
  })[char]);
}

function notify(message) {
  const toast = document.getElementById("toast");
  toast.textContent = message;
  toast.classList.add("show");

  clearTimeout(notify.timer);
  notify.timer = setTimeout(() => {
    toast.classList.remove("show");
  }, 2600);
}

function getItem(id) {
  return data.items.find(item => item.id === id);
}

function formatDate(date) {
  if (!date) return "–";
  const locale = ({ de: "de-DE", en: "en-GB", fr: "fr-FR", es: "es-ES", tr: "tr-TR" })[selectedLanguage?.() || "de"] || "de-DE";
  return new Date(date + "T12:00:00").toLocaleDateString(locale);
}

// Gewinn eines einzelnen Verkaufs
function saleSharePercent(sale, item) {
  if (itemType(item) !== "personal") return 100;
  const value = Number(sale?.mySharePercent ?? 100);
  return Number.isFinite(value) ? Math.min(100, Math.max(0, value)) : 100;
}

function profit(sale, item) {
  const netProceeds = Number(sale.price || 0)
    - Number(sale.fees || 0)
    - Number(sale.shipping || 0);
  const myShare = netProceeds * saleSharePercent(sale, item) / 100;
  return myShare - Number(item?.cost || 0);
}

// ============================================
// Gesamtergebnis: Einnahmen minus alle Einkäufe, Gebühren, Versand und Ausgaben.
// Mit monthKey (z. B. "2026-12") wird nur dieser Monat berechnet.
function totalResult(monthKey = null) {
  const inMonth = date => !monthKey || String(date || "").startsWith(monthKey);

  const income = data.sales
    .filter(s => inMonth(s.date))
    .reduce((sum, sale) => {
      const item = getItem(sale.itemId);
      const netProceeds = Number(sale.price || 0)
        - Number(sale.fees || 0)
        - Number(sale.shipping || 0);
      return sum + netProceeds * saleSharePercent(sale, item) / 100;
    }, 0);

  const purchases = data.items
    .filter(i => inMonth(i.date))
    .reduce((sum, i) => sum + Number(i.cost || 0), 0);

  const expenses = data.expenses
    .filter(e => inMonth(e.date))
    .reduce((sum, e) => sum + Number(e.amount || 0), 0);

  return income - purchases - expenses;
}
// BILDER
// ============================================

// Verkleinert ein Foto und gibt es als kleinen Text (Data-URL) zurück
function compressImage(file, maxSize = 320, quality = 0.75) {
  return new Promise((resolve, reject) => {
    if (!file || !file.type.startsWith("image/")) {
      return reject(new Error("Keine Bilddatei"));
    }

    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Datei nicht lesbar"));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error("Bild nicht ladbar"));
      img.onload = () => {
        const scale = Math.min(1, maxSize / Math.max(img.width, img.height));
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(img.width * scale));
        canvas.height = Math.max(1, Math.round(img.height * scale));

        const ctx = canvas.getContext("2d");
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

        resolve(canvas.toDataURL("image/jpeg", quality));
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

function thumb(item) {
  return item && item.image
    ? `<img class="thumb" src="${escapeHTML(item.image)}" alt="">`
    : `<span class="thumb placeholder">▣</span>`;
}

function itemCell(item, subtitle = "") {
  return `
    <div class="item-cell">
      ${thumb(item)}
      <div>
        ${escapeHTML(item?.name || "Unbekannt")}
        ${subtitle ? `<small>${escapeHTML(subtitle)}</small>` : ""}
      </div>
    </div>
  `;
}

function actionButtons(type, id) {
  const safeId = escapeHTML(id);
  return `
    <td class="actions">
      <button class="row-btn" data-action="edit" data-type="${type}" data-id="${safeId}">Bearbeiten</button>
      ${type === "item" ? `<button class="row-btn" data-action="qr" data-id="${safeId}" ${qrEnabled() ? "" : "hidden"}>QR</button><button class="row-btn" data-action="duplicate" data-id="${safeId}">Duplizieren</button>` : ""}
      <button class="row-btn danger" data-action="delete" data-type="${type}" data-id="${safeId}">Löschen</button>
    </td>
  `;
}

// ============================================
// NAVIGATION
// ============================================

function showPage(page) {
  if (page === "support" && isGuest) return notify("Support ist nur mit einem Konto verfügbar.");
  document.querySelectorAll(".page").forEach(p => {
    p.classList.remove("active");
  });

  document.querySelectorAll(".nav-item").forEach(button => {
    button.classList.remove("active");
  });

  const target = document.getElementById(page);

  if (!target) return;

  target.classList.add("active");

  const activeButton = document.querySelector(
    `[data-page="${page}"]`
  );

  if (activeButton) activeButton.classList.add("active");

  const titles = {
    dashboard: "Dashboard",
    inventory: "Lagerbestand",
    purchases: "Einkäufe",
    sales: "Verkäufe",
    expenses: "Ausgaben",
    statistics: "Statistiken",
    support: "Support",
    settings: "Einstellungen"
  };

  document.getElementById("page-title").textContent =
    titles[page] || "StockProfit";

  renderAll();
  if (page === "support") loadSupportTickets();
}

document.querySelectorAll(".nav-item").forEach(button => {
  button.addEventListener("click", () => {
    showPage(button.dataset.page);
  });
});

// ============================================
// DATUMSFELDER
// ============================================

["purchase-date", "sale-date", "expense-date"].forEach(id => {
  document.getElementById(id).value = today();
});

// ============================================
// EINKÄUFE
// ============================================

const ITEM_TYPE_LABELS = {
  resale: "Weiterverkaufsware",
  personal: "Eigener Kleiderschrank"
};

const LISTING_STAGES = [
  ["eingelagert", "Eingelagert"],
  ["wird_fotografiert", "Wird fotografiert"],
  ["online", "Online gestellt"],
  ["reserviert", "Reserviert"]
];

function itemType(item) {
  // Alte Datensätze ohne Typ bleiben normale Weiterverkaufsware.
  return item?.itemType === "personal" ? "personal" : "resale";
}

function listingStage(item) {
  if (item?.status === "sold") return "sold";
  return LISTING_STAGES.some(([value]) => value === item?.listingStatus)
    ? item.listingStatus
    : "eingelagert";
}

function stageLabel(item) {
  if (item?.status === "sold") return "Verkauft";
  return LISTING_STAGES.find(([value]) => value === listingStage(item))?.[1] || "Eingelagert";
}

function updatePurchaseTypeFields() {
  const personal = document.getElementById("purchase-item-type")?.value === "personal";
  const price = document.getElementById("purchase-price");
  const shipping = document.getElementById("purchase-shipping");
  const priceField = document.getElementById("purchase-price-field");
  const shippingField = document.getElementById("purchase-shipping-field");
  const platformField = document.getElementById("purchase-platform-field");
  const note = document.getElementById("personal-item-note");

  if (!price || !shipping) return;
  price.disabled = personal;
  shipping.disabled = personal;
  price.required = !personal;
  price.value = personal ? "0" : (price.value === "0" ? "" : price.value);
  shipping.value = personal ? "0" : shipping.value;
  if (priceField) priceField.classList.toggle("field-disabled", personal);
  if (shippingField) shippingField.classList.toggle("field-disabled", personal);
  if (platformField) platformField.hidden = personal;
  if (note) note.hidden = !personal;
}

document.getElementById("purchase-item-type")?.addEventListener("change", updatePurchaseTypeFields);

let purchaseImage = "";

document.getElementById("purchase-image")?.addEventListener("change", async event => {
  const preview = document.getElementById("purchase-image-preview");
  const files = Array.from(event.target.files || []).slice(0, 4);

  purchaseImage = [];
  if (preview) preview.hidden = true;
  if (!files.length) return;

  try {
    purchaseImage = await Promise.all(files.map(file => compressImage(file, 600, 0.70)));
    if (preview) {
      preview.src = purchaseImage[0];
      preview.hidden = false;
    }
  } catch {
    event.target.value = "";
    notify("Das Bild konnte nicht verarbeitet werden.");
  }
});

document.getElementById("purchase-form").addEventListener(
  "submit", event => {
    event.preventDefault();

    if (isGuest && Number(localStorage.getItem(GUEST_COUNT_KEY) || 0) >= GUEST_LIMIT) {
      notify("Du hast alle 5 kostenlosen Gast-Listings verwendet. Melde dich an, um unbegrenzt weiterzumachen.");
      document.getElementById("auth-screen").hidden = false;
      document.querySelector(".app").hidden = true;
      showAuthMode("choice");
      return;
    }
    const price = Number(
      document.getElementById("purchase-price").value
    );

    const shipping = Number(
      document.getElementById("purchase-shipping").value || 0
    );

    const name = document.getElementById("purchase-name")
      .value.trim();

    if (!name || price < 0 || shipping < 0) {
      return notify("Bitte überprüfe deine Angaben.");
    }

    const personal = document.getElementById("purchase-item-type").value === "personal";
    const item = {
      id: crypto.randomUUID(),
      name,
      brand: document.getElementById("purchase-brand").value.trim(),
      itemType: personal ? "personal" : "resale",
      price: personal ? 0 : price,
      shipping: personal ? 0 : shipping,
      cost: personal ? 0 : price + shipping,
      date: document.getElementById("purchase-date").value,
      platform: personal ? "Eigener Kleiderschrank" : document.getElementById("purchase-platform").value,
      image: Array.isArray(purchaseImage) ? (purchaseImage[0] || "") : purchaseImage,
      images: Array.isArray(purchaseImage) ? purchaseImage : (purchaseImage ? [purchaseImage] : []),
      expectedPrice: Number(document.getElementById("purchase-expected-price")?.value || 0),
      barcode: document.getElementById("purchase-barcode")?.value.trim() || "",
      notes: document.getElementById("purchase-notes")?.value.trim() || "",
      status: "available",
      listingStatus: "eingelagert"
    };

    data.items.push(item);
    if (isGuest) localStorage.setItem(GUEST_COUNT_KEY, String(Number(localStorage.getItem(GUEST_COUNT_KEY) || 0) + 1));

    save();
    event.target.reset();

    purchaseImage = "";
    const preview = document.getElementById("purchase-image-preview");
    if (preview) preview.hidden = true;

    document.getElementById("purchase-date").value = today();
    document.getElementById("purchase-shipping").value = 0;
    document.getElementById("purchase-expected-price").value = "";
    document.getElementById("purchase-barcode").value = "";
    document.getElementById("purchase-notes").value = "";
    document.getElementById("purchase-item-type").value = "resale";
    updatePurchaseTypeFields();

    notify("Artikel erfolgreich gespeichert! ✓");
  }
);

// ============================================
// VERKAUFSVORSCHAU
// ============================================

function updateSalePreview() {
  const id = document.getElementById("sale-item").value;
  const item = getItem(id);

  const price = Number(
    document.getElementById("sale-price").value || 0
  );

  const fees = Number(
    document.getElementById("sale-fees").value || 0
  );

  const shipping = Number(
    document.getElementById("sale-shipping").value || 0
  );

  const shareField = document.getElementById("sale-share-field");
  const shareInput = document.getElementById("sale-share-percent");
  const isPersonal = itemType(item) === "personal";
  if (shareField) shareField.hidden = !isPersonal;
  const share = isPersonal ? Math.min(100, Math.max(0, Number(shareInput?.value || 100))) : 100;
  const result = item
    ? (price - fees - shipping) * share / 100 - Number(item.cost || 0)
    : 0;

  const preview = document.getElementById("sale-preview");

  preview.textContent = money(result);
  preview.style.color = result >= 0
    ? "var(--green)"
    : "var(--red)";
}

["sale-item", "sale-price", "sale-fees", "sale-shipping", "sale-share-percent"]
  .forEach(id => {
    document.getElementById(id).addEventListener(
      "input", updateSalePreview
    );

    document.getElementById(id).addEventListener(
      "change", updateSalePreview
    );
  });

// ============================================
// VERKÄUFE
// ============================================

document.getElementById("sale-form").addEventListener(
  "submit", event => {
    event.preventDefault();

    const item = getItem(
      document.getElementById("sale-item").value
    );

    if (!item || item.status !== "available") {
      return notify("Bitte wähle einen verfügbaren Artikel.");
    }

    const sale = {
      id: crypto.randomUUID(),
      itemId: item.id,
      price: Number(document.getElementById("sale-price").value),
      fees: Number(document.getElementById("sale-fees").value || 0),
      shipping: Number(document.getElementById("sale-shipping").value || 0),
      mySharePercent: itemType(item) === "personal"
        ? Number(document.getElementById("sale-share-percent").value || 100)
        : 100,
      date: document.getElementById("sale-date").value,
      platform: document.getElementById("sale-platform").value
    };

    if (
      !Number.isFinite(sale.price) ||
      sale.price < 0 ||
      sale.fees < 0 ||
      sale.shipping < 0 ||
      !Number.isFinite(sale.mySharePercent) ||
      sale.mySharePercent < 1 ||
      sale.mySharePercent > 100
    ) {
      return notify("Bitte überprüfe die Beträge.");
    }

    item.status = "sold";
    data.sales.push(sale);

    save();

    event.target.reset();

    document.getElementById("sale-date").value = today();
    document.getElementById("sale-fees").value = 0;
    document.getElementById("sale-shipping").value = 0;
    document.getElementById("sale-share-percent").value = 100;
    document.getElementById("sale-share-field").hidden = true;

    notify("Verkauf erfolgreich gespeichert! ✓");
  }
);

// ============================================
// AUSGABEN
// ============================================

document.getElementById("expense-form").addEventListener(
  "submit", event => {
    event.preventDefault();

    const expense = {
      id: crypto.randomUUID(),
      name: document.getElementById("expense-name").value.trim(),
      amount: Number(document.getElementById("expense-amount").value),
      category: document.getElementById("expense-category").value,
      date: document.getElementById("expense-date").value
    };

    if (
      !expense.name ||
      !Number.isFinite(expense.amount) ||
      expense.amount <= 0
    ) {
      return notify("Bitte gültige Angaben machen.");
    }

    data.expenses.push(expense);

    save();

    event.target.reset();
    document.getElementById("expense-date").value = today();

    notify("Ausgabe gespeichert! ✓");
  }
);

// ============================================
// BEARBEITEN
// ============================================

const PLATFORMS = ["Vinted", "Kleinanzeigen", "eBay", "Sonstige"];
const CATEGORIES = ["Verpackung", "Werbung", "Sonstiges"];

let editing = null; // { type, id, image }  (image: undefined = unverändert, "" = entfernt)

function optionsHTML(list, selected) {
  const all = !selected || list.includes(selected) ? list : [...list, selected];
  return all
    .map(v => `<option${v === selected ? " selected" : ""}>${escapeHTML(v)}</option>`)
    .join("");
}

function field(label, id, type, value, extra = "") {
  return `<label>${label}<input id="${id}" type="${type}" value="${escapeHTML(value ?? "")}" ${extra}></label>`;
}

function closeEdit() {
  const modal = document.getElementById("edit-modal");
  if (modal) modal.hidden = true;
  editing = null;
  const fields = document.getElementById("edit-fields");
  if (fields) fields.innerHTML = "";
}

function openEdit(type, id) {
  const fields = document.getElementById("edit-fields");
  const modal = document.getElementById("edit-modal");
  if (!fields || !modal) return notify("Bearbeiten-Fenster fehlt in der index.html.");

  let title = "";
  let html = "";

  if (type === "item") {
    const item = getItem(id);
    if (!item) return;
    title = "Artikel bearbeiten";
    html =
      field("Artikelname", "edit-name", "text", item.name, "required") +
      field("Marke", "edit-brand", "text", item.brand) +
      `<label>Artikelart<select id="edit-item-type">
        <option value="resale" ${itemType(item) === "resale" ? "selected" : ""}>Für den Weiterverkauf gekauft</option>
        <option value="personal" ${itemType(item) === "personal" ? "selected" : ""}>Aus meinem eigenen Kleiderschrank</option>
      </select></label>` +
      `<label id="edit-price-field">Einkaufspreis (€)<input id="edit-price" type="number" min="0" step="0.01" value="${escapeHTML(item.price ?? 0)}" required></label>` +
      `<label id="edit-shipping-field">Einkaufsversand (€)<input id="edit-shipping" type="number" min="0" step="0.01" value="${escapeHTML(item.shipping ?? 0)}"></label>` +
      field("Einkaufs-/Besitzdatum", "edit-date", "date", item.date, "required") +
      field("Erwarteter Verkaufspreis (€)", "edit-expected-price", "number", item.expectedPrice || 0, 'min="0" step="0.01"') +
      field("Barcode / Artikelnummer", "edit-barcode", "text", item.barcode || "") +
      `<label class="full">Notizen<textarea id="edit-notes" rows="2" maxlength="1000">${escapeHTML(item.notes || "")}</textarea></label>` +
      `<label id="edit-platform-field">Einkaufsplattform<select id="edit-platform">${optionsHTML(PLATFORMS, item.platform)}</select></label>` +
      `<label class="full">Weiteres / neues Foto<input id="edit-image" type="file" accept="image/*"></label>` +
      `<div class="edit-image-row full">
         <img id="edit-image-preview" class="thumb big" alt="" ${item.image ? `src="${escapeHTML(item.image)}"` : "hidden"}>
         <button type="button" class="ghost" id="edit-image-remove" ${item.image ? "" : "hidden"}>Foto entfernen</button>
       </div>`;
  } else if (type === "sale") {
    const sale = data.sales.find(s => s.id === id);
    if (!sale) return;
    const item = getItem(sale.itemId);
    title = "Verkauf bearbeiten";
    html =
      `<p class="full">Artikel: ${escapeHTML(item?.name || "Unbekannt")}</p>` +
      field("Verkaufspreis (€)", "edit-price", "number", sale.price, 'min="0" step="0.01" required') +
      field("Verkaufsgebühren (€)", "edit-fees", "number", sale.fees ?? 0, 'min="0" step="0.01"') +
      field("Deine Versandkosten (€)", "edit-shipping", "number", sale.shipping ?? 0, 'min="0" step="0.01"') +
      (itemType(item) === "personal" ? field("Dein Anteil am Verkauf (%)", "edit-share-percent", "number", sale.mySharePercent ?? 100, 'min="1" max="100" step="1"') : "") +
      field("Verkaufsdatum", "edit-date", "date", sale.date, "required") +
      `<label>Plattform<select id="edit-platform">${optionsHTML(PLATFORMS, sale.platform)}</select></label>`;
  } else if (type === "expense") {
    const expense = data.expenses.find(e => e.id === id);
    if (!expense) return;
    title = "Ausgabe bearbeiten";
    html =
      field("Beschreibung", "edit-name", "text", expense.name, "required") +
      field("Betrag (€)", "edit-amount", "number", expense.amount, 'min="0.01" step="0.01" required') +
      `<label>Kategorie<select id="edit-category">${optionsHTML(CATEGORIES, expense.category)}</select></label>` +
      field("Datum", "edit-date", "date", expense.date, "required");
  } else {
    return;
  }

  editing = { type, id, image: undefined };
  document.getElementById("edit-title").textContent = title;
  fields.innerHTML = html;
  modal.hidden = false;

  const editType = document.getElementById("edit-item-type");
  if (editType) {
    const updateEditTypeFields = () => {
      const personal = editType.value === "personal";
      const price = document.getElementById("edit-price");
      const shipping = document.getElementById("edit-shipping");
      const priceField = document.getElementById("edit-price-field");
      const shippingField = document.getElementById("edit-shipping-field");
      const platformField = document.getElementById("edit-platform-field");
      price.disabled = personal;
      shipping.disabled = personal;
      price.required = !personal;
      if (personal) {
        price.value = "0";
        shipping.value = "0";
      }
      priceField.classList.toggle("field-disabled", personal);
      shippingField.classList.toggle("field-disabled", personal);
      platformField.hidden = personal;
      if (!personal) {
        const platform = document.getElementById("edit-platform");
        if (platform?.value === "Eigener Kleiderschrank") platform.value = "Vinted";
      }
    };
    editType.addEventListener("change", updateEditTypeFields);
    updateEditTypeFields();
  }

  // Foto-Steuerung (nur bei Artikeln)
  const fileInput = document.getElementById("edit-image");
  if (fileInput) {
    const preview = document.getElementById("edit-image-preview");
    const removeBtn = document.getElementById("edit-image-remove");

    fileInput.addEventListener("change", async () => {
      const file = fileInput.files[0];
      if (!file) return;
      try {
        editing.image = await compressImage(file);
        preview.src = editing.image;
        preview.hidden = false;
        removeBtn.hidden = false;
      } catch {
        fileInput.value = "";
        notify("Das Bild konnte nicht verarbeitet werden.");
      }
    });

    removeBtn.addEventListener("click", () => {
      editing.image = "";
      preview.removeAttribute("src");
      preview.hidden = true;
      removeBtn.hidden = true;
      fileInput.value = "";
    });
  }
}

document.getElementById("edit-form")?.addEventListener("submit", event => {
  event.preventDefault();
  if (!editing) return;

  const val = id => document.getElementById(id).value;
  const num = id => Number(val(id) || 0);

  if (editing.type === "item") {
    const item = getItem(editing.id);
    if (!item) return closeEdit();

    const name = val("edit-name").trim();
    const price = num("edit-price");
    const shipping = num("edit-shipping");

    if (!name || !Number.isFinite(price) || !Number.isFinite(shipping) || price < 0 || shipping < 0) {
      return notify("Bitte überprüfe deine Angaben.");
    }

    const personal = val("edit-item-type") === "personal";
    Object.assign(item, {
      name,
      brand: val("edit-brand").trim(),
      itemType: personal ? "personal" : "resale",
      price: personal ? 0 : price,
      shipping: personal ? 0 : shipping,
      cost: personal ? 0 : price + shipping,
      date: val("edit-date"),
      platform: personal ? "Eigener Kleiderschrank" : val("edit-platform"),
      expectedPrice: num("edit-expected-price"),
      barcode: val("edit-barcode").trim(),
      notes: val("edit-notes").trim()
    });

    if (editing.image !== undefined) { item.image = editing.image; item.images = editing.image ? [editing.image] : []; }
  }

  if (editing.type === "sale") {
    const sale = data.sales.find(s => s.id === editing.id);
    if (!sale) return closeEdit();

    const price = num("edit-price");
    const fees = num("edit-fees");
    const shipping = num("edit-shipping");
    const saleItem = getItem(sale.itemId);
    const sharePercent = itemType(saleItem) === "personal" ? num("edit-share-percent") : 100;

    if (![price, fees, shipping, sharePercent].every(Number.isFinite) || price < 0 || fees < 0 || shipping < 0 || sharePercent < 1 || sharePercent > 100) {
      return notify("Bitte überprüfe die Beträge.");
    }

    Object.assign(sale, {
      price,
      fees,
      shipping,
      mySharePercent: sharePercent,
      date: val("edit-date"),
      platform: val("edit-platform")
    });
  }

  if (editing.type === "expense") {
    const expense = data.expenses.find(e => e.id === editing.id);
    if (!expense) return closeEdit();

    const name = val("edit-name").trim();
    const amount = num("edit-amount");

    if (!name || !Number.isFinite(amount) || amount <= 0) {
      return notify("Bitte gültige Angaben machen.");
    }

    Object.assign(expense, {
      name,
      amount,
      category: val("edit-category"),
      date: val("edit-date")
    });
  }

  closeEdit();
  save();
  notify("Änderungen gespeichert! ✓");
});

document.getElementById("edit-cancel")?.addEventListener("click", closeEdit);

document.getElementById("edit-modal")?.addEventListener("click", event => {
  if (event.target.id === "edit-modal") closeEdit();
});

document.addEventListener("keydown", event => {
  if (event.key === "Escape" && editing) closeEdit();
});

// ============================================
// LÖSCHEN
// ============================================

function deleteEntry(type, id) {
  if (type === "expense") {
    if (!confirm("Diese Ausgabe wirklich löschen?")) return;
    data.expenses = data.expenses.filter(e => e.id !== id);
  }

  if (type === "sale") {
    const sale = data.sales.find(s => s.id === id);
    if (!sale) return;

    if (!confirm("Diesen Verkauf löschen? Der Artikel ist danach wieder im Lager verfügbar.")) return;

    data.sales = data.sales.filter(s => s.id !== id);
    const item = getItem(sale.itemId);
    if (item) item.status = "available";
  }

  if (type === "item") {
    const item = getItem(id);
    if (!item) return;

    const linked = data.sales.some(s => s.itemId === id);
    if (linked) {
      return notify("Dieser Artikel hat einen Verkauf in der Historie. Lösche zuerst den Verkauf, wenn du den Artikel entfernen möchtest.");
    }

    if (!confirm(`„${item.name}“ wirklich löschen?`)) return;
    data.items = data.items.filter(i => i.id !== id);
  }

  save();
  notify("Gelöscht.");
}

// Klicks auf „Bearbeiten“ und „Löschen“ in allen Tabellen
document.addEventListener("click", event => {
  const button = event.target.closest("[data-action]");
  if (!button) return;

  const { action, type, id } = button.dataset;
  if (action === "edit") openEdit(type, id);
  if (action === "delete") deleteEntry(type, id);
  if (action === "qr") openItemQR(id);
  if (action === "duplicate") duplicateItem(id);
  if (action === "view-item") openItemDetail(id);
});

document.addEventListener("change", event => {
  const control = event.target.closest('[data-action="stage"]');
  if (!control) return;
  const item = getItem(control.dataset.id);
  if (!item || item.status === "sold") return;
  item.listingStatus = control.value;
  save();
  notify("Artikelstatus aktualisiert.");
});

// ============================================
// LAGER: SUCHE UND FILTER
// ============================================

["inventory-search", "inventory-filter", "inventory-type-filter", "inventory-sort"].forEach(id => {
  const el = document.getElementById(id);
  if (!el) return;
  el.addEventListener("input", () => renderInventory());
  el.addEventListener("change", () => renderInventory());
});

let inventoryView = "grid";
document.getElementById("inventory-grid-view")?.addEventListener("click", () => {
  inventoryView = "grid";
  renderInventory();
});
document.getElementById("inventory-table-view")?.addEventListener("click", () => {
  inventoryView = "table";
  renderInventory();
});

// ============================================
// QR-CODES, ARTIKELDETAILS, DUPLIZIEREN
// ============================================
function openItemQR(id) {
  if (!qrEnabled()) return notify("Die QR-Code-Funktion ist in den Einstellungen deaktiviert.");
  const item = getItem(id); if (!item) return;
  const modal = document.getElementById("qr-modal");
  const host = document.getElementById("qr-code");
  host.innerHTML = "";
  const url = new URL(window.location.href); url.searchParams.set("item", id); url.hash = "";
  document.getElementById("qr-title").textContent = `QR-Code · ${item.name}`;
  document.getElementById("qr-description").textContent = "Beim Scannen wird dieser Artikel in StockProfit geöffnet. Auf anderen Geräten ist eine Anmeldung mit demselben Konto erforderlich.";
  if (window.QRCode) new QRCode(host, { text: url.toString(), width: 220, height: 220, correctLevel: QRCode.CorrectLevel.M });
  else host.textContent = "QR-Code-Bibliothek konnte nicht geladen werden. Bitte Internetverbindung prüfen.";
  modal.hidden = false;
}
function openItemDetail(id) {
  const item = getItem(id); if (!item) return;
  const sale = data.sales.find(s => s.itemId === id);
  const duration = sale ? Math.max(0, Math.round((new Date(sale.date) - new Date(item.date)) / 86400000)) : null;
  document.getElementById("item-detail-content").innerHTML = `<h3>${escapeHTML(item.name)}</h3><p>${escapeHTML(item.brand || "")}</p>${(item.images?.length ? item.images : (item.image ? [item.image] : [])).map(src => `<img class="detail-image" src="${escapeHTML(src)}" alt="">`).join("")}<p><b>Status:</b> ${escapeHTML(stageLabel(item))}</p><p><b>Einkauf:</b> ${formatDate(item.date)} · ${money(item.cost || 0)}</p><p><b>Erwarteter Verkauf:</b> ${money(item.expectedPrice || 0)}</p>${sale ? `<p><b>Verkauft am:</b> ${formatDate(sale.date)} · Dauer: ${duration} Tage</p>` : ""}<p>${escapeHTML(item.notes || "Keine Notizen")}</p><p><b>Barcode:</b> ${escapeHTML(item.barcode || "–")}</p>`;
  document.getElementById("item-detail-modal").hidden = false;
}
function duplicateItem(id) {
  const item = getItem(id); if (!item) return;
  if (isGuest && Number(localStorage.getItem(GUEST_COUNT_KEY) || 0) >= GUEST_LIMIT) return notify("Gastlimit erreicht. Melde dich an, um weitere Listings anzulegen.");
  const copy = { ...item, id: crypto.randomUUID(), name: `${item.name} (Kopie)`, status: "available", listingStatus: "eingelagert", images: [...(item.images || (item.image ? [item.image] : []))] };
  delete copy.createdAt; data.items.push(copy);
  if (isGuest) localStorage.setItem(GUEST_COUNT_KEY, String(Number(localStorage.getItem(GUEST_COUNT_KEY) || 0) + 1));
  save(); notify("Artikel dupliziert.");
}
document.querySelectorAll("[data-close-modal]").forEach(button => button.addEventListener("click", () => { const el = document.getElementById(button.dataset.closeModal); if (el) el.hidden = true; }));
document.getElementById("qr-print")?.addEventListener("click", () => { const html = document.getElementById("qr-code").innerHTML; const win = window.open("", "_blank", "width=420,height=520"); if (!win) return notify("Pop-up wurde blockiert."); win.document.write(`<html><body style="font-family:Arial;text-align:center;padding:30px"><h2>${escapeHTML(document.getElementById("qr-title").textContent)}</h2>${html}</body></html>`); win.document.close(); win.print(); });

// ============================================
// TABELLEN
// ============================================

function tableOrEmpty(headers, rows, message) {
  if (!rows.length) {
    return `<div class="empty">${message}</div>`;
  }

  return `
    <table>
      <thead>
        <tr>${headers.map(h => `<th>${h}</th>`).join("")}</tr>
      </thead>
      <tbody>${rows.join("")}</tbody>
    </table>
  `;
}

// ============================================
// DASHBOARD
// ============================================

function renderDashboard() {
  const revenue = data.sales.reduce(
    (sum, sale) => sum + sale.price, 0
  );

  const salesProfit = data.sales.reduce((sum, sale) => {
    const item = getItem(sale.itemId);
    return sum + (item ? profit(sale, item) : 0);
  }, 0);

  const expenses = data.expenses.reduce(
    (sum, e) => sum + e.amount, 0
  );

  document.getElementById("total-revenue").textContent =
    money(revenue);

  document.getElementById("total-profit").textContent =
    money(totalResult());

  document.getElementById("total-sales").textContent =
    data.sales.length;

  document.getElementById("total-stock").textContent =
    data.items.filter(i => i.status === "available").length;

  const recent = [...data.sales]
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, 5);

  document.getElementById("recent-sales").innerHTML =
    tableOrEmpty(
      ["Artikel", "Datum", "Umsatz", "Gewinn"],
      recent.map(sale => {
        const item = getItem(sale.itemId);
        const result = item ? profit(sale, item) : 0;

        return `
          <tr>
            <td>${itemCell(item)}</td>
            <td>${formatDate(sale.date)}</td>
            <td>${money(sale.price)}</td>
            <td class="${result >= 0 ? "positive" : "negative"}">
              ${money(result)}
            </td>
          </tr>
        `;
      }),
      "Noch keine Verkäufe vorhanden."
    );

  renderDashboardReminders();
  renderForecastAndGoal();
}

function renderForecastAndGoal() {
  const open = data.items.filter(i => i.status !== "sold");
  const forecast = open.reduce((sum, item) => sum + Math.max(0, Number(item.expectedPrice || 0) - Number(item.cost || 0)), 0);
  const forecastEl = document.getElementById("forecast-value"); if (forecastEl) forecastEl.textContent = money(forecast);
  const expectedCount = open.filter(i => Number(i.expectedPrice || 0) > 0).length;
  const note = document.getElementById("forecast-note"); if (note) note.textContent = `${expectedCount} von ${open.length} offenen Artikeln mit Verkaufspreis kalkuliert.`;
  const goal = Number(localStorage.getItem(`stockprofit_month_goal_${currentUser?.id || "guest"}`) || 0);
  const input = document.getElementById("monthly-goal-input"); if (input && document.activeElement !== input) input.value = goal || "";
  const monthProfit = totalResult(today().slice(0,7));
  const percent = goal > 0 ? Math.max(0, Math.min(100, monthProfit / goal * 100)) : 0;
  const text = document.getElementById("goal-progress-text"); if (text) text.textContent = `${Math.round(percent)} %`;
  const bar = document.getElementById("goal-progress-bar"); if (bar) bar.style.width = `${percent}%`;
  const goalNote = document.getElementById("goal-progress-note"); if (goalNote) goalNote.textContent = goal ? `${money(monthProfit)} von ${money(goal)} Monatsziel erreicht.` : "Lege dein Monatsziel fest.";
  updateGuestCounter();
}

document.getElementById("monthly-goal-input")?.addEventListener("change", event => { const value = Math.max(0, Number(event.target.value || 0)); localStorage.setItem(`stockprofit_month_goal_${currentUser?.id || "guest"}`, String(value)); renderForecastAndGoal(); });
["widget-forecast", "widget-goal"].forEach(id => document.getElementById(id)?.addEventListener("change", () => { localStorage.setItem(`stockprofit_${id}`, document.getElementById(id).checked ? "1" : "0"); applyDashboardWidgets(); }));
function applyDashboardWidgets() { const a = document.getElementById("forecast-widget"), b = document.getElementById("goal-widget"); if (a) a.hidden = localStorage.getItem("stockprofit_widget-forecast") === "0"; if (b) b.hidden = localStorage.getItem("stockprofit_widget-goal") === "0"; }
document.getElementById("export-pdf")?.addEventListener("click", () => window.print());
document.getElementById("show-legal")?.addEventListener("click", () => { document.getElementById("legal-modal").hidden = false; });
document.getElementById("stats-period")?.addEventListener("change", renderExtraAnalytics);

function renderExtraAnalytics() {
  const period = document.getElementById("stats-period")?.value || "all";
  const cutoff = new Date(); if (period === "month") cutoff.setDate(1); else if (period === "year") cutoff.setMonth(0,1); else if (period === "90") cutoff.setDate(cutoff.getDate()-90);
  const sales = data.sales.filter(s => period === "all" || new Date(s.date + "T12:00:00") >= cutoff);
  const aggregate = keyFn => { const map = new Map(); sales.forEach(s => { const item = getItem(s.itemId); if (!item) return; const key = keyFn(s,item) || "Unbekannt"; map.set(key,(map.get(key)||0)+profit(s,item)); }); return [...map.entries()].sort((a,b)=>b[1]-a[1]); };
  const renderList = (id, rows) => { const el=document.getElementById(id); if (el) el.innerHTML = rows.length ? rows.slice(0,6).map(([k,v])=>`<div class="analytics-row"><span>${escapeHTML(k)}</span><strong>${money(v)}</strong></div>`).join("") : "<small>Noch keine Daten.</small>"; };
  renderList("brand-stats", aggregate((s,i)=>i.brand || "Ohne Marke")); renderList("platform-stats", aggregate(s=>s.platform || "Sonstige"));
  const top = aggregate((s,i)=>i.name); renderList("best-item-stats", top.slice(0,3));
  const durations = sales.map(s=>{const i=getItem(s.itemId); return i ? Math.max(0,Math.round((new Date(s.date)-new Date(i.date))/86400000)) : null;}).filter(x=>x!==null);
  const el=document.getElementById("duration-stats"); if(el) el.innerHTML=durations.length ? `<div class="analytics-row"><span>Durchschnittliche Verkaufsdauer</span><strong>${Math.round(durations.reduce((a,b)=>a+b,0)/durations.length)} Tage</strong></div><div class="analytics-row"><span>Schnellster Verkauf</span><strong>${Math.min(...durations)} Tage</strong></div>` : "<small>Noch keine Verkäufe.</small>";
}

function renderDashboardReminders() {
  const host = document.getElementById("dashboard-reminders");
  if (!host) return;
  const daysLimit = Number(localStorage.getItem("stockprofit_reminder_days") || 30);
  const now = new Date();
  const reminders = data.items.filter(item => item.status !== "sold").map(item => {
    const age = Math.floor((now - new Date((item.date || today()) + "T12:00:00")) / 86400000);
    const stage = listingStage(item);
    const hasExplicitStage = LISTING_STAGES.some(([value]) => value === item?.listingStatus);
    // Alte Artikel ohne listingStatus nicht fälschlich als "nicht fotografiert" einstufen.
    if (hasExplicitStage && (stage === "eingelagert" || stage === "wird_fotografiert") && age >= 3) {
      return { item, age, text: "Noch nicht online gestellt", priority: age >= daysLimit ? 0 : 1 };
    }
    if (age >= daysLimit && (!hasExplicitStage || stage === "online")) return { item, age, text: `Seit ${age} Tagen im Bestand – Verkauf prüfen`, priority: 2 };
    if (age >= daysLimit && stage === "reserviert") return { item, age, text: `Seit ${age} Tagen reserviert – Status prüfen`, priority: 1 };
    return null;
  }).filter(Boolean).sort((a,b) => a.priority - b.priority || b.age - a.age).slice(0, 6);
  document.getElementById("reminder-count").textContent = reminders.length;
  host.innerHTML = reminders.length ? reminders.map(r => `
    <div class="reminder-row"><div><strong>${escapeHTML(r.item.name)}</strong><small>${escapeHTML(r.text)} · ${r.age} Tage</small></div><button class="row-btn" type="button" data-action="edit" data-type="item" data-id="${escapeHTML(r.item.id)}">Ansehen</button></div>
  `).join("") : '<p>Alles im Blick – aktuell keine Erinnerungen. 🎉</p>';
}

// ============================================
// LAGERBESTAND
// ============================================

function renderInventory() {
  const query = (document.getElementById("inventory-search")?.value || "")
    .trim()
    .toLowerCase();
  const filter = document.getElementById("inventory-filter")?.value || "all";
  const typeFilter = document.getElementById("inventory-type-filter")?.value || "all";
  const sort = document.getElementById("inventory-sort")?.value || "newest";

  const items = [...data.items]
    .filter(item => filter === "all" || (filter === "sold" ? item.status === "sold" : item.status !== "sold"))
    .filter(item => typeFilter === "all" || itemType(item) === typeFilter)
    .filter(item =>
      !query ||
      `${item.name} ${item.brand || ""}`.toLowerCase().includes(query)
    );

  items.sort((a, b) => {
    if (sort === "oldest") return String(a.date || "").localeCompare(String(b.date || ""));
    if (sort === "price-high") return Number(b.cost || 0) - Number(a.cost || 0);
    if (sort === "price-low") return Number(a.cost || 0) - Number(b.cost || 0);
    if (sort === "name") return String(a.name || "").localeCompare(String(b.name || ""), "de");
    return String(b.date || "").localeCompare(String(a.date || ""));
  });

  const emptyMessage = data.items.length
    ? "Keine passenden Artikel gefunden."
    : "Dein Bestand ist noch leer. Füge deinen ersten Artikel hinzu.";

  const stageOptions = item => {
    if (item.status === "sold") return '<option value="sold" selected>Verkauft</option>';
    return LISTING_STAGES.map(([value, label]) =>
      `<option value="${value}" ${listingStage(item) === value ? "selected" : ""}>${label}</option>`
    ).join("");
  };

  const grid = document.getElementById("inventory-grid");
  const table = document.getElementById("inventory-table");
  const gridButton = document.getElementById("inventory-grid-view");
  const tableButton = document.getElementById("inventory-table-view");

  if (grid) {
    grid.hidden = inventoryView !== "grid";
    grid.innerHTML = items.length ? items.map(item => `
      <article class="inventory-card">
        <div class="inventory-card-image">
          ${item.image
            ? `<img data-action="view-item" data-id="${escapeHTML(item.id)}" src="${escapeHTML(item.image)}" alt="${escapeHTML(item.name || "Artikel")}">`
            : `<div class="inventory-image-placeholder">▣<span>Kein Foto</span></div>`}
          <span class="inventory-type-tag ${itemType(item) === "personal" ? "personal" : ""}">
            ${ITEM_TYPE_LABELS[itemType(item)]}
          </span>
        </div>
        <div class="inventory-card-body">
          <div class="inventory-card-heading">
            <div><h3>${escapeHTML(item.name || "Unbekannt")}</h3><p>${escapeHTML(item.brand || "Keine Marke angegeben")}</p></div>
            <strong>${money(item.cost || 0)}</strong>
          </div>
          <div class="inventory-meta">
            <span>${escapeHTML(itemType(item) === "personal" ? "Eigener Besitz" : (item.platform || "Plattform unbekannt"))}</span>
            <span>${formatDate(item.date)}</span>
          </div>
          <label class="card-status-label">Artikelstatus
            <select data-action="stage" data-id="${escapeHTML(item.id)}" ${item.status === "sold" ? "disabled" : ""}>
              ${stageOptions(item)}
            </select>
          </label>
          <div class="inventory-card-actions">
            <button class="row-btn" data-action="edit" data-type="item" data-id="${escapeHTML(item.id)}">Bearbeiten</button>
            <button class="row-btn" data-action="qr" data-id="${escapeHTML(item.id)}" ${qrEnabled() ? "" : "hidden"}>QR</button>
            <button class="row-btn" data-action="duplicate" data-id="${escapeHTML(item.id)}">Duplizieren</button>
            <button class="row-btn danger" data-action="delete" data-type="item" data-id="${escapeHTML(item.id)}">Löschen</button>
          </div>
        </div>
      </article>
    `).join("") : `<div class="empty inventory-empty">${emptyMessage}</div>`;
  }

  if (table) {
    table.hidden = inventoryView !== "table";
    table.innerHTML = tableOrEmpty(
      ["Artikel", "Artikelart", "Einkaufskosten", "Plattform / Herkunft", "Datum", "Status", ""],
      items.map(item => `
        <tr>
          <td>${itemCell(item, item.brand)}</td>
          <td>${ITEM_TYPE_LABELS[itemType(item)]}</td>
          <td>${money(item.cost || 0)}</td>
          <td>${escapeHTML(itemType(item) === "personal" ? "Eigener Kleiderschrank" : (item.platform || "–"))}</td>
          <td>${formatDate(item.date)}</td>
          <td>
            <select class="table-stage-select" data-action="stage" data-id="${escapeHTML(item.id)}" ${item.status === "sold" ? "disabled" : ""}>
              ${stageOptions(item)}
            </select>
          </td>
          ${actionButtons("item", item.id)}
        </tr>
      `),
      emptyMessage
    );
  }

  gridButton?.classList.toggle("active", inventoryView === "grid");
  tableButton?.classList.toggle("active", inventoryView === "table");
}

// ============================================
// EINKAUFSÜBERSICHT
// ============================================

function renderPurchases() {
  document.getElementById("purchases-table").innerHTML =
    tableOrEmpty(
      ["Artikel", "Artikelart", "Kaufpreis", "Versand", "Gesamt", "Datum", ""],
      [...data.items]
        .sort((a, b) => b.date.localeCompare(a.date))
        .map(item => `
          <tr>
            <td>${itemCell(item, item.brand)}</td>
            <td>${ITEM_TYPE_LABELS[itemType(item)]}</td>
            <td>${money(item.price || 0)}</td>
            <td>${money(item.shipping || 0)}</td>
            <td>${money(item.cost || 0)}</td>
            <td>${formatDate(item.date)}</td>
            ${actionButtons("item", item.id)}
          </tr>
        `),
      "Noch keine Einkäufe eingetragen."
    );
}

// ============================================
// VERKAUFSÜBERSICHT
// ============================================

function renderSales() {
  document.getElementById("sales-table").innerHTML =
    tableOrEmpty(
      ["Artikel", "Verkaufspreis", "Gebühren", "Versand", "Gewinn", "Datum", "Verkaufsdauer", ""],
      [...data.sales]
        .sort((a, b) => b.date.localeCompare(a.date))
        .map(sale => {
          const item = getItem(sale.itemId);
          const result = item ? profit(sale, item) : 0;

          return `
            <tr>
              <td>${itemCell(item)}</td>
              <td>${money(sale.price)}</td>
              <td>${money(sale.fees)}</td>
              <td>${money(sale.shipping)}</td>
              <td class="${result >= 0 ? "positive" : "negative"}">
                ${money(result)}
              </td>
              <td>${formatDate(sale.date)}</td>
              <td>${item?.date ? `${Math.max(0, Math.round((new Date(sale.date) - new Date(item.date)) / 86400000))} Tage` : "–"}</td>
              ${actionButtons("sale", sale.id)}
            </tr>
          `;
        }),
      "Noch keine Verkäufe eingetragen."
    );
}

// ============================================
// ARTIKELAUSWAHL FÜR VERKAUF
// ============================================

function renderSaleOptions() {
  const select = document.getElementById("sale-item");
  const previous = select.value;

  const available = data.items.filter(
    item => item.status === "available"
  );

  select.innerHTML =
    `<option value="">Artikel auswählen ...</option>` +
    available.map(item => `
      <option value="${item.id}">
        ${escapeHTML(item.name)} – ${money(item.cost)}
      </option>
    `).join("");

  if (available.some(item => item.id === previous)) {
    select.value = previous;
  }

  updateSalePreview();
}

// ============================================
// AUSGABENÜBERSICHT
// ============================================

function renderExpenses() {
  document.getElementById("expenses-table").innerHTML =
    tableOrEmpty(
      ["Beschreibung", "Kategorie", "Betrag", "Datum", ""],
      [...data.expenses]
        .sort((a, b) => b.date.localeCompare(a.date))
        .map(e => `
          <tr>
            <td>${escapeHTML(e.name)}</td>
            <td>${escapeHTML(e.category)}</td>
            <td class="negative">${money(e.amount)}</td>
            <td>${formatDate(e.date)}</td>
            ${actionButtons("expense", e.id)}
          </tr>
        `),
      "Noch keine zusätzlichen Ausgaben."
    );
}

// ============================================
// STATISTIKEN
// ============================================

function renderStatistics() {
  const revenue = data.sales.reduce(
    (sum, s) => sum + Number(s.price || 0), 0
  );

  const purchaseCosts = data.items.reduce(
    (sum, i) => sum + Number(i.cost || 0), 0
  );

  const expenses = data.expenses.reduce(
    (sum, e) => sum + e.amount, 0
  );

   const result = totalResult();

  document.getElementById("stats-revenue").textContent =
    money(revenue);

  document.getElementById("stats-profit").textContent =
    money(result);

  document.getElementById("stats-purchases").textContent =
    money(purchaseCosts);

  document.getElementById("stats-expenses").textContent =
    money(expenses);

  let resaleMoney = 0;
  let personalMoney = 0;
  let parentsMoney = 0;
  data.sales.forEach(sale => {
    const item = getItem(sale.itemId);
    if (!item) return;
    const net = Number(sale.price || 0) - Number(sale.fees || 0) - Number(sale.shipping || 0);
    if (itemType(item) === "personal") {
      const share = saleSharePercent(sale, item) / 100;
      personalMoney += net * share;
      parentsMoney += net * (1 - share);
    } else {
      resaleMoney += profit(sale, item);
    }
  });
  document.getElementById("stats-resale-money").textContent = money(resaleMoney);
  document.getElementById("stats-personal-money").textContent = money(personalMoney);
  document.getElementById("stats-parents-money").textContent = money(parentsMoney);

  const months = [];

  for (let offset = 5; offset >= 0; offset--) {
    const date = new Date();
    date.setDate(1);
    date.setMonth(date.getMonth() - offset);

    const key = [
      date.getFullYear(),
      String(date.getMonth() + 1).padStart(2, "0")
    ].join("-");
    const monthProfit = totalResult(key);

    months.push({
      name: date.toLocaleDateString(({ de: "de-DE", en: "en-GB", fr: "fr-FR", es: "es-ES", tr: "tr-TR" })[selectedLanguage()] || "de-DE", {
        month: "short"
      }),
      amount: monthProfit
    });
  }

  const max = Math.max(
    1,
    ...months.map(m => Math.abs(m.amount))
  );

  document.getElementById("monthly-stats").innerHTML =
    `<div class="bar-list">
      ${months.map(m => `
        <div class="bar-row">
          <span>${m.name}</span>
          <div class="bar-track">
            <div class="bar-fill"
              style="width:${Math.abs(m.amount) / max * 100}%">
            </div>
          </div>
          <strong class="${m.amount < 0 ? "negative" : "positive"}">
            ${money(m.amount)}
          </strong>
        </div>
      `).join("")}
    </div>`;
  renderExtraAnalytics();
}

// ============================================
// ALLES AKTUALISIEREN
// ============================================

function renderAll() {
  renderDashboard();
  renderInventory();
  renderPurchases();
  renderSaleOptions();
  renderSales();
  renderExpenses();
  renderStatistics();
  applyLanguage();
}

// ============================================
// DATENSICHERUNG & CSV-EXPORT
// ============================================
function downloadFile(filename, content, type) {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = filename; a.style.display = "none";
  document.body.appendChild(a);   // nötig für Firefox, Safari und Handys
  a.click();
  setTimeout(() => { a.remove(); URL.revokeObjectURL(url); }, 2000);
}

function exportBackup() {
  const backup = { app: "StockProfit", version: 1, exportedAt: new Date().toISOString(), data };
  downloadFile(`StockProfit-Backup-${today()}.json`, JSON.stringify(backup, null, 2), "application/json;charset=utf-8");
  notify("Backup wurde heruntergeladen.");
}

function csvCell(value) {
  const text = String(value ?? "");
  return `"${text.replace(/"/g, '""')}"`;
}
function exportCSV() {
  const rows = [
    { name: "Artikel", headers: ["ID","Name","Marke","Artikelart","Einkaufspreis","Versand","Gesamtkosten","Datum","Plattform","Status"], data: data.items.map(i => [i.id,i.name,i.brand,itemType(i),i.price,i.shipping,i.cost,i.date,i.platform,i.status]) },
    { name: "Verkaeufe", headers: ["ID","Artikel-ID","Verkaufspreis","Gebuehren","Versand","Eigener Anteil Prozent","Datum","Plattform"], data: data.sales.map(s => [s.id,s.itemId,s.price,s.fees,s.shipping,s.mySharePercent ?? 100,s.date,s.platform]) },
    { name: "Ausgaben", headers: ["ID","Beschreibung","Kategorie","Betrag","Datum"], data: data.expenses.map(e => [e.id,e.name,e.category,e.amount,e.date]) }
  ];
  rows.forEach((group, index) => {
    const csv = "\uFEFF" + [group.headers, ...group.data].map(row => row.map(csvCell).join(";")).join("\r\n");
    // nacheinander starten, sonst blockieren Browser mehrere Downloads auf einmal
    setTimeout(() => downloadFile(`StockProfit-${group.name}-${today()}.csv`, csv, "text/csv;charset=utf-8"), index * 600);
  });
  notify("Drei CSV-Dateien wurden exportiert.");
}

async function importBackup(file) {
  if (!file) return;
  try {
    const parsed = JSON.parse(await file.text());
    const incoming = normalizeData(parsed.data || parsed);
    if (!confirm("Das Backup wird mit deinen vorhandenen Daten zusammengeführt. Bestehende Einträge werden nicht überschrieben. Fortfahren?")) return;
    const merge = (current, added) => {
      const ids = new Set(current.map(x => x.id));
      const fresh = added.filter(x => x && x.id && !ids.has(x.id));
      return [...current, ...fresh];
    };
    data.items = merge(data.items, incoming.items);
    data.sales = merge(data.sales, incoming.sales);
    data.expenses = merge(data.expenses, incoming.expenses);
    await save();
    notify("Backup sicher zusammengeführt. Vorhandene Einträge blieben erhalten.");
  } catch (error) {
    console.error(error);
    notify("Backup konnte nicht gelesen werden.");
  } finally {
    const input = document.getElementById("import-backup");
    if (input) input.value = "";
  }
}

document.getElementById("export-backup")?.addEventListener("click", exportBackup);
document.getElementById("export-csv")?.addEventListener("click", exportCSV);
document.getElementById("import-backup")?.addEventListener("change", e => importBackup(e.target.files?.[0]));
document.getElementById("reminder-days")?.addEventListener("change", e => {
  localStorage.setItem("stockprofit_reminder_days", e.target.value);
  renderDashboardReminders();
});
const qrSetting = document.getElementById("qr-enabled");
if (qrSetting) {
  qrSetting.checked = qrEnabled();
  qrSetting.addEventListener("change", () => {
    setQREnabled(qrSetting.checked);
    notify(qrSetting.checked ? "QR-Codes aktiviert." : "QR-Codes deaktiviert.");
    renderInventory();
  });
}

// Konto vollständig löschen: Die eigentliche Auth-User-Löschung läuft serverseitig
// über die Supabase Edge Function, niemals mit einem Service-Role-Key im Browser.
document.getElementById("delete-account-button")?.addEventListener("click", async () => {
  if (isGuest || !currentUser) return notify("Für den Gastmodus gibt es kein Konto zu löschen.");
  const first = confirm("Möchtest du dein StockProfit-Konto wirklich dauerhaft löschen? Alle Cloud-Daten und Support-Anfragen dieses Kontos werden gelöscht. Dieser Vorgang kann nicht rückgängig gemacht werden.");
  if (!first) return;
  const second = prompt('Zur Bestätigung bitte „KONTO LÖSCHEN“ eingeben:');
  if (second !== "KONTO LÖSCHEN") return notify("Löschung abgebrochen.");
  const button = document.getElementById("delete-account-button");
  button.disabled = true;
  button.textContent = "Konto wird gelöscht …";
  try {
    const { error } = await supabaseClient.functions.invoke("delete-account");
    if (error) throw error;
    localStorage.removeItem(cacheKey(currentUser.id));
    localStorage.removeItem(`stockprofit_qr_enabled_${currentUser.id}`);
    localStorage.removeItem(`stockprofit_language_${currentUser.id}`);
    await supabaseClient.auth.signOut();
    notify("Dein Konto wurde gelöscht.");
  } catch (error) {
    console.error("Konto-Löschung fehlgeschlagen:", error);
    notify("Konto konnte nicht gelöscht werden. Bitte prüfe, ob die Edge Function eingerichtet ist.");
  } finally {
    button.disabled = false;
    button.textContent = "Konto dauerhaft löschen";
  }
});

// ============================================
// SUPPORT – Tickets werden getrennt und nutzerbezogen in Supabase gespeichert.
// Die SQL-Datei im ZIP richtet Tabelle und Zugriffsregeln ein.
// ============================================
function isStockProfitAdmin() {
  return !!currentUser && currentUser.id === STOCKPROFIT_ADMIN_UID;
}

async function loadSupportTickets() {
  const host = document.getElementById("support-tickets");
  if (!host || !currentUser) return;
  const adminPanel = document.getElementById("support-admin-panel");
  if (adminPanel) adminPanel.hidden = !isStockProfitAdmin();
  host.innerHTML = "<p>Support-Anfragen werden geladen …</p>";
  const { data: tickets, error } = await supabaseClient.from("support_requests")
    .select("id,category,subject,message,screenshot_data,status,admin_reply,created_at,user_id")
    .eq("user_id", currentUser.id).order("created_at", { ascending: false });
  if (error) {
    console.error("Support konnte nicht geladen werden:", error);
    host.innerHTML = '<p>Support konnte nicht geladen werden.</p><p>Technische Meldung: ' + escapeHTML(error.message || error.code || "unbekannt") + '</p>';
  } else if (!tickets?.length) {
    host.innerHTML = "<p>Noch keine Anfragen vorhanden.</p>";
  } else {
    host.innerHTML = tickets.map(t => `
      <article class="support-ticket">
        <div class="support-ticket-head"><div><span class="ticket-category">${escapeHTML(t.category)}</span><h4>${escapeHTML(t.subject)}</h4><small>${formatDate(String(t.created_at || "").slice(0,10))}</small></div><span class="ticket-status">${escapeHTML(t.status || "Offen")}</span></div>
        <p>${escapeHTML(t.message)}</p>
        ${t.screenshot_data ? `<img class="ticket-shot" src="${escapeHTML(t.screenshot_data)}" alt="Screenshot">` : ""}
        ${t.admin_reply ? `<div class="support-reply"><strong>Antwort von StockProfit Support</strong><p>${escapeHTML(t.admin_reply)}</p></div>` : '<small>Wir haben deine Anfrage erhalten. Eine Antwort erscheint hier.</small>'}
      </article>`).join("");
  }
  if (isStockProfitAdmin()) await loadAdminSupportTickets();
  applyLanguage();
}

async function loadAdminSupportTickets() {
  const host = document.getElementById("admin-support-tickets");
  if (!host || !isStockProfitAdmin()) return;
  host.innerHTML = "<p>Alle Support-Anfragen werden geladen …</p>";
  const { data: tickets, error } = await supabaseClient.from("support_requests")
    .select("id,user_id,category,subject,message,screenshot_data,status,admin_reply,created_at")
    .order("created_at", { ascending: false });
  if (error) {
    console.error("Admin-Support konnte nicht geladen werden:", error);
    host.innerHTML = `<p>Admin-Support konnte nicht geladen werden: ${escapeHTML(error.message || error.code || "unbekannter Fehler")}</p>`;
    return;
  }
  if (!tickets?.length) { host.innerHTML = "<p>Noch keine Support-Anfragen vorhanden.</p>"; return; }
  host.innerHTML = tickets.map(t => {
    const status = t.status || "Offen";
    const statusClass = status === "Gelöst" ? "resolved" : status === "In Bearbeitung" ? "progress" : "open";
    return `
    <details class="admin-ticket-compact" data-ticket-id="${escapeHTML(t.id)}">
      <summary class="admin-ticket-summary">
        <span class="admin-ticket-summary-main">
          <strong>${escapeHTML(t.subject)}</strong>
          <small>${escapeHTML(t.category)} · ${formatDate(String(t.created_at || "").slice(0,10))}</small>
        </span>
        <span class="ticket-status status-${statusClass}">${escapeHTML(status)}</span>
        <span class="admin-ticket-chevron" aria-hidden="true">⌄</span>
      </summary>
      <div class="admin-ticket-content">
        <small class="admin-ticket-user">Nutzer-ID: ${escapeHTML(t.user_id)}</small>
        <p>${escapeHTML(t.message)}</p>
        ${t.screenshot_data ? `<img class="ticket-shot" src="${escapeHTML(t.screenshot_data)}" alt="Screenshot des Nutzers">` : ""}
        <label>Status<select class="admin-ticket-status"><option ${status === "Offen" ? "selected" : ""}>Offen</option><option ${status === "In Bearbeitung" ? "selected" : ""}>In Bearbeitung</option><option ${status === "Gelöst" ? "selected" : ""}>Gelöst</option></select></label>
        <label>Deine Antwort<textarea class="admin-ticket-reply" rows="3" maxlength="5000" placeholder="Antwort an den Nutzer …">${escapeHTML(t.admin_reply || "")}</textarea></label>
        <button class="primary admin-ticket-save" type="button">Antwort und Status speichern</button>
      </div>
    </details>`;
  }).join("");
}

async function saveAdminTicket(button) {
  if (!isStockProfitAdmin()) return notify("Keine Berechtigung für die Support-Verwaltung.");
  const card = button.closest(".admin-ticket-compact");
  const id = card?.dataset.ticketId;
  if (!id) return;
  button.disabled = true;
  const status = card.querySelector(".admin-ticket-status").value;
  const admin_reply = card.querySelector(".admin-ticket-reply").value.trim();
  const { error } = await supabaseClient.from("support_requests")
    .update({ status, admin_reply }).eq("id", id);
  button.disabled = false;
  if (error) {
    console.error("Support-Antwort konnte nicht gespeichert werden:", error);
    return notify("Speichern fehlgeschlagen: " + (error.message || "unbekannter Fehler"));
  }
  notify("Support-Antwort wurde gespeichert.");
  await loadAdminSupportTickets();
}

document.getElementById("admin-support-tickets")?.addEventListener("click", event => {
  const button = event.target.closest(".admin-ticket-save");
  if (button) saveAdminTicket(button);
});

document.getElementById("support-form")?.addEventListener("submit", async event => {
  event.preventDefault();
  if (!currentUser || !cloudReady) return notify("Bitte melde dich an und prüfe deine Cloud-Verbindung.");
  const button = event.target.querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    const file = document.getElementById("support-screenshot").files?.[0];
    const screenshot = file ? await compressImage(file, 900, 0.62) : null;
    const ticket = {
      user_id: currentUser.id,
      category: document.getElementById("support-category").value,
      subject: document.getElementById("support-subject").value.trim(),
      message: document.getElementById("support-message").value.trim(),
      screenshot_data: screenshot
    };
    const { error } = await supabaseClient.from("support_requests").insert(ticket);
    if (error) throw error;
    event.target.reset();
    notify("Deine Support-Anfrage wurde gesendet.");
    await loadSupportTickets();
  } catch (error) {
    console.error(error);
    notify("Senden fehlgeschlagen: " + (error?.message || "unbekannter Fehler"));
  } finally { button.disabled = false; }
});
document.getElementById("refresh-support")?.addEventListener("click", loadSupportTickets);
document.getElementById("refresh-admin-support")?.addEventListener("click", loadAdminSupportTickets);

// ============================================
// SPRACHEN – speichert die Auswahl lokal pro angemeldetem Konto.
// ============================================
const translations = {
  en: {
    "Dashboard":"Dashboard","Lagerbestand":"Inventory","Einkäufe":"Purchases","Verkäufe":"Sales","Ausgaben":"Expenses","Statistiken":"Statistics","Support":"Support","Einstellungen":"Settings",
    "Willkommen zurück! 👋":"Welcome back! 👋","Hier ist die Übersicht deines Reselling-Business.":"Here is your reselling business overview.","Artikel hinzufügen":"Add item","Gesamtumsatz":"Total revenue","Nettogewinn":"Net profit","Verkäufe":"Sales","Lagerbestand":"Inventory","Letzte Verkäufe":"Recent sales","Deine zuletzt verkauften Artikel":"Your latest sold items","Alle ansehen →":"View all →","Schnellzugriff":"Quick actions","Was möchtest du machen?":"What would you like to do?","Einkauf erfassen":"Record purchase","Neuen Artikel hinzufügen":"Add a new item","Verkauf eintragen":"Record sale","Verkauf dokumentieren":"Record a sale","Ausgabe eintragen":"Record expense","Weitere Kosten erfassen":"Record other costs",
    "Erinnerungen":"Reminders","Artikel, um die du dich kümmern könntest":"Items that may need your attention","Dein Lager":"Your inventory","Einkäufe":"Purchases","Statistiken":"Statistics","Analysiere deine bisherigen Ergebnisse.":"Review your results.","Gesamtgewinn":"Total profit","Gesamteinkäufe":"Total purchases","Sonstige Ausgaben":"Other expenses","Gewinn pro Monat":"Profit per month","Deine Geldübersicht":"Your money overview","Geld durch Reselling":"Money from reselling","Geld durch Kleiderschrank":"Money from personal wardrobe","Geld für deine Eltern":"Money for your parents","Anzeigesprache":"Display language","Datensicherung & Export":"Backup & export","Backup herunterladen (JSON)":"Download backup (JSON)","Tabellen als CSV exportieren":"Export tables as CSV","Neue Support-Anfrage":"New support request","Fehler melden":"Report a bug","Verbesserung vorschlagen":"Suggest an improvement","Frage stellen":"Ask a question","Beschreibung":"Description","Screenshot (optional)":"Screenshot (optional)","Anfrage senden":"Send request","Meine Support-Anfragen":"My support requests"
  },
  fr: {"Dashboard":"Tableau de bord","Lagerbestand":"Inventaire","Einkäufe":"Achats","Verkäufe":"Ventes","Ausgaben":"Dépenses","Statistiken":"Statistiques","Support":"Assistance","Einstellungen":"Paramètres","Erinnerungen":"Rappels","Deine Geldübersicht":"Votre aperçu financier","Geld durch Reselling":"Revenus de revente","Geld durch Kleiderschrank":"Revenus des vêtements personnels","Geld für deine Eltern":"Part de vos parents","Anzeigesprache":"Langue d’affichage","Datensicherung & Export":"Sauvegarde et export","Neue Support-Anfrage":"Nouvelle demande d’assistance","Anfrage senden":"Envoyer la demande"},
  es: {"Dashboard":"Panel","Lagerbestand":"Inventario","Einkäufe":"Compras","Verkäufe":"Ventas","Ausgaben":"Gastos","Statistiken":"Estadísticas","Support":"Soporte","Einstellungen":"Ajustes","Erinnerungen":"Recordatorios","Deine Geldübersicht":"Resumen de dinero","Geld durch Reselling":"Ganancias de reventa","Geld durch Kleiderschrank":"Ganancias de ropa personal","Geld für deine Eltern":"Dinero para tus padres","Anzeigesprache":"Idioma de visualización","Datensicherung & Export":"Copia de seguridad y exportación","Neue Support-Anfrage":"Nueva solicitud de soporte","Anfrage senden":"Enviar solicitud"},
  tr: {"Dashboard":"Kontrol paneli","Lagerbestand":"Stok","Einkäufe":"Alışverişler","Verkäufe":"Satışlar","Ausgaben":"Giderler","Statistiken":"İstatistikler","Support":"Destek","Einstellungen":"Ayarlar","Erinnerungen":"Hatırlatmalar","Deine Geldübersicht":"Para özetin","Geld durch Reselling":"Yeniden satış geliri","Geld durch Kleiderschrank":"Kendi kıyafetlerinden gelir","Geld für deine Eltern":"Ailen için ayrılan para","Anzeigesprache":"Görüntüleme dili","Datensicherung & Export":"Yedekleme ve dışa aktarma","Neue Support-Anfrage":"Yeni destek talebi","Anfrage senden":"Talep gönder"}
};

// Zusätzliche Übersetzungen für Formulare, Tabellen und Statusangaben.
Object.assign(translations.en, {
  "Willkommen zurück":"Welcome back","Verwalte dein Reselling-Business an einem Ort.":"Manage your reselling business in one place.","E-Mail-Adresse":"Email address","Passwort":"Password","Anmelden":"Log in","Passwort vergessen?":"Forgot password?","Noch kein Konto?":"No account yet?","Jetzt registrieren":"Sign up","Konto erstellen":"Create account","Schon ein Konto?":"Already have an account?","Zurück zur Anmeldung":"Back to login","Link anfordern":"Request link","Abmelden":"Log out","DEIN RESELLING BUSINESS":"YOUR RESELLING BUSINESS","Artikelname":"Item name","Marke":"Brand","Artikelart":"Item type","Für den Weiterverkauf gekauft":"Purchased for resale","Aus meinem eigenen Kleiderschrank":"From my personal wardrobe","Einkaufspreis (€)":"Purchase price (€)","Einkaufsversand (€)":"Purchase shipping (€)","Einkaufs-/Besitzdatum":"Purchase/ownership date","Einkaufsplattform":"Purchase platform","Foto (optional)":"Photo (optional)","＋ Artikel speichern":"＋ Save item","Neuen Artikel erfassen":"Add new item","Verkaufter Artikel":"Item sold","Verkaufspreis (€)":"Sale price (€)","Verkaufsgebühren (€)":"Selling fees (€)","Deine Versandkosten (€)":"Your shipping cost (€)","Verkaufsdatum":"Sale date","Verkaufsplattform":"Sales platform","＋ Verkauf speichern":"＋ Save sale","Beschreibung":"Description","Betrag (€)":"Amount (€)","Kategorie":"Category","Datum":"Date","＋ Ausgabe speichern":"＋ Save expense","Bearbeiten":"Edit","Löschen":"Delete","Alle Artikelarten":"All item types","Alle Status":"All statuses","Neueste zuerst":"Newest first","Älteste zuerst":"Oldest first","Höchster Einkaufspreis":"Highest purchase price","Niedrigster Einkaufspreis":"Lowest purchase price","Name A–Z":"Name A–Z","Eingelagert":"Stored","Wird fotografiert":"Being photographed","Online gestellt":"Listed online","Reserviert":"Reserved","Verkauft":"Sold","Offen":"Open","In Bearbeitung":"In progress","Gelöst":"Resolved","Aktualisieren":"Refresh","Screenshot ansehen":"View screenshot","Meine Support-Anfragen":"My support requests","Anfrage senden":"Send request","Erinnerung nach":"Remind after","Tagen":"days","Artikel, um die du dich kümmern könntest":"Items that may need your attention","Alles im Blick – aktuell keine Erinnerungen. 🎉":"All clear – no reminders right now. 🎉","Noch nicht online gestellt":"Not listed online yet"
});
Object.assign(translations.fr, {
  "Willkommen zurück":"Bon retour","Verwalte dein Reselling-Business an einem Ort.":"Gérez votre activité de revente au même endroit.","E-Mail-Adresse":"Adresse e-mail","Passwort":"Mot de passe","Anmelden":"Se connecter","Passwort vergessen?":"Mot de passe oublié ?","Noch kein Konto?":"Pas encore de compte ?","Jetzt registrieren":"S’inscrire","Konto erstellen":"Créer un compte","Abmelden":"Se déconnecter","Artikelname":"Nom de l’article","Marke":"Marque","Artikelart":"Type d’article","Einkaufspreis (€)":"Prix d’achat (€)","Verkaufspreis (€)":"Prix de vente (€)","Verkaufsgebühren (€)":"Frais de vente (€)","Verkaufsdatum":"Date de vente","Bearbeiten":"Modifier","Löschen":"Supprimer","Erinnerung nach":"Rappel après","Anfrage senden":"Envoyer la demande","Offen":"Ouvert","In Bearbeitung":"En cours","Gelöst":"Résolu"
});
Object.assign(translations.es, {
  "Willkommen zurück":"Bienvenido de nuevo","Verwalte dein Reselling-Business an einem Ort.":"Gestiona tu negocio de reventa en un solo lugar.","E-Mail-Adresse":"Correo electrónico","Passwort":"Contraseña","Anmelden":"Iniciar sesión","Passwort vergessen?":"¿Olvidaste tu contraseña?","Noch kein Konto?":"¿Aún no tienes cuenta?","Jetzt registrieren":"Registrarse","Konto erstellen":"Crear cuenta","Abmelden":"Cerrar sesión","Artikelname":"Nombre del artículo","Marke":"Marca","Artikelart":"Tipo de artículo","Einkaufspreis (€)":"Precio de compra (€)","Verkaufspreis (€)":"Precio de venta (€)","Verkaufsgebühren (€)":"Comisiones de venta (€)","Verkaufsdatum":"Fecha de venta","Bearbeiten":"Editar","Löschen":"Eliminar","Erinnerung nach":"Recordar después de","Anfrage senden":"Enviar solicitud","Offen":"Abierto","In Bearbeitung":"En curso","Gelöst":"Resuelto"
});
Object.assign(translations.tr, {
  "Willkommen zurück":"Tekrar hoş geldin","Verwalte dein Reselling-Business an einem Ort.":"Alım satım işini tek yerden yönet.","E-Mail-Adresse":"E-posta adresi","Passwort":"Şifre","Anmelden":"Giriş yap","Passwort vergessen?":"Şifreni mi unuttun?","Noch kein Konto?":"Henüz hesabın yok mu?","Jetzt registrieren":"Kaydol","Konto erstellen":"Hesap oluştur","Abmelden":"Çıkış yap","Artikelname":"Ürün adı","Marke":"Marka","Artikelart":"Ürün türü","Einkaufspreis (€)":"Alış fiyatı (€)","Verkaufspreis (€)":"Satış fiyatı (€)","Verkaufsgebühren (€)":"Satış ücretleri (€)","Verkaufsdatum":"Satış tarihi","Bearbeiten":"Düzenle","Löschen":"Sil","Erinnerung nach":"Şu süreden sonra hatırlat","Anfrage senden":"Talep gönder","Offen":"Açık","In Bearbeitung":"İşlemde","Gelöst":"Çözüldü"
});
Object.assign(translations.en, {
  "Verwalte deine Weiterverkaufsware und Kleidung aus deinem eigenen Kleiderschrank.":"Manage resale inventory and items from your personal wardrobe.","Alle Artikelarten":"All item types","Weiterverkaufsware":"Resale inventory","Eigener Kleiderschrank":"Personal wardrobe","Alle Status":"All statuses","Nicht verkauft":"Not sold","Kacheln":"Grid","Tabelle":"Table","Erfasse neue Weiterverkaufsware oder Artikel aus deinem privaten Kleiderschrank.":"Add resale inventory or items from your personal wardrobe.","Alle Einkäufe":"All purchases","Erfasse Verkäufe und behalte deinen Gewinn im Blick.":"Record sales and keep track of your profit.","Neuen Verkauf erfassen":"Record a new sale","Dein Anteil am Erlös nach Gebühren und Versand (%)":"Your share after fees and shipping (%)","Zum Beispiel 50 %, wenn du den Erlös mit deinen Eltern teilst.":"For example, 50% if you split the proceeds with your parents.","Verkaufsplattform":"Sales platform","Voraussichtlicher Gewinn:":"Estimated profit:","↗ Verkauf speichern":"↗ Save sale","Verkaufshistorie":"Sales history","Zusätzliche Kosten deines Reselling-Business.":"Additional costs of your reselling business.","Neue Ausgabe erfassen":"Record a new expense","＋ Ausgabe speichern":"＋ Save expense","Alle Ausgaben":"All expenses","Getrennt nach Reselling, eigener Kleidung und Elternanteil":"Separated into resale, personal wardrobe and parents’ share","Gewinn aus verkaufter Weiterverkaufsware":"Profit from sold resale items","Dein Anteil aus eigener Kleidung":"Your share from personal clothing","Anteil deiner Eltern aus geteilten Verkäufen":"Your parents’ share from split sales","Melde Fehler oder sende uns deine Verbesserungsvorschläge.":"Report bugs or send us suggestions for improvements.","↻ Aktualisieren":"↻ Refresh","Betreff":"Subject","Das Bild wird vor dem Senden verkleinert.":"The image will be resized before sending.","Deine Anfragen und Antworten werden in deinem Konto gespeichert.":"Your requests and replies are saved in your account.","Hier kannst du den Bearbeitungsstatus und Antworten sehen.":"Here you can see the status and replies.","Noch keine Anfragen vorhanden.":"No requests yet.","Sprache, Datensicherung und Erinnerungen verwalten.":"Manage language, backups and reminders.","Wähle die Sprache für die StockProfit-Oberfläche.":"Choose the language for the StockProfit interface.","Erstelle eine vollständige Sicherung oder exportiere deine Tabellen für Excel.":"Create a full backup or export your tables for Excel.","Backup wiederherstellen (wird mit deinen vorhandenen Daten zusammengeführt)":"Restore backup (will be merged with your existing data)","Beim Import werden vorhandene Einträge nicht überschrieben. Doppelte IDs werden übersprungen.":"Existing entries will not be overwritten during import. Duplicate IDs are skipped.","Lege fest, ab wann ein nicht verkaufter Artikel in deinen Erinnerungen auftaucht.":"Choose when an unsold item should appear in your reminders.","14 Tagen":"14 days","30 Tagen":"30 days","60 Tagen":"60 days","90 Tagen":"90 days","StockProfit © 2026 · Dein Reselling im Überblick.":"StockProfit © 2026 · Your reselling at a glance.","Abbrechen":"Cancel","Speichern":"Save","Offen":"Open","In Bearbeitung":"In progress","Gelöst":"Resolved"
});
Object.assign(translations.fr, {
  "Verwalte deine Weiterverkaufsware und Kleidung aus deinem eigenen Kleiderschrank.":"Gérez vos articles destinés à la revente et vos vêtements personnels.","Alle Artikelarten":"Tous les types d’articles","Weiterverkaufsware":"Articles à revendre","Eigener Kleiderschrank":"Garde-robe personnelle","Alle Status":"Tous les statuts","Nicht verkauft":"Non vendu","Kacheln":"Vignettes","Tabelle":"Tableau","Artikelname":"Nom de l’article","Marke":"Marque","Artikelart":"Type d’article","Für den Weiterverkauf gekauft":"Acheté pour la revente","Aus meinem eigenen Kleiderschrank":"De ma garde-robe personnelle","Einkaufspreis (€)":"Prix d’achat (€)","Einkaufsversand (€)":"Livraison à l’achat (€)","Einkaufs-/Besitzdatum":"Date d’achat/de possession","Einkaufsplattform":"Plateforme d’achat","Foto (optional)":"Photo (facultatif)","＋ Artikel speichern":"＋ Enregistrer l’article","Alle Einkäufe":"Tous les achats","Erfasse Verkäufe und behalte deinen Gewinn im Blick.":"Enregistrez vos ventes et suivez vos bénéfices.","Neuen Verkauf erfassen":"Enregistrer une nouvelle vente","Verkaufter Artikel":"Article vendu","Verkaufspreis (€)":"Prix de vente (€)","Verkaufsgebühren (€)":"Frais de vente (€)","Deine Versandkosten (€)":"Vos frais d’expédition (€)","Dein Anteil am Erlös nach Gebühren und Versand (%)":"Votre part après frais et livraison (%)","Verkaufsdatum":"Date de vente","Voraussichtlicher Gewinn:":"Bénéfice estimé :","Verkaufshistorie":"Historique des ventes","Zusätzliche Kosten deines Reselling-Business.":"Coûts supplémentaires de votre activité de revente.","Neue Ausgabe erfassen":"Enregistrer une dépense","Betrag (€)":"Montant (€)","Kategorie":"Catégorie","Verpackung":"Emballage","Werbung":"Publicité","Sonstiges":"Autre","Datum":"Date","Alle Ausgaben":"Toutes les dépenses","Analysiere deine bisherigen Ergebnisse.":"Analysez vos résultats.","Gesamtumsatz":"Chiffre d’affaires total","Gesamtgewinn":"Bénéfice total","Gesamteinkäufe":"Achats totaux","Sonstige Ausgaben":"Autres dépenses","Getrennt nach Reselling, eigener Kleidung und Elternanteil":"Répartition entre revente, vêtements personnels et part des parents","Gewinn aus verkaufter Weiterverkaufsware":"Bénéfice des articles revendus","Dein Anteil aus eigener Kleidung":"Votre part des vêtements personnels","Anteil deiner Eltern aus geteilten Verkäufen":"Part de vos parents sur les ventes partagées","Melde Fehler oder sende uns deine Verbesserungsvorschläge.":"Signalez un problème ou proposez une amélioration.","Betreff":"Objet","Anfrage senden":"Envoyer la demande","Meine Support-Anfragen":"Mes demandes d’assistance","Sprache, Datensicherung und Erinnerungen verwalten.":"Gérer la langue, les sauvegardes et les rappels.","Anzeigesprache":"Langue d’affichage","Datensicherung & Export":"Sauvegarde et export","Erinnerung nach":"Rappel après","Abbrechen":"Annuler","Speichern":"Enregistrer"
});
Object.assign(translations.es, {
  "Verwalte deine Weiterverkaufsware und Kleidung aus deinem eigenen Kleiderschrank.":"Gestiona tus artículos para reventa y tu ropa personal.","Alle Artikelarten":"Todos los tipos de artículos","Weiterverkaufsware":"Artículos para reventa","Eigener Kleiderschrank":"Armario personal","Alle Status":"Todos los estados","Nicht verkauft":"Sin vender","Kacheln":"Cuadrícula","Tabelle":"Tabla","Artikelname":"Nombre del artículo","Marke":"Marca","Artikelart":"Tipo de artículo","Für den Weiterverkauf gekauft":"Comprado para revender","Aus meinem eigenen Kleiderschrank":"De mi armario personal","Einkaufspreis (€)":"Precio de compra (€)","Einkaufsversand (€)":"Envío de compra (€)","Einkaufs-/Besitzdatum":"Fecha de compra/posesión","Einkaufsplattform":"Plataforma de compra","Foto (optional)":"Foto (opcional)","＋ Artikel speichern":"＋ Guardar artículo","Alle Einkäufe":"Todas las compras","Erfasse Verkäufe und behalte deinen Gewinn im Blick.":"Registra ventas y controla tus ganancias.","Neuen Verkauf erfassen":"Registrar una nueva venta","Verkaufter Artikel":"Artículo vendido","Verkaufspreis (€)":"Precio de venta (€)","Verkaufsgebühren (€)":"Comisiones de venta (€)","Deine Versandkosten (€)":"Tus gastos de envío (€)","Dein Anteil am Erlös nach Gebühren und Versand (%)":"Tu parte después de comisiones y envío (%)","Verkaufsdatum":"Fecha de venta","Voraussichtlicher Gewinn:":"Beneficio estimado:","Verkaufshistorie":"Historial de ventas","Zusätzliche Kosten deines Reselling-Business.":"Costes adicionales de tu negocio de reventa.","Neue Ausgabe erfassen":"Registrar un nuevo gasto","Betrag (€)":"Importe (€)","Kategorie":"Categoría","Verpackung":"Embalaje","Werbung":"Publicidad","Sonstiges":"Otros","Datum":"Fecha","Alle Ausgaben":"Todos los gastos","Analysiere deine bisherigen Ergebnisse.":"Analiza tus resultados.","Gesamtumsatz":"Ingresos totales","Gesamtgewinn":"Beneficio total","Gesamteinkäufe":"Compras totales","Sonstige Ausgaben":"Otros gastos","Getrennt nach Reselling, eigener Kleidung und Elternanteil":"Separado entre reventa, ropa personal y parte de tus padres","Gewinn aus verkaufter Weiterverkaufsware":"Beneficio de artículos revendidos","Dein Anteil aus eigener Kleidung":"Tu parte de la ropa personal","Anteil deiner Eltern aus geteilten Verkäufen":"Parte de tus padres en ventas compartidas","Melde Fehler oder sende uns deine Verbesserungsvorschläge.":"Informa de errores o envía sugerencias de mejora.","Betreff":"Asunto","Anfrage senden":"Enviar solicitud","Meine Support-Anfragen":"Mis solicitudes de soporte","Sprache, Datensicherung und Erinnerungen verwalten.":"Gestiona el idioma, las copias de seguridad y los recordatorios.","Anzeigesprache":"Idioma de visualización","Datensicherung & Export":"Copia de seguridad y exportación","Erinnerung nach":"Recordar después de","Abbrechen":"Cancelar","Speichern":"Guardar"
});
Object.assign(translations.tr, {
  "Verwalte deine Weiterverkaufsware und Kleidung aus deinem eigenen Kleiderschrank.":"Yeniden satacağın ürünleri ve kendi kıyafetlerini yönet.","Alle Artikelarten":"Tüm ürün türleri","Weiterverkaufsware":"Yeniden satış ürünleri","Eigener Kleiderschrank":"Kendi gardırobun","Alle Status":"Tüm durumlar","Nicht verkauft":"Satılmadı","Kacheln":"Kartlar","Tabelle":"Tablo","Artikelname":"Ürün adı","Marke":"Marka","Artikelart":"Ürün türü","Für den Weiterverkauf gekauft":"Yeniden satmak için alındı","Aus meinem eigenen Kleiderschrank":"Kendi gardırobumdan","Einkaufspreis (€)":"Alış fiyatı (€)","Einkaufsversand (€)":"Alış kargo ücreti (€)","Einkaufs-/Besitzdatum":"Alış/sahiplik tarihi","Einkaufsplattform":"Alış platformu","Foto (optional)":"Fotoğraf (isteğe bağlı)","＋ Artikel speichern":"＋ Ürünü kaydet","Alle Einkäufe":"Tüm alışlar","Erfasse Verkäufe und behalte deinen Gewinn im Blick.":"Satışlarını kaydet ve kârını takip et.","Neuen Verkauf erfassen":"Yeni satış kaydet","Verkaufter Artikel":"Satılan ürün","Verkaufspreis (€)":"Satış fiyatı (€)","Verkaufsgebühren (€)":"Satış ücretleri (€)","Deine Versandkosten (€)":"Kargo masrafın (€)","Dein Anteil am Erlös nach Gebühren und Versand (%)":"Ücret ve kargodan sonra senin payın (%)","Verkaufsdatum":"Satış tarihi","Voraussichtlicher Gewinn:":"Tahmini kâr:","Verkaufshistorie":"Satış geçmişi","Zusätzliche Kosten deines Reselling-Business.":"Yeniden satış işinin ek giderleri.","Neue Ausgabe erfassen":"Yeni gider ekle","Betrag (€)":"Tutar (€)","Kategorie":"Kategori","Verpackung":"Paketleme","Werbung":"Reklam","Sonstiges":"Diğer","Datum":"Tarih","Alle Ausgaben":"Tüm giderler","Analysiere deine bisherigen Ergebnisse.":"Sonuçlarını incele.","Gesamtumsatz":"Toplam ciro","Gesamtgewinn":"Toplam kâr","Gesamteinkäufe":"Toplam alışlar","Sonstige Ausgaben":"Diğer giderler","Getrennt nach Reselling, eigener Kleidung und Elternanteil":"Yeniden satış, kişisel kıyafet ve ebeveyn payı ayrı ayrı","Gewinn aus verkaufter Weiterverkaufsware":"Yeniden satılan ürünlerden kâr","Dein Anteil aus eigener Kleidung":"Kendi kıyafetlerinden payın","Anteil deiner Eltern aus geteilten Verkäufen":"Paylaşılan satışlarda ailenin payı","Melde Fehler oder sende uns deine Verbesserungsvorschläge.":"Hataları bildir veya geliştirme önerilerini gönder.","Betreff":"Konu","Anfrage senden":"Talep gönder","Meine Support-Anfragen":"Destek taleplerim","Sprache, Datensicherung und Erinnerungen verwalten.":"Dil, yedekleme ve hatırlatmaları yönet.","Anzeigesprache":"Görüntüleme dili","Datensicherung & Export":"Yedekleme ve dışa aktarma","Erinnerung nach":"Şu süreden sonra hatırlat","Abbrechen":"İptal","Speichern":"Kaydet"
});

function selectedLanguage() { return localStorage.getItem(`stockprofit_language_${currentUser?.id || "guest"}`) || "de"; }
function applyLanguage() {
  const lang = selectedLanguage();
  const dict = translations[lang] || {};
  document.documentElement.lang = lang;
  document.title = (dict["StockProfit – Reselling Manager"] || "StockProfit – Reselling Manager");
  const walker = document.createTreeWalker(document.querySelector(".app") || document.body, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  nodes.forEach(node => {
    if (node.__spOriginalText === undefined) node.__spOriginalText = node.nodeValue;
    const original = node.__spOriginalText;
    const key = original.trim();
    if (dict[key]) node.nodeValue = original.replace(key, dict[key]);
    else node.nodeValue = original;
  });
  document.querySelectorAll("input[placeholder],textarea[placeholder]").forEach(el => {
    if (!el.dataset.dePlaceholder) el.dataset.dePlaceholder = el.placeholder;
    el.placeholder = dict[el.dataset.dePlaceholder] || el.dataset.dePlaceholder;
  });
  const select = document.getElementById("language-select");
  if (select && select.value !== lang) select.value = lang;
}
document.getElementById("language-select")?.addEventListener("change", event => {
  localStorage.setItem(`stockprofit_language_${currentUser?.id || "guest"}`, event.target.value);
  // Re-render first so translations always start from the original German strings.
  renderAll();
  notify("Spracheinstellung gespeichert.");
});

// ============================================
// START
// ============================================

updatePurchaseTypeFields();
const reminderSelect = document.getElementById("reminder-days");
if (reminderSelect) reminderSelect.value = localStorage.getItem("stockprofit_reminder_days") || "30";
renderAll();
applyDashboardWidgets();
["widget-forecast", "widget-goal"].forEach(id => { const el=document.getElementById(id); if(el) el.checked = localStorage.getItem(`stockprofit_${id}`) !== "0"; });
initAuthentication();

// ============================================
// APP-INSTALLATION & UPDATES (PWA)
// ============================================
let deferredInstallPrompt = null;

function showUpdateBanner(worker) {
  const banner = document.getElementById("update-banner");
  const button = document.getElementById("update-reload");
  if (!banner || !button) return;
  banner.hidden = false;
  button.onclick = () => {
    button.disabled = true;
    worker.postMessage("SKIP_WAITING");
  };
}

if ("serviceWorker" in navigator && location.protocol.startsWith("http")) {
  const hadController = !!navigator.serviceWorker.controller;
  let reloading = false;

  // Sobald die neue Version übernommen ist, einmal neu laden
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (!hadController || reloading) return;
    reloading = true;
    location.reload();
  });

  window.addEventListener("load", async () => {
    try {
      const registration = await navigator.serviceWorker.register("./sw.js");

      if (registration.waiting && navigator.serviceWorker.controller) {
        showUpdateBanner(registration.waiting);
      }

      registration.addEventListener("updatefound", () => {
        const worker = registration.installing;
        if (!worker) return;
        worker.addEventListener("statechange", () => {
          if (worker.state === "installed" && navigator.serviceWorker.controller) {
            showUpdateBanner(worker);
          }
        });
      });

      // Beim Zurückkehren in die App und stündlich nach Updates suchen
      document.addEventListener("visibilitychange", () => {
        if (!document.hidden) registration.update().catch(() => {});
      });
      setInterval(() => registration.update().catch(() => {}), 60 * 60 * 1000);
    } catch (error) {
      console.warn("Service Worker konnte nicht registriert werden:", error);
    }
  });
}

window.addEventListener("beforeinstallprompt", event => {
  event.preventDefault();
  deferredInstallPrompt = event;
  document.getElementById("install-app")?.removeAttribute("hidden");
});

document.getElementById("install-app")?.addEventListener("click", async () => {
  if (!deferredInstallPrompt) return;
  deferredInstallPrompt.prompt();
  await deferredInstallPrompt.userChoice;
  deferredInstallPrompt = null;
  document.getElementById("install-app")?.setAttribute("hidden", "");
});

window.addEventListener("appinstalled", () => {
  deferredInstallPrompt = null;
  document.getElementById("install-app")?.setAttribute("hidden", "");
  notify("StockProfit wurde installiert. ✓");
});
