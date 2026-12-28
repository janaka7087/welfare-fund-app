// ---------------------------------------------------------------------------
// Welfare Fund -- a single-file front end. No build step: this is an ES module
// loaded straight by the browser, so the deployable artefact is just this
// folder.
//
// Nothing here is trusted with authority. Every rule that matters (who may
// approve, who may see whose history) lives in the row level security policies
// and triggers in db/schema.sql. This file only decides what to draw.
// ---------------------------------------------------------------------------

import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.121.0/+esm";
import {
  SUPABASE_URL, SUPABASE_ANON_KEY, BANK_DETAILS_FALLBACK, LOGIN_DOMAIN,
  LATEST_SELECTABLE_YEAR,
} from "./config.js";

const CONFIGURED = !/YOUR-/.test(SUPABASE_URL + SUPABASE_ANON_KEY);

const db = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  auth: { persistSession: true, autoRefreshToken: true },
});

const MONTHS = ["January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December"];
const MONTHS_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const state = {
  session: null,
  me: null,            // row from public.members for the signed-in user
  settings: null,
  pendingCount: 0,
  avatars: new Map(),  // member id -> signed URL, refreshed per render
  installPrompt: null, // the browser's deferred "Add to Home Screen" event
};

const view = document.getElementById("view");
const nav = document.getElementById("topnav");
const tabbar = document.getElementById("tabbar");
const topbarEnd = document.getElementById("topbarEnd");

// 21px line icons for the bottom bar. Inline so the app needs no icon font.
const ICON = {
  fund: `<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M4 19V10M10 19V5M16 19v-6M22 19H2"/></svg>`,
  me: `<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/></svg>`,
  admin: `<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M12 3l7 3v5c0 4.5-3 8.3-7 10-4-1.7-7-5.5-7-10V6z"/>
    <path d="M9.2 12.2l2 2 3.6-3.8"/></svg>`,
  signin: `<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4"/>
    <path d="M10 17l5-5-5-5M15 12H3"/></svg>`,
};

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

const esc = (s) => String(s ?? "").replace(/[&<>"']/g,
  (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const currency = () => state.settings?.currency ?? "Rs.";

/** Always in full. Abbreviating money to "292k" hides exactly the digits
 *  someone checking their own balance came to read. */
function money(n) {
  return currency() + " " + Number(n ?? 0).toLocaleString("en-US", { maximumFractionDigits: 0 });
}

const plain = (n) => Number(n ?? 0).toLocaleString("en-US", { maximumFractionDigits: 0 });

function dateStr(d) {
  if (!d) return "--";
  return new Date(d + (String(d).length === 10 ? "T00:00:00" : "")).toLocaleDateString(
    "en-GB", { day: "numeric", month: "short", year: "numeric" });
}

function periodStr(y, m) { return `${MONTHS_SHORT[m - 1]} ${y}`; }

/** A member's name as their login id. Must match tools/make_logins.py exactly:
 *  lowercased, every run of non-letters collapsed away. "Gamage" -> gamage. */
function loginEmail(name) {
  const slug = String(name).toLowerCase().normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "");
  return slug ? `${slug}@${LOGIN_DOMAIN}` : "";
}

/** Accounts are issued with a shared, guessable starting password, so everyone
 *  is pushed to replace it before they can do anything else. */
function mustChangePassword() {
  return state.session?.user?.user_metadata?.must_change_password === true;
}

// ---------------------------------------------------------------------------
// Avatars
// ---------------------------------------------------------------------------

/** Two initials from a name, for the fallback circle. */
function initials(name) {
  const parts = String(name || "?").trim().split(/\s+/);
  return ((parts[0]?.[0] ?? "") + (parts[1]?.[0] ?? parts[0]?.[1] ?? "")).slice(0, 2);
}

/** A stable colour per person, so the same member always looks the same. */
function tintFor(name) {
  let h = 0;
  for (const ch of String(name)) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return `hsl(${h} 42% 42%)`;
}

function avatarHtml(member, size = 36, ring = false) {
  const url = member?.id ? state.avatars.get(member.id) : null;
  const cls = `av av-${size}${ring ? " av-ring" : ""}`;
  if (url) {
    return `<span class="${cls}"><img src="${esc(url)}" alt=""
      loading="lazy" decoding="async"></span>`;
  }
  const tint = tintFor(member?.display_name ?? "?");
  return `<span class="${cls}" aria-hidden="true"
    style="background:${tint};color:#fff">${esc(initials(member?.display_name))}</span>`;
}

/**
 * Resolve signed URLs for a batch of members in one round trip.
 * Only signed-in members may read the bucket, so visitors get initials.
 */
async function loadAvatars(rows) {
  if (!state.session) return;
  const paths = [...new Set(
    rows.filter((r) => r.avatar_path && !state.avatars.has(r.id)).map((r) => r.avatar_path))];
  if (!paths.length) return;

  const { data, error } = await db.storage.from("avatars").createSignedUrls(paths, 3600);
  if (error) return;                       // initials are a fine fallback
  const byPath = new Map((data ?? []).map((d) => [d.path, d.signedUrl]));
  for (const r of rows) {
    if (r.avatar_path && byPath.get(r.avatar_path)) {
      state.avatars.set(r.id, byPath.get(r.avatar_path));
    }
  }
}

/**
 * Shrink and square a photo in the browser before upload. A phone camera file
 * is several megabytes; this sends about 60 KB and keeps the bucket small.
 */
function squareImage(file, size = 512) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(url);
      const side = Math.min(img.width, img.height);
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = Math.min(size, side);
      const ctx = canvas.getContext("2d");
      ctx.drawImage(img,
        (img.width - side) / 2, (img.height - side) / 2, side, side,
        0, 0, canvas.width, canvas.height);
      canvas.toBlob(
        (blob) => blob ? resolve(blob) : reject(new Error("Could not read that image.")),
        "image/jpeg", 0.85);
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("That file is not an image.")); };
    img.src = url;
  });
}

/** The newest year worth offering: the fund stops at collection_until if set. */
function latestYear() {
  const until = state.settings?.collection_until;
  const now = new Date().getFullYear();
  return until ? Math.min(+until.slice(0, 4), now) : now;
}

/** The first year the fund ever collected for. */
function firstYear() {
  return Number(state.settings?.fund_start_on?.slice(0, 4)) || 2019;
}

/**
 * Every year from the fund's first to LATEST_SELECTABLE_YEAR, newest first.
 *
 * The range deliberately runs past today. Arrears are settled years after the
 * fact here -- one transfer in the workbook covers Dec 2021 to Nov 2022 -- and
 * the fund will outlast the dates in the current data, so the list must not
 * need editing every January. `selected` is always included, even if it falls
 * outside the range, so an existing row can never be silently re-dated.
 */
function yearOptions(selected) {
  const first = Math.min(firstYear(), selected || Infinity);
  const last = Math.max(LATEST_SELECTABLE_YEAR, latestYear(), selected || 0);
  const out = [];
  for (let y = last; y >= first; y--) {
    out.push(`<option value="${y}"${y === selected ? " selected" : ""}>${y}</option>`);
  }
  return out.join("");
}

function toast(message, kind = "") {
  const box = document.getElementById("toasts");
  const el = document.createElement("div");
  el.className = "toast " + kind;
  el.textContent = message;
  box.appendChild(el);
  setTimeout(() => el.remove(), kind === "bad" ? 6000 : 3500);
}

/** Supabase surfaces RLS denials as ordinary errors; make them readable. */
function fail(error, fallback = "Something went wrong.") {
  console.error(error);
  const msg = error?.message || fallback;
  if (/row-level security|violates row-level/i.test(msg)) {
    toast("You do not have permission to do that.", "bad");
  } else {
    toast(msg, "bad");
  }
}

function progressClass(pct) {
  if (pct >= 100) return "fill-ok";
  if (pct >= 50) return "fill-part";
  return "fill-low";
}

/** Renders the two-segment bar: approved solid, pending hatched on top of it. */
function barHtml(approved, pending, expected) {
  const total = Number(expected) || 0;
  const a = total ? Math.min(100, (Number(approved) / total) * 100) : 0;
  const p = total ? Math.min(100 - a, (Number(pending) / total) * 100) : 0;
  return `<div class="bar" role="img" aria-label="${Math.round(a)} percent paid">
    <i class="${progressClass(a)}" style="width:${a.toFixed(1)}%"></i>
    ${p > 0 ? `<i class="fill-pending" style="width:${p.toFixed(1)}%"></i>` : ""}
  </div>`;
}

function csvDownload(filename, rows) {
  const body = rows.map((r) => r.map((cell) => {
    const s = cell == null ? "" : String(cell);
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }).join(",")).join("\r\n");
  // The BOM makes Excel open UTF-8 correctly on a double click.
  const blob = new Blob(["﻿" + body], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// ---------------------------------------------------------------------------
// Session and chrome
// ---------------------------------------------------------------------------

const isAdmin = () => state.me?.role === "admin" && state.me?.status === "active";

async function loadSettings() {
  // public_settings is readable without a login but omits the bank account.
  const { data } = await db.from("public_settings").select("*").maybeSingle();
  if (data) state.settings = { ...state.settings, ...data };

  // Where to pay is for members, not for passers-by on the public page.
  if (state.session) {
    const { data: full } = await db.from("settings").select("bank_details").maybeSingle();
    if (full) state.settings = { ...state.settings, ...full };
  }

  const name = state.settings?.fund_name || "Welfare Fund";
  document.getElementById("fundName").textContent = name;
  document.title = name;
  const bank = state.session
    ? (state.settings?.bank_details ?? BANK_DETAILS_FALLBACK)
    : null;
  document.getElementById("footBank").textContent = bank || "";
}

async function loadMe() {
  if (!state.session) { state.me = null; return; }
  const { data, error } = await db.from("members").select("*")
    .eq("auth_user_id", state.session.user.id).maybeSingle();
  if (error) fail(error);
  state.me = data ?? null;
}

async function refreshPendingCount() {
  if (!isAdmin()) { state.pendingCount = 0; return; }
  const { count } = await db.from("payments").select("id", { count: "exact", head: true })
    .eq("status", "pending");
  state.pendingCount = count ?? 0;
}

/** True when the app is already running from the home screen. */
const installed = () =>
  window.matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;

function isOn(href) {
  const route = location.hash || "#/";
  return href === "#/" ? route === "#/" || route === "" : route.startsWith(href);
}

function renderNav() {
  // The destinations, shared by the desktop row and the phone bottom bar.
  const tabs = [{ href: "#/", label: "Fund", icon: ICON.fund }];
  if (state.session) {
    tabs.push({ href: "#/me", label: "Profile", icon: ICON.me });
    if (isAdmin()) {
      tabs.push({ href: "#/admin", label: "Admin", icon: ICON.admin, badge: state.pendingCount });
    }
  } else {
    tabs.push({ href: "#/login", label: "Sign in", icon: ICON.signin });
  }

  nav.innerHTML = tabs.map((t) =>
    `<a href="${t.href}" class="${isOn(t.href) ? "on" : ""}">${esc(t.label)}${
      t.badge ? ` (${t.badge})` : ""}</a>`).join("");

  tabbar.innerHTML = tabs.map((t) =>
    `<a href="${t.href}" class="${isOn(t.href) ? "on" : ""}"
        aria-current="${isOn(t.href) ? "page" : "false"}">
      ${t.icon}<span class="lbl">${esc(t.label)}</span>
      ${t.badge ? `<span class="dot">${t.badge}</span>` : ""}
    </a>`).join("");

  // Top right: install button, then either your own face or a sign-in link.
  const install = (state.installPrompt && !installed())
    ? `<button class="btn sm" data-action="install">Install</button>` : "";
  topbarEnd.innerHTML = state.me
    ? `${install}<a href="#/me" aria-label="My profile">${avatarHtml(state.me, 28, true)}</a>`
    : install;
}

// ---------------------------------------------------------------------------
// Install to home screen
// ---------------------------------------------------------------------------

window.addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();          // keep the browser's own mini-bar out of the way
  state.installPrompt = e;
  // Only the nav: a full re-render here would interrupt whatever page is
  // mid-load. The install card appears on the next navigation.
  renderNav();
});

window.addEventListener("appinstalled", () => {
  state.installPrompt = null;
  try { localStorage.setItem("installDismissed", "1"); } catch { /* private mode */ }
  renderNav();
  toast("Installed. Open it from your home screen.", "ok");
});

async function runInstall() {
  if (!state.installPrompt) return;
  state.installPrompt.prompt();
  const { outcome } = await state.installPrompt.userChoice;
  state.installPrompt = null;
  if (outcome !== "accepted") dismissInstall();
  renderNav();
  render();
}

function dismissInstall() {
  try { localStorage.setItem("installDismissed", "1"); } catch { /* ignore */ }
  render();
}

const installDismissed = () => {
  try { return localStorage.getItem("installDismissed") === "1"; } catch { return false; }
};

/** iOS has no beforeinstallprompt; Safari users add it by hand. */
const isIos = () => /iphone|ipad|ipod/i.test(navigator.userAgent);

function installCardHtml() {
  if (installed() || installDismissed()) return "";

  if (state.installPrompt) {
    return `<div class="banner info">
      <strong>Add the fund to your home screen</strong> so it opens like an app,
      full screen and one tap away.
      <div class="btn-row">
        <button class="btn sm primary" data-action="install">Install</button>
        <button class="btn sm" data-action="dismiss-install">Not now</button>
      </div>
    </div>`;
  }

  if (isIos()) {
    return `<div class="banner info">
      <strong>Add to your home screen</strong> — tap Share at the bottom of
      Safari, then <em>Add to Home Screen</em>.
      <div class="btn-row">
        <button class="btn sm" data-action="dismiss-install">Got it</button>
      </div>
    </div>`;
  }
  return "";
}

// ---------------------------------------------------------------------------
// View: public standings (the front page)
// ---------------------------------------------------------------------------

async function viewHome(token) {
  const [standings, summary] = await Promise.all([
    db.from("public_standings").select("*").order("sort_order"),
    db.from("fund_summary").select("*").maybeSingle(),
  ]);

  if (standings.error) {
    view.innerHTML = `<div class="banner bad">Could not load the member list.
      ${esc(standings.error.message)}</div>`;
    return;
  }

  const rows = standings.data ?? [];
  await loadAvatars(rows);
  const active = rows.filter((r) => r.status === "active");
  const inactive = rows.filter((r) => r.status !== "active");
  const s = summary.data ?? {};
  if (!fresh(token)) return;

  view.innerHTML = `
    <h1>Fund standing</h1>
    <p class="muted small">Every figure below counts approved payments only.
      Submitted-but-unreviewed amounts are shown separately as pending.</p>

    ${installCardHtml()}

    <div class="tiles">
      <div class="tile accent">
        <div class="k">Balance in hand</div>
        <div class="v num">${money(s.balance)}</div>
      </div>
      <div class="tile">
        <div class="k">Collected</div>
        <div class="v num">${money(s.collected)}</div>
      </div>
      <div class="tile">
        <div class="k">Paid out</div>
        <div class="v num">${money(s.disbursed_net)}</div>
      </div>
      <div class="tile ${Number(s.pending_count) ? "alert" : ""}">
        <div class="k">Pending review</div>
        <div class="v num">${plain(s.pending_count)}</div>
      </div>
    </div>

    ${state.settings?.collection_until ? `<div class="banner">
      Collection is closed as of <strong>${dateStr(state.settings.collection_until)}</strong>.
      No new months are being counted against anyone.
    </div>` : ""}

    ${Number(s.total_arrears) > 0 ? `<div class="banner">
      Outstanding across active members: <strong>${money(s.total_arrears)}</strong>.
    </div>` : ""}

    <div class="card">
      <div class="row-between">
        <h2>Active members <span class="dim small">(${active.length})</span></h2>
        <span class="small dim">${money((state.settings?.monthly_due ?? 500) * 12)} a year</span>
      </div>
      ${active.length ? active.map(memberRow).join("") : `<div class="empty">No active members.</div>`}
    </div>

    ${inactive.length ? `<div class="card">
      <h2>Past members <span class="dim small">(${inactive.length})</span></h2>
      ${inactive.map(memberRow).join("")}
    </div>` : ""}
  `;
}

function memberRow(r) {
  const pct = Number(r.progress_pct ?? 0);
  const arrears = Number(r.arrears ?? 0);
  const pending = Number(r.pending_total ?? 0);

  const tags = [];
  if (pending > 0) {
    tags.push(`<span class="pill warn">${r.pending_count} pending
      &middot; ${money(pending)}</span>`);
  }
  if (arrears === 0 && pct >= 100) tags.push(`<span class="pill ok">Up to date</span>`);
  else if (arrears > 0) tags.push(`<span class="pill ${pct >= 50 ? "" : "bad"}">${money(arrears)} behind</span>`);
  if (r.status !== "active") tags.push(`<span class="pill">Inactive</span>`);

  return `<div class="member">
    <div class="member-top">
      ${avatarHtml(r, 36)}
      <span class="name">${esc(r.display_name)}</span>
      <span class="member-nums num">${plain(r.approved_total)} / ${plain(r.expected_total)}</span>
    </div>
    <div style="margin:8px 0 6px">${barHtml(r.approved_total, r.pending_total, r.expected_total)}</div>
    <div class="row wrap" style="gap:6px">
      <span class="figs num">${pct}%</span>
      ${tags.join("")}
      ${r.last_period_covered ? `<span class="pill">Covered to ${esc(
        periodStr(+r.last_period_covered.slice(0, 4), +r.last_period_covered.slice(5, 7)))}</span>` : ""}
    </div>
  </div>`;
}

// ---------------------------------------------------------------------------
// View: sign in
// ---------------------------------------------------------------------------

function viewLogin() {
  view.innerHTML = `
    <h1>Sign in</h1>
    <p class="muted small">Use your name, exactly as it appears on the fund list.
      Accounts are created by the administrator — ask them if you do not have one.</p>
    <form class="card" id="loginForm">
      <div class="field">
        <label for="loginName">Your name</label>
        <input id="loginName" name="loginName" type="text" autocomplete="username"
               autocapitalize="words" placeholder="e.g. Dasanayaka" required>
      </div>
      <div class="field">
        <label for="password">Password</label>
        <input id="password" name="password" type="password"
               autocomplete="current-password" required>
      </div>
      <button class="btn primary block" type="submit">Sign in</button>
      <p class="hint" style="margin-top:12px">
        Forgotten it? An administrator can reset it for you.
      </p>
    </form>`;

  document.getElementById("loginForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = e.target.querySelector("button");
    const name = e.target.loginName.value.trim();
    const email = loginEmail(name);
    if (!email) return toast("Type your name.", "bad");

    btn.disabled = true; btn.textContent = "Signing in…";
    const { error } = await db.auth.signInWithPassword({
      email, password: e.target.password.value,
    });
    btn.disabled = false; btn.textContent = "Sign in";

    if (error) {
      // Supabase says "Invalid login credentials" either way; a wrong name and a
      // wrong password are indistinguishable, so do not guess which it was.
      return toast("That name and password do not match. Check the spelling of your name.", "bad");
    }
    location.hash = "#/me";
  });
}

function viewPassword() {
  const forced = mustChangePassword();
  view.innerHTML = `
    <h1>${forced ? "Choose your password" : "Change your password"}</h1>
    ${forced ? `<div class="banner">
      You are still on the starting password the administrator issued. Everyone
      in the fund can work that one out, so please replace it before you go on.
    </div>` : ""}
    <form class="card" id="pwForm">
      <div class="field">
        <label for="pw1">New password</label>
        <input id="pw1" type="password" autocomplete="new-password" minlength="8" required>
        <p class="hint">At least 8 characters. Do not reuse your name.</p>
      </div>
      <div class="field">
        <label for="pw2">Type it again</label>
        <input id="pw2" type="password" autocomplete="new-password" minlength="8" required>
      </div>
      <button class="btn primary block" type="submit">Save password</button>
    </form>`;

  document.getElementById("pwForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const pw = document.getElementById("pw1").value;
    const pw2 = document.getElementById("pw2").value;
    if (pw !== pw2) return toast("The two passwords do not match.", "bad");

    const name = state.me?.display_name ?? "";
    if (name && pw.toLowerCase().includes(name.toLowerCase())) {
      return toast("Please choose something that is not your own name.", "bad");
    }

    const btn = e.target.querySelector("button");
    btn.disabled = true; btn.textContent = "Saving…";
    // Clearing the flag in the same call is what lifts the forced redirect.
    const { error } = await db.auth.updateUser({
      password: pw, data: { must_change_password: false },
    });
    btn.disabled = false; btn.textContent = "Save password";
    if (error) return fail(error);

    const { data } = await db.auth.getSession();
    state.session = data.session;
    toast("Password saved. This is now yours alone.", "ok");
    location.hash = "#/me";
  });
}

// ---------------------------------------------------------------------------
// View: my profile
// ---------------------------------------------------------------------------

async function viewMe(token) {
  if (!state.session) { location.hash = "#/login"; return; }
  if (!state.me) {
    view.innerHTML = `<div class="banner bad">
      Your login is not linked to a member record yet. Ask an administrator to
      set your email on the roster, then sign out and in again.</div>`;
    return;
  }

  const [totals, payments] = await Promise.all([
    db.from("member_totals").select("*").eq("id", state.me.id).maybeSingle(),
    db.from("payments").select("*").eq("member_id", state.me.id)
      .order("period_year", { ascending: false })
      .order("period_month", { ascending: false })
      .order("submitted_at", { ascending: false }),
  ]);
  if (payments.error) return fail(payments.error);

  const t = totals.data ?? {};
  const rows = payments.data ?? [];
  const pending = rows.filter((r) => r.status === "pending");
  const arrears = Math.max(Number(t.expected_total ?? 0) - Number(t.approved_total ?? 0), 0);

  await loadAvatars([state.me]);
  if (!fresh(token)) return;

  view.innerHTML = `
    <div class="card">
      <div class="row" style="gap:13px">
        <label for="avatarFile" style="margin:0;cursor:pointer"
               title="Change your photo">${avatarHtml(state.me, 64, true)}</label>
        <div style="min-width:0">
          <h1 style="margin-bottom:3px">${esc(state.me.display_name)}</h1>
          <p class="muted small" style="margin:0">
            ${esc(state.me.role === "admin" ? "Administrator" : "Member")} &middot;
            joined ${dateStr(state.me.joined_on)}<br>
            ${money((t.monthly_due ?? state.settings?.monthly_due ?? 500) * 12)} a year
          </p>
        </div>
      </div>
      <div class="btn-row" style="margin-top:12px">
        <label class="btn sm" for="avatarFile" style="margin:0">
          ${state.me.avatar_path ? "Change photo" : "Add a photo"}</label>
        ${state.me.avatar_path
          ? `<button class="btn sm bad" data-action="remove-avatar">Remove</button>` : ""}
      </div>
      <input id="avatarFile" type="file" accept="image/*" class="sr-only">
      <p class="hint">Only fund members can see it. Shrunk on your phone before
        it is sent, so it costs almost no data.</p>
    </div>

    ${installCardHtml()}

    <div class="tiles">
      <div class="tile accent"><div class="k">Approved</div>
        <div class="v num">${money(t.approved_total)}</div></div>
      <div class="tile"><div class="k">Expected</div>
        <div class="v num">${money(t.expected_total)}</div></div>
      <div class="tile ${arrears > 0 ? "alert" : ""}"><div class="k">Outstanding</div>
        <div class="v num">${money(arrears)}</div></div>
      <div class="tile"><div class="k">Pending</div>
        <div class="v num">${money(t.pending_total)}</div></div>
    </div>

    <div class="card">
      ${barHtml(t.approved_total, t.pending_total, t.expected_total)}
      <p class="small muted" style="margin:8px 0 0">
        ${t.months_due ?? 0} months liable since the fund started.
        ${pending.length ? `<strong>${pending.length} submission${pending.length > 1 ? "s" : ""}
          awaiting review.</strong>` : ""}
      </p>
    </div>

    <div class="card">
      <h2>Record a payment</h2>
      <p class="small muted">This is submitted for approval. Your balance changes
        only once an administrator approves it.</p>
      <form id="payForm">
        <div class="fields-2">
          <div class="field">
            <label for="p_year">Credit to year</label>
            <select id="p_year">${yearOptions(latestYear())}</select>
          </div>
          <div class="field">
            <label for="p_month">Month</label>
            <select id="p_month">${
              MONTHS.map((m, i) => `<option value="${i + 1}">${m}</option>`).join("")
            }</select>
          </div>
        </div>
        <div class="fields-2">
          <div class="field">
            <label for="p_amount">Amount (${esc(currency())})</label>
            <input id="p_amount" type="number" min="1" step="1" inputmode="numeric"
                   value="${Number(t.monthly_due ?? state.settings?.monthly_due ?? 500)}" required>
          </div>
          <div class="field">
            <label for="p_paid_on">Paid on</label>
            <input id="p_paid_on" type="date" value="${new Date().toISOString().slice(0, 10)}">
          </div>
        </div>
        <div class="fields-2">
          <div class="field">
            <label for="p_method">Method</label>
            <select id="p_method">
              <option value="bank_transfer">Bank transfer</option>
              <option value="cash">Cash</option>
              <option value="cheque">Cheque</option>
              <option value="other">Other</option>
            </select>
          </div>
          <div class="field">
            <label for="p_reference">Reference</label>
            <input id="p_reference" type="text" maxlength="80" placeholder="Slip or transfer no.">
          </div>
        </div>
        <div class="field">
          <label for="p_receipt">Receipt image (optional)</label>
          <input id="p_receipt" type="file" accept="image/*,application/pdf">
          <p class="hint">Only you and the administrators can open it.</p>
        </div>
        <div class="field">
          <label for="p_note">Note (optional)</label>
          <textarea id="p_note" maxlength="300"
            placeholder="e.g. covers March to June arrears"></textarea>
        </div>
        <button class="btn primary block" type="submit">Submit for approval</button>
      </form>
    </div>

    <div class="card">
      <div class="row-between">
        <h2>My payments <span class="dim small">(${rows.length})</span></h2>
        <button class="btn sm" data-action="export-mine">Export CSV</button>
      </div>
      ${rows.length ? `<div class="scroll-x"><table>
        <thead><tr>
          <th>Period</th><th class="n">Amount</th><th>Status</th>
          <th>Paid on</th><th>Reference</th><th></th>
        </tr></thead>
        <tbody>${rows.map(myPaymentRow).join("")}</tbody>
      </table></div>` : `<div class="empty">Nothing recorded yet.</div>`}
    </div>

    <div class="card">
      <h2>Account</h2>
      <div class="btn-row">
        <a class="btn sm" href="#/password">Change password</a>
        <button class="btn sm" data-action="signout">Sign out</button>
      </div>
    </div>
  `;

  document.getElementById("payForm").addEventListener("submit", submitPayment);
  document.getElementById("avatarFile").addEventListener("change", uploadAvatar);
  // Default to the current month, or to December when the fund has stopped
  // collecting and the newest selectable year is a past one.
  document.getElementById("p_month").value = latestYear() < new Date().getFullYear()
    ? "12"
    : String(new Date().getMonth() + 1);
}

async function uploadAvatar(e) {
  const file = e.target.files[0];
  if (!file) return;
  if (!file.type.startsWith("image/")) return toast("Choose an image file.", "bad");

  toast("Preparing your photo…");
  try {
    const blob = await squareImage(file);
    const path = `${state.me.id}/${Date.now()}.jpg`;
    const up = await db.storage.from("avatars")
      .upload(path, blob, { contentType: "image/jpeg", upsert: true });
    if (up.error) throw up.error;

    const previous = state.me.avatar_path;
    const { error } = await db.from("members").update({ avatar_path: path })
      .eq("id", state.me.id);
    if (error) throw error;

    // Best effort: do not leave the old file behind, but do not fail on it.
    if (previous && previous !== path) {
      await db.storage.from("avatars").remove([previous]).catch(() => {});
    }

    state.avatars.delete(state.me.id);
    state.me.avatar_path = path;
    toast("Photo updated.", "ok");
    render();
  } catch (err) {
    fail(err, "Could not upload that photo.");
  }
}

async function removeAvatar() {
  const path = state.me?.avatar_path;
  if (!path) return;
  const { error } = await db.from("members").update({ avatar_path: null })
    .eq("id", state.me.id);
  if (error) return fail(error);
  await db.storage.from("avatars").remove([path]).catch(() => {});
  state.avatars.delete(state.me.id);
  state.me.avatar_path = null;
  toast("Photo removed.", "ok");
  render();
}

function statusPill(status) {
  const map = { approved: "ok", pending: "warn", rejected: "bad" };
  return `<span class="pill ${map[status] ?? ""}">${esc(status)}</span>`;
}

function myPaymentRow(p) {
  return `<tr>
    <td>${periodStr(p.period_year, p.period_month)}</td>
    <td class="n">${plain(p.amount)}</td>
    <td>${statusPill(p.status)}</td>
    <td>${dateStr(p.paid_on)}</td>
    <td class="mono">${esc(p.reference || "")}</td>
    <td class="right">${p.status === "pending"
      ? `<button class="btn sm bad" data-action="withdraw" data-id="${p.id}">Withdraw</button>`
      : (p.review_note ? `<span class="small dim" title="${esc(p.review_note)}">note</span>` : "")}</td>
  </tr>`;
}

async function submitPayment(e) {
  e.preventDefault();
  const btn = e.target.querySelector('button[type="submit"]');
  btn.disabled = true; btn.textContent = "Submitting…";
  try {
    const file = document.getElementById("p_receipt").files[0];
    let receipt_path = null;

    if (file) {
      if (file.size > 5 * 1024 * 1024) throw new Error("Receipt must be under 5 MB.");
      // Path must start with the member id: the storage policy keys off it.
      const ext = (file.name.split(".").pop() || "bin").toLowerCase().slice(0, 8);
      receipt_path = `${state.me.id}/${Date.now()}-${crypto.randomUUID().slice(0, 8)}.${ext}`;
      const up = await db.storage.from("receipts").upload(receipt_path, file,
        { contentType: file.type || "application/octet-stream" });
      if (up.error) throw up.error;
    }

    const { error } = await db.from("payments").insert({
      member_id: state.me.id,
      period_year: Number(document.getElementById("p_year").value),
      period_month: Number(document.getElementById("p_month").value),
      amount: Number(document.getElementById("p_amount").value),
      paid_on: document.getElementById("p_paid_on").value || null,
      method: document.getElementById("p_method").value,
      reference: document.getElementById("p_reference").value.trim() || null,
      note: document.getElementById("p_note").value.trim() || null,
      receipt_path,
    });
    if (error) throw error;

    toast("Submitted. An administrator will review it.", "ok");
    await render();
  } catch (err) {
    fail(err, "Could not submit the payment.");
    btn.disabled = false; btn.textContent = "Submit for approval";
  }
}

async function withdrawPayment(id) {
  if (!confirm("Withdraw this pending submission?")) return;
  const { error } = await db.from("payments").delete().eq("id", id);
  if (error) return fail(error);
  toast("Withdrawn.", "ok");
  render();
}

// ---------------------------------------------------------------------------
// View: admin
// ---------------------------------------------------------------------------

async function viewAdmin(token) {
  if (!state.session) { location.hash = "#/login"; return; }
  if (!isAdmin()) {
    view.innerHTML = `<div class="banner bad">Administrators only.</div>`;
    return;
  }

  const tab = (location.hash.split("/")[2] || "queue");
  const tabs = [["queue", "Approvals"], ["members", "Members"], ["grid", "Year grid"],
                ["audit", "Audit log"], ["export", "Export"]];

  view.innerHTML = `
    <h1>Administration</h1>
    <p class="muted small" style="margin-bottom:12px">
      Signed in as ${esc(state.me.display_name)}. These controls are
      administrators only.</p>
    <nav class="seg" aria-label="Admin sections">
      ${tabs.map(([k, label]) =>
        `<a class="${tab === k ? "on" : ""}" href="#/admin/${k}">${label}${
          k === "queue" && state.pendingCount ? ` (${state.pendingCount})` : ""}</a>`).join("")}
    </nav>
    <div id="adminBody"><div class="skeleton">Loading…</div></div>`;

  const body = document.getElementById("adminBody");
  if (tab === "queue") return adminQueue(body, token);
  if (tab === "members") return adminMembers(body, token);
  if (tab === "grid") return adminGrid(body, token);
  if (tab === "audit") return adminAudit(body, token);
  if (tab === "export") return adminExport(body, token);
}

async function adminQueue(box, token) {
  const { data, error } = await db.from("payments")
    .select("*, member:members!payments_member_id_fkey(id, display_name, avatar_path)")
    .eq("status", "pending")
    .order("submitted_at", { ascending: true });
  if (error) return fail(error);

  const rows = data ?? [];
  await loadAvatars(rows.map((r) => r.member).filter(Boolean));
  if (!fresh(token)) return;
  if (!rows.length) {
    box.innerHTML = `<div class="card"><div class="empty">
      Nothing waiting. Every submission has been reviewed.</div></div>`;
    return;
  }

  const total = rows.reduce((s, r) => s + Number(r.amount), 0);
  box.innerHTML = `
    <div class="banner">${rows.length} submission${rows.length > 1 ? "s" : ""}
      worth <strong>${money(total)}</strong> awaiting review.</div>
    ${rows.map(queueCard).join("")}`;
}

function queueCard(p) {
  return `<div class="card">
    <div class="row" style="align-items:flex-start">
      ${avatarHtml(p.member, 36)}
      <div style="min-width:0;flex:1">
        <div class="name" style="font-weight:620">${esc(p.member?.display_name ?? "Unknown")}</div>
        <div class="small muted">${periodStr(p.period_year, p.period_month)}
          &middot; ${esc(p.method.replace("_", " "))}
          &middot; paid ${dateStr(p.paid_on)}</div>
      </div>
      <div class="right" style="flex:none">
        <div class="num" style="font-weight:680;font-size:1.02rem">${money(p.amount)}</div>
        <div class="small dim">${dateStr(p.submitted_at.slice(0, 10))}</div>
      </div>
    </div>
    ${p.reference ? `<p class="small mono" style="margin:8px 0 0">Ref ${esc(p.reference)}</p>` : ""}
    ${p.note ? `<p class="small muted" style="margin:6px 0 0">${esc(p.note)}</p>` : ""}
    ${p.receipt_path ? `<p style="margin:8px 0 0">
      <button class="btn sm" data-action="receipt" data-path="${esc(p.receipt_path)}">
        View receipt</button></p>` : ""}
    <div class="field" style="margin:12px 0 10px">
      <label for="note-${p.id}">Reviewer note (optional)</label>
      <input id="note-${p.id}" type="text" maxlength="200" placeholder="Reason, or how it was verified">
    </div>
    <div class="btn-row">
      <button class="btn ok" data-action="approve" data-id="${p.id}">Approve</button>
      <button class="btn bad" data-action="reject" data-id="${p.id}">Reject</button>
    </div>
  </div>`;
}

async function review(id, approve) {
  const note = document.getElementById("note-" + id)?.value.trim() || null;
  if (!approve && !confirm("Reject this submission?")) return;
  const { error } = await db.rpc("review_payment", {
    p_payment_id: id, p_approve: approve, p_note: note,
  });
  if (error) return fail(error);
  toast(approve ? "Approved. Totals updated." : "Rejected.", approve ? "ok" : "");
  await refreshPendingCount();
  renderNav();
  render();
}

async function openReceipt(path) {
  const { data, error } = await db.storage.from("receipts").createSignedUrl(path, 120);
  if (error) return fail(error, "Could not open the receipt.");
  window.open(data.signedUrl, "_blank", "noopener");
}

async function adminMembers(box, token) {
  const { data, error } = await db.from("member_totals").select("*").order("sort_order");
  if (error) return fail(error);
  await loadAvatars(data ?? []);
  if (!fresh(token)) return;

  box.innerHTML = `
    <div class="card">
      <h2>Add a member to the roster</h2>
      <p class="small muted">This creates the roster row and reserves their login
        name. To let them in, create the matching user in Supabase &rarr;
        Authentication &rarr; Users using the login id shown below — the two link
        themselves.</p>
      <form id="addMember">
        <div class="fields-2">
          <div class="field"><label for="m_name">Name</label>
            <input id="m_name" required maxlength="60" autocomplete="off"></div>
          <div class="field"><label for="m_login">Login id</label>
            <input id="m_login" readonly tabindex="-1"
                   style="background:var(--surface-2);color:var(--ink-2)"
                   placeholder="filled in from the name"></div>
        </div>
        <div class="fields-2">
          <div class="field"><label for="m_joined">Joined on</label>
            <input id="m_joined" type="date" value="${new Date().toISOString().slice(0, 10)}"></div>
          <div class="field"><label for="m_due">Monthly due override</label>
            <input id="m_due" type="number" min="0" step="1" placeholder="blank = fund default"></div>
        </div>
        <button class="btn primary" type="submit">Add member</button>
      </form>
    </div>

    <div class="card">
      <h2>Roster <span class="dim small">(${(data ?? []).length})</span></h2>
      <div class="stack">${(data ?? []).map(memberAdminRow).join("")}</div>
    </div>`;

  const nameInput = document.getElementById("m_name");
  const loginInput = document.getElementById("m_login");
  nameInput.addEventListener("input", () => {
    loginInput.value = loginEmail(nameInput.value.trim());
  });

  document.getElementById("addMember").addEventListener("submit", async (e) => {
    e.preventDefault();
    const name = nameInput.value.trim();
    const email = loginEmail(name);
    if (!email) return toast("That name has no letters or digits in it.", "bad");

    const due = document.getElementById("m_due").value;
    const { error } = await db.from("members").insert({
      display_name: name,
      email,
      joined_on: document.getElementById("m_joined").value || null,
      monthly_due: due === "" ? null : Number(due),
      sort_order: ((data ?? []).at(-1)?.sort_order ?? 0) + 10,
    });
    if (error) return fail(error, "Could not add the member.");
    toast(`Added. Now create ${email} in Supabase Authentication.`, "ok");
    render();
  });
}

function memberAdminRow(m) {
  const arrears = Math.max(Number(m.expected_total) - Number(m.approved_total), 0);
  return `<details class="member-detail card" style="margin:0;box-shadow:none">
    <summary>
      <div class="member-top">
        ${avatarHtml(m, 36)}
        <span style="min-width:0">
          <span class="name">${esc(m.display_name)}</span>
          ${m.role === "admin" ? `<span class="pill brand">admin</span>` : ""}
          ${m.status !== "active" ? `<span class="pill">inactive</span>` : ""}
        </span>
        <span class="member-nums num" style="margin-right:14px">${
          plain(m.approved_total)} / ${plain(m.expected_total)}</span>
      </div>
      <div style="margin-top:8px">${barHtml(m.approved_total, m.pending_total, m.expected_total)}</div>
    </summary>
    <div style="margin-top:12px">
      <table>
        <tbody>
          <tr><th>Approved</th><td class="n">${money(m.approved_total)}</td></tr>
          <tr><th>Pending</th><td class="n">${money(m.pending_total)}</td></tr>
          <tr><th>Outstanding</th><td class="n">${money(arrears)}</td></tr>
          <tr><th>Months liable</th><td class="n">${plain(m.months_due)}</td></tr>
          <tr><th>Monthly due</th><td class="n">${money(m.monthly_due)}</td></tr>
        </tbody>
      </table>
      <div class="btn-row" style="margin-top:12px">
        <button class="btn sm" data-action="toggle-status" data-id="${m.id}"
          data-status="${m.status}">Mark ${m.status === "active" ? "inactive" : "active"}</button>
        <button class="btn sm" data-action="set-due" data-id="${m.id}"
          data-due="${m.monthly_due}">Change monthly due</button>
        <button class="btn sm" data-action="toggle-role" data-id="${m.id}"
          data-role="${m.role}">Make ${m.role === "admin" ? "member" : "admin"}</button>
        <a class="btn sm primary" href="#/admin/history/${m.id}">Add / edit payments</a>
      </div>
    </div>
  </details>`;
}

async function setStatus(id, current) {
  const next = current === "active" ? "inactive" : "active";
  const patch = { status: next };
  // Freezing the leaving date stops arrears accruing for someone who has left.
  if (next === "inactive") patch.left_on = new Date().toISOString().slice(0, 10);
  else patch.left_on = null;
  const { error } = await db.from("members").update(patch).eq("id", id);
  if (error) return fail(error);
  toast(`Marked ${next}.`, "ok");
  render();
}

async function setRole(id, current) {
  const next = current === "admin" ? "member" : "admin";
  if (!confirm(`Change this member's role to ${next}?`)) return;
  const { error } = await db.from("members").update({ role: next }).eq("id", id);
  if (error) return fail(error, "Could not change the role. You cannot change your own.");
  toast(`Role set to ${next}.`, "ok");
  render();
}

async function setDue(id, current) {
  const answer = prompt("Monthly due for this member (blank to use the fund default):", current ?? "");
  if (answer === null) return;
  const value = answer.trim() === "" ? null : Number(answer);
  if (value !== null && (!Number.isFinite(value) || value < 0)) {
    return toast("That is not a valid amount.", "bad");
  }
  const { error } = await db.from("members").update({ monthly_due: value }).eq("id", id);
  if (error) return fail(error);
  toast("Monthly due updated.", "ok");
  render();
}

async function adminHistory(box, memberId, token) {
  const [member, payments] = await Promise.all([
    db.from("members").select("display_name").eq("id", memberId).maybeSingle(),
    db.from("payments").select("*").eq("member_id", memberId)
      .order("period_year", { ascending: false })
      .order("period_month", { ascending: false }),
  ]);
  if (payments.error) return fail(payments.error);
  const rows = payments.data ?? [];

  if (!fresh(token)) return;
  const name = member.data?.display_name ?? "Member";
  const approved = rows.filter((p) => p.status === "approved")
    .reduce((s, p) => s + Number(p.amount), 0);

  if (!fresh(token)) return;
  box.innerHTML = `
    <div class="card">
      <div class="row-between">
        <h2>Record a payment for ${esc(name)}</h2>
        <a class="btn sm" href="#/admin/members">Back</a>
      </div>
      <p class="small muted">For money that reached you outside the app — cash in
        hand, a transfer you reconciled from the bank statement, or a correction
        to past history. ${esc(name)} does not have to submit anything: this is
        approved the moment you save it.</p>
      <form id="adminPayForm">
        <div class="fields-2">
          <div class="field">
            <label for="a_year">Credit to year</label>
            <select id="a_year">${yearOptions(latestYear())}</select>
          </div>
          <div class="field">
            <label for="a_month">Month</label>
            <select id="a_month">${
              MONTHS.map((m, i) => `<option value="${i + 1}">${m}</option>`).join("")}</select>
          </div>
        </div>
        <div class="fields-2">
          <div class="field">
            <label for="a_amount">Amount (${esc(currency())})</label>
            <input id="a_amount" type="number" min="1" step="1" inputmode="numeric"
                   value="${Number(state.settings?.monthly_due ?? 500)}" required>
          </div>
          <div class="field">
            <label for="a_paid_on">Paid on</label>
            <input id="a_paid_on" type="date">
          </div>
        </div>
        <div class="fields-2">
          <div class="field">
            <label for="a_method">Method</label>
            <select id="a_method">
              <option value="cash">Cash</option>
              <option value="bank_transfer">Bank transfer</option>
              <option value="cheque">Cheque</option>
              <option value="other">Other</option>
            </select>
          </div>
          <div class="field">
            <label for="a_reference">Reference</label>
            <input id="a_reference" type="text" maxlength="80" placeholder="Slip or transfer no.">
          </div>
        </div>
        <div class="field">
          <label for="a_note">Note</label>
          <input id="a_note" type="text" maxlength="300"
                 placeholder="e.g. paid in cash at the December meeting">
        </div>
        <button class="btn primary block" type="submit"
                data-member="${memberId}">Add to ${esc(name)}'s balance</button>
      </form>
    </div>

    <div class="card">
      <div class="row-between">
        <h2>${esc(name)} <span class="dim small">(${rows.length} rows)</span></h2>
        <span class="num small muted">${money(approved)} approved</span>
      </div>
      <p class="small muted">Every row here can be corrected. Changing an amount
        or removing a row moves the balance straight away, and both are written
        to the audit log.</p>
      ${rows.length ? `<div class="scroll-x"><table>
        <thead><tr><th>Period</th><th class="n">Amount</th><th>Status</th>
          <th>Paid on</th><th>Source</th><th>Note</th><th></th></tr></thead>
        <tbody>${rows.map((p) => `<tr>
          <td>${periodStr(p.period_year, p.period_month)}</td>
          <td class="n">${plain(p.amount)}</td>
          <td>${statusPill(p.status)}</td>
          <td>${dateStr(p.paid_on)}</td>
          <td class="small dim">${esc(p.source)}</td>
          <td class="small muted">${esc(p.note || p.review_note || "")}</td>
          <td class="right"><div class="btn-row" style="justify-content:flex-end;flex-wrap:nowrap">
            <button class="btn sm" data-action="edit-amount" data-id="${p.id}"
              data-amount="${p.amount}">Amount</button>
            ${p.status === "approved"
              ? `<button class="btn sm" data-action="unapprove" data-id="${p.id}">Undo</button>`
              : ""}
            <button class="btn sm bad" data-action="delete-payment" data-id="${p.id}">Delete</button>
          </div></td>
        </tr>`).join("")}</tbody>
      </table></div>` : `<div class="empty">No payments.</div>`}
    </div>`;

  document.getElementById("adminPayForm").addEventListener("submit", adminRecordPayment);
  document.getElementById("a_month").value = String(
    latestYear() < new Date().getFullYear() ? 12 : new Date().getMonth() + 1);
}

async function adminRecordPayment(e) {
  e.preventDefault();
  const btn = e.target.querySelector('button[type="submit"]');
  const memberId = btn.dataset.member;
  btn.disabled = true;
  const label = btn.textContent;
  btn.textContent = "Saving…";

  const { error } = await db.rpc("admin_record_payment", {
    p_member_id: memberId,
    p_year: Number(document.getElementById("a_year").value),
    p_month: Number(document.getElementById("a_month").value),
    p_amount: Number(document.getElementById("a_amount").value),
    p_paid_on: document.getElementById("a_paid_on").value || null,
    p_method: document.getElementById("a_method").value,
    p_reference: document.getElementById("a_reference").value.trim() || null,
    p_note: document.getElementById("a_note").value.trim() || null,
  });

  btn.disabled = false;
  btn.textContent = label;
  if (error) return fail(error, "Could not record the payment.");
  toast("Added and approved. The balance has moved.", "ok");
  render();
}

async function editAmount(id, current) {
  const answer = prompt(`New amount in ${currency()}:`, current);
  if (answer === null) return;
  const value = Number(answer);
  if (!Number.isFinite(value) || value <= 0) {
    return toast("That is not a valid amount.", "bad");
  }
  const { error } = await db.from("payments").update({ amount: value }).eq("id", id);
  if (error) return fail(error, "Could not change the amount.");
  toast("Amount updated.", "ok");
  render();
}

async function deletePayment(id) {
  if (!confirm("Delete this payment row for good? The balance drops by its amount and this cannot be undone.")) return;
  const { error } = await db.from("payments").delete().eq("id", id);
  if (error) return fail(error, "Could not delete the payment.");
  toast("Deleted.", "ok");
  await refreshPendingCount();
  renderNav();
  render();
}

async function unapprove(id) {
  if (!confirm("Send this approved payment back to pending? It stops counting towards totals until approved again.")) return;
  const { error } = await db.from("payments")
    .update({ status: "pending", review_note: null }).eq("id", id);
  if (error) return fail(error);
  toast("Returned to pending.", "ok");
  await refreshPendingCount();
  renderNav();
  render();
}

/** The workbook's own layout: members down, months across, for one year. */
async function adminGrid(box, token) {
  const year = Number(location.hash.split("/")[3]) || latestYear();
  const [members, payments] = await Promise.all([
    db.from("members").select("id, display_name, status, sort_order").order("sort_order"),
    db.from("payments").select("member_id, period_month, amount, status")
      .eq("period_year", year),
  ]);
  if (payments.error) return fail(payments.error);

  const cells = new Map();   // `${member}:${month}` -> {approved, pending}
  for (const p of payments.data ?? []) {
    const key = `${p.member_id}:${p.period_month}`;
    const cell = cells.get(key) ?? { approved: 0, pending: 0 };
    if (p.status === "approved") cell.approved += Number(p.amount);
    if (p.status === "pending") cell.pending += Number(p.amount);
    cells.set(key, cell);
  }

  const people = (members.data ?? []).filter((m) =>
    m.status === "active" || (payments.data ?? []).some((p) => p.member_id === m.id));

  const colTotal = (month) => people.reduce((s, m) =>
    s + (cells.get(`${m.id}:${month}`)?.approved ?? 0), 0);

  if (!fresh(token)) return;
  box.innerHTML = `
    <div class="card">
      <div class="row-between" style="margin-bottom:10px">
        <h2>Year grid</h2>
        <select id="gridYear" style="width:auto">${yearOptions(year)}</select>
      </div>
      <div class="scroll-x"><table>
        <thead><tr><th>Member</th>
          ${MONTHS_SHORT.map((m) => `<th class="n">${m}</th>`).join("")}
          <th class="n">Total</th></tr></thead>
        <tbody>
          ${people.map((m) => {
            let total = 0;
            const tds = MONTHS_SHORT.map((_, i) => {
              const cell = cells.get(`${m.id}:${i + 1}`);
              total += cell?.approved ?? 0;
              if (cell?.approved) return `<td class="grid-cell paid">${plain(cell.approved)}</td>`;
              if (cell?.pending) return `<td class="grid-cell pend" title="pending">${plain(cell.pending)}</td>`;
              return `<td class="grid-cell miss">&middot;</td>`;
            }).join("");
            return `<tr><td>${esc(m.display_name)}</td>${tds}
              <td class="n" style="font-weight:650">${plain(total)}</td></tr>`;
          }).join("")}
          <tr><th>Total</th>
            ${MONTHS_SHORT.map((_, i) => `<td class="n" style="font-weight:650">${plain(colTotal(i + 1))}</td>`).join("")}
            <td class="n" style="font-weight:700">${plain(
              MONTHS_SHORT.reduce((s, _, i) => s + colTotal(i + 1), 0))}</td></tr>
        </tbody>
      </table></div>
      <p class="hint">Green is approved, amber is pending. Every total is summed
        from the rows themselves, across all members shown.</p>
    </div>`;

  document.getElementById("gridYear").addEventListener("change", (e) => {
    location.hash = `#/admin/grid/${e.target.value}`;
  });
}

async function adminAudit(box, token) {
  const { data, error } = await db.from("audit_log").select("*")
    .order("at", { ascending: false }).limit(200);
  if (error) return fail(error);
  const rows = data ?? [];
  if (!fresh(token)) return;

  box.innerHTML = `
    <div class="card">
      <h2>Audit log <span class="dim small">(latest ${rows.length})</span></h2>
      <p class="small muted">Written by the database itself on every insert,
        update and delete, so it cannot be bypassed by the app.</p>
      ${rows.length ? `<div class="scroll-x"><table>
        <thead><tr><th>When</th><th>Who</th><th>Action</th><th>What</th><th class="n">Amount</th></tr></thead>
        <tbody>${rows.map((r) => `<tr>
          <td class="small">${new Date(r.at).toLocaleString("en-GB",
            { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</td>
          <td>${esc(r.actor_label || "system")}</td>
          <td>${statusPill(r.action)}</td>
          <td class="small dim">${esc(r.entity)}</td>
          <td class="n">${r.after?.amount ? plain(r.after.amount) : ""}</td>
        </tr>`).join("")}</tbody>
      </table></div>` : `<div class="empty">Nothing logged yet.</div>`}
    </div>`;
}

async function adminExport(box, token) {
  box.innerHTML = `
    <div class="card">
      <h2>Export</h2>
      <p class="small muted">CSV opens directly in Excel. Take one before any
        bulk change -- it is your backup and your reconciliation trail.</p>
      <div class="btn-row">
        <button class="btn primary" data-action="export-payments">All payments</button>
        <button class="btn" data-action="export-standings">Member standings</button>
        <button class="btn" data-action="export-grid">Year grid (workbook layout)</button>
        <button class="btn" data-action="export-audit">Audit log</button>
      </div>
    </div>`;
}

async function exportPayments() {
  const { data, error } = await db.from("payments")
    .select("*, member:members!payments_member_id_fkey(display_name)")
    .order("period_year").order("period_month");
  if (error) return fail(error);
  const rows = [["Member", "Year", "Month", "Amount", "Status", "Paid on", "Method",
    "Reference", "Note", "Source", "Submitted at", "Reviewed at", "Review note"]];
  for (const p of data ?? []) {
    rows.push([p.member?.display_name, p.period_year, MONTHS[p.period_month - 1], p.amount,
      p.status, p.paid_on, p.method, p.reference, p.note, p.source,
      p.submitted_at, p.reviewed_at, p.review_note]);
  }
  csvDownload(`welfare-fund-payments-${new Date().toISOString().slice(0, 10)}.csv`, rows);
}

async function exportStandings() {
  const { data, error } = await db.from("public_standings").select("*").order("sort_order");
  if (error) return fail(error);
  const rows = [["Member", "Status", "Monthly due", "Months liable", "Expected",
    "Approved", "Pending", "Arrears", "Progress %", "Covered to"]];
  for (const r of data ?? []) {
    rows.push([r.display_name, r.status, r.monthly_due, r.months_due, r.expected_total,
      r.approved_total, r.pending_total, r.arrears, r.progress_pct, r.last_period_covered]);
  }
  csvDownload(`welfare-fund-standings-${new Date().toISOString().slice(0, 10)}.csv`, rows);
}

/** Rebuilds the original workbook shape, one block per year, for reconciliation. */
async function exportGrid() {
  const [members, payments] = await Promise.all([
    db.from("members").select("id, display_name, sort_order").order("sort_order"),
    db.from("payments").select("member_id, period_year, period_month, amount")
      .eq("status", "approved"),
  ]);
  if (payments.error) return fail(payments.error);

  const byYear = new Map();
  for (const p of payments.data ?? []) {
    if (!byYear.has(p.period_year)) byYear.set(p.period_year, new Map());
    const key = `${p.member_id}:${p.period_month}`;
    const m = byYear.get(p.period_year);
    m.set(key, (m.get(key) ?? 0) + Number(p.amount));
  }

  const rows = [];
  for (const year of [...byYear.keys()].sort((a, b) => b - a)) {
    const cells = byYear.get(year);
    rows.push([`Year ${year}`]);
    rows.push(["Names", ...MONTHS, "Total"]);
    const colTotals = new Array(12).fill(0);
    for (const m of members.data ?? []) {
      const vals = MONTHS.map((_, i) => cells.get(`${m.id}:${i + 1}`) ?? "");
      if (!vals.some((v) => v !== "")) continue;
      vals.forEach((v, i) => { colTotals[i] += Number(v) || 0; });
      rows.push([m.display_name, ...vals, vals.reduce((s, v) => s + (Number(v) || 0), 0)]);
    }
    rows.push(["Total", ...colTotals, colTotals.reduce((a, b) => a + b, 0)]);
    rows.push([]);
  }
  csvDownload(`welfare-fund-grid-${new Date().toISOString().slice(0, 10)}.csv`, rows);
}

async function exportAudit() {
  const { data, error } = await db.from("audit_log").select("*").order("at", { ascending: false });
  if (error) return fail(error);
  const rows = [["When", "Who", "Action", "Entity", "Entity id", "Amount after", "Status after"]];
  for (const r of data ?? []) {
    rows.push([r.at, r.actor_label, r.action, r.entity, r.entity_id,
      r.after?.amount ?? "", r.after?.status ?? ""]);
  }
  csvDownload(`welfare-fund-audit-${new Date().toISOString().slice(0, 10)}.csv`, rows);
}

async function exportMine() {
  const { data, error } = await db.from("payments").select("*")
    .eq("member_id", state.me.id).order("period_year").order("period_month");
  if (error) return fail(error);
  const rows = [["Year", "Month", "Amount", "Status", "Paid on", "Method", "Reference", "Note"]];
  for (const p of data ?? []) {
    rows.push([p.period_year, MONTHS[p.period_month - 1], p.amount, p.status,
      p.paid_on, p.method, p.reference, p.note]);
  }
  csvDownload(`my-payments-${new Date().toISOString().slice(0, 10)}.csv`, rows);
}

// ---------------------------------------------------------------------------
// Router
// ---------------------------------------------------------------------------

// Every render gets a number. A view that awaits a query and comes back to
// find the number has moved on must not paint: the DOM it was going to write
// into has already been replaced, so it would both lose the newer page and
// crash looking up elements that are no longer there.
let renderSeq = 0;
const fresh = (token) => token === renderSeq;

async function render() {
  const token = ++renderSeq;
  renderNav();
  const parts = (location.hash || "#/").split("/");
  const route = parts[1] || "";

  try {
    if (!CONFIGURED) {
      view.innerHTML = `<div class="banner bad">
        <strong>Not configured.</strong> Put your Supabase project URL and anon key
        in <code>web/config.js</code>, then reload.</div>`;
      return;
    }
    if (route === "login") return viewLogin();
    if (route === "password") return viewPassword();

    // Anyone still on the issued starting password goes nowhere else first.
    // The public page stays open: it needs no login at all.
    if (state.session && mustChangePassword() && route !== "") {
      location.hash = "#/password";
      return;
    }
    if (route === "me") return await viewMe(token);
    if (route === "admin") {
      if (parts[2] === "history") {
        await viewAdmin(token);
        if (!fresh(token)) return;
        return adminHistory(document.getElementById("adminBody"), parts[3], token);
      }
      return await viewAdmin(token);
    }
    return await viewHome(token);
  } catch (err) {
    if (!fresh(token)) return;           // the page moved on; the error is moot
    fail(err, "Could not render this page.");
    view.innerHTML = `<div class="banner bad">Something went wrong loading this page.</div>`;
  }
}

// One delegated listener for every button in every view.
document.addEventListener("click", async (e) => {
  const el = e.target.closest("[data-action]");
  if (!el) return;
  const { action, id, path, status, role, due, amount } = el.dataset;

  const handlers = {
    signout: async () => { await db.auth.signOut(); location.hash = "#/"; },
    withdraw: () => withdrawPayment(id),
    approve: () => review(id, true),
    reject: () => review(id, false),
    unapprove: () => unapprove(id),
    "edit-amount": () => editAmount(id, amount),
    "delete-payment": () => deletePayment(id),
    "remove-avatar": () => removeAvatar(),
    install: () => runInstall(),
    "dismiss-install": () => dismissInstall(),
    receipt: () => openReceipt(path),
    "toggle-status": () => setStatus(id, status),
    "toggle-role": () => setRole(id, role),
    "set-due": () => setDue(id, due),
    "export-payments": exportPayments,
    "export-standings": exportStandings,
    "export-grid": exportGrid,
    "export-audit": exportAudit,
    "export-mine": exportMine,
  };
  if (handlers[action]) {
    e.preventDefault();
    await handlers[action]();
  }
});

window.addEventListener("hashchange", () => { render(); view.focus(); });

// Supabase invokes this callback while holding its internal auth lock, and any
// query made from inside it needs that same lock to read the session. Awaiting
// one here deadlocks: the page sits on "Loading…" forever. So record the
// session synchronously and do the actual work in a later task, once the lock
// has been released.
let lastUserId;
let booted = false;
let reloadQueued = false;

/** Reload everything that depends on who is signed in, then draw. */
async function refreshAll() {
  reloadQueued = false;
  state.avatars.clear();              // signed URLs belong to the old session
  await loadSettings();               // bank details appear on sign-in, go on sign-out
  await loadMe();
  await refreshPendingCount();
  await render();
}

db.auth.onAuthStateChange((event, session) => {
  state.session = session;
  const uid = session?.user?.id ?? null;
  const changed = uid !== lastUserId;
  lastUserId = uid;

  // Supabase emits INITIAL_SESSION on load and TOKEN_REFRESHED roughly hourly.
  // Reloading on those once we are already up just refetches what we have and
  // interrupts whatever the member is reading.
  if (booted && !changed && event !== "USER_UPDATED") return;

  // Supabase can emit two events in the same tick on a cold load. Mark the
  // reload as booked synchronously, or both fire one and the whole startup
  // runs twice.
  booted = true;
  if (reloadQueued) return;
  reloadQueued = true;
  setTimeout(refreshAll, 0);
});

(async function start() {
  if (!CONFIGURED) {
    await render();
    return;
  }

  // INITIAL_SESSION normally arrives on its own and does the first load. If it
  // does not, do it here rather than leaving the page on "Loading…".
  setTimeout(() => { if (!booted) refreshAll(); }, 1500);

  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("sw.js").catch(() => { /* offline shell is optional */ });
  }
})();
