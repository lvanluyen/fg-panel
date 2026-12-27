import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { getAuth, signInAnonymously, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import {
  getFirestore,
  collection,
  doc,
  setDoc,
  getDoc,
  getDocs,
  deleteDoc,
  onSnapshot,
  query,
  orderBy
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import {
  getDatabase,
  ref,
  set,
  push,
  remove,
  onValue,
  onChildAdded,
  off
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-database.js";
import { firebaseConfig, COMMAND_TYPES } from "./firebase-config.js?v=251";

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);
const rtdb = getDatabase(app, firebaseConfig.databaseURL);

const STORAGE_KEY = "fg_web_parent_profile_v2";
const $ = (id) => document.getElementById(id);

let profile = loadProfile();
let children = [];
let selectedChildId = "";
let allApps = [];
let cachedLogs = null;
let currentLogTab = "APP";
let liveGpsOn = false;

let unsubChildren = null;
let unsubNotes = null;
let unsubApps = null;

let map = null;
let childMarkers = {};
let noteMarkers = [];

let pc = null;
let dc = null;
let localStream = null;
let remoteStream = null;
let activeRoomRef = null;
let activeAnswerRef = null;
let activeCalleeCandRef = null;
let remoteDescSet = false;
let answerHandled = false;
let pendingCandidates = [];
let facingMode = "user";
let micEnabled = true;

const ICE_SERVERS = [
  { urls: "stun:stun.l.google.com:19302" },
  { urls: "stun:stun1.l.google.com:19302" },
  { urls: "stun:stun2.l.google.com:19302" },
  { urls: "stun:stun.relay.metered.ca:80" },
  { urls: "turn:openrelay.metered.ca:80", username: "openrelayproject", credential: "openrelayproject" },
  { urls: "turn:openrelay.metered.ca:443", username: "openrelayproject", credential: "openrelayproject" },
  { urls: "turn:openrelay.metered.ca:443?transport=tcp", username: "openrelayproject", credential: "openrelayproject" },
  { urls: "turns:openrelay.metered.ca:443?transport=tcp", username: "openrelayproject", credential: "openrelayproject" }
];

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
  window.__toastTimer = setTimeout(() => el.classList.add("hidden"), 3200);
}

function fmtTime(ms) {
  if (!ms) return "Chưa rõ";
  try { return new Date(Number(ms)).toLocaleString("vi-VN"); }
  catch { return String(ms); }
}

function getLat(d) { return Number(d.latitude ?? d.lastLat ?? d.lat ?? 0) || 0; }
function getLng(d) { return Number(d.longitude ?? d.lastLng ?? d.lng ?? 0) || 0; }
function getBattery(d) {
  const v = d.batteryPercent ?? d.batteryLevel ?? d.battery;
  return (v !== undefined && v !== null && Number(v) >= 0) ? `${v}%` : "--";
}
function getLastSeen(d) {
  return d.lastUpdatedMs ?? d.lastSeenMs ?? d.updatedAtMs ?? 0;
}

function getSelectedChild() {
  return children.find((x) => x.deviceId === selectedChildId) || null;
}

async function sendCommand(childId, type, payload = {}, ttlMs = 24 * 60 * 60 * 1000) {
  if (!profile || !childId) {
    toast("Chưa chọn máy con.");
    return "";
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
    expiresAtMs: ttlMs > 0 ? now + ttlMs : 0
  });
  return commandId;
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
    const color = c.markerColorHex || c.markerColor || "#2563eb";
    const m = L.circleMarker([lat, lng], {
      radius: 10,
      color: "#ffffff",
      weight: 3,
      fillColor: color,
      fillOpacity: 0.95
    }).addTo(map);
    m.bindPopup(
      `<b>${escapeHtml(c.displayName || c.deviceId)}</b><br/>Pin: ${getBattery(c)} (${escapeHtml(c.networkType || "?")})<br/>Cập nhật: ${fmtTime(getLastSeen(c))}<br/>` +
      `<a href="https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}" target="_blank">Chỉ đường Google Maps</a>`
    );
    childMarkers[c.deviceId] = m;
  });
  focusSelectedChildOnMap();
}

function focusSelectedChildOnMap() {
  if (!map || !selectedChildId) return;
  const c = getSelectedChild();
  if (!c) return;
  const lat = getLat(c);
  const lng = getLng(c);
  if (lat || lng) {
    map.setView([lat, lng], 16);
    if (childMarkers[c.deviceId]) childMarkers[c.deviceId].openPopup();
  }
}

function updateSelectedChildUI() {
  const c = getSelectedChild();
  const alertBox = $("childHealthAlert");
  if (!c) {
    $("childStatusBadge").textContent = "Chưa có máy con";
    $("childMeta").textContent = "Hãy cài FamilyGuard lên máy con cùng Mã nhóm.";
    if (alertBox) alertBox.classList.add("hidden");
    return;
  }
  const lat = getLat(c);
  const lng = getLng(c);
  const net = c.networkType || "UNKNOWN";
  const osTxt = c.androidVersion ? ` • Android ${c.androidVersion}` : "";
  const verTxt = c.appVersion ? ` • v${c.appVersion}` : "";
  const modeTxt = c.protectionMode || (c.isDeviceOwner ? "DEVICE OWNER" : "CHẾ ĐỘ THƯỜNG");
  $("childStatusBadge").textContent = `Pin ${getBattery(c)} • ${net}`;
  $("childMeta").textContent =
    `Cập nhật: ${fmtTime(getLastSeen(c))}` +
    (lat || lng ? ` • GPS: ${lat.toFixed(5)}, ${lng.toFixed(5)} (±${Math.round(c.accuracyMeters || 0)}m)` : " • Chưa có GPS") +
    ` • ${modeTxt}${osTxt}${verTxt}`;

  const missingCount = Number(c.missingPermissionsCount || 0);
  const osNeedCheck = !!c.osUpdatedNeedsCheck;
  const healthErr = (c.lastHealthError || "").trim();
  if (alertBox && (missingCount > 0 || osNeedCheck || healthErr)) {
    alertBox.classList.remove("hidden");
    $("childHealthAlertTitle").textContent = osNeedCheck
      ? `Máy ${c.displayName} vừa cập nhật hệ điều hành!`
      : (missingCount > 0
          ? `Máy ${c.displayName} đang thiếu ${missingCount} quyền`
          : `Máy ${c.displayName} vừa báo lỗi hệ thống`);
    const parts = [];
    if (c.missingPermissionsSummary) parts.push(`Thiếu: ${c.missingPermissionsSummary}`);
    if (healthErr) parts.push(`Lỗi: ${healthErr}`);
    $("childHealthAlertBody").textContent = parts.join(" • ") || "Hãy kiểm tra lại quyền hoạt động trên máy con.";
  } else if (alertBox) {
    alertBox.classList.add("hidden");
  }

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
    $("appsContainer").innerHTML = `<div class="muted">Lỗi tải danh sách ứng dụng: ${escapeHtml(err.message)}</div>`;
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
          <strong>${escapeHtml(name)}${isProtected ? " (Hệ thống)" : ""}</strong>
          <div class="muted">${escapeHtml(pkg)}</div>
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

function escapeHtml(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

async function loadLogs() {
  if (!profile || !selectedChildId) return;
  const dayKey = $("inLogDate").value;
  if (!dayKey) return;
  $("logsContainer").textContent = `Đang tải nhật ký ngày ${dayKey}...`;
  try {
    const snap = await getDoc(doc(db, "families", profile.familyId, "devices", selectedChildId, "logs", dayKey));
    if (!snap.exists()) {
      cachedLogs = null;
      $("logSyncInfo").textContent = `Chưa có dữ liệu nhật ký cho ngày ${dayKey}.`;
      $("logsContainer").textContent = "Chưa có dữ liệu cho ngày này.";
      return;
    }
    cachedLogs = snap.data();
    $("logSyncInfo").textContent = `Đồng bộ gần nhất: ${fmtTime(cachedLogs.syncedAtMs)}`;
    renderLogSection();
  } catch (err) {
    $("logsContainer").textContent = `Lỗi đọc nhật ký: ${err.message}`;
  }
}

function renderLogSection() {
  const box = $("logsContainer");
  if (!cachedLogs) {
    box.textContent = "Chưa có dữ liệu nhật ký.";
    return;
  }
  if (currentLogTab === "APP") {
    const mapObj = cachedLogs.appUsageMinutes || {};
    const entries = Object.entries(mapObj).sort((a, b) => Number(b[1]) - Number(a[1]));
    box.textContent = entries.length
      ? entries.map(([pkg, mins]) => `• ${pkg}: ${mins} phút`).join("\n")
      : "Chưa có dữ liệu thời gian dùng ứng dụng trong ngày.";
  } else if (currentLogTab === "WEB") {
    const arr = Array.isArray(cachedLogs.webYoutubeLogs) ? [...cachedLogs.webYoutubeLogs].reverse() : [];
    box.textContent = arr.length ? arr.join("\n") : "Chưa có nhật ký Web / YouTube trong ngày.";
  } else {
    const arr = Array.isArray(cachedLogs.dnsDomains) ? [...cachedLogs.dnsDomains].reverse() : [];
    box.textContent = arr.length ? arr.join("\n") : "Chưa có nhật ký tên miền DNS trong ngày.";
  }
}

function setCallStatus(msg) {
  $("callStatus").textContent = msg;
}

function setCallButtonsActive(active, hasCamera) {
  $("btnHangup").disabled = !active;
  $("btnToggleMic").disabled = !active;
  $("btnSwitchCam").disabled = !(active && hasCamera);
  $("btnStartVideoCall").disabled = active;
  $("btnRequestScreen").disabled = active;
}

function cleanupCall(deleteRoom = true) {
  try {
    if (activeAnswerRef) off(activeAnswerRef);
    if (activeCalleeCandRef) off(activeCalleeCandRef);
  } catch {}
  activeAnswerRef = null;
  activeCalleeCandRef = null;

  if (dc) { try { dc.close(); } catch {} dc = null; }
  if (pc) { try { pc.close(); } catch {} pc = null; }
  if (localStream) {
    localStream.getTracks().forEach((t) => { try { t.stop(); } catch {} });
    localStream = null;
  }
  remoteStream = null;
  $("localVideo").srcObject = null;
  $("remoteVideo").srcObject = null;

  remoteDescSet = false;
  answerHandled = false;
  pendingCandidates = [];
  micEnabled = true;
  $("btnToggleMic").textContent = "Mic: BẬT";
  setCallButtonsActive(false, false);

  if (deleteRoom && activeRoomRef) {
    const refToDel = activeRoomRef;
    activeRoomRef = null;
    remove(refToDel).catch(() => {});
  } else {
    activeRoomRef = null;
  }
}

async function startWebRtcCall(mode) {
  const child = getSelectedChild();
  if (!child) return toast("Chưa chọn máy con.");
  if (!window.isSecureContext || !navigator.mediaDevices) {
    return toast("Safari yêu cầu chạy trên HTTPS để mở Camera & Micrô.");
  }

  // Don dep dong bo de giu nguyen user gesture tren Safari iOS truoc khi goi getUserMedia
  cleanupCall(true);
  const isVideoMode = mode === "VIDEO";
  const roomId = (isVideoMode ? "call_" : "scr_") + genId().replace(/-/g, "").slice(0, 8);
  setCallStatus(isVideoMode ? `Đang mở Camera & Micrô để gọi ${child.displayName}...` : `Đang chuẩn bị xem màn hình ${child.displayName}...`);

  try {
    const constraints = isVideoMode
      ? {
          video: { facingMode, width: { ideal: 640 }, height: { ideal: 480 } },
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
        }
      : {
          video: false,
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
        };
    localStream = await navigator.mediaDevices.getUserMedia(constraints);
  } catch (err) {
    if (isVideoMode) {
      try {
        localStream = await navigator.mediaDevices.getUserMedia({ video: false, audio: true });
        toast("Không mở được Camera, đang gọi bằng âm thanh.");
      } catch (err2) {
        setCallStatus("Không thể truy cập Camera/Micrô trên iPhone: " + err2.message);
        return;
      }
    } else {
      setCallStatus("Không thể truy cập Micrô trên iPhone: " + err.message);
      return;
    }
  }

  const hasVideoTrack = localStream.getVideoTracks().length > 0;
  $("localVideo").srcObject = hasVideoTrack ? localStream : null;
  $("localVideo").style.display = hasVideoTrack ? "block" : "none";
  $("localVideo").play().catch(() => {});

  remoteStream = new MediaStream();
  const remoteVideo = $("remoteVideo");
  remoteVideo.srcObject = remoteStream;
  remoteVideo.muted = false;
  remoteVideo.play().catch(() => {});

  pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
  localStream.getTracks().forEach((track) => pc.addTrack(track, localStream));
  dc = pc.createDataChannel("pointer");

  const roomRef = ref(rtdb, `families/${profile.familyId}/calls/${roomId}`);
  activeRoomRef = roomRef;
  const callerCandRef = ref(rtdb, `families/${profile.familyId}/calls/${roomId}/callerCandidates`);
  const calleeCandRef = ref(rtdb, `families/${profile.familyId}/calls/${roomId}/calleeCandidates`);
  const answerRef = ref(rtdb, `families/${profile.familyId}/calls/${roomId}/answer`);
  activeAnswerRef = answerRef;
  activeCalleeCandRef = calleeCandRef;

  pc.ontrack = (ev) => {
    if (ev.streams && ev.streams[0]) {
      ev.streams[0].getTracks().forEach((t) => {
        if (!remoteStream.getTracks().some((x) => x.id === t.id)) {
          remoteStream.addTrack(t);
        }
      });
    } else if (ev.track) {
      if (!remoteStream.getTracks().some((x) => x.id === ev.track.id)) {
        remoteStream.addTrack(ev.track);
      }
    }
    remoteVideo.play().catch(() => {});
  };

  pc.onicecandidate = (ev) => {
    if (!ev.candidate || !ev.candidate.candidate) return;
    push(callerCandRef, {
      sdpMid: ev.candidate.sdpMid ?? "0",
      sdpMLineIndex: ev.candidate.sdpMLineIndex ?? 0,
      sdp: ev.candidate.candidate
    }).catch((e) => console.warn("ICE push error:", e));
  };

  pc.oniceconnectionstatechange = () => {
    if (!pc) return;
    const st = pc.iceConnectionState;
    if (st === "checking") setCallStatus("Đang kết nối hình ảnh & âm thanh 2 chiều...");
    else if (st === "connected" || st === "completed") {
      setCallStatus("Đã kết nối Video & Âm thanh 2 chiều!");
      remoteVideo.play().catch(() => {});
    } else if (st === "disconnected") setCallStatus("Mạng đang gián đoạn, đang thử nối lại...");
    else if (st === "failed") setCallStatus("Kết nối mạng thất bại. Hãy bấm Kết thúc rồi gọi lại.");
  };

  onChildAdded(calleeCandRef, async (snap) => {
    const val = snap.val();
    if (!val || !val.sdp || !pc) return;
    const cand = new RTCIceCandidate({
      sdpMid: val.sdpMid,
      sdpMLineIndex: Number(val.sdpMLineIndex),
      candidate: val.sdp
    });
    if (remoteDescSet) {
      try { await pc.addIceCandidate(cand); } catch (e) { console.warn(e); }
    } else {
      pendingCandidates.push(cand);
    }
  });

  onValue(answerRef, async (snap) => {
    const sdp = snap.val();
    if (!sdp || answerHandled || !pc) return;
    answerHandled = true;
    setCallStatus(`${child.displayName} đã nghe máy! Đang nối hình & tiếng...`);
    try {
      await pc.setRemoteDescription({ type: "answer", sdp });
      remoteDescSet = true;
      for (const c of pendingCandidates) {
        try { await pc.addIceCandidate(c); } catch {}
      }
      pendingCandidates = [];
    } catch (e) {
      setCallStatus("Lỗi nhận tín hiệu Answer: " + e.message);
    }
  }, (err) => {
    setCallStatus("Lỗi quyền RTDB: " + err.message);
  });

  try {
    const offer = await pc.createOffer({ offerToReceiveAudio: true, offerToReceiveVideo: true });
    await pc.setLocalDescription(offer);
    await set(ref(rtdb, `families/${profile.familyId}/calls/${roomId}/offer`), offer.sdp);

    const cmdType = isVideoMode ? COMMAND_TYPES.START_VIDEO_CALL : COMMAND_TYPES.REQUEST_SCREEN_SHARE;
    await sendCommand(child.deviceId, cmdType, { roomId }, 60_000);

    setCallButtonsActive(true, hasVideoTrack);
    setCallStatus(
      isVideoMode
        ? `Đang đổ chuông tới ${child.displayName} (kể cả trên màn hình khóa)...`
        : `Đã gửi yêu cầu xem màn hình tới ${child.displayName}...`
    );
  } catch (e) {
    setCallStatus("Lỗi khởi tạo cuộc gọi: " + e.message);
    cleanupCall(true);
  }
}

async function switchCamera() {
  if (!pc || !localStream) return;
  const oldTrack = localStream.getVideoTracks()[0];
  if (!oldTrack) return;
  const nextFacing = facingMode === "user" ? "environment" : "user";
  try {
    const newStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: nextFacing, width: { ideal: 640 }, height: { ideal: 480 } },
      audio: false
    });
    const newTrack = newStream.getVideoTracks()[0];
    const sender = pc.getSenders().find((s) => s.track && s.track.kind === "video");
    if (sender) await sender.replaceTrack(newTrack);
    oldTrack.stop();
    localStream.removeTrack(oldTrack);
    localStream.addTrack(newTrack);
    facingMode = nextFacing;
    $("localVideo").style.transform = facingMode === "user" ? "scaleX(-1)" : "none";
    $("localVideo").srcObject = localStream;
    toast(facingMode === "user" ? "Đã chuyển Camera trước" : "Đã chuyển Camera sau");
  } catch (e) {
    toast("Không đổi được camera: " + e.message);
  }
}

function showLocalTapDot(stage, px, py) {
  const dot = document.createElement("div");
  dot.className = "tap-dot";
  dot.style.left = `${px}px`;
  dot.style.top = `${py}px`;
  stage.appendChild(dot);
  setTimeout(() => dot.remove(), 1200);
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
        opt.textContent = `${c.displayName || c.deviceId} (Pin ${getBattery(c)} - ${c.networkType || "?"})`;
        sel.appendChild(opt);
      });
      if (!children.some((c) => c.deviceId === selectedChildId)) {
        const freshest = [...children].sort((a, b) => getLastSeen(b) - getLastSeen(a))[0];
        selectedChildId = freshest.deviceId;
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
      const title = n.title || "Ghi chú";
      const content = n.content || n.note || "";
      if (map && (lat || lng)) {
        const mk = L.marker([lat, lng]).addTo(map).bindPopup(`<b>${escapeHtml(title)}</b><br/>${escapeHtml(content)}`);
        noteMarkers.push(mk);
      }
      return `• <b>${escapeHtml(title)}</b>${content ? `: ${escapeHtml(content)}` : ""} (${lat.toFixed(5)}, ${lng.toFixed(5)})`;
    }).join("<br/>");
  });
}

$("btnLogin").addEventListener("click", async () => {
  const joinKey = $("inKey").value.trim();
  const familyId = $("inFamily").value.trim();
  const displayName = $("inParentName").value.trim() || "Me-iPhone";
  const statusEl = $("loginStatus");
  if (!joinKey || !familyId) {
    statusEl.textContent = "Vui lòng nhập đầy đủ Private Key và Mã nhóm gia đình.";
    return;
  }
  statusEl.textContent = "Đang xác thực Firebase...";
  try {
    const cred = auth.currentUser ? { user: auth.currentUser } : await signInAnonymously(auth);
    const uid = cred.user.uid;
    const deviceId = (profile && profile.deviceId) || ("web_parent_" + uid.slice(0, 10));
    const memberPayload = {
      role: "PARENT",
      joinKey,
      deviceId,
      displayName,
      joinedAtMs: Date.now()
    };

    await setDoc(doc(db, "families", familyId, "members", uid), memberPayload, { merge: true });
    await set(ref(rtdb, `families/${familyId}/members/${uid}`), memberPayload);
    await setDoc(doc(db, "families", familyId, "parents", deviceId), {
      deviceId,
      displayName,
      uid,
      platform: "WEB_IOS",
      updatedAtMs: Date.now()
    }, { merge: true });

    saveProfile({ familyId, deviceId, displayName, uid });
    $("inKey").value = "";
    statusEl.textContent = "";
    toast("Kích hoạt MÁY CHA MẸ trên iPhone thành công!");
    startListeners();
  } catch (err) {
    statusEl.textContent = "Lỗi đăng nhập: " + err.message +
      " (Kiểm tra Private Key, tên miền Authorized domains trên Firebase Auth, và đảm bảo registrationOpen() đang mở).";
  }
});

$("btnLogout").addEventListener("click", () => {
  if (!confirm("Thoát phiên hiển thị nhóm hiện tại trên Safari này?")) return;
  cleanupCall(true);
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
  await sendCommand(selectedChildId, COMMAND_TYPES.PING_GPS_ONCE, {}, 60_000);
  toast("Đã gửi lệnh lấy tọa độ GPS ngay lập tức.");
});

$("btnToggleLiveGps").addEventListener("click", async () => {
  liveGpsOn = !liveGpsOn;
  $("btnToggleLiveGps").textContent = liveGpsOn ? "Tắt Live GPS" : "Bật Live GPS";
  await sendCommand(
    selectedChildId,
    liveGpsOn ? COMMAND_TYPES.START_LIVE_GPS : COMMAND_TYPES.STOP_LIVE_GPS,
    {},
    60_000
  );
  toast(liveGpsOn ? "Đã bật theo dõi GPS trực tiếp." : "Đã tắt Live GPS để tiết kiệm pin.");
});

$("btnGoogleMaps").addEventListener("click", () => {
  const c = getSelectedChild();
  if (!c) return toast("Chưa chọn máy con.");
  const lat = getLat(c), lng = getLng(c);
  if (!lat && !lng) return toast("Máy con chưa gửi tọa độ GPS.");
  window.open(`https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}`, "_blank");
});

$("btnAddNote").addEventListener("click", async () => {
  const content = $("inNoteContent").value.trim();
  if (!content) return toast("Hãy nhập nội dung ghi chú.");
  const c = getSelectedChild();
  const lat = parseFloat($("inNoteLat").value) || (c ? getLat(c) : 0);
  const lng = parseFloat($("inNoteLng").value) || (c ? getLng(c) : 0);
  if (!lat && !lng) return toast("Hãy chạm vào bản đồ để chọn tọa độ.");
  const noteId = genId();
  await setDoc(doc(db, "families", profile.familyId, "map_notes", noteId), {
    noteId,
    childDeviceId: c ? c.deviceId : "",
    title: c ? `Ghi chú: ${c.displayName}` : "Ghi chú vị trí",
    content,
    latitude: lat,
    longitude: lng,
    createdAtMs: Date.now()
  });
  $("inNoteContent").value = "";
  toast("Đã lưu ghi chú bản đồ.");
});

$("btnStartVideoCall").addEventListener("click", () => startWebRtcCall("VIDEO"));
$("btnRequestScreen").addEventListener("click", () => startWebRtcCall("SCREEN"));
$("btnHangup").addEventListener("click", () => {
  cleanupCall(true);
  setCallStatus("Đã kết thúc cuộc gọi.");
});

$("btnToggleMic").addEventListener("click", () => {
  if (!localStream) return;
  micEnabled = !micEnabled;
  localStream.getAudioTracks().forEach((t) => { t.enabled = micEnabled; });
  $("btnToggleMic").textContent = micEnabled ? "Mic: BẬT" : "Mic: TẮT";
});

$("btnSwitchCam").addEventListener("click", switchCamera);

$("videoStage").addEventListener("click", (e) => {
  if (!dc || dc.readyState !== "open") return;
  const rect = e.currentTarget.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  const px = e.clientX - rect.left;
  const py = e.clientY - rect.top;
  const nx = Math.max(0, Math.min(1, px / rect.width));
  const ny = Math.max(0, Math.min(1, py / rect.height));
  dc.send(`PTR|${nx.toFixed(4)}|${ny.toFixed(4)}`);
  showLocalTapDot(e.currentTarget, px, py);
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
function setLogTab(tab, activeBtnId) {
  currentLogTab = tab;
  ["btnLogApp", "btnLogWeb", "btnLogDns"].forEach((id) => $(id).classList.remove("active"));
  $(activeBtnId).classList.add("active");
  renderLogSection();
}
$("btnLogApp").addEventListener("click", () => setLogTab("APP", "btnLogApp"));
$("btnLogWeb").addEventListener("click", () => setLogTab("WEB", "btnLogWeb"));
$("btnLogDns").addEventListener("click", () => setLogTab("DNS", "btnLogDns"));

$("btnLockScreen").addEventListener("click", async () => {
  const c = getSelectedChild();
  if (!c || !confirm(`Khóa màn hình máy "${c.displayName}" ngay lập tức?`)) return;
  await sendCommand(c.deviceId, COMMAND_TYPES.LOCK_DEVICE_NOW);
  toast(`Đã gửi lệnh khóa màn hình tới ${c.displayName}.`);
});

$("btnApplyHardening").addEventListener("click", async () => {
  const c = getSelectedChild();
  if (!c) return;
  await sendCommand(c.deviceId, COMMAND_TYPES.APPLY_HARDENING);
  toast(`Đã gửi lệnh chạy lại tự động cấp quyền & chống gỡ tới ${c.displayName}.`);
});

$("btnInstallApk").addEventListener("click", async () => {
  const url = $("inApkUrl").value.trim();
  const expectedSha256 = $("inApkSha").value.trim();
  if (!url.startsWith("http")) return toast("Đường dẫn APK phải bắt đầu bằng https://");
  await sendCommand(selectedChildId, COMMAND_TYPES.INSTALL_REMOTE_APK, { apkUrl: url, expectedSha256 });
  toast("Đã gửi lệnh tải & cài đặt APK từ xa.");
});

$("btnSendChildPermAlert").addEventListener("click", async () => {
  const c = getSelectedChild();
  if (!c) return;
  await sendCommand(c.deviceId, COMMAND_TYPES.APPLY_HARDENING, {}, 120_000);
  toast(`Đã gửi thông báo cấp lại quyền sang máy ${c.displayName}.`);
});

$("btnDeleteOldChild").addEventListener("click", async () => {
  const c = getSelectedChild();
  if (!c) return;
  const info = `Tên: ${c.displayName} (Pin ${getBattery(c)} - ${c.networkType || "?"})`;
  if (!confirm(`Xóa máy cũ khỏi danh sách nhóm trên cả Android & iPhone?\n${info}\n(Chỉ dùng cho máy cũ/trùng tên)`)) return;
  try {
    // Don sach du lieu phu apps/commands/logs neu Firestore Rules cho phep
    for (const sub of ["apps", "commands", "logs"]) {
      try {
        const subSnap = await getDocs(collection(db, "families", profile.familyId, "devices", c.deviceId, sub));
        await Promise.all(subSnap.docs.map((d) => deleteDoc(d.ref)));
      } catch {}
    }
    await deleteDoc(doc(db, "families", profile.familyId, "devices", c.deviceId));
    selectedChildId = "";
    toast(`Đã xóa "${c.displayName}" khỏi danh sách nhóm!`);
  } catch (err) {
    toast("Chưa xóa được do Firestore Rules (" + err.message + "). Hãy Publish Rules mới trên Firebase Console.");
  }
});

$("btnUninstallChildGuard").addEventListener("click", async () => {
  const c = getSelectedChild();
  if (!c) return;
  const typed = prompt(`CẢNH BÁO: Nhập chính xác tên máy "${c.displayName}" để xác nhận GỠ FamilyGuard trên máy con:`);
  if (!typed || typed.trim() !== c.displayName) {
    return toast("Tên xác nhận không khớp — đã hủy thao tác gỡ.");
  }
  await sendCommand(c.deviceId, COMMAND_TYPES.PREPARE_SELF_UNINSTALL);
  toast(`Đã gửi lệnh gỡ quyền Device Owner & ứng dụng trên ${c.displayName}.`);
});

window.addEventListener("beforeunload", () => {
  cleanupCall(true);
});

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("./sw.js?v=251").catch(() => {});
}

onAuthStateChanged(auth, (user) => {
  if (user && profile && profile.familyId) {
    startListeners();
  }
});
