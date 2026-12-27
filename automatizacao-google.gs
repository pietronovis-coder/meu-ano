// Automação opcional do Meu Ano. Executa na própria conta Google do usuário.
// A configuração exige o arquivo appsscript.json incluído neste repositório.
const MEU_ANO_EVENTS = "https://www.googleapis.com/calendar/v3/calendars/primary/events";
const MEU_ANO_LIMIT = 30;

function instalarAutomacao() {
  const existing = ScriptApp.getProjectTriggers().some((trigger) => trigger.getHandlerFunction() === "verificarTarefas");
  if (!existing) ScriptApp.newTrigger("verificarTarefas").timeBased().everyMinutes(1).create();
}

function requestGoogle(method, suffix, body, etag) {
  const headers = { Authorization: "Bearer " + ScriptApp.getOAuthToken() };
  if (etag) headers["If-Match"] = etag;
  const options = { method: method.toLowerCase(), headers: headers, muteHttpExceptions: true };
  if (body) { options.contentType = "application/json"; options.payload = JSON.stringify(body); }
  const response = UrlFetchApp.fetch(MEU_ANO_EVENTS + suffix, options);
  const status = response.getResponseCode();
  let data = {};
  try { data = JSON.parse(response.getContentText() || "{}"); } catch (_) {}
  return { status: status, data: data };
}

function listEvents() {
  const events = [];
  const tokens = new Set();
  let token = "";
  do {
    let query = "?maxResults=2500&showDeleted=false&fields=" + encodeURIComponent("nextPageToken,items(id,status,etag,summary,start,extendedProperties)");
    if (token) query += "&pageToken=" + encodeURIComponent(token);
    const result = requestGoogle("GET", query);
    if (result.status !== 200 || !Array.isArray(result.data.items)) throw new Error("Não foi possível listar toda a agenda. HTTP " + result.status);
    events.push(...result.data.items);
    token = result.data.nextPageToken || "";
    if (token && (tokens.has(token) || tokens.size >= 1000)) throw new Error("A listagem da agenda não foi concluída.");
    if (token) tokens.add(token);
  } while (token);
  return events;
}

function allDayDeadline(day) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day || "")) return null;
  const parts = day.split("-").map(Number);
  const midnight = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
  if (midnight.getUTCFullYear() !== parts[0] || midnight.getUTCMonth() !== parts[1] - 1 || midnight.getUTCDate() !== parts[2]) return null;
  const target = Date.UTC(parts[0], parts[1] - 1, parts[2] + 1, 1);
  let result = target;
  for (let i = 0; i < 2; i++) {
    const offset = Utilities.formatDate(new Date(result), Session.getScriptTimeZone(), "Z");
    const match = /^([+-])(\d{2})(\d{2})$/.exec(offset);
    if (!match) throw new Error("Fuso horário da automação inválido.");
    const minutes = (Number(match[2]) * 60 + Number(match[3])) * (match[1] === "+" ? 1 : -1);
    result = target - minutes * 60000;
  }
  return result;
}

function taskDeadline(event) {
  const properties = event && event.extendedProperties && event.extendedProperties.private;
  if (!event || !/^ma[0-9a-f]{32}$/.test(event.id || "") || !properties || properties.meuAnoId !== event.id || event.status === "cancelled") return null;
  const completed = properties.maVersion === "2" ? properties.maCompleted === "1" : String(event.summary || "").startsWith("✓ ");
  if (completed || properties.maMissed === "1") return null;
  if (event.start && event.start.dateTime) {
    const start = Date.parse(event.start.dateTime);
    return Number.isFinite(start) ? start + 3600000 : null;
  }
  return allDayDeadline(event.start && event.start.date);
}

function penaltyRecord(event, deadline, now) {
  const props = event.extendedProperties.private;
  const occurrence = /^ma[0-9a-f]{32}$/.test(props.maPenaltyKey || "") ? props.maPenaltyKey : event.id;
  const title = String(event.summary || "").trim().slice(0, 120);
  if (!title) throw new Error("Uma tarefa não tem título válido.");
  const operation = { id: "pn" + occurrence.slice(2), type: "penalty", taskId: occurrence, title: title, at: now, ruleVersion: 2, automatic: true, deadlineAt: deadline, revision: 1 };
  const serialized = JSON.stringify(operation), parts = [];
  let part = "", bytes = 0;
  for (const character of serialized) {
    const size = Utilities.newBlob(character).getBytes().length;
    if (bytes + size > 800) { parts.push(part); part = ""; bytes = 0; }
    part += character; bytes += size;
  }
  if (part) parts.push(part);
  const metadata = { meuAnoRecord: "reward", maFormat: "1", maParts: String(parts.length) };
  parts.forEach((value, index) => { metadata["maPart" + index] = value; });
  return { id: operation.id, summary: "Meu Ano — dados sincronizados", description: "Registro privado usado para sincronizar planos e recompensas do Meu Ano.",
    start: { date: "1970-01-01" }, end: { date: "1970-01-02" }, visibility: "private", transparency: "transparent",
    reminders: { useDefault: false, overrides: [] }, extendedProperties: { private: metadata } };
}

function verificarTarefas() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return;
  try {
    const events = listEvents();
    const now = Date.now();
    const overdue = events.map((event) => ({ event: event, deadline: taskDeadline(event) }))
      .filter((entry) => entry.deadline !== null && entry.deadline <= now)
      .sort((a, b) => a.deadline - b.deadline || a.event.id.localeCompare(b.event.id)).slice(0, MEU_ANO_LIMIT);
    for (let index = 0; index < overdue.length; index++) {
      const original = overdue[index].event;
      const latest = requestGoogle("GET", "/" + encodeURIComponent(original.id));
      if (latest.status === 404 || latest.status === 410) continue;
      if (latest.status !== 200) throw new Error("Não foi possível verificar uma tarefa. HTTP " + latest.status);
      const event = latest.data, deadline = taskDeadline(event);
      if (deadline === null || deadline > Date.now() || !event.etag) continue;
      const record = penaltyRecord(event, deadline, now + index);
      const inserted = requestGoogle("POST", "", record);
      if (inserted.status === 409) {
        const previous = requestGoogle("GET", "/" + encodeURIComponent(record.id));
        const metadata = previous.data && previous.data.extendedProperties && previous.data.extendedProperties.private;
        if (previous.status !== 200 || !metadata || metadata.meuAnoRecord !== "reward") throw new Error("Um registro de penalidade existente não pertence ao Meu Ano.");
      } else if (inserted.status < 200 || inserted.status >= 300) throw new Error("Não foi possível registrar uma penalidade. HTTP " + inserted.status);
      const properties = Object.assign({}, event.extendedProperties.private, { maMissed: "1", maPenaltyKey: "ma" + record.id.slice(2), maRevision: String(Math.max(1, Number(event.extendedProperties.private.maRevision) || 1) + 1) });
      const updated = requestGoogle("PATCH", "/" + encodeURIComponent(event.id), { extendedProperties: { private: properties }, reminders: { useDefault: false, overrides: [] } }, event.etag);
      if (![200, 404, 410, 412].includes(updated.status)) throw new Error("Não foi possível marcar uma tarefa como incompleta. HTTP " + updated.status);
    }
  } finally { lock.releaseLock(); }
}
