// Easy Gramps — Family chat: 💬 Chat in the top bar (with the unread count), a full-screen chat (groups,
// private messages, conversations about a person) and "Family talk about …" in the details panel.
// Text only, with a face as a reaction (one each) and replies that quote the message they answer. Each login also has its own read-only 🌳 Family tree updates (what happened to their suggestions), and
// can turn private chats off (none at all, either way: ☰ Menu → You). The page checks for new messages every 15 s (every 5 s in an open conversation).
// Opening the chat is a browser-history step, like the editor: Back (or a phone's back gesture) closes it.
import { api, auth, LoginNeeded } from "./auth.js";
import { $, APP_NAME, ME, P, S, fmtDate, h, name, photoEl, send, trapTab } from "./common.js";
import { hideDlg, showDlg, toast } from "./editor.js";
import { seeTree } from "./tree.js";
import { renderPanel } from "./panel.js";
import { showLogin } from "./start.js";

let D = null;  // GET /chat: { convs, unread, me, editor, people (login -> person), logins, nodms (private chats off), emoji, reactions }
// menu / who: the message whose ⋯ menu / list of who reacted is open; reply: conv -> the message being answered
const C = { open: false, cur: null, msgs: [], sure: null, menu: null, who: null, phoneConv: false, back: null, draft: {}, reply: {} };
const talk = {};  // person -> { at, data } for the details panel
const talkDraft = {};  // person -> what's typed in their panel box (the panel redraws often)
let talkFocus = null;  // the person whose panel box had the cursor
let timer = null, convTimer = null;
const TITLE = APP_NAME;

function failed(err) {
  if (err instanceof LoginNeeded) return showLogin();
  toast(err.status === 503 ? err.message : `Not sent: ${err.message}`);
}

// ---------- people: the person they found themselves as ("Find me"), else their login name ----------
const personOf = login => (P[D?.people?.[login]] ? D.people[login] : null);
const whoName = login => (login === "" ? "Family tree" : login === D?.me ? "You" : personOf(login) ? name(P[personOf(login)]) : login);
const noDms = login => D?.nodms?.includes(login);
const first = p => (p.first || name(p)).split(" ")[0];
function avatar(login) {
  if (login === "") return h("span", { class: "cico", "aria-hidden": "true" }, "🌳");  // the family tree's own updates
  const p = personOf(login);
  return p ? photoEl(P[p]) : h("span", { class: "ph nologin", "aria-hidden": "true" }, (login[0] || "?").toUpperCase());
}
const loginOf = person => Object.keys(D?.people || {}).find(l => D.people[l] === person && P[person]);

// ---------- the top bar's 💬 Chat, kept up to date ----------
export function startChat() {
  $("#chatbtn").hidden = false;
  refresh();
  const asked = +new URLSearchParams(location.search).get("chat");  // a tapped notification opened the page (sw.js)
  if (asked) { history.replaceState(history.state, "", location.pathname + location.hash); openChat(asked); }
  if (!timer) timer = setInterval(() => { if (document.visibilityState === "visible" && auth.access) refresh(); }, 15000);
}
export async function refresh() {
  const firstTime = !D;
  try { D = await api("/chat"); } catch { return; }  // (the next check tries again)
  if (firstTime && S.sel) renderPanel();  // "💬 Message …" for people with a login
  const n = D.unread;
  $("#chatbadge").hidden = !n; $("#chatbadge").textContent = n > 99 ? "99+" : String(n);
  $("#chatbtn").setAttribute("aria-label", n ? `Family chat, ${n} new` : "Family chat");
  document.title = n ? `(${n > 99 ? "99+" : n}) ${TITLE}` : TITLE;  // the tab, and the installed app's icon where it can show a number
  if (navigator.setAppBadge) (n ? navigator.setAppBadge(n) : navigator.clearAppBadge()).catch(() => {});
  if (C.open) renderList();
}
$("#chatbtn").onclick = () => openChat();
// A notification tapped while the page is open (sw.js): its conversation.
navigator.serviceWorker?.addEventListener("message", e => { if (e.data?.chat && auth.access) openChat(e.data.chat); });

// ---------- the chat screen ----------
async function openChat(cid) {
  if (!C.open) {
    C.open = true; C.back = document.activeElement;
    history.pushState({ ...history.state, eg: (history.state?.eg || 0) + 1, chat: 1 }, "");
    $("#chat").hidden = false;
  }
  if (!D) await refresh();
  C.phoneConv = !!cid;
  await show(cid ?? C.cur ?? D?.convs[0]?.id ?? 1);
  if (!cid) $("#chat .clist .crow.on")?.focus();
}
function hide() {
  if (!C.open) return;
  C.open = false; clearInterval(convTimer); convTimer = null;
  $("#chat").hidden = true;
  C.back?.isConnected && C.back.focus();
}
function closeChat() { if (C.open) { hide(); history.back(); } }  // (its history step goes too)
window.addEventListener("popstate", () => { if (C.open && !history.state?.chat) hide(); });
$("#chat-back").onclick = () => (narrow() && C.phoneConv ? (C.phoneConv = false, renderAll()) : closeChat());
$("#chat-home").onclick = () => { closeChat(); setTimeout(() => $("#brand").click(), 0); };
const narrow = () => matchMedia("(max-width: 700px)").matches;
window.addEventListener("keydown", e => {
  if (!C.open || !$("#dlg-wrap").hidden) return;
  if (e.key === "Escape") {
    e.preventDefault(); e.stopImmediatePropagation();
    if (C.sure || C.menu || C.who) { C.sure = C.menu = C.who = null; renderConv(); }
    else if (C.reply[C.cur]) { delete C.reply[C.cur]; drawReply(); } else if (narrow() && C.phoneConv) { C.phoneConv = false; renderAll(); } else closeChat();
  } else if (e.key === "Tab") trapTab(e, $("#chat"));
}, true);

async function show(cid) {
  const c = D?.convs.find(x => x.id === cid);
  if (C.cur !== cid) { C.msgs = []; C.sure = C.menu = C.who = null; C.more = false; }
  C.cur = cid;
  renderAll();
  if (c && (c.kind !== "group" || c.joined)) await load();
  clearInterval(convTimer);
  convTimer = setInterval(() => { if (document.visibilityState === "visible" && C.open) load(true); }, 5000);
}
async function load(quiet) {
  const cid = C.cur, after = C.msgs.at(-1)?.id || 0, since = Math.max(0, ...C.msgs.map(m => m.changed));
  const c = D?.convs.find(x => x.id === cid);
  if (!c || (c.kind === "group" && !c.joined)) return;
  try {
    // (quiet: the new ones, and older ones that changed since: a reaction, a delete)
    const got = await api(quiet ? `/chat/c/${cid}?after=${after}&since=${since}` : `/chat/c/${cid}`);
    if (cid !== C.cur) return;
    if (quiet && !got.length) return;
    const byId = new Map(got.map(m => [m.id, m]));
    C.msgs = quiet ? [...C.msgs.map(m => byId.get(m.id) || m), ...got.filter(m => m.id > after)] : got;
    quotesGone(got.filter(m => m.deleted).map(m => m.id));
    if (!quiet) C.more = got.length === 200;  // a full batch: there may be older ones
    renderConv(true);
    if (got.some(m => !m.mine)) refresh();  // read now: the unread count drops
  } catch (err) { if (!quiet) failed(err); }
}
async function earlier(btn) {
  const cid = C.cur;
  btn.disabled = true;
  try {
    const got = await api(`/chat/c/${cid}?before=${C.msgs[0].id}`);
    if (cid !== C.cur) return;
    const list = $("#chat .cmsgs"), fromEnd = list.scrollHeight - list.scrollTop;
    C.msgs = [...got, ...C.msgs]; C.more = got.length === 200;
    renderConv();
    const nl = $("#chat .cmsgs"); nl.scrollTop = nl.scrollHeight - fromEnd;  // keep the place they were reading
  } catch (err) { btn.disabled = false; failed(err); }
}
function renderAll() {
  $("#chat .cbody").classList.toggle("phone-conv", C.phoneConv);
  $("#chat-back").textContent = narrow() && C.phoneConv ? "← Chats" : "← Back";
  renderList(); renderConv(true);
}

// ----- left: the conversations -----
function icon(c) {
  if (c.kind === "private") return avatar(c.other);
  if (c.kind === "person") return P[c.person] ? photoEl(P[c.person]) : h("span", { class: "ph nologin" }, "?");
  return h("span", { class: "cico", "aria-hidden": "true" }, c.emoji || "💬");
}
function title(c) {
  if (c.kind === "private") return whoName(c.other);
  if (c.kind === "person") return P[c.person] ? name(P[c.person]) : "Someone no longer in the tree";
  return c.name;
}
function lastLine(c) {
  const m = c.last;
  if (!m) return c.kind === "group" && !c.joined ? `${c.members} ${c.members === 1 ? "person" : "people"}` : "No messages yet";
  return `${m.mine ? "You" : first({ first: whoName(m.login) })}: ${m.deleted ? "Message deleted" : m.text}`;
}
function row(c) {
  const join = c.kind === "group" && !c.joined;
  return h("div", { class: "crowwrap" },
    h("button", { class: `crow${c.id === C.cur ? " on" : ""}`, onclick: () => { C.phoneConv = true; show(c.id); } },
      icon(c), h("span", { class: "t" }, h("strong", {}, title(c)), h("span", { class: "small muted" }, lastLine(c))),
      c.unread ? h("span", { class: "badge", "aria-label": `${c.unread} new` }, String(c.unread)) : ""),
    join ? h("button", { class: "pill join", onclick: () => joinGroup(c.id, true) }, "Join") : "");
}
function renderList() {
  if (!D) return;
  const of = test => D.convs.filter(test).map(row);
  const head = (text, btn) => h("h3", {}, h("span", {}, text), btn || "");
  const groups = of(c => c.kind === "family" || c.kind === "updates" || (c.kind === "group" && c.joined));
  const others = of(c => c.kind === "group" && !c.joined);
  const priv = of(c => c.kind === "private");
  const about = of(c => c.kind === "person");
  $("#chat .clist").replaceChildren(
    head("Groups", D.editor && h("button", { class: "small newgroup", onclick: newGroup }, "+ New group")), ...groups,
    ...(others.length ? [head("Groups you can join"), ...others] : []),
    head("Private messages", h("button", { class: "small msgsome", onclick: messageSomeone }, "+ Message someone")),
    ...(priv.length ? priv : [h("div", { class: "small muted pad" }, "None yet.")]),
    ...(ME.site?.talk === false ? [] : [head("About people"),  // the owner can turn it off (Site settings)
      ...(about.length ? about : [h("div", { class: "small muted pad" }, "Write about someone from their details: tap them in the tree.")])]));
}

// ----- right: one conversation -----
function dayLabel(t) {
  const d = new Date(t * 1000), today = new Date();
  const y = new Date(today); y.setDate(today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return "Today";
  if (d.toDateString() === y.toDateString()) return "Yesterday";
  return fmtDate({ y: d.getFullYear(), m: d.getMonth() + 1, d: d.getDate() });
}
const timeOf = t => new Date(t * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const canWrite = c => c && c.kind !== "updates" && !c.closed && (c.kind !== "group" || c.joined);
function quote(r, label, onclick) {
  return h(onclick ? "button" : "div", { class: "quote", ...(onclick ? { onclick, "aria-label": `${label}: go to the message` } : {}) },
    h("strong", {}, label), h("span", {}, r.deleted ? "Message deleted" : r.text));
}
function jumpTo(id) {
  const el = $(`#chat .msg[data-mid="${id}"]`);
  if (!el) return toast(C.more ? "That message is further up: tap Earlier messages." : "That message isn't there any more.");
  el.scrollIntoView({ block: "center", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  el.classList.add("hl"); setTimeout(() => el.classList.remove("hl"), 1600);
}
function reactions(m) {
  const list = Object.entries(m.reactions || {});
  if (!list.length) return "";
  const names = ls => ls.map(whoName).join(", ");
  return h("div", { class: "reacts" }, ...list.map(([e, ls]) => h("button", {
    class: `react${ls.includes(D.me) ? " mine" : ""}`, "aria-expanded": String(C.who === m.id),
    "aria-label": `${e} ${ls.length}: ${names(ls)}`, onclick: () => { C.who = C.who === m.id ? null : m.id; C.menu = null; renderConv(); } }, `${e} ${ls.length}`)),
  C.who === m.id ? h("div", { class: "whopop" }, ...list.flatMap(([e, ls]) => [h("b", {}, `${e} ${ls.length}`),
    ...ls.map(l => l === D.me ? h("button", { class: "linkish", onclick: () => react(m.id, null) }, "You · tap to take it away") : h("span", {}, whoName(l)))])) : "");
}
function menu(m, canDel, write) {
  const mine = Object.entries(m.reactions || {}).find(([, ls]) => ls.includes(D.me))?.[0];
  return h("div", { class: "msgmenu", role: "group", "aria-label": "Message actions" },
    m.deleted || !write ? "" : h("div", { class: "emobar" }, ...D.reactions.map(e => h("button", { class: e === mine ? "on" : "", "aria-pressed": String(e === mine),
      "aria-label": e === mine ? `Take away ${e}` : `React with ${e}`, onclick: () => react(m.id, e === mine ? null : e) }, e))),
    m.deleted || !write ? "" : h("button", { class: "item", onclick: () => replyTo(m) }, "↩ Reply"),
    canDel ? h("button", { class: "item danger", onclick: () => { C.sure = m.id; C.menu = null; renderConv(); } }, m.deleted ? "🗑 Remove this line" : "🗑 Delete") : "");
}
function swipeToReply(el, m) {  // phones: swipe a message to the right to answer it
  let x0 = null, y0 = 0;
  el.addEventListener("touchstart", e => { x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; }, { passive: true });
  el.addEventListener("touchend", e => {
    const t = e.changedTouches[0];
    if (x0 !== null && t.clientX - x0 > 70 && Math.abs(t.clientY - y0) < 40) replyTo(m);
    x0 = null;
  }, { passive: true });
}
function message(m) {
  const c = D.convs.find(x => x.id === m.conv), write = canWrite(c);
  const canDel = m.login !== "" && (m.deleted ? D.editor : m.mine || D.editor);  // editors can also take away a "Message deleted" line
  const sure = C.sure === m.id, open = C.menu === m.id;
  const hasMenu = canDel || (write && !m.deleted);
  const el = h("div", { class: `msg${m.mine ? " me" : ""}${sure || open ? " sure" : ""}`, "data-mid": String(m.id) }, avatar(m.login),
    h("div", { class: "mb" },
      h("div", { class: "who" }, h("strong", {}, whoName(m.login)), h("span", { class: "small muted" }, timeOf(m.at))),
      m.reply && !m.deleted ? quote(m.reply, m.reply.login == null ? "A message" : whoName(m.reply.login), () => jumpTo(m.reply.id)) : "",
      m.deleted ? h("div", { class: "txt gone" }, "Message deleted") : h("div", { class: "txt" }, m.text),
      reactions(m),
      m.ask && !noDms(D.me) && !noDms(m.ask.login)  // (an update after a rejection: ask them why)
        ? h("button", { class: "small", onclick: () => openPrivate({ login: m.ask.login }) }, `💬 Message ${m.ask.name}`) : "",
      sure ? h("div", { class: "msgsure" }, h("span", { class: "small" }, m.deleted ? "Remove “Message deleted” for everyone?"
        : `Delete ${m.mine ? "your" : `${first({ first: whoName(m.login) })}'s`} message? Everyone will see “Message deleted”.`),
        h("span", { class: "btnrow" }, h("button", { class: "danger", onclick: () => deleteMessage(m.id) }, m.deleted ? "Yes, remove it" : "Yes, delete it"),
          h("button", { onclick: () => { C.sure = null; renderConv(); } }, "Cancel"))) : "",
      open && !sure ? menu(m, canDel, write) : ""),
    hasMenu && !sure ? h("button", { class: "dots", title: "React, reply or delete", "aria-label": "React, reply or delete",
      "aria-expanded": String(open), onclick: () => { C.menu = open ? null : m.id; C.who = null; renderConv(); } }, "⋯") : "");
  if (write && !m.deleted) swipeToReply(el, m);
  return el;
}
function replyTo(m) {
  C.reply[m.conv] = m; C.menu = null;
  renderConv();
  $("#chat .cfoot textarea")?.focus();
}
function drawReply() {  // the "Replying to …" line above the writing box (the box itself is kept while messages come in)
  const bar = $("#chat .creply"), r = C.reply[C.cur];
  if (!bar) return;
  bar.replaceChildren(...(r ? [quote(r, `Replying to ${whoName(r.login)}`),
    h("button", { class: "x", "aria-label": "Don't reply to it", onclick: () => { delete C.reply[C.cur]; drawReply(); $("#chat .cfoot textarea")?.focus(); } }, "✕")] : []));
}
function quotesGone(ids) {  // replies quoting a message that was just deleted say so (they didn't change themselves)
  if (ids.length) C.msgs = C.msgs.map(x => (ids.includes(x.reply?.id) ? { ...x, reply: { ...x.reply, text: null, deleted: true } } : x));
}
async function react(id, emoji) {
  try {
    const m = await send("POST", `/chat/m/${id}/react`, { emoji });
    C.msgs = C.msgs.map(x => (x.id === id ? m : x)); C.menu = null;
    if (!emoji) C.who = null;
    renderConv();
  } catch (err) { failed(err); }
}
function renderConv(toEnd) {
  const box = $("#chat .cconv"), c = D?.convs.find(x => x.id === C.cur);
  if (!c) return box.replaceChildren(h("div", { class: "cempty muted" }, D ? "That conversation isn't there any more." : "Loading…"));
  const list = box.querySelector(".cmsgs"), atEnd = !list || list.scrollHeight - list.scrollTop - list.clientHeight < 60;
  const sub = {
    family: "Everyone with a login",
    group: `${c.members} ${c.members === 1 ? "person" : "people"} · everyone in the family can join`,
    private: `Only you and ${whoName(c.other)} can read this`,
    person: "Everyone with a login can read this and write here",
    updates: "Only you can see this. What happened to your suggestions.",
  }[c.kind];
  const tools = [];
  if (c.kind === "person" && P[c.person]) tools.push(h("button", { class: "pill", onclick: () => { closeChat(); seeTree(c.person); } }, "See their tree →"));
  if (c.kind === "group" && c.joined) tools.push(h("button", { onclick: () => joinGroup(c.id, false) }, "Leave group"));
  if (c.kind === "group" && D.editor) tools.push(C.sure === "group"
    ? h("span", { class: "btnrow" }, h("span", { class: "small" }, "Delete the group and all its messages?"),
      h("button", { class: "danger", onclick: deleteGroup }, "Yes, delete it"), h("button", { onclick: () => { C.sure = null; renderConv(); } }, "Cancel"))
    : h("button", { onclick: () => { C.sure = "group"; renderConv(); } }, "Delete group"));
  const msgs = C.more && C.msgs.length ? [h("button", { class: "pill cearlier", onclick: e => earlier(e.currentTarget) }, "Earlier messages")] : [];
  let day = null;
  for (const m of C.msgs) {
    const d = dayLabel(m.at);
    if (d !== day) { msgs.push(h("div", { class: "cday" }, d)); day = d; }
    msgs.push(message(m));
  }
  const joinFirst = c.kind === "group" && !c.joined;
  // The writing box stays as it is while new messages come in (keeps the cursor and what's typed).
  const kept = box.dataset.conv === String(c.id) && box.querySelector(".cfoot");
  box.dataset.conv = String(c.id);
  const ta = h("textarea", { rows: 2, placeholder: c.kind === "person" ? `Ask or tell the family something about ${P[c.person] ? first(P[c.person]) : "them"}…` : "Write a message…", "aria-label": "Your message" });
  ta.value = C.draft[c.id] || "";
  ta.addEventListener("input", () => { C.draft[c.id] = ta.value; });
  ta.addEventListener("keydown", e => { if (e.key === "Enter" && !e.shiftKey && !narrow()) { e.preventDefault(); sendBtn.click(); } });
  const sendBtn = h("button", { class: "primary", onclick: () => post(c.id, ta, sendBtn) }, "Send");
  box.replaceChildren(
    h("div", { class: "chead" }, icon(c), h("div", { class: "grow" }, h("h2", {}, title(c)), h("div", { class: "small muted" }, sub)), h("div", { class: "btnrow" }, ...tools)),
    h("div", { class: "cmsgs", role: "log", "aria-live": "polite" },
      joinFirst ? h("div", { class: "cempty" }, h("p", {}, "Join this group to read and write in it."), h("button", { class: "primary", onclick: () => joinGroup(c.id, true) }, "Join the group"))
        : msgs.length ? msgs : h("div", { class: "cempty muted" }, "No messages yet. Say hello!")),
    joinFirst ? "" : c.kind === "updates" ? h("div", { class: "cfoot small muted" }, "Nobody writes here: these are the family tree's own updates.")
      : c.closed === "me" ? h("div", { class: "cfoot" }, h("p", { class: "small" }, "You've turned off private chats."),
        h("button", { onclick: () => { closeChat(); setTimeout(() => $("#menubtn").click(), 0); } }, "Go to ☰ Menu → You to turn them on"))
      : c.closed === "them" ? h("div", { class: "cfoot small" }, `${whoName(c.other)} has turned off private chats, so you can't message them here.`)
      : kept || h("div", { class: "cfoot" }, h("div", { class: "creply" }), h("div", { class: "cwrite" }, ta, sendBtn)));
  drawReply();
  const nl = box.querySelector(".cmsgs");
  if (toEnd || atEnd) nl.scrollTop = nl.scrollHeight;
  box.querySelector(".msgmenu, .whopop")?.scrollIntoView({ block: "nearest" });
}

async function post(cid, ta, btn) {
  const text = ta.value.trim();
  if (!text) return ta.focus();
  btn.disabled = true;
  try {
    const m = await send("POST", `/chat/c/${cid}`, { text, reply_to: C.reply[cid]?.id ?? null });
    C.draft[cid] = ""; ta.value = ""; delete C.reply[cid];
    if (C.cur === cid && !C.msgs.some(x => x.id === m.id)) C.msgs.push(m);
    renderConv(true); $("#chat .cfoot textarea")?.focus();
    refresh();
  } catch (err) { failed(err); } finally { btn.disabled = false; }
}
async function deleteMessage(id) {
  try {
    const m = await send("DELETE", `/chat/m/${id}`);
    C.msgs = m.removed ? C.msgs.filter(x => x.id !== id) : C.msgs.map(x => (x.id === id ? m : x)); C.sure = null;
    for (const k in C.reply) if (C.reply[k].id === id) delete C.reply[k];
    quotesGone([id]);
    renderConv(); refresh();
  } catch (err) { failed(err); }
}
async function joinGroup(cid, on) {
  try {
    await send("POST", `/chat/c/${cid}/join`, { join: on });
    await refresh();
    C.msgs = []; C.phoneConv = true;
    await show(cid);
    toast(on ? "You're in the group ✓" : "You left the group. You can join again any time.");
  } catch (err) { failed(err); }
}
async function deleteGroup() {
  try {
    await send("DELETE", `/chat/c/${C.cur}`);
    C.cur = null; C.sure = null; C.phoneConv = false;
    await refresh(); await show(1);
    toast("Group deleted.");
  } catch (err) { failed(err); }
}

// ---------- dialogs: a new group (editors), a private message ----------
function newGroup() {
  const nameIn = h("input", { id: "grp-name", maxlength: 60, placeholder: "e.g. Reunion 2027", autocomplete: "off" });
  let pick = D.emoji[1];
  const emo = h("div", { class: "chips", role: "radiogroup", "aria-label": "Picture" });
  const drawEmo = () => emo.replaceChildren(...D.emoji.map(e => h("button", { class: `chip emo${e === pick ? " on" : ""}`, role: "radio", "aria-checked": String(e === pick), onclick: () => { pick = e; drawEmo(); } }, e)));
  drawEmo();
  const others = D.logins.filter(l => l !== D.me);
  const boxes = others.map(l => h("label", { class: "pickrow" }, h("input", { type: "checkbox", value: l }), avatar(l), whoName(l)));
  const say = h("div", { role: "status" });
  const make = h("button", { class: "primary", onclick: async () => {
    if (!nameIn.value.trim()) { say.replaceChildren(h("div", { class: "warn" }, "Give the group a name.")); return nameIn.focus(); }
    make.disabled = true;
    try {
      const { id } = await send("POST", "/chat/groups", { name: nameIn.value, emoji: pick, members: boxes.filter(b => b.firstChild.checked).map(b => b.firstChild.value) });
      hideDlg(); await refresh(); C.phoneConv = true; await show(id);
      toast("Group made ✓");
    } catch (err) { make.disabled = false; say.replaceChildren(h("div", { class: "warn" }, err.message)); }
  } }, "Make the group");
  $("#dlg").replaceChildren(h("h3", { id: "dlg-title" }, "New group"),
    h("label", { for: "grp-name", class: "flabel" }, "Name of the group", nameIn),
    h("div", { class: "flabel" }, "Picture", emo),
    h("div", { class: "note" }, "Everyone in the family can see this group and join it. People can leave it whenever they like."),
    others.length ? h("div", { class: "flabel" }, "Add people now (optional)", h("div", { class: "picklist" }, boxes)) : "",
    say, h("div", { class: "btnrow end" }, h("button", { onclick: hideDlg }, "Cancel"), make));
  showDlg(false);
  nameIn.focus();
}
function messageSomeone() {
  const others = D.logins.filter(l => l !== D.me && !noDms(l));
  $("#dlg").replaceChildren(h("h3", { id: "dlg-title" }, "Write to someone"),
    noDms(D.me) ? h("p", {}, "You've turned off private chats. Turn them on in ☰ Menu → You to write to someone.")
    : others.length ? h("div", { class: "picklist" }, others.map(l => h("button", { class: "pickbtn", onclick: () => { hideDlg(); openPrivate({ login: l }); } }, avatar(l), h("span", {}, h("strong", {}, whoName(l))))))
      : h("p", {}, "No one else has opened the family tree here yet."),
    h("p", { class: "small muted" }, "Everyone who has opened the family tree here is listed, unless they turned off private chats."),
    h("div", { class: "btnrow end" }, h("button", { onclick: hideDlg }, "Cancel")));
  showDlg(false);
  $("#dlg .pickbtn")?.focus();
}
async function openPrivate(who) {
  try {
    const { id } = await send("POST", "/chat/private", who);
    await refresh(); await openChat(id);
  } catch (err) { failed(err); }
}

// ---------- the details panel: "Family talk about …" and "Message …" ----------
// Under the name, for someone with a login (they found themselves in the tree): 💬 Message …
export function messageButton(p) {
  const login = loginOf(p.id);
  if (!login || login === D.me || noDms(login) || noDms(D.me)) return "";
  return h("button", { class: "msgbtn small", onclick: () => openPrivate({ person: p.id }) }, `💬 Message ${first(p)}`);
}
const talkOpen = new Set();  // people whose Family talk is unfolded (this visit)
export function talkSection(p) {
  const box = h("section", { class: "talk" });
  const draw = () => {
    const t = talk[p.id]?.data;
    const ta = h("textarea", { rows: 2, placeholder: `Ask or tell the family something about ${first(p)}…`, "aria-label": `Write about ${first(p)}` });
    ta.value = talkDraft[p.id] || "";
    ta.addEventListener("input", () => { talkDraft[p.id] = ta.value; });
    ta.addEventListener("focus", () => { talkFocus = p.id; });
    ta.addEventListener("blur", () => setTimeout(() => { if (ta.isConnected && talkFocus === p.id) talkFocus = null; }, 0));  // (not when redrawn)
    const btn = h("button", { class: "primary", onclick: async () => {
      const text = ta.value.trim();
      if (!text) return ta.focus();
      btn.disabled = true;
      try {
        await send("POST", `/chat/person/${encodeURIComponent(p.id)}`, { text });
        delete talk[p.id]; talkDraft[p.id] = ""; toast("Sent ✓ Everyone in the family can see it in Chat.");
        await fetchTalk(p.id); draw(); refresh();
      } catch (err) { btn.disabled = false; failed(err); }
    } }, "Send");
    const open = talkOpen.has(p.id) || !!talkDraft[p.id];
    const head = h("button", { class: "linkish talkhead", "aria-expanded": String(open),
      onclick: () => { talkOpen.has(p.id) ? talkOpen.delete(p.id) : talkOpen.add(p.id); draw(); } },
      `💬 Family talk about ${first(p)}${t?.count ? ` (${t.count})` : ""} ${open ? "▴" : "▾"}`);
    if (!open) return box.replaceChildren(head);  // folded: one line, the count says if there's anything
    box.replaceChildren(...[head,
      !t ? h("div", { class: "small muted" }, "Loading…")
        : t.count ? [...t.messages.map(m => h("div", { class: "msg small" }, avatar(m.login),
          h("div", { class: "mb" }, h("div", { class: "who" }, h("strong", {}, whoName(m.login)), h("span", { class: "small muted" }, dayLabel(m.at))),
            m.deleted ? h("div", { class: "txt gone" }, "Message deleted") : h("div", { class: "txt" }, m.text)))),
        h("button", { class: "linkish", onclick: () => openChat(t.id) }, t.count > t.messages.length ? `See all ${t.count} messages in Chat →` : "Open in Chat →")]
          : h("div", { class: "small muted" }, `No messages yet. Ask the family something about ${first(p)}, or share a memory.`),
      h("div", { class: "cwrite" }, ta, btn)].flat());  // (replaceChildren prints a nested list as text)
    if (talkFocus === p.id) requestAnimationFrame(() => { if (ta.isConnected && (document.activeElement === document.body || !document.activeElement)) ta.focus(); });
  };
  draw();
  if (!talk[p.id] || Date.now() - talk[p.id].at > 15000) fetchTalk(p.id).then(() => box.isConnected && draw());
  return box;
}
async function fetchTalk(id) {
  try { talk[id] = { at: Date.now(), data: await api(`/chat/person/${encodeURIComponent(id)}?limit=2`) }; }
  catch { talk[id] = { at: Date.now(), data: { id: null, count: 0, messages: [] } }; }
}
