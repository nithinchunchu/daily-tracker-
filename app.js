(() => {
  "use strict";

  const DEFAULT_DATA = window.WORKBOOK_DATA;
  const STORAGE_KEY = "soc_daily_tracker_state_v1";

  const DEFAULT_STATE = {
    version: 1,
    activeDay: 1,
    startDate: "",
    theme: "light",
    doneDays: {},          // { "1": true }
    dayNotes: {},          // { "1": "notes..." }
    timetableChecks: {},   // { "1": { "1": true } } keyed by plan day
    customHabits: [],      // [{ id, time, activity, duration }]
    jobApps: {},           // { "1": 2 }
    boughtItems: {},       // { "1": true }
    customShopping: [],    // [{ id, trip, item, qty, useOn, bought }]
    customWorkbook: null,  // { fileName, uploadedAt, updatedSheets, data }
    archivedPlans: [],     // [{ id, fileName, archivedAt, doneDays, dayNotes, jobApps, data }]
    reminders: {
      enabled: true,
      leadMinutes: 5,
      sound: true,
      mutedSlots: {}
    },
    lastUpdated: ""
  };

  let state = loadState();
  let DATA = (state.customWorkbook && state.customWorkbook.data) ? state.customWorkbook.data : DEFAULT_DATA;
  let currentTab = "today";
  let kitchenSubTab = "shopping";
  let planFilter = "all";
  let planSearch = "";
  let toolFilter = "all";
  let toolSearch = "";
  let expandedNoteDays = {};
  let viewingArchiveId = null;
  let routineSlideOpen = true;
  let scrollRedirectCooldown = 0;
  let isSliding = false;
  let lastScrollY = 0;
  let touchStartY = null;
  let toastTimer = null;
  let cloudAuthBusy = false;
  let cloudAuthMsg = "";
  let showSqlSetup = false;

  function syncActiveData() {
    DATA = (state.customWorkbook && state.customWorkbook.data) ? state.customWorkbook.data : DEFAULT_DATA;
    const maxDay = Math.max(1, (DATA.plan && DATA.plan.length) || 1);
    if (state.activeDay > maxDay) state.activeDay = maxDay;
    if (state.activeDay < 1) state.activeDay = 1;
  }

  const cloudSync = window.createCloudSync({
    getState: () => state,
    onRemoteState: (remoteState) => {
      state = {
        ...structuredClone(DEFAULT_STATE),
        ...remoteState,
        archivedPlans: Array.isArray(remoteState.archivedPlans) ? remoteState.archivedPlans : [],
        reminders: { ...DEFAULT_STATE.reminders, ...(remoteState.reminders || {}) },
      };
      syncActiveData();
      try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch {}
      applyTheme(state.theme || "light");
      updateSavedLabel();
      render();
    },
    onStatusChange: (info) => {
      updateCloudStatusUI(info);
      if (currentTab === "sync") {
        const badge = document.getElementById("cloudLiveBadge");
        if (badge) {
          badge.textContent = info.statusDetail;
          badge.className = `badge ${cloudBadgeClass(info.status)}`;
        }
      }
    },
    onToast: (msg) => showToast(msg),
  });

  const reminders = window.createReminders({
    getSettings: () => state.reminders || DEFAULT_STATE.reminders,
    getSlots: () => allTimetableSlots(),
    onToast: (msg) => showToast(msg),
  });

  function cloudBadgeClass(status) {
    if (status === "live" || status === "synced") return "badge-free";
    if (status === "syncing" || status === "connecting") return "badge-tier";
    if (status === "offline" || status === "error") return "badge-trial";
    return "badge-neutral";
  }

  function updateCloudStatusUI(info) {
    const dotD = document.getElementById("cloudDotDesktop");
    const dotM = document.getElementById("cloudDotMobile");
    const txt = document.getElementById("cloudStatusText");
    if (dotD) {
      dotD.className = `status-dot ${info.status}`;
      dotD.title = info.statusDetail;
    }
    if (dotM) {
      dotM.className = `status-dot ${info.status}`;
      dotM.title = info.statusDetail;
    }
    if (txt) txt.textContent = info.statusDetail;
  }

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return structuredClone(DEFAULT_STATE);
      const parsed = JSON.parse(raw);
      return {
        ...structuredClone(DEFAULT_STATE),
        ...parsed,
        reminders: { ...DEFAULT_STATE.reminders, ...(parsed.reminders || {}) },
      };
    } catch {
      return structuredClone(DEFAULT_STATE);
    }
  }

  function saveState(quiet = false, skipCloud = false) {
    state.lastUpdated = new Date().toISOString();
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      showToast("Storage full — export a backup!");
    }
    updateBadges();
    updateSavedLabel();
    if (!skipCloud) cloudSync.schedulePush();
    if (!quiet) {
      // subtle saved feedback handled by caller when needed
    }
  }

  function esc(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function showToast(msg) {
    const el = document.getElementById("toast");
    el.textContent = msg;
    el.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove("show"), 2300);
  }

  function getToolByName(name) {
    return DATA.tools.find((t) => t.tool.toLowerCase() === name.toLowerCase()) || null;
  }

  function pricingClass(tier) {
    if (tier === "Free") return "badge-free";
    if (tier.startsWith("Free (Paid")) return "badge-opt";
    if (tier.startsWith("Free tier") || tier.startsWith("Free trial")) return "badge-tier";
    return "badge-trial";
  }

  function pricingCategory(tier) {
    if (tier === "Free") return "free";
    if (tier.startsWith("Free (Paid")) return "opt";
    if (tier.startsWith("Free tier") || tier.startsWith("Free trial")) return "tier";
    return "trial";
  }

  function getActiveCookingDay(dayNum) {
    return ((dayNum - 1) % 7) + 1;
  }

  function computeDayFromStartDate(startDateStr) {
    if (!startDateStr) return null;
    const parts = startDateStr.split("-").map(Number);
    if (parts.length !== 3) return null;
    const start = new Date(parts[0], parts[1] - 1, parts[2]);
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const diff = Math.floor((today - start) / 86400000) + 1;
    return Math.min(Math.max(1, DATA.plan.length), Math.max(1, diff));
  }

  function allTimetableSlots() {
    return [...DATA.timetable, ...state.customHabits];
  }

  function allShoppingItems() {
    return [...DATA.shopping, ...state.customShopping];
  }

  function getCurrentSlotId() {
    // Parse slots like "6:00–6:30 AM", "10:30 AM–12:15 PM", "10:00 PM–6:00 AM"
    const now = new Date();
    const mins = now.getHours() * 60 + now.getMinutes();
    function toMins(t, fallbackPeriod) {
      const m = t.trim().match(/^(\d{1,2}):(\d{2})(?:\s*(AM|PM))?$/i);
      if (!m) return null;
      let h = Number(m[1]);
      const mm = Number(m[2]);
      const p = (m[3] || fallbackPeriod || "AM").toUpperCase();
      if (p === "PM" && h < 12) h += 12;
      if (p === "AM" && h === 12) h = 0;
      return h * 60 + mm;
    }
    for (const slot of DATA.timetable) {
      const pieces = slot.time.split(/[–-]/);
      if (pieces.length !== 2) continue;
      const endMatch = pieces[1].match(/(AM|PM)/i);
      const endPeriod = endMatch ? endMatch[1].toUpperCase() : "AM";
      const startMatch = pieces[0].match(/(AM|PM)/i);
      const startPeriod = startMatch ? startMatch[1].toUpperCase() : endPeriod;
      const s = toMins(pieces[0], startPeriod);
      const e = toMins(pieces[1], endPeriod);
      if (s === null || e === null) continue;
      if (e > s) {
        if (mins >= s && mins < e) return slot.id;
      } else {
        if (mins >= s || mins < e) return slot.id;
      }
    }
    return null;
  }

  function countDoneDays() {
    return DATA.plan.filter((d) => state.doneDays[String(d.day)]).length;
  }

  function countTimetableChecks(dayNum) {
    const map = state.timetableChecks[String(dayNum)] || {};
    return allTimetableSlots().filter((s) => map[String(s.id)]).length;
  }

  function countBoughtItems() {
    const base = DATA.shopping.filter((i) => state.boughtItems[String(i.id)]).length;
    const custom = state.customShopping.filter((i) => i.bought).length;
    return base + custom;
  }

  function updateBadges() {
    const done = countDoneDays();
    const ttTotal = allTimetableSlots().length;
    const ttDone = countTimetableChecks(state.activeDay);
    const shopTotal = allShoppingItems().length;
    const shopDone = countBoughtItems();

    const bp = document.getElementById("badgePlan");
    const bt = document.getElementById("badgeTime");
    const bs = document.getElementById("badgeShop");
    if (bp) bp.textContent = `${done}/${DATA.plan.length}`;
    if (bt) bt.textContent = `${ttDone}/${ttTotal}`;
    if (bs) bs.textContent = `${shopDone}/${shopTotal}`;
  }

  function updateSavedLabel() {
    const el = document.getElementById("lastSavedLabel");
    if (!el) return;
    if (!state.lastUpdated) {
      el.textContent = "Saved locally on this device";
      return;
    }
    const dt = new Date(state.lastUpdated);
    const hh = String(dt.getHours()).padStart(2, "0");
    const mm = String(dt.getMinutes()).padStart(2, "0");
    el.textContent = `Saved locally at ${hh}:${mm}`;
  }

  function applyTheme(theme) {
    state.theme = theme;
    if (theme === "dark") {
      document.documentElement.setAttribute("data-theme", "dark");
    } else {
      document.documentElement.removeAttribute("data-theme");
    }
    const dBtn = document.getElementById("themeToggleDesktop");
    const mBtn = document.getElementById("themeToggleMobile");
    if (dBtn) dBtn.textContent = theme === "dark" ? "☀️ Light mode" : "🌙 Dark mode";
    if (mBtn) mBtn.textContent = theme === "dark" ? "☀️" : "🌙";
  }

  // Also reset slide lock cleanly when switching via tab button
  function setTab(tab) {
    currentTab = tab;
    isSliding = false;
    touchStartY = null;
    scrollRedirectCooldown = Date.now() + 460;
    lastScrollY = 0;
    document.querySelectorAll("[data-tab]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.tab === tab);
    });
    render();
    window.scrollTo(0, 0);
    requestAnimationFrame(() => window.scrollTo(0, 0));
  }

  function renderDaySwitcher() {
    const opts = DATA.plan.map(
      (d) => `<option value="${d.day}" ${d.day === state.activeDay ? "selected" : ""}>Day ${d.day} · ${esc(d.tool)}</option>`
    ).join("");
    return `
      <div class="day-switcher">
        <button type="button" id="prevDayBtn" aria-label="Previous day">‹</button>
        <select id="activeDaySelect" aria-label="Select active day">${opts}</select>
        <button type="button" id="nextDayBtn" aria-label="Next day">›</button>
      </div>
    `;
  }

  function renderTodayView() {
    const dayObj = DATA.plan[state.activeDay - 1];
    const toolObj = getToolByName(dayObj.tool);
    const isDone = !!state.doneDays[String(dayObj.day)];
    const doneTotal = countDoneDays();
    const ttSlots = allTimetableSlots();
    const ttDone = countTimetableChecks(dayObj.day);
    const shopTotal = allShoppingItems().length;
    const shopDone = countBoughtItems();
    const cookDayNum = getActiveCookingDay(dayObj.day);
    const meal = DATA.cooking.find((c) => c.day === cookDayNum);
    const apps = Number(state.jobApps[String(dayObj.day)] || 0);
    const nowSlotId = getCurrentSlotId();
    const ttMap = state.timetableChecks[String(dayObj.day)] || {};

    return `
      <section class="today-hero">
        <div>
          <div class="today-hero-meta">
            <span>Day ${dayObj.day} of ${DATA.plan.length}</span>
            ${toolObj ? `<span class="hero-pill">${esc(toolObj.pricingTier)}</span>` : ""}
            ${isDone ? '<span class="hero-pill">✓ Completed</span>' : ""}
          </div>
          <h1>${esc(dayObj.tool)}</h1>
          <p class="today-hero-sub">${state.startDate ? `Start date: ${esc(state.startDate)} · ` : ""}${doneTotal}/${DATA.plan.length} days done · ${ttDone}/${ttSlots.length} routine blocks today</p>
        </div>
        ${renderDaySwitcher()}
      </section>

      <section class="kpi-grid">
        <div class="kpi-card">
          <div class="kpi-label">Plan Progress</div>
          <div class="kpi-value">${doneTotal} / ${DATA.plan.length}</div>
          <div class="progress-track"><div class="progress-fill" style="width:${DATA.plan.length ? Math.round((doneTotal / DATA.plan.length) * 100) : 0}%"></div></div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Today's Routine</div>
          <div class="kpi-value">${ttDone} / ${ttSlots.length}</div>
          <div class="progress-track"><div class="progress-fill accent" style="width:${ttSlots.length ? Math.round((ttDone / ttSlots.length) * 100) : 0}%"></div></div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Shopping Bought</div>
          <div class="kpi-value">${shopDone} / ${shopTotal}</div>
          <div class="kpi-meta">${meal && meal.shopping ? `🛒 ${esc(meal.shopping)} today!` : "No shopping trip today"}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Tool Cost Status</div>
          <div class="kpi-value" style="font-size:1.05rem;margin-top:8px;">
            ${toolObj ? `<span class="badge ${pricingClass(toolObj.pricingTier)}">${esc(toolObj.pricingTier)}</span>` : ""}
          </div>
          <div class="kpi-meta">${toolObj ? esc(toolObj.planDays) : ""} · No paid license required</div>
        </div>
      </section>

      <section class="card" id="todayFocusCard" style="scroll-margin-top:16px;">
        <div class="card-title-row">
          <h2 class="card-title">Today's Study Focus</h2>
          <button type="button" id="toggleTodayDoneBtn" class="btn ${isDone ? "btn-done" : "btn-primary"}">
            ${isDone ? "✓ Day Done" : "Mark Day Done"}
          </button>
        </div>
        <div class="focus-rows">
          <div class="focus-item">
            <div class="focus-item-label">Hands-on lab</div>
            <div class="focus-item-value">${esc(dayObj.lab)}</div>
          </div>
          <div class="focus-item">
            <div class="focus-item-label">Python / SQL / Git / Speaking</div>
            <div class="focus-item-value">${esc(dayObj.task)}</div>
          </div>
        </div>
        <div class="btn-row">
          <a class="btn btn-sm" href="${esc(dayObj.toolSource)}" target="_blank" rel="noopener noreferrer">📖 Tool Docs</a>
          <a class="btn btn-sm" href="${esc(dayObj.youtubeUrl)}" target="_blank" rel="noopener noreferrer">▶️ ${esc(dayObj.youtubeLabel)}</a>
          ${dayObj.taskResourceUrl ? `<a class="btn btn-sm" href="${esc(dayObj.taskResourceUrl)}" target="_blank" rel="noopener noreferrer">💻 Task Resource</a>` : ""}
        </div>
        <label class="notes-label" for="todayNotesInput">Notes for Day ${dayObj.day}</label>
        <textarea id="todayNotesInput" class="notes-input" placeholder="Commands learned, errors fixed, interview points...">${esc(state.dayNotes[String(dayObj.day)] || "")}</textarea>
      </section>

      <section class="card" id="todayJobCard" style="padding:14px 16px;">
        <div class="counter-box" style="margin-top:0;">
          <div>
            <div style="font-weight:700;font-size:0.9rem;">Job Applications Today</div>
            <div style="font-size:0.75rem;color:var(--text-muted);">Goal: 2–3 a day (6:45–7:30 PM)</div>
          </div>
          <div class="counter-controls">
            <button type="button" id="jobMinusBtn" aria-label="Decrease job applications">−</button>
            <span class="counter-val" id="jobAppCount">${apps}</span>
            <button type="button" id="jobPlusBtn" aria-label="Increase job applications">+</button>
          </div>
        </div>
      </section>
    `;
  }

  function renderPlanView() {
    const doneTotal = countDoneDays();
    const q = planSearch.trim().toLowerCase();
    const filtered = DATA.plan.filter((d) => {
      const done = !!state.doneDays[String(d.day)];
      if (planFilter === "done" && !done) return false;
      if (planFilter === "todo" && done) return false;
      if (q) {
        const hay = `day ${d.day} ${d.tool} ${d.lab} ${d.task}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    return `
      <div class="view-header">
        <div>
          <h1>${DATA.plan.length}-Day Plan</h1>
          <p class="view-subtitle">${doneTotal} of ${DATA.plan.length} days completed (${DATA.plan.length ? Math.round((doneTotal / DATA.plan.length) * 100) : 0}%)</p>
        </div>
      </div>

      <div class="card" style="padding:13px 16px;">
        <div class="progress-track" style="margin-top:0;height:10px;"><div class="progress-fill" style="width:${DATA.plan.length ? Math.round((doneTotal / DATA.plan.length) * 100) : 0}%"></div></div>
      </div>

      <div class="toolbar">
        <input type="search" id="planSearchInput" class="search-input" placeholder="Search tool, lab, Python, SQL, Git..." value="${esc(planSearch)}" />
        <div class="pill-group">
          <button type="button" class="pill ${planFilter === "all" ? "active" : ""}" data-plan-filter="all">All (${DATA.plan.length})</button>
          <button type="button" class="pill ${planFilter === "todo" ? "active" : ""}" data-plan-filter="todo">Remaining (${DATA.plan.length - doneTotal})</button>
          <button type="button" class="pill ${planFilter === "done" ? "active" : ""}" data-plan-filter="done">Done (${doneTotal})</button>
        </div>
      </div>

      <div class="plan-list">
        ${filtered.length ? filtered.map((d) => {
          const done = !!state.doneDays[String(d.day)];
          const noteVal = state.dayNotes[String(d.day)] || "";
          const showNote = !!expandedNoteDays[d.day];
          return `
            <article class="plan-card ${done ? "done" : ""}">
              <div class="plan-card-top">
                <input type="checkbox" data-plan-done="${d.day}" ${done ? "checked" : ""} aria-label="Mark Day ${d.day} done" />
                <div class="plan-card-main">
                  <div class="plan-card-header">
                    <span class="day-chip">Day ${d.day}</span>
                    <span class="plan-tool">${esc(d.tool)}</span>
                    ${done ? '<span class="badge badge-free">Done</span>' : ""}
                    ${noteVal ? '<span class="badge badge-neutral">Has notes</span>' : ""}
                  </div>
                  <div class="plan-details">
                    <div class="plan-detail-box">
                      <div class="plan-detail-label">Hands-on lab</div>
                      <div>${esc(d.lab)}</div>
                    </div>
                    <div class="plan-detail-box">
                      <div class="plan-detail-label">Python / SQL / Git / Speak</div>
                      <div>${esc(d.task)}</div>
                    </div>
                  </div>
                  <div class="btn-row" style="margin-top:9px;">
                    <a class="btn btn-sm" href="${esc(d.toolSource)}" target="_blank" rel="noopener noreferrer">📖 Docs</a>
                    <a class="btn btn-sm" href="${esc(d.youtubeUrl)}" target="_blank" rel="noopener noreferrer">▶️ YouTube</a>
                    ${d.taskResourceUrl ? `<a class="btn btn-sm" href="${esc(d.taskResourceUrl)}" target="_blank" rel="noopener noreferrer">💻 Resource</a>` : ""}
                    <button type="button" class="btn btn-sm" data-toggle-note="${d.day}">${showNote ? "Hide notes" : "Notes"}</button>
                    <button type="button" class="btn btn-sm" data-set-active-day="${d.day}">Open in Today</button>
                  </div>
                  ${showNote ? `
                    <textarea class="notes-input" style="margin-top:8px;" data-plan-note="${d.day}" placeholder="Write notes for Day ${d.day}...">${esc(noteVal)}</textarea>
                  ` : ""}
                </div>
              </div>
            </article>
          `;
        }).join("") : '<div class="card"><p style="margin:0;color:var(--text-muted);">No matching days found.</p></div>'}
      </div>
    `;
  }

  function renderTimetableView() {
    const dayNum = state.activeDay;
    const slots = allTimetableSlots();
    const ttMap = state.timetableChecks[String(dayNum)] || {};
    const done = countTimetableChecks(dayNum);
    const nowSlotId = getCurrentSlotId();

    return `
      <div class="view-header">
        <div>
          <h1>Daily Timetable &amp; Routine</h1>
          <p class="view-subtitle">${esc(DATA.timetableMeta.total)} · ${esc(DATA.timetableMeta.note)}</p>
        </div>
        ${renderDaySwitcher()}
      </div>

      <section class="card">
        <div class="card-title-row">
          <div>
            <h2 class="card-title">Day ${dayNum} Progress: ${done} / ${slots.length}</h2>
            <p class="view-subtitle" style="margin:2px 0 0;">Current time block is highlighted automatically</p>
          </div>
          <button type="button" id="resetTimetableBtn" class="btn btn-sm">Reset Day ${dayNum} checks</button>
        </div>
        <div class="progress-track" style="margin-bottom:14px;"><div class="progress-fill accent" style="width:${slots.length ? Math.round((done / slots.length) * 100) : 0}%"></div></div>
        <div class="check-list">
          ${slots.map((s) => {
            const checked = !!ttMap[String(s.id)];
            const isNow = s.id === nowSlotId;
            const isCustom = String(s.id).startsWith("c_");
            return `
              <div class="check-row ${checked ? "checked" : ""} ${isNow ? "now-active" : ""}">
                <input type="checkbox" data-tt-id="${esc(s.id)}" ${checked ? "checked" : ""} aria-label="Toggle ${esc(s.activity)}" />
                <div class="check-body" data-tt-toggle="${esc(s.id)}">
                  <div class="check-title">${esc(s.activity)} ${isNow ? '<span class="badge badge-opt" style="margin-left:6px;">NOW</span>' : ""}</div>
                  <div class="check-sub">${esc(s.time)}</div>
                </div>
                <div class="check-right" style="display:flex;align-items:center;gap:6px;">
                  <span>${esc(s.duration)}</span>
                  <button type="button" class="btn btn-sm" data-mute-slot="${esc(s.id)}" title="${state.reminders?.mutedSlots?.[String(s.id)] ? "Unmute reminder" : "Mute reminder"}" style="padding:2px 7px;min-height:26px;">${state.reminders?.mutedSlots?.[String(s.id)] ? "🔕" : "🔔"}</button>
                  ${isCustom ? `<button type="button" class="btn btn-sm btn-danger" data-del-habit="${esc(s.id)}" title="Remove">×</button>` : ""}
                </div>
              </div>
            `;
          }).join("")}
        </div>
      </section>

      <section class="card">
        <h2 class="card-title">Add custom daily activity</h2>
        <p class="view-subtitle">Appears on every day alongside your Excel timetable.</p>
        <form id="addHabitForm" class="add-form">
          <input type="text" id="habitTime" placeholder="Time (e.g. 7:30–8:00 AM)" required style="max-width:190px;" />
          <input type="text" id="habitActivity" placeholder="Activity (e.g. Drink water / LinkedIn post)" required />
          <input type="text" id="habitDuration" placeholder="Duration (e.g. 15 min)" style="max-width:140px;" />
          <button type="submit" class="btn btn-primary">Add</button>
        </form>
      </section>

      ${(() => {
        const cookDayNum = getActiveCookingDay(dayNum);
        const meal = DATA.cooking.find((c) => c.day === cookDayNum);
        if (!meal) return "";
        return `
          <section class="card meals-accent" id="routineCookingCard">
            <div class="card-title-row">
              <h2 class="card-title">Today's Cooking Plan (Cycle Day ${cookDayNum})</h2>
              <button type="button" class="btn btn-sm" data-goto-kitchen="cooking">Full week</button>
            </div>
            <div class="focus-rows">
              <div class="focus-item">
                <div class="focus-item-label">Breakfast (cook &amp; eat)</div>
                <div class="focus-item-value">${esc(meal.breakfast)}</div>
              </div>
              <div class="focus-item">
                <div class="focus-item-label">Lunch curry / dal (boil again first)</div>
                <div class="focus-item-value">${esc(meal.lunch)}</div>
              </div>
              <div class="focus-item">
                <div class="focus-item-label">Dinner (cook fresh)</div>
                <div class="focus-item-value">${esc(meal.dinner)}</div>
              </div>
            </div>
          </section>
        `;
      })()}
    `;
  }

  function renderToolsView() {
    const q = toolSearch.trim().toLowerCase();
    const filtered = DATA.tools.filter((t) => {
      const cat = pricingCategory(t.pricingTier);
      if (toolFilter !== "all" && cat !== toolFilter) return false;
      if (q) {
        const hay = `${t.tool} ${t.planDays} ${t.pricingTier} ${t.notes}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    return `
      <div class="view-header">
        <div>
          <h1>Tools &amp; Resources</h1>
          <p class="view-subtitle">All 15 tools with official docs, YouTube tutorials, and Free / Paid status</p>
        </div>
      </div>

      <div class="callout">
        <strong>Bottom line:</strong> You do <strong>not</strong> need to buy any paid license to complete this 30-day plan. Watch out for two caveats: Defender for Endpoint's 30-day trial asks for a credit card (auto-converts unless canceled), and TryHackMe's advanced Metasploit rooms require Premium.
      </div>

      <div class="toolbar">
        <input type="search" id="toolSearchInput" class="search-input" placeholder="Search tools or pricing notes..." value="${esc(toolSearch)}" />
        <div class="pill-group">
          <button type="button" class="pill ${toolFilter === "all" ? "active" : ""}" data-tool-filter="all">All (15)</button>
          <button type="button" class="pill ${toolFilter === "free" ? "active" : ""}" data-tool-filter="free">Free (5)</button>
          <button type="button" class="pill ${toolFilter === "opt" ? "active" : ""}" data-tool-filter="opt">Optional Paid (5)</button>
          <button type="button" class="pill ${toolFilter === "tier" ? "active" : ""}" data-tool-filter="tier">Tier / Trial (2)</button>
          <button type="button" class="pill ${toolFilter === "trial" ? "active" : ""}" data-tool-filter="trial">Enterprise (3)</button>
        </div>
      </div>

      <div class="tools-grid">
        ${filtered.length ? filtered.map((t) => `
          <article class="tool-card">
            <div class="tool-card-top">
              <div>
                <div class="kpi-label">${t.no}. ${esc(t.planDays)}</div>
                <h2 class="tool-card-title">${esc(t.tool)}</h2>
              </div>
              <span class="badge ${pricingClass(t.pricingTier)}">${esc(t.pricingTier)}</span>
            </div>
            <p class="tool-notes">${esc(t.notes)}</p>
            <div class="btn-row">
              <a class="btn btn-sm btn-primary" href="${esc(t.resourceUrl)}" target="_blank" rel="noopener noreferrer">📖 Official Resource</a>
              <a class="btn btn-sm" href="${esc(t.youtubeUrl)}" target="_blank" rel="noopener noreferrer">▶️ ${esc(t.youtubeLabel)}</a>
            </div>
          </article>
        `).join("") : '<div class="card"><p style="margin:0;color:var(--text-muted);">No matching tools found.</p></div>'}
      </div>
    `;
  }

  function renderKitchenView() {
    const items = allShoppingItems();
    const boughtCount = countBoughtItems();
    const trips = [...new Set(items.map((i) => i.trip))];
    const cookDayNum = getActiveCookingDay(state.activeDay);

    const shoppingHtml = `
      <div class="card">
        <div class="card-title-row">
          <div>
            <h2 class="card-title">Bought: ${boughtCount} / ${items.length}</h2>
            <p class="view-subtitle" style="margin:2px 0 0;">Quantities sized for 2 people</p>
          </div>
          <button type="button" id="resetShoppingBtn" class="btn btn-sm">Uncheck all</button>
        </div>
        <div class="progress-track"><div class="progress-fill accent" style="width:${items.length ? Math.round((boughtCount / items.length) * 100) : 0}%"></div></div>
      </div>

      ${trips.map((trip) => {
        const list = items.filter((i) => i.trip === trip);
        const tripBought = list.filter((i) => String(i.id).startsWith("s_") ? i.bought : state.boughtItems[String(i.id)]).length;
        return `
          <section class="card">
            <div class="card-title-row">
              <h2 class="card-title">${esc(trip)} Trip</h2>
              <span class="badge badge-neutral">${tripBought} / ${list.length} bought</span>
            </div>
            <div class="check-list">
              ${list.map((i) => {
                const isCustom = String(i.id).startsWith("s_");
                const checked = isCustom ? !!i.bought : !!state.boughtItems[String(i.id)];
                return `
                  <div class="check-row ${checked ? "checked" : ""}">
                    <input type="checkbox" data-shop-id="${esc(i.id)}" ${checked ? "checked" : ""} aria-label="Mark ${esc(i.item)} bought" />
                    <div class="check-body" data-shop-toggle="${esc(i.id)}">
                      <div class="check-title">${esc(i.item)}</div>
                      <div class="check-sub">${esc(i.qty)}${i.useOn ? ` · Use on: ${esc(i.useOn)}` : ""}</div>
                    </div>
                    ${isCustom ? `<button type="button" class="btn btn-sm btn-danger" data-del-shop="${esc(i.id)}" title="Remove">×</button>` : ""}
                  </div>
                `;
              }).join("")}
            </div>
          </section>
        `;
      }).join("")}

      <section class="card">
        <h2 class="card-title">Add custom grocery item</h2>
        <form id="addShopForm" class="add-form">
          <select id="shopTrip">
            <option value="Day 1">Day 1</option>
            <option value="Day 4">Day 4</option>
            <option value="Extra">Extra</option>
          </select>
          <input type="text" id="shopItem" placeholder="Item name" required />
          <input type="text" id="shopQty" placeholder="Qty (e.g. 500 g)" style="max-width:130px;" />
          <button type="submit" class="btn btn-primary">Add</button>
        </form>
      </section>

      <section class="card">
        <h2 class="card-title" style="margin-bottom:8px;">Shopping &amp; Storage Notes</h2>
        <ul class="info-list">
          ${DATA.shoppingNotes.map((n) => `<li>${esc(n)}</li>`).join("")}
        </ul>
      </section>
    `;

    const cookingHtml = `
      <div class="callout">
        Active study day is <strong>Day ${state.activeDay}</strong> → repeating <strong>Cooking Day ${cookDayNum}</strong> (highlighted below). Day 8 repeats Day 1.
      </div>
      <div class="meals-grid" style="margin-bottom:16px;">
        ${DATA.cooking.map((c) => `
          <article class="meal-card ${c.day === cookDayNum ? "today-meal" : ""}">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
              <h3 style="margin:0;font-size:1rem;">Day ${c.day}</h3>
              <div style="display:flex;gap:5px;">
                ${c.day === cookDayNum ? '<span class="badge badge-opt">Today</span>' : ""}
                ${c.shopping ? `<span class="badge badge-tier">🛒 ${esc(c.shopping)}</span>` : ""}
              </div>
            </div>
            <div class="meal-row"><strong>Breakfast (cook &amp; eat)</strong>${esc(c.breakfast)}</div>
            <div class="meal-row"><strong>Lunch curry / dal</strong>${esc(c.lunch)}</div>
            <div class="meal-row"><strong>Dinner (cook fresh)</strong>${esc(c.dinner)}</div>
          </article>
        `).join("")}
      </div>
      <section class="card">
        <h2 class="card-title" style="margin-bottom:8px;">Food Safety Without a Fridge</h2>
        <ul class="info-list">
          ${DATA.cookingNotes.map((n) => `<li>${esc(n)}</li>`).join("")}
        </ul>
      </section>
    `;

    return `
      <div class="view-header">
        <div>
          <h1>Kitchen Planner</h1>
          <p class="view-subtitle">Vegetable shopping list &amp; repeating 7-day cooking plan</p>
        </div>
        <div class="pill-group">
          <button type="button" class="pill ${kitchenSubTab === "shopping" ? "active" : ""}" data-kitchen-tab="shopping">🛒 Shopping (${boughtCount}/${items.length})</button>
          <button type="button" class="pill ${kitchenSubTab === "cooking" ? "active" : ""}" data-kitchen-tab="cooking">🍳 Cooking Plan</button>
        </div>
      </div>
      ${kitchenSubTab === "shopping" ? shoppingHtml : cookingHtml}
    `;
  }

  function renderSyncView() {
    const startCalc = computeDayFromStartDate(state.startDate);
    const ci = cloudSync.getInfo();
    const perm = reminders.getPermission();
    const rSet = state.reminders || DEFAULT_STATE.reminders;
    const permLabel = perm === "granted"
      ? "Browser alerts allowed"
      : perm === "denied"
        ? "Blocked in browser settings"
        : perm === "unsupported"
          ? "Not supported in this browser"
          : "Permission not requested yet";
    const lastCloudStr = ci.lastSyncedAt
      ? new Date(ci.lastSyncedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
      : "Not yet";

    return `
      <div class="view-header">
        <div>
          <h1>Reminders, Tips &amp; Sync</h1>
          <p class="view-subtitle">Daily alarms, real-time phone ↔ laptop cloud sync, backups, and your 5 tips</p>
        </div>
      </div>

      <section class="card">
        <div class="card-title-row">
          <h2 class="card-title">🔔 Daily Routine Reminders</h2>
          <span class="badge ${rSet.enabled ? "badge-free" : "badge-neutral"}">${rSet.enabled ? "Active" : "Off"}</span>
        </div>
        <p class="view-subtitle" style="margin:0 0 10px;">
          Sends browser popup alerts &amp; optional chime for each timetable slot while the app is open, or tap <strong>Download Calendar Alarms (.ics)</strong> below for reliable phone lock-screen alerts even when the app is closed.
        </p>
        <div class="cloud-form-grid">
          <div class="btn-row">
            <button type="button" id="toggleRemindersBtn" class="btn ${rSet.enabled ? "btn-done" : "btn-primary"}">
              ${rSet.enabled ? "✓ Reminders On (Tap to Pause)" : "Enable Reminders"}
            </button>
            ${rSet.enabled && perm === "default" ? '<button type="button" id="allowNotifyBtn" class="btn btn-sm btn-primary">Allow Popups</button>' : ""}
            <button type="button" id="testReminderBtn" class="btn btn-sm">Test Alert</button>
            <button type="button" id="exportIcsBtn" class="btn btn-sm">📆 Download Calendar Alarms (.ics)</button>
          </div>
          <div class="cloud-row-2">
            <div>
              <label for="reminderLeadSelect">Notify me</label>
              <select id="reminderLeadSelect" style="width:100%;padding:9px 11px;border:1px solid var(--border);border-radius:var(--radius-sm);background:var(--surface-alt);">
                <option value="0" ${Number(rSet.leadMinutes) === 0 ? "selected" : ""}>At start time</option>
                <option value="5" ${Number(rSet.leadMinutes) === 5 ? "selected" : ""}>5 minutes before</option>
                <option value="10" ${Number(rSet.leadMinutes) === 10 ? "selected" : ""}>10 minutes before</option>
                <option value="15" ${Number(rSet.leadMinutes) === 15 ? "selected" : ""}>15 minutes before</option>
              </select>
            </div>
            <div>
              <label for="reminderSoundCheck">Status &amp; sound</label>
              <label class="check-row" style="padding:8px 11px;margin:0;cursor:pointer;">
                <input type="checkbox" id="reminderSoundCheck" ${rSet.sound ? "checked" : ""} />
                <div class="check-body"><div class="check-title" style="font-size:0.84rem;">Play chime sound</div><div class="check-sub">${esc(permLabel)}</div></div>
              </label>
            </div>
          </div>
        </div>
      </section>

      <section class="card">
        <div class="card-title-row">
          <h2 class="card-title">☁️ Real-Time Cloud Sync (Supabase)</h2>
          <span id="cloudLiveBadge" class="badge ${cloudBadgeClass(ci.status)}">${esc(ci.statusDetail)}</span>
        </div>
        <div class="callout" style="margin-bottom:10px;">
          Connect a <strong>free Supabase project</strong> once to sync every tap live across your phone and laptop using private per-user security (RLS). Until connected, your data stays 100% offline in this browser.
        </div>

        <div class="cloud-form-grid">
          <div class="cloud-row-2">
            <div>
              <label for="cloudUrlInput">Supabase Project URL</label>
              <input type="url" id="cloudUrlInput" placeholder="https://xxxx.supabase.co" value="${esc(ci.url)}" />
            </div>
            <div>
              <label for="cloudKeyInput">Anon / Publishable Key</label>
              <input type="text" id="cloudKeyInput" placeholder="sb_publishable_... or eyJ..." value="${esc(ci.anonKey)}" />
            </div>
          </div>
          <div class="btn-row">
            <button type="button" id="saveCloudCfgBtn" class="btn btn-sm">Save Project Details</button>
            <button type="button" id="toggleSqlBtn" class="btn btn-sm">${showSqlSetup ? "Hide Setup SQL" : "Show 1-Time Setup SQL"}</button>
            <button type="button" id="copySqlBtn" class="btn btn-sm">Copy Setup SQL</button>
          </div>
          ${showSqlSetup ? `<pre class="sql-box">${esc(ci.setupSql)}</pre>` : ""}

          ${ci.signedIn ? `
            <div class="focus-item" style="margin-top:4px;">
              <div class="focus-item-label">Signed in account · Auto-sync is active</div>
              <div class="focus-item-value">${esc(ci.email)} · Last cloud sync: ${esc(lastCloudStr)}</div>
              <p class="view-subtitle" style="margin:6px 0 0;">Every tap pushes automatically in real time and pulls automatically on both devices (with a 20-second background check). The buttons below are optional backup controls.</p>
              <div class="btn-row" style="margin-top:10px;">
                <button type="button" id="cloudPullBtn" class="btn btn-sm">↓ Force Pull</button>
                <button type="button" id="cloudPushBtn" class="btn btn-sm">↑ Force Push</button>
                <button type="button" id="cloudSignOutBtn" class="btn btn-sm btn-danger">Sign Out</button>
              </div>
            </div>
          ` : `
            <div class="focus-item" style="margin-top:4px;">
              <div class="focus-item-label">Sign in or create account (same login on phone &amp; laptop)</div>
              <div class="cloud-row-2" style="margin-top:8px;">
                <div>
                  <label for="cloudEmailInput">Email</label>
                  <input type="email" id="cloudEmailInput" placeholder="you@example.com" />
                </div>
                <div>
                  <label for="cloudPassInput">Password (6+ chars)</label>
                  <input type="password" id="cloudPassInput" placeholder="••••••••" />
                </div>
              </div>
              <div class="btn-row" style="margin-top:10px;">
                <button type="button" id="cloudSignInBtn" class="btn btn-sm btn-primary" ${cloudAuthBusy ? "disabled" : ""}>Sign In</button>
                <button type="button" id="cloudSignUpBtn" class="btn btn-sm" ${cloudAuthBusy ? "disabled" : ""}>Create Account</button>
              </div>
              ${cloudAuthMsg ? `<p class="view-subtitle" style="margin:8px 0 0;color:var(--primary);">${esc(cloudAuthMsg)}</p>` : ""}
            </div>
          `}
        </div>
      </section>

      <section class="card">
        <h2 class="card-title">Schedule Settings</h2>
        <div class="field-row">
          <label for="startDateInput">Plan Start Date (optional):</label>
          <input type="date" id="startDateInput" value="${esc(state.startDate)}" />
          <button type="button" id="applyStartDateBtn" class="btn btn-sm">Set Day from Date</button>
          ${state.startDate ? '<button type="button" id="clearStartDateBtn" class="btn btn-sm">Clear</button>' : ""}
        </div>
        <p class="view-subtitle" style="margin:0;">
          ${startCalc ? `Based on ${esc(state.startDate)}, today corresponds to <strong>Day ${startCalc}</strong>.` : "When set, opening the app automatically jumps to today's plan day and matching cooking day."}
        </p>
      </section>

      <section class="card">
        <div class="card-title-row">
          <h2 class="card-title">📄 Excel Schedule &amp; Older Plans</h2>
          <span class="badge ${state.customWorkbook ? "badge-opt" : "badge-neutral"}">${state.customWorkbook ? "Custom Excel" : "Default Plan"}</span>
        </div>
        <div class="focus-item" style="margin-bottom:10px;">
          <div class="focus-item-label">Currently active Excel file</div>
          <div class="focus-item-value">${state.customWorkbook ? esc(state.customWorkbook.fileName) : "Built-in 30-day-plan-updated.xlsx"}</div>
          <div class="view-subtitle" style="margin:3px 0 0;">
            ${DATA.plan.length} plan days · ${DATA.timetable.length} routine slots · ${DATA.tools.length} tools · ${DATA.shopping.length} shopping items
            ${state.customWorkbook?.uploadedAt ? ` · Uploaded ${esc(new Date(state.customWorkbook.uploadedAt).toLocaleDateString())}` : ""}
          </div>
        </div>
        <label class="check-row" style="padding:8px 11px;margin:0 0 10px;cursor:pointer;">
          <input type="checkbox" id="excelResetCycleCheck" checked />
          <div class="check-body">
            <div class="check-title" style="font-size:0.84rem;">Start fresh cycle when uploading</div>
            <div class="check-sub">Automatically archives the current plan + progress into Older Excel Plans below before loading the new file.</div>
          </div>
        </label>
        <div class="btn-row">
          <button type="button" id="uploadExcelBtn" class="btn btn-sm btn-primary">📤 Upload New Excel (.xlsx / .csv)</button>
          <button type="button" id="downloadTemplateBtn" class="btn btn-sm">⬇️ Download Template (.csv)</button>
          ${state.customWorkbook ? '<button type="button" id="deleteActiveExcelBtn" class="btn btn-sm btn-danger">🗑️ Delete &amp; Use Default</button>' : ""}
        </div>

        <div style="margin-top:14px;padding-top:12px;border-top:1px solid var(--border);">
          <div class="focus-item-label" style="margin-bottom:8px;">Older Excel Plans Archive (${(state.archivedPlans || []).length})</div>
          ${(state.archivedPlans || []).length ? `
            <div style="display:grid;gap:8px;">
              ${state.archivedPlans.map((arch) => {
                const aPlan = arch.data?.plan || [];
                const aDone = aPlan.filter((d) => arch.doneDays && arch.doneDays[String(d.day)]).length;
                const isOpen = viewingArchiveId === arch.id;
                const aNotes = Object.values(arch.dayNotes || {}).filter(Boolean).length;
                return `
                  <div class="focus-item">
                    <div class="card-title-row" style="margin-bottom:4px;">
                      <div>
                        <div style="font-weight:700;font-size:0.9rem;">${esc(arch.fileName)}</div>
                        <div class="view-subtitle" style="margin:2px 0 0;">Archived ${esc(new Date(arch.archivedAt).toLocaleDateString())} · ${aDone}/${aPlan.length} days done · ${aNotes} notes</div>
                      </div>
                      <div class="btn-row">
                        <button type="button" class="btn btn-sm" data-view-archive="${esc(arch.id)}">${isOpen ? "Hide" : "👁 View"}</button>
                        <button type="button" class="btn btn-sm" data-restore-archive="${esc(arch.id)}">↺ Restore</button>
                        <button type="button" class="btn btn-sm" data-export-archive="${esc(arch.id)}">⬇ CSV</button>
                        <button type="button" class="btn btn-sm btn-danger" data-delete-archive="${esc(arch.id)}">🗑</button>
                      </div>
                    </div>
                    ${isOpen ? `
                      <div style="margin-top:8px;max-height:220px;overflow-y:auto;display:grid;gap:5px;border-top:1px solid var(--border);padding-top:8px;">
                        ${aPlan.map((d) => `
                          <div style="font-size:0.8rem;display:flex;gap:8px;align-items:baseline;">
                            <span style="min-width:18px;">${arch.doneDays?.[String(d.day)] ? "✅" : "⬜"}</span>
                            <strong>Day ${d.day}</strong>
                            <span>${esc(d.tool)} — ${esc(d.lab)}</span>
                          </div>
                        `).join("")}
                      </div>
                    ` : ""}
                  </div>
                `;
              }).join("")}
            </div>
          ` : `<p class="view-subtitle" style="margin:0;">No archived plans yet. When you upload a new Excel file with <em>Start fresh cycle</em> checked, your completed plan and progress are automatically saved here so you can view, restore, or export them anytime.</p>`}
        </div>
      </section>

      <section class="card">
        <h2 class="card-title" style="margin-bottom:6px;">Manual Backup &amp; Excel Export</h2>
        <div class="btn-row">
          <button type="button" id="exportJsonBtn" class="btn btn-primary">⬇️ Export Backup (.json)</button>
          <button type="button" id="importJsonBtn" class="btn">⬆️ Import Backup (.json)</button>
          <button type="button" id="exportCsvBtn" class="btn">📊 Export Plan CSV (for Excel)</button>
          <button type="button" id="copyCodeBtn" class="btn">📋 Copy Backup Text</button>
        </div>
        <label class="notes-label" for="pasteBackupBox">Or paste a backup code from your other device:</label>
        <textarea id="pasteBackupBox" class="notes-input" placeholder='Paste JSON backup text here and tap "Restore from Text"...'></textarea>
        <div class="btn-row" style="margin-top:8px;">
          <button type="button" id="restoreTextBtn" class="btn btn-sm">Restore from Text</button>
          <button type="button" id="resetAllBtn" class="btn btn-sm btn-danger">Reset All Progress</button>
        </div>
      </section>

      <section class="card">
        <h2 class="card-title" style="margin-bottom:10px;">Your 5 Suggestions</h2>
        <div style="display:grid;gap:8px;">
          ${DATA.suggestions.map((s) => `
            <div class="tip-card">
              <div class="tip-num">${s.no}</div>
              <div style="font-size:0.9rem;">${esc(s.text)}</div>
            </div>
          `).join("")}
        </div>
      </section>
    `;
  }

  // Scroll-triggered tab switching is scoped strictly to Today ⇅ Timetable / Routine
  const TAB_ORDER = ["today", "timetable"];
  let atBottomReady = false;
  let atTopReady = true;
  let bottomArmTimer = null;
  let topArmTimer = null;
  let touchMovedAtTop = false;

  function getAdjacentTab(dir) {
    const idx = TAB_ORDER.indexOf(currentTab);
    if (idx === -1) return null;
    const nextIdx = dir === "down" ? idx + 1 : idx - 1;
    return (nextIdx >= 0 && nextIdx < TAB_ORDER.length) ? TAB_ORDER[nextIdx] : null;
  }

  function renderEdgeBar() {
    return "";
  }

  function maxScrollY() {
    return Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
  }
  function isNearPageBottom() {
    return window.scrollY >= maxScrollY() - 28;
  }
  function isAtPageTop() {
    return window.scrollY <= 16;
  }
  function armScrollEdges() {
    clearTimeout(bottomArmTimer);
    clearTimeout(topArmTimer);
    if (maxScrollY() <= 24) {
      atBottomReady = true;
      atTopReady = true;
      return;
    }
    if (isNearPageBottom()) {
      bottomArmTimer = setTimeout(() => { atBottomReady = true; }, 120);
    } else {
      atBottomReady = false;
    }
    if (isAtPageTop()) {
      topArmTimer = setTimeout(() => { atTopReady = true; }, 120);
    } else {
      atTopReady = false;
    }
  }

  function render() {
    const main = document.getElementById("mainContent");
    if (currentTab === "today") main.innerHTML = renderTodayView();
    else if (currentTab === "plan") main.innerHTML = renderPlanView();
    else if (currentTab === "timetable") main.innerHTML = renderTimetableView();
    else if (currentTab === "tools") main.innerHTML = renderToolsView();
    else if (currentTab === "kitchen") main.innerHTML = renderKitchenView();
    else if (currentTab === "sync") main.innerHTML = renderSyncView();
    else main.innerHTML = renderTodayView();
    main.innerHTML += renderEdgeBar();
    bindViewEvents();
    updateBadges();
    armScrollEdges();
  }

  function bindDaySwitcher() {
    const prev = document.getElementById("prevDayBtn");
    const next = document.getElementById("nextDayBtn");
    const sel = document.getElementById("activeDaySelect");
    if (prev) prev.addEventListener("click", () => {
      state.activeDay = Math.max(1, state.activeDay - 1);
      saveState();
      render();
    });
    if (next) next.addEventListener("click", () => {
      state.activeDay = Math.min(DATA.plan.length, state.activeDay + 1);
      saveState();
      render();
    });
    if (sel) sel.addEventListener("change", () => {
      state.activeDay = Number(sel.value);
      saveState();
      render();
    });
  }

  function toggleTimetableCheck(slotId) {
    const dKey = String(state.activeDay);
    if (!state.timetableChecks[dKey]) state.timetableChecks[dKey] = {};
    state.timetableChecks[dKey][String(slotId)] = !state.timetableChecks[dKey][String(slotId)];
    saveState();
    render();
  }

  function toggleShoppingCheck(itemId) {
    const idStr = String(itemId);
    if (idStr.startsWith("s_")) {
      const target = state.customShopping.find((x) => x.id === idStr);
      if (target) target.bought = !target.bought;
    } else {
      state.boughtItems[idStr] = !state.boughtItems[idStr];
    }
    saveState();
    render();
  }

  function downloadFile(filename, content, mime) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  function exportPlanCsvFrom(planData, doneMap, notesMap, filename) {
    const csvEsc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const rows = [["Day", "Tool", "Hands-on lab", "Python/SQL/Git/Speak", "Done", "Notes"]];
    for (const d of (planData || [])) {
      rows.push([
        d.day, d.tool, d.lab, d.task,
        doneMap && doneMap[String(d.day)] ? "Yes" : "No",
        (notesMap && notesMap[String(d.day)]) || ""
      ]);
    }
    const csv = rows.map((r) => r.map(csvEsc).join(",")).join("\r\n");
    downloadFile(filename, csv, "text/csv;charset=utf-8");
  }

  function exportCsv() {
    exportPlanCsvFrom(DATA.plan, state.doneDays, state.dayNotes, "daily-tracker-plan-progress.csv");
    showToast("Exported daily-tracker-plan-progress.csv");
  }

  function archiveCurrentPlan() {
    if (!Array.isArray(state.archivedPlans)) state.archivedPlans = [];
    const currentName = state.customWorkbook?.fileName || "Built-in 30-day-plan-updated.xlsx";
    state.archivedPlans.unshift({
      id: `arch_${Date.now()}`,
      fileName: currentName,
      archivedAt: new Date().toISOString(),
      doneDays: structuredClone(state.doneDays || {}),
      dayNotes: structuredClone(state.dayNotes || {}),
      jobApps: structuredClone(state.jobApps || {}),
      data: structuredClone(DATA),
    });
    if (state.archivedPlans.length > 5) state.archivedPlans = state.archivedPlans.slice(0, 5);
  }

  function restoreFromObject(parsed) {
    if (!parsed || typeof parsed !== "object") throw new Error("Invalid backup format");
    state = {
      ...structuredClone(DEFAULT_STATE),
      ...parsed,
      archivedPlans: Array.isArray(parsed.archivedPlans) ? parsed.archivedPlans : [],
      reminders: { ...DEFAULT_STATE.reminders, ...(parsed.reminders || {}) },
    };
    syncActiveData();
    applyTheme(state.theme || "light");
    saveState();
    render();
    showToast("Backup restored!");
  }

  function bindViewEvents() {
    bindDaySwitcher();

    // Today view
    const toggleRoutineSlide = document.getElementById("toggleRoutineSlideBtn");
    if (toggleRoutineSlide) toggleRoutineSlide.addEventListener("click", () => {
      routineSlideOpen = !routineSlideOpen;
      const panel = document.getElementById("routineSlidePanel");
      if (panel) panel.classList.toggle("open", routineSlideOpen);
      toggleRoutineSlide.setAttribute("aria-expanded", routineSlideOpen ? "true" : "false");
      toggleRoutineSlide.textContent = routineSlideOpen ? "▲ Hide timetable" : "▼ Open full timetable (14)";
    });

    const toggleTodayDone = document.getElementById("toggleTodayDoneBtn");
    if (toggleTodayDone) toggleTodayDone.addEventListener("click", () => {
      const k = String(state.activeDay);
      state.doneDays[k] = !state.doneDays[k];
      saveState();
      showToast(state.doneDays[k] ? `Day ${k} marked Done! 🎉` : `Day ${k} unchecked`);
      render();
    });

    const todayNotes = document.getElementById("todayNotesInput");
    if (todayNotes) todayNotes.addEventListener("input", () => {
      state.dayNotes[String(state.activeDay)] = todayNotes.value;
      saveState(true);
    });

    const jobMinus = document.getElementById("jobMinusBtn");
    const jobPlus = document.getElementById("jobPlusBtn");
    if (jobMinus) jobMinus.addEventListener("click", () => {
      const k = String(state.activeDay);
      state.jobApps[k] = Math.max(0, Number(state.jobApps[k] || 0) - 1);
      saveState();
      document.getElementById("jobAppCount").textContent = state.jobApps[k];
    });
    if (jobPlus) jobPlus.addEventListener("click", () => {
      const k = String(state.activeDay);
      state.jobApps[k] = Number(state.jobApps[k] || 0) + 1;
      saveState();
      document.getElementById("jobAppCount").textContent = state.jobApps[k];
    });

    document.querySelectorAll("[data-scroll-target]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const el = document.getElementById(btn.dataset.scrollTarget);
        if (el) el.scrollIntoView({ behavior: "smooth", block: "start" });
      });
    });

    document.querySelectorAll("[data-goto-tab]").forEach((el) => {
      el.addEventListener("click", () => setTab(el.dataset.gotoTab));
    });
    document.querySelectorAll("[data-slide-tab]").forEach((el) => {
      el.addEventListener("click", () => slideToTab(el.dataset.slideTab, el.dataset.slideDir || "down"));
    });
    document.querySelectorAll("[data-goto-kitchen]").forEach((el) => {
      el.addEventListener("click", () => {
        kitchenSubTab = el.dataset.gotoKitchen;
        setTab("kitchen");
      });
    });

    // Timetable checkboxes
    document.querySelectorAll("[data-tt-id]").forEach((cb) => {
      cb.addEventListener("change", () => toggleTimetableCheck(cb.dataset.ttId));
    });
    document.querySelectorAll("[data-tt-toggle]").forEach((el) => {
      el.addEventListener("click", () => toggleTimetableCheck(el.dataset.ttToggle));
    });
    document.querySelectorAll("[data-del-habit]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        state.customHabits = state.customHabits.filter((h) => h.id !== btn.dataset.delHabit);
        saveState();
        render();
      });
    });
    document.querySelectorAll("[data-mute-slot]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        if (!state.reminders) state.reminders = { ...DEFAULT_STATE.reminders, mutedSlots: {} };
        if (!state.reminders.mutedSlots) state.reminders.mutedSlots = {};
        const k = String(btn.dataset.muteSlot);
        state.reminders.mutedSlots[k] = !state.reminders.mutedSlots[k];
        saveState();
        render();
        showToast(state.reminders.mutedSlots[k] ? "Reminder muted for this slot" : "Reminder unmuted");
      });
    });
    const resetTT = document.getElementById("resetTimetableBtn");
    if (resetTT) resetTT.addEventListener("click", () => {
      state.timetableChecks[String(state.activeDay)] = {};
      saveState();
      render();
      showToast(`Reset Day ${state.activeDay} checks`);
    });
    const addHabitForm = document.getElementById("addHabitForm");
    if (addHabitForm) addHabitForm.addEventListener("submit", (e) => {
      e.preventDefault();
      const time = document.getElementById("habitTime").value.trim();
      const activity = document.getElementById("habitActivity").value.trim();
      const duration = document.getElementById("habitDuration").value.trim() || "Custom";
      if (!activity) return;
      state.customHabits.push({ id: `c_${Date.now()}`, time: time || "Anytime", activity, duration });
      saveState();
      render();
      showToast("Custom activity added");
    });

    // Plan view
    const planSearchInput = document.getElementById("planSearchInput");
    if (planSearchInput) planSearchInput.addEventListener("input", () => {
      planSearch = planSearchInput.value;
      const pos = planSearchInput.selectionStart;
      render();
      const next = document.getElementById("planSearchInput");
      if (next) { next.focus(); next.setSelectionRange(pos, pos); }
    });
    document.querySelectorAll("[data-plan-filter]").forEach((btn) => {
      btn.addEventListener("click", () => { planFilter = btn.dataset.planFilter; render(); });
    });
    document.querySelectorAll("[data-plan-done]").forEach((cb) => {
      cb.addEventListener("change", () => {
        state.doneDays[String(cb.dataset.planDone)] = cb.checked;
        saveState();
        render();
      });
    });
    document.querySelectorAll("[data-toggle-note]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const d = btn.dataset.toggleNote;
        expandedNoteDays[d] = !expandedNoteDays[d];
        render();
      });
    });
    document.querySelectorAll("[data-plan-note]").forEach((ta) => {
      ta.addEventListener("input", () => {
        state.dayNotes[String(ta.dataset.planNote)] = ta.value;
        saveState(true);
      });
    });
    document.querySelectorAll("[data-set-active-day]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.activeDay = Number(btn.dataset.setActiveDay);
        saveState();
        setTab("today");
      });
    });

    // Tools view
    const toolSearchInput = document.getElementById("toolSearchInput");
    if (toolSearchInput) toolSearchInput.addEventListener("input", () => {
      toolSearch = toolSearchInput.value;
      const pos = toolSearchInput.selectionStart;
      render();
      const next = document.getElementById("toolSearchInput");
      if (next) { next.focus(); next.setSelectionRange(pos, pos); }
    });
    document.querySelectorAll("[data-tool-filter]").forEach((btn) => {
      btn.addEventListener("click", () => { toolFilter = btn.dataset.toolFilter; render(); });
    });

    // Kitchen view
    document.querySelectorAll("[data-kitchen-tab]").forEach((btn) => {
      btn.addEventListener("click", () => { kitchenSubTab = btn.dataset.kitchenTab; render(); });
    });
    document.querySelectorAll("[data-shop-id]").forEach((cb) => {
      cb.addEventListener("change", () => toggleShoppingCheck(cb.dataset.shopId));
    });
    document.querySelectorAll("[data-shop-toggle]").forEach((el) => {
      el.addEventListener("click", () => toggleShoppingCheck(el.dataset.shopToggle));
    });
    document.querySelectorAll("[data-del-shop]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        state.customShopping = state.customShopping.filter((i) => i.id !== btn.dataset.delShop);
        saveState();
        render();
      });
    });
    const resetShop = document.getElementById("resetShoppingBtn");
    if (resetShop) resetShop.addEventListener("click", () => {
      state.boughtItems = {};
      state.customShopping.forEach((i) => { i.bought = false; });
      saveState();
      render();
      showToast("Shopping list reset");
    });
    const addShopForm = document.getElementById("addShopForm");
    if (addShopForm) addShopForm.addEventListener("submit", (e) => {
      e.preventDefault();
      const trip = document.getElementById("shopTrip").value;
      const item = document.getElementById("shopItem").value.trim();
      const qty = document.getElementById("shopQty").value.trim() || "As needed";
      if (!item) return;
      state.customShopping.push({ id: `s_${Date.now()}`, trip, item, qty, useOn: "", bought: false });
      saveState();
      render();
      showToast("Item added");
    });

    // Sync view — Reminders
    const toggleRemBtn = document.getElementById("toggleRemindersBtn");
    if (toggleRemBtn) toggleRemBtn.addEventListener("click", async () => {
      if (!state.reminders) state.reminders = { ...DEFAULT_STATE.reminders };
      if (!state.reminders.enabled) {
        const perm = await reminders.requestPermission();
        state.reminders.enabled = true;
        saveState();
        reminders.checkNow();
        render();
        showToast(perm === "granted" ? "Reminders enabled!" : "In-app reminders enabled (allow popups in browser settings for desktop alerts)");
      } else {
        state.reminders.enabled = false;
        saveState();
        render();
        showToast("Reminders paused");
      }
    });
    const allowNotifyBtn = document.getElementById("allowNotifyBtn");
    if (allowNotifyBtn) allowNotifyBtn.addEventListener("click", async () => {
      const perm = await reminders.requestPermission();
      render();
      showToast(perm === "granted" ? "Browser popup alerts allowed!" : "Allow notifications in browser site settings if blocked");
    });
    const testRemBtn = document.getElementById("testReminderBtn");
    if (testRemBtn) testRemBtn.addEventListener("click", () => reminders.sendTest());
    const exportIcsBtn = document.getElementById("exportIcsBtn");
    if (exportIcsBtn) exportIcsBtn.addEventListener("click", () => {
      const ics = reminders.buildIcs(allTimetableSlots(), state.reminders);
      downloadFile("daily-routine-reminders.ics", ics, "text/calendar;charset=utf-8");
      showToast("Downloaded daily-routine-reminders.ics");
    });
    const leadSel = document.getElementById("reminderLeadSelect");
    if (leadSel) leadSel.addEventListener("change", () => {
      if (!state.reminders) state.reminders = { ...DEFAULT_STATE.reminders };
      state.reminders.leadMinutes = Number(leadSel.value);
      saveState();
      showToast(`Reminder lead time: ${leadSel.value} min`);
    });
    const soundCheck = document.getElementById("reminderSoundCheck");
    if (soundCheck) soundCheck.addEventListener("change", () => {
      if (!state.reminders) state.reminders = { ...DEFAULT_STATE.reminders };
      state.reminders.sound = soundCheck.checked;
      saveState();
    });

    // Sync view — Supabase Cloud Sync
    const saveCfgBtn = document.getElementById("saveCloudCfgBtn");
    if (saveCfgBtn) saveCfgBtn.addEventListener("click", () => {
      const url = document.getElementById("cloudUrlInput").value.trim();
      const key = document.getElementById("cloudKeyInput").value.trim();
      cloudSync.saveConfig(url, key);
      cloudAuthMsg = url && key ? "Project saved! Now sign in or create an account below." : "Cleared project config.";
      render();
      showToast("Supabase project saved");
    });
    const toggleSqlBtn = document.getElementById("toggleSqlBtn");
    if (toggleSqlBtn) toggleSqlBtn.addEventListener("click", () => {
      showSqlSetup = !showSqlSetup;
      render();
    });
    const copySqlBtn = document.getElementById("copySqlBtn");
    if (copySqlBtn) copySqlBtn.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(cloudSync.getInfo().setupSql);
        showToast("Setup SQL copied!");
      } catch {
        showSqlSetup = true;
        render();
        showToast("Expanded SQL — copy manually");
      }
    });
    const doAuth = async (mode) => {
      const url = document.getElementById("cloudUrlInput")?.value.trim();
      const key = document.getElementById("cloudKeyInput")?.value.trim();
      const email = document.getElementById("cloudEmailInput")?.value.trim();
      const pass = document.getElementById("cloudPassInput")?.value || "";
      if (url && key) cloudSync.saveConfig(url, key);
      if (!email || pass.length < 6) {
        cloudAuthMsg = "Enter your email and a password of at least 6 characters.";
        render();
        return;
      }
      cloudAuthBusy = true;
      cloudAuthMsg = mode === "signup" ? "Creating account…" : "Signing in…";
      render();
      try {
        if (mode === "signup") {
          const res = await cloudSync.signUp(email, pass);
          cloudAuthMsg = res.needsEmailConfirm
            ? "Account created! Confirm your email link, then tap Sign In."
            : "Account created and live sync connected!";
        } else {
          await cloudSync.signIn(email, pass);
          cloudAuthMsg = "Signed in and live sync connected!";
        }
        showToast(cloudAuthMsg);
      } catch (err) {
        cloudAuthMsg = `Error: ${err.message}`;
        showToast(cloudAuthMsg);
      } finally {
        cloudAuthBusy = false;
        render();
      }
    };
    const signInBtn = document.getElementById("cloudSignInBtn");
    if (signInBtn) signInBtn.addEventListener("click", () => doAuth("signin"));
    const signUpBtn = document.getElementById("cloudSignUpBtn");
    if (signUpBtn) signUpBtn.addEventListener("click", () => doAuth("signup"));
    const pullBtn = document.getElementById("cloudPullBtn");
    if (pullBtn) pullBtn.addEventListener("click", () => cloudSync.pullNow(true));
    const pushBtn = document.getElementById("cloudPushBtn");
    if (pushBtn) pushBtn.addEventListener("click", async () => {
      const ok = await cloudSync.pushNow(true);
      if (ok) showToast("Pushed this device's data to cloud!");
    });
    const signOutBtn = document.getElementById("cloudSignOutBtn");
    if (signOutBtn) signOutBtn.addEventListener("click", () => {
      cloudSync.signOut();
      cloudAuthMsg = "Signed out. Data remains saved locally on this device.";
      render();
      showToast("Signed out of cloud sync");
    });

    // Sync view — Excel Schedule Manager & Older Plans Archive
    const uploadExcelBtn = document.getElementById("uploadExcelBtn");
    if (uploadExcelBtn) uploadExcelBtn.addEventListener("click", () => {
      document.getElementById("excelFileInput").click();
    });
    const downloadTemplateBtn = document.getElementById("downloadTemplateBtn");
    if (downloadTemplateBtn) downloadTemplateBtn.addEventListener("click", () => {
      downloadFile("next-30-day-plan-template.csv", window.xlsxImporter.buildTemplateCsv(), "text/csv;charset=utf-8");
      showToast("Downloaded template CSV");
    });
    const deleteActiveExcelBtn = document.getElementById("deleteActiveExcelBtn");
    if (deleteActiveExcelBtn) deleteActiveExcelBtn.addEventListener("click", () => {
      if (!confirm("Remove the custom Excel schedule and revert to the built-in 30-day plan? (Your current plan will be saved to Older Excel Plans first.)")) return;
      archiveCurrentPlan();
      state.customWorkbook = null;
      syncActiveData();
      saveState();
      render();
      showToast("Reverted to default plan (previous saved in Archive)");
    });
    document.querySelectorAll("[data-view-archive]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.dataset.viewArchive;
        viewingArchiveId = viewingArchiveId === id ? null : id;
        render();
      });
    });
    document.querySelectorAll("[data-restore-archive]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const target = (state.archivedPlans || []).find((a) => a.id === btn.dataset.restoreArchive);
        if (!target || !target.data) return;
        if (!confirm(`Restore "${target.fileName}" as your active schedule? (Your current plan will be archived first.)`)) return;
        archiveCurrentPlan();
        state.archivedPlans = state.archivedPlans.filter((a) => a.id !== target.id);
        state.customWorkbook = { fileName: target.fileName, uploadedAt: target.archivedAt, updatedSheets: [], data: structuredClone(target.data) };
        state.doneDays = structuredClone(target.doneDays || {});
        state.dayNotes = structuredClone(target.dayNotes || {});
        state.jobApps = structuredClone(target.jobApps || {});
        state.activeDay = 1;
        syncActiveData();
        saveState();
        render();
        showToast(`Restored: ${target.fileName}`);
      });
    });
    document.querySelectorAll("[data-export-archive]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const target = (state.archivedPlans || []).find((a) => a.id === btn.dataset.exportArchive);
        if (!target || !target.data) return;
        const safeName = target.fileName.replace(/\.[^.]+$/, "").replace(/[^a-zA-Z0-9_-]+/g, "-");
        exportPlanCsvFrom(target.data.plan, target.doneDays, target.dayNotes, `${safeName}-archive.csv`);
        showToast(`Exported ${safeName}-archive.csv`);
      });
    });
    document.querySelectorAll("[data-delete-archive]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const target = (state.archivedPlans || []).find((a) => a.id === btn.dataset.deleteArchive);
        if (!target) return;
        if (!confirm(`Permanently delete archived plan "${target.fileName}"?`)) return;
        state.archivedPlans = state.archivedPlans.filter((a) => a.id !== target.id);
        if (viewingArchiveId === target.id) viewingArchiveId = null;
        saveState();
        render();
        showToast("Archived plan deleted");
      });
    });

    // Sync view — Schedule & Backup
    const applyDate = document.getElementById("applyStartDateBtn");
    if (applyDate) applyDate.addEventListener("click", () => {
      const val = document.getElementById("startDateInput").value;
      state.startDate = val;
      const computed = computeDayFromStartDate(val);
      if (computed) state.activeDay = computed;
      saveState();
      render();
      showToast(computed ? `Active day set to Day ${computed}` : "Start date cleared");
    });
    const clearDate = document.getElementById("clearStartDateBtn");
    if (clearDate) clearDate.addEventListener("click", () => {
      state.startDate = "";
      saveState();
      render();
    });
    const exportJsonBtn = document.getElementById("exportJsonBtn");
    if (exportJsonBtn) exportJsonBtn.addEventListener("click", () => {
      downloadFile(
        `daily-tracker-backup-${new Date().toISOString().slice(0, 10)}.json`,
        JSON.stringify(state, null, 2),
        "application/json"
      );
      showToast("Backup JSON downloaded");
    });
    const importJsonBtn = document.getElementById("importJsonBtn");
    if (importJsonBtn) importJsonBtn.addEventListener("click", () => {
      document.getElementById("importFileInput").click();
    });
    const exportCsvBtn = document.getElementById("exportCsvBtn");
    if (exportCsvBtn) exportCsvBtn.addEventListener("click", exportCsv);

    const copyCodeBtn = document.getElementById("copyCodeBtn");
    if (copyCodeBtn) copyCodeBtn.addEventListener("click", async () => {
      const txt = JSON.stringify(state);
      try {
        await navigator.clipboard.writeText(txt);
        showToast("Backup text copied!");
      } catch {
        const box = document.getElementById("pasteBackupBox");
        if (box) { box.value = txt; box.select(); }
        showToast("Text placed in box — copy it");
      }
    });
    const restoreTextBtn = document.getElementById("restoreTextBtn");
    if (restoreTextBtn) restoreTextBtn.addEventListener("click", () => {
      const txt = document.getElementById("pasteBackupBox").value.trim();
      if (!txt) return showToast("Paste backup text first");
      try {
        restoreFromObject(JSON.parse(txt));
      } catch {
        showToast("Invalid backup JSON");
      }
    });
    const resetAllBtn = document.getElementById("resetAllBtn");
    if (resetAllBtn) resetAllBtn.addEventListener("click", () => {
      if (!confirm("Reset ALL progress, notes, shopping checks, and custom items on this device?")) return;
      state = structuredClone(DEFAULT_STATE);
      saveState();
      render();
      showToast("All progress reset");
    });
  }

  function slideToTab(targetTab, dir) {
    if (!targetTab || isSliding || Date.now() < scrollRedirectCooldown || currentTab === targetTab) return;
    isSliding = true;
    atBottomReady = false;
    atTopReady = false;
    touchStartY = null;
    scrollRedirectCooldown = Date.now() + 460;
    const main = document.getElementById("mainContent");
    if (!main) {
      setTab(targetTab);
      isSliding = false;
      return;
    }
    const exitCls = dir === "down" ? "tab-exit-up" : "tab-exit-down";
    const enterCls = dir === "down" ? "tab-slide-up" : "tab-slide-down";

    // Fast GPU exit glide (130ms)
    main.classList.remove("tab-slide-up", "tab-slide-down", "tab-exit-up", "tab-exit-down");
    void main.offsetWidth;
    main.classList.add(exitCls);

    setTimeout(() => {
      // Swap cleanly at scrollY=0 and glide in (260ms)
      currentTab = targetTab;
      lastScrollY = 0;
      document.querySelectorAll("[data-tab]").forEach((btn) => {
        btn.classList.toggle("active", btn.dataset.tab === targetTab);
      });
      render();
      window.scrollTo(0, 0);
      requestAnimationFrame(() => window.scrollTo(0, 0));
      main.classList.remove("tab-exit-up", "tab-exit-down");
      void main.offsetWidth;
      main.classList.add(enterCls);
      setTimeout(() => {
        main.classList.remove("tab-slide-up", "tab-slide-down");
        isSliding = false;
        armScrollEdges();
      }, 280);
    }, 130);
  }

  window.addEventListener("scroll", () => {
    lastScrollY = window.scrollY;
    armScrollEdges();
  }, { passive: true });

  window.addEventListener("wheel", (e) => {
    if (isSliding || Date.now() < scrollRedirectCooldown) return;
    if (e.deltaY > 18 && isNearPageBottom() && (atBottomReady || maxScrollY() <= 24)) {
      const next = getAdjacentTab("down");
      if (next) {
        e.preventDefault();
        slideToTab(next, "down");
      }
    } else if (e.deltaY < -18 && isAtPageTop() && (atTopReady || maxScrollY() <= 24)) {
      const prev = getAdjacentTab("up");
      if (prev) {
        e.preventDefault();
        slideToTab(prev, "up");
      }
    }
  }, { passive: false });

  window.addEventListener("touchstart", (e) => {
    touchStartY = e.touches && e.touches.length ? e.touches[0].clientY : null;
    touchMovedAtTop = isAtPageTop();
  }, { passive: true });

  window.addEventListener("touchmove", (e) => {
    if (isSliding || Date.now() < scrollRedirectCooldown || touchStartY === null || !e.touches || !e.touches.length) return;
    const delta = touchStartY - e.touches[0].clientY; // positive = swipe up (scroll down)
    if (delta > 38 && isNearPageBottom() && (atBottomReady || maxScrollY() <= 24)) {
      const next = getAdjacentTab("down");
      if (next) {
        if (e.cancelable) e.preventDefault();
        touchStartY = null;
        slideToTab(next, "down");
      }
    } else if (delta < -38 && touchMovedAtTop && isAtPageTop() && (atTopReady || maxScrollY() <= 24)) {
      // Prevent mobile pull-to-refresh reload when sliding back to previous tab
      if (e.cancelable) e.preventDefault();
      const prev = getAdjacentTab("up");
      if (prev) {
        touchStartY = null;
        slideToTab(prev, "up");
      }
    }
  }, { passive: false });

  const resetTouch = () => { touchStartY = null; touchMovedAtTop = false; };
  window.addEventListener("touchend", resetTouch, { passive: true });
  window.addEventListener("touchcancel", resetTouch, { passive: true });

  // Global navigation & theme listeners
  document.querySelectorAll("[data-tab]").forEach((btn) => {
    btn.addEventListener("click", () => setTab(btn.dataset.tab));
  });

  function toggleTheme() {
    applyTheme(state.theme === "dark" ? "light" : "dark");
    saveState(true);
  }
  document.getElementById("themeToggleDesktop").addEventListener("click", toggleTheme);
  document.getElementById("themeToggleMobile").addEventListener("click", toggleTheme);

  document.getElementById("importFileInput").addEventListener("change", (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        restoreFromObject(JSON.parse(reader.result));
      } catch {
        showToast("Could not read backup file");
      }
      e.target.value = "";
    };
    reader.readAsText(file);
  });

  document.getElementById("excelFileInput").addEventListener("change", async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      const parsed = await window.xlsxImporter.parseExcelFile(file, DATA);
      const startFresh = !!document.getElementById("excelResetCycleCheck")?.checked;
      if (startFresh) {
        archiveCurrentPlan();
        state.doneDays = {};
        state.dayNotes = {};
        state.timetableChecks = {};
        state.jobApps = {};
        state.boughtItems = {};
        state.activeDay = 1;
        state.startDate = new Date().toISOString().slice(0, 10);
      }
      state.customWorkbook = {
        fileName: parsed.fileName,
        uploadedAt: new Date().toISOString(),
        updatedSheets: parsed.updatedSheets,
        data: parsed.workbook,
      };
      syncActiveData();
      saveState();
      render();
      showToast(`Loaded ${parsed.fileName}: ${parsed.updatedSheets.join(", ")}`);
    } catch (err) {
      showToast(`Excel import failed: ${err.message}`);
    } finally {
      e.target.value = "";
    }
  });

  // Auto-select today's plan day if startDate is set
  const autoDay = computeDayFromStartDate(state.startDate);
  if (autoDay) state.activeDay = autoDay;

  applyTheme(state.theme || "light");
  updateSavedLabel();
  updateCloudStatusUI(cloudSync.getInfo());
  render();
  reminders.start();
  cloudSync.init();

  // Register Service Worker when served over http(s)
  if ("serviceWorker" in navigator && (location.protocol === "https:" || location.protocol === "http:")) {
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  }
})();
