/**
 * Tool: FB Asset Uploader (Popup Script)
 * Version: v3.2
 * Last Updated: 2026-05-29
 * Author: DX Team
 * Description: Xử lý giao diện extension và gọi API upload lên Facebook
 */

// --- TIMEOUT OVERRIDE CHO FETCH (TUÂN THỦ RULE 1.6) ---
const originalFetch = window.fetch;
window.fetch = async function (resource, options = {}) {
  const timeoutMs = options.timeout || 60000;
  const controller = new AbortController();
  const id = setTimeout(() => controller.abort(new Error("Timeout quá 30s theo Rule 1.6")), timeoutMs);
  try {
    return await originalFetch(resource, { ...options, signal: options.signal || controller.signal });
  } finally {
    clearTimeout(id);
  }
};
// --------------------------------------------------------

// --- Ở ĐẦU popup.js ---
// Lắng nghe message từ content script
chrome.runtime.onMessage.addListener(function (message, sender, sendResponse) {
  if (message.type === "uploadLog") {
    log(message.text, message.time);
  }

  if (message.type === "clearLogs") {
    while (logUL.firstChild) {
      logUL.removeChild(logUL.firstChild);
    }
  }
});

const businessSpan = document.getElementById("business");
const accountSpan = document.getElementById("account");
const nameSpan = document.getElementById("name");
const tokenSpan = document.getElementById("token");
const delayInput = document.getElementById("delay");
const logUL = document.getElementById("log");
const uploadBtn = document.getElementById("upload");
const selectRootBtn = document.getElementById("select-root");
const rootPathEl = document.getElementById("root-path");
const rootStatusEl = document.getElementById("root-status");

function log(msg, timestamp) {
  const ts = timestamp || new Date().toLocaleTimeString();
  const li = document.createElement("li");
  li.textContent = `[${ts}] ${msg}`;
  logUL.prepend(li);
  if (logUL.children.length > 50) logUL.removeChild(logUL.lastChild);
  console.log(`[FB-UPLOADER] ${msg}`);
}

function updateRootUI(status) {
  if (!status) return;

  const hasRoot = Boolean(status.hasRoot);

  if (rootPathEl) {
    rootPathEl.textContent = hasRoot ? status.rootPath : "Not selected";
  }

  if (rootStatusEl) {
    if (!hasRoot) {
      rootStatusEl.textContent = "Project Root is required before upload.";
      rootStatusEl.style.color = "#d93025";
    } else if (status.isScanning) {
      rootStatusEl.textContent = "Scanning Project Root...";
      rootStatusEl.style.color = "#f57c00";
    } else if (status.lastError) {
      rootStatusEl.textContent = status.lastError;
      rootStatusEl.style.color = "#d93025";
    } else {
      rootStatusEl.textContent = `Ready (scan v${status.scanVersion}, ${status.entriesCount} entries)`;
      rootStatusEl.style.color = "#188038";
    }
  }

  if (uploadBtn) {
    uploadBtn.disabled = !hasRoot || status.isScanning;
    uploadBtn.style.opacity = uploadBtn.disabled ? "0.6" : "1";
    uploadBtn.style.cursor = uploadBtn.disabled ? "not-allowed" : "pointer";
  }

  if (selectRootBtn) {
    selectRootBtn.disabled = Boolean(status.isScanning);
    selectRootBtn.style.opacity = selectRootBtn.disabled ? "0.6" : "1";
    selectRootBtn.style.cursor = selectRootBtn.disabled
      ? "not-allowed"
      : "pointer";
  }
}

// Mirror Project Root status vào tab Video
function updateVideoRootUI(status) {
  if (!status) return;
  const pathEl = document.getElementById("video-root-path");
  const statusEl = document.getElementById("video-root-status");
  const selectBtn = document.getElementById("video-select-root");
  if (!pathEl || !statusEl) return;

  const hasRoot = Boolean(status.hasRoot);
  pathEl.textContent = hasRoot ? status.rootPath : "Not selected";

  if (!hasRoot) {
    statusEl.textContent = "Project Root is required before upload.";
    statusEl.style.color = "#d93025";
  } else if (status.isScanning) {
    statusEl.textContent = "Scanning...";
    statusEl.style.color = "#f57c00";
  } else if (status.lastError) {
    statusEl.textContent = status.lastError;
    statusEl.style.color = "#d93025";
  } else {
    statusEl.textContent = `Ready (scan v${status.scanVersion}, ${status.entriesCount} entries)`;
    statusEl.style.color = "#188038";
  }

  if (selectBtn) {
    selectBtn.disabled = Boolean(status.isScanning);
    selectBtn.style.opacity = selectBtn.disabled ? "0.6" : "1";
    selectBtn.style.cursor = selectBtn.disabled ? "not-allowed" : "pointer";
  }

  // Cập nhật lại upload button vì root status thay đổi
  updateVideoUploadBtn();
}

function getActiveTabId() {
  return new Promise((resolve) => {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      resolve(tabs && tabs[0] ? tabs[0].id : null);
    });
  });
}

async function sendMessageToActiveTab(payload) {
  const tabId = await getActiveTabId();
  if (!tabId) return null;

  return new Promise((resolve) => {
    chrome.tabs.sendMessage(tabId, payload, (response) => {
      resolve(response || null);
    });
  });
}

async function refreshProjectRootStatus() {
  const response = await sendMessageToActiveTab({
    type: "getProjectRootStatus",
  });
  if (response && response.status) {
    updateRootUI(response.status);
    updateVideoRootUI(response.status); // sync cả video tab
  }
}

// Lấy lại log khi popup mở
function fetchStoredLogs() {
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    if (tabs && tabs[0]) {
      chrome.tabs.sendMessage(
        tabs[0].id,
        { type: "getUploadLogs" },
        (response) => {
          if (response && response.logs) {
            // Xóa các log hiện tại
            while (logUL.firstChild) {
              logUL.removeChild(logUL.firstChild);
            }

            // Hiển thị các log từ content.js
            response.logs.forEach((logItem) => {
              log(logItem.message, logItem.time);
            });
          }
        },
      );
    }
  });
}

// Khi popup mở, lấy lại tất cả log + trạng thái project root
document.addEventListener("DOMContentLoaded", async () => {
  fetchStoredLogs();
  await refreshProjectRootStatus();
});

if (selectRootBtn) {
  selectRootBtn.onclick = async function () {
    const previousHasRoot =
      Boolean(rootPathEl && rootPathEl.textContent) &&
      rootPathEl.textContent !== "Not selected";

    updateRootUI({
      hasRoot: previousHasRoot,
      isScanning: true,
      scanVersion: 0,
      entriesCount: 0,
      rootPath: rootPathEl ? rootPathEl.textContent : "",
      lastError: "",
    });

    const response = await sendMessageToActiveTab({
      type: "selectProjectRoot",
    });
    if (!response || !response.success) {
      const reason =
        response && response.status && response.status.lastError
          ? response.status.lastError
          : "Project Root selection failed.";
      log(reason);
      alert(reason);
      await refreshProjectRootStatus();
      return;
    }

    updateRootUI(response.status);
    log(
      `Project Root ready (scan v${response.status.scanVersion}, ${response.status.entriesCount} entries).`,
    );
  };
}

// Cập nhật info mỗi 1.5s để UI luôn realtime nhất
function refreshInfo() {
  chrome.runtime.sendMessage({ type: "getFbAssetInfo" }, (info) => {
    businessSpan.textContent =
      info && info.business_id ? info.business_id : "-";
    accountSpan.textContent = info && info.ad_account ? info.ad_account : "-";
    nameSpan.textContent = info && info.account_name ? info.account_name : "-";
    tokenSpan.textContent = info && info.access_token ? "True" : "False";
    window.__fbAssetInfo = info; // cache tạm, luôn get lại trước khi UPLOAD
  });
}
refreshInfo();
setInterval(refreshInfo, 1500);

// Hàm upload từng file một
async function uploadFilesSequentially(tabId, fileList, info, delay) {
  for (let i = 0; i < fileList.length; i++) {
    const file = fileList[i];

    // Chuyển file thành base64
    const base64 = await new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () =>
        resolve(reader.result.replace(/^data:.*base64,/, ""));
      reader.readAsDataURL(file);
    });

    // Gửi file hiện tại để upload
    await new Promise((resolve) => {
      chrome.tabs.sendMessage(
        tabId,
        {
          type: "UPLOAD_SINGLE_FILE",
          file: {
            name: file.name,
            base64: base64,
          },
          info,
          index: i,
          total: fileList.length,
        },
        resolve,
      );
    });

    // Đợi theo delay nếu cần
    if (i < fileList.length - 1 && delay > 0) {
      await new Promise((r) => setTimeout(r, delay * 1000));
    }
  }
}

// Hàm upload file gọi nội dung content.js qua sendMessage
if (uploadBtn) {
  uploadBtn.onclick = async function () {
    const rootStatusResponse = await sendMessageToActiveTab({
      type: "getProjectRootStatus",
    });

    if (
      !rootStatusResponse ||
      !rootStatusResponse.status ||
      !rootStatusResponse.status.hasRoot
    ) {
      log("Project Root is required before upload.");
      alert("Please select Project Root before upload.");
      await refreshProjectRootStatus();
      return;
    }

    updateRootUI(rootStatusResponse.status);

    chrome.runtime.sendMessage({ type: "getFbAssetInfo" }, (info) => {
      if (
        !info ||
        !info.business_id ||
        !info.ad_account ||
        !info.access_token
      ) {
        log("Can not upload: missing info!");
        alert(
          "No business_id, account or token information available. Please refresh asset library page!",
        );
        return;
      }

      let oldInput = document.getElementById("__file_input_fb_uploader");
      if (oldInput) oldInput.remove();

      // Tạo input chọn file trong DOM popup
      const input = document.createElement("input");
      input.type = "file";
      input.multiple = true;
      input.accept = "image/png,image/jpeg";
      input.id = "__file_input_fb_uploader";
      input.style.display = "none";
      document.body.appendChild(input);

      input.onchange = async function () {
        try {
          if (!input.files.length) {
            log("No files selected.");
            return;
          }

          // Xóa log cũ
          const activeTabId = await getActiveTabId();
          if (activeTabId) {
            chrome.tabs.sendMessage(activeTabId, { type: "clearLogs" });
          }

          // Xóa log trong popup
          while (logUL.firstChild) {
            logUL.removeChild(logUL.firstChild);
          }

          const delay = Math.max(0, Number(delayInput.value) || 0);

          // Chuyển tất cả files sang content.js
          const files = [];
          for (let i = 0; i < input.files.length; i++) {
            const file = input.files[i];
            const base64 = await new Promise((resolve) => {
              const reader = new FileReader();
              reader.onload = () =>
                resolve(reader.result.replace(/^data:.*base64,/, ""));
              reader.readAsDataURL(file);
            });
            files.push({
              name: file.name,
              base64: base64,
              webkitRelativePath: file.webkitRelativePath || "",
              signature: `${(file.name || "").toLowerCase()}::${file.size || 0}::${file.lastModified || 0}`,
            });
          }

          const response = await sendMessageToActiveTab({
            type: "START_UPLOAD_PROCESS",
            files: files,
            info: info,
            delay: delay,
          });

          if (response && response.success) {
            log(
              "Upload process started in background. You can close this popup.",
            );
          } else {
            const reason =
              response && response.reason
                ? response.reason
                : "Upload request was rejected.";
            log(`Upload blocked: ${reason}`);
            alert(reason);
          }
        } finally {
          input.remove();
        }
      };
      input.click();
    });
  };
}

// ══════════════════════════════════════════════════════════
// TAB SWITCHING
// ══════════════════════════════════════════════════════════
function switchTab(tab) {
  document.getElementById("tab-image").style.display = tab === "image" ? "" : "none";
  document.getElementById("tab-video").style.display = tab === "video" ? "" : "none";
  document.getElementById("tab-image-btn").classList.toggle("active", tab === "image");
  document.getElementById("tab-video-btn").classList.toggle("active", tab === "video");
  if (tab === "video") initVideoSession();
}

// ══════════════════════════════════════════════════════════
// VIDEO UPLOAD TAB
// ══════════════════════════════════════════════════════════
let videoSession = null;
let selectedVideoFiles = [];
let videoFileItems = {};

async function initVideoSession() {
  const statusEl = document.getElementById("session-status");
  if (videoSession?.accessToken) return; // đã có rồi
  statusEl.textContent = "Đang lấy session...";
  statusEl.className = "session-status";
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.url?.includes("business.facebook.com")) {
      statusEl.innerHTML = `⚠️ Mở trang business.facebook.com trước &nbsp;<button id="retry-session-btn" style="font-size:11px;padding:2px 8px;cursor:pointer;">Thử lại</button>`;
      statusEl.className = "session-status error";
      document.getElementById("retry-session-btn").onclick = () => { videoSession = null; initVideoSession(); };
      return;
    }
    const resp = await chrome.tabs.sendMessage(tab.id, { type: "GET_SESSION" });
    if (!resp?.accessToken) {
      statusEl.innerHTML = `⚠️ Không lấy được token. Reload trang FB. &nbsp;<button id="retry-session-btn" style="font-size:11px;padding:2px 8px;cursor:pointer;">Thử lại</button>`;
      statusEl.className = "session-status error";
      document.getElementById("retry-session-btn").onclick = () => { videoSession = null; initVideoSession(); };
      return;
    }
    videoSession = resp;
    // Helper hiển thị label session
    const sessionLabel = () => {
      const parts = [videoSession.accountName, videoSession.adAccountId].filter(Boolean);
      return parts.length ? parts.join(" — ") : "OK";
    };
    if (!videoSession.adAccountId) {
      chrome.storage.local.get("savedAdAccountId", (data) => {
        if (data.savedAdAccountId) {
          videoSession.adAccountId = data.savedAdAccountId;
          statusEl.textContent = `✅ Session OK — ${sessionLabel()}`;
          statusEl.className = "session-status ok";
          updateVideoUploadBtn();
        } else {
          statusEl.innerHTML = `✅ Token OK — Nhập Ad Account ID<br>
            <div style="display:flex;gap:6px;margin-top:4px;">
              <input id="vid-acct-input" type="text" placeholder="414346505394939"
                style="flex:1;padding:3px 6px;border:1px solid #ccc;border-radius:4px;font-size:11px;"/>
              <button id="vid-acct-save" style="background:#1877f2;color:white;border:none;border-radius:4px;padding:3px 8px;cursor:pointer;font-size:11px;">OK</button>
            </div>`;
          statusEl.className = "session-status ok";
          document.getElementById("vid-acct-save").onclick = () => {
            let val = document.getElementById("vid-acct-input").value.trim().replace(/^act_/, "");
            if (!val || !/^\d+$/.test(val)) { alert("Nhập số ID"); return; }
            videoSession.adAccountId = "act_" + val;
            chrome.storage.local.set({ savedAdAccountId: videoSession.adAccountId });
            statusEl.textContent = `✅ Session OK — ${sessionLabel()}`;
            statusEl.className = "session-status ok";
            updateVideoUploadBtn();
          };
          chrome.storage.local.get("savedAdAccountId", (d) => {
            if (d.savedAdAccountId) document.getElementById("vid-acct-input").value = d.savedAdAccountId.replace("act_", "");
          });
        }
      });
    } else {
      chrome.storage.local.set({ savedAdAccountId: videoSession.adAccountId });
      statusEl.textContent = `✅ Session OK — ${sessionLabel()}`;
      statusEl.className = "session-status ok";
      updateVideoUploadBtn();
    }
  } catch (e) {
    statusEl.innerHTML = `❌ ${e.message} &nbsp;<button id="retry-session-btn" style="font-size:11px;padding:2px 8px;cursor:pointer;">Thử lại</button>`;
    statusEl.className = "session-status error";
    document.getElementById("retry-session-btn").onclick = () => { videoSession = null; initVideoSession(); };
  }
}

function handleVideoFiles(files) {
  for (const file of files) {
    if (!file.type.startsWith("video/")) continue;
    if (selectedVideoFiles.find(f => f.name === file.name && f.size === file.size)) continue;
    selectedVideoFiles.push(file);
    renderVideoItem(file);
  }
  updateVideoUploadBtn();
}

function renderVideoItem(file) {
  const list = document.getElementById("file-list");
  const sid = sanitizeVid(file.name);
  const item = document.createElement("div");
  item.className = "file-item";
  const modified = new Date(file.lastModified).toLocaleString("ja-JP", {
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
  });
  item.innerHTML = `
    <div class="file-name" title="${file.name}">${file.name}</div>
    <div id="vmeta-${sid}" style="font-size:11px;color:#606770;margin:2px 0 4px;">${formatVideoSize(file.size)} · ${modified}</div>
    <div class="progress-bar"><div class="progress-fill" id="vprog-${sid}"></div></div>
    <div class="status" id="vstatus-${sid}">Chờ upload</div>
    <div id="vvid-row-${sid}" style="display:none" class="video-id-row">
      <span class="video-id-box" id="vvid-${sid}"></span>
      <button class="copy-btn" id="vcopy-${sid}">Copy ID</button>
    </div>
  `;
  list.appendChild(item);

  // Lấy metadata video
  const blobUrl = URL.createObjectURL(file);
  const video = document.createElement("video");
  video.preload = "metadata";
  video.src = blobUrl;
  video.onloadedmetadata = () => {
    const w = video.videoWidth, h = video.videoHeight;
    const mins = Math.floor(video.duration / 60);
    const secs = Math.floor(video.duration % 60).toString().padStart(2, "0");
    const durStr = `${mins}:${secs}`;
    // Lưu metadata để dùng khi xuất CSV
    videoFileMeta[file.name] = { width: w, height: h, duration: durStr };
    const el = document.getElementById(`vmeta-${sid}`);
    if (el) el.textContent = `${formatVideoSize(file.size)} · ${w}×${h} · ${durStr} · ${modified}`;
    URL.revokeObjectURL(blobUrl);
  };
  video.onerror = () => URL.revokeObjectURL(blobUrl);

  videoFileItems[file.name] = {
    prog: item.querySelector(`#vprog-${sid}`),
    status: item.querySelector(`#vstatus-${sid}`),
    vidRow: item.querySelector(`#vvid-row-${sid}`),
    vidBox: item.querySelector(`#vvid-${sid}`),
    copyBtn: item.querySelector(`#vcopy-${sid}`),
  };
  videoFileItems[file.name].copyBtn.addEventListener("click", () => {
    const id = videoFileItems[file.name].vidBox.textContent;
    navigator.clipboard.writeText(id);
    videoFileItems[file.name].copyBtn.textContent = "Copied!";
    setTimeout(() => { videoFileItems[file.name].copyBtn.textContent = "Copy ID"; }, 1500);
  });
}

function updateVideoUploadBtn() {
  const btn = document.getElementById("upload-btn");
  if (!btn) return;
  const pathEl = document.getElementById("video-root-path");
  const hasRoot = pathEl && pathEl.textContent !== "Not selected" && pathEl.textContent.trim() !== "";
  btn.disabled = !videoSession?.accessToken || selectedVideoFiles.length === 0 || !hasRoot;
  btn.style.opacity = btn.disabled ? "0.6" : "1";
  btn.style.cursor = btn.disabled ? "not-allowed" : "pointer";
  btn.textContent = selectedVideoFiles.length > 1 ? `Upload ${selectedVideoFiles.length} video` : "Upload video";
}

async function uploadAllVideos() {
  document.getElementById("upload-btn").disabled = true;
  const csvRows = [];
  const info = videoSession;
  const GRAPH_API = "https://graph.facebook.com/v22.0";

  // Kiểm tra Project Root
  const rootStatusResponse = await sendMessageToActiveTab({ type: "getProjectRootStatus" });
  if (!rootStatusResponse?.status?.hasRoot) {
    logVideo("Project Root is required before upload.");
    alert("Please select Project Root before upload.");
    await refreshProjectRootStatus();
    document.getElementById("upload-btn").disabled = false;
    return;
  }

  // Validate từng file có nằm trong Project Root không
  const filesToCheck = selectedVideoFiles
    .filter(f => videoFileItems[f.name]?.vidRow?.style?.display === "none")
    .map(f => ({ name: f.name, size: f.size, lastModified: f.lastModified }));

  const blockedNames = new Set();
  if (filesToCheck.length > 0) {
    const checkResp = await sendMessageToActiveTab({
      type: "checkVideoFilesInRoot",
      files: filesToCheck,
    });
    if (checkResp?.blocked?.length > 0) {
      checkResp.blocked.forEach(n => blockedNames.add(n));
      const names = checkResp.blocked.join("\n• ");
      logVideo(`[ROOT] Blocked ${checkResp.blocked.length} file(s) not in Project Root.`);
      alert(`Các file sau không nằm trong Project Root và sẽ bị bỏ qua:\n• ${names}`);
      for (const name of checkResp.blocked) {
        const sid = sanitizeVid(name);
        const statusEl = document.getElementById(`vstatus-${sid}`);
        if (statusEl) { statusEl.textContent = "❌ Không nằm trong Project Root"; statusEl.className = "status error"; }
      }
      if (blockedNames.size === filesToCheck.length) {
        document.getElementById("upload-btn").disabled = false;
        return;
      }
    }
  }

  for (const file of selectedVideoFiles) {
    const els = videoFileItems[file.name];
    if (els.vidRow.style.display !== "none") continue;
    if (blockedNames.has(file.name)) continue; // skip file bị block

    const meta = videoFileMeta[file.name] || {};
    logVideo(`[UPLOAD] ${file.name} (${formatVideoSize(file.size)}) — bắt đầu...`);

    try {
      els.status.textContent = "Đang upload...";
      els.prog.style.width = "10%";

      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      const blobUrl = URL.createObjectURL(file);
      const results = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: videoUploadInPage,
        args: [file.name, file.size, blobUrl, videoSession],
      });
      URL.revokeObjectURL(blobUrl);
      const result = results[0].result;
      if (result.error) throw new Error(result.error);

      const videoId = result.videoId;
      const accessToken = result.accessToken || videoSession.accessToken;
      logVideo(`[UPLOAD] ✅ ${file.name} → video_id: ${videoId}`);

      // ═══ POLL status.video_status ═══
      els.status.textContent = "⏳ Đang chờ FB xử lý...";
      els.prog.style.width = "95%";
      const pollEndpoint = `${GRAPH_API}/${videoId}?fields=id,status,title,format,thumbnails&access_token=${accessToken}`;
      const MAX_WAIT_MS = 2 * 60 * 1000;
      const pollStart = Date.now();
      let ready = false;

      while (Date.now() - pollStart < MAX_WAIT_MS) {
        await new Promise(r => setTimeout(r, 5000));
        try {
          const pd = await (await fetch(pollEndpoint)).json();
          const elapsed = Math.round((Date.now() - pollStart) / 1000);
          const vs = pd.status?.video_status;
          logVideo(`[POLL] ${elapsed}s status=${vs || "?"}`);
          if (pd.error) { logVideo(`[POLL] API error: ${pd.error.message}`); break; }
          if (vs === "ready") { ready = true; break; }
          if (vs === "error") { els.status.textContent = "❌ FB báo lỗi xử lý video"; els.status.className = "status error"; break; }
          if (vs === "processing" || vs === "pending") {
            const prog = pd.status?.processing_progress;
            els.status.textContent = `⏳ ${vs}${prog > 0 ? ` ${prog}%` : ""} (${elapsed}s)`;
          } else if (!vs) {
            // fallback check format/thumbnails
            if (pd.format?.find(f => f.height > 0) || pd.thumbnails?.data?.length > 0) { ready = true; break; }
          }
        } catch (e) { logVideo(`[POLL] fetch failed: ${e.message}`); break; }
      }

      els.prog.style.width = "100%";
      if (ready) {
        els.status.textContent = "✅ Xong!";
        els.status.className = "status done";
      } else if (els.status.className !== "status error") {
        els.status.textContent = "⚠️ Timeout. Video có thể vẫn đang xử lý.";
        els.status.className = "status warning";
      }
      els.vidBox.textContent = videoId;
      els.vidRow.style.display = "flex";
      addVideoResult(file.name, videoId);

      csvRows.push({
        name: file.name, videoId,
        width: meta.width || "", height: meta.height || "",
        duration: meta.duration || "", size: formatVideoSize(file.size), error: "",
      });
    } catch (e) {
      els.status.textContent = `❌ ${e.message}`;
      els.status.className = "status error";
      logVideo(`[UPLOAD] ❌ ${file.name} — ${e.message}`);
      csvRows.push({
        name: file.name, videoId: "",
        width: meta.width || "", height: meta.height || "",
        duration: meta.duration || "", size: formatVideoSize(file.size), error: e.message,
      });
    }
  }

  document.getElementById("upload-btn").disabled = false;

  if (csvRows.length > 0) {
    logVideo(`[UPLOAD] Hoàn tất ${csvRows.length} file(s). Đang xuất CSV...`);
    exportVideoCSV(csvRows, info);
  }
}

// Lưu metadata video (resolution, duration) khi load
const videoFileMeta = {}; // filename -> { width, height, duration }

function exportVideoCSV(rows, sess) {
  const today = (() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  })();
  const now = (() => {
    const d = new Date();
    return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}_${String(d.getHours()).padStart(2, "0")}${String(d.getMinutes()).padStart(2, "0")}${String(d.getSeconds()).padStart(2, "0")}`;
  })();

  const adAccount = sess?.adAccountId?.replace("act_", "") || "";
  const headers = ["アカウントID", "アカウント名", "ファイル名", "video_id", "解像度", "長さ", "サイズ", "作成日", "error"];
  let csv = headers.join(",") + "\n";
  for (const row of rows) {
    const resolution = (row.width && row.height) ? `${row.width}×${row.height}` : "";
    csv += [
      `"CA-${adAccount}"`,
      `"${sess?.accountName || ""}"`,
      `"${row.name}"`,
      `"CA-${row.videoId}"`,
      `"${resolution}"`,
      `"${row.duration}"`,
      `"${row.size}"`,
      `"${today}"`,
      `"${row.error}"`,
    ].join(",") + "\n";
  }

  const blob = new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${now}_${adAccount}_fb_video_upload.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  logVideo("[CSV] Đã xuất file CSV");
}

// Log cho video tab — ghi vào uploadLogsStore qua content script
function logVideo(msg) {
  const ts = new Date().toLocaleTimeString();
  // Ghi vào log panel của popup (dùng lại log() của image tab nếu đang ở image tab)
  // Thêm vào video log panel
  const logsEl = document.getElementById("video-logs");
  if (logsEl) {
    const entry = document.createElement("div");
    entry.style.cssText = "margin-bottom:4px;border-bottom:1px solid #eee;padding-bottom:2px;font-size:11px;";
    entry.innerHTML = `<span style="color:#888;">[${ts}]</span> ${msg}`;
    logsEl.appendChild(entry);
    logsEl.scrollTop = logsEl.scrollHeight;
    while (logsEl.children.length > 100) logsEl.removeChild(logsEl.firstChild);
  }
  // Cũng gửi lên background để popup image tab nhận được
  try {
    chrome.runtime.sendMessage({ type: "uploadLog", text: msg, time: ts });
  } catch (_) { }
  console.log("[Video]", msg);
}

function addVideoResult(name, videoId) {
  const results = document.getElementById("results");
  const row = document.createElement("div");
  row.className = "result-row";
  row.innerHTML = `
    <span class="result-name" title="${name}">${name}</span>
    <span class="video-id-box">${videoId}</span>
    <button class="copy-btn" onclick="navigator.clipboard.writeText('${videoId}');this.textContent='✓';setTimeout(()=>this.textContent='Copy',1500)">Copy</button>
  `;
  results.appendChild(row);
}

function formatVideoSize(bytes) {
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
  if (bytes < 1024 * 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(1) + " MB";
  return (bytes / (1024 * 1024 * 1024)).toFixed(2) + " GB";
}

function sanitizeVid(name) {
  return name.replace(/[^a-zA-Z0-9]/g, "_");
}

// ── Inject vào page context để upload ──
async function videoUploadInPage(fileName, fileSize, blobUrl, sess) {
  try {
    // Parse session params trực tiếp từ page DOM
    function parseFromPage() {
      const out = { spinT: String(Math.floor(Date.now() / 1000)), ccg: "GOOD" };
      const fbReq = window.require;
      if (typeof fbReq === "function") {
        try {
          const env = fbReq("Env");
          out.userId = String(env.user || ""); out.rev = String(env.revision || "");
          out.hs = env.haste_session || ""; out.spinT = String(env.spinT || out.spinT);
          out.s = env.sessionID || ""; out.hsi = String(env.hsi || "");
          out.dyn = env.dyn || ""; out.hsdp = env.hsdp || ""; out.hblp = env.hblp || "";
          out.ccg = env.ccg || "GOOD";
        } catch (_) { }
        try { out.fbDtsg = fbReq("DTSGInitData").token; } catch (_) { }
        try { out.lsd = fbReq("LSD").token; } catch (_) { }
        try { const sd = fbReq("SiteData"); out.userId = out.userId || String(sd.user_id || ""); out.rev = out.rev || String(sd.server_revision || ""); } catch (_) { }
      }
      for (const s of document.querySelectorAll("script")) {
        const t = s.textContent; if (!t || t.length < 20) continue;
        if (!out.fbDtsg) { const m = t.match(/DTSGInitData",\[\],\{"token":"(.*?)"/) || t.match(/\["DTSGInitialData"\s*,\s*\[\]\s*,\s*{[\s\S]*?"token"\s*:\s*"([^"]+)"/) || t.match(/name="fb_dtsg" value="(.*?)"/) || t.match(/"name":"fb_dtsg","value":"([^"]+)/); if (m) out.fbDtsg = m[1]; }
        if (!out.lsd) { const m = t.match(/\["LSD"\s*,\s*\[\]\s*,\s*{[\s\S]*?"token"\s*:\s*"([^"]+)"/) || t.match(/"LSD"\s*,\s*\[\s*\]\s*,\s*\{\s*"token"\s*:\s*"([^"]+)"/) || t.match(/"LSD"\s*:\s*\[\s*\{\s*"token"\s*:\s*"([^"]+)"/); if (m) out.lsd = m[1]; }
        if (!out.userId) { const m = t.match(/"USER_ID"\s*:\s*"(\d+)"/); if (m) out.userId = m[1]; }
        if (!out.rev) { const m = t.match(/"revision"\s*:\s*(\d+)/); if (m) out.rev = m[1]; }
        if (!out.hs) { const m = t.match(/"haste_session"\s*:\s*"([^"]+)"/); if (m) out.hs = m[1]; }
        if (!out.jazoest) { const m = t.match(/"jazoest"\s*:\s*"?(\d+)"?/); if (m) out.jazoest = m[1]; }
        if (!out.s) { const m = t.match(/"sessionID"\s*:\s*"([^"]+)"/); if (m) out.s = m[1]; }
        if (!out.hsi) { const m = t.match(/"hsi"\s*:\s*"?(\d+)"?/); if (m) out.hsi = m[1]; }
      }
      for (const s of document.querySelectorAll("script")) {
        const t = s.textContent; if (!t || t.length < 20) continue;
        const sdMatch = t.match(/\["SiteData"\s*,\s*\[\]\s*,\s*({[\s\S]*?})\s*,\s*\d+\s*\]/);
        if (sdMatch) {
          try {
            const sd = JSON.parse(sdMatch[1]);
            out.rev = out.rev || String(sd.__rev || sd.server_revision || "");
            out.hs = out.hs || sd.haste_session || "";
            out.hsi = out.hsi || String(sd.hsi || "");
            out.s = out.s || sd.sessionID || "";
            out.spinT = out.spinT || String(sd.__spin_t || Math.floor(Date.now() / 1000));
            out.dyn = out.dyn || sd.__dyn || "";
            out.hsdp = out.hsdp || sd.__hsdp || "";
            out.hblp = out.hblp || sd.__hblp || "";
            out.ccg = out.ccg || sd.__ccg || "GOOD";
          } catch (_) { }
          break;
        }
      }
      return out;
    }

    const page = parseFromPage();
    const accessToken = sess.accessToken;
    const adAccountId = sess.adAccountId;
    const businessId = sess.businessId || "";
    const fbDtsg = page.fbDtsg || sess.fbDtsg || "";
    const lsd = page.lsd || sess.lsd || "";
    const userId = page.userId || sess.userId || "";
    const aaid = adAccountId.replace("act_", "");

    console.log("[Video] Session:", { hasToken: !!accessToken, adAccountId, hasFbDtsg: !!fbDtsg, hasLsd: !!lsd, userId });
    if (!accessToken || !adAccountId) throw new Error("Thiếu accessToken hoặc adAccountId");
    if (!fbDtsg) console.warn("[Video] ⚠️ Không có fb_dtsg");

    const blobResp = await fetch(blobUrl);
    const blob = await blobResp.blob();
    const file = new File([blob], fileName, { type: "video/mp4" });

    const GRAPH = "https://graph.facebook.com/v22.0";
    const RUPLOAD = "https://rupload.facebook.com";
    const endpoint = `${GRAPH}/${adAccountId}/advideos?access_token=${accessToken}`;
    const waterfallId = crypto.randomUUID().replace(/-/g, "");
    const CHUNK = 38_631_428;

    // ═══ PHASE 1: START ═══
    const startForm = new FormData();
    [["file_size", String(fileSize)], ["file_extension", fileName.split(".").pop() || "mp4"],
    ["target_id", adAccountId], ["source", "ads_interfaces"], ["composer_dialog_version", "null"],
    ["waterfall_id", waterfallId], ["composer_session_id", "undefined"],
    ["composer_entry_point_ref", "ads_power_editor"], ["composer_work_shared_draft_mode", "null"],
    ["has_file_been_replaced", "false"], ["supports_chunking", "true"], ["supports_file_api", "true"],
    ["partition_start_offset", "0"], ["partition_end_offset", String(Math.min(CHUNK, fileSize))],
    ["creator_product", "CORE_VIDEOS"], ["original_file_hash", "undefined"], ["spherical", "false"],
    ["spherical_metadata", "[object Object]"], ["video_publisher_action_source", "null"],
    ["upload_source", "ads_interfaces"], ["upload_phase", "start"],
    ].forEach(([k, v]) => startForm.append(k, v));

    const startText = await (await fetch(endpoint, { method: "POST", credentials: "include", headers: { "x_fb_video_waterfall_id": waterfallId }, body: startForm })).text();
    console.log("[Video] START →", startText.substring(0, 200));
    const startData = JSON.parse(startText);
    if (startData.error) throw new Error(`[start] ${startData.error.message}`);
    // Extract as string via regex để tránh số lớn bị làm tròn bởi JS float
    const videoId = (startText.match(/"video_id"\s*:\s*"?(\d+)"?/) || [])[1] || String(startData.video_id);
    const uploadSessionId = (startText.match(/"upload_session_id"\s*:\s*"?(\d+)"?/) || [])[1] || String(startData.upload_session_id);
    console.log("[Video] START OK", videoId, uploadSessionId);

    // ═══ PHASE 2: TRANSFER — parallel rupload, per-partition transfer POST ═══
    const partitions = [];
    for (let s = 0; s < fileSize; s += CHUNK) partitions.push({ start: s, end: Math.min(s + CHUNK, fileSize) });

    let reqIdx = 116;
    const ruploadResults = await Promise.all(partitions.map(async ({ start, end }) => {
      const params = new URLSearchParams({
        __aaid: aaid, __bid: businessId, __user: userId, __a: "1",
        __req: String.fromCharCode(reqIdx++),
        __hs: page.hs || "", dpr: "1", __ccg: page.ccg || "GOOD",
        __rev: page.rev || "", __s: page.s || "", __hsi: page.hsi || "",
        __dyn: page.dyn || "", __hsdp: page.hsdp || "", __hblp: page.hblp || "",
        fb_dtsg: fbDtsg, jazoest: page.jazoest || "25554", lsd,
        __spin_r: page.rev || "", __spin_b: "trunk",
        __spin_t: page.spinT || String(Math.floor(Date.now() / 1000)), __jssesw: "1",
      });
      const chunk = file.slice(start, end);
      const r = await fetch(`${RUPLOAD}/fb_video/${uploadSessionId}-${start}-${end}?${params}`, {
        method: "POST", credentials: "include",
        headers: {
          "composer_session_id": waterfallId,
          "end_offset": String(end), "start_offset": String(start), "offset": "0",
          "id": "undefined", "product_media_id": String(videoId),
          "x-entity-length": String(chunk.size),
          "x-entity-name": "undefined", "x-entity-type": "application/octet-stream",
        },
        body: chunk,
      });
      const txt = await r.text();
      console.log(`[Video] rupload ${start}-${end}:`, r.status, txt.substring(0, 120));
      if (!r.ok) throw new Error(`[rupload ${start}-${end}] HTTP ${r.status}: ${txt}`);
      const d = JSON.parse(txt);
      if (d.error) throw new Error(JSON.stringify(d.error));
      if (!d.h) throw new Error(`[rupload] no token: ${txt}`);
      return { start, end, token: d.h };
    }));

    // Per-partition transfer POST
    for (const { start, end, token } of ruploadResults) {
      const tf = new FormData();
      tf.append("fbuploader_video_file_chunk", token);
      [["composer_session_id", "undefined"], ["video_id", String(videoId)],
      ["start_offset", String(start)], ["end_offset", String(end)],
      ["source", "ads_interfaces"], ["target_id", adAccountId],
      ["waterfall_id", waterfallId], ["composer_entry_point_ref", "ads_power_editor"],
      ["composer_work_shared_draft_mode", "null"], ["composer_dialog_version", "null"],
      ["has_file_been_replaced", "false"], ["supports_chunking", "true"],
      ["upload_speed", "0"], ["partition_start_offset", String(start)],
      ["partition_end_offset", String(end)], ["upload_session_id", String(uploadSessionId)],
      ["upload_phase", "transfer"], ["upload_source", "ads_interfaces"],
      ].forEach(([k, v]) => tf.append(k, v));
      const tdText = await (await fetch(endpoint, { method: "POST", credentials: "include", headers: { "x_fb_video_waterfall_id": waterfallId }, body: tf })).text();
      console.log(`[Video] transfer ${start}-${end}:`, tdText.substring(0, 200));
      let td = {}; try { td = JSON.parse(tdText); } catch (_) { }
      if (td.error) throw new Error(`[transfer] ${td.error.message}`);
    }

    // ═══ PHASE 3: FINISH ═══
    const ff = new FormData();
    [["spherical", "false"], ["video_id", String(videoId)], ["target_id", adAccountId],
    ["source", "ads_interfaces"], ["waterfall_id", waterfallId], ["creator_product", "CORE_VIDEOS"],
    ["composer_entry_point_ref", "ads_power_editor"], ["composer_dialog_version", "null"],
    ["has_file_been_replaced", "false"], ["supports_chunking", "true"],
    ["upload_session_id", String(uploadSessionId)], ["upload_phase", "finish"],
    ["upload_source", "ads_interfaces"], ["title", fileName], ["thumbnail_type", "generated_default"],
    ].forEach(([k, v]) => ff.append(k, v));
    const fdText = await (await fetch(endpoint, { method: "POST", credentials: "include", headers: { "x_fb_video_waterfall_id": waterfallId }, body: ff })).text();
    console.log("[Video] FINISH →", fdText.substring(0, 200));
    const fd = JSON.parse(fdText);
    if (fd.error) throw new Error(`[finish] ${fd.error.message}`);
    console.log("[Video] FINISH OK", videoId);
    return { videoId, accessToken };
  } catch (e) {
    console.error("[Video] ERROR", e.message, e.stack);
    return { error: e.message };
  }
}

// ── Video tab event listeners (init sau DOMContentLoaded) ──
document.addEventListener("DOMContentLoaded", () => {
  const dropzone = document.getElementById("dropzone");
  const fileInput = document.getElementById("file-input");
  if (!dropzone) return;

  dropzone.addEventListener("click", () => fileInput.click());
  fileInput.addEventListener("change", e => handleVideoFiles(e.target.files));
  dropzone.addEventListener("dragover", e => { e.preventDefault(); dropzone.classList.add("drag-over"); });
  dropzone.addEventListener("dragleave", () => dropzone.classList.remove("drag-over"));
  dropzone.addEventListener("drop", e => { e.preventDefault(); dropzone.classList.remove("drag-over"); handleVideoFiles(e.dataTransfer.files); });
  document.getElementById("upload-btn").addEventListener("click", uploadAllVideos);

  // Nút Select Root cho tab Video — dùng chung logic với Image tab
  const videoSelectRootBtn = document.getElementById("video-select-root");
  if (videoSelectRootBtn) {
    videoSelectRootBtn.onclick = async function () {
      const response = await sendMessageToActiveTab({ type: "selectProjectRoot" });
      if (!response || !response.success) {
        const reason = response?.status?.lastError || "Project Root selection failed.";
        logVideo(reason);
        alert(reason);
      }
      await refreshProjectRootStatus();
    };
  }
});
