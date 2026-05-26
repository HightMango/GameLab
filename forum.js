const API_BASE = "http://localhost:4000/api";

/** Порог (px): считаем, что пользователь «внизу» ленты */
const SCROLL_NEAR_BOTTOM_THRESHOLD = 50;

/** Часто используемые эмодзи для панели ввода */
const EMOJI_LIST = [
  "😀", "😂", "😍", "😎", "👍", "❤️", "🔥", "🎉",
  "😢", "😡", "😱", "🤔", "🍕", "⚽", "🐱", "🚀", "⭐"
];

let currentPinnedId = null;
/** id сообщения, у которого открыто меню модератора */
let openModMenuMessageId = null;

// Список онлайн-пользователей для автодополнения упоминаний
let currentOnlineUsers = [];
// Альтернативный (глобальный) список онлайн-пользователей, доступный из консоли
let onlineUsersList = [];

// Состояние выпадающего списка упоминаний
let mentionDropdownEl = null;
let mentionState = null; // { input, onSelect, items: [], selectedIndex }


function getToken() {
  return localStorage.getItem("gamelab_token");
}

function getStoredUser() {
  try {
    const raw = localStorage.getItem("gamelab_user");
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function isModerator() {
  const user = getStoredUser();
  const role = user?.role;
  return role === "moderator" || role === "admin";
}

function escapeHtml(text) {
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function formatMessageTime(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return "";
  }

  const now = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`;

  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const startOfYesterday = new Date(startOfToday);
  startOfYesterday.setDate(startOfYesterday.getDate() - 1);

  if (date >= startOfToday) {
    return `сегодня, ${time}`;
  }
  if (date >= startOfYesterday) {
    return `вчера, ${time}`;
  }

  const day = pad(date.getDate());
  const month = pad(date.getMonth() + 1);
  const year = date.getFullYear();
  return `${day}.${month}.${year}, ${time}`;
}

function hasMention(content, username) {
  if (!username || !content) {
    return false;
  }
  try {
    const esc = username.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    // Unicode-aware boundary: not preceded or followed by letter/number/underscore
    const pattern = new RegExp(`(^|[^\\p{L}\\p{N}_])@${esc}(?=$|[^\\p{L}\\p{N}_])`, "iu");
    return pattern.test(content);
  } catch (e) {
    // Fallback for environments without unicode property escapes
    const pattern = new RegExp(`(^|[^A-Za-z0-9_])@${username.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?=$|[^A-Za-z0-9_])`, "i");
    return pattern.test(content);
  }
}

async function apiFetch(path, options = {}) {
  const headers = {
    "Content-Type": "application/json",
    ...(options.headers || {})
  };
  const token = getToken();
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const response = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.error || "Request failed");
  }
  return data;
}

// ——— Скролл ленты ———

function getMessagesList() {
  return document.getElementById("chat-messages");
}

/** true, если пользователь прокрутил почти до конца ленты */
function isNearBottom(listEl) {
  if (!listEl) {
    return true;
  }
  const distanceFromBottom =
    listEl.scrollHeight - listEl.scrollTop - listEl.clientHeight;
  return distanceFromBottom < SCROLL_NEAR_BOTTOM_THRESHOLD;
}

/** Сохранить метрики скролла перед полной перерисовкой */
function captureScrollState(listEl) {
  return {
    wasNearBottom: isNearBottom(listEl),
    scrollTop: listEl?.scrollTop ?? 0,
    scrollHeight: listEl?.scrollHeight ?? 0
  };
}

/** Восстановить скролл после перерисовки (или прокрутить вниз) */
function applyScrollAfterRender(listEl, before, forceBottom = false) {
  if (!listEl) {
    return;
  }
  if (forceBottom || before.wasNearBottom) {
    listEl.scrollTop = listEl.scrollHeight;
    return;
  }
  const heightDiff = listEl.scrollHeight - before.scrollHeight;
  listEl.scrollTop = before.scrollTop + heightDiff;
}

function scrollMessagesToBottom() {
  const list = getMessagesList();
  if (list) {
    list.scrollTop = list.scrollHeight;
  }
}

// ——— Меню модератора (по клику на сообщение) ———

function closeModMenus() {
  document.querySelectorAll(".msg-mod-actions.is-open").forEach((el) => {
    el.classList.remove("is-open");
    el.setAttribute("aria-hidden", "true");
  });
  openModMenuMessageId = null;
}

function toggleModMenu(messageEl) {
  const actions = messageEl.querySelector(".msg-mod-actions");
  if (!actions) {
    return;
  }

  const id = Number.parseInt(messageEl.dataset.id, 10);

  if (openModMenuMessageId === id) {
    closeModMenus();
    return;
  }

  closeModMenus();
  actions.classList.add("is-open");
  actions.setAttribute("aria-hidden", "false");
  openModMenuMessageId = id;
}

/** Клик по автору / времени / тексту — показать или скрыть действия модератора */
function onModeratorMessageBodyClick(e) {
  if (!isModerator()) {
    return;
  }

  if (e.target.closest(".msg-mod-actions")) {
    return;
  }

  const clickable = e.target.closest(
    ".msg-author, .msg-time, .msg-text, .pinned-label"
  );
  if (!clickable) {
    return;
  }

  const messageEl = e.target.closest(".message");
  if (!messageEl) {
    return;
  }

  e.stopPropagation();
  toggleModMenu(messageEl);
}

function buildModeratorActions(message, pinnedId) {
  if (!isModerator()) {
    return "";
  }

  const isPinned = pinnedId === message.id;
  const pinLabel = isPinned ? "Открепить" : "Закрепить";
  const pinClass = isPinned ? "msg-unpin" : "msg-pin";

  return `
    <div class="msg-mod-actions" aria-hidden="true">
      <button type="button" class="msg-delete" data-id="${message.id}" aria-label="Удалить сообщение" title="Удалить">🗑️</button>
      <button type="button" class="${pinClass}" data-id="${message.id}" data-pinned="${isPinned}" aria-label="${pinLabel}" title="${pinLabel}">📌</button>
    </div>
  `;
}

function renderMessageEl(message, pinnedId) {
  const user = getStoredUser();
  const el = document.createElement("div");
  el.className = "message";
  el.dataset.id = String(message.id);

  if (hasMention(message.content, user?.username)) {
    el.classList.add("mention");
  }

  const escapedContent = escapeHtml(message.content);
  const contentWithMentions = wrapMentions(escapedContent);

  el.innerHTML = `
    <span class="msg-author">${escapeHtml(message.username)}</span>
    <span class="msg-time">${formatMessageTime(message.createdAt)}</span>
    <p class="msg-text">${contentWithMentions}</p>
    ${buildModeratorActions(message, pinnedId)}
  `;

  return el;
}

function renderPinned(pinned, pinnedId) {
  const container = document.getElementById("chat-pinned");
  if (!container) {
    return;
  }

  if (!pinned) {
    container.hidden = true;
    container.innerHTML = "";
    return;
  }

  container.hidden = false;
  const user = getStoredUser();
  const mentionClass = hasMention(pinned.content, user?.username) ? " mention" : "";
  const modActions = buildModeratorActions(pinned, pinnedId);
  const escapedContent = escapeHtml(pinned.content);
  const contentWithMentions = wrapMentions(escapedContent);

  container.innerHTML = `
    <div class="message message-pinned${mentionClass}" data-id="${pinned.id}">
      <span class="pinned-label">📌 Закреплено</span>
      <span class="msg-author">${escapeHtml(pinned.username)}</span>
      <span class="msg-time">${formatMessageTime(pinned.createdAt)}</span>
      <p class="msg-text">${contentWithMentions}</p>
      ${modActions}
    </div>
  `;
}

function renderMessages(messages, pinned, pinnedId, scrollOptions = {}) {
  const list = getMessagesList();
  if (!list) {
    return;
  }

  const scrollBefore = captureScrollState(list);
  const { forceBottom = false } = scrollOptions;

  renderPinned(pinned, pinnedId);

  const pinnedInFeed = pinned ? new Set([pinned.id]) : new Set();
  const fragment = document.createDocumentFragment();

  for (const message of messages) {
    if (pinnedInFeed.has(message.id)) {
      continue;
    }
    fragment.appendChild(renderMessageEl(message, pinnedId));
  }

  list.innerHTML = "";
  list.appendChild(fragment);

  closeModMenus();
  applyScrollAfterRender(list, scrollBefore, forceBottom);
}

function renderOnline(users) {
  const list = document.getElementById("online-list");
  const count = document.getElementById("online-count");
  if (!list || !count) {
    return;
  }

  if (!users.length) {
    list.innerHTML = '<p class="online-empty">No one online</p>';
    count.textContent = "0 users online";
    return;
  }

  list.innerHTML = users
    .map(
      (name) => `
        <div class="online-item">
          <span class="online-dot"></span>
          <span class="online-name">${escapeHtml(name)}</span>
        </div>
      `
    )
    .join("");

  const label = users.length === 1 ? "user" : "users";
  count.textContent = `${users.length} ${label} online`;
}

async function loadMessages() {
  const data = await apiFetch("/forum/messages");
  currentPinnedId = data.pinned?.id ?? null;
  renderMessages(data.messages || [], data.pinned || null, currentPinnedId);
}

async function loadOnline() {
  const data = await apiFetch("/forum/online");
  const users = data.users || [];
  // Сохранить список онлайн-пользователей для автодополнения
  currentOnlineUsers = users;
  // Обновить дополнительные точки доступа к списку
  onlineUsersList = users;
  try { window.currentOnlineUsers = users; } catch (e) {}
  renderOnline(users);

  // Если выпадающий список открыт и мы сейчас в режиме упоминания, обновим его
  try {
    if (mentionState && mentionState.input) {
      const frag = getCurrentMentionFragment(mentionState.input);
      if (frag !== null) {
        updateMentionDropdown(frag, mentionState.input, mentionState.onSelect);
      } else {
        hideMentionDropdown();
      }
    }
  } catch (e) {
    // Не критично — игнорируем любые ошибки обновления упоминаний
    console.error(e);
  }
}

/* ===== Автодополнение упоминаний (@username) ===== */
function getCurrentMentionFragment(inputElement) {
  if (!inputElement) return null;
  const pos = inputElement.selectionStart ?? inputElement.value.length;
  const value = inputElement.value || "";
  const atIndex = value.lastIndexOf("@", pos - 1);
  if (atIndex === -1) return null;
  const fragment = value.slice(atIndex + 1, pos);
  // Если между @ и курсором есть пробелы — это не упоминание
  if (/\s/.test(fragment)) return null;
  return fragment;
}

// Заменяет в уже экранированном тексте вхождения @username на
// <span class="mention-text">@username</span>
function wrapMentions(escapedText) {
  if (!escapedText) return escapedText;
  try {
    // Unicode-aware: words starting with @ followed by letters/numbers/underscore
    return escapedText.replace(/(^|[^\p{L}\p{N}_])(@[\p{L}\p{N}_]+)/gu, (m, p1, p2) => {
      return p1 + '<span class="mention-text">' + p2 + '</span>';
    });
  } catch (e) {
    // Fallback for older engines: basic latin + cyrillic
    return escapedText.replace(/(^|\s)(@[A-Za-zА-Яа-я0-9_]+)/g, (m, p1, p2) => {
      return p1 + '<span class="mention-text">' + p2 + '</span>';
    });
  }
}

function createMentionDropdown(filterText, inputElement, onSelect) {
  if (!mentionDropdownEl) {
    mentionDropdownEl = document.createElement("div");
    mentionDropdownEl.className = "mention-dropdown";
    // rely on forum.css for visuals; set minimal attributes for accessibility
    mentionDropdownEl.setAttribute('role', 'listbox');
    mentionDropdownEl.setAttribute('aria-hidden', 'true');
    mentionDropdownEl.style.display = "none";
    document.body.appendChild(mentionDropdownEl);
  }
  mentionState = { input: inputElement, onSelect: onSelect, items: [], selectedIndex: -1 };
  updateMentionDropdown(filterText, inputElement, onSelect);
  return mentionDropdownEl;
}

function updateMentionDropdown(filterText, inputElement, onSelect) {
  if (!inputElement) return;
  if (!mentionDropdownEl) {
    createMentionDropdown(filterText, inputElement, onSelect);
    return;
  }

  const users = Array.isArray(currentOnlineUsers) ? currentOnlineUsers : [];
  const q = String(filterText || "").toLowerCase();
  const matched = q === "" ? users.slice() : users.filter((u) => u.toLowerCase().startsWith(q));

  if (!mentionState) {
    mentionState = { input: inputElement, onSelect: onSelect, items: [], selectedIndex: -1 };
  }
  mentionState.items = matched;
  mentionState.onSelect = onSelect;
  mentionState.input = inputElement;
  mentionState.selectedIndex = matched.length ? 0 : -1;

  // Построить список безопасно через DOM API
  mentionDropdownEl.innerHTML = "";
  if (!matched.length) {
    const empty = document.createElement("div");
    empty.className = "mention-empty";
    empty.textContent = "Пользователь не найден";
    mentionDropdownEl.appendChild(empty);
  } else {
    matched.forEach((name, idx) => {
      const item = document.createElement("div");
      item.className = "mention-item";
      item.dataset.index = String(idx);
      item.dataset.name = name;
      item.textContent = name;
      item.setAttribute('role', 'option');
      item.tabIndex = -1;
      item.addEventListener("mousedown", (e) => {
        // mousedown вместо click чтобы предотвратить потерю фокуса до обработки
        e.preventDefault();
        onSelect && onSelect(name);
        hideMentionDropdown();
      });
      item.addEventListener('mouseenter', () => {
        if (mentionState) {
          mentionState.selectedIndex = idx;
          highlightMentionSelection();
        }
      });
      mentionDropdownEl.appendChild(item);
    });
  }

  // Позиционировать под полем ввода
  const rect = inputElement.getBoundingClientRect();
  const scrollY = window.scrollY || window.pageYOffset;
  const scrollX = window.scrollX || window.pageXOffset;
  mentionDropdownEl.style.left = (rect.left + scrollX) + "px";
  mentionDropdownEl.style.top = (rect.bottom + scrollY) + "px";
  mentionDropdownEl.style.minWidth = rect.width + "px";
  mentionDropdownEl.style.display = "block";
  mentionDropdownEl.setAttribute('aria-hidden', 'false');

  highlightMentionSelection();
}

function highlightMentionSelection() {
  if (!mentionDropdownEl || !mentionState) return;
  const items = Array.from(mentionDropdownEl.querySelectorAll(".mention-item"));
  items.forEach((el, idx) => {
    if (idx === mentionState.selectedIndex) {
      el.classList.add("active");
    } else {
      el.classList.remove("active");
    }
  });
  const sel = items[mentionState.selectedIndex];
  if (sel) sel.scrollIntoView({ block: "nearest" });
}

function hideMentionDropdown() {
  if (!mentionDropdownEl) return;
  mentionDropdownEl.style.display = "none";
  mentionDropdownEl.setAttribute('aria-hidden', 'true');
  mentionDropdownEl.innerHTML = "";
  mentionState = null;
}


function appendMessage(message) {
  const list = getMessagesList();
  if (!list) {
    return;
  }
  if (currentPinnedId === message.id) {
    return;
  }
  list.appendChild(renderMessageEl(message, currentPinnedId));
  scrollMessagesToBottom();
}

function setupAuthUi() {
  const token = getToken();
  const form = document.getElementById("chat-form");
  const input = document.getElementById("chat-input");
  const hint = document.getElementById("chat-auth-hint");

  if (token) {
    if (hint) {
      hint.hidden = true;
    }
    if (form) {
      form.hidden = false;
    }
    if (input) {
      input.disabled = false;
    }
    return;
  }

  if (hint) {
    hint.hidden = false;
  }
  if (form) {
    form.hidden = true;
  }
}

// ——— Панель эмодзи ———

function insertEmojiAtCursor(input, emoji) {
  if (!input) {
    return;
  }

  const start = input.selectionStart ?? input.value.length;
  const end = input.selectionEnd ?? input.value.length;
  const before = input.value.slice(0, start);
  const after = input.value.slice(end);
  input.value = before + emoji + after;

  const newPos = start + emoji.length;
  input.setSelectionRange(newPos, newPos);
  input.focus();
}

function setupEmojiPicker() {
  const panel = document.getElementById("emoji-panel");
  const toggle = document.getElementById("emoji-toggle");
  const input = document.getElementById("chat-input");

  if (!panel || !toggle) {
    return;
  }

  panel.innerHTML = EMOJI_LIST.map(
    (emoji) =>
      `<button type="button" class="emoji-btn" data-emoji="${emoji}" role="menuitem" aria-label="${emoji}">${emoji}</button>`
  ).join("");

  function isPanelOpen() {
    return !panel.hidden;
  }

  function openPanel() {
    panel.hidden = false;
    toggle.setAttribute("aria-expanded", "true");
  }

  function closePanel() {
    panel.hidden = true;
    toggle.setAttribute("aria-expanded", "false");
  }

  function togglePanel() {
    if (isPanelOpen()) {
      closePanel();
    } else {
      openPanel();
    }
  }

  toggle.addEventListener("click", (e) => {
    e.stopPropagation();
    togglePanel();
  });

  panel.addEventListener("click", (e) => {
    const btn = e.target.closest(".emoji-btn");
    if (!btn) {
      return;
    }
    e.stopPropagation();
    const emoji = btn.dataset.emoji;
    if (emoji) {
      insertEmojiAtCursor(input, emoji);
    }
  });

  document.addEventListener("click", (e) => {
    if (
      !e.target.closest("#emoji-panel") &&
      !e.target.closest("#emoji-toggle")
    ) {
      closePanel();
    }
  });
}

document.addEventListener("DOMContentLoaded", () => {
  const form = document.getElementById("chat-form");
  const input = document.getElementById("chat-input");
  const messages = getMessagesList();
  const pinned = document.getElementById("chat-pinned");

  if (!messages) {
    return;
  }

  setupAuthUi();
  setupEmojiPicker();

  // ===== Настройка автодополнения упоминаний (@) =====
  if (input) {
    input.addEventListener("input", (e) => {
      const frag = getCurrentMentionFragment(input);
      if (frag !== null) {
        // Показать/обновить выпадающий список
        const onSelect = (name) => {
          // Вставить @name с пробелом и сохранить курсор
          const pos = input.selectionStart ?? input.value.length;
          const value = input.value || "";
          const atIndex = value.lastIndexOf("@", pos - 1);
          if (atIndex === -1) return;
          const before = value.slice(0, atIndex);
          const after = value.slice(pos);
          input.value = before + "@" + name + " " + after;
          const newPos = before.length + 1 + name.length + 1;
          input.setSelectionRange(newPos, newPos);
          input.focus();
        };

        if (!mentionDropdownEl) {
          createMentionDropdown(frag, input, onSelect);
        } else {
          updateMentionDropdown(frag, input, onSelect);
        }
      } else {
        hideMentionDropdown();
      }
    });

    input.addEventListener("keydown", (e) => {
      if (!mentionState) return;
      if (e.key === "ArrowDown") {
        e.preventDefault();
        const max = (mentionState.items && mentionState.items.length) ? mentionState.items.length - 1 : 0;
        mentionState.selectedIndex = Math.min(max, (mentionState.selectedIndex || 0) + 1);
        highlightMentionSelection();
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        mentionState.selectedIndex = Math.max(0, (mentionState.selectedIndex || 0) - 1);
        highlightMentionSelection();
        return;
      }
      if (e.key === "Enter") {
        if (mentionState && mentionState.selectedIndex >= 0 && mentionState.items && mentionState.items.length) {
          e.preventDefault();
          const name = mentionState.items[mentionState.selectedIndex];
          mentionState.onSelect && mentionState.onSelect(name);
          hideMentionDropdown();
        }
      }
      if (e.key === "Escape") {
        if (mentionState) {
          hideMentionDropdown();
          e.preventDefault();
        }
      }
    });

    document.addEventListener("mousedown", (ev) => {
      if (!mentionDropdownEl) return;
      if (ev.target.closest && ev.target.closest('.mention-dropdown')) return;
      if (ev.target.closest && ev.target.closest('#chat-input')) return;
      if (ev.target.closest && (ev.target.closest('#emoji-panel') || ev.target.closest('#emoji-toggle'))) return;
      hideMentionDropdown();
    });

    input.addEventListener("blur", () => {
      // Небольшая задержка чтобы обработать клики по выпадающему списку
      setTimeout(() => {
        if (document.activeElement && document.activeElement.closest && document.activeElement.closest('.mention-dropdown')) {
          return;
        }
        hideMentionDropdown();
      }, 150);
    });
  }

  loadMessages().catch((err) => console.error(err));
  loadOnline().catch((err) => console.error(err));

  setInterval(() => {
    loadMessages().catch((err) => console.error(err));
  }, 5000);

  setInterval(() => {
    loadOnline().catch((err) => console.error(err));
  }, 10000);

  form?.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!getToken()) {
      window.location.href = "auth.html";
      return;
    }

    const text = input?.value.trim();
    if (!text) {
      return;
    }

    try {
      const message = await apiFetch("/forum/messages", {
        method: "POST",
        body: JSON.stringify({ content: text })
      });
      appendMessage(message);
      // Закрыть выпадающий список упоминаний и очистить поле
      hideMentionDropdown();
      if (input) {
        input.value = "";
      }
    } catch (err) {
      alert(err.message || "Failed to send message");
    }
  });

  async function handleDelete(id) {
    await apiFetch(`/forum/messages/${id}`, { method: "DELETE" });
    document.querySelector(`.message[data-id="${id}"]`)?.remove();
    if (openModMenuMessageId === id) {
      openModMenuMessageId = null;
    }
    if (currentPinnedId === id) {
      currentPinnedId = null;
      if (pinned) {
        pinned.hidden = true;
        pinned.innerHTML = "";
      }
    }
  }

  async function handlePin(messageId) {
    const body =
      messageId == null ? { messageId: null } : { messageId };
    const data = await apiFetch("/forum/pin", {
      method: "POST",
      body: JSON.stringify(body)
    });
    currentPinnedId = data.pinned?.id ?? null;
    await loadMessages();
  }

  function onChatClick(e) {
    const deleteBtn = e.target.closest(".msg-delete");
    if (deleteBtn) {
      e.preventDefault();
      e.stopPropagation();
      const id = Number.parseInt(deleteBtn.dataset.id, 10);
      closeModMenus();
      handleDelete(id).catch((err) => alert(err.message));
      return;
    }

    const pinBtn = e.target.closest(".msg-pin, .msg-unpin");
    if (pinBtn) {
      e.preventDefault();
      e.stopPropagation();
      const isPinned = pinBtn.dataset.pinned === "true";
      const id = Number.parseInt(pinBtn.dataset.id, 10);
      closeModMenus();
      handlePin(isPinned ? null : id).catch((err) => alert(err.message));
      return;
    }

    onModeratorMessageBodyClick(e);
  }

  messages.addEventListener("click", onChatClick);
  pinned?.addEventListener("click", onChatClick);

  document.addEventListener("click", (e) => {
    if (
      !e.target.closest(".message") &&
      !e.target.closest(".chat-pinned")
    ) {
      closeModMenus();
    }
  });
});
