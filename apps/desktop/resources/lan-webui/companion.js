// Device-scoped drafts and mobile controls. Only the host can grant access.
"use strict";
window.createLanDrafts = (deviceId) => {
  const prefix = `lan-draft:${encodeURIComponent(deviceId)}:`;
  const memory = new Map();
  return {
    get(id) {
      if (memory.has(id)) return memory.get(id);
      try { return localStorage.getItem(prefix + id) || ""; } catch { return ""; }
    },
    set(id, value) {
      memory.set(id, value);
      try {
        if (value) localStorage.setItem(prefix + id, value);
        else localStorage.removeItem(prefix + id);
      } catch { /* Private browsing or quota: retain the in-memory draft. */ }
    },
    clear() {
      memory.clear();
      try {
        for (let i = localStorage.length - 1; i >= 0; i--) {
          const key = localStorage.key(i);
          if (key?.startsWith(prefix)) localStorage.removeItem(key);
        }
      } catch { /* Storage may be unavailable. */ }
    },
  };
};

window.createLanCompanion = ({ t, api, newKey, permissionSelect, presentSheet, closeSheet, version, refresh, project, chat, home, online, errorText, fail, notify }) => {
  const { el } = window.LanKit;
  const btn = (text, run, cls) => el("button", { type: "button", text, class: cls, onclick: run });
  const note = (text) => el("p", { class: "control-summary", text });
  const panel = (title, nodes) => {
    const cancel = btn(t("cancel"), () => closeSheet(), "cancel");
    presentSheet(title, [...nodes, cancel]);
    cancel.focus();
  };
  async function request(method, path, body, done) {
    panel(t("loading"), []);
    const ticket = version();
    try {
      const result = await api(method, path, body, method === "POST" ? newKey() : undefined);
      if (ticket === version()) done(result);
    } catch (error) {
      if (ticket !== version()) return;
      closeSheet();
      if (error.code === "FORBIDDEN") notify(t("controlDenied"));
      else fail(error);
      refresh();
    }
  }
  const saved = () => { closeSheet(); notify(t("controlSaved")); refresh(); };
  const rail = document.getElementById("folders");
  const modal = document.getElementById("folder-drawer");
  const wide = matchMedia("(min-width: 900px)");
  const { icon } = window.LanKit;
  let owner = 0, mounted = false, selected = null, busy = false;
  let tree, selection, permission, create, open, errorMessage;
  let attempt = null;

  // Each branch owns its loaded rows, cursor and disclosure. Appending a page
  // never replaces siblings, focus, scroll position or another branch's state.
  function branch(parent) {
    const list = el("ul", { class: "folder-list" });
    const status = el("p", { role: "status", class: "folder-note" });
    const more = btn(t("nextFolders"), load, "folder-more");
    more.hidden = true;
    const box = el("div", {}, [list, status, more]);
    let cursor, loading = false, loaded = false;
    async function load() {
      if (loading || (loaded && !cursor)) return;
      loading = true;
      const epoch = owner;
      more.disabled = true;
      status.textContent = t("loading");
      const query = new URLSearchParams();
      if (parent) query.set("project", parent.id);
      if (cursor) query.set("cursor", cursor);
      try {
        const page = await api("GET", `/v1/directories?${query}`);
        if (epoch !== owner) return;
        for (const item of page.items) {
          const row = el("button", { type: "button", class: "folder-row", "aria-expanded": "false", "aria-pressed": "false" }, [icon("chevron", "sm"), icon("folder", "sm"), el("span", { text: item.title })]);
          const li = el("li", {}, row);
          let children;
          row.onclick = () => {
            if (busy) return;
            selected?.row.setAttribute("aria-pressed", "false");
            if (selected?.item.id !== item.id) attempt = null;
            errorMessage.textContent = "";
            selected = { item, row };
            row.setAttribute("aria-pressed", "true");
            selection.textContent = item.title;
            create.disabled = open.disabled = false;
            const expand = row.getAttribute("aria-expanded") !== "true";
            row.setAttribute("aria-expanded", String(expand));
            if (!children) { children = branch(item); li.append(children.box); void children.load(); }
            children.box.hidden = !expand;
          };
          list.append(li);
        }
        loaded = true;
        cursor = page.nextCursor;
        more.hidden = !cursor;
        more.textContent = t("nextFolders");
        status.textContent = list.childElementCount ? "" : t("emptyFolder");
      } catch (error) {
        if (epoch !== owner) return;
        const denied = error.code === "FORBIDDEN";
        status.textContent = denied ? t("controlDenied") : errorText(error.code);
        more.hidden = denied;
        more.textContent = t("retry");
      } finally { loading = false; more.disabled = false; }
    }
    return { box, load };
  }
  async function useFolder(newChat) {
    if (!selected || busy) return;
    if (!online()) { errorMessage.textContent = errorText("NETWORK"); return; }
    errorMessage.textContent = "";
    const epoch = owner;
    busy = true;
    create.disabled = open.disabled = true;
    const folder = selected.item;
    // Reuse the keys after a lost response so Retry cannot duplicate a chat.
    const permissionMode = permission.value;
    if (!attempt || attempt.newChat !== newChat || attempt.permissionMode !== permissionMode) attempt = { newChat, permissionMode, projectKey: newKey(), sessionKey: newKey() };
    try {
      const { id } = await api("POST", "/v1/projects/open", { project: folder.id }, attempt.projectKey);
      if (epoch !== owner) return;
      if (!id) throw new Error("Missing project ID");
      if (newChat) {
        const session = await api("POST", "/v1/sessions", { projectId: id, permissionMode }, attempt.sessionKey);
        if (epoch !== owner) return;
        if (!wide.matches) modal.close();
        attempt = null;
        chat(session.id);
      } else {
        if (!wide.matches) modal.close();
        attempt = null;
        project(id);
      }
    } catch (error) {
      if (epoch === owner) {
        errorMessage.textContent = error.code === "FORBIDDEN" ? t("controlDenied") : errorText(error.code);
        if (error.code !== "NETWORK") attempt = null;
      }
    }
    finally { if (epoch === owner) { busy = false; create.disabled = open.disabled = false; } }
  }
  function browse() {
    if (!mounted) return;
    if (!wide.matches && !modal.open) modal.showModal();
    if (!tree.box.dataset.started) { tree.box.dataset.started = "true"; void tree.load(); }
  }
  function adapt() {
    if (modal.open) modal.close();
    if (wide.matches) modal.before(rail); else modal.append(rail);
    if (mounted && wide.matches) browse();
  }
  wide.addEventListener("change", adapt);
  modal.addEventListener("click", event => {
    if (event.target === modal && event.clientX > rail.getBoundingClientRect().right && !wide.matches) modal.close();
  });
  function mount() {
    if (mounted) return;
    mounted = true;
    const close = el("button", { type: "button", class: "icon-btn drawer-close", "aria-label": t("cancel"), onclick: () => modal.close() }, icon("close"));
    const conversations = el("button", { type: "button", class: "rail-home", onclick: () => {
      if (!wide.matches) modal.close();
      home();
    } }, [icon("chat", "sm"), el("span", { text: t("conversations") })]);
    errorMessage = el("p", { class: "folder-note", role: "status" });
    selection = el("strong", { class: "folder-selection", text: t("selectFolder") });
    permission = permissionSelect();
    create = btn(t("createFolderChat"), () => useFolder(true), "primary");
    open = btn(t("openFolder"), () => useFolder(false), "folder-more");
    create.disabled = open.disabled = true;
    tree = branch(null);
    rail.replaceChildren(el("div", { class: "folder-head" }, [icon("laptop"), el("h2", { id: "folder-title", text: t("workspace") }), close]), conversations,
      el("div", { class: "folder-scroll" }, [el("h3", { text: t("browseFolders") }), tree.box]),
      el("div", { class: "folder-foot" }, [selection, el("label", {}, [t("permissions"), permission]), errorMessage, create, open]));
    rail.hidden = false;
    adapt();
  }
  function reset() {
    owner++; mounted = false; busy = false; selected = null; attempt = null;
    modal.close(); rail.hidden = true; rail.replaceChildren(); tree = null;
  }
  function approvals(sessionId) {
    const path = `/v1/sessions/${encodeURIComponent(sessionId)}/approvals`;
    return request("GET", path, undefined, ({ items }) => {
      const nodes = [];
      for (const item of items) {
        const summary = [item.toolName, item.summary].filter(Boolean).join("\n");
        nodes.push(note(summary));
        for (const decision of ["allow-once", "deny"].filter(d => item.allowedDecisions.includes(d) && (d === "deny" || item.summary?.trim()))) {
          nodes.push(btn(t(decision), () => panel(t("confirmDecision"), [note(summary),
            btn(t(decision), () => request("POST", path, { approvalId: item.id, decision }, saved))])));
        }
      }
      panel(t("reviewRequests"), nodes.length ? nodes : [note(t("noRequests"))]);
    });
  }
  function permissions(sessionId) {
    const path = `/v1/sessions/${encodeURIComponent(sessionId)}/permissions`;
    return request("GET", path, undefined, ({ mode, allowedModes }) => {
      const nodes = [note(t("currentMode", { mode: t(`mode_${mode}`) }))];
      for (const choice of allowedModes) {
        if (choice === mode || !["ask", "inherit", "accept-edits", "auto", "read-only"].includes(choice)) continue;
        nodes.push(btn(t(`mode_${choice}`), () => panel(t("permissions"), [note(t("changeMode", { mode: t(`mode_${choice}`) })),
          btn(t("save"), () => request("POST", path, { mode: choice }, saved))])));
      }
      panel(t("permissions"), nodes);
    });
  }
  return { mount, reset, browse, approvals, permissions };
};
