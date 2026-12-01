import { T } from "./strings.js"

/** Endereços permitidos (os mesmos de host_permissions no manifest). */
export const SERVERS = { production: "https://managerops-omega.vercel.app", local: "http://localhost:3000" }

export async function serverKey() {
  try {
    const { server } = await chrome.storage.local.get("server")
    return server === "local" ? "local" : "production"
  } catch {
    return "production"
  }
}

export async function serverUrl() {
  return SERVERS[await serverKey()]
}

/**
 * Chamada ao Manager Ops com o login do próprio site (cookie). Nunca guarda senha nem token.
 * O cabeçalho identifica a extensão: o servidor recusa sem ele.
 */
export async function call(path, { method = "GET", body } = {}) {
  const base = await serverUrl()
  let response
  try {
    response = await fetch(base + path, {
      method,
      credentials: "include",
      cache: "no-store",
      headers: { "x-manager-ops-extension": "1", ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    })
  } catch {
    return { ok: false, status: 0, data: null, error: T.offline }
  }
  let data = null
  try {
    data = await response.json()
  } catch {
    data = null
  }
  return { ok: response.ok, status: response.status, data, error: (data && data.error) || T.failed }
}

/** O lembrete: o número no ícone (vencidos + vencem hoje). Vermelho quando há vencido. */
export async function paintBadge(state) {
  if (!state) {
    await chrome.action.setBadgeText({ text: "" })
    await chrome.action.setTitle({ title: T.badgeSignedOut })
    return
  }
  const { overdue, today } = state.counts
  const total = overdue + today
  await chrome.action.setBadgeText({ text: total ? String(total > 99 ? "99+" : total) : "" })
  await chrome.action.setBadgeBackgroundColor({ color: overdue ? "#a33a32" : "#5c6270" })
  if (chrome.action.setBadgeTextColor) await chrome.action.setBadgeTextColor({ color: "#ffffff" })
  await chrome.action.setTitle({ title: T.badgeTitle(overdue, today) })
}

export async function refreshBadge() {
  const result = await call("/api/ext/state")
  // Sem conexão: mantém o número que estava (melhor que zerar um lembrete).
  if (result.status === 0) return result
  await paintBadge(result.ok ? result.data : null)
  return result
}
