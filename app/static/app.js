const pans = [
  { key: "quark_url", hasKey: "has_quark", label: "夸克网盘", tone: "quark" },
  { key: "baidu_url", hasKey: "has_baidu", label: "百度网盘", tone: "baidu" },
  { key: "xunlei_url", hasKey: "has_xunlei", label: "迅雷网盘", tone: "xunlei" },
];

const copyLabels = [
  ["渡", "baidu_url", "has_baidu"],
  ["跨", "quark_url", "has_quark"],
  ["汛", "xunlei_url", "has_xunlei"],
];

const todayCopyButtons = [
  { key: "baidu_url", hasKey: "has_baidu", label: "百度", tone: "baidu" },
  { key: "quark_url", hasKey: "has_quark", label: "夸克", tone: "quark" },
  { key: "xunlei_url", hasKey: "has_xunlei", label: "迅雷", tone: "xunlei" },
];

const queryInput = document.querySelector("#query");
const list = document.querySelector("#list");
const count = document.querySelector("#count");
const errorBox = document.querySelector("#error");
const toast = document.querySelector("#toast");
const refreshBtn = document.querySelector("#refresh");
const todayBtn = document.querySelector("#today");
const yesterdayBtn = document.querySelector("#yesterday");
const copyTodayButtons = document.querySelectorAll("#copy-today");
// 兼容旧缓存 HTML（#today-modal）与新版（#updates-modal），避免错配时整页脚本挂掉
const updatesModal =
  document.querySelector("#updates-modal") || document.querySelector("#today-modal");
const updatesTitle =
  document.querySelector("#updates-title") || document.querySelector("#today-title");
const updatesList =
  document.querySelector("#updates-list") || document.querySelector("#today-list");
const copyUpdatesModalBtn =
  document.querySelector("#copy-updates-modal") || document.querySelector("#copy-today-modal");
const copyFallbackModal = document.querySelector("#copy-fallback-modal");
const copyFallbackTitle = document.querySelector("#copy-fallback-title");
const copyFallbackText = document.querySelector("#copy-fallback-text");
const copyFallbackBtn = document.querySelector("#copy-fallback-btn");

let items = [];
/** @type {Map<number, {baidu_url: string, quark_url: string, xunlei_url: string}>} */
const linksCache = new Map();
let filter = "all";
let toastTimer = 0;
let loading = false;
/** @type {"today" | "yesterday"} */
let updatesMode = "today";
/** 打开弹层后短暂忽略关闭，避免手机同一次点击落到遮罩上立刻关掉 */
let ignoreUpdatesCloseUntil = 0;
let backdropPointerTimer = 0;
let ignoreFallbackCloseUntil = 0;
let fallbackBackdropTimer = 0;
let pendingFallbackText = "";

function loose(value) {
  return value.toLowerCase().replace(/[\s《》【】[\]()（）·,，.。!！?？:：\-—_]/g, "");
}

function hasLink(item, hasKey) {
  return Boolean(item[hasKey]);
}

function linkCount(item) {
  return pans.filter((pan) => hasLink(item, pan.hasKey)).length;
}

function cleanCopyName(name) {
  return String(name || "")
    .replace(/#完结/g, "")
    .replace(/#\d+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function progressPills(item) {
  const finished = Boolean(item.finished);
  const latest = item.latest_episode;
  const pills = [];
  if (finished) {
    pills.push({ text: "完结", tone: "done" });
    if (latest != null) pills.push({ text: `${latest} 集`, tone: "episode" });
  } else if (latest != null) {
    pills.push({ text: "更新中", tone: "airing" });
    pills.push({ text: `至 ${latest} 集`, tone: "episode" });
  }
  return pills;
}

function matches(item) {
  if (filter === "complete" && linkCount(item) !== pans.length) return false;
  if (filter === "quark" && !hasLink(item, "has_quark")) return false;
  if (filter === "baidu" && !hasLink(item, "has_baidu")) return false;
  if (filter === "xunlei" && !hasLink(item, "has_xunlei")) return false;
  const needle = loose(queryInput.value.trim());
  if (!needle) return true;
  return loose(item.name).includes(needle) || item.prefix.includes(queryInput.value.trim());
}

function shanghaiDateKey(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

function shanghaiCalendarDayKey(daysAgo = 0) {
  const todayKey = shanghaiDateKey(new Date());
  const [year, month, day] = todayKey.split("-").map(Number);
  if (![year, month, day].every(Number.isFinite)) return "";
  const utc = new Date(Date.UTC(year, month - 1, day));
  utc.setUTCDate(utc.getUTCDate() - daysAgo);
  return utc.toISOString().slice(0, 10);
}

function isEpisodeUpdatedOn(item, dayKey) {
  if (item.previous_episode == null || item.latest_episode == null) return false;
  if (item.previous_episode === item.latest_episode) return false;
  return shanghaiDateKey(item.updated_at) === dayKey;
}

function isCreatedOn(item, dayKey) {
  return shanghaiDateKey(item.created_at) === dayKey;
}

function episodeLabel(value) {
  return value == null ? "—" : `${value}`;
}

function updateRowsForDay(dayKey) {
  return items.filter((item) => isEpisodeUpdatedOn(item, dayKey) || isCreatedOn(item, dayKey)).sort((left, right) => {
    const leftKey = Number.parseInt(left.prefix, 10);
    const rightKey = Number.parseInt(right.prefix, 10);
    if (Number.isFinite(leftKey) && Number.isFinite(rightKey) && leftKey !== rightKey) {
      return leftKey - rightKey;
    }
    return String(left.prefix).localeCompare(String(right.prefix), "zh-CN");
  });
}

function dayKeyForMode(mode) {
  return shanghaiCalendarDayKey(mode === "yesterday" ? 1 : 0);
}

function updateLine(item, dayKey) {
  const name = cleanCopyName(item.name) || "未填写名称";
  const title = `${item.prefix} ｜${name}`;
  if (isEpisodeUpdatedOn(item, dayKey)) {
    return `${title}  ${episodeLabel(item.previous_episode)} →  ${episodeLabel(item.latest_episode)}`;
  }
  const marks = ["新增"];
  if (item.finished) marks.push("完结");
  if (item.latest_episode != null) marks.push(episodeLabel(item.latest_episode));
  return `${title}  ${marks.join("  ")}`;
}

function updateTextForMode(mode) {
  const dayKey = dayKeyForMode(mode);
  return updateRowsForDay(dayKey).map((item) => updateLine(item, dayKey)).join("\n");
}

function emptyLabelForMode(mode) {
  return mode === "yesterday" ? "昨天还没有更新。" : "今天还没有更新。";
}

function titleForMode(mode) {
  return mode === "yesterday" ? "昨日更新" : "今日更新";
}

function showToast(message) {
  toast.hidden = false;
  toast.textContent = message;
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    toast.hidden = true;
  }, 1800);
}

class EmptyLinkError extends Error {
  constructor(message) {
    super(message);
    this.name = "EmptyLinkError";
  }
}

function copyByCommand(text) {
  const mark = document.createElement("textarea");
  mark.value = text;
  mark.setAttribute("readonly", "");
  mark.contentEditable = "true";
  mark.readOnly = true;
  mark.style.position = "fixed";
  mark.style.top = "0";
  mark.style.left = "0";
  mark.style.width = "2em";
  mark.style.height = "2em";
  mark.style.padding = "0";
  mark.style.border = "none";
  mark.style.outline = "none";
  mark.style.boxShadow = "none";
  mark.style.background = "transparent";
  mark.style.opacity = "0";
  mark.style.fontSize = "16px";
  const selection = document.getSelection();
  const saved = selection && selection.rangeCount > 0 ? selection.getRangeAt(0) : null;
  document.body.appendChild(mark);
  try {
    mark.focus({ preventScroll: true });
  } catch {
    mark.focus();
  }
  const range = document.createRange();
  range.selectNodeContents(mark);
  if (selection) {
    selection.removeAllRanges();
    selection.addRange(range);
  }
  mark.select();
  mark.setSelectionRange(0, mark.value.length);
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  }
  mark.remove();
  if (saved && selection) {
    selection.removeAllRanges();
    selection.addRange(saved);
  }
  return ok;
}

function openCopyFallbackModal(title, text) {
  if (!copyFallbackModal || !copyFallbackText) {
    showToast("复制失败");
    return;
  }
  pendingFallbackText = text;
  if (copyFallbackTitle) copyFallbackTitle.textContent = title || "复制链接";
  copyFallbackText.value = text;
  copyFallbackModal.classList.add("is-open");
  copyFallbackModal.hidden = false;
  copyFallbackModal.removeAttribute("hidden");
  copyFallbackModal.setAttribute("aria-hidden", "false");
  ignoreFallbackCloseUntil = Date.now() + 450;
  const backdrop = copyFallbackModal.querySelector(".modal-backdrop");
  if (backdrop) {
    backdrop.style.pointerEvents = "none";
    window.clearTimeout(fallbackBackdropTimer);
    fallbackBackdropTimer = window.setTimeout(() => {
      backdrop.style.pointerEvents = "";
    }, 450);
  }
}

function closeCopyFallbackModal(event) {
  if (!copyFallbackModal) return;
  if (event && Date.now() < ignoreFallbackCloseUntil) {
    event.preventDefault();
    event.stopPropagation();
    return;
  }
  copyFallbackModal.classList.remove("is-open");
  copyFallbackModal.hidden = true;
  copyFallbackModal.setAttribute("aria-hidden", "true");
}

function copyTextNow(text, fallbackTitle = "复制链接", { allowFallbackModal = true } = {}) {
  const commandOk = copyByCommand(text);
  const write = window.isSecureContext ? navigator.clipboard?.writeText?.bind(navigator.clipboard) : null;
  if (!write) {
    if (commandOk) {
      showToast("已复制");
      return Promise.resolve(true);
    }
    if (allowFallbackModal) openCopyFallbackModal(fallbackTitle, text);
    else showToast("请长按上方文本框手动复制");
    return Promise.resolve(false);
  }
  return write(text).then(
    () => {
      showToast("已复制");
      return true;
    },
    () => {
      if (commandOk) {
        showToast("已复制");
        return true;
      }
      if (allowFallbackModal) openCopyFallbackModal(fallbackTitle, text);
      else showToast("请长按上方文本框手动复制");
      return false;
    },
  );
}

async function fetchItemLinks(itemId) {
  const response = await fetch(`/api/items/${itemId}/links`);
  if (response.status === 429) throw new Error("请求太频繁，请稍后再试");
  if (response.status === 404) throw new Error("没有找到这部资源");
  if (!response.ok) throw new Error("暂时无法读取链接");
  const data = await response.json();
  linksCache.set(itemId, data);
  return data;
}

function formatCopyUrl(panKey, rawUrl) {
  const url = String(rawUrl || "").trim();
  if (panKey === "xunlei_url" && url.endsWith("#")) {
    return url.slice(0, -1).trimEnd();
  }
  return url;
}

function extractPanText(links, panKey) {
  const url = formatCopyUrl(panKey, links[panKey]);
  if (!url) throw new EmptyLinkError("暂无该网盘链接");
  return url;
}

function extractAllText(links) {
  const lines = copyLabels
    .map(([label, key]) => {
      const url = formatCopyUrl(key, links[key]);
      return url ? `${label}：${url}` : "";
    })
    .filter(Boolean);
  if (lines.length === 0) throw new EmptyLinkError("暂无可用链接");
  return lines.join("\n");
}

function copyItemWithResolver(item, button, fallbackTitle, extractText) {
  if (!item?.id || button.disabled) return;

  // 第 2 层：已缓存则直接在同步点击栈内复制，避免经过 await 丢失手机端用户手势
  const cached = linksCache.get(item.id);
  if (cached) {
    try {
      const text = extractText(cached);
      void copyTextNow(text, fallbackTitle);
    } catch (caught) {
      showToast(caught instanceof Error ? caught.message : "复制失败");
    }
    return;
  }

  const previous = button.textContent;
  button.disabled = true;
  button.textContent = "复制中";

  const textPromise = fetchItemLinks(item.id).then((links) => extractText(links));
  // 第 1 层：iOS Safari / 现代移动端浏览器支持在同步手势内向 ClipboardItem 传入 Promise<Blob>
  let clipboardWritePromise = null;
  if (
    window.isSecureContext &&
    typeof navigator.clipboard?.write === "function" &&
    typeof window.ClipboardItem === "function"
  ) {
    try {
      const blobPromise = textPromise.then((text) => new Blob([text], { type: "text/plain" }));
      clipboardWritePromise = navigator.clipboard.write([
        new window.ClipboardItem({ "text/plain": blobPromise }),
      ]);
      // 防止 textPromise 失败时产生未捕获的 Promise rejection
      clipboardWritePromise.catch(() => {});
    } catch {
      clipboardWritePromise = null;
    }
  }

  (async () => {
    try {
      const text = await textPromise;
      if (clipboardWritePromise) {
        try {
          await clipboardWritePromise;
          showToast("已复制");
          return;
        } catch {
          // 降级到 writeText / execCommand，若都被拦截则弹第 3 层一键复制兜底弹窗
        }
      }
      await copyTextNow(text, fallbackTitle);
    } catch (caught) {
      showToast(caught instanceof Error ? caught.message : "复制失败");
    } finally {
      button.textContent = previous;
      button.disabled = false;
    }
  })();
}

function copyItemPan(item, panKey, button) {
  const name = cleanCopyName(item?.name) || "复制链接";
  const pan = pans.find((row) => row.key === panKey);
  const title = pan ? `${name} · ${pan.label}` : name;
  copyItemWithResolver(item, button, title, (links) => extractPanText(links, panKey));
}

function copyItemAll(item, button) {
  const name = cleanCopyName(item?.name) || "复制全部链接";
  copyItemWithResolver(item, button, `${name} · 全部链接`, extractAllText);
}

function render() {
  const visible = items.filter(matches);
  count.textContent = loading ? "正在读取" : `共 ${visible.length} 部资源`;
  list.replaceChildren();
  if (loading) return;
  if (visible.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty";
    empty.textContent = items.length === 0 ? "还没有资源" : "没有符合条件的资源。";
    list.append(empty);
    return;
  }
  for (const item of visible) {
    const card = document.createElement("article");
    card.className = "card";

    const head = document.createElement("div");
    head.className = "card-head";
    const badge = document.createElement("span");
    badge.className = "prefix";
    badge.textContent = item.prefix;
    const meta = document.createElement("div");
    meta.className = "card-meta";
    const title = document.createElement("h2");
    title.textContent = item.name.trim() || "未填写名称";
    meta.append(title);
    const pills = progressPills(item);
    if (pills.length) {
      const row = document.createElement("div");
      row.className = "progress";
      for (const pill of pills) {
        const mark = document.createElement("span");
        mark.className = `pill pill-${pill.tone}`;
        mark.textContent = pill.text;
        row.append(mark);
      }
      meta.append(row);
    }
    const copyAll = document.createElement("button");
    copyAll.type = "button";
    copyAll.className = "copy-all";
    copyAll.textContent = "复制全部";
    copyAll.disabled = linkCount(item) === 0;
    copyAll.addEventListener("click", () => void copyItemAll(item, copyAll));
    head.append(badge, meta, copyAll);

    const row = document.createElement("div");
    row.className = "pans";
    for (const pan of pans) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = pan.label;
      if (hasLink(item, pan.hasKey)) {
        button.className = pan.tone;
        button.addEventListener("click", () => void copyItemPan(item, pan.key, button));
      } else {
        button.disabled = true;
      }
      row.append(button);
    }

    const hint = document.createElement("p");
    hint.className = "hint";
    hint.textContent = "点网盘名即复制";
    card.append(head, row, hint);
    list.append(card);
  }
}

function renderUpdatesModal() {
  if (!updatesList) return;
  const dayKey = dayKeyForMode(updatesMode);
  const rows = updateRowsForDay(dayKey);
  if (updatesTitle) updatesTitle.textContent = titleForMode(updatesMode);
  updatesList.replaceChildren();
  if (rows.length === 0) {
    const empty = document.createElement("div");
    empty.className = "today-empty";
    empty.textContent = emptyLabelForMode(updatesMode);
    updatesList.append(empty);
    return;
  }
  for (const item of rows) {
    const row = document.createElement("div");
    row.className = "today-row";

    const main = document.createElement("div");
    main.className = "today-main";

    const prefix = document.createElement("span");
    prefix.className = "today-prefix";
    prefix.textContent = item.prefix;

    const title = document.createElement("div");
    title.className = "today-title";
    title.textContent = cleanCopyName(item.name) || "未填写名称";

    const change = document.createElement("div");
    change.className = "today-change";
    if (isEpisodeUpdatedOn(item, dayKey)) {
      const prev = document.createElement("span");
      prev.className = "today-ep today-ep-old";
      prev.textContent = episodeLabel(item.previous_episode);
      const arrow = document.createElement("span");
      arrow.className = "today-arrow";
      arrow.textContent = "→";
      const next = document.createElement("span");
      next.className = "today-ep today-ep-new";
      next.textContent = episodeLabel(item.latest_episode);
      change.append(prev, arrow, next);
    } else {
      const mark = document.createElement("span");
      mark.className = "today-new";
      mark.textContent = "新增";
      change.append(mark);
      if (item.finished) {
        const done = document.createElement("span");
        done.className = "today-new today-new-done";
        done.textContent = "完结";
        change.append(done);
      }
      if (item.latest_episode != null) {
        const next = document.createElement("span");
        next.className = "today-ep today-ep-new";
        next.textContent = episodeLabel(item.latest_episode);
        change.append(next);
      }
    }

    main.append(prefix, title, change);

    const actions = document.createElement("div");
    actions.className = "today-actions";
    for (const pan of todayCopyButtons) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = pan.label;
      if (hasLink(item, pan.hasKey)) {
        button.className = pan.tone;
        button.addEventListener("click", () => void copyItemPan(item, pan.key, button));
      } else {
        button.disabled = true;
      }
      actions.append(button);
    }
    const copyAll = document.createElement("button");
    copyAll.type = "button";
    copyAll.className = "all";
    copyAll.textContent = "全部复制";
    copyAll.disabled = linkCount(item) === 0;
    copyAll.addEventListener("click", () => void copyItemAll(item, copyAll));
    actions.append(copyAll);

    row.append(main, actions);
    updatesList.append(row);
  }
}

function openUpdatesModal(mode) {
  if (!updatesModal) return;
  updatesMode = mode;
  renderUpdatesModal();
  updatesModal.classList.add("is-open");
  updatesModal.hidden = false;
  updatesModal.removeAttribute("hidden");
  updatesModal.setAttribute("aria-hidden", "false");
  // 手机上 touch 会在弹层出现后把同一次 click 打到 backdrop，导致「闪一下就关」
  ignoreUpdatesCloseUntil = Date.now() + 500;
  const backdrop = updatesModal.querySelector(".modal-backdrop");
  if (backdrop) {
    backdrop.style.pointerEvents = "none";
    window.clearTimeout(backdropPointerTimer);
    backdropPointerTimer = window.setTimeout(() => {
      backdrop.style.pointerEvents = "";
    }, 500);
  }
}

function closeUpdatesModal(event) {
  if (!updatesModal) return;
  if (Date.now() < ignoreUpdatesCloseUntil) {
    if (event) {
      event.preventDefault();
      event.stopPropagation();
    }
    return;
  }
  updatesModal.classList.remove("is-open");
  updatesModal.hidden = true;
  updatesModal.setAttribute("aria-hidden", "true");
}

function copyUpdates(mode) {
  const text = updateTextForMode(mode);
  if (!text) {
    showToast(mode === "yesterday" ? "昨天还没有更新" : "今天还没有更新");
    return;
  }
  void copyTextNow(text, titleForMode(mode));
}

function setCopyButtonsDisabled(disabled) {
  copyTodayButtons.forEach((button) => {
    button.disabled = disabled;
  });
  if (copyUpdatesModalBtn) copyUpdatesModalBtn.disabled = disabled;
}

async function loadItems() {
  loading = true;
  refreshBtn.disabled = true;
  refreshBtn.textContent = "正在刷新";
  setCopyButtonsDisabled(true);
  errorBox.hidden = true;
  render();
  try {
    const response = await fetch("/api/items");
    if (!response.ok) throw new Error("暂时无法读取资源");
    items = await response.json();
    linksCache.clear();
    errorBox.hidden = true;
  } catch (caught) {
    items = [];
    errorBox.hidden = false;
    errorBox.textContent = caught instanceof Error ? caught.message : "暂时无法读取资源";
  } finally {
    loading = false;
    refreshBtn.disabled = false;
    refreshBtn.textContent = "刷新";
    setCopyButtonsDisabled(false);
    render();
    if (updatesModal && !updatesModal.hidden) renderUpdatesModal();
  }
}

document.querySelectorAll(".filters button").forEach((button) => {
  button.addEventListener("click", () => {
    filter = button.dataset.filter;
    document.querySelectorAll(".filters button").forEach((item) => {
      item.classList.toggle("is-on", item === button);
    });
    render();
  });
});

queryInput?.addEventListener("input", render);
refreshBtn?.addEventListener("click", () => void loadItems());
todayBtn?.addEventListener("click", (event) => {
  event.preventDefault();
  event.stopPropagation();
  openUpdatesModal("today");
});
yesterdayBtn?.addEventListener("click", (event) => {
  event.preventDefault();
  event.stopPropagation();
  openUpdatesModal("yesterday");
});
copyTodayButtons.forEach((button) => {
  button.addEventListener("click", () => void copyUpdates("today"));
});
copyUpdatesModalBtn?.addEventListener("click", () => void copyUpdates(updatesMode));
updatesModal
  ?.querySelectorAll("[data-close='updates'], [data-close='today']")
  .forEach((node) => {
    node.addEventListener("click", (event) => {
      if (node.classList.contains("modal-backdrop") && event.target !== node) return;
      closeUpdatesModal(event);
    });
  });
copyFallbackBtn?.addEventListener("click", () => {
  if (!pendingFallbackText) return;
  void copyTextNow(pendingFallbackText, "复制链接", { allowFallbackModal: false }).then((ok) => {
    if (ok) closeCopyFallbackModal();
  });
});
copyFallbackText?.addEventListener("click", () => {
  copyFallbackText.select();
  copyFallbackText.setSelectionRange(0, copyFallbackText.value.length);
});
copyFallbackModal?.querySelectorAll("[data-close='copy-fallback']").forEach((node) => {
  node.addEventListener("click", (event) => {
    if (node.classList.contains("modal-backdrop") && event.target !== node) return;
    closeCopyFallbackModal(event);
  });
});
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  if (copyFallbackModal && !copyFallbackModal.hidden) {
    closeCopyFallbackModal();
    return;
  }
  if (updatesModal && !updatesModal.hidden) closeUpdatesModal();
});

void loadItems();
