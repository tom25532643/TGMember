"use strict";

const $ = id => document.getElementById(id);
const user = localStorage.getItem("user_id");
const uid = encodeURIComponent(user);
const api = window.TGMEMBER_CONFIG.TDLIB_BASE;
const box = $("messageBox");
const input = $("messageInput");
const messages = $("messages");
const chats = new Map();
const rows = new Map();
const drafts = new Map();
const sending = new Set();
const errors = new Map();
const clock = new Intl.DateTimeFormat("zh-TW", {hour:"2-digit",minute:"2-digit",hourCycle:"h23"});
const date = new Intl.DateTimeFormat("zh-TW", {month:"numeric",day:"numeric"});
const mediaLabels = {messageSticker:"貼圖", messageVideo:"影片", messagePhoto:"照片",
  messageDocument:"文件", messageVoiceNote:"語音訊息", messageAudio:"音訊", messageAnimation:"動畫"};
let room = null;
let limit = 20;
let onlyUnread = false;
let listing = false;
let socket, retryTimer, heartbeat;
let retries = 0;
let active = false;
let revision = 0;

function element(tag, cls, text) {
  const el = document.createElement(tag);
  el.className = cls;
  if (text != null) el.textContent = text;
  return el;
}

function stamp(seconds, brief = false) {
  if (!seconds) return "";
  const d = new Date(seconds * 1000);
  if (!Number.isFinite(d.getTime())) return "";
  if (d.toDateString() === new Date().toDateString()) return clock.format(d);
  const day = d.getFullYear() === new Date().getFullYear() ? date.format(d) : d.toLocaleDateString("zh-TW");
  return brief ? day : day + " " + clock.format(d);
}

function preview(msg) {
  if (!msg) return "尚無訊息";
  if (msg.content_type === "messageSticker") {
    const emoji = msg.media?.emoji || (msg.text !== "[Sticker]" && msg.text);
    return (msg.is_outgoing ? "我： " : "") + (emoji ? emoji + " " : "") + "貼圖";
  }
  if (msg.is_image || msg.media?.is_image || msg.content_type === "messagePhoto") {
    const label = msg.text || msg.media?.file_name;
    return (msg.is_outgoing ? "我： " : "") + "圖片" +
      (label && !["[Photo]", "[Document]"].includes(label) ? " · " + label : "");
  }
  if (msg.content_type === "messageDocument") {
    const name = msg.media?.file_name || (msg.text !== "[Document]" && msg.text);
    return (msg.is_outgoing ? "我： " : "") + (name ? "附件 · " + name : "文件附件");
  }
  return (msg.is_outgoing ? "我： " : "") +
    (mediaLabels[msg.content_type] || msg.text || "其他訊息");
}

function chatRow(chat) {
  const row = element("button", "chat");
  row.title = chat.title;
  row.setAttribute("aria-current", String(room?.id === chat.id));
  const info = element("span", "summary");
  const top = element("span", "row");
  const bottom = element("span", "row");
  top.append(element("strong", "", chat.title), element("time", "", stamp(chat.last_message?.date, true)));
  bottom.append(element("span", "preview", preview(chat.last_message)));
  if (chat.unread_count > 0) bottom.append(element("span", "badge", chat.unread_count));
  info.append(top, bottom);
  row.append(element("span", "avatar", Array.from(chat.title)[0]), info);
  row.onclick = () => openChat(chat.id);
  return row;
}

function matches(chat) {
  const q = $("search").value.trim().toLowerCase();
  return (!onlyUnread || chat.unread_count > 0) &&
    (chat.title.toLowerCase().includes(q) || chat.id.includes(q));
}

function countRows() {
  $("count").textContent = rows.size + " / " + chats.size;
  $("listStatus").textContent = rows.size ? "" : "沒有符合條件的對話";
}

function renderList() {
  const fragment = document.createDocumentFragment();
  rows.clear();
  for (const chat of chats.values()) {
    if (!matches(chat)) continue;
    const row = chatRow(chat);
    rows.set(chat.id, row);
    fragment.append(row);
  }
  $("chatList").replaceChildren(fragment);
  countRows();
}

async function listChats(nextLimit) {
  if (listing) return;
  listing = $("more").disabled = $("refresh").disabled = true;
  const started = revision;
  $("listStatus").textContent = "正在更新…";
  try {
    const res = await tdlibApi.getChats(user, nextLimit);
    if (!Array.isArray(res.data) || res.ok === false) throw Error();
    const fresh = res.data.map(raw => {
      const id = String(raw.id);
      const old = chats.get(id);
      return old?.revision > started ? old : {...raw, id, title:raw.title || "聊天室 " + id};
    });
    chats.clear();
    for (const chat of fresh) chats.set(chat.id, chat);
    limit = nextLimit;
    renderList();
  } catch {
    $("listStatus").textContent = "無法載入對話，請重新整理。";
  } finally {
    listing = $("refresh").disabled = false;
    $("more").disabled = limit >= 2000;
    $("more").textContent = limit >= 2000 ? "已達載入上限" : "載入更多對話";
  }
}

function updatePreview(msg) {
  const id = String(msg.chat_id);
  const chat = chats.get(id);
  if (!chat || chat.last_message?.date > msg.date || String(chat.last_message?.id) === String(msg.id)) return;
  chat.last_message = msg;
  chat.revision = ++revision;
  if (!msg.is_outgoing) chat.unread_count = Number(chat.unread_count || 0) + 1;
  if (!matches(chat)) return;
  const next = chatRow(chat);
  rows.get(id)?.remove();
  rows.set(id, next);
  $("chatList").prepend(next);
  countRows();
}

function documentCard(media) {
  const card = element("div", "document-card");
  const name = media?.file_name?.trim() || "";
  const extension = name.match(/\.([a-z0-9]{1,5})$/i)?.[1];
  const info = element("div", "document-info");
  info.append(element("div", "document-name", name || "文件附件"));
  const details = [];
  if (media?.mime_type) details.push(media.mime_type);
  if (Number.isFinite(media?.size) && media.size > 0) {
    const units = ["B", "KB", "MB", "GB", "TB"];
    let value = media.size;
    let unit = 0;
    while (value >= 1024 && unit < units.length - 1) {
      value /= 1024;
      unit++;
    }
    details.push(value.toLocaleString("zh-TW", { maximumFractionDigits: 1 }) + " " + units[unit]);
  }
  if (!name && !details.length) details.push("未提供檔案資訊");
  if (details.length) info.append(element("small", "document-detail", details.join(" · ")));
  card.append(element("span", "file-type", extension?.toUpperCase() || "檔案"), info);
  return card;
}

function webLink(label, target, embedded = false) {
  if (typeof target !== "string") return null;
  let url;
  try {
    const raw = target.trim();
    if (!/^(?:https?:\/\/|(?:[\w-]+\.)+[a-z]{2,}(?:[/?#]|$))/i.test(raw)) return null;
    url = new URL(/^https?:\/\//i.test(raw) ? raw : "https://" + raw);
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) return null;
  } catch { return null; }
  const a = element("a", "chat-link", label);
  a.href = url.href;
  a.title = url.href;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  if (embedded) a.append(element("small", "link-host", " (" + url.hostname + ")"));
  return a;
}

function messageText(text, links = []) {
  const body = element("span", "message-text");
  const ranges = links.slice().sort((a,b) => a.offset - b.offset);
  if (!ranges.length) {
    // Also recognize plain URLs from servers that do not provide entities yet.
    for (const match of text.matchAll(/https?:\/\/[^\s<>"，。！？、]+/gi)) {
      const label = match[0].replace(/[.,;!?)）]+$/, "");
      ranges.push({offset:match.index, length:label.length});
    }
  }
  if (!ranges.length) {
    body.textContent = text;
    return body;
  }
  let pos = 0;
  for (const {offset, length, url} of ranges) {
    if (!Number.isInteger(offset) || !Number.isInteger(length) ||
        offset < pos || length < 1 || offset + length > text.length) continue;
    const label = text.slice(offset, offset + length);
    const a = webLink(label, url ?? label, url != null);
    if (!a) continue;
    body.append(text.slice(pos, offset), a);
    pos = offset + length;
  }
  body.append(text.slice(pos));
  return body;
}

function imageDocument(media) {
  const wrapper = element("div", "image-document");
  const show = id => {
    const img = element("img", "attachment");
    img.alt = media.file_name || "圖片附件";
    img.loading = "lazy";
    if (media.width && media.height) img.style.aspectRatio = media.width + "/" + media.height;
    img.onerror = () => wrapper.replaceChildren(documentCard(media));
    img.src = api + "/files/" + uid + "/" + encodeURIComponent(id);
    wrapper.replaceChildren(img);
  };
  if (media.thumbnail_id) show(media.thumbnail_id);
  else {
    wrapper.append(documentCard(media));
    if (media.file_id) {
      const button = element("button", "show-image", "載入圖片");
      button.onclick = () => show(media.file_id);
      wrapper.append(button);
    }
  }
  return wrapper;
}

function bubble(msg) {
  const node = element("article", "bubble" + (msg.is_outgoing ? " self" : ""));
  const media = msg.media;
  if (!msg.is_outgoing && msg.sender_id != null) {
    node.append(element("div", "sender", String(msg.sender_id)));
  }
  if (media?.file_id && ["photo","video"].includes(media.type)) {
    const photo = media.type === "photo";
    const file = document.createElement(photo ? "img" : "video");
    if (photo) {
      file.alt = "聊天室照片";
      file.loading = "lazy";
    } else {
      file.controls = true;
      file.preload = "metadata";
    }
    file.style.aspectRatio = media.width && media.height ? media.width + "/" + media.height : "4/3";
    file.src = api + "/files/" + uid + "/" + encodeURIComponent(media.file_id);
    node.append(file);
  }
  const sticker = media?.type === "sticker";
  if (sticker) {
    node.classList.add("sticker-bubble");
    node.append(window.chatStickers.create(media, api + "/files/" + uid + "/"));
  }
  const isDocument = msg.content_type === "messageDocument" || media?.type === "document";
  if (isDocument) node.append(media?.is_image ? imageDocument(media) : documentCard(media));
  const line = element("div", "bubble-line");
  if (!sticker && (msg.text || (!isDocument && (!media?.file_id || !["photo", "video"].includes(media.type))))) {
    line.append(messageText(msg.text || mediaLabels[msg.content_type] || "其他訊息", msg.links));
  }
  const label = stamp(msg.date);
  if (label) {
    const time = element("time", "meta", label);
    const sentAt = new Date(msg.date * 1000);
    time.dateTime = sentAt.toISOString();
    time.title = sentAt.toLocaleString("zh-TW", {hourCycle:"h23"});
    line.append(time);
  }
  node.append(line);
  for (const button of msg.url_buttons || []) {
    const a = webLink(button.text || "開啟連結", button.url, true);
    if (a) node.append(a);
  }
  return node;
}

function compare(a,b) {
  const delta = Number(a.date) - Number(b.date);
  if (delta) return delta;
  const x = String(a.id), y = String(b.id);
  return x.length - y.length || x.localeCompare(y);
}

// Keep existing media nodes and insert only unseen messages in chronological order.
function insert(ctx, incoming, mode) {
  if (room !== ctx) return 0;
  const bottom = box.scrollHeight - box.clientHeight - box.scrollTop < 90;
  const anchor = mode === "older" ? messages.firstElementChild : null;
  const before = anchor?.getBoundingClientRect().top;
  let added = 0;
  for (const msg of incoming.slice().sort(compare)) {
    const key = String(msg.id);
    if (msg.id == null || String(msg.chat_id) !== ctx.id || ctx.ids.has(key)) continue;
    ctx.ids.add(key);
    let i = ctx.items.length;
    while (i && compare(ctx.items[i-1].msg, msg) > 0) i--;
    const node = bubble(msg);
    messages.insertBefore(node, ctx.items[i]?.node || null);
    ctx.items.splice(i, 0, {msg,node});
    added++;
  }
  if (ctx.items.length) $("empty").hidden = true;
  if (!box.clientHeight && mode === "initial") ctx.savedTop = Number.MAX_SAFE_INTEGER;
  if (anchor) box.scrollTop += anchor.getBoundingClientRect().top - before;
  else if (mode === "initial" || (added && (bottom || mode === "sent"))) jump();
  else if (added) $("latest").hidden = false;
  return added;
}

function jump() {
  box.scrollTop = box.scrollHeight;
  $("latest").hidden = true;
}

async function historyPage(ctx, from) {
  const query = new URLSearchParams({limit:"50"});
  if (from != null) query.set("from_message_id", from);
  const data = await httpJson(api + "/messages/" + uid + "/" + encodeURIComponent(ctx.id) + "?" + query,
    {signal:ctx.controller.signal});
  if (data.ok === false || !Array.isArray(data.data)) throw Error();
  return data.data;
}

async function older() {
  const ctx = room;
  if (!box.clientHeight || !ctx?.ready || ctx.busy || !ctx.more || !ctx.items.length) return false;
  ctx.busy = $("older").disabled = true;
  try {
    const data = await historyPage(ctx, ctx.items[0].msg.id);
    if (room !== ctx) return false;
    const added = insert(ctx, data, "older");
    if (!added) {
      ctx.more = false;
      $("older").textContent = "已到最早訊息";
    } else $("older").textContent = "載入較早訊息";
    return !!added;
  } catch {
    if (room === ctx) $("older").textContent = "載入失敗，點此重試";
    return false;
  } finally {
    ctx.busy = false;
    if (room === ctx) $("older").disabled = !ctx.more;
  }
}

async function openChat(id, force = false) {
  document.body.classList.add("open");
  if (room?.id === id && !force) {
    composer();
    if (room.savedTop != null) box.scrollTop = room.savedTop;
    return;
  }
  room?.controller.abort();
  rows.get(room?.id)?.setAttribute("aria-current","false");
  rows.get(id)?.setAttribute("aria-current","true");
  const ctx = room = {id, ids:new Set(), items:[], controller:new AbortController(), more:true};
  $("chatTitle").textContent = chats.get(id)?.title || "聊天室 " + id;
  window.chatStickers?.clear();
  messages.replaceChildren();
  $("empty").hidden = false;
  $("empty").textContent = "載入訊息中…";
  $("older").hidden = $("latest").hidden = $("reload").hidden = true;
  $("older").disabled = false;
  $("older").textContent = "載入較早訊息";
  input.value = drafts.get(id) || "";
  composer();
  try {
    let data = await historyPage(ctx);
    if (data.length <= 1 && room === ctx) {
      await new Promise(resolve => setTimeout(resolve,300));
      if (room !== ctx) return;
      const retry = await historyPage(ctx).catch(error => {
        if (!data.length) throw error;
        return [];
      });
      data = data.concat(retry);
    }
    if (room !== ctx) return;
    ctx.ready = true;
    $("older").hidden = !data.length && !ctx.items.length;
    $("empty").textContent = "還沒有訊息";
    insert(ctx, data, "initial");
    composer();
    for (let i=0; i<5 && room===ctx && box.scrollHeight<=box.clientHeight; i++) {
      if (!await older()) break;
      if (room === ctx) jump();
    }
  } catch {
    if (room !== ctx) return;
    $("empty").textContent = "訊息載入失敗";
    $("reload").hidden = false;
  }
}

function composer() {
  const id = room?.id;
  input.disabled = !room?.ready || sending.has(id);
  input.style.height = "auto";
  input.style.height = Math.min(input.scrollHeight + 2,144) + "px";
  $("sendBtn").disabled = input.disabled || !input.value.trim();
  $("sendBtn").textContent = sending.has(id) ? "送出中…" : "送出";
  $("notice").textContent = errors.get(id) || "";
}

async function send() {
  const id = room?.id;
  const text = input.value.trim();
  if (!room?.ready || !text || sending.has(id)) return;
  errors.delete(id);
  sending.add(id);
  composer();
  try {
    const res = await httpJson(api + "/send", {
      method:"POST", body:JSON.stringify({user_id:user,chat_id:Number(id),text})
    });
    if (res.ok === false || !res.data || res.data.sending_state?.["@type"] === "messageSendingStateFailed") throw Error();
    drafts.delete(id);
    const msg = {id:res.data.id,chat_id:id,is_outgoing:true,text,date:res.data.date || Math.floor(Date.now()/1000)};
    updatePreview(msg);
    if (room?.id === id) {
      input.value = "";
      insert(room,[msg],"sent");
    }
  } catch {
    errors.set(id,"未能確認發送結果，草稿已保留。請先核對對話再重試。");
  } finally {
    sending.delete(id);
    if (room?.id === id) {
      composer();
      if (!input.disabled) input.focus();
    }
  }
}

function status(text, live = false) {
  $("connection").textContent = text;
  $("connection").classList.toggle("live",live);
}

function connect() {
  if (!active || socket) return;
  clearTimeout(retryTimer);
  status("連線中");
  const client = socket = new WebSocket(window.TGMEMBER_CONFIG.TDLIB_WS_BASE + "/ws/" + uid);
  client.onopen = () => {
    if (socket !== client) return;
    status("即時連線",true);
    let pending = false;
    heartbeat = setInterval(() => {
      if (pending) return client.close();
      if (client.readyState === WebSocket.OPEN) {
        pending = true;
        client.send("ping");
        retries = 0;
      }
    },30000);
    client.onmessage = event => {
      if (socket !== client) return;
      pending = false;
      let payload;
      try { payload = JSON.parse(event.data); } catch { return; }
      if (payload?.event !== "new_message" || !payload.data?.chat_id) return;
      const msg = payload.data;
      updatePreview(msg);
      if (room?.id === String(msg.chat_id)) insert(room,[msg],"live");
    };
    const ctx = room;
    if (retries) listChats(limit);
    if (ctx?.ready) historyPage(ctx).then(data => insert(ctx,data,"live")).catch(() => {
      if (room === ctx) $("reload").hidden = false;
    });
  };
  client.onclose = () => {
    if (socket !== client) return;
    socket = null;
    clearInterval(heartbeat);
    status("連線中斷 · 重連中");
    if (active) retryTimer = setTimeout(connect,Math.min(30000,1000 * 2 ** retries++));
  };
}

$("search").oninput = renderList;
$("unread").onclick = () => {
  onlyUnread = !onlyUnread;
  $("unread").setAttribute("aria-pressed",String(onlyUnread));
  renderList();
};
$("refresh").onclick = () => listChats(limit);
$("more").onclick = () => listChats(Math.min(2000,limit + 50));
$("reload").onclick = () => openChat(room.id,true);
$("returnList").onclick = () => {
  if (room) room.savedTop = box.scrollTop;
  document.body.classList.remove("open");
};
$("older").onclick = older;
$("latest").onclick = jump;
box.onscroll = () => {
  if (box.scrollTop <= 18 && box.scrollHeight > box.clientHeight) older();
  $("latest").hidden = box.scrollHeight - box.scrollTop - box.clientHeight < 90;
};
input.oninput = () => {
  if (!room) return;
  if (input.value) drafts.set(room.id,input.value);
  else drafts.delete(room.id);
  composer();
};
input.onkeydown = e => {
  if (e.key === "Enter" && !e.isComposing && e.keyCode !== 229 && !e.shiftKey) {
    e.preventDefault();
    if (!e.repeat) send();
  }
};
$("sendBtn").onclick = send;
window.addEventListener("online",connect);
window.addEventListener("pagehide",() => {
  active = false;
  window.chatStickers?.clear(true);
  clearTimeout(retryTimer);
  clearInterval(heartbeat);
  socket?.close();
  socket = null;
  room?.controller.abort();
});
window.addEventListener("pageshow",e => { if (e.persisted) location.reload(); });
window.addEventListener("storage",e => { if (!e.key || e.key === "user_id") location.reload(); });

async function start() {
  if (!user) return location.replace("login.html");
  try {
    const auth = await tdlibApi.getAuthState(user);
    if (!auth?.ok || !auth.data?.auth_state) throw new Error("尚未取得登入狀態");
    if (auth.data.auth_state !== "authorizationStateReady") return location.replace("login.html");
  } catch (error) {
    if (error.status === 404 && error.data?.detail === "Session not found") {
      localStorage.removeItem("user_id");
      return location.replace("login.html");
    }
    status(error.name === "TimeoutError" ? "登入確認逾時（10 秒）" : "無法確認登入");
    $("listStatus").textContent = "登入檢查失敗，請重新整理。";
    $("refresh").onclick = () => location.reload();
    return;
  }
  active = true;
  $("refresh").disabled = false;
  listChats(limit);
  connect();
}
$("refresh").disabled = true;
start();
