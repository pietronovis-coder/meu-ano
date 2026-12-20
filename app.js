(function () {
  "use strict";

  const STORAGE_KEY = "meu-ano-dados-v1";
  const CLIENT_KEY = "meu-ano-google-cliente-v1";
  const ACCOUNT_KEY = "meu-ano-google-conta-v1";
  const SESSION_KEY = "meu-ano-google-sessao-v1";
  const THEME_KEY = "meu-ano-tema-v1";
  const GOOGLE_CALENDAR_SCOPE = "https://www.googleapis.com/auth/calendar.events.owned";
  const GOOGLE_EMAIL_SCOPE = "https://www.googleapis.com/auth/userinfo.email";
  const GOOGLE_SCOPE = GOOGLE_CALENDAR_SCOPE + " " + GOOGLE_EMAIL_SCOPE;
  const GOOGLE_API = "https://www.googleapis.com/calendar/v3/calendars/primary/events";
  const REMINDER_VALUES = ["0", "5", "10", "15", "30", "60", "1440", "calendar", "none"];
  const MAX_OCCURRENCES = 366;
  const MONTHS = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];
  const WEEKDAYS = ["D", "S", "T", "Q", "Q", "S", "S"];
  const $ = (id) => document.getElementById(id);
  let storageDamaged = false;
  let state = loadState();
  let selectedDate = dateKey(new Date());
  let view = "month";
  let editingId = null;
  let extraDates = [];
  let accessToken = null;
  let tokenExpiresAt = 0;
  let syncing = false;
  let syncRetryTimer = null;
  let retryAttempts = 0;
  let syncError = "";
  let everConnected = false;
  let toastTimer = null;

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return { tasks: [], pendingDeletes: [] };
      const saved = JSON.parse(raw);
      if (!saved || !Array.isArray(saved.tasks) || !Array.isArray(saved.pendingDeletes)) throw new Error("Dados inválidos");
      return saved;
    } catch (error) {
      console.error(error);
      storageDamaged = true;
      setTimeout(() => notify("Não foi possível ler os dados locais. Não limpe o navegador; tente restaurar uma cópia."), 200);
      return { tasks: [], pendingDeletes: [] };
    }
  }

  function changeState(fn) {
    if (storageDamaged) {
      notify("Os dados locais precisam ser restaurados antes de salvar novas alterações.");
      return false;
    }
    const next = JSON.parse(JSON.stringify(state));
    fn(next);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      state = next;
      return true;
    } catch (error) {
      console.error(error);
      notify("Não foi possível salvar no navegador. Verifique o espaço disponível.");
      return false;
    }
  }

  function getClientId() {
    try { return localStorage.getItem(CLIENT_KEY) || ""; } catch (_) { return ""; }
  }

  function getLinkedEmail() {
    try { return localStorage.getItem(ACCOUNT_KEY) || ""; } catch (_) { return ""; }
  }

  // A sessão fica apenas nesta aba e nunca dura mais que o acesso concedido pelo Google.
  function clearGoogleSession() {
    try { sessionStorage.removeItem(SESSION_KEY); } catch (_) {}
  }

  function saveGoogleSession(token, expiresAt, clientId, email) {
    try { sessionStorage.setItem(SESSION_KEY, JSON.stringify({ token, expiresAt, clientId, email })); } catch (_) {}
  }

  function restoreGoogleSession() {
    try {
      const saved = JSON.parse(sessionStorage.getItem(SESSION_KEY) || "null");
      if (saved && typeof saved.token === "string" && saved.token &&
          Number.isFinite(saved.expiresAt) && saved.expiresAt > Date.now() + 15000 &&
          saved.clientId === getClientId() && saved.email && saved.email === getLinkedEmail()) {
        accessToken = saved.token;
        tokenExpiresAt = saved.expiresAt;
        everConnected = true;
        return true;
      }
    } catch (_) {}
    clearGoogleSession();
    return false;
  }

  function setTheme(theme, save) {
    document.documentElement.dataset.theme = theme;
    const isDark = theme === "dark";
    $("themeIcon").textContent = isDark ? "☀" : "☾";
    $("themeText").textContent = isDark ? "Modo claro" : "Modo escuro";
    $("themeButton").setAttribute("aria-label", isDark ? "Ativar modo claro" : "Ativar modo escuro");
    $("themeButton").title = isDark ? "Ativar modo claro" : "Ativar modo escuro";
    if (save) {
      try { localStorage.setItem(THEME_KEY, theme); } catch (_) { notify("Não foi possível salvar a preferência de tema."); }
    }
  }

  function initTheme() {
    let stored = "";
    try { stored = localStorage.getItem(THEME_KEY) || ""; } catch (_) {}
    const preferredDark = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
    setTheme(stored === "dark" || (!stored && preferredDark) ? "dark" : "light", false);
  }

  function dateKey(date) {
    return String(date.getFullYear()).padStart(4, "0") + "-" + String(date.getMonth() + 1).padStart(2, "0") + "-" + String(date.getDate()).padStart(2, "0");
  }

  function parseDate(value) {
    const parts = value.split("-").map(Number);
    return new Date(parts[0], parts[1] - 1, parts[2], 12, 0, 0);
  }

  function validDate(value) {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const date = parseDate(value);
    const year = Number(value.slice(0, 4));
    return year >= 1900 && year <= 2100 && dateKey(date) === value;
  }

  function addDays(value, amount) {
    const date = parseDate(value);
    date.setDate(date.getDate() + amount);
    return dateKey(date);
  }

  function newId() {
    const bytes = new Uint8Array(16);
    if (window.crypto && window.crypto.getRandomValues) window.crypto.getRandomValues(bytes);
    else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
    return "ma" + Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  }

  function node(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }

  function notify(message) {
    const toast = $("toast");
    toast.textContent = message;
    toast.classList.add("visible");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove("visible"), 4500);
  }

  function tasksByDate() {
    const map = new Map();
    for (const task of state.tasks) {
      if (!map.has(task.date)) map.set(task.date, []);
      map.get(task.date).push(task);
    }
    for (const tasks of map.values()) tasks.sort((a, b) => Number(a.completed) - Number(b.completed) || (a.time || "99:99").localeCompare(b.time || "99:99") || a.createdAt - b.createdAt);
    return map;
  }

  function daysInMonth(year, month) { return new Date(year, month + 1, 0).getDate(); }

  function render() {
    renderCalendar();
    renderDay();
    renderProgress();
    renderGoogleStatus();
  }

  function renderCalendar() {
    const selected = parseDate(selectedDate);
    const year = selected.getFullYear();
    const month = selected.getMonth();
    const byDate = tasksByDate();
    const periodPrefix = view === "month" ? selectedDate.slice(0, 7) : String(year);
    const periodTasks = state.tasks.filter((task) => task.date.startsWith(periodPrefix));
    const done = periodTasks.filter((task) => task.completed).length;
    $("periodTitle").textContent = view === "year" ? String(year) : MONTHS[month].charAt(0).toUpperCase() + MONTHS[month].slice(1) + " " + year;
    const pending = periodTasks.length - done;
    $("yearSummary").textContent = periodTasks.length ? pending + (pending === 1 ? " pendente" : " pendentes") + " · " + done + (done === 1 ? " concluída" : " concluídas") + (view === "month" ? " neste mês" : " em " + year) : (view === "month" ? "Nenhuma tarefa neste mês" : "Nenhuma tarefa neste ano");
    $("yearViewButton").setAttribute("aria-pressed", String(view === "year"));
    $("monthViewButton").setAttribute("aria-pressed", String(view === "month"));
    const calendar = $("calendar");
    calendar.replaceChildren();
    calendar.className = view === "year" ? "year-grid" : "month-view";
    if (view === "year") {
      for (let m = 0; m < 12; m++) calendar.appendChild(buildMonth(year, m, byDate, false));
    } else {
      calendar.appendChild(buildMonth(year, month, byDate, true));
    }
  }

  function buildMonth(year, month, byDate, expanded) {
    const wrapper = node("div", expanded ? "large-month" : "mini-month");
    if (!expanded) {
      const head = node("div", "mini-head");
      const title = node("button", "mini-title", MONTHS[month]);
      title.type = "button";
      title.setAttribute("aria-label", "Abrir " + MONTHS[month] + " de " + year);
      title.addEventListener("click", () => {
        const day = Math.min(parseDate(selectedDate).getDate(), daysInMonth(year, month));
        selectedDate = dateKey(new Date(year, month, day));
        view = "month";
        render();
      });
      const taskCount = state.tasks.filter((task) => task.date.slice(0, 7) === String(year) + "-" + String(month + 1).padStart(2, "0")).length;
      head.append(title, node("span", "mini-total", taskCount ? String(taskCount) : ""));
      wrapper.appendChild(head);
    }
    const weekdays = node("div", "weekdays");
    for (const day of WEEKDAYS) weekdays.appendChild(node("span", "weekday", day));
    wrapper.appendChild(weekdays);
    const grid = node("div", "days-grid");
    const firstWeekday = new Date(year, month, 1).getDay();
    for (let i = 0; i < firstWeekday; i++) grid.appendChild(node("span", "day-blank"));
    for (let day = 1; day <= daysInMonth(year, month); day++) {
      const key = dateKey(new Date(year, month, day));
      const tasks = byDate.get(key) || [];
      const button = node("button", "day-cell");
      button.type = "button";
      if (key === dateKey(new Date())) button.classList.add("today");
      if (key === selectedDate) button.classList.add("selected");
      if (tasks.length) button.classList.add("has-tasks");
      if (tasks.length && tasks.every((task) => task.completed)) button.classList.add("all-done");
      button.setAttribute("aria-label", day + " de " + MONTHS[month] + " de " + year + ", " + tasks.length + (tasks.length === 1 ? " tarefa" : " tarefas"));
      button.setAttribute("aria-pressed", String(key === selectedDate));
      if (expanded) {
        button.appendChild(node("span", "month-date", String(day)));
        for (const task of tasks.slice(0, 2)) button.appendChild(node("span", "month-task" + (task.completed ? " done" : ""), (task.time ? task.time + " " : "") + task.title));
        if (tasks.length > 2) button.appendChild(node("span", "month-more", "+" + (tasks.length - 2)));
      } else {
        button.textContent = String(day);
      }
      button.addEventListener("click", () => {
        selectedDate = key;
        render();
        if (window.innerWidth <= 840) $("dayPanel").scrollIntoView({ behavior: "smooth", block: "start" });
      });
      grid.appendChild(button);
    }
    wrapper.appendChild(grid);
    return wrapper;
  }

  function renderDay() {
    const date = parseDate(selectedDate);
    const tasks = tasksByDate().get(selectedDate) || [];
    $("selectedDateTitle").textContent = date.getDate() + " de " + MONTHS[date.getMonth()];
    $("selectedWeekday").textContent = new Intl.DateTimeFormat("pt-BR", { weekday: "long", year: "numeric" }).format(date);
    $("dayCount").textContent = tasks.length + (tasks.length === 1 ? " tarefa" : " tarefas");
    const container = $("dayTasks");
    container.replaceChildren();
    if (!tasks.length) {
      const empty = node("div", "empty-state");
      empty.append(node("div", "empty-illustration", "◷"), node("strong", "", "Nenhuma tarefa neste dia"), node("p", "", "Adicione uma tarefa para esta data."));
      container.appendChild(empty);
      return;
    }
    for (const task of tasks) {
      const item = node("article", "task-item" + (task.completed ? " done" : ""));
      const check = node("input", "task-check");
      check.type = "checkbox";
      check.checked = task.completed;
      check.setAttribute("aria-label", (task.completed ? "Desmarcar " : "Concluir ") + task.title);
      check.addEventListener("change", () => toggleTask(task.id, check.checked));
      const main = node("div", "task-main");
      main.appendChild(node("span", "task-title", task.title));
      if (task.time || task.notes) main.appendChild(node("div", "task-meta", (task.time ? "◷ " + task.time : "") + (task.time && task.notes ? " · " : "") + (task.notes || "")));
      const actions = node("div", "task-actions");
      const edit = node("button", "", "Editar");
      edit.type = "button";
      edit.addEventListener("click", () => openTask(task.id));
      const remove = node("button", "delete", "Excluir");
      remove.type = "button";
      remove.addEventListener("click", () => deleteTask(task.id));
      actions.append(edit, remove);
      if (task.dirty) actions.appendChild(node("span", "task-pending", activeToken() ? "Aguardando envio" : "Aguardando conexão"));
      else if (getLinkedEmail()) actions.appendChild(node("span", "task-synced", "Enviada ao Google"));
      main.appendChild(actions);
      item.append(check, main);
      container.appendChild(item);
    }
  }

  function ordinal(value) {
    const parts = value.split("-").map(Number);
    return Math.floor(Date.UTC(parts[0], parts[1] - 1, parts[2]) / 86400000);
  }

  function activityInfo(title) {
    const original = String(title || "").trim().replace(/\s+/g, " ");
    const normalized = original.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
    if (!normalized) return null;
    if (/\bescov\w*\b/.test(normalized) && /\bdent\w*\b/.test(normalized)) {
      return { key: "escovacao", label: "Escovação dos dentes", icon: "🪥", names: ["Escova equipada", "Patrulha da escova", "Mestre dos dentes"] };
    }
    if (/\bbanho\b/.test(normalized)) {
      return { key: "banho", label: "Banho", icon: "🦆", names: ["Modo banho", "Patinho de banho", "Capitão do chuveiro"] };
    }
    if (/\blouca\b/.test(normalized) || /\blavar\b.*\bpratos?\b/.test(normalized)) {
      return { key: "louca", label: "Louça", icon: "🧽", names: ["Prato limpo", "Rei da esponja", "Mestre da pia"] };
    }
    return { key: "titulo:" + normalized, label: original, icon: "📌", names: null };
  }

  function activityAchievements(tasks) {
    const groups = new Map();
    for (const task of tasks) {
      const info = activityInfo(task.title);
      if (!info) continue;
      if (!groups.has(info.key)) groups.set(info.key, Object.assign(info, { total: 0, completed: 0 }));
      const group = groups.get(info.key);
      group.total++;
      if (task.completed) group.completed++;
    }
    const frequent = Array.from(groups.values())
      .filter((group) => group.total >= 2 || group.completed > 0)
      .sort((a, b) => b.total - a.total || a.label.localeCompare(b.label, "pt-BR"))
      .slice(0, 6);
    return frequent.flatMap((group) => [1, 5, 15].map((target, index) => ({
      icon: group.icon,
      name: group.names ? group.names[index] : group.label + " · " + target,
      detail: group.label + ": " + target + (target === 1 ? " tarefa concluída" : " tarefas concluídas"),
      count: group.completed,
      target: target
    })));
  }

  function renderBadges(container, badges) {
    container.replaceChildren();
    for (const badge of badges) {
      const earned = badge.count >= badge.target;
      const progress = Math.min(badge.count, badge.target) + "/" + badge.target;
      const status = earned ? "conquistado" : "ainda bloqueado";
      const description = badge.name + ": " + badge.detail + ". " + progress + ", " + status;
      const item = node("button", "badge" + (earned ? " unlocked" : ""));
      item.type = "button";
      item.title = description;
      item.setAttribute("aria-label", description);
      item.addEventListener("click", () => notify(description));
      item.append(node("span", "badge-icon", badge.icon), node("span", "badge-name", badge.name), node("small", "badge-progress", progress));
      container.appendChild(item);
    }
  }

  function renderProgress() {
    const completed = state.tasks.filter((task) => task.completed);
    const xp = completed.length * 10;
    const level = Math.floor(xp / 50) + 1;
    const levelProgress = xp % 50;
    const dateCounts = new Map();
    for (const task of completed) {
      if (!task.completedAt) continue;
      const date = dateKey(new Date(task.completedAt));
      dateCounts.set(date, (dateCounts.get(date) || 0) + 1);
    }
    const days = Array.from(dateCounts.keys()).map(ordinal).sort((a, b) => a - b);
    let longest = 0;
    let run = 0;
    for (let i = 0; i < days.length; i++) {
      run = i > 0 && days[i] === days[i - 1] + 1 ? run + 1 : 1;
      longest = Math.max(longest, run);
    }
    const today = ordinal(dateKey(new Date()));
    const streak = days.length && days[days.length - 1] >= today - 1 ? run : 0;
    const badges = [
      { icon: "🌱", name: "1 tarefa", detail: "1 tarefa concluída", count: completed.length, target: 1 },
      { icon: "☕", name: "5 tarefas", detail: "5 tarefas concluídas", count: completed.length, target: 5 },
      { icon: "🚀", name: "15 tarefas", detail: "15 tarefas concluídas", count: completed.length, target: 15 },
      { icon: "🏆", name: "50 tarefas", detail: "50 tarefas concluídas", count: completed.length, target: 50 },
      { icon: "🍪", name: "3 no dia", detail: "3 tarefas concluídas no mesmo dia", count: Math.max(0, ...dateCounts.values()), target: 3 },
      { icon: "🔥", name: "3 dias", detail: "Tarefas concluídas em 3 dias seguidos", count: longest, target: 3 }
    ];
    const activityBadges = activityAchievements(state.tasks);
    $("levelNumber").textContent = String(level);
    $("levelLabel").textContent = "Progresso do nível";
    $("xpLabel").textContent = levelProgress + " de 50 pontos para o próximo nível";
    $("xpBar").style.width = (levelProgress / 50 * 100) + "%";
    $("levelCircle").style.setProperty("--progress", (levelProgress / 50 * 100) + "%");
    $("completedCount").textContent = String(completed.length);
    $("streakCount").textContent = String(streak);
    const allBadges = badges.concat(activityBadges);
    $("badgesCount").textContent = allBadges.filter((badge) => badge.count >= badge.target).length + "/" + allBadges.length;
    renderBadges($("badges"), badges);
    $("activitySection").hidden = !activityBadges.length;
    renderBadges($("activityBadges"), activityBadges);
  }

  function openTask(id) {
    editingId = id || null;
    const task = id ? state.tasks.find((item) => item.id === id) : null;
    $("taskDialogTitle").textContent = task ? "Editar tarefa" : "Nova tarefa";
    $("taskTitle").value = task ? task.title : "";
    $("taskDate").value = task ? task.date : selectedDate;
    $("taskTime").value = task ? task.time : "";
    $("taskReminder").value = task ? (REMINDER_VALUES.includes(task.reminder) ? task.reminder : "calendar") : "0";
    $("taskNotes").value = task ? task.notes : "";
    $("repeatSection").hidden = Boolean(task);
    resetRepeat($("taskDate").value);
    updateReminderUI();
    $("taskDialog").showModal();
    setTimeout(() => $("taskTitle").focus(), 30);
  }

  function updateReminderUI() {
    const hasTime = Boolean($("taskTime").value);
    $("reminderOptions").hidden = !hasTime;
    $("allDayReminderHint").hidden = hasTime;
  }

  function renderExtraDates() {
    const list = $("extraDatesList");
    list.replaceChildren();
    for (const date of extraDates) {
      const chip = node("button", "date-chip", new Intl.DateTimeFormat("pt-BR").format(parseDate(date)) + " ×");
      chip.type = "button";
      chip.setAttribute("aria-label", "Remover data " + date.split("-").reverse().join("/"));
      chip.addEventListener("click", () => { extraDates = extraDates.filter((value) => value !== date); renderExtraDates(); });
      list.appendChild(chip);
    }
  }

  function updateRepeatUI() {
    const mode = $("taskRepeat").value;
    const hasRange = ["daily", "weekdays", "weekly", "custom"].includes(mode);
    $("repeatRange").hidden = !hasRange;
    $("taskRepeatUntil").required = hasRange;
    $("repeatWeekdays").hidden = mode !== "custom";
    $("selectedDatesSection").hidden = mode !== "selected";
    $("repeatHint").hidden = mode === "none";
    $("repeatHint").textContent = mode === "custom"
      ? "São incluídas apenas as datas que correspondem aos dias marcados. Cada ocorrência é independente. Limite: 366 datas."
      : "Cada ocorrência será uma tarefa independente. Limite de 366 datas por criação.";
    const start = $("taskDate").value;
    if (validDate(start)) {
      $("taskRepeatUntil").min = start;
      if (!$("taskRepeatUntil").value || $("taskRepeatUntil").value < start) $("taskRepeatUntil").value = start;
      extraDates = extraDates.filter((value) => value !== start);
      renderExtraDates();
    }
  }

  function resetRepeat(start) {
    $("taskRepeat").value = "none";
    $("taskRepeatUntil").value = validDate(start) ? (addDays(start, 30) <= "2100-12-31" ? addDays(start, 30) : "2100-12-31") : "";
    $("extraDate").value = "";
    extraDates = [];
    const day = validDate(start) ? parseDate(start).getDay() : -1;
    document.querySelectorAll("#repeatWeekdays input").forEach((box) => { box.checked = Number(box.value) === day; });
    renderExtraDates();
    updateRepeatUI();
  }

  function addExtraDate() {
    const date = $("extraDate").value;
    if (!validDate(date)) { notify("Escolha uma data válida para adicionar."); return; }
    if (date === $("taskDate").value || extraDates.includes(date)) { notify("Esta data já está incluída."); return; }
    if (extraDates.length >= MAX_OCCURRENCES - 1) { notify("O limite é de 366 datas por criação."); return; }
    extraDates.push(date);
    extraDates.sort();
    $("extraDate").value = "";
    renderExtraDates();
  }

  function occurrenceDates(start, mode, until, days, additional) {
    if (mode === "none") return [start];
    if (mode === "selected") {
      const dates = Array.from(new Set([start].concat(additional))).sort();
      if (dates.length < 2) throw new Error("Adicione pelo menos outra data ou escolha Não repetir.");
      if (dates.length > MAX_OCCURRENCES) throw new Error("O limite é de 366 datas por criação.");
      return dates;
    }
    if (!["daily", "weekdays", "weekly", "custom"].includes(mode) || !validDate(until) || until < start) throw new Error("Confira a data final da repetição.");
    if (mode === "custom" && !days.length) throw new Error("Selecione pelo menos um dia da semana.");
    const result = [];
    const cursor = parseDate(start);
    const firstWeekday = cursor.getDay();
    while (dateKey(cursor) <= until) {
      const weekday = cursor.getDay();
      const include = mode === "daily" || (mode === "weekdays" && weekday >= 1 && weekday <= 5) || (mode === "weekly" && weekday === firstWeekday) || (mode === "custom" && days.includes(weekday));
      if (include) result.push(dateKey(cursor));
      if (result.length > MAX_OCCURRENCES) throw new Error("O limite é de 366 datas por criação. Reduza o período.");
      cursor.setDate(cursor.getDate() + 1);
    }
    if (!result.length) throw new Error("Nenhuma data corresponde aos dias escolhidos nesse período.");
    return result;
  }

  function saveTask(event) {
    event.preventDefault();
    const title = $("taskTitle").value.trim();
    const date = $("taskDate").value;
    const time = $("taskTime").value;
    const reminder = time ? $("taskReminder").value : "calendar";
    const notes = $("taskNotes").value.trim();
    if (!title || !validDate(date) || !REMINDER_VALUES.includes(reminder) || (time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(time))) {
      notify("Confira o título, a data e o horário da tarefa.");
      return;
    }
    if (editingId && !state.tasks.some((task) => task.id === editingId)) { notify("Esta tarefa não está mais disponível."); return; }
    let dates;
    try {
      const days = Array.from(document.querySelectorAll("#repeatWeekdays input:checked"), (box) => Number(box.value));
      dates = occurrenceDates(date, editingId ? "none" : $("taskRepeat").value, $("taskRepeatUntil").value, days, extraDates);
    } catch (error) {
      notify(error.message);
      return;
    }
    const newTasks = editingId ? [] : dates.map((day) => ({ id: newId(), title, date: day, time, reminder, notes, completed: false, completedAt: null, createdAt: Date.now(), dirty: true, revision: 1 }));
    const ok = changeState((next) => {
      const current = editingId ? next.tasks.find((task) => task.id === editingId) : null;
      if (current) Object.assign(current, { title, date, time, reminder, notes, dirty: true, revision: current.revision + 1 });
      else next.tasks.push(...newTasks);
    });
    if (!ok) return;
    selectedDate = dates[0];
    $("taskDialog").close();
    render();
    notify(editingId ? "Tarefa atualizada." : (dates.length > 1 ? dates.length + " tarefas criadas." : "Tarefa salva."));
    syncNow();
  }

  function toggleTask(id, completed) {
    const ok = changeState((next) => {
      const task = next.tasks.find((item) => item.id === id);
      if (!task) return;
      task.completed = completed;
      task.completedAt = completed ? Date.now() : null;
      task.dirty = true;
      task.revision += 1;
    });
    if (!ok) { render(); return; }
    render();
    if (completed) notify("Tarefa concluída. +10 pontos.");
    syncNow();
  }

  function deleteTask(id) {
    const task = state.tasks.find((item) => item.id === id);
    if (!task || !window.confirm("Excluir “" + task.title + "”? O evento criado pelo Meu Ano na Google Agenda também será excluído quando houver conexão.")) return;
    const ok = changeState((next) => {
      next.tasks = next.tasks.filter((item) => item.id !== id);
      if (!next.pendingDeletes.some((value) => deletionId(value) === id)) next.pendingDeletes.push({ id, etag: task.googleEtag || null });
    });
    if (!ok) return;
    render();
    notify("Tarefa excluída.");
    syncNow();
  }

  function navigate(amount) {
    const current = parseDate(selectedDate);
    let year = current.getFullYear();
    let month = current.getMonth();
    if (view === "year") year += amount;
    else {
      month += amount;
      if (month < 0) { month = 11; year--; }
      if (month > 11) { month = 0; year++; }
    }
    if (year < 1900 || year > 2100) return;
    selectedDate = dateKey(new Date(year, month, Math.min(current.getDate(), daysInMonth(year, month))));
    render();
  }

  function pendingCount() { return state.tasks.filter((task) => task.dirty).length + state.pendingDeletes.length; }

  function activeToken() {
    if (accessToken && Date.now() >= tokenExpiresAt - 15000) {
      accessToken = null;
      tokenExpiresAt = 0;
      clearGoogleSession();
      syncError = "A conexão expirou. Clique para conectar novamente.";
    }
    return accessToken;
  }

  function renderGoogleStatus() {
    const button = $("googleButton");
    const token = activeToken();
    button.classList.toggle("connected", Boolean(token) && !syncError);
    button.classList.toggle("error", Boolean(syncError));
    let text = "Conectar Google Agenda";
    if (token && syncing) text = "Sincronizando (" + pendingCount() + ")";
    else if (token && syncError) text = "Ver conexão com Google";
    else if (token) text = pendingCount() ? "Google · alterações pendentes" : "Google Agenda conectada";
    else if (everConnected || getClientId()) text = "Reconectar Google Agenda";
    $("googleButtonText").textContent = text;
    button.title = syncError || (pendingCount() && getClientId() ? pendingCount() + " alteração(ões) aguardando envio." : "Conectar Google Agenda");
    const account = getLinkedEmail();
    $("googleDialogStatus").textContent = syncError || (token ? "Conectado como " + account + ". As tarefas são sincronizadas enquanto o aplicativo estiver aberto." : account ? "Conta vinculada: " + account + ". Entre com a mesma conta para sincronizar." : "O acesso é para sua agenda principal. Sua senha nunca é digitada neste aplicativo.");
    $("siteOrigin").textContent = location.origin === "null" ? "Use HTTPS ou localhost" : location.origin;
    $("disconnectButton").hidden = !token;
    $("changeAccountButton").hidden = !account;
    $("connectButton").textContent = token ? "Conectar novamente" : "Conectar com Google";
  }

  function connectGoogle() {
    const clientId = $("clientId").value.trim();
    if (location.protocol !== "https:" && !(location.protocol === "http:" && ["localhost", "127.0.0.1"].includes(location.hostname))) {
      $("googleDialogStatus").textContent = "Para conectar, use o site HTTPS ou inicie o aplicativo local pelo arquivo Iniciar Meu Ano.bat.";
      return;
    }
    if (!/^[a-zA-Z0-9_-]+\.apps\.googleusercontent\.com$/.test(clientId)) {
      $("googleDialogStatus").textContent = "Cole o ID do cliente criado no Google Cloud. Ele termina em .apps.googleusercontent.com.";
      return;
    }
    if (!window.google || !window.google.accounts || !window.google.accounts.oauth2) {
      $("googleDialogStatus").textContent = "Não foi possível carregar a conexão do Google. Verifique sua internet e tente novamente.";
      return;
    }
    try { localStorage.setItem(CLIENT_KEY, clientId); } catch (_) { notify("Não foi possível salvar o identificador neste navegador."); return; }
    const client = window.google.accounts.oauth2.initTokenClient({
      client_id: clientId,
      scope: GOOGLE_SCOPE,
      login_hint: getLinkedEmail() || undefined,
      callback: async (response) => {
        if (!response || response.error || !response.access_token || !window.google.accounts.oauth2.hasGrantedAllScopes(response, GOOGLE_CALENDAR_SCOPE, GOOGLE_EMAIL_SCOPE)) {
          syncError = "A autorização não foi concluída. Verifique as permissões e tente novamente.";
          renderGoogleStatus();
          notify(syncError);
          return;
        }
        let email;
        try {
          const identityResponse = await fetch("https://www.googleapis.com/oauth2/v2/userinfo", { headers: { Authorization: "Bearer " + response.access_token } });
          if (!identityResponse.ok) throw new Error("Não foi possível identificar a conta.");
          const identity = await identityResponse.json();
          if (!identity.email || typeof identity.email !== "string") throw new Error("Não foi possível identificar a conta.");
          email = identity.email.toLowerCase();
          const linked = getLinkedEmail();
          if (linked && linked !== email) {
            syncError = "A conta selecionada é diferente da conta vinculada (" + linked + "). Entre com a conta correta ou altere a conta vinculada.";
            renderGoogleStatus();
            notify(syncError);
            return;
          }
          localStorage.setItem(ACCOUNT_KEY, email);
        } catch (error) {
          syncError = "Não foi possível verificar a conta Google. Verifique a internet e tente novamente.";
          renderGoogleStatus();
          notify(syncError);
          return;
        }
        accessToken = response.access_token;
        tokenExpiresAt = Date.now() + (Number(response.expires_in) || 3600) * 1000;
        saveGoogleSession(accessToken, tokenExpiresAt, clientId, email);
        everConnected = true;
        syncError = "";
        retryAttempts = 0;
        $("googleDialog").close();
        render();
        notify("Google Agenda conectada. Sincronizando tarefas...");
        syncNow();
      },
      error_callback: () => {
        syncError = "A janela de acesso foi fechada ou bloqueada. Tente conectar novamente.";
        renderGoogleStatus();
        notify(syncError);
      }
    });
    client.requestAccessToken({ prompt: "" });
  }

  function googleEvent(task) {
    let start;
    let end;
    if (task.time) {
      const parts = task.date.split("-").map(Number);
      const clock = task.time.split(":").map(Number);
      const begins = new Date(parts[0], parts[1] - 1, parts[2], clock[0], clock[1]);
      start = { dateTime: begins.toISOString() };
      end = { dateTime: new Date(begins.getTime() + 60 * 60 * 1000).toISOString() };
    } else {
      start = { date: task.date };
      end = { date: addDays(task.date, 1) };
    }
    let reminders = { useDefault: true };
    if (task.completed || task.reminder === "none") reminders = { useDefault: false, overrides: [] };
    else if (task.time && REMINDER_VALUES.includes(task.reminder) && /^\d+$/.test(task.reminder)) {
      reminders = { useDefault: false, overrides: [{ method: "popup", minutes: Number(task.reminder) }] };
    }
    return {
      summary: (task.completed ? "✓ " : "") + task.title,
      description: (task.notes ? task.notes + "\n\n" : "") + "Criado pelo Meu Ano.",
      start: start,
      end: end,
      reminders: reminders,
      extendedProperties: { private: {
        meuAnoId: task.id,
        maVersion: "2",
        maDate: task.date,
        maTime: task.time || "all-day",
        maReminder: REMINDER_VALUES.includes(task.reminder) ? task.reminder : "calendar",
        maCompleted: task.completed ? "1" : "0",
        maCompletedAt: task.completedAt ? String(task.completedAt) : "0",
        maCreatedAt: String(task.createdAt || Date.now()),
        maRevision: String(task.revision || 1)
      } }
    };
  }

  async function apiRequest(method, suffix, body, etag) {
    const token = activeToken();
    if (!token) { const expired = new Error("Conexão expirada."); expired.status = 401; throw expired; }
    const headers = { Authorization: "Bearer " + token, "Content-Type": "application/json" };
    if (etag) headers["If-Match"] = etag;
    const response = await fetch(GOOGLE_API + suffix, {
      method: method,
      headers: headers,
      body: body ? JSON.stringify(body) : undefined
    });
    if ((response.status === 404 || response.status === 410) && (method === "DELETE" || (method === "GET" && suffix.startsWith("/")))) return { missing: true };
    if (!response.ok) {
      let message = "Erro " + response.status;
      let reason = "";
      try {
        const details = await response.json();
        message = details.error && details.error.message || message;
        reason = details.error && details.error.errors && details.error.errors[0] && details.error.errors[0].reason || "";
      } catch (_) {}
      const error = new Error(message);
      error.status = response.status;
      error.reason = reason;
      throw error;
    }
    if (response.status === 204) return { ok: true };
    return response.json();
  }

  function belongsToApp(event, id) {
    return event.extendedProperties && event.extendedProperties.private && event.extendedProperties.private.meuAnoId === id;
  }

  function deletionId(value) { return typeof value === "string" ? value : value && value.id; }

  function taskFromEvent(event, previous) {
    if (!event || !/^ma[0-9a-f]{32}$/.test(event.id || "") || !belongsToApp(event, event.id) || event.status === "cancelled") throw new Error("Uma tarefa da Agenda não pôde ser lida com segurança.");
    const metadata = event.extendedProperties.private;
    const legacy = metadata.maVersion !== "2";
    const completed = legacy ? String(event.summary || "").startsWith("✓ ") : metadata.maCompleted === "1";
    let title = String(event.summary || "");
    if (completed && title.startsWith("✓ ")) title = title.slice(2);
    title = title.trim().slice(0, 120);
    if (!title) throw new Error("Uma tarefa da Agenda não tem título válido.");
    let date = metadata.maDate || "";
    let time = metadata.maTime === "all-day" ? "" : (metadata.maTime || "");
    if (!validDate(date)) {
      if (event.start && event.start.date) date = event.start.date;
      else if (event.start && event.start.dateTime) {
        const starts = new Date(event.start.dateTime);
        if (Number.isNaN(starts.getTime())) throw new Error("Uma tarefa da Agenda não tem data válida.");
        date = dateKey(starts);
        time = String(starts.getHours()).padStart(2, "0") + ":" + String(starts.getMinutes()).padStart(2, "0");
      }
    }
    if (!validDate(date) || (time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(time))) throw new Error("Uma tarefa da Agenda não tem data válida.");
    let notes = String(event.description || "");
    if (notes === "Criado pelo Meu Ano.") notes = "";
    else if (notes.endsWith("\n\nCriado pelo Meu Ano.")) notes = notes.slice(0, -"\n\nCriado pelo Meu Ano.".length);
    notes = notes.slice(0, 1000);
    let reminder = REMINDER_VALUES.includes(metadata.maReminder) ? metadata.maReminder : "calendar";
    if (legacy && previous && REMINDER_VALUES.includes(previous.reminder)) reminder = previous.reminder;
    else if (legacy && !completed && event.reminders && !event.reminders.useDefault) {
      const popup = (event.reminders.overrides || []).find((value) => value.method === "popup");
      reminder = popup && REMINDER_VALUES.includes(String(popup.minutes)) ? String(popup.minutes) : (popup ? "calendar" : "none");
    }
    const remoteCompletedAt = Number(metadata.maCompletedAt);
    const completedAt = completed && remoteCompletedAt > 0 ? remoteCompletedAt : (legacy && previous && previous.completed && previous.completedAt ? previous.completedAt : null);
    const createdAt = Number(metadata.maCreatedAt) || (legacy && previous && previous.createdAt) || Date.parse(event.created || "") || Date.now();
    const revision = Math.max(1, Number(metadata.maRevision) || (previous && Number(previous.revision)) || 1);
    return { id: event.id, title, date, time, reminder, notes, completed, completedAt, createdAt, revision, dirty: false, googleEtag: event.etag || null };
  }

  function conflictCopy(task) {
    return Object.assign({}, task, {
      id: newId(),
      title: task.title.slice(0, 111) + " (cópia)",
      revision: 1,
      dirty: true,
      googleEtag: null
    });
  }

  async function pullRemoteTasks() {
    const remote = new Map();
    const cancelled = new Set();
    const localById = new Map(state.tasks.map((task) => [task.id, task]));
    const tokens = new Set();
    let pageToken = "";
    do {
      const query = new URLSearchParams({
        maxResults: "2500",
        showDeleted: "true",
        fields: "nextPageToken,items(id,status,etag,summary,description,start,end,created,updated,reminders,extendedProperties)"
      });
      if (pageToken) query.set("pageToken", pageToken);
      const page = await apiRequest("GET", "?" + query.toString());
      if (!page || page.missing || (page.items !== undefined && !Array.isArray(page.items))) throw new Error("Não foi possível ler a lista completa da Google Agenda.");
      for (const event of page.items || []) {
        if (!event || !/^ma[0-9a-f]{32}$/.test(event.id || "")) continue;
        if (event.status === "cancelled") { cancelled.add(event.id); continue; }
        if (!belongsToApp(event, event.id)) {
          if (localById.has(event.id)) throw new Error("Um evento com o mesmo identificador não pertence ao Meu Ano.");
          continue;
        }
        taskFromEvent(event, localById.get(event.id));
        remote.set(event.id, event);
      }
      pageToken = page.nextPageToken || "";
      if (pageToken && (tokens.has(pageToken) || tokens.size >= 1000)) throw new Error("A listagem da Google Agenda não foi concluída.");
      if (pageToken) tokens.add(pageToken);
    } while (pageToken);

    for (const task of state.tasks) {
      if (!task.googleEtag || remote.has(task.id) || cancelled.has(task.id)) continue;
      const event = await apiRequest("GET", "/" + encodeURIComponent(task.id));
      if (event.missing || event.status === "cancelled") cancelled.add(task.id);
      else {
        if (!belongsToApp(event, task.id)) throw new Error("Um evento com o mesmo identificador não pertence ao Meu Ano.");
        taskFromEvent(event, task);
        remote.set(task.id, event);
      }
    }

    let conflicts = 0;
    const ok = changeState((next) => {
      const pending = new Set(next.pendingDeletes.map(deletionId));
      const merged = [];
      for (const local of next.tasks) {
        const event = remote.get(local.id);
        if (event) {
          remote.delete(local.id);
          const incoming = taskFromEvent(event, local);
          if (local.dirty && local.googleEtag && incoming.googleEtag && local.googleEtag !== incoming.googleEtag) {
            merged.push(incoming, conflictCopy(local));
            conflicts++;
          } else {
            merged.push(local.dirty ? local : incoming);
          }
        } else if (local.googleEtag && cancelled.has(local.id)) {
          if (local.dirty) { merged.push(conflictCopy(local)); conflicts++; }
        } else {
          if (!local.dirty && !local.googleEtag) { local.dirty = true; local.revision += 1; }
          merged.push(local);
        }
      }
      for (const [id, event] of remote) if (!pending.has(id)) merged.push(taskFromEvent(event));
      next.tasks = merged;
    });
    if (!ok) throw new Error("Não foi possível salvar as tarefas sincronizadas.");
    if (conflicts) notify("Alterações simultâneas foram preservadas em " + conflicts + (conflicts === 1 ? " cópia." : " cópias."));
  }

  async function syncDeletion(entry) {
    const id = deletionId(entry);
    const expected = typeof entry === "object" && entry ? entry.etag : null;
    const existing = await apiRequest("GET", "/" + encodeURIComponent(id));
    if (!existing.missing && existing.status !== "cancelled") {
      if (!belongsToApp(existing, id)) throw new Error("Um evento existente não pertence ao Meu Ano; a exclusão foi interrompida.");
      if (expected && existing.etag && expected !== existing.etag) {
        const restored = taskFromEvent(existing);
        const ok = changeState((next) => {
          if (!next.tasks.some((task) => task.id === id)) next.tasks.push(restored);
          next.pendingDeletes = next.pendingDeletes.filter((value) => deletionId(value) !== id);
        });
        if (ok) notify("Uma tarefa alterada em outro aparelho foi mantida. Confira antes de excluí-la.");
        return ok;
      }
      await apiRequest("DELETE", "/" + encodeURIComponent(id), null, existing.etag || expected);
    }
    return changeState((next) => { next.pendingDeletes = next.pendingDeletes.filter((value) => deletionId(value) !== id); });
  }

  async function syncTask(task) {
    const existing = await apiRequest("GET", "/" + encodeURIComponent(task.id));
    const body = googleEvent(task);
    let saved;
    if (existing.status === "cancelled") {
      const ok = changeState((next) => {
        const index = next.tasks.findIndex((value) => value.id === task.id);
        if (index >= 0) next.tasks[index] = conflictCopy(next.tasks[index]);
      });
      if (ok) notify("Uma tarefa excluída em outro aparelho foi preservada como cópia.");
      return ok;
    } else if (existing.missing) {
      body.id = task.id;
      saved = await apiRequest("POST", "", body);
    } else {
      if (!belongsToApp(existing, task.id)) throw new Error("Um evento existente não pertence ao Meu Ano; a atualização foi interrompida.");
      if (task.googleEtag && existing.etag && task.googleEtag !== existing.etag) {
        const conflict = new Error("A tarefa mudou em outro aparelho.");
        conflict.status = 412;
        throw conflict;
      }
      saved = await apiRequest("PATCH", "/" + encodeURIComponent(task.id), body, existing.etag);
    }
    return changeState((next) => {
      const current = next.tasks.find((value) => value.id === task.id);
      if (current) {
        current.googleEtag = saved.etag || existing.etag || null;
        if (current.revision === task.revision) current.dirty = false;
      } else if (saved.etag) {
        next.pendingDeletes = next.pendingDeletes.map((entry) => {
          if (deletionId(entry) !== task.id) return entry;
          const previous = typeof entry === "object" && entry ? entry.etag : null;
          return !previous || previous === task.googleEtag ? { id: task.id, etag: saved.etag } : entry;
        });
      }
    });
  }

  async function syncNow() {
    if (syncing || syncRetryTimer || !activeToken()) { renderGoogleStatus(); return; }
    syncing = true;
    syncError = "";
    renderGoogleStatus();
    try {
      await pullRemoteTasks();
      render();
      while (activeToken()) {
        const deletion = state.pendingDeletes[0];
        if (deletion) {
          if (!await syncDeletion(deletion)) break;
        } else {
          const next = state.tasks.find((task) => task.dirty);
          if (!next) break;
          if (!await syncTask(Object.assign({}, next))) break;
        }
        retryAttempts = 0;
        renderGoogleStatus();
        if (pendingCount() && activeToken()) await new Promise((resolve) => setTimeout(resolve, 250));
      }
    } catch (error) {
      console.error(error);
      if (error.status === 401) {
        accessToken = null;
        tokenExpiresAt = 0;
        clearGoogleSession();
        syncError = "A conexão expirou. Clique para conectar novamente.";
      } else if (!navigator.onLine) {
        syncError = "Sem internet. Suas alterações estão guardadas para envio.";
      } else if (error.status === 409 || error.status === 412) {
        if (retryAttempts < 3) {
          retryAttempts += 1;
          syncError = "Uma tarefa mudou durante a sincronização. Tentando novamente.";
          syncRetryTimer = setTimeout(() => { syncRetryTimer = null; syncNow(); }, 1000);
        } else {
          syncError = "Não foi possível conciliar alterações simultâneas. As tarefas locais foram mantidas; conecte novamente.";
        }
      } else if (error.status === 429 || ["rateLimitExceeded", "userRateLimitExceeded", "quotaExceeded"].includes(error.reason)) {
        if (retryAttempts < 5) {
          const delay = Math.min(60000, 5000 * Math.pow(2, Math.min(retryAttempts, 4)));
          retryAttempts += 1;
          syncError = "Limite temporário do Google. O envio será tentado novamente em " + Math.round(delay / 1000) + " segundos.";
          syncRetryTimer = setTimeout(() => { syncRetryTimer = null; syncNow(); }, delay);
        } else {
          syncError = "O Google ainda está limitando os envios. As alterações continuam salvas; tente conectar novamente mais tarde.";
        }
      } else {
        syncError = "Não foi possível enviar ao Google: " + error.message;
      }
      notify(syncError);
    } finally {
      syncing = false;
      render();
    }
  }

  function download(filename, data, type) {
    const url = URL.createObjectURL(new Blob([data], { type: type }));
    const link = node("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }

  function backup() {
    const data = { format: "meu-ano-backup", version: 1, createdAt: new Date().toISOString(), tasks: state.tasks };
    download("meu-ano-backup-" + dateKey(new Date()) + ".json", JSON.stringify(data, null, 2), "application/json;charset=utf-8");
    notify("Cópia de segurança baixada.");
  }

  function cleanImportedTask(task) {
    if (!task || typeof task.id !== "string" || !/^ma[0-9a-f]{32}$/.test(task.id) || typeof task.title !== "string" || !task.title.trim() || task.title.length > 120 || !validDate(task.date)) throw new Error("Tarefa inválida.");
    const reminder = task.reminder === undefined ? "calendar" : task.reminder;
    if (typeof task.notes !== "string" || task.notes.length > 1000 || typeof task.time !== "string" || (task.time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(task.time)) || typeof task.completed !== "boolean" || !REMINDER_VALUES.includes(reminder)) throw new Error("Tarefa inválida.");
    const completedAt = Number(task.completedAt);
    return { id: task.id, title: task.title.trim(), date: task.date, time: task.time, reminder, notes: task.notes, completed: task.completed, completedAt: task.completed && Number.isFinite(completedAt) && completedAt > 0 ? completedAt : (task.completed ? Date.now() : null), createdAt: Number(task.createdAt) || Date.now(), dirty: true, revision: Math.max(1, Number(task.revision) || 1) + 1 };
  }

  async function restore(event) {
    const file = event.target.files && event.target.files[0];
    event.target.value = "";
    if (!file) return;
    try {
      if (file.size > 10 * 1024 * 1024) throw new Error("Arquivo grande demais.");
      const data = JSON.parse(await file.text());
      if (data.format !== "meu-ano-backup" || data.version !== 1 || !Array.isArray(data.tasks) || data.tasks.length > 10000) throw new Error("Formato não reconhecido.");
      const imported = data.tasks.map(cleanImportedTask);
      if (new Set(imported.map((task) => task.id)).size !== imported.length) throw new Error("Há tarefas duplicadas na cópia.");
      if (!window.confirm("Restaurar " + imported.length + " tarefa(s)? Tarefas com o mesmo identificador serão substituídas e enviadas novamente à Google Agenda quando conectada.")) return;
      const previouslyDamaged = storageDamaged;
      storageDamaged = false;
      const ok = changeState((next) => {
        const map = new Map(next.tasks.map((task) => [task.id, task]));
        for (const task of imported) map.set(task.id, task);
        next.tasks = Array.from(map.values());
        const ids = new Set(imported.map((task) => task.id));
        next.pendingDeletes = next.pendingDeletes.filter((value) => !ids.has(deletionId(value)));
      });
      if (!ok) { storageDamaged = previouslyDamaged; return; }
      render();
      notify("Cópia restaurada com sucesso.");
      syncNow();
    } catch (error) {
      console.error(error);
      notify("Não foi possível restaurar a cópia. Confira o arquivo escolhido.");
    }
  }

  function icsEscape(value) { return String(value).replace(/\\/g, "\\\\").replace(/\r\n|\r|\n/g, "\\n").replace(/,/g, "\\,").replace(/;/g, "\\;"); }

  function foldLine(line) {
    const encoder = new TextEncoder();
    const result = [];
    let part = "";
    let bytes = 0;
    for (const char of line) {
      const size = encoder.encode(char).length;
      if (bytes + size > 75) { result.push(part); part = " " + char; bytes = 1 + size; }
      else { part += char; bytes += size; }
    }
    result.push(part);
    return result.join("\r\n");
  }

  function exportCalendar() {
    const year = selectedDate.slice(0, 4);
    const tasks = state.tasks.filter((task) => task.date.slice(0, 4) === year);
    if (!tasks.length) { notify("Não há tarefas neste ano para exportar."); return; }
    const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
    const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Meu Ano//Agenda local//PT-BR", "CALSCALE:GREGORIAN"];
    for (const task of tasks) {
      lines.push("BEGIN:VEVENT", "UID:" + task.id + "@meuano.local", "DTSTAMP:" + stamp, "SUMMARY:" + icsEscape((task.completed ? "✓ " : "") + task.title));
      if (task.notes) lines.push("DESCRIPTION:" + icsEscape(task.notes));
      if (task.time) {
        const d = task.date.replace(/-/g, "");
        const start = parseDate(task.date);
        const parts = task.time.split(":").map(Number);
        start.setHours(parts[0], parts[1], 0, 0);
        const end = new Date(start.getTime() + 3600000);
        lines.push("DTSTART:" + d + "T" + task.time.replace(":", "") + "00");
        lines.push("DTEND:" + dateKey(end).replace(/-/g, "") + "T" + String(end.getHours()).padStart(2, "0") + String(end.getMinutes()).padStart(2, "0") + "00");
      } else {
        lines.push("DTSTART;VALUE=DATE:" + task.date.replace(/-/g, ""), "DTEND;VALUE=DATE:" + addDays(task.date, 1).replace(/-/g, ""));
      }
      lines.push("END:VEVENT");
    }
    lines.push("END:VCALENDAR");
    download("meu-ano-" + year + ".ics", lines.map(foldLine).join("\r\n") + "\r\n", "text/calendar;charset=utf-8");
    notify("Arquivo da agenda baixado. Importações repetidas podem criar duplicatas.");
  }

  $("themeButton").addEventListener("click", () => setTheme(document.documentElement.dataset.theme === "dark" ? "light" : "dark", true));
  $("newTaskTop").addEventListener("click", () => openTask());
  $("newTaskDay").addEventListener("click", () => openTask());
  $("taskForm").addEventListener("submit", saveTask);
  $("taskTime").addEventListener("input", updateReminderUI);
  $("taskTime").addEventListener("change", updateReminderUI);
  $("taskRepeat").addEventListener("change", updateRepeatUI);
  $("taskDate").addEventListener("change", () => {
    if ($("taskRepeat").value !== "custom" && validDate($("taskDate").value)) {
      const day = parseDate($("taskDate").value).getDay();
      document.querySelectorAll("#repeatWeekdays input").forEach((box) => { box.checked = Number(box.value) === day; });
    }
    updateRepeatUI();
  });
  $("addExtraDate").addEventListener("click", addExtraDate);
  $("previousPeriod").addEventListener("click", () => navigate(-1));
  $("nextPeriod").addEventListener("click", () => navigate(1));
  $("todayButton").addEventListener("click", () => { selectedDate = dateKey(new Date()); render(); });
  $("yearViewButton").addEventListener("click", () => { view = "year"; render(); });
  $("monthViewButton").addEventListener("click", () => { view = "month"; render(); });
  $("googleButton").addEventListener("click", () => {
    $("clientId").value = getClientId();
    renderGoogleStatus();
    const googleReady = window.google && window.google.accounts && window.google.accounts.oauth2;
    const canReconnectDirectly = !syncError || syncError.startsWith("A conexão expirou");
    if (!activeToken() && canReconnectDirectly && getClientId() && getLinkedEmail() && googleReady &&
        (location.protocol === "https:" || (location.protocol === "http:" && ["localhost", "127.0.0.1"].includes(location.hostname)))) {
      connectGoogle();
    } else {
      $("googleDialog").showModal();
    }
  });
  $("connectButton").addEventListener("click", connectGoogle);
  $("disconnectButton").addEventListener("click", () => {
    clearTimeout(syncRetryTimer);
    syncRetryTimer = null;
    accessToken = null;
    tokenExpiresAt = 0;
    clearGoogleSession();
    syncError = "";
    render();
    $("googleDialog").close();
    notify("Google desconectado. Suas alterações ficam guardadas no computador.");
  });
  $("changeAccountButton").addEventListener("click", () => {
    if (syncing) { notify("Aguarde o fim do envio antes de alterar a conta."); return; }
    if (!window.confirm("Alterar a conta vinculada? Os eventos já enviados permanecerão na conta anterior. As tarefas locais serão enviadas para a nova conta; exclusões ainda pendentes da conta anterior serão descartadas.")) return;
    const ok = changeState((next) => {
      next.pendingDeletes = [];
      for (const task of next.tasks) { task.dirty = true; task.googleEtag = null; task.revision += 1; }
    });
    if (!ok) return;
    try { localStorage.removeItem(ACCOUNT_KEY); } catch (_) { notify("Não foi possível alterar a conta vinculada."); return; }
    accessToken = null;
    tokenExpiresAt = 0;
    clearGoogleSession();
    syncError = "";
    everConnected = false;
    render();
    $("googleDialogStatus").textContent = "Conta desvinculada neste navegador. Conecte a nova conta para enviar as tarefas.";
  });
  $("googleHelpLink").addEventListener("click", () => { $("googleDialog").close(); $("helpDialog").showModal(); });
  $("helpButton").addEventListener("click", () => { $("moreMenu").open = false; $("helpDialog").showModal(); });
  $("footerHelp").addEventListener("click", () => $("helpDialog").showModal());
  $("backupButton").addEventListener("click", () => { $("moreMenu").open = false; backup(); });
  $("restoreButton").addEventListener("click", () => { $("moreMenu").open = false; $("restoreInput").click(); });
  $("restoreInput").addEventListener("change", restore);
  $("exportCalendarButton").addEventListener("click", () => { $("moreMenu").open = false; exportCalendar(); });
  document.querySelectorAll("[data-close]").forEach((button) => button.addEventListener("click", () => $(button.dataset.close).close()));
  document.addEventListener("click", (event) => { if (!$("moreMenu").contains(event.target)) $("moreMenu").open = false; });
  window.addEventListener("online", () => { if (activeToken()) syncNow(); });
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && activeToken()) syncNow(); });
  window.addEventListener("storage", (event) => {
    if (event.key === STORAGE_KEY) { state = loadState(); render(); }
  });
  setInterval(renderGoogleStatus, 15000);
  setInterval(() => { if (document.visibilityState === "visible" && activeToken()) syncNow(); }, 60000);
  initTheme();
  const restoredSession = restoreGoogleSession();
  render();
  if (restoredSession) syncNow();
}());
