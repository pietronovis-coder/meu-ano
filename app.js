(function () {
  "use strict";

  // Um HTML antigo em cache pode carregar o JavaScript novo após a publicação.
  if (!window.MeuAnoCore || !window.MeuAnoCore.overdueAt || !document.getElementById("plansSection")) {
    const updated = new URL(location.href);
    if (updated.searchParams.get("meuano_v") !== "3") { updated.searchParams.set("meuano_v", "3"); location.replace(updated.href); }
    else console.error("Não foi possível carregar os arquivos atualizados do Meu Ano.");
    return;
  }

  const STORAGE_KEY = "meu-ano-dados-v1";
  const FEATURE_KEY = "meu-ano-planos-recompensas-v1";
  const CLIENT_KEY = "meu-ano-google-cliente-v1";
  const ACCOUNT_KEY = "meu-ano-google-conta-v1";
  const SESSION_KEY = "meu-ano-google-sessao-v1";
  const THEME_KEY = "meu-ano-tema-v1";
  const GOOGLE_CALENDAR_SCOPE = "https://www.googleapis.com/auth/calendar.events.owned";
  const GOOGLE_EMAIL_SCOPE = "https://www.googleapis.com/auth/userinfo.email";
  const GOOGLE_SCOPE = GOOGLE_CALENDAR_SCOPE + " " + GOOGLE_EMAIL_SCOPE;
  const GOOGLE_API = "https://www.googleapis.com/calendar/v3/calendars/primary/events";
  const Core = window.MeuAnoCore;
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
  let editingTaskSnapshot = null;
  let editingPlanId = null;
  let editingPlanSnapshot = null;
  let addingPlanId = null;
  let completingTaskId = null;
  let completingTaskSnapshot = null;
  let reorganizingPlanId = null;
  let reorganizationPreview = null;
  let alertAudioContext = null;
  let extraDates = [];
  let accessToken = null;
  let tokenExpiresAt = 0;
  let syncing = false;
  let syncRetryTimer = null;
  let retryAttempts = 0;
  let syncError = "";
  let everConnected = false;
  let toastTimer = null;

  function migrateState(saved) {
    if (!saved || !Array.isArray(saved.tasks) || !Array.isArray(saved.pendingDeletes)) throw new Error("Dados inválidos");
    if (saved.plans === undefined) saved.plans = [];
    if (saved.rewardOps === undefined) saved.rewardOps = [];
    if (saved.settings === undefined) saved.settings = { alertVolume: 50, alertMuted: false };
    if (!Array.isArray(saved.plans) || !Array.isArray(saved.rewardOps) || !saved.settings || typeof saved.settings !== "object") throw new Error("Dados de planos ou recompensas inválidos");
    if (!Number.isFinite(saved.settings.alertVolume)) saved.settings.alertVolume = 50;
    if (typeof saved.settings.alertMuted !== "boolean") saved.settings.alertMuted = false;
    return saved;
  }

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      const saved = raw ? JSON.parse(raw) : { tasks: [], pendingDeletes: [] };
      const extraRaw = localStorage.getItem(FEATURE_KEY);
      if (extraRaw) {
        const extra = JSON.parse(extraRaw);
        if (!extra || !Array.isArray(extra.plans) || !Array.isArray(extra.rewardOps) || !extra.settings || !extra.taskExtras || !Array.isArray(extra.unsyncedTasks)) throw new Error("Dados adicionais inválidos");
        saved.plans = extra.plans; saved.rewardOps = extra.rewardOps; saved.settings = extra.settings;
        const fields = ["planId", "durationMinutes", "actualMinutes", "category", "missed", "penaltyKey"];
        for (const task of saved.tasks || []) {
          const shadow = extra.taskExtras[task.id];
          if (!shadow) continue;
          for (const field of fields) if (!Object.prototype.hasOwnProperty.call(task, field) && Object.prototype.hasOwnProperty.call(shadow, field)) task[field] = shadow[field];
          if (task.completed) task.missed = false;
        }
        const ids = new Set((saved.tasks || []).map((task) => task.id));
        const pendingDeletes = new Set((saved.pendingDeletes || []).map((item) => typeof item === "string" ? item : item && item.id));
        for (const task of extra.unsyncedTasks) if (task && task.dirty && !ids.has(task.id) && !pendingDeletes.has(task.id)) { saved.tasks.push(task); ids.add(task.id); }
      }
      return migrateState(saved);
    } catch (error) {
      console.error(error);
      storageDamaged = true;
      setTimeout(() => notify("Não foi possível ler os dados locais. Não limpe o navegador; tente restaurar uma cópia."), 200);
      return migrateState({ tasks: [], pendingDeletes: [] });
    }
  }

  function changeState(fn) {
    if (storageDamaged) {
      notify("Os dados locais precisam ser restaurados antes de salvar novas alterações.");
      return false;
    }
    const next = JSON.parse(JSON.stringify(state));
    fn(next);
    const taskExtras = {};
    for (const task of next.tasks) {
      const fields = {};
      for (const field of ["planId", "durationMinutes", "actualMinutes", "category", "missed", "penaltyKey"]) if (Object.prototype.hasOwnProperty.call(task, field)) fields[field] = task[field];
      if (Object.keys(fields).length) taskExtras[task.id] = fields;
    }
    const extra = { plans: next.plans, rewardOps: next.rewardOps, settings: next.settings, taskExtras, unsyncedTasks: next.tasks.filter((task) => task.dirty) };
    let previousMain, previousExtra;
    try {
      previousMain = localStorage.getItem(STORAGE_KEY);
      previousExtra = localStorage.getItem(FEATURE_KEY);
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      localStorage.setItem(FEATURE_KEY, JSON.stringify(extra));
      state = next;
      return true;
    } catch (error) {
      console.error(error);
      try {
        if (previousMain === null) localStorage.removeItem(STORAGE_KEY); else if (previousMain !== undefined) localStorage.setItem(STORAGE_KEY, previousMain);
        if (previousExtra === null) localStorage.removeItem(FEATURE_KEY); else if (previousExtra !== undefined) localStorage.setItem(FEATURE_KEY, previousExtra);
      } catch (_) { storageDamaged = true; }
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

  function newRecordId(prefix) { return prefix + newId().slice(2); }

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
    renderPlans();
    renderRewards();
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
    const missed = periodTasks.filter((task) => !task.completed && task.missed).length;
    const pending = periodTasks.length - done - missed;
    $("yearSummary").textContent = periodTasks.length ? pending + (pending === 1 ? " pendente" : " pendentes") + " · " + done + (done === 1 ? " concluída" : " concluídas") + (missed ? " · " + missed + (missed === 1 ? " não cumprida" : " não cumpridas") : "") + (view === "month" ? " neste mês" : " em " + year) : (view === "month" ? "Nenhuma tarefa neste mês" : "Nenhuma tarefa neste ano");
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
        for (const task of tasks.slice(0, 2)) button.appendChild(node("span", "month-task" + (task.completed ? " done" : task.missed ? " missed" : ""), (task.time ? task.time + " " : "") + task.title));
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
      const item = node("article", "task-item" + (task.completed ? " done" : task.missed ? " missed" : ""));
      const check = node("input", "task-check");
      check.type = "checkbox";
      check.checked = task.completed;
      check.setAttribute("aria-label", (task.completed ? "Desmarcar " : "Concluir ") + task.title);
      check.addEventListener("change", () => toggleTask(task.id, check.checked));
      const main = node("div", "task-main");
      main.appendChild(node("span", "task-title", task.title));
      if (task.time || task.notes) main.appendChild(node("div", "task-meta", (task.time ? "◷ " + task.time : "") + (task.time && task.notes ? " · " : "") + (task.notes || "")));
      const plan = task.planId && state.plans.find((entry) => entry.id === task.planId && !entry.deleted);
      if (plan) main.appendChild(node("div", "task-meta", "Plano: " + plan.name + (task.durationMinutes ? " · " + task.durationMinutes + " min" : "")));
      if (task.missed && !task.completed) main.appendChild(node("div", "task-meta", "Não cumprida"));
      const actions = node("div", "task-actions");
      const edit = node("button", "", "Editar");
      edit.type = "button";
      edit.addEventListener("click", () => openTask(task.id));
      const remove = node("button", "delete", "Excluir");
      remove.type = "button";
      remove.addEventListener("click", () => deleteTask(task.id));
      actions.append(edit, remove);
      if (!task.completed) {
        const missed = node("button", "missed-action", task.missed ? "Reabrir" : "Não cumprida");
        missed.type = "button";
        missed.setAttribute("aria-label", (task.missed ? "Reabrir " : "Marcar como não cumprida: ") + task.title);
        missed.addEventListener("click", () => task.missed ? reopenTask(task.id) : markTaskMissed(task.id));
        actions.appendChild(missed);
      }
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
    const ledger = Core.rewardLedger(state.rewardOps);
    const completed = state.tasks.filter((task) => task.completed && (!ledger.lastReset || ledger.earnedSinceReset.has(Core.taskOccurrence(task))));
    const countedIds = new Set(completed.map((task) => task.id));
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
    const activityBadges = activityAchievements(state.tasks.map((task) => Object.assign({}, task, { completed: countedIds.has(task.id) })));
    const categoryBadges = Core.CATEGORIES.map((category) => ({ icon: category.icon, name: category.badge,
      detail: "1 atividade concluída em " + category.label.toLowerCase(),
      count: completed.filter((task) => Core.categoryFor(task) === category.id).length, target: 1 }));
    $("levelNumber").textContent = String(level);
    $("levelLabel").textContent = "Progresso do nível";
    $("xpLabel").textContent = levelProgress + " de 50 pontos para o próximo nível";
    $("xpBar").style.width = (levelProgress / 50 * 100) + "%";
    $("levelCircle").style.setProperty("--progress", (levelProgress / 50 * 100) + "%");
    $("completedCount").textContent = String(completed.length);
    $("streakCount").textContent = String(streak);
    const allBadges = badges.concat(categoryBadges, activityBadges);
    $("badgesCount").textContent = allBadges.filter((badge) => badge.count >= badge.target).length + "/" + allBadges.length;
    renderBadges($("badges"), badges);
    renderBadges($("categoryBadges"), categoryBadges);
    $("activitySection").hidden = !activityBadges.length;
    renderBadges($("activityBadges"), activityBadges);
  }

  function displayDate(value) {
    return validDate(value) ? new Intl.DateTimeFormat("pt-BR").format(parseDate(value)) : "—";
  }

  function displayHours(minutes) {
    const hours = Math.round(Number(minutes || 0) / 60 * 100) / 100;
    return new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 2 }).format(hours) + " h";
  }

  function renderPlans() {
    const container = $("plansList");
    container.replaceChildren();
    const plans = state.plans.filter((plan) => !plan.deleted).slice().sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));
    if (!plans.length) { container.appendChild(node("p", "plan-empty", "Nenhum plano cadastrado.")); return; }
    const today = dateKey(new Date());
    for (const plan of plans) {
      const metrics = Core.planMetrics(plan, state.tasks, today);
      const card = node("article", "plan-card");
      card.appendChild(node("h3", "", plan.name));
      if (plan.conflictOf) card.appendChild(node("p", "late-warning", "Cópia de alterações simultâneas. As atividades continuam vinculadas ao plano original."));
      if (plan.description) card.appendChild(node("p", "", plan.description));
      card.appendChild(node("p", "", "Conclusão prevista: " + displayDate(plan.endDate) + " · " + metrics.percent + "% concluído"));
      const track = node("div", "progress-track plan-progress");
      const bar = node("span"); bar.style.width = metrics.percent + "%"; track.appendChild(bar); card.appendChild(track);
      const stats = node("div", "plan-stats");
      for (const value of [metrics.completed + " concluídas", metrics.pending + " pendentes", metrics.missed + " não cumpridas"]) stats.appendChild(node("span", "plan-stat", value));
      card.appendChild(stats);
      card.appendChild(node("p", "", "Planejado: " + displayHours(metrics.plannedMinutes) + " · Estudado: " + displayHours(metrics.actualMinutes)));
      if (metrics.unrecorded) card.appendChild(node("p", "", metrics.unrecorded + (metrics.unrecorded === 1 ? " atividade concluída sem tempo registrado." : " atividades concluídas sem tempo registrado.")));
      card.appendChild(node("p", "", metrics.next ? "Próxima: " + displayDate(metrics.next.date) + (metrics.next.time ? " às " + metrics.next.time : "") + " · " + metrics.next.title : "Próxima atividade: nenhuma programada."));
      const afterDeadline = state.tasks.some((task) => task.planId === plan.id && !task.completed && task.date > plan.endDate);
      if (afterDeadline) card.appendChild(node("p", "late-warning", "Há atividades após a conclusão inicialmente prevista."));
      const actions = node("div", "plan-actions");
      for (const [label, handler] of [["Editar", () => openPlan(plan.id)], ["Adicionar etapa", () => openTask(null, plan.id)], ["Reorganizar", () => openReorganize(plan.id)], ["Excluir plano", () => deletePlan(plan.id)]]) {
        const button = node("button", "button button-soft", label); button.type = "button"; button.addEventListener("click", handler); actions.appendChild(button);
      }
      card.appendChild(actions); container.appendChild(card);
    }
  }

  function renderRewards() {
    const ledger = Core.rewardLedger(state.rewardOps);
    $("rewardBalance").textContent = String(ledger.balance);
    if (document.activeElement !== $("alertVolume")) $("alertVolume").value = String(state.settings.alertVolume);
    $("alertVolumeLabel").textContent = state.settings.alertVolume + "%";
    $("alertMuted").checked = state.settings.alertMuted;
    const history = $("rewardHistory"); history.replaceChildren();
    if (!ledger.penalties.length) { history.appendChild(node("p", "plan-empty", "Nenhuma penalidade registrada.")); return; }
    for (const penalty of ledger.penalties) {
      const time = new Date(Number(penalty.at));
      const when = Number.isNaN(time.getTime()) ? "Data não informada" : new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short" }).format(time);
      const description = penalty.legacy ? "registro anterior às regras atuais" : penalty.cancelled ? "concluída no prazo; desconto cancelado" : "1 recompensa descontada" + (penalty.reset ? " · conquistas reiniciadas" : "") + " · saldo após: " + penalty.balanceAfter;
      history.appendChild(node("div", "reward-history-item", penalty.title + " · " + when + " · " + description));
    }
  }

  function nextOperationTime() {
    return state.rewardOps.reduce((time, operation) => Math.max(time, Number(operation.at) + 1 || 0), Date.now());
  }

  function saveAudioSettings() {
    const volume = Number($("alertVolume").value);
    const muted = $("alertMuted").checked;
    if (!changeState((next) => { next.settings.alertVolume = Math.max(0, Math.min(100, volume)); next.settings.alertMuted = muted; })) return;
    $("alertVolumeLabel").textContent = state.settings.alertVolume + "%";
  }

  function openPlan(id) {
    editingPlanId = id || null;
    const plan = id ? state.plans.find((item) => item.id === id && !item.deleted) : null;
    if (id && !plan) { notify("Este plano não está mais disponível."); return; }
    editingPlanSnapshot = plan ? JSON.stringify(cleanRecord(plan, "plan")) : null;
    const today = dateKey(new Date());
    $("planDialogTitle").textContent = plan ? "Editar plano" : "Novo plano";
    $("planName").value = plan ? plan.name : "";
    $("planDescription").value = plan ? plan.description : "";
    $("planCategory").value = plan ? plan.category : "estudos";
    $("planStart").value = plan ? plan.startDate : today;
    $("planEnd").value = plan ? plan.endDate : addDays(today, 41);
    $("planDays").value = String(Core.dateOrdinal($("planEnd").value) - Core.dateOrdinal($("planStart").value) + 1);
    $("planStartTime").value = plan ? plan.startTime : "19:00";
    $("planHours").value = plan ? String(plan.dailyMinutes / 60) : "1";
    $("planSession").value = plan ? String(plan.sessionMinutes) : "60";
    const weekdays = plan ? plan.weekdays : [1, 2, 3, 4, 5];
    document.querySelectorAll("#planWeekdays input").forEach((input) => { input.checked = weekdays.includes(Number(input.value)); });
    $("planStages").value = plan ? plan.stages.join("\n") : "";
    $("planStages").readOnly = Boolean(plan);
    $("planFormHint").textContent = plan ? "As atividades existentes permanecem como estão. Use Adicionar etapa ou Reorganizar no plano para alterar o calendário." : "As sessões serão distribuídas igualmente entre as etapas e criadas no calendário.";
    $("planFormError").textContent = "";
    $("planDialog").showModal();
    setTimeout(() => $("planName").focus(), 30);
  }

  function updatePlanDays() {
    const start = Core.dateOrdinal($("planStart").value), end = Core.dateOrdinal($("planEnd").value);
    if (Number.isFinite(start) && Number.isFinite(end) && end >= start) $("planDays").value = String(end - start + 1);
  }

  function updatePlanEnd() {
    const start = Core.dateOrdinal($("planStart").value), days = Number($("planDays").value);
    if (Number.isFinite(start) && Number.isInteger(days) && days >= 1 && start + days - 1 <= Core.dateOrdinal("2100-12-31")) $("planEnd").value = Core.fromOrdinal(start + days - 1);
  }

  function savePlan(event) {
    event.preventDefault();
    const previous = editingPlanId && state.plans.find((item) => item.id === editingPlanId && !item.deleted);
    if (editingPlanId && !previous) { $("planFormError").textContent = "Este plano não está mais disponível."; return; }
    if (previous && JSON.stringify(cleanRecord(previous, "plan")) !== editingPlanSnapshot) { $("planFormError").textContent = "O plano mudou em outro aparelho. Feche e abra a edição novamente para conferir os dados."; return; }
    const plan = {
      id: previous ? previous.id : newRecordId("pl"), name: $("planName").value.trim(), description: $("planDescription").value.trim(),
      category: $("planCategory").value, startDate: $("planStart").value, endDate: $("planEnd").value,
      startTime: $("planStartTime").value, dailyMinutes: Math.round(Number($("planHours").value) * 60), sessionMinutes: Number($("planSession").value),
      weekdays: Array.from(document.querySelectorAll("#planWeekdays input:checked"), (input) => Number(input.value)),
      stages: previous ? previous.stages.slice() : $("planStages").value.split(/\r?\n/).map((item) => item.trim()).filter(Boolean),
      createdAt: previous ? previous.createdAt : Date.now(), revision: previous ? previous.revision + 1 : 1, dirty: true, deleted: false,
      googleEtag: previous ? (previous.googleEtag || null) : null
    };
    let schedule = [];
    try {
      Core.validatePlan(plan);
      recordEvent(plan);
      if (!previous) schedule = Core.createSchedule(plan);
    } catch (error) { $("planFormError").textContent = error.message; return; }
    const tasks = schedule.map((slot) => ({ id: newId(), title: slot.title, date: slot.date, time: slot.time, reminder: "calendar", notes: "", category: plan.category, planId: plan.id,
      durationMinutes: slot.durationMinutes, actualMinutes: null, missed: false, completed: false, completedAt: null, createdAt: Date.now(), revision: 1, dirty: true }));
    if (!changeState((next) => {
      if (previous) { const index = next.plans.findIndex((item) => item.id === plan.id); if (index >= 0) next.plans[index] = plan; }
      else { next.plans.push(plan); next.tasks.push(...tasks); }
    })) return;
    $("planDialog").close();
    if (tasks.length) selectedDate = tasks[0].date;
    render(); notify(previous ? "Plano atualizado. As atividades existentes foram mantidas." : "Plano criado com " + tasks.length + (tasks.length === 1 ? " sessão no calendário." : " sessões no calendário.")); syncNow();
  }

  function deletePlan(id) {
    const plan = state.plans.find((item) => item.id === id && !item.deleted);
    if (!plan || !window.confirm("Excluir o plano “" + plan.name + "”? As atividades já criadas permanecerão no calendário.")) return;
    if (!changeState((next) => { const current = next.plans.find((item) => item.id === id); current.deleted = true; current.revision += 1; current.dirty = true; })) return;
    render(); notify("Plano removido. As atividades foram mantidas no calendário."); syncNow();
  }

  function openReorganize(id) {
    const plan = state.plans.find((item) => item.id === id && !item.deleted);
    if (!plan) return;
    reorganizingPlanId = id; reorganizationPreview = null;
    $("reorganizePlanName").textContent = "Plano: " + plan.name + ". As atividades concluídas serão preservadas.";
    const tomorrow = addDays(dateKey(new Date()), 1);
    $("reorganizeStart").value = tomorrow > plan.startDate ? tomorrow : plan.startDate;
    $("reorganizeDialog").showModal();
    previewReorganization();
  }

  function previewReorganization() {
    const plan = state.plans.find((item) => item.id === reorganizingPlanId && !item.deleted);
    const list = $("reorganizeList"); list.replaceChildren(); reorganizationPreview = null; $("reorganizeApply").disabled = true;
    if (!plan) { $("reorganizeSummary").textContent = "Este plano não está mais disponível."; return; }
    try {
      const result = Core.reorganize(plan, state.tasks, $("reorganizeStart").value);
      if (!result.changes.length) { $("reorganizeSummary").textContent = "Não há atividades pendentes ou não cumpridas para reorganizar."; return; }
      result.planRevision = plan.revision;
      reorganizationPreview = result;
      $("reorganizeSummary").textContent = result.changes.length + " atividades serão distribuídas. Conclusão prevista: " + displayDate(plan.endDate) + ". Nova última data: " + displayDate(result.finish) + "." + (result.late ? " A data inicial de conclusão não poderá ser cumprida." : "");
      $("reorganizeSummary").classList.toggle("late-warning", result.late);
      for (const change of result.changes) {
        const task = state.tasks.find((item) => item.id === change.id);
        list.appendChild(node("div", "reorganize-row", (task ? task.title : "Atividade") + ": " + displayDate(change.fromDate) + (change.fromTime ? " " + change.fromTime : "") + " → " + displayDate(change.date) + " " + change.time + (change.wasMissed ? " · será reaberta; penalidade mantida" : "")));
      }
      $("reorganizeApply").disabled = false;
    } catch (error) { $("reorganizeSummary").textContent = error.message; $("reorganizeSummary").classList.remove("late-warning"); }
  }

  function applyReorganization() {
    const preview = reorganizationPreview;
    const plan = state.plans.find((item) => item.id === reorganizingPlanId && !item.deleted);
    if (!preview || !plan || plan.revision !== preview.planRevision) { notify("O plano mudou. Atualize a prévia."); return; }
    const pending = state.tasks.filter((task) => task.planId === plan.id && !task.completed);
    if (pending.length !== preview.changes.length || preview.changes.some((change) => !pending.some((task) => task.id === change.id && task.revision === change.revision))) { notify("As atividades mudaram. Atualize a prévia."); return; }
    if (!changeState((next) => {
      for (const change of preview.changes) {
        const task = next.tasks.find((item) => item.id === change.id);
        task.date = change.date; task.time = change.time; task.missed = false; task.dirty = true; task.revision += 1;
      }
    })) return;
    $("reorganizeDialog").close(); reorganizationPreview = null;
    render(); notify("Cronograma reorganizado. Atividades concluídas foram preservadas."); syncNow();
  }

  function taskFingerprint(task) {
    return JSON.stringify([task.title, task.date, task.time, task.reminder, task.notes, task.category, task.planId, task.durationMinutes, task.actualMinutes, task.completed, task.missed, task.penaltyKey]);
  }

  function openTask(id, planId) {
    editingId = id || null;
    const task = id ? state.tasks.find((item) => item.id === id) : null;
    editingTaskSnapshot = task ? taskFingerprint(task) : null;
    addingPlanId = task ? (task.planId || null) : (planId || null);
    const plan = addingPlanId && state.plans.find((item) => item.id === addingPlanId && !item.deleted);
    let suggested = null;
    if (!task && plan) {
      try {
        const reservations = state.tasks.filter((item) => item.planId === plan.id).map((item) => Object.assign({}, item, { completed: true }));
        const placeholder = { id: "new-activity", planId: plan.id, date: plan.startDate, time: "", durationMinutes: plan.sessionMinutes, revision: 1 };
        const today = dateKey(new Date());
        suggested = Core.reorganize(plan, reservations.concat(placeholder), today > plan.startDate ? today : plan.startDate).changes[0] || null;
      } catch (_) {}
    }
    $("taskDialogTitle").textContent = task ? "Editar tarefa" : "Nova tarefa";
    $("taskTitle").value = task ? task.title : "";
    $("taskCategory").value = task ? (task.category || "auto") : (plan ? plan.category : "auto");
    $("taskDate").value = task ? task.date : (suggested ? suggested.date : selectedDate);
    $("taskTime").value = task ? task.time : (suggested ? suggested.time : "");
    $("taskReminder").value = task ? (REMINDER_VALUES.includes(task.reminder) ? task.reminder : "calendar") : "0";
    $("taskNotes").value = task ? task.notes : "";
    $("taskPlanFields").hidden = !addingPlanId;
    $("taskPlanLabel").textContent = plan ? "Plano: " + plan.name : "Atividade vinculada a um plano removido.";
    $("taskDuration").value = task ? (task.durationMinutes || "") : (plan ? plan.sessionMinutes : "");
    $("taskActual").value = task && task.actualMinutes !== null && task.actualMinutes !== undefined ? task.actualMinutes : "";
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
    const category = $("taskCategory").value;
    const durationMinutes = addingPlanId ? Number($("taskDuration").value) : null;
    const actualMinutes = addingPlanId && $("taskActual").value !== "" ? Number($("taskActual").value) : null;
    if (!title || !validDate(date) || !REMINDER_VALUES.includes(reminder) || (time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(time))) {
      notify("Confira o título, a data e o horário da tarefa.");
      return;
    }
    if (!["auto", "nenhuma", ...Core.CATEGORY_IDS].includes(category) || (addingPlanId && (!Number.isInteger(durationMinutes) || durationMinutes < 1 || durationMinutes > 1440 || (actualMinutes !== null && (!Number.isInteger(actualMinutes) || actualMinutes < 0 || actualMinutes > 1440))))) {
      notify("Confira a área e os tempos da atividade."); return;
    }
    const currentTask = editingId && state.tasks.find((task) => task.id === editingId);
    if (editingId && !currentTask) { notify("Esta tarefa não está mais disponível."); return; }
    if (currentTask && taskFingerprint(currentTask) !== editingTaskSnapshot) { notify("A tarefa mudou em outro aparelho. Feche e abra a edição novamente."); return; }
    const targetPlan = addingPlanId && state.plans.find((plan) => plan.id === addingPlanId && !plan.deleted);
    if (addingPlanId && !editingId && !targetPlan) { notify("Este plano não está mais disponível."); return; }
    if (!editingId && targetPlan && targetPlan.stages.length >= 60 && !targetPlan.stages.some((stage) => stage.toLocaleLowerCase("pt-BR") === title.toLocaleLowerCase("pt-BR"))) { notify("O plano já tem 60 etapas. Edite o plano ou use outro objetivo."); return; }
    if (!editingId && targetPlan && !targetPlan.stages.some((stage) => stage.toLocaleLowerCase("pt-BR") === title.toLocaleLowerCase("pt-BR"))) {
      try { recordEvent(Object.assign({}, targetPlan, { stages: targetPlan.stages.concat(title), revision: targetPlan.revision + 1 })); }
      catch (error) { notify(error.message); return; }
    }
    let dates;
    try {
      const days = Array.from(document.querySelectorAll("#repeatWeekdays input:checked"), (box) => Number(box.value));
      dates = occurrenceDates(date, editingId ? "none" : $("taskRepeat").value, $("taskRepeatUntil").value, days, extraDates);
    } catch (error) {
      notify(error.message);
      return;
    }
    const newTasks = editingId ? [] : dates.map((day) => ({ id: newId(), title, date: day, time, reminder, notes, category, planId: addingPlanId, durationMinutes, actualMinutes, missed: false, completed: false, completedAt: null, createdAt: Date.now(), dirty: true, revision: 1 }));
    const ok = changeState((next) => {
      const current = editingId ? next.tasks.find((task) => task.id === editingId) : null;
      if (current) Object.assign(current, { title, date, time, reminder, notes, category, durationMinutes, actualMinutes, dirty: true, revision: current.revision + 1 });
      else {
        next.tasks.push(...newTasks);
        const plan = targetPlan && next.plans.find((item) => item.id === targetPlan.id);
        if (plan && !plan.stages.some((stage) => stage.toLocaleLowerCase("pt-BR") === title.toLocaleLowerCase("pt-BR"))) {
          plan.stages.push(title); plan.revision += 1; plan.dirty = true;
        }
      }
    });
    if (!ok) return;
    selectedDate = dates[0];
    $("taskDialog").close();
    render();
    notify(editingId ? "Tarefa atualizada." : (dates.length > 1 ? dates.length + " tarefas criadas." : "Tarefa salva."));
    syncNow();
  }

  function toggleTask(id, completed) {
    const current = state.tasks.find((item) => item.id === id);
    if (!current) return;
    if (completed && current.planId) {
      completingTaskId = id;
      completingTaskSnapshot = taskFingerprint(current);
      $("completeTaskName").textContent = current.title;
      $("completeMinutes").value = current.actualMinutes === null || current.actualMinutes === undefined ? "" : current.actualMinutes;
      $("completeDialog").showModal();
      return;
    }
    applyTaskCompletion(id, completed, undefined);
  }

  function applyTaskCompletion(id, completed, actualMinutes) {
    if (completed) checkOverdueTasks();
    let addedCredit = false;
    const ok = changeState((next) => {
      const task = next.tasks.find((item) => item.id === id);
      if (!task) return;
      const wasCompleted = task.completed;
      task.completed = completed;
      if (completed) task.missed = false;
      if (actualMinutes !== undefined) task.actualMinutes = actualMinutes;
      task.completedAt = completed ? Date.now() : null;
      task.dirty = true;
      task.revision += 1;
      if (completed && !wasCompleted) {
        const occurrence = Core.taskOccurrence(task);
        const operationId = "rc" + occurrence.slice(2);
        if (!next.rewardOps.some((operation) => operation.id === operationId)) {
          next.rewardOps.push({ id: operationId, type: "credit", taskId: occurrence, title: task.title, at: nextOperationTime(), completedAt: task.completedAt, revision: 1, dirty: true });
          addedCredit = true;
        }
      }
    });
    if (!ok) { render(); return; }
    render();
    if (completed) notify(addedCredit ? "Tarefa concluída. +1 no saldo de recompensas." : "Tarefa concluída. O saldo desta ocorrência já foi contabilizado.");
    syncNow();
  }

  function completePlanTask(event) {
    event.preventDefault();
    const value = $("completeMinutes").value;
    const minutes = value === "" ? null : Number(value);
    if (minutes !== null && (!Number.isInteger(minutes) || minutes < 0 || minutes > 1440)) { notify("Informe um tempo entre 0 e 1440 minutos."); return; }
    const id = completingTaskId;
    const current = state.tasks.find((item) => item.id === id);
    if (!current || taskFingerprint(current) !== completingTaskSnapshot) { $("completeDialog").close(); renderDay(); notify("A atividade mudou. Abra a conclusão novamente para conferir."); return; }
    completingTaskId = null;
    completingTaskSnapshot = null;
    $("completeDialog").close();
    applyTaskCompletion(id, true, minutes);
  }

  function playMissedAlert() {
    if (state.settings.alertMuted || state.settings.alertVolume <= 0) return;
    try {
      const Audio = window.AudioContext || window.webkitAudioContext;
      if (!Audio) return;
      if (!alertAudioContext) alertAudioContext = new Audio();
      if (alertAudioContext.state === "suspended") alertAudioContext.resume();
      const oscillator = alertAudioContext.createOscillator();
      const gain = alertAudioContext.createGain();
      const start = alertAudioContext.currentTime;
      oscillator.type = "sine";
      oscillator.frequency.setValueAtTime(620, start);
      oscillator.frequency.setValueAtTime(440, start + 0.12);
      gain.gain.setValueAtTime(Math.max(0.001, state.settings.alertVolume / 100 * 0.12), start);
      gain.gain.exponentialRampToValueAtTime(0.001, start + 0.3);
      oscillator.connect(gain); gain.connect(alertAudioContext.destination);
      oscillator.start(start); oscillator.stop(start + 0.31);
    } catch (error) { console.error(error); }
  }

  function markTaskMissed(id) {
    const task = state.tasks.find((item) => item.id === id);
    if (!task || task.completed || task.missed) return;
    playMissedAlert();
    const occurrence = Core.taskOccurrence(task);
    const operationId = "pn" + occurrence.slice(2);
    const alreadyRecorded = state.rewardOps.some((operation) => operation.id === operationId);
    const at = nextOperationTime();
    const ok = changeState((next) => {
      const current = next.tasks.find((item) => item.id === id);
      if (!current) return;
      current.missed = true; current.completed = false; current.completedAt = null; current.penaltyKey = occurrence;
      current.dirty = true; current.revision += 1;
      if (!next.rewardOps.some((operation) => operation.id === operationId)) next.rewardOps.push({ id: operationId, type: "penalty", taskId: occurrence, title: current.title, at, ruleVersion: 2, revision: 1, dirty: true });
    });
    if (!ok) { render(); return; }
    const ledger = Core.rewardLedger(state.rewardOps);
    const penalty = ledger.penalties.find((item) => item.id === operationId);
    render();
    if (alreadyRecorded) notify("Penalidade desta ocorrência já registrada. Saldo: " + ledger.balance + ".");
    else if (penalty && penalty.reset) notify("Saldo zerado: conquistas reiniciadas e saldo restaurado para 10.");
    else notify("Penalidade: 1 recompensa descontada. Saldo: " + ledger.balance + ".");
    syncNow();
  }

  function checkOverdueTasks(now = Date.now()) {
    const overdue = state.tasks.map((task) => ({ task, deadline: Core.overdueAt(task) }))
      .filter(({ task, deadline }) => !task.completed && !task.missed && deadline !== null && deadline <= now)
      .sort((a, b) => a.deadline - b.deadline || a.task.id.localeCompare(b.task.id));
    if (!overdue.length) return false;
    const before = Core.rewardLedger(state.rewardOps);
    const at = nextOperationTime();
    let added = 0;
    const ok = changeState((next) => {
      for (const item of overdue) {
        const task = next.tasks.find((value) => value.id === item.task.id);
        if (!task || task.completed || task.missed) continue;
        const occurrence = Core.taskOccurrence(task), id = "pn" + occurrence.slice(2);
        task.missed = true; task.completed = false; task.completedAt = null; task.penaltyKey = occurrence;
        task.dirty = true; task.revision += 1;
        if (!next.rewardOps.some((operation) => operation.id === id)) {
          next.rewardOps.push({ id, type: "penalty", taskId: occurrence, title: task.title, at: at + added, ruleVersion: 2, automatic: true, deadlineAt: item.deadline, revision: 1, dirty: true });
          added += 1;
        }
      }
    });
    if (!ok) return false;
    const after = Core.rewardLedger(state.rewardOps);
    if (after.resetCount > before.resetCount) notify("Tarefas atrasadas verificadas. O saldo chegou a zero; as conquistas foram reiniciadas e o saldo voltou a 10.");
    else notify(overdue.length + (overdue.length === 1 ? " tarefa marcada como incompleta." : " tarefas marcadas como incompletas.") + " Saldo: " + after.balance + ".");
    return true;
  }

  function reopenTask(id) {
    const ok = changeState((next) => {
      const task = next.tasks.find((item) => item.id === id);
      if (!task || !task.missed) return;
      task.missed = false; task.dirty = true; task.revision += 1;
    });
    if (!ok) return;
    render(); notify("Tarefa reaberta. O histórico da penalidade foi mantido."); syncNow();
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

  function pendingCount() { return state.tasks.filter((task) => task.dirty).length + state.pendingDeletes.length + state.plans.filter((plan) => plan.dirty).length + state.rewardOps.filter((operation) => operation.dirty).length; }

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
      const duration = Number.isInteger(task.durationMinutes) && task.durationMinutes > 0 && task.durationMinutes <= 1440 ? task.durationMinutes : 60;
      end = { dateTime: new Date(begins.getTime() + duration * 60 * 1000).toISOString() };
    } else {
      start = { date: task.date };
      end = { date: addDays(task.date, 1) };
    }
    let reminders = { useDefault: true };
    if (task.completed || task.missed || task.reminder === "none") reminders = { useDefault: false, overrides: [] };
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
        maRevision: String(task.revision || 1),
        maPlanId: /^pl[0-9a-f]{32}$/.test(task.planId || "") ? task.planId : "-",
        maDuration: Number.isInteger(task.durationMinutes) && task.durationMinutes > 0 ? String(task.durationMinutes) : "0",
        maActual: Number.isInteger(task.actualMinutes) && task.actualMinutes >= 0 ? String(task.actualMinutes) : "-1",
        maMissed: !task.completed && task.missed ? "1" : "0",
        maCategory: ["auto", "nenhuma", ...Core.CATEGORY_IDS].includes(task.category) ? task.category : "auto",
        maPenaltyKey: /^ma[0-9a-f]{32}$/.test(task.penaltyKey || "") ? task.penaltyKey : "-"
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
    const duration = Number(metadata.maDuration), actual = Number(metadata.maActual);
    const planId = /^pl[0-9a-f]{32}$/.test(metadata.maPlanId || "") ? metadata.maPlanId : (metadata.maPlanId === undefined && previous ? previous.planId || null : null);
    const durationMinutes = Number.isInteger(duration) && duration > 0 && duration <= 1440 ? duration : (metadata.maDuration === undefined && previous ? previous.durationMinutes || null : null);
    const actualMinutes = metadata.maActual !== undefined && Number.isInteger(actual) && actual >= 0 && actual <= 1440 ? actual : (metadata.maActual === undefined && previous && previous.actualMinutes !== undefined ? previous.actualMinutes : null);
    const category = ["auto", "nenhuma", ...Core.CATEGORY_IDS].includes(metadata.maCategory) ? metadata.maCategory : (metadata.maCategory === undefined && previous ? previous.category || "auto" : "auto");
    const penaltyKey = /^ma[0-9a-f]{32}$/.test(metadata.maPenaltyKey || "") ? metadata.maPenaltyKey : (metadata.maPenaltyKey === undefined && previous ? previous.penaltyKey || null : null);
    const missed = !completed && (metadata.maMissed === "1" || (metadata.maMissed === undefined && previous && previous.missed));
    return { id: event.id, title, date, time, reminder, notes, completed, completedAt, createdAt, revision, planId, durationMinutes, actualMinutes, category, missed: Boolean(missed), penaltyKey, dirty: false, googleEtag: event.etag || null };
  }

  function conflictCopy(task) {
    return Object.assign({}, task, {
      id: newId(),
      title: task.title.slice(0, 111) + " (cópia)",
      penaltyKey: task.penaltyKey || task.id,
      revision: 1,
      dirty: true,
      googleEtag: null
    });
  }

  function recordKind(id) {
    if (/^pl[0-9a-f]{32}$/.test(id || "")) return "plan";
    if (/^(ra|pn|rc)[0-9a-f]{32}$/.test(id || "")) return "reward";
    return null;
  }

  function cleanRecord(record, expectedKind) {
    if (!record || recordKind(record.id) !== expectedKind) throw new Error("Um registro do Meu Ano tem identificador inválido.");
    const clean = Object.assign({}, record);
    delete clean.dirty; delete clean.googleEtag;
    if (expectedKind === "plan") {
      Core.validatePlan(clean);
      if (!Number.isInteger(clean.revision) || clean.revision < 1 || typeof clean.deleted !== "boolean") throw new Error("Um plano sincronizado é inválido.");
    } else {
      if (!Number.isFinite(Number(clean.at)) || Number(clean.at) <= 0 || !Number.isInteger(clean.revision) || clean.revision < 1) throw new Error("Um registro de recompensa é inválido.");
      if (clean.type === "adjustment") {
        if (!/^ra/.test(clean.id) || !Number.isInteger(clean.delta) || Math.abs(clean.delta) > 1000000) throw new Error("Um ajuste de saldo é inválido.");
      } else if (clean.type === "penalty") {
        if (!/^pn/.test(clean.id) || !/^ma[0-9a-f]{32}$/.test(clean.taskId || "") || clean.id !== "pn" + clean.taskId.slice(2) || typeof clean.title !== "string" || !clean.title.trim() || clean.title.length > 120) throw new Error("Uma penalidade é inválida.");
        if (clean.ruleVersion !== undefined && clean.ruleVersion !== 2) throw new Error("Uma penalidade tem versão inválida.");
        if (clean.automatic !== undefined && typeof clean.automatic !== "boolean") throw new Error("Uma penalidade automática é inválida.");
        if (clean.automatic && (!Number.isFinite(Number(clean.deadlineAt)) || Number(clean.deadlineAt) <= 0)) throw new Error("O prazo de uma penalidade é inválido.");
      } else if (clean.type === "credit") {
        if (!/^rc/.test(clean.id) || !/^ma[0-9a-f]{32}$/.test(clean.taskId || "") || clean.id !== "rc" + clean.taskId.slice(2) || typeof clean.title !== "string" || !clean.title.trim() || clean.title.length > 120 || !Number.isFinite(Number(clean.completedAt)) || Number(clean.completedAt) <= 0) throw new Error("Um crédito de recompensa é inválido.");
      } else throw new Error("Um registro de recompensa é inválido.");
    }
    return clean;
  }

  function recordEvent(record) {
    const kind = recordKind(record.id);
    const clean = cleanRecord(record, kind);
    const serialized = JSON.stringify(clean);
    const encoder = new TextEncoder();
    if (encoder.encode(serialized).length > 22000) throw new Error("O plano é grande demais para sincronizar. Reduza a descrição ou divida as etapas.");
    const parts = [];
    let part = "", bytes = 0;
    for (const character of serialized) {
      const size = encoder.encode(character).length;
      if (bytes + size > 800) { parts.push(part); part = ""; bytes = 0; }
      part += character; bytes += size;
    }
    if (part) parts.push(part);
    const properties = { meuAnoRecord: kind, maFormat: "1", maParts: String(parts.length) };
    parts.forEach((value, index) => { properties["maPart" + index] = value; });
    return { summary: "Meu Ano — dados sincronizados", description: "Registro privado usado para sincronizar planos e recompensas do Meu Ano.",
      start: { date: "1970-01-01" }, end: { date: "1970-01-02" }, visibility: "private", transparency: "transparent",
      reminders: { useDefault: false, overrides: [] }, extendedProperties: { private: properties } };
  }

  function recordFromEvent(event) {
    const kind = recordKind(event && event.id);
    const properties = event && event.extendedProperties && event.extendedProperties.private;
    if (!kind || !properties || properties.meuAnoRecord !== kind || properties.maFormat !== "1") throw new Error("Um evento de dados não pertence ao Meu Ano.");
    const count = Number(properties.maParts);
    if (!Number.isInteger(count) || count < 1 || count > 28) throw new Error("Um registro sincronizado está incompleto.");
    const parts = [];
    for (let index = 0; index < count; index++) {
      if (typeof properties["maPart" + index] !== "string") throw new Error("Um registro sincronizado está incompleto.");
      parts.push(properties["maPart" + index]);
    }
    let record;
    try { record = cleanRecord(JSON.parse(parts.join("")), kind); } catch (error) { throw new Error("Não foi possível ler um plano ou registro de recompensa: " + error.message); }
    if (record.id !== event.id) throw new Error("O identificador de um registro sincronizado não corresponde ao evento.");
    return Object.assign(record, { dirty: false, googleEtag: event.etag || null });
  }

  function recordCopy(plan) {
    return Object.assign({}, plan, { id: newRecordId("pl"), name: plan.name.slice(0, 111) + " (cópia)",
      conflictOf: plan.id, deleted: false, revision: 1, dirty: true, googleEtag: null });
  }

  async function pullRemoteTasks() {
    const remote = new Map();
    const cancelled = new Set();
    const localById = new Map(state.tasks.map((task) => [task.id, task]));
    const remoteRecords = new Map();
    const cancelledRecords = new Set();
    const localRecords = new Map(state.plans.concat(state.rewardOps).map((record) => [record.id, record]));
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
        const kind = recordKind(event && event.id);
        if (kind) {
          if (event.status === "cancelled") { if (localRecords.has(event.id)) cancelledRecords.add(event.id); continue; }
          const properties = event.extendedProperties && event.extendedProperties.private;
          if (!properties || properties.meuAnoRecord !== kind) {
            if (localRecords.has(event.id)) throw new Error("Um registro com o mesmo identificador não pertence ao Meu Ano.");
            continue;
          }
          remoteRecords.set(event.id, recordFromEvent(event));
          continue;
        }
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

    for (const record of state.plans.concat(state.rewardOps)) {
      if (!record.googleEtag || remoteRecords.has(record.id)) continue;
      if (cancelledRecords.has(record.id)) throw new Error("Um registro de planos ou recompensas foi excluído na Google Agenda. Os dados locais foram preservados.");
      const event = await apiRequest("GET", "/" + encodeURIComponent(record.id));
      if (event.missing || event.status === "cancelled") throw new Error("Um registro de planos ou recompensas não foi encontrado na Google Agenda. Os dados locais foram preservados.");
      remoteRecords.set(record.id, recordFromEvent(event));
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
      const mergeRecords = (localItems, kind) => {
        const result = [];
        for (const local of localItems) {
          const incoming = remoteRecords.get(local.id);
          if (!incoming) { result.push(local); continue; }
          remoteRecords.delete(local.id);
          if (local.dirty && local.googleEtag && incoming.googleEtag && local.googleEtag !== incoming.googleEtag) {
            result.push(incoming);
            if (kind === "plan" && !local.deleted) result.push(recordCopy(local));
            conflicts++;
          } else if (local.dirty && !local.googleEtag) {
            const same = JSON.stringify(cleanRecord(local, kind)) === JSON.stringify(cleanRecord(incoming, kind));
            result.push(incoming);
            if (kind === "plan" && !same && !local.deleted) { result.push(recordCopy(local)); conflicts++; }
          } else {
            result.push(local.dirty ? local : incoming);
          }
        }
        for (const [id, record] of remoteRecords) {
          if (recordKind(id) === kind) { result.push(record); remoteRecords.delete(id); }
        }
        return result;
      };
      next.plans = mergeRecords(next.plans, "plan");
      next.rewardOps = mergeRecords(next.rewardOps, "reward");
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

  async function syncRecord(record) {
    const kind = recordKind(record.id);
    const collection = kind === "plan" ? "plans" : "rewardOps";
    const existing = await apiRequest("GET", "/" + encodeURIComponent(record.id));
    let saved;
    if (existing.status === "cancelled" || (existing.missing && record.googleEtag)) throw new Error("Um registro de planos ou recompensas foi removido da Google Agenda. Os dados locais foram preservados.");
    if (existing.missing) {
      const body = recordEvent(record); body.id = record.id;
      saved = await apiRequest("POST", "", body);
    } else {
      const incoming = recordFromEvent(existing);
      if (!record.googleEtag) {
        const same = JSON.stringify(cleanRecord(record, kind)) === JSON.stringify(cleanRecord(incoming, kind));
        if (kind === "reward" || same) {
          return changeState((next) => {
            const index = next[collection].findIndex((item) => item.id === record.id);
            if (index >= 0 && next[collection][index].revision === record.revision) next[collection][index] = incoming;
          });
        }
        const conflict = new Error("O plano mudou em outro aparelho."); conflict.status = 412; throw conflict;
      }
      if (existing.etag && record.googleEtag !== existing.etag) {
        const conflict = new Error("O registro mudou em outro aparelho."); conflict.status = 412; throw conflict;
      }
      saved = await apiRequest("PATCH", "/" + encodeURIComponent(record.id), recordEvent(record), existing.etag);
    }
    return changeState((next) => {
      const current = next[collection].find((item) => item.id === record.id);
      if (current) {
        current.googleEtag = saved.etag || existing.etag || null;
        if (current.revision === record.revision) current.dirty = false;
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
      checkOverdueTasks();
      render();
      while (activeToken()) {
        const deletion = state.pendingDeletes[0];
        if (deletion) {
          if (!await syncDeletion(deletion)) break;
        } else {
          const record = state.plans.find((plan) => plan.dirty) || state.rewardOps.find((operation) => operation.dirty);
          if (record) {
            if (!await syncRecord(Object.assign({}, record))) break;
            retryAttempts = 0; renderGoogleStatus();
            if (pendingCount() && activeToken()) await new Promise((resolve) => setTimeout(resolve, 250));
            continue;
          }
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
    const data = { format: "meu-ano-backup", version: 2, createdAt: new Date().toISOString(), tasks: state.tasks, plans: state.plans, rewardOps: state.rewardOps, settings: state.settings };
    download("meu-ano-backup-" + dateKey(new Date()) + ".json", JSON.stringify(data, null, 2), "application/json;charset=utf-8");
    notify("Cópia de segurança baixada.");
  }

  function cleanImportedTask(task) {
    if (!task || typeof task.id !== "string" || !/^ma[0-9a-f]{32}$/.test(task.id) || typeof task.title !== "string" || !task.title.trim() || task.title.length > 120 || !validDate(task.date)) throw new Error("Tarefa inválida.");
    const reminder = task.reminder === undefined ? "calendar" : task.reminder;
    if (typeof task.notes !== "string" || task.notes.length > 1000 || typeof task.time !== "string" || (task.time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(task.time)) || typeof task.completed !== "boolean" || !REMINDER_VALUES.includes(reminder)) throw new Error("Tarefa inválida.");
    if (task.planId != null && !/^pl[0-9a-f]{32}$/.test(task.planId)) throw new Error("Vínculo de plano inválido.");
    if (task.durationMinutes != null && (!Number.isInteger(task.durationMinutes) || task.durationMinutes < 1 || task.durationMinutes > 1440)) throw new Error("Duração inválida.");
    if (task.actualMinutes != null && (!Number.isInteger(task.actualMinutes) || task.actualMinutes < 0 || task.actualMinutes > 1440)) throw new Error("Tempo estudado inválido.");
    if (task.category != null && !["auto", "nenhuma", ...Core.CATEGORY_IDS].includes(task.category)) throw new Error("Área inválida.");
    if (task.penaltyKey != null && !/^ma[0-9a-f]{32}$/.test(task.penaltyKey)) throw new Error("Identificador de penalidade inválido.");
    if (task.missed != null && typeof task.missed !== "boolean") throw new Error("Situação de tarefa inválida.");
    const completedAt = Number(task.completedAt);
    return { id: task.id, title: task.title.trim(), date: task.date, time: task.time, reminder, notes: task.notes, completed: task.completed, completedAt: task.completed && Number.isFinite(completedAt) && completedAt > 0 ? completedAt : (task.completed ? Date.now() : null), createdAt: Number(task.createdAt) || Date.now(),
      planId: task.planId || null, durationMinutes: task.durationMinutes || null, actualMinutes: task.actualMinutes == null ? null : task.actualMinutes,
      category: task.category || "auto", missed: !task.completed && Boolean(task.missed), penaltyKey: task.penaltyKey || null,
      dirty: true, revision: Math.max(1, Number(task.revision) || 1) + 1 };
  }

  async function restore(event) {
    const file = event.target.files && event.target.files[0];
    event.target.value = "";
    if (!file) return;
    try {
      if (file.size > 10 * 1024 * 1024) throw new Error("Arquivo grande demais.");
      const data = JSON.parse(await file.text());
      if (data.format !== "meu-ano-backup" || ![1, 2].includes(data.version) || !Array.isArray(data.tasks) || data.tasks.length > 10000) throw new Error("Formato não reconhecido.");
      const imported = data.tasks.map(cleanImportedTask);
      if (new Set(imported.map((task) => task.id)).size !== imported.length) throw new Error("Há tarefas duplicadas na cópia.");
      let plans = [], operations = [];
      if (data.version === 2) {
        if (!Array.isArray(data.plans) || !Array.isArray(data.rewardOps) || data.plans.length > 1000 || data.rewardOps.length > 10000 || !data.settings || !Number.isFinite(data.settings.alertVolume) || data.settings.alertVolume < 0 || data.settings.alertVolume > 100 || typeof data.settings.alertMuted !== "boolean") throw new Error("Dados de planos ou recompensas inválidos.");
        plans = data.plans.map((item) => Object.assign(cleanRecord(item, "plan"), { dirty: true, googleEtag: null }));
        operations = data.rewardOps.map((item) => Object.assign(cleanRecord(item, "reward"), { dirty: true, googleEtag: null }));
        if (new Set(plans.map((item) => item.id)).size !== plans.length || new Set(operations.map((item) => item.id)).size !== operations.length) throw new Error("Há registros duplicados na cópia.");
      }
      if (!window.confirm("Restaurar " + imported.length + " tarefa(s)" + (data.version === 2 ? ", " + plans.length + " plano(s) e os registros de recompensas" : "") + "? Itens com o mesmo identificador serão atualizados e sincronizados com a Google Agenda.")) return;
      const previouslyDamaged = storageDamaged;
      storageDamaged = false;
      const ok = changeState((next) => {
        const map = new Map(next.tasks.map((task) => [task.id, task]));
        for (const task of imported) {
          const previous = map.get(task.id);
          if (data.version === 1 && previous) Object.assign(task, { planId: previous.planId || null, durationMinutes: previous.durationMinutes || null, actualMinutes: previous.actualMinutes == null ? null : previous.actualMinutes, category: previous.category || "auto", missed: !task.completed && Boolean(previous.missed), penaltyKey: previous.penaltyKey || null });
          map.set(task.id, task);
        }
        next.tasks = Array.from(map.values());
        const ids = new Set(imported.map((task) => task.id));
        next.pendingDeletes = next.pendingDeletes.filter((value) => !ids.has(deletionId(value)));
        if (data.version === 2) {
          const planMap = new Map(next.plans.map((item) => [item.id, item]));
          for (const plan of plans) { const old = planMap.get(plan.id); if (old) plan.googleEtag = old.googleEtag || null; planMap.set(plan.id, plan); }
          next.plans = Array.from(planMap.values());
          const operationsMap = new Map(next.rewardOps.map((item) => [item.id, item]));
          for (const operation of operations) if (!operationsMap.has(operation.id)) operationsMap.set(operation.id, operation);
          next.rewardOps = Array.from(operationsMap.values());
          next.settings = { alertVolume: data.settings.alertVolume, alertMuted: data.settings.alertMuted };
        }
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
  $("newPlanButton").addEventListener("click", () => openPlan());
  $("planForm").addEventListener("submit", savePlan);
  $("planStart").addEventListener("change", updatePlanDays);
  $("planEnd").addEventListener("change", updatePlanDays);
  $("planDays").addEventListener("input", updatePlanEnd);
  $("alertVolume").addEventListener("input", saveAudioSettings);
  $("alertMuted").addEventListener("change", saveAudioSettings);
  $("completeForm").addEventListener("submit", completePlanTask);
  $("completeDialog").addEventListener("close", () => { completingTaskId = null; completingTaskSnapshot = null; renderDay(); });
  $("reorganizePreviewButton").addEventListener("click", previewReorganization);
  $("reorganizeApply").addEventListener("click", applyReorganization);
  $("reorganizeStart").addEventListener("change", () => { reorganizationPreview = null; $("reorganizeApply").disabled = true; $("reorganizeSummary").textContent = "Atualize a prévia para conferir as novas datas."; });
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
    if (!window.confirm("Alterar a conta vinculada? Os eventos já enviados permanecerão na conta anterior. As tarefas, planos e registros de recompensas locais serão enviados para a nova conta; exclusões ainda pendentes da conta anterior serão descartadas.")) return;
    const ok = changeState((next) => {
      next.pendingDeletes = [];
      for (const task of next.tasks) { task.dirty = true; task.googleEtag = null; task.revision += 1; }
      for (const record of next.plans.concat(next.rewardOps)) { record.dirty = true; record.googleEtag = null; }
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
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") return;
    if (activeToken()) syncNow(); else if (checkOverdueTasks()) render();
  });
  window.addEventListener("storage", (event) => {
    if (event.key === STORAGE_KEY) { state = loadState(); render(); }
  });
  setInterval(renderGoogleStatus, 15000);
  setInterval(() => {
    if (document.visibilityState !== "visible") return;
    if (activeToken()) syncNow(); else if (checkOverdueTasks()) render();
  }, 60000);
  initTheme();
  const restoredSession = restoreGoogleSession();
  render();
  if (restoredSession) syncNow(); else if (checkOverdueTasks()) render();
}());
