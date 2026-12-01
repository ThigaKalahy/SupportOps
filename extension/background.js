import { refreshBadge } from "./shared.js"

/**
 * Atualiza o número do ícone a cada 5 minutos, ao abrir o Chrome e ao instalar. Nenhum aviso do
 * sistema: o lembrete é o número no ícone (regra do produto — nada fora do quadro do app).
 */
const ALARM = "manager-ops-refresh"

function schedule() {
  chrome.alarms.create(ALARM, { periodInMinutes: 5, delayInMinutes: 0.1 })
}

chrome.runtime.onInstalled.addListener(() => {
  schedule()
  void refreshBadge()
})
chrome.runtime.onStartup.addListener(() => {
  schedule()
  void refreshBadge()
})
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM) void refreshBadge()
})
chrome.storage.onChanged.addListener((changes) => {
  if (changes.server) void refreshBadge()
})
