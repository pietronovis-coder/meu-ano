(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.MeuAnoCore = api;
}(typeof window === "object" ? window : null, function () {
  "use strict";

  const CATEGORIES = [
    { id: "estudos", label: "Estudos e desenvolvimento pessoal", icon: "📚", badge: "Estante de ideias" },
    { id: "trabalho", label: "Trabalho e produtividade", icon: "📎", badge: "Missão do expediente" },
    { id: "saude", label: "Saúde e exercícios", icon: "🏃", badge: "Modo cuidado" },
    { id: "casa", label: "Casa e responsabilidades", icon: "🏠", badge: "Base organizada" },
    { id: "financas", label: "Finanças e compromissos", icon: "💰", badge: "Caixa em ordem" },
    { id: "lazer", label: "Lazer e vida pessoal", icon: "🎮", badge: "Modo lazer" }
  ];
  const CATEGORY_IDS = CATEGORIES.map((category) => category.id);
  const MAX_SESSIONS = 1000;
  const DAY_MS = 86400000;

  function normalized(value) {
    return String(value || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
  }

  function categoryFor(task) {
    if (task.category === "nenhuma") return null;
    if (CATEGORY_IDS.includes(task.category)) return task.category;
    const value = normalized(task.title);
    if (/\b(jogar|videogame|video game|filme|cinema|prazer|amigos|familiares|familia|descans\w*|lazer)\b/.test(value)) return "lazer";
    if (/\b(pagar|pagamento|conta(s)?|extrato|bancari\w*|orcamento|despesa(s)?|financ\w*|administrativ\w*|renovar documento(s)?)\b/.test(value)) return "financas";
    if (/\b(academia|caminh\w*|corrida|correr|along\w*|medic\w*|consulta|agua|dormir|sono|banho|escov\w*)\b/.test(value)) return "saude";
    if (/\b(louca|prato(s)?|roupa(s)?|limp\w*|faxina|casa|compras|quarto|lixo)\b/.test(value)) return "casa";
    if (/\b(reuniao|reunioes|projeto(s)?|e-?mails?|documento(s)?|pendencia(s)?|trabalho|expediente|produtividade)\b/.test(value) || /atividades? do dia seguinte/.test(value)) return "trabalho";
    if (/\b(estud\w*|program\w*|aula(s)?|curso(s)?|exercicio(s)?|simulado(s)?|ingles|idioma(s)?|capitulo(s)?|revis\w*|conteudo|livro(s)?)\b/.test(value)) return "estudos";
    return null;
  }

  function dateOrdinal(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value))) return NaN;
    const parts = value.split("-").map(Number);
    const stamp = Date.UTC(parts[0], parts[1] - 1, parts[2]);
    const day = new Date(stamp);
    return parts[0] >= 1900 && parts[0] <= 2100 && day.getUTCFullYear() === parts[0] &&
      day.getUTCMonth() === parts[1] - 1 && day.getUTCDate() === parts[2] ? Math.floor(stamp / DAY_MS) : NaN;
  }

  function fromOrdinal(value) {
    return new Date(value * DAY_MS).toISOString().slice(0, 10);
  }

  function timeMinutes(value) {
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(String(value))) return NaN;
    const parts = value.split(":").map(Number);
    return parts[0] * 60 + parts[1];
  }

  function asTime(value) {
    return String(Math.floor(value / 60)).padStart(2, "0") + ":" + String(value % 60).padStart(2, "0");
  }

  function validatePlan(plan) {
    const start = dateOrdinal(plan.startDate), end = dateOrdinal(plan.endDate);
    if (typeof plan.name !== "string" || !plan.name.trim() || plan.name.length > 120) throw new Error("Informe um nome de até 120 caracteres.");
    if (typeof plan.description !== "string" || plan.description.length > 1000) throw new Error("A descrição deve ter até 1000 caracteres.");
    if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) throw new Error("Confira as datas de início e conclusão.");
    if (!Array.isArray(plan.weekdays) || !plan.weekdays.length || plan.weekdays.some((day) => !Number.isInteger(day) || day < 0 || day > 6)) throw new Error("Escolha ao menos um dia da semana.");
    if (!Number.isInteger(plan.dailyMinutes) || plan.dailyMinutes < 1 || plan.dailyMinutes > 1440 || !Number.isInteger(plan.sessionMinutes) || plan.sessionMinutes < 1 || plan.sessionMinutes > plan.dailyMinutes) throw new Error("Confira as horas disponíveis e a duração de cada sessão.");
    const startMinute = timeMinutes(plan.startTime);
    if (!Number.isFinite(startMinute) || startMinute + plan.dailyMinutes > 1440) throw new Error("A disponibilidade diária deve terminar até a meia-noite.");
    if (!Array.isArray(plan.stages) || !plan.stages.length || plan.stages.length > 60 || plan.stages.some((stage) => typeof stage !== "string" || !stage.trim() || stage.length > 120)) throw new Error("Informe de 1 a 60 etapas, uma por linha, com até 120 caracteres cada.");
    if (plan.category !== "auto" && plan.category !== "nenhuma" && !CATEGORY_IDS.includes(plan.category)) throw new Error("Escolha uma área válida para o plano.");
    return { start, end, startMinute, durationDays: end - start + 1 };
  }

  function createSchedule(plan) {
    const valid = validatePlan(plan);
    const slots = [];
    for (let day = valid.start; day <= valid.end; day++) {
      const weekday = new Date(day * DAY_MS).getUTCDay();
      if (!plan.weekdays.includes(weekday)) continue;
      for (let minute = valid.startMinute; minute + plan.sessionMinutes <= valid.startMinute + plan.dailyMinutes; minute += plan.sessionMinutes) {
        slots.push({ date: fromOrdinal(day), time: asTime(minute), durationMinutes: plan.sessionMinutes });
        if (slots.length > MAX_SESSIONS) throw new Error("O plano ultrapassa 1000 sessões. Reduza o período ou divida em planos menores.");
      }
    }
    if (!slots.length) throw new Error("Não há horários disponíveis entre as datas escolhidas.");
    if (slots.length < plan.stages.length) throw new Error("Não há sessões suficientes para todas as etapas. Amplie o período ou a disponibilidade.");
    return slots.map((slot, index) => Object.assign(slot, { title: plan.stages[Math.floor(index * plan.stages.length / slots.length)].trim() }));
  }

  function planMetrics(plan, tasks, today) {
    const linked = tasks.filter((task) => task.planId === plan.id);
    const completed = linked.filter((task) => task.completed).length;
    const missed = linked.filter((task) => !task.completed && task.missed).length;
    const pending = linked.length - completed - missed;
    const plannedMinutes = linked.reduce((sum, task) => sum + (Number.isFinite(Number(task.durationMinutes)) ? Math.max(0, Number(task.durationMinutes)) : 0), 0);
    const actualMinutes = linked.reduce((sum, task) => sum + (Number.isFinite(Number(task.actualMinutes)) && task.actualMinutes !== null && task.actualMinutes !== "" ? Math.max(0, Number(task.actualMinutes)) : 0), 0);
    const unrecorded = linked.filter((task) => task.completed && (task.actualMinutes === null || task.actualMinutes === undefined || task.actualMinutes === "")).length;
    const next = linked.filter((task) => !task.completed && !task.missed && task.date >= today)
      .sort((a, b) => a.date.localeCompare(b.date) || String(a.time || "").localeCompare(String(b.time || "")))[0] || null;
    return { total: linked.length, completed, missed, pending, plannedMinutes, actualMinutes, unrecorded, next, percent: linked.length ? Math.round(completed * 100 / linked.length) : 0 };
  }

  function reorganize(plan, tasks, startDate) {
    const valid = validatePlan(plan);
    const first = dateOrdinal(startDate);
    if (!Number.isFinite(first)) throw new Error("Informe uma data válida para começar a reorganização.");
    const linked = tasks.filter((task) => task.planId === plan.id);
    const pending = linked.filter((task) => !task.completed).slice().sort((a, b) => a.date.localeCompare(b.date) || String(a.time || "").localeCompare(String(b.time || "")) || a.id.localeCompare(b.id));
    const reservations = new Map();
    for (const task of linked.filter((item) => item.completed && item.time)) {
      const start = timeMinutes(task.time), duration = Number(task.durationMinutes) || plan.sessionMinutes;
      if (!Number.isFinite(start)) continue;
      if (!reservations.has(task.date)) reservations.set(task.date, []);
      reservations.get(task.date).push([start, start + duration]);
    }
    const changes = [];
    let day = Math.max(first, valid.start);
    let searched = 0;
    let index = 0;
    while (index < pending.length && searched <= 3660 && day <= dateOrdinal("2100-12-31")) {
      const date = fromOrdinal(day);
      if (plan.weekdays.includes(new Date(day * DAY_MS).getUTCDay())) {
        const busy = reservations.get(date) || [];
        let minute = valid.startMinute;
        while (index < pending.length) {
          const task = pending[index];
          const duration = Number(task.durationMinutes) || plan.sessionMinutes;
          if (!Number.isInteger(duration) || duration < 1 || duration > plan.dailyMinutes) throw new Error("Uma atividade dura mais que a disponibilidade diária. Edite sua duração antes de reorganizar.");
          const overlap = busy.filter(([from, to]) => minute < to && minute + duration > from).sort((a, b) => a[0] - b[0])[0];
          if (overlap) { minute = overlap[1]; continue; }
          if (minute + duration > valid.startMinute + plan.dailyMinutes) break;
          changes.push({ id: task.id, revision: task.revision, fromDate: task.date, fromTime: task.time || "", date, time: asTime(minute), durationMinutes: duration, wasMissed: Boolean(task.missed) });
          busy.push([minute, minute + duration]);
          minute += duration;
          index++;
        }
      }
      day++;
      searched++;
    }
    if (index < pending.length) throw new Error("Não foi possível distribuir todas as atividades nos próximos dias disponíveis.");
    const dates = changes.map((item) => item.date).concat(linked.filter((task) => task.completed).map((task) => task.date));
    const finish = dates.length ? dates.sort().at(-1) : null;
    return { changes, finish, late: Boolean(finish && finish > plan.endDate) };
  }

  function taskOccurrence(task) {
    return /^ma[0-9a-f]{32}$/.test(task.penaltyKey || "") ? task.penaltyKey : task.id;
  }

  function overdueAt(task) {
    if (!Number.isFinite(dateOrdinal(task.date))) return null;
    const [year, month, day] = task.date.split("-").map(Number);
    if (!task.time) return new Date(year, month - 1, day + 1, 1, 0, 0, 0).getTime();
    const minute = timeMinutes(task.time);
    if (!Number.isFinite(minute)) return null;
    return new Date(year, month - 1, day, Math.floor(minute / 60), minute % 60, 0, 0).getTime() + 3600000;
  }

  function rewardLedger(operations) {
    const unique = new Map();
    for (const operation of operations) {
      if (!operation || typeof operation.id !== "string" || unique.has(operation.id)) continue;
      if (!["adjustment", "penalty", "credit"].includes(operation.type) || !Number.isFinite(Number(operation.at))) continue;
      unique.set(operation.id, operation);
    }
    const ordered = Array.from(unique.values()).sort((a, b) => Number(a.at) - Number(b.at) || a.id.localeCompare(b.id));
    let balance = 10, resetCount = 0, lastReset = null;
    const penalties = [];
    let earnedSinceReset = new Set();
    const creditByTask = new Map(ordered.filter((operation) => operation.type === "credit").map((operation) => [operation.taskId, operation]));
    for (const operation of ordered) {
      if (operation.type === "credit") {
        balance += 1;
        earnedSinceReset.add(operation.taskId);
      } else if (operation.type === "penalty") {
        const credit = creditByTask.get(operation.taskId);
        const completedAt = credit && Number(credit.completedAt || credit.at);
        const cancelled = Boolean(operation.automatic && Number.isFinite(Number(operation.deadlineAt)) && credit && completedAt <= Number(operation.deadlineAt));
        const legacy = operation.ruleVersion !== 2;
        let reset = false;
        const lost = legacy || cancelled ? 0 : 1;
        balance -= lost;
        if (balance === 0) {
          balance = 10;
          reset = true;
          resetCount += 1;
          lastReset = { at: Number(operation.at), id: operation.id };
          earnedSinceReset = new Set();
        }
        penalties.push(Object.assign({}, operation, { lost, cancelled, legacy, reset, balanceAfter: balance }));
      }
    }
    return { balance, penalties: penalties.reverse(), resetCount, lastReset, earnedSinceReset };
  }

  return { CATEGORIES, CATEGORY_IDS, MAX_SESSIONS, categoryFor, dateOrdinal, fromOrdinal, timeMinutes, asTime, validatePlan, createSchedule, planMetrics, reorganize, taskOccurrence, overdueAt, rewardLedger };
}));
