import { call, paintBadge, serverUrl } from "./shared.js"
import { T } from "./strings.js"

/**
 * Painel da extensão: os combinados da pessoa no time ativo do site, com Feito / Parcial / Não
 * feito (Parcial e Não feito pedem o impeditivo), o próximo passo depois do Feito e "Novo combinado". Todo texto vindo do servidor entra por textContent (nunca HTML). Avisos
 * ficam dentro do painel — nada de alert/confirm nem notificação do sistema.
 */

const main = document.getElementById("main")
const teamEl = document.getElementById("team")
const openBtn = document.getElementById("open")
let home = "/"
let flash = null

openBtn.textContent = T.open
openBtn.addEventListener("click", async () => {
  await chrome.tabs.create({ url: (await serverUrl()) + home })
  window.close()
})

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag)
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === false) continue
    if (key === "class") node.className = value
    else if (key.startsWith("on")) node.addEventListener(key.slice(2), value)
    else node.setAttribute(key, value === true ? "" : String(value))
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue
    node.append(child instanceof Node ? child : document.createTextNode(String(child)))
  }
  return node
}

/** Hoje em São Paulo, DD/MM/AAAA. */
function todayText() {
  return new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", year: "numeric" }).format(new Date())
}

/** Máscara DD/MM/AAAA enquanto digita. */
function maskDate(value) {
  const digits = value.replace(/\D/g, "").slice(0, 8)
  return [digits.slice(0, 2), digits.slice(2, 4), digits.slice(4, 8)].filter(Boolean).join("/")
}

function render(children) {
  main.replaceChildren(...children)
}

function showMessage(text, action) {
  render([el("p", { class: "muted" }, text), action ?? null])
}

async function load() {
  const result = await call("/api/ext/state")
  if (result.status === 401) {
    await paintBadge(null)
    teamEl.textContent = ""
    home = "/login"
    showMessage(T.signedOut, el("button", { type: "button", class: "btn primary", onclick: () => openBtn.click() }, T.signIn))
    return
  }
  if (!result.ok) {
    showMessage(result.error, el("button", { type: "button", class: "btn", onclick: load }, T.retry))
    return
  }
  const state = result.data
  await paintBadge(state)
  home = state.home
  teamEl.textContent = state.person ? `${state.team} · ${state.person}` : state.team
  render(view(state))
}

let current = null
/** Formulário aberto na linha: { id, outcome } (Parcial / Não feito). */
let expanded = null
/** Próximo passo oferecido depois do Feito: { id, title }. */
let nextFor = null

function rerender() {
  if (current) render(view(current))
}

function view(state) {
  current = state
  const writes = state.canWrite && !state.locked
  const parts = []
  if (state.locked) parts.push(el("p", { class: "banner", role: "status" }, T.locked))
  else if (!state.canWrite) parts.push(el("p", { class: "muted" }, T.readOnly))
  if (flash) {
    parts.push(el("p", { class: flash.ok ? "ok" : "error", role: flash.ok ? "status" : "alert" }, flash.text))
    flash = null
  }
  if (writes && nextFor) parts.push(nextStepForm(nextFor))

  const { overdue, today } = state.counts
  parts.push(
    el(
      "p",
      { class: "summary" },
      overdue || today ? [overdue ? el("strong", {}, T.overdue(overdue)) : null, overdue && today ? " · " : null, today ? T.today(today) : null] : T.summaryNone,
    ),
  )

  parts.push(el("h2", {}, T.listTitle))
  if (!state.agreements.length) parts.push(el("p", { class: "muted" }, T.empty))
  else parts.push(el("ul", { class: "list" }, state.agreements.map((a) => row(a, state, writes))))
  if (writes) parts.push(el("p", { class: "muted" }, state.surface === "member" ? T.memberHint : T.managerHint))
  if (writes) parts.push(createForm())
  return parts
}

const OUTCOMES = [
  ["DONE", () => T.done],
  ["PARTIAL", () => T.partial],
  ["NOT_DONE", () => T.notDone],
]
// C32: "Não necessário" só aparece no time com o módulo (o servidor confere de novo).
const NOT_NEEDED = ["NOT_NEEDED", () => T.notNeeded]

const REPORTED = {
  DONE: () => T.reportedDone,
  PARTIAL: () => T.reportedPartial,
  NOT_DONE: () => T.reportedNotDone,
  NOT_NEEDED: () => T.reportedNotNeeded,
}

function row(a, state, writes) {
  const reported = a.reported && REPORTED[a.reported] ? REPORTED[a.reported]() : null
  const info = el(
    "div",
    { class: `item${a.reported === "DONE" ? " reported" : ""}` },
    el("span", { class: "t" }, a.title),
    el("span", { class: "row" }, el("span", { class: `due ${a.tone}` }, a.dueLabel), a.central ? el("span", {}, a.central) : null, reported ? el("span", {}, reported) : null),
    a.blocker ? el("span", { class: "blocker" }, a.blocker) : null,
  )
  if (!writes) return el("li", {}, info)

  const actions = []
  if (a.reported === "DONE") {
    // Só o colaborador chega aqui: o Feito do gestor conclui e o combinado sai da lista.
    actions.push(el("button", { type: "button", class: "btn", onclick: () => openNext(a) }, T.nextStep))
    actions.push(el("button", { type: "button", class: "link", onclick: (e) => undo(e.currentTarget, a.id) }, T.undo))
  } else {
    const group = el(
      "div",
      { class: "outcomes", role: "group", "aria-label": T.outcomeAria(a.title) },
      (state.notNeeded ? [...OUTCOMES, NOT_NEEDED] : OUTCOMES).map(([outcome, label]) =>
        el(
          "button",
          {
            type: "button",
            class: `seg ${outcome.toLowerCase()}`,
            "aria-pressed": String(a.reported === outcome || (expanded && expanded.id === a.id && expanded.outcome === outcome)),
            onclick: (e) => choose(e.currentTarget, a, outcome),
          },
          label(),
        ),
      ),
    )
    actions.push(group)
    if (a.reported) actions.push(el("button", { type: "button", class: "link", onclick: (e) => undo(e.currentTarget, a.id) }, T.undo))
  }
  const li = el("li", {}, info, el("div", { class: "actions" }, actions))
  if (expanded && expanded.id === a.id) li.append(reportForm(a, expanded.outcome, state.reasons))
  return li
}

async function choose(button, a, outcome) {
  if (outcome === "DONE") {
    button.disabled = true
    const result = await call(`/api/ext/agreements/${encodeURIComponent(a.id)}/done`, { method: "POST" })
    if (!result.ok) {
      flash = { ok: false, text: result.error }
      return load()
    }
    expanded = null
    nextFor = { id: a.id, title: a.title }
    flash = { ok: true, text: current && current.surface === "manager" ? T.completed : T.reportedOk }
    return load()
  }
  // Clicar de novo no desfecho aberto fecha o formulário.
  expanded = expanded && expanded.id === a.id && expanded.outcome === outcome ? null : { id: a.id, outcome }
  rerender()
  if (expanded) document.getElementById("blocker-text")?.focus()
}

async function undo(button, id) {
  button.disabled = true
  const result = await call(`/api/ext/agreements/${encodeURIComponent(id)}/done`, { method: "DELETE" })
  if (!result.ok) flash = { ok: false, text: result.error }
  if (nextFor && nextFor.id === id) nextFor = null
  await load()
}

function openNext(a) {
  nextFor = { id: a.id, title: a.title }
  rerender()
  document.getElementById("next-title")?.focus()
}

function reportForm(a, outcome, reasons) {
  // C32: "Não necessário" pede só o porquê — sem motivo de impeditivo nem novo prazo.
  const notNeeded = outcome === "NOT_NEEDED"
  const field = notNeeded ? T.notNeededField : T.blockerField
  const text = el("input", { id: "blocker-text", type: "text", maxlength: 300, autocomplete: "off", placeholder: field, "aria-label": field, value: a.reported === outcome ? a.blocker ?? "" : "" })
  const reason = el("select", { "aria-label": T.reasonField }, el("option", { value: "" }, T.reasonField), reasons.map((r) => el("option", { value: r.id }, r.label)))
  const due = el("input", { type: "text", inputmode: "numeric", maxlength: 10, autocomplete: "off", placeholder: T.suggestedField, "aria-label": T.suggestedField })
  due.addEventListener("input", () => (due.value = maskDate(due.value)))
  const submit = el("button", { type: "submit", class: "btn primary" }, T.save)
  const cancel = el("button", { type: "button", class: "link", onclick: () => ((expanded = null), rerender()) }, T.cancel)
  const error = el("p", { class: "error", role: "alert", hidden: true })
  const form = el(
    "form",
    { class: "sub" },
    el("span", { class: "sub-title" }, notNeeded ? T.notNeededTitle : outcome === "PARTIAL" ? T.partialTitle : T.notDoneTitle),
    text,
    !notNeeded && reasons.length ? reason : null,
    notNeeded ? null : due,
    el("div", { class: "inline end" }, cancel, submit),
    error,
  )
  form.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.preventDefault()
      expanded = null
      rerender()
    }
  })
  form.addEventListener("submit", async (event) => {
    event.preventDefault()
    if (text.value.trim().length < 3) {
      error.textContent = notNeeded ? T.notNeededRequired : T.blockerRequired
      error.hidden = false
      return text.focus()
    }
    submit.disabled = true
    error.hidden = true
    const result = await call(`/api/ext/agreements/${encodeURIComponent(a.id)}/report`, {
      method: "POST",
      body: notNeeded ? { outcome, blockerText: text.value } : { outcome, blockerText: text.value, blockerReasonId: reason.value, suggestedDueDate: due.value },
    })
    submit.disabled = false
    if (!result.ok) {
      const fields = (result.data && result.data.fieldErrors) || {}
      error.textContent = fields.blockerText || fields.suggestedDueDate || result.error
      error.hidden = false
      return
    }
    expanded = null
    flash = { ok: true, text: T.reportedOk }
    await load()
  })
  return form
}

function nextStepForm(origin) {
  const title = el("input", { id: "next-title", type: "text", maxlength: 160, autocomplete: "off", placeholder: T.nextField, "aria-label": T.nextField })
  const due = el("input", { type: "text", inputmode: "numeric", maxlength: 10, autocomplete: "off", placeholder: T.dueField, "aria-label": T.dueField, value: todayText() })
  due.addEventListener("input", () => (due.value = maskDate(due.value)))
  const submit = el("button", { type: "submit", class: "btn primary" }, T.add)
  const skip = el("button", { type: "button", class: "link", onclick: () => ((nextFor = null), rerender()) }, T.notNow)
  const error = el("p", { class: "error", role: "alert", hidden: true })
  // Enter no título vai para o prazo, não grava (como no combinado novo).
  title.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault()
      due.focus()
      due.select()
    }
  })
  const form = el(
    "form",
    { class: "card" },
    el("h2", {}, T.nextTitle),
    el("p", { class: "muted" }, T.nextOf(origin.title)),
    title,
    el("div", { class: "inline" }, due, submit),
    el("div", { class: "inline end" }, skip),
    error,
  )
  form.addEventListener("submit", async (event) => {
    event.preventDefault()
    if (title.value.trim().length < 3) return title.focus()
    submit.disabled = true
    error.hidden = true
    const result = await call(`/api/ext/agreements/${encodeURIComponent(origin.id)}/next`, { method: "POST", body: { title: title.value, dueDate: due.value } })
    submit.disabled = false
    if (!result.ok) {
      const fields = (result.data && result.data.fieldErrors) || {}
      error.textContent = fields.title || fields.dueDate || result.error
      error.hidden = false
      return
    }
    nextFor = null
    flash = { ok: true, text: T.nextAdded }
    await load()
  })
  return form
}

function createForm() {
  const title = el("input", { type: "text", maxlength: 160, autocomplete: "off", placeholder: T.createField, "aria-label": T.createField })
  const due = el("input", { type: "text", inputmode: "numeric", maxlength: 10, autocomplete: "off", placeholder: T.dueField, "aria-label": T.dueField, value: todayText() })
  const submit = el("button", { type: "submit", class: "btn primary" }, T.add)
  const error = el("p", { class: "error", role: "alert", hidden: true })
  due.addEventListener("input", () => (due.value = maskDate(due.value)))
  // Enter no título vai para o prazo, não grava: um Enter sem querer não cria combinado pela metade.
  title.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault()
      due.focus()
      due.select()
    }
  })
  const form = el("form", {}, el("h2", {}, T.createTitle), title, el("div", { class: "inline" }, due, submit), error)
  form.addEventListener("submit", async (event) => {
    event.preventDefault()
    if (title.value.trim().length < 3) return title.focus()
    submit.disabled = true
    error.hidden = true
    const result = await call("/api/ext/agreements", { method: "POST", body: { title: title.value, dueDate: due.value } })
    submit.disabled = false
    if (!result.ok) {
      const fields = (result.data && result.data.fieldErrors) || {}
      error.textContent = fields.title || fields.dueDate || result.error
      error.hidden = false
      return
    }
    flash = { ok: true, text: T.added }
    await load()
  })
  return form
}

showMessage(T.loading)
void load()
