import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { getAuth, signInAnonymously, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import {
  getFirestore,
  collection,
  doc,
  setDoc,
  getDoc,
  onSnapshot,
  query,
  orderBy
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import { getDatabase, ref, set } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-database.js";
import { firebaseConfig, COMMAND_TYPES } from "./firebase-config.js";

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);
const rtdb = getDatabase(app);

const STORAGE_KEY = "fg_web_parent_profile_v1";
const $ = (id) => document.getElementById(id);

let profile = loadProfile();
let children = [];
let selectedChildId = "";
let allApps = [];
let unsubChildren = null;
let unsubNotes = null;
let unsubApps = null;
let map = null;
let childMarkers = {};
let noteMarkers = [];

function loadProfile() {
  try { return JSON.parse(localStorage.getItem(STORAGE_KEY) || "null"); }
  catch { return null; }
}

function saveProfile(p) {
  profile = p;
  localStorage.setItem(STORAGE_KEY, JSON.stringify(p));
}

function genId() {
  if (crypto && crypto.randomUUID) return crypto.randomUUID();
  return "id-" + Date.now() + "-" + Math.random().toString(16).slice(2);
}

function toast(msg) {
  const el = $("toast");
  el.textContent = msg;
  el.classList.remove("hidden");
  clearTimeout(window.__toastTimer);
  window.__toastTimer = setTimeout(() => el.classList.add("hidden"), 3000);
}

function fmtTime(ms) {
  if (!ms) return "Chưa rõ";
  try { return new Date(Number(ms)).toLocaleString("vi-VN"); }
  catch { return String(ms); }
}

function getLat(d) {
  const v = d.lastLat ?? d.latitude ?? d.lat ?? 0;
  return Number(v) || 0;
}
function getLng(d) {
  const v = d.lastLng ?? d.longitude ?? d.lng ?? 0;
  return Number(v) || 0;
}
function getBattery(d) {
  const v = d.batteryLevel ?? d.batteryPercent ?? d.battery;
  return v !== undefined && v !== null ? `${v}%` : "--";
}
function getLastSeen(d) {
  return d.lastSeenMs ?? d.updatedAtMs ?? d.lastLocationTimeMs ?? d.lastUpdateMs ?? 0;
}

async function sendCommand(childId, type, payload = {}) {
  if (!profile || !childId) {
    toast("Chưa chọn máy con.");
    return;
  }
  const commandId = genId();
  const now = Date.now();
  const cmdRef = doc(db, "families", profile.familyId, "devices", childId, "commands", commandId);
  await setDoc(cmdRef, {
    commandId,
    type,
    status: "PENDING",
    issuedByParentId: profile.deviceId,
    issuedByParentName: profile.displayName,
    payload,
    createdAtMs: now,
    expiresAtMs: now + 24 * 60 * 60 * 1000
  });
}

function initMapIfNeeded() {
  if (map) {
    setTimeout(() => map.invalidateSize(), 150);
    return;
  }
  map = L.map("map").setView([10.7769, 106.7009], 13);
  L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution: "&copy; OpenStreetMap"
  }).addTo(map);
  map.on("click", (e) => {
    $("inNoteLat").value = e.latlng.lat.toFixed(6);
    $("inNoteLng").value = e.latlng.lng.toFixed(6);
    toast("Đã lấy tọa độ điểm chạm trên bản đồ.");
  });
}

function renderMarkers() {
  if (!map) return;
  Object.values(childMarkers).forEach((m) => map.removeLayer(m));
  childMarkers = {};
  children.forEach((c) => {
    const lat = getLat(c);
    const lng = getLng(c);
    if (!lat && !lng) return;
    const color = c.markerColor || c.colorHex || "#2563eb";
    const m = L.circleMarker([lat, lng], {
      radius: 10,
      color: "#ffffff",
      weight: 3,
      fillColor: color,
      fillOpacity: 0.95
    }).addTo(map);
    m.bindPopup(
      `<b>${c.displayName || c.deviceId}</b><br/>Pin: ${getBattery(c)}<br/>Cập nhật: ${fmtTime(getLastSeen(c))}<br/>` +
      `<a href="https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}" target="_blank">Mở Google Maps chỉ đường</a>`
    );
    childMarkers[c.deviceId] = m;
  });
  focusSelectedChildOnMap();
}

function focusSelectedChildOnMap() {
  if (!map || !selectedChildId) return;
  const c = children.find((x) => x.deviceId === selectedChildId);
  if (!c) return;
  const lat = getLat(c);
  const lng = getLng(c);
  if (lat || lng) {
    map.setView([lat, lng], 16);
    if (childMarkers[c.deviceId]) childMarkers[c.deviceId].openPopup();
  }
}

function updateSelectedChildUI() {
  const c = children.find((x) => x.deviceId === selectedChildId);
  if (!c) {
    $("childStatusBadge").textContent = "Chưa có máy con";
    $("childMeta").textContent = "Hãy cài FamilyGuard lên máy con cùng Mã nhóm.";
    return;
  }
  const lat = getLat(c);
  const lng = getLng(c);
  $("childStatusBadge").textContent = `Pin ${getBattery(c)}`;
  $("childMeta").textContent =
    `Cập nhật: ${fmtTime(getLastSeen(c))}` +
    (lat || lng ? ` • Tọa độ: ${lat.toFixed(5)}, ${lng.toFixed(5)}` : " • Chưa có GPS");
  focusSelectedChildOnMap();
  subscribeApps(selectedChildId);
}

function subscribeApps(childId) {
  if (unsubApps) { unsubApps(); unsubApps = null; }
  if (!profile || !childId) return;
  const q = query(
    collection(db, "families", profile.familyId, "devices", childId, "apps"),
    orderBy("appName", "asc")
  );
  unsubApps = onSnapshot(q, (snap) => {
    allApps = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    renderApps();
  }, (err) => {
    $("appsContainer").innerHTML = `<div class="muted">Lỗi tải danh sách ứng dụng: ${err.message}</div>`;
  });
}

function renderApps() {
  const kw = ($("inSearchApp").value || "").trim().toLowerCase();
  const list = allApps.filter((a) =>
    !kw || (a.appName || "").toLowerCase().includes(kw) || (a.packageName || "").toLowerCase().includes(kw)
  );
  const box = $("appsContainer");
  if (!list.length) {
    box.innerHTML = `<div class="muted">Không có ứng dụng nào. Bấm "Quét lại DS app" để đồng bộ.</div>`;
    return;
  }
  box.innerHTML = "";
  list.forEach((a) => {
    const pkg = a.packageName || a.id;
    const name = a.appName || pkg;
    const isProtected = !!a.isProtected;
    const isSuspended = !!a.isSuspended;
    const limitMin = Number(a.dailyLimitMinutes || 0);

    const row = document.createElement("div");
    row.className = "app-item";
    row.innerHTML = `
      <div class="app-head">
        <div>
          <strong>${name}${isProtected ? " (Hệ thống)" : ""}</strong>
          <div class="muted">${pkg}</div>
          <div class="muted">${limitMin > 0 ? `Giới hạn: ${limitMin} phút/ngày` : "Không giới hạn giờ"}</div>
        </div>
        <label class="switch-wrap">
          <input type="checkbox" class="sw-app" ${!isSuspended ? "checked" : ""} ${isProtected ? "disabled" : ""} />
          ${isSuspended ? "Đang khóa" : "Cho dùng"}
        </label>
      </div>
      <div class="row">
        <button class="btn btn-secondary btn-sm btn-limit" ${isProtected ? "disabled" : ""}>Đặt giới hạn phút</button>
        <button class="btn btn-danger btn-sm btn-uninst" ${isProtected ? "disabled" : ""}>Gỡ từ xa</button>
      </div>
    `;

    row.querySelector(".sw-app").addEventListener("change", async (e) => {
      const allow = e.target.checked;
      await sendCommand(selectedChildId, COMMAND_TYPES.SET_APP_SUSPENDED, {
        packageName: pkg,
        suspended: !allow
      });
      toast(`${allow ? "Đã gửi lệnh mở" : "Đã gửi lệnh khóa"} ${name}`);
    });

    row.querySelector(".btn-limit").addEventListener("click", async () => {
      const val = prompt(`Nhập số phút/ngày cho ${name} (0 = bỏ giới hạn):`, String(limitMin));
      if (val === null) return;
      const mins = Math.max(0, parseInt(val, 10) || 0);
      await sendCommand(selectedChildId, COMMAND_TYPES.SET_APP_TIME_LIMIT, {
        packageName: pkg,
        dailyLimitMinutes: mins
      });
      toast(`Đã đặt giới hạn ${mins} phút/ngày cho ${name}`);
    });

    row.querySelector(".btn-uninst").addEventListener("click", async () => {
      if (!confirm(`Gửi lệnh gỡ từ xa ứng dụng "${name}" trên máy con?`)) return;
      await sendCommand(selectedChildId, COMMAND_TYPES.UNINSTALL_REMOTE_APP, { packageName: pkg });
      toast(`Đã gửi lệnh gỡ ${name}`);
    });

    box.appendChild(row);
  });
}

async function loadLogs() {
  if (!profile || !selectedChildId) return;
  const dayKey = $("inLogDate").value;
  if (!dayKey) return;
  const box = $("logsContainer");
  box.innerHTML = `<div class="muted">Đang tải nhật ký ngày ${dayKey}...</div>`;
  try {
    const snap = await getDoc(doc(db, "families", profile.familyId, "devices", selectedChildId, "logs", dayKey));
    if (!snap.exists()) {
      box.innerHTML = `<div class="muted">Chưa có dữ liệu nhật ký cho ngày ${dayKey}.</div>`;
      return;
    }
    const data = snap.data();
    box.innerHTML = "";
    Object.entries(data).forEach(([k, v]) => {
      const sec = document.createElement("div");
      sec.style.marginBottom = "12px";
      const valText = typeof v === "object" ? JSON.stringify(v, null, 2) : (k.endsWith("Ms") ? fmtTime(v) : String(v));
      sec.innerHTML = `<strong style="font-size:13px;">${k}</strong><div class="log-box">${valText.replace(/</g, "&lt;")}</div>`;
      box.appendChild(sec);
    });
  } catch (err) {
    box.innerHTML = `<div class="muted">Lỗi đọc nhật ký: ${err.message}</div>`;
  }
}

function startListeners() {
  $("loginView").classList.add("hidden");
  $("mainView").classList.remove("hidden");
  $("tabbar").classList.remove("hidden");
  $("btnLogout").classList.remove("hidden");
  $("headerSub").textContent = `PHỤ HUYNH: ${profile.displayName} • Nhóm: ${profile.familyId}`;

  initMapIfNeeded();
  const today = new Date();
  const yyyy = today.getFullYear();
  const mm = String(today.getMonth() + 1).padStart(2, "0");
  const dd = String(today.getDate()).padStart(2, "0");
  $("inLogDate").value = `${yyyy}-${mm}-${dd}`;

  if (unsubChildren) unsubChildren();
  unsubChildren = onSnapshot(collection(db, "families", profile.familyId, "devices"), (snap) => {
    children = snap.docs
      .map((d) => ({ deviceId: d.id, ...d.data() }))
      .sort((a, b) => (a.displayName || "").localeCompare(b.displayName || ""));
    const sel = $("childSelect");
    sel.innerHTML = "";
    if (!children.length) {
      sel.innerHTML = `<option value="">Chưa có máy con nào kết nối</option>`;
      selectedChildId = "";
    } else {
      children.forEach((c) => {
        const opt = document.createElement("option");
        opt.value = c.deviceId;
        opt.textContent = `${c.displayName || c.deviceId} (${getBattery(c)})`;
        sel.appendChild(opt);
      });
      if (!children.some((c) => c.deviceId === selectedChildId)) {
        selectedChildId = children[0].deviceId;
      }
      sel.value = selectedChildId;
    }
    renderMarkers();
    updateSelectedChildUI();
  }, (err) => {
    toast("Lỗi kết nối Firestore: " + err.message);
  });

  if (unsubNotes) unsubNotes();
  unsubNotes = onSnapshot(collection(db, "families", profile.familyId, "map_notes"), (snap) => {
    noteMarkers.forEach((m) => map && map.removeLayer(m));
    noteMarkers = [];
    const notes = snap.docs.map((d) => ({ noteId: d.id, ...d.data() }));
    const listEl = $("notesList");
    if (!notes.length) {
      listEl.textContent = "Chưa có ghi chú bản đồ nào.";
      return;
    }
    listEl.innerHTML = notes.map((n) => {
      const lat = Number(n.latitude ?? n.lat ?? 0);
      const lng = Number(n.longitude ?? n.lng ?? 0);
      const title = n.title || n.note || n.label || "Ghi chú";
      if (map && (lat || lng)) {
        const mk = L.marker([lat, lng]).addTo(map).bindPopup(`<b>${title}</b><br/>${n.createdBy || ""}`);
        noteMarkers.push(mk);
      }
      return `• <b>${title}</b> (${lat.toFixed(5)}, ${lng.toFixed(5)})`;
    }).join("<br/>");
  });
}

// SU KIEN GIAO DIEN
$("btnLogin").addEventListener("click", async () => {
  const joinKey = $("inKey").value.trim();
  const familyId = $("inFamily").value.trim();
  const displayName = $("inParentName").value.trim() || "Me-iPhone";
  const statusEl = $("loginStatus");
  if (!joinKey || !familyId) {
    statusEl.textContent = "Vui lòng nhập đầy đủ Private Key và Mã nhóm gia đình.";
    return;
  }
  statusEl.textContent = "Đang xác thực Firebase Anonymous...";
  try {
    const cred = auth.currentUser ? { user: auth.currentUser } : await signInAnonymously(auth);
    const uid = cred.user.uid;
    const deviceId = (profile && profile.deviceId) || ("web_parent_" + uid.slice(0, 10));
    const memberData = {
      uid,
      role: "PARENT",
      joinKey,
      deviceId,
      displayName,
      platform: "WEB_IOS",
      joinedAtMs: Date.now()
    };
    await setDoc(doc(db, "families", familyId, "members", uid), memberData, { merge: true });
    try {
      await set(ref(rtdb, `families/${familyId}/members/${uid}`), {
        role: "PARENT",
        joinKey,
        deviceId,
        displayName
      });
    } catch (e) {
      console.warn("RTDB member write warning:", e);
    }
    try {
      await setDoc(doc(db, "families", familyId, "parents", deviceId), {
        deviceId,
        displayName,
        uid,
        platform: "WEB_IOS",
        updatedAtMs: Date.now()
      }, { merge: true });
    } catch (e) {
      console.warn("Parent doc write warning:", e);
    }
    saveProfile({ familyId, deviceId, displayName, uid });
    statusEl.textContent = "";
    toast("Kích hoạt MÁY CHA MẸ thành công!");
    startListeners();
  } catch (err) {
    statusEl.textContent = "Lỗi đăng nhập: " + err.message +
      " (Kiểm tra lại Private Key, registrationOpen=true và Authorized domains trong Firebase Auth).";
  }
});

$("btnLogout").addEventListener("click", () => {
  if (!confirm("Thoát phiên hiển thị nhóm hiện tại trên trình duyệt này?")) return;
  localStorage.removeItem(STORAGE_KEY);
  location.reload();
});

$("childSelect").addEventListener("change", (e) => {
  selectedChildId = e.target.value;
  updateSelectedChildUI();
});

document.querySelectorAll("#tabbar button").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll("#tabbar button").forEach((b) => b.classList.remove("active"));
    document.querySelectorAll(".tab-panel").forEach((p) => p.classList.add("hidden"));
    btn.classList.add("active");
    const target = btn.dataset.tab;
    $(target).classList.remove("hidden");
    if (target === "tabMap" && map) setTimeout(() => map.invalidateSize(), 150);
    if (target === "tabLogs") loadLogs();
  });
});

$("btnFetchGps").addEventListener("click", async () => {
  await sendCommand(selectedChildId, COMMAND_TYPES.REQUEST_GPS);
  toast("Đã gửi lệnh lấy tọa độ GPS ngay lập tức.");
});

$("btnGoogleMaps").addEventListener("click", () => {
  const c = children.find((x) => x.deviceId === selectedChildId);
  if (!c) return toast("Chưa chọn máy con.");
  const lat = getLat(c), lng = getLng(c);
  if (!lat && !lng) return toast("Máy con chưa gửi tọa độ GPS.");
  window.open(`https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}`, "_blank");
});

$("btnAddNote").addEventListener("click", async () => {
  const title = $("inNoteTitle").value.trim();
  if (!title) return toast("Hãy nhập nội dung ghi chú.");
  const c = children.find((x) => x.deviceId === selectedChildId);
  const lat = parseFloat($("inNoteLat").value) || (c ? getLat(c) : 0);
  const lng = parseFloat($("inNoteLng").value) || (c ? getLng(c) : 0);
  if (!lat && !lng) return toast("Hãy chạm vào bản đồ để chọn tọa độ.");
  const noteId = genId();
  await setDoc(doc(db, "families", profile.familyId, "map_notes", noteId), {
    noteId,
    title,
    note: title,
    latitude: lat,
    longitude: lng,
    lat,
    lng,
    createdBy: profile.displayName,
    createdAtMs: Date.now()
  });
  $("inNoteTitle").value = "";
  toast("Đã lưu ghi chú bản đồ.");
});

$("swBlockInstall").addEventListener("change", async (e) => {
  await sendCommand(selectedChildId, COMMAND_TYPES.SET_ALLOW_INSTALL_APPS, { allow: !e.target.checked });
  toast(e.target.checked ? "Đã gửi lệnh CHẶN cài app mới." : "Đã gửi lệnh CHO PHÉP cài app mới.");
});

$("btnSyncApps").addEventListener("click", async () => {
  await sendCommand(selectedChildId, COMMAND_TYPES.SYNC_INSTALLED_APPS);
  toast("Đã gửi lệnh quét lại danh sách ứng dụng.");
});

$("inSearchApp").addEventListener("input", renderApps);
$("btnLoadLogs").addEventListener("click", loadLogs);

$("btnSyncLogs").addEventListener("click", async () => {
  await sendCommand(selectedChildId, COMMAND_TYPES.SYNC_LOGS);
  toast("Đã gửi lệnh đồng bộ nhật ký ngay.");
});

$("btnLockScreen").addEventListener("click", async () => {
  if (!confirm("Khóa màn hình máy con ngay lập tức?")) return;
  await sendCommand(selectedChildId, COMMAND_TYPES.LOCK_SCREEN);
  toast("Đã gửi lệnh khóa màn hình.");
});

$("btnInstallApk").addEventListener("click", async () => {
  const url = $("inApkUrl").value.trim();
  if (!url.startsWith("http")) return toast("Đường dẫn APK phải bắt đầu bằng https://");
  await sendCommand(selectedChildId, COMMAND_TYPES.INSTALL_APK, { apkUrl: url, url });
  toast("Đã gửi lệnh cài đặt APK từ xa.");
});

$("btnUninstallChildGuard").addEventListener("click", async () => {
  const key = prompt("Nhập Private Key để xác nhận GỠ FamilyGuard trên máy con:");
  if (!key) return;
  await sendCommand(selectedChildId, COMMAND_TYPES.UNINSTALL_SELF, { key, privateKey: key });
  toast("Đã gửi lệnh gỡ ứng dụng giám sát trên máy con.");
});

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("./sw.js").catch(() => {});
}

onAuthStateChanged(auth, (user) => {
  if (user && profile && profile.familyId) {
    startListeners();
  }
});
