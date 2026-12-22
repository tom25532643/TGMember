const membersError = document.getElementById("members-error");
const createMemberForm = document.getElementById("create-member-form");
const createMemberMessage = document.getElementById("create-member-message");
const memberNameInput = document.getElementById("member-name");
const memberUsernameInput = document.getElementById("member-username");
const generateMemberKeyBtn = document.getElementById("generate-member-key");

function randomIndex(max) {
  const cryptoApi = globalThis.crypto || globalThis.msCrypto;

  if (cryptoApi?.getRandomValues) {
    const values = new Uint32Array(1);
    cryptoApi.getRandomValues(values);
    return values[0] % max;
  }

  return Math.floor(Math.random() * max);
}

function generateLoginKey() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let body = "";

  for (let i = 0; i < 12; i += 1) {
    body += alphabet[randomIndex(alphabet.length)];
  }

  return `TG-${body.slice(0, 4)}-${body.slice(4, 8)}-${body.slice(8, 12)}`;
}

function setMessage(element, message, className = "") {
  element.textContent = message;
  element.className = className;
}

const search = document.getElementById("query");
let accounts = [];

function renderRows(target, items, isAccount) {
  const rows = document.createDocumentFragment();
  for (const item of items) {
    const row = document.createElement("div");
    row.className = "account-row";
    const name = document.createElement("strong");
    name.textContent = item.name || item.title || "未命名";
    const id = document.createElement("span");
    id.textContent = "ID " + item.id;
    row.append(name, id);
    if (isAccount) {
      const link = document.createElement("a");
      link.href = "member-detail.html?id=" + encodeURIComponent(item.id);
      link.textContent = "管理金鑰 →";
      link.setAttribute("aria-label", "管理 " + name.textContent + " 的登入金鑰");
      row.append(link);
    }
    rows.append(row);
  }
  target.replaceChildren(rows);
}

function filterAccounts() {
  const term = search.value.trim().toLowerCase();
  const list = accounts.filter(a => String(a.id).includes(term) || (a.name || "").toLowerCase().includes(term));
  document.getElementById("count").textContent = term ? list.length + " / " + accounts.length : accounts.length;
  membersError.textContent = list.length ? "" : term ? "查無符合的帳號。" : "尚未建立帳號。";
  renderRows(document.getElementById("accounts"), list, true);
}

async function loadMembers() {
  try {
    const data = await backendApi.getMembers();
    accounts = data.map(({ id, name }) => ({ id, name }));
    filterAccounts();
    search.oninput = filterAccounts;
  } catch {
    membersError.textContent = "帳號清單載入失敗，請重新整理。";
  }
}

async function loadGroups() {
  const target = document.getElementById("groups");
  try {
    const groups = await backendApi.getGroups();
    document.getElementById("group-count").textContent = groups.length;
    renderRows(target, groups, false);
    if (!groups.length) target.textContent = "尚未建立平台群組。";
  } catch {
    target.textContent = "平台群組載入失敗，請重新整理。";
  }
}

generateMemberKeyBtn.addEventListener("click", () => {
  memberUsernameInput.value = generateLoginKey();
});

createMemberForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  setMessage(createMemberMessage, "");

  let loginKey = memberUsernameInput.value.trim();

  if (!loginKey) {
    loginKey = generateLoginKey();
    memberUsernameInput.value = loginKey;
  }

  const payload = {
    name: memberNameInput.value.trim(),
    username: loginKey,
  };

  try {
    await backendApi.createMember(payload);
    search.value = "";
    setMessage(createMemberMessage, "帳號已建立。請從列表開啟「管理金鑰」查看。", "success");
    createMemberForm.reset();
    await loadMembers();
  } catch (error) {
    setMessage(createMemberMessage, `建立成員失敗：${error.message}`, "error");
  }
});

window.workspaceReady.then(ok => {
  if (ok) {
    loadMembers();
    loadGroups();
  }
});
