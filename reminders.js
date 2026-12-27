(() => {
  "use strict";

  const FIRED_KEY = "soc_daily_tracker_reminders_fired_v1";

  function parseSlotTimes(timeStr) {
    // Handles "6:00–6:30 AM", "10:30 AM–12:15 PM", "10:00 PM–6:00 AM", "7:30 AM"
    const clean = String(timeStr || "").trim();
    if (!clean || /^anytime$/i.test(clean)) return null;
    const pieces = clean.split(/[–-]/);
    function toHM(t, fallbackPeriod) {
      const m = t.trim().match(/^(\d{1,2}):(\d{2})(?:\s*(AM|PM))?$/i);
      if (!m) return null;
      let h = Number(m[1]);
      const mm = Number(m[2]);
      const p = (m[3] || fallbackPeriod || "AM").toUpperCase();
      if (p === "PM" && h < 12) h += 12;
      if (p === "AM" && h === 12) h = 0;
      return { h, m: mm, mins: h * 60 + mm };
    }
    if (pieces.length === 2) {
      const endMatch = pieces[1].match(/(AM|PM)/i);
      const endPeriod = endMatch ? endMatch[1].toUpperCase() : "AM";
      const startMatch = pieces[0].match(/(AM|PM)/i);
      const startPeriod = startMatch ? startMatch[1].toUpperCase() : endPeriod;
      const start = toHM(pieces[0], startPeriod);
      const end = toHM(pieces[1], endPeriod);
      if (!start) return null;
      return { start, end: end || { h: start.h, m: (start.m + 30) % 60, mins: start.mins + 30 } };
    }
    const single = toHM(clean, "AM");
    if (!single) return null;
    return { start: single, end: { h: single.h, m: (single.m + 30) % 60, mins: single.mins + 30 } };
  }

  function loadFired() {
    try { return JSON.parse(localStorage.getItem(FIRED_KEY) || "{}"); } catch { return {}; }
  }

  function saveFired(map) {
    // Keep only today's keys to avoid unbounded growth
    const todayPrefix = dateKey(new Date()) + ":";
    const pruned = {};
    for (const [k, v] of Object.entries(map)) {
      if (k.startsWith(todayPrefix)) pruned[k] = v;
    }
    localStorage.setItem(FIRED_KEY, JSON.stringify(pruned));
  }

  function dateKey(d) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  }

  function playChime() {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const now = ctx.currentTime;
      // Soft, attractive melodic chime (~3.5s) — gentle rising arpeggio with warm fade
      const notes = [
        { freq: 523.25, t: 0.00, dur: 0.95, vol: 0.09 }, // C5
        { freq: 659.25, t: 0.42, dur: 0.95, vol: 0.085 }, // E5
        { freq: 783.99, t: 0.84, dur: 1.05, vol: 0.085 }, // G5
        { freq: 987.77, t: 1.28, dur: 1.05, vol: 0.075 }, // B5
        { freq: 1046.50, t: 1.72, dur: 1.55, vol: 0.08 }, // C6
        { freq: 783.99, t: 2.30, dur: 1.15, vol: 0.055 }, // soft G5 tail
      ];
      notes.forEach(({ freq, t, dur, vol }) => {
        const osc = ctx.createOscillator();
        const over = ctx.createOscillator();
        const gain = ctx.createGain();
        const filter = ctx.createBiquadFilter();
        filter.type = "lowpass";
        filter.frequency.value = 1800;

        osc.type = "sine";
        osc.frequency.value = freq;
        over.type = "triangle";
        over.frequency.value = freq * 2;

        const overGain = ctx.createGain();
        overGain.gain.value = 0.14;

        gain.gain.setValueAtTime(0.0001, now + t);
        gain.gain.exponentialRampToValueAtTime(vol, now + t + 0.06);
        gain.gain.exponentialRampToValueAtTime(vol * 0.45, now + t + dur * 0.45);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + t + dur);

        osc.connect(filter);
        over.connect(overGain);
        overGain.connect(filter);
        filter.connect(gain);
        gain.connect(ctx.destination);

        osc.start(now + t);
        over.start(now + t);
        osc.stop(now + t + dur + 0.05);
        over.stop(now + t + dur + 0.05);
      });
      setTimeout(() => ctx.close().catch(() => {}), 3900);
    } catch {}
  }

  async function showBrowserNotification(title, body, tag) {
    if (!("Notification" in window) || Notification.permission !== "granted") return false;
    const opts = {
      body,
      tag: tag || "daily-tracker-reminder",
      icon: "./icon-192.png",
      badge: "./icon-192.png",
      renotify: true,
    };
    try {
      if ("serviceWorker" in navigator) {
        const reg = await navigator.serviceWorker.getRegistration();
        if (reg && reg.showNotification) {
          await reg.showNotification(title, opts);
          return true;
        }
      }
      new Notification(title, opts);
      return true;
    } catch {
      return false;
    }
  }

  function escapeIcs(text) {
    return String(text || "")
      .replace(/\\/g, "\\\\")
      .replace(/;/g, "\\;")
      .replace(/,/g, "\\,")
      .replace(/\r?\n/g, "\\n");
  }

  function pad2(n) {
    return String(n).padStart(2, "0");
  }

  function formatIcsLocal(dateObj) {
    return `${dateObj.getFullYear()}${pad2(dateObj.getMonth() + 1)}${pad2(dateObj.getDate())}T${pad2(dateObj.getHours())}${pad2(dateObj.getMinutes())}00`;
  }

  function buildIcs(slots, reminderSettings) {
    const lead = Number(reminderSettings?.leadMinutes ?? 5);
    const muted = reminderSettings?.mutedSlots || {};
    const base = new Date();
    const lines = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//30-Day SOC Daily Tracker//EN",
      "CALSCALE:GREGORIAN",
      "X-WR-CALNAME:30-Day Daily Routine Reminders",
    ];
    const stamp = formatIcsLocal(base);
    for (const slot of slots) {
      if (muted[String(slot.id)]) continue;
      const parsed = parseSlotTimes(slot.time);
      if (!parsed) continue;
      const startDt = new Date(base.getFullYear(), base.getMonth(), base.getDate(), parsed.start.h, parsed.start.m, 0);
      const endDt = new Date(base.getFullYear(), base.getMonth(), base.getDate(), parsed.end.h, parsed.end.m, 0);
      if (endDt <= startDt) endDt.setDate(endDt.getDate() + 1);
      lines.push(
        "BEGIN:VEVENT",
        `UID:daily-tracker-slot-${String(slot.id).replace(/[^a-zA-Z0-9_-]/g, "")}@local`,
        `DTSTAMP:${stamp}`,
        `DTSTART:${formatIcsLocal(startDt)}`,
        `DTEND:${formatIcsLocal(endDt)}`,
        "RRULE:FREQ=DAILY",
        `SUMMARY:${escapeIcs(slot.activity)}`,
        `DESCRIPTION:${escapeIcs(`${slot.time} (${slot.duration}) — from 30-Day SOC & Daily Tracker`)}`,
        "BEGIN:VALARM",
        `TRIGGER:-PT${lead}M`,
        "ACTION:DISPLAY",
        `DESCRIPTION:${escapeIcs(slot.activity)}`,
        "END:VALARM",
        "END:VEVENT"
      );
    }
    lines.push("END:VCALENDAR");
    return lines.join("\r\n");
  }

  function createReminders(callbacks) {
    // callbacks: { getSettings, getSlots, onToast }
    let timer = null;

    function getPermission() {
      if (!("Notification" in window)) return "unsupported";
      return Notification.permission;
    }

    async function requestPermission() {
      if (!("Notification" in window)) return "unsupported";
      if (Notification.permission === "granted") return "granted";
      try {
        return await Notification.requestPermission();
      } catch {
        return Notification.permission;
      }
    }

    async function checkNow() {
      const settings = callbacks.getSettings();
      if (!settings?.enabled) return;
      const lead = Number(settings.leadMinutes ?? 5);
      const muted = settings.mutedSlots || {};
      const now = new Date();
      const nowMins = now.getHours() * 60 + now.getMinutes();
      const dKey = dateKey(now);
      const fired = loadFired();
      let changed = false;

      for (const slot of callbacks.getSlots()) {
        if (muted[String(slot.id)]) continue;
        const parsed = parseSlotTimes(slot.time);
        if (!parsed) continue;
        const triggerMins = (parsed.start.mins - lead + 1440) % 1440;
        if (nowMins === triggerMins) {
          const fk = `${dKey}:${slot.id}:${lead}`;
          if (!fired[fk]) {
            fired[fk] = true;
            changed = true;
            const title = lead > 0 ? `In ${lead} min: ${slot.activity}` : `Now: ${slot.activity}`;
            const body = `${slot.time} · ${slot.duration}`;
            if (settings.sound) playChime();
            const sent = await showBrowserNotification(title, body, `slot-${slot.id}`);
            if (!sent && callbacks.onToast) callbacks.onToast(`⏰ ${title}`);
            else if (callbacks.onToast) callbacks.onToast(`⏰ ${title}`);
          }
        }
      }
      if (changed) saveFired(fired);
    }

    function start() {
      stop();
      checkNow();
      timer = setInterval(checkNow, 20000);
    }

    function stop() {
      if (timer) clearInterval(timer);
      timer = null;
    }

    async function sendTest() {
      const settings = callbacks.getSettings();
      if (settings?.sound) playChime();
      const sent = await showBrowserNotification(
        "Test Reminder — Daily Tracker",
        "Reminders are working! You'll get alerts for your timetable slots.",
        "daily-tracker-test"
      );
      if (callbacks.onToast) {
        callbacks.onToast(sent ? "Test notification sent!" : "In-app alert works! Allow browser notifications for popups.");
      }
      return sent;
    }

    function getNextUpcoming() {
      const settings = callbacks.getSettings();
      const muted = settings?.mutedSlots || {};
      const now = new Date();
      const nowMins = now.getHours() * 60 + now.getMinutes();
      let best = null;
      for (const slot of callbacks.getSlots()) {
        if (muted[String(slot.id)]) continue;
        const parsed = parseSlotTimes(slot.time);
        if (!parsed) continue;
        let diff = parsed.start.mins - nowMins;
        if (diff <= 0) diff += 1440;
        if (!best || diff < best.diff) {
          best = { slot, diff };
        }
      }
      return best;
    }

    return {
      start,
      stop,
      checkNow,
      getPermission,
      requestPermission,
      sendTest,
      buildIcs,
      parseSlotTimes,
      getNextUpcoming,
    };
  }

  window.createReminders = createReminders;
})();
