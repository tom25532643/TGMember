// Shared navigation check only. API authorization must be enforced server-side.
window.workspaceReady = (async function () {
  const userId = localStorage.getItem("user_id");
  const login = () => window.location.replace("login.html");
  if (!userId) {
    login();
    return false;
  }
  const session = document.getElementById("session");
  const logout = document.getElementById("logoutBtn");
  logout.addEventListener("click", async () => {
    logout.disabled = true;
    document.getElementById("content").hidden = true;
    localStorage.removeItem("user_id");
    try {
      await tdlibApi.closeSession(userId);
    } catch {
      session.textContent = "本機已登出，無法確認 Telegram 連線是否關閉。";
      const retry = document.getElementById("retry");
      retry.textContent = "返回登入";
      retry.hidden = false;
      retry.onclick = login;
      return;
    }
    login();
  });
  try {
    const auth = await tdlibApi.getAuthState(userId);
    if (localStorage.getItem("user_id") !== userId) return false;
    if (!auth.ok || auth.data?.auth_state !== "authorizationStateReady") {
      localStorage.removeItem("user_id");
      login();
      return false;
    }
    session.textContent = "Telegram 已授權 · ID " + userId;
    document.getElementById("content").hidden = false;
    return true;
  } catch {
    session.textContent = "無法確認登入狀態，請檢查連線。";
    const retry = document.getElementById("retry");
    retry.hidden = false;
    retry.onclick = () => window.location.reload();
    return false;
  }
})();
window.addEventListener("pageshow", event => {
  if (event.persisted) window.location.reload();
});
window.addEventListener("storage", event => {
  if (event.key === "user_id" || event.key === null) window.location.reload();
});
