// Oberfläche der geteilten Einkaufsliste.

const $ = (sel) => document.querySelector(sel);
const state = {
  me: null,
  family: null,
  aiAvailable: false,
  items: [],
  memory: [],
  stores: [],
  members: [],
  editingItem: null,
  events: null,
};

// --- Server-Anfragen -----------------------------------------------------------
async function api(path, { method = "GET", body } = {}) {
  const res = await fetch(`/api${path}`, {
    method,
    headers: body ? { "Content-Type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
    credentials: "same-origin",
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const error = new Error(data.error || "Da ist etwas schiefgelaufen.");
    error.status = res.status;
    throw error;
  }
  return data;
}

const key = (s) => s.replace(/\s+/g, " ").trim().toLocaleLowerCase("de-AT");

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "class") node.className = v;
    else if (k === "dataset") Object.assign(node.dataset, v);
    else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== null && v !== false) node.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children.flat()) if (c != null) node.append(c);
  return node;
}

// --- Ansichten -----------------------------------------------------------------
function show(view) {
  for (const id of ["view-auth", "view-family", "view-list"]) $(`#${id}`).hidden = id !== view;
}

async function boot() {
  try {
    const me = await api("/me");
    state.me = me.user;
    state.family = me.family;
    state.aiAvailable = me.aiAvailable;
  } catch (error) {
    if (error.status === 401) return show("view-auth");
    toast("Server nicht erreichbar. Bitte später nochmal versuchen.");
    return show("view-auth");
  }
  if (!state.family) {
    stopEvents();
    return show("view-family");
  }
  show("view-list");
  $("#family-name").textContent = state.family.name;
  await refresh();
  startEvents();
}

async function refresh() {
  try {
    const data = await api("/state");
    Object.assign(state, data);
    renderList();
    renderSuggestions();
  } catch (error) {
    if (error.status === 401 || error.status === 403) boot();
  }
}

// Live-Aktualisierung: Wenn jemand anderer etwas ändert, laden wir neu.
function startEvents() {
  stopEvents();
  const es = new EventSource("/api/events");
  es.addEventListener("changed", () => refresh());
  es.onerror = () => {
    // Der Browser verbindet sich automatisch neu; danach einmal neu laden.
    es.onopen = () => refresh();
  };
  state.events = es;
}
function stopEvents() {
  state.events?.close();
  state.events = null;
}
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && state.family) refresh();
});

// --- Anmelden / Registrieren --------------------------------------------------
let authMode = "login";
for (const tab of document.querySelectorAll("[data-auth-tab]")) {
  tab.addEventListener("click", () => {
    authMode = tab.dataset.authTab;
    document.querySelectorAll("[data-auth-tab]").forEach((t) => t.classList.toggle("active", t === tab));
    document.querySelector(".register-only").hidden = authMode !== "register";
    $("#auth-submit").textContent = authMode === "login" ? "Anmelden" : "Konto erstellen";
    $("#form-auth").password.autocomplete = authMode === "login" ? "current-password" : "new-password";
    $("#auth-error").textContent = "";
  });
}
$("#form-auth").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = e.target;
  $("#auth-error").textContent = "";
  try {
    await api(authMode === "login" ? "/login" : "/register", {
      method: "POST",
      body: { username: f.username.value, password: f.password.value, displayName: f.displayName.value },
    });
    f.reset();
    boot();
  } catch (error) {
    $("#auth-error").textContent = error.message;
  }
});

// --- Familie -------------------------------------------------------------------
$("#form-join").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("#family-error").textContent = "";
  try {
    const res = await api("/families/join", { method: "POST", body: { code: e.target.code.value } });
    e.target.reset();
    toast(`Willkommen in ${res.name}!`);
    boot();
  } catch (error) {
    $("#family-error").textContent = error.message;
  }
});
$("#form-create").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("#family-error").textContent = "";
  try {
    const res = await api("/families", { method: "POST", body: { name: e.target.name.value } });
    e.target.reset();
    toast(`Familie erstellt. Euer Code: ${res.code}`, null, 8000);
    boot();
  } catch (error) {
    $("#family-error").textContent = error.message;
  }
});

// --- Liste anzeigen ------------------------------------------------------------
function renderList() {
  const list = $("#list");
  list.replaceChildren();
  const open = state.items.filter((i) => !i.done);
  const done = state.items.filter((i) => i.done);

  $("#empty").hidden = state.items.length > 0;
  $("#clear-done").hidden = done.length === 0;
  $("#list-count").textContent =
    open.length === 0 ? "Alles erledigt" : open.length === 1 ? "1 Sache offen" : `${open.length} Sachen offen`;

  // Nach Supermarkt gruppieren: zuerst Einträge ohne Supermarkt, dann alphabetisch.
  const groups = new Map();
  for (const item of open) {
    const g = item.store || "";
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(item);
  }
  const names = [...groups.keys()].sort((a, b) => (a === "" ? -1 : b === "" ? 1 : a.localeCompare(b, "de")));
  const showTitles = names.length > 1 || names[0] !== "";
  for (const name of names) {
    if (showTitles) list.append(el("div", { class: "group-title" }, name || "Ohne Supermarkt"));
    list.append(el("div", { class: "group" }, groups.get(name).map(renderItem)));
  }
  if (done.length) {
    list.append(el("div", { class: "group-title" }, "Erledigt"));
    list.append(el("div", { class: "group" }, done.map(renderItem)));
  }
}

function renderItem(item) {
  const storeButton = item.store
    ? el("button", { class: "store-tag", type: "button", onclick: () => openItem(item) }, item.store)
    : item.done
      ? null
      : el("button", { class: "store-tag add", type: "button", onclick: () => openItem(item) }, "+ Supermarkt");
  return el(
    "div",
    { class: `item${item.done ? " done" : ""}` },
    el(
      "button",
      {
        class: "check",
        type: "button",
        "aria-label": item.done ? `${item.name} wieder offen` : `${item.name} erledigt`,
        onclick: () => toggleDone(item),
      },
      item.done ? "✓" : "",
    ),
    el(
      "button",
      { class: "item-main", type: "button", onclick: () => openItem(item) },
      el("span", { class: "item-name" }, item.name),
      item.added_by ? el("span", { class: "item-sub" }, `von ${item.added_by}`) : null,
    ),
    storeButton,
  );
}

async function toggleDone(item) {
  item.done = !item.done; // sofort anzeigen
  renderList();
  try {
    await api(`/items/${item.id}`, { method: "PATCH", body: { done: item.done } });
  } catch (error) {
    toast(error.message);
    refresh();
  }
}

$("#clear-done").addEventListener("click", async () => {
  await api("/items/clear-done", { method: "POST" }).catch((e) => toast(e.message));
  refresh();
});

// --- Hinzufügen mit Vorschlägen aus dem Gedächtnis --------------------------
const input = $("#add-input");

function renderSuggestions() {
  const box = $("#suggestions");
  box.replaceChildren();
  const typed = key(input.value);
  if (!typed) return;
  const onList = new Set(state.items.filter((i) => !i.done).map((i) => key(i.name)));
  const starts = [];
  const contains = [];
  for (const m of state.memory) {
    const k = key(m.name);
    if (k === typed && onList.has(k)) continue;
    if (onList.has(k)) continue;
    if (k.startsWith(typed)) starts.push(m);
    else if (typed.length >= 2 && k.includes(typed)) contains.push(m);
  }
  for (const m of [...starts, ...contains].slice(0, 8)) {
    const idx = key(m.name).indexOf(typed);
    const label =
      idx >= 0
        ? [m.name.slice(0, idx), el("b", {}, m.name.slice(idx, idx + typed.length)), m.name.slice(idx + typed.length)]
        : [m.name];
    box.append(
      el(
        "button",
        {
          class: "suggestion",
          type: "button",
          // mousedown verhindert, dass die Tastatur am Handy zuklappt
          onmousedown: (e) => e.preventDefault(),
          onclick: () => addItem(m.name),
        },
        ...label,
      ),
    );
  }
}
input.addEventListener("input", renderSuggestions);

$("#form-add").addEventListener("submit", (e) => {
  e.preventDefault();
  const value = input.value.trim();
  if (!value) return;
  // Gibt es genau dieses Produkt schon im Gedächtnis, dessen Schreibweise nehmen
  addItem(value);
});

async function addItem(name) {
  try {
    const added = await api("/items", { method: "POST", body: { name } });
    input.value = "";
    renderSuggestions();
    await refresh();
    const item = state.items.find((i) => i.id === added.id);
    toast(`${added.name} hinzugefügt`, item ? { label: "Supermarkt wählen", run: () => openItem(item) } : null);
  } catch (error) {
    toast(error.message);
  }
  input.focus();
}

// --- Eintrag bearbeiten: Supermarkt -----------------------------------------
function openItem(item) {
  state.editingItem = item;
  $("#item-title").textContent = item.name;
  $("#item-meta").textContent = item.added_by ? `Hinzugefügt von ${item.added_by}` : "";
  $("#item-store").value = item.store || "";
  const chips = $("#store-chips");
  chips.replaceChildren(
    ...state.stores.map((s) =>
      el("button", { class: "chip", type: "button", onclick: () => ($("#item-store").value = s) }, s),
    ),
  );
  hideToast();
  $("#dlg-item").showModal();
}
$("#form-item").addEventListener("submit", async (e) => {
  e.preventDefault();
  const item = state.editingItem;
  $("#dlg-item").close();
  try {
    await api(`/items/${item.id}`, { method: "PATCH", body: { store: $("#item-store").value.trim() || null } });
    refresh();
  } catch (error) {
    toast(error.message);
  }
});

// --- Sprachfunktion ------------------------------------------------------------
const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
let recognition = null;
let recording = false;
let parsedItems = [];

function openVoice() {
  parsedItems = [];
  $("#voice-text").value = "";
  $("#voice-result").hidden = true;
  $("#voice-add").hidden = true;
  $("#voice-parse").hidden = false;
  $("#voice-error").textContent = "";
  if (!SpeechRecognition) {
    $("#voice-record").hidden = true;
    $("#voice-status").textContent =
      "Dieser Browser kann leider keine Sprache erkennen (am besten Chrome oder Safari verwenden). Du kannst den Satz aber hier eintippen.";
  } else {
    $("#voice-status").textContent = "Bitte sprich jetzt deine Einkaufsliste";
  }
  if (!state.aiAvailable) {
    $("#voice-hint").textContent +=
      " (Hinweis: Die KI ist noch nicht eingerichtet, es wird eine einfachere Erkennung verwendet.)";
  }
  $("#dlg-voice").showModal();
  if (SpeechRecognition) startRecording();
}

function startRecording() {
  if (recording) return;
  recognition = new SpeechRecognition();
  recognition.lang = "de-AT";
  recognition.continuous = true;
  recognition.interimResults = true;
  const before = $("#voice-text").value.trim();
  recognition.onresult = (event) => {
    let text = "";
    for (const result of event.results) text += result[0].transcript;
    $("#voice-text").value = [before, text.trim()].filter(Boolean).join(" ");
  };
  recognition.onerror = (event) => {
    if (event.error === "not-allowed" || event.error === "service-not-allowed") {
      $("#voice-error").textContent = "Bitte erlaube den Zugriff aufs Mikrofon.";
    } else if (event.error !== "no-speech" && event.error !== "aborted") {
      $("#voice-error").textContent = "Die Spracherkennung hat nicht geklappt. Du kannst den Text auch eintippen.";
    }
  };
  recognition.onend = () => {
    recording = false;
    $("#voice-record").classList.remove("recording");
    $("#voice-status").textContent = $("#voice-text").value
      ? "Fertig? Dann drück auf „Verstehen“."
      : "Drück auf das Mikrofon, um zu sprechen.";
  };
  try {
    recognition.start();
    recording = true;
    $("#voice-record").classList.add("recording");
    $("#voice-status").textContent = "Ich höre zu … zum Beenden nochmal drücken";
  } catch {
    recording = false;
  }
}
function stopRecording() {
  if (recognition && recording) recognition.stop();
}

$("#voice-record").addEventListener("click", () => (recording ? stopRecording() : startRecording()));
$("#dlg-voice").addEventListener("close", stopRecording);

$("#voice-parse").addEventListener("click", async () => {
  stopRecording();
  const text = $("#voice-text").value.trim();
  $("#voice-error").textContent = "";
  if (!text) {
    $("#voice-error").textContent = "Es wurde noch nichts gesagt oder eingetippt.";
    return;
  }
  const button = $("#voice-parse");
  button.disabled = true;
  button.textContent = "Moment …";
  try {
    const res = await api("/voice", { method: "POST", body: { text } });
    parsedItems = res.items;
    renderVoiceResult();
  } catch (error) {
    $("#voice-error").textContent = error.message;
  } finally {
    button.disabled = false;
    button.textContent = "Verstehen";
  }
});

function renderVoiceResult() {
  const box = $("#voice-result");
  box.hidden = false;
  if (!parsedItems.length) {
    box.replaceChildren(el("p", { class: "muted small" }, "Ich habe kein Produkt erkannt. Versuch es nochmal."));
    $("#voice-add").hidden = true;
    return;
  }
  box.replaceChildren(
    el("p", { class: "small muted" }, "Das habe ich verstanden – du kannst noch etwas ändern:"),
    ...parsedItems.map((item, index) =>
      el(
        "div",
        { class: "voice-row" },
        el("input", {
          class: "v-name",
          value: item.name,
          "aria-label": "Produkt",
          oninput: (e) => (parsedItems[index].name = e.target.value),
        }),
        el("input", {
          class: "v-store",
          value: item.store || "",
          placeholder: "Supermarkt",
          "aria-label": "Supermarkt",
          oninput: (e) => (parsedItems[index].store = e.target.value),
        }),
        el(
          "button",
          {
            type: "button",
            "aria-label": "Entfernen",
            onclick: () => {
              parsedItems.splice(index, 1);
              renderVoiceResult();
            },
          },
          "✕",
        ),
      ),
    ),
  );
  $("#voice-add").hidden = false;
}

$("#voice-add").addEventListener("click", async () => {
  const items = parsedItems
    .map((i) => ({ name: i.name.trim(), store: (i.store || "").trim() || null }))
    .filter((i) => i.name);
  try {
    const res = await api("/items/bulk", { method: "POST", body: { items } });
    $("#dlg-voice").close();
    let message = `${res.added.length} ${res.added.length === 1 ? "Sache" : "Sachen"} hinzugefügt`;
    if (res.skipped.length) message += ` (schon auf der Liste: ${res.skipped.join(", ")})`;
    toast(message);
    refresh();
  } catch (error) {
    $("#voice-error").textContent = error.message;
  }
});

// --- Einstellungen -------------------------------------------------------------
function openSettings() {
  $("#me-name").textContent = state.me.displayName;
  $("#settings-family").textContent = state.family.name;
  $("#settings-code").textContent = state.family.code;
  $("#settings-members").textContent = state.members.join(", ");
  renderMemoryChips();
  $("#dlg-settings").showModal();
}
function renderMemoryChips() {
  const box = $("#memory-chips");
  if (!state.memory.length) {
    box.replaceChildren(el("span", { class: "small muted" }, "Noch leer."));
    return;
  }
  box.replaceChildren(
    ...[...state.memory]
      .sort((a, b) => a.name.localeCompare(b.name, "de"))
      .map((m) =>
        el(
          "button",
          {
            class: "chip",
            type: "button",
            "aria-label": `${m.name} aus dem Gedächtnis löschen`,
            onclick: async () => {
              if (!confirm(`„${m.name}“ aus dem Gedächtnis löschen?`)) return;
              await api(`/memory/${m.id}`, { method: "DELETE" }).catch((e) => toast(e.message));
              await refresh();
              renderMemoryChips();
            },
          },
          m.name,
        ),
      ),
  );
}

// --- Allgemeine Knöpfe ---------------------------------------------------------
document.addEventListener("click", async (e) => {
  const target = e.target.closest("[data-action]");
  if (!target) return;
  const action = target.dataset.action;
  if (action === "close-dialog") target.closest("dialog")?.close();
  if (action === "open-settings") openSettings();
  if (action === "open-voice") openVoice();
  if (action === "delete-item") {
    const item = state.editingItem;
    $("#dlg-item").close();
    await api(`/items/${item.id}`, { method: "DELETE" }).catch((err) => toast(err.message));
    refresh();
  }
  if (action === "copy-code") {
    try {
      await navigator.clipboard.writeText(state.family.code);
      toast("Code kopiert");
    } catch {
      toast(`Code: ${state.family.code}`);
    }
  }
  if (action === "leave-family") {
    if (!confirm("Willst du die Familie wirklich verlassen? Mit dem Code kannst du später wieder beitreten.")) return;
    await api("/families/leave", { method: "POST" }).catch((err) => toast(err.message));
    $("#dlg-settings").close();
    boot();
  }
  if (action === "logout") {
    await api("/logout", { method: "POST" }).catch(() => {});
    document.querySelectorAll("dialog[open]").forEach((d) => d.close());
    stopEvents();
    state.family = null;
    show("view-auth");
  }
});

// --- Kurze Hinweise -----------------------------------------------------------
let toastTimer = null;
function toast(message, action = null, duration = 4000) {
  const box = $("#toast");
  box.replaceChildren(el("span", {}, message));
  if (action) {
    box.append(
      el("button", { type: "button", onclick: () => { hideToast(); action.run(); } }, action.label),
    );
  }
  box.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, action ? Math.max(duration, 6000) : duration);
}
function hideToast() {
  $("#toast").hidden = true;
}

boot();
