import { serverKey } from "./shared.js"
import { T } from "./strings.js"

document.getElementById("title").textContent = T.optionsTitle
document.getElementById("hint").textContent = T.optionsHint
document.getElementById("production").textContent = T.production
document.getElementById("local").textContent = T.local
const saved = document.getElementById("saved")

const current = await serverKey()
for (const radio of document.querySelectorAll('input[name="server"]')) {
  radio.checked = radio.value === current
  radio.style.width = "auto"
  radio.addEventListener("change", async () => {
    await chrome.storage.local.set({ server: radio.value })
    saved.textContent = T.saved
    saved.hidden = false
  })
}
