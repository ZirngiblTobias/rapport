// Einmalige Übernahme lokaler Daten aus der Zeit vor der Umbenennung („People Memory“).
// Kann entfernt werden, sobald alle Geräte die App einmal geöffnet haben.
["contacts.v3", "categories.v2", "deleted.v1", "pending-clear.v1", "last-sync.v1", "theme.v1"].forEach((suffix) => {
  const legacy = localStorage.getItem(`people-memory.${suffix}`);
  if (legacy !== null && localStorage.getItem(`rapport.${suffix}`) === null) {
    localStorage.setItem(`rapport.${suffix}`, legacy);
  }
  localStorage.removeItem(`people-memory.${suffix}`);
});

const STORAGE_KEY = "rapport.contacts.v3";
const CATEGORIES_KEY = "rapport.categories.v2";
const DELETED_KEY = "rapport.deleted.v1";
const PENDING_CLEAR_KEY = "rapport.pending-clear.v1";
const LAST_SYNC_KEY = "rapport.last-sync.v1";
const THEME_KEY = "rapport.theme.v1";
const DEFAULT_CATEGORIES = ["Beruf", "Privat", "Freunde", "Familie", "Verein"];

const elements = {
  themeMeta: document.querySelector('meta[name="theme-color"]'),
  addBtn: document.querySelector("#addPersonButton"),
  themeToggle: document.querySelector("#themeToggle"),
  themeToggleLabel: document.querySelector("#themeToggleLabel"),
  syncStatusButton: document.querySelector("#syncStatusButton"),
  syncStatusText: document.querySelector("#syncStatusText"),
  syncNowButton: document.querySelector("#syncNowButton"),
  lastSyncText: document.querySelector("#lastSyncText"),
  list: document.querySelector("#personList"),
  stats: document.querySelector("#stats"),
  homeCharts: document.querySelector("#homeCharts"),
  birthdayList: document.querySelector("#birthdayList"),
  dialog: document.querySelector("#personDialog"),
  closeDialog: document.querySelector("#closeDialog"),
  form: document.querySelector("#personForm"),
  title: document.querySelector("#dialogTitle"),
  deleteButton: document.querySelector("#deleteButton"),
  addChildButton: document.querySelector("#addChildButton"),
  childrenContainer: document.querySelector("#childrenContainer"),
  childTemplate: document.querySelector("#childTemplate"),
  search: document.querySelector("#searchInput"),
  categoryFilter: document.querySelector("#categoryFilter"),
  formCategorySelect: document.querySelector("#formCategorySelect"),
  relationContactId: document.querySelector("#relationContactId"),
  template: document.querySelector("#personCardTemplate"),
  navButtons: document.querySelectorAll(".nav-btn"),
  tabs: document.querySelectorAll(".tab"),
  categoryOverview: document.querySelector("#categoryOverview"),
  categoryForm: document.querySelector("#categoryForm"),
  newCategoryInput: document.querySelector("#newCategoryInput"),
  exportButton: document.querySelector("#exportButton"),
  clearButton: document.querySelector("#clearButton"),
};

let contacts = loadContacts();
let categories = loadCategories();
let deletedContacts = loadDeletedContacts();
let pendingClear = localStorage.getItem(PENDING_CLEAR_KEY) === "1";
let lastSyncAt = Number(localStorage.getItem(LAST_SYNC_KEY)) || 0;
let themePreference = loadThemePreference();
let currentEditId = null;
let syncTimer = null;
let syncInFlight = false;
let syncQueued = false;

init();

function init() {
  initTheme();
  persistLocalState();
  renderCategoryControls();
  render();
  renderLastSync();
  registerServiceWorker();
  registerEvents();

  if (!navigator.onLine) {
    setSyncStatus("offline", "Offline");
  } else {
    queueSync(120);
  }
}

function registerEvents() {
  elements.addBtn.addEventListener("click", () => openDialog());
  elements.themeToggle.addEventListener("click", toggleTheme);
  elements.syncStatusButton.addEventListener("click", () => syncWithServer({ manual: true }));
  elements.syncNowButton.addEventListener("click", () => syncWithServer({ manual: true }));
  elements.closeDialog.addEventListener("click", () => elements.dialog.close());
  elements.form.addEventListener("submit", onSave);
  elements.deleteButton.addEventListener("click", onDelete);
  elements.addChildButton.addEventListener("click", () => addChildRow());
  elements.search.addEventListener("input", render);
  elements.categoryFilter.addEventListener("change", render);
  elements.exportButton.addEventListener("click", exportData);
  elements.clearButton.addEventListener("click", clearData);
  elements.categoryForm.addEventListener("submit", onCreateCategory);

  elements.navButtons.forEach((button) => {
    button.addEventListener("click", () => switchTab(button.dataset.target));
  });

  document.addEventListener("click", (event) => {
    const editButton = event.target.closest("[data-edit-id]");
    if (editButton) openDialog(editButton.dataset.editId);

    const categoryButton = event.target.closest("[data-category]");
    if (categoryButton) {
      elements.categoryFilter.value = categoryButton.dataset.category;
      switchTab("kontakte");
      render();
    }

    if (event.target.matches("[data-remove-child]")) {
      event.target.closest(".child-row")?.remove();
    }
  });

  window.addEventListener("online", () => syncWithServer());
  window.addEventListener("offline", () => setSyncStatus("offline", "Offline"));
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && navigator.onLine) queueSync(150);
  });

  window.setInterval(() => {
    if (navigator.onLine && document.visibilityState === "visible") syncWithServer();
  }, 45000);
}

function loadContacts() {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY));
    if (!Array.isArray(parsed)) return [];
    return parsed.map((contact) => normalizeContact(contact));
  } catch {
    return [];
  }
}

function loadCategories() {
  try {
    const parsed = JSON.parse(localStorage.getItem(CATEGORIES_KEY));
    if (Array.isArray(parsed)) return uniqueCategories([...DEFAULT_CATEGORIES, ...parsed]);
  } catch {
    // Fall back to defaults.
  }
  return [...DEFAULT_CATEGORIES];
}

function loadDeletedContacts() {
  try {
    const parsed = JSON.parse(localStorage.getItem(DELETED_KEY));
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item) => item && typeof item.id === "string")
      .map((item) => ({ id: item.id, updatedAt: Number(item.updatedAt) || Date.now() }));
  } catch {
    return [];
  }
}

function normalizeContact(contact = {}) {
  const now = Date.now();
  const createdAt = Number(contact.createdAt) || Number(contact.updatedAt) || now;
  const updatedAt = Number(contact.updatedAt) || createdAt;
  return {
    ...contact,
    id: typeof contact.id === "string" && contact.id ? contact.id : createId(),
    children: Array.isArray(contact.children) ? contact.children : [],
    createdAt,
    updatedAt,
  };
}

function uniqueCategories(values) {
  return Array.from(
    new Set(values.map((value) => String(value || "").trim()).filter(Boolean)),
  );
}

function persistLocalState() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(contacts));
  localStorage.setItem(CATEGORIES_KEY, JSON.stringify(categories));
  localStorage.setItem(DELETED_KEY, JSON.stringify(deletedContacts));
  localStorage.setItem(PENDING_CLEAR_KEY, pendingClear ? "1" : "0");
}

function loadThemePreference() {
  try {
    const stored = localStorage.getItem(THEME_KEY);
    return stored === "dark" || stored === "light" ? stored : "";
  } catch {
    return "";
  }
}

function initTheme() {
  applyTheme(getActiveTheme());
  const media = window.matchMedia?.("(prefers-color-scheme: dark)");
  media?.addEventListener("change", () => {
    if (!themePreference) applyTheme(getActiveTheme());
  });
}

function getActiveTheme() {
  if (themePreference) return themePreference;
  return window.matchMedia?.("(prefers-color-scheme: dark)")?.matches ? "dark" : "light";
}

function toggleTheme() {
  themePreference = getActiveTheme() === "dark" ? "light" : "dark";
  localStorage.setItem(THEME_KEY, themePreference);
  applyTheme(themePreference);
}

function applyTheme(theme) {
  document.body.dataset.theme = theme;
  const isDark = theme === "dark";
  elements.themeToggle.setAttribute("aria-pressed", String(isDark));
  elements.themeToggleLabel.textContent = isDark ? "Hell" : "Dunkel";

  if (elements.themeMeta) {
    const color = getComputedStyle(document.body).getPropertyValue("--theme-color").trim();
    elements.themeMeta.setAttribute("content", color || (isDark ? "#0b0f17" : "#f3f5f9"));
  }
}

function onCreateCategory(event) {
  event.preventDefault();
  const value = elements.newCategoryInput.value.trim();
  if (!value || categories.includes(value)) return;
  categories.push(value);
  categories = uniqueCategories(categories);
  persistLocalState();
  renderCategoryControls();
  render();
  elements.newCategoryInput.value = "";
  queueSync();
}

function renderCategoryControls() {
  const selectedFilter = elements.categoryFilter.value;
  elements.categoryFilter.innerHTML = [
    '<option value="">Alle Kategorien</option>',
    ...categories.map((category) => `<option value="${escapeHtml(category)}">${escapeHtml(category)}</option>`),
  ].join("");
  if (categories.includes(selectedFilter)) elements.categoryFilter.value = selectedFilter;

  elements.formCategorySelect.innerHTML = categories
    .map((category) => `<option value="${escapeHtml(category)}">${escapeHtml(category)}</option>`)
    .join("");
}

function switchTab(tabName) {
  elements.navButtons.forEach((button) => {
    const active = button.dataset.target === tabName;
    button.classList.toggle("active", active);
    button.setAttribute("aria-current", active ? "page" : "false");
  });
  elements.tabs.forEach((tab) => tab.classList.toggle("active", tab.dataset.tab === tabName));
  // Titel in der Kopfzeile = Name des aktiven Bereichs (wie bei Hauskontor, Nestwerk & Co.)
  const label = [...elements.navButtons].find((button) => button.dataset.target === tabName)?.textContent.trim();
  const title = document.getElementById("viewTitle");
  if (title && label) title.textContent = label;
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function openDialog(id = null) {
  currentEditId = id;
  const contact = contacts.find((item) => item.id === id);

  elements.form.reset();
  elements.childrenContainer.innerHTML = "";
  refreshRelationOptions(contact?.relationContactId || "");

  if (contact) {
    elements.title.textContent = "Kontakt bearbeiten";
    elements.deleteButton.classList.remove("hidden");
    Object.entries(contact).forEach(([key, value]) => {
      const field = elements.form.elements.namedItem(key);
      if (field && key !== "children") field.value = value;
    });
    (contact.children || []).forEach((child) => addChildRow(child));
  } else {
    elements.title.textContent = "Neue Person";
    elements.deleteButton.classList.add("hidden");
  }

  elements.dialog.showModal();
}

function addChildRow(initial = { name: "", gender: "" }) {
  const row = elements.childTemplate.content.firstElementChild.cloneNode(true);
  row.querySelector('[data-child="name"]').value = initial.name || "";
  row.querySelector('[data-child="gender"]').value = initial.gender || "";
  elements.childrenContainer.appendChild(row);
}

function getChildrenFromForm() {
  return Array.from(elements.childrenContainer.querySelectorAll(".child-row"))
    .map((row) => ({
      name: row.querySelector('[data-child="name"]').value.trim(),
      gender: row.querySelector('[data-child="gender"]').value,
    }))
    .filter((child) => child.name || child.gender);
}

function refreshRelationOptions(currentValue = "") {
  const options = ['<option value="">Keine Verknüpfung</option>'];
  contacts
    .filter((contact) => contact.id !== currentEditId)
    .forEach((contact) => {
      options.push(`<option value="${escapeHtml(contact.id)}">${escapeHtml(contact.name || "Unbekannt")}</option>`);
    });
  elements.relationContactId.innerHTML = options.join("");
  elements.relationContactId.value = currentValue;
}

function onSave(event) {
  event.preventDefault();
  const values = Object.fromEntries(new FormData(elements.form).entries());
  const now = Date.now();
  const existing = contacts.find((contact) => contact.id === currentEditId);
  const contact = normalizeContact({
    ...existing,
    ...values,
    id: existing?.id || createId(),
    children: getChildrenFromForm(),
    createdAt: existing?.createdAt || now,
    updatedAt: now,
  });

  if (!categories.includes(contact.category)) categories.push(contact.category);
  categories = uniqueCategories(categories);
  contacts = existing
    ? contacts.map((item) => (item.id === existing.id ? contact : item))
    : [contact, ...contacts];
  deletedContacts = deletedContacts.filter((item) => item.id !== contact.id);

  persistLocalState();
  elements.dialog.close();
  renderCategoryControls();
  render();
  queueSync();
}

function onDelete() {
  if (!currentEditId) return;
  const now = Date.now();
  deletedContacts = mergeDeletedContacts(deletedContacts, [{ id: currentEditId, updatedAt: now }]);
  contacts = contacts
    .filter((contact) => contact.id !== currentEditId)
    .map((contact) =>
      contact.relationContactId === currentEditId
        ? { ...contact, relationContactId: "", relationType: "", updatedAt: now }
        : contact,
    );
  persistLocalState();
  elements.dialog.close();
  render();
  queueSync();
}

function clearData() {
  if (!confirm("Wirklich alle lokalen und synchronisierten Daten löschen?")) return;
  const now = Date.now();
  deletedContacts = mergeDeletedContacts(
    deletedContacts,
    contacts.map((contact) => ({ id: contact.id, updatedAt: now })),
  );
  contacts = [];
  categories = [...DEFAULT_CATEGORIES];
  pendingClear = true;
  persistLocalState();
  renderCategoryControls();
  render();
  queueSync(0);
}

function exportData() {
  const payload = {
    exportedAt: new Date().toISOString(),
    contacts,
    categories,
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = `rapport-${new Date().toISOString().slice(0, 10)}.json`;
  link.click();
  URL.revokeObjectURL(link.href);
}

function getFilteredContacts() {
  const query = elements.search.value.trim().toLowerCase();
  const category = elements.categoryFilter.value;
  return contacts.filter((contact) => {
    const categoryMatch = !category || contact.category === category;
    const { id, createdAt, updatedAt, relationContactId, children = [], ...fields } = contact;
    const childrenText = children.map((child) => `${child.name} ${child.gender}`).join(" ");
    const searchable = `${Object.values(fields).join(" ")} ${childrenText}`.toLowerCase();
    return categoryMatch && (!query || searchable.includes(query));
  });
}

function render() {
  const filtered = getFilteredContacts();
  renderStats(filtered);
  renderCharts();
  renderBirthdays();
  renderCategories();
  renderContacts(filtered);
}

function renderContacts(filtered) {
  elements.list.innerHTML = "";
  if (!filtered.length) {
    elements.list.innerHTML = [
      '<article class="empty-state">',
      "<h2>Keine Kontakte gefunden</h2>",
      '<p class="empty-copy">Passe die Suche an oder lege einen neuen Kontakt an.</p>',
      "</article>",
    ].join("");
    return;
  }

  filtered.forEach((contact, index) => {
    const relation = contacts.find((item) => item.id === contact.relationContactId)?.name;
    const childrenInfo = (contact.children || [])
      .map((child) => `${child.name} (${child.gender || "?"})`)
      .join(", ");
    const card = elements.template.content.firstElementChild.cloneNode(true);
    card.style.setProperty("--item-index", String(index + 1));
    card.querySelector(".person-avatar").textContent = getInitials(contact.name);
    card.querySelector(".person-name").textContent = contact.name || "Unbekannt";
    card.querySelector(".category-chip").textContent = contact.category || "Ohne Kategorie";
    card.querySelector(".person-meta").textContent = [
      contact.job,
      contact.address,
      formatFullDate(contact.birthday),
    ]
      .filter(Boolean)
      .join(" • ");
    card.querySelector(".person-highlight").textContent = buildContactHighlight(contact, relation);
    card.querySelector(".tags").innerHTML = [
      contact.relationship,
      contact.hobbies,
      contact.sportsInterests,
      contact.source,
    ]
      .filter(Boolean)
      .map((value) => `<li>${escapeHtml(value)}</li>`)
      .join("");

    const rows = [
      ["Ehepartner/in", contact.spouseName],
      ["Kinder", childrenInfo],
      ["Privates", contact.privateNotes],
      ["Berufliches", contact.workNotes],
      ["Politik", contact.politicalInterests],
      ["Kennengelernt über", contact.source],
      ["Gespräch", contact.conversationHints],
      ["Verknüpfter Kontakt", relation],
      ["Beziehungsart", contact.relationType],
    ]
      .filter(([, value]) => value)
      .map(
        ([label, value]) =>
          `<div class="detail-row"><strong>${escapeHtml(label)}</strong><p>${escapeHtml(value)}</p></div>`,
      )
      .join("");
    card.querySelector(".details-content").innerHTML = `${rows}<button class="btn" data-edit-id="${escapeHtml(contact.id)}">Bearbeiten</button>`;
    elements.list.appendChild(card);
  });
}

function renderStats(filtered) {
  const familyCount = contacts.filter((contact) => (contact.children || []).length || contact.spouseName).length;
  const linkedCount = contacts.filter((contact) => contact.relationContactId).length;
  const blocks = [
    ["Kontakte gesamt", contacts.length],
    ["Aktuelle Auswahl", filtered.length],
    ["Mit Familieninfos", familyCount],
    ["Verknüpfte Kontakte", linkedCount],
  ];
  elements.stats.innerHTML = blocks
    .map(
      ([label, value], index) =>
        `<article class="stat-card ${index === 0 ? "stat-card--accent" : ""}" style="--item-index:${index + 1}"><span>${label}</span><strong>${value}</strong></article>`,
    )
    .join("");
}

function renderCharts() {
  const counts = contacts.reduce((result, contact) => {
    const category = contact.category || "Ohne Kategorie";
    result[category] = (result[category] || 0) + 1;
    return result;
  }, {});
  const max = Math.max(1, ...Object.values(counts));
  elements.homeCharts.innerHTML =
    Object.entries(counts)
      .sort((a, b) => b[1] - a[1])
      .map(([category, count]) => {
        const width = Math.round((count / max) * 100);
        return [
          '<div class="bar-row">',
          `<div class="bar-row-meta"><strong>${escapeHtml(category)}</strong><span>${count}</span></div>`,
          `<div class="bar"><div style="width:${width}%"></div></div>`,
          "</div>",
        ].join("");
      })
      .join("") || '<p class="empty-copy">Noch keine Daten vorhanden.</p>';
}

function renderBirthdays() {
  const items = contacts
    .filter((contact) => contact.birthday)
    .sort((a, b) => nextBirthday(a.birthday) - nextBirthday(b.birthday))
    .slice(0, 5)
    .map((contact) => {
      const context = [contact.relationship, contact.job].filter(Boolean).join(" • ") || "Kontakt";
      return [
        '<li class="birthday-item">',
        `<div class="birthday-date">${escapeHtml(formatBirthdayCard(contact.birthday))}</div>`,
        `<div class="birthday-copy"><strong>${escapeHtml(contact.name)}</strong><span>${escapeHtml(context)}</span></div>`,
        "</li>",
      ].join("");
    })
    .join("");
  elements.birthdayList.innerHTML =
    items || '<li class="birthday-item"><div class="birthday-copy"><strong>Keine Geburtstage hinterlegt</strong><span>Geburtstage erscheinen automatisch hier.</span></div></li>';
}

function renderCategories() {
  const counts = contacts.reduce((result, contact) => {
    result[contact.category] = (result[contact.category] || 0) + 1;
    return result;
  }, {});
  elements.categoryOverview.innerHTML = categories
    .map(
      (category, index) => [
        `<button class="category-tile" data-category="${escapeHtml(category)}" style="--item-index:${index + 1}">`,
        `<span class="category-tile-count">${counts[category] || 0}</span>`,
        `<span class="category-tile-label">${escapeHtml(category)}</span>`,
        '<span class="category-tile-meta">Kontakte</span>',
        "</button>",
      ].join(""),
    )
    .join("");
}

function queueSync(delay = 350) {
  window.clearTimeout(syncTimer);
  syncTimer = window.setTimeout(() => syncWithServer(), delay);
}

async function syncWithServer({ manual = false } = {}) {
  if (!navigator.onLine) {
    setSyncStatus("offline", "Offline");
    return;
  }
  if (syncInFlight) {
    syncQueued = true;
    return;
  }

  syncInFlight = true;
  syncQueued = false;
  setSyncStatus("syncing", manual ? "Abgleich läuft" : "Synchronisiere");
  const sentClear = pendingClear;

  try {
    const response = await fetch("/api/sync", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      cache: "no-store",
      body: JSON.stringify({
        contacts,
        deletedContacts,
        categories,
        clearAll: sentClear,
      }),
    });
    if (!response.ok) {
      const error = new Error(`Synchronisierung fehlgeschlagen (${response.status})`);
      error.status = response.status;
      throw error;
    }

    const serverState = await response.json();
    if (!Array.isArray(serverState.contacts) || !Array.isArray(serverState.categories)) {
      throw new Error("Ungültige Serverantwort");
    }

    if (sentClear) pendingClear = false;
    mergeServerState(serverState);
    lastSyncAt = Date.now();
    localStorage.setItem(LAST_SYNC_KEY, String(lastSyncAt));
    persistLocalState();
    renderCategoryControls();
    render();
    renderLastSync();
    setSyncStatus("online", "Synchronisiert");
  } catch (error) {
    console.warn(error);
    const statusText = getSyncErrorText(error);
    setSyncStatus("offline", statusText, error?.message || statusText);
  } finally {
    syncInFlight = false;
    if (syncQueued) queueSync(100);
  }
}

function mergeServerState(serverState) {
  const contactMap = new Map();
  serverState.contacts.map(normalizeContact).forEach((contact) => contactMap.set(contact.id, contact));
  contacts.forEach((contact) => {
    const existing = contactMap.get(contact.id);
    if (!existing || contact.updatedAt >= existing.updatedAt) contactMap.set(contact.id, contact);
  });

  deletedContacts = mergeDeletedContacts(serverState.deletedContacts || [], deletedContacts);
  const deletedMap = new Map(deletedContacts.map((item) => [item.id, item.updatedAt]));
  contacts = Array.from(contactMap.values())
    .filter((contact) => (deletedMap.get(contact.id) || 0) < contact.updatedAt)
    .sort((a, b) => b.updatedAt - a.updatedAt);
  categories = uniqueCategories([...DEFAULT_CATEGORIES, ...serverState.categories, ...categories]);
}

function mergeDeletedContacts(...collections) {
  const map = new Map();
  collections.flat().forEach((item) => {
    if (!item || typeof item.id !== "string") return;
    const updatedAt = Number(item.updatedAt) || Date.now();
    if (updatedAt >= (map.get(item.id) || 0)) map.set(item.id, updatedAt);
  });
  return Array.from(map, ([id, updatedAt]) => ({ id, updatedAt }));
}

// crypto.randomUUID gibt es nur in sicheren Kontexten (HTTPS/localhost).
// Bei Zugriff per http://SERVER-IP wird daher auf getRandomValues ausgewichen.
function createId() {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();

  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function getSyncErrorText(error) {
  if (!navigator.onLine) return "Offline";
  if (error?.status === 401) return "Anmeldung erforderlich";
  if (error?.status === 404) return "API nicht gefunden";
  if (error?.status >= 500) return "Serverfehler";
  if (error instanceof TypeError) return "Server nicht erreichbar";
  return "Sync fehlgeschlagen";
}

function setSyncStatus(state, text, detail = text) {
  elements.syncStatusButton.classList.remove("is-local", "is-online", "is-offline", "is-syncing");
  elements.syncStatusButton.classList.add(`is-${state}`);
  elements.syncStatusText.textContent = text;
  elements.syncStatusButton.title = state === "online" ? "Synchronisiert – erneut abgleichen" : detail;
}

function renderLastSync() {
  elements.lastSyncText.textContent = lastSyncAt
    ? new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeStyle: "short" }).format(lastSyncAt)
    : "Noch nicht synchronisiert";
}

function buildContactHighlight(contact, relationName) {
  if (contact.conversationHints) return `Nächster Gesprächsanker: ${contact.conversationHints}`;
  if (relationName && contact.relationType) return `${contact.relationType} ${relationName}`;
  if (contact.spouseName) return `Familienkontext mit ${contact.spouseName}`;
  if ((contact.children || []).length) return `${contact.children.length} Kind${contact.children.length > 1 ? "er" : ""} hinterlegt`;
  return "Bereit für neue Notizen und Gesprächskontext.";
}

function getInitials(name = "") {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "?";
  return parts
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() || "")
    .join("");
}

function formatBirthdayCard(dateString = "") {
  if (!dateString) return "–";
  const [year, month, day] = dateString.split("-").map(Number);
  return new Intl.DateTimeFormat("de-DE", { day: "2-digit", month: "short" })
    .format(new Date(year, month - 1, day))
    .replace(".", "");
}

function formatFullDate(dateString = "") {
  if (!dateString) return "";
  const [year, month, day] = dateString.split("-").map(Number);
  return new Intl.DateTimeFormat("de-DE").format(new Date(year, month - 1, day));
}

// Nächster Geburtstag ab heute (heutige Geburtstage stehen vorne, nicht am Listenende).
function nextBirthday(dateString) {
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const [, month, day] = dateString.split("-").map(Number);
  const date = new Date(today.getFullYear(), month - 1, day);
  if (date < today) date.setFullYear(today.getFullYear() + 1);
  return date.getTime();
}

function escapeHtml(input = "") {
  return String(input)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function registerServiceWorker() {
  navigator.serviceWorker?.register("./sw.js").catch(() => {});
}
