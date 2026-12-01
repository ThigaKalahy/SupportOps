import { call, paintBadge, serverUrl } from "./shared.js"
import { T } from "./strings.js"

/**
 * Painel da extensão: os combinados da pessoa no time ativo do site, "Feito"/"Concluir" e
 * "Novo combinado". Todo texto vindo do servidor entra por textContent (nunca HTML). Avisos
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

function view(state) {
  const writes = state.canWrite && !state.locked
  const parts = []
  if (state.locked) parts.push(el("p", { class: "banner", role: "status" }, T.locked))
  else if (!state.canWrite) parts.push(el("p", { class: "muted" }, T.readOnly))
  if (flash) {
    parts.push(el("p", { class: flash.ok ? "ok" : "error", role: flash.ok ? "status" : "alert" }, flash.text))
    flash = null
  }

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
  if (writes && state.surface === "member") parts.push(el("p", { class: "muted" }, T.memberHint))
  if (writes) parts.push(createForm())
  return parts
}

function row(a, state, writes) {
  const reported = a.reported === "DONE" ? T.reportedDone : a.reported === "PARTIAL" ? T.reportedPartial : a.reported === "NOT_DONE" ? T.reportedNotDone : null
  const info = el(
    "div",
    { class: `item${a.reported === "DONE" ? " reported" : ""}` },
    el("span", { class: "t" }, a.title),
    el("span", { class: "row" }, el("span", { class: `due ${a.tone}` }, a.dueLabel), a.central ? el("span", {}, a.central) : null, reported ? el("span", {}, reported) : null),
  )
  let action = null
  if (writes) {
    if (a.reported === "DONE") action = el("button", { type: "button", class: "link", onclick: (e) => act(e.currentTarget, "DELETE", a.id) }, T.undo)
    else {
      const member = state.surface === "member"
      action = el(
        "button",
        { type: "button", class: "btn", "aria-label": member ? T.doneAria(a.title) : T.completeAria(a.title), onclick: (e) => act(e.currentTarget, "POST", a.id) },
        member ? T.done : T.complete,
      )
    }
  }
  return el("li", {}, info, action)
}

async function act(button, method, id) {
  button.disabled = true
  const result = await call(`/api/ext/agreements/${encodeURIComponent(id)}/done`, { method })
  if (!result.ok) flash = { ok: false, text: result.error }
  await load()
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
