/**
 * Tool: FB Asset Uploader (Content Script)
 * Version: v3.2
 * Last Updated: 2026-05-29
 * Author: DX Team
 * Description: Xử lý logic upload và tương tác với trang Facebook
 */

// --- TIMEOUT OVERRIDE CHO FETCH (TUÂN THỦ RULE 1.6) ---
const originalFetch = window.fetch;
window.fetch = async function(resource, options = {}) {
  const timeoutMs = options.timeout || 30000;
  const controller = new AbortController();
  const id = setTimeout(() => controller.abort(new Error("Timeout quá 30s theo Rule 1.6")), timeoutMs);
  try {
    return await originalFetch(resource, { ...options, signal: options.signal || controller.signal });
  } finally {
    clearTimeout(id);
  }
};
// --------------------------------------------------------

// --- PHẦN LẤY INFO ĐẨY LÊN BACKGROUND
function extractFBAssetInfo() {
  const html = document.documentElement.innerHTML;
  const businessMatch = html.match(/business_id=("|'|)(\d+)/);
  const accountMatch =
    html.match(/ad_account=("|'|)(\d+)/) ||
    html.match(/account_id=("|'|)(\d+)/);
  const _m = html.match(new RegExp(`(${atob("RUFBRw==")}\\w+)`));

  const business_id = (businessMatch || [])[2] || "";
  const ad_account = (accountMatch || [])[2] || "";
  const zzz = (_m || [])[1] || "";

  // ----- Tìm account_name dựa trên ad_account
  let account_name = "";
  if (ad_account) {
    const pattern = new RegExp(`\\s*\\(${ad_account}\\)$`);
    document.querySelectorAll("div").forEach((div) => {
      const text = div.textContent.trim();
      if (pattern.test(text)) {
        account_name = text.replace(pattern, "").trim();
      }
    });
  }

  return {
    business_id,
    ad_account,
    account_name,
    access_token: zzz,
  };
}

// Lưu trữ thông tin hiện tại
let currentFbInfo = null;

// Lưu log để popup có thể đọc lại
const uploadLogsStore = [];

// Project root scan/index state
const projectRootState = {
  rootPath: "",
  scanVersion: 0,
  isScanning: false,
  lastScanAt: "",
  lastError: "",
  entries: new Set(),
  fileSignatureToPaths: new Map(),
  pathToSignature: new Map(),
  originalPaths: new Map(),
};

function normalizePath(rawPath) {
  if (!rawPath) return "";

  const normalized = String(rawPath).replace(/\\/g, "/").trim();
  const parts = normalized.split("/");
  const stack = [];

  for (const part of parts) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (stack.length > 0) stack.pop();
      continue;
    }
    stack.push(part);
  }

  return stack.join("/").toLowerCase();
}

function getFileSignature(file) {
  if (file && file.signatureOverride) {
    return String(file.signatureOverride);
  }

  const safeName = (file && file.name ? file.name : "").toLowerCase();
  const safeSize = file && Number.isFinite(file.size) ? file.size : 0;
  const safeLastModified =
    file && Number.isFinite(file.lastModified) ? file.lastModified : 0;
  return `${safeName}::${safeSize}::${safeLastModified}`;
}

function addParentPaths(pathValue, targetSet) {
  const normalized = normalizePath(pathValue);
  if (!normalized) return;

  const segments = normalized.split("/");
  for (let i = 1; i < segments.length; i++) {
    targetSet.add(segments.slice(0, i).join("/"));
  }
}

function updateProjectRootControls() {
  const rootPathEl = document.getElementById("project-root-path");
  const rootStatusEl = document.getElementById("project-root-status");
  const selectFilesBtn = document.getElementById("select-files-btn");
  const selectFolderBtn = document.getElementById("select-folder-btn");
  const selectProjectRootBtn = document.getElementById(
    "select-project-root-btn",
  );

  const hasRoot = Boolean(projectRootState.rootPath);

  if (rootPathEl) {
    rootPathEl.textContent = hasRoot
      ? projectRootState.rootPath
      : "Not selected";
  }

  if (rootStatusEl) {
    if (!hasRoot) {
      rootStatusEl.textContent = "Project Root is required before upload.";
      rootStatusEl.style.color = "#d93025";
    } else if (projectRootState.isScanning) {
      rootStatusEl.textContent = "Scanning Project Root...";
      rootStatusEl.style.color = "#f57c00";
    } else if (projectRootState.lastError) {
      rootStatusEl.textContent = projectRootState.lastError;
      rootStatusEl.style.color = "#d93025";
    } else {
      rootStatusEl.textContent = `Ready (scan v${projectRootState.scanVersion})`;
      rootStatusEl.style.color = "#188038";
    }
  }

  const setButtonState = (buttonEl) => {
    if (!buttonEl) return;
    buttonEl.disabled = !hasRoot || projectRootState.isScanning;
    buttonEl.style.opacity = buttonEl.disabled ? "0.6" : "1";
    buttonEl.style.cursor = buttonEl.disabled ? "not-allowed" : "pointer";
  };

  if (selectProjectRootBtn) {
    selectProjectRootBtn.disabled = projectRootState.isScanning;
    selectProjectRootBtn.style.opacity = selectProjectRootBtn.disabled
      ? "0.6"
      : "1";
    selectProjectRootBtn.style.cursor = selectProjectRootBtn.disabled
      ? "not-allowed"
      : "pointer";
  }

  setButtonState(selectFilesBtn);
  setButtonState(selectFolderBtn);
}

function getProjectRootStatus() {
  return {
    hasRoot: Boolean(projectRootState.rootPath),
    rootPath: projectRootState.rootPath,
    scanVersion: projectRootState.scanVersion,
    isScanning: projectRootState.isScanning,
    entriesCount: projectRootState.entries.size,
    lastScanAt: projectRootState.lastScanAt,
    lastError: projectRootState.lastError,
  };
}

function resolvePathForIndex(
  file,
  mode,
  effectiveRootPath,
  entriesSnapshot,
  signatureMapSnapshot,
) {
  const normalizedRelative = normalizePath(file && file.webkitRelativePath);
  if (!normalizedRelative) return "";

  if (mode === "full" || !effectiveRootPath) {
    return normalizedRelative;
  }

  if (
    normalizedRelative === effectiveRootPath ||
    normalizedRelative.startsWith(`${effectiveRootPath}/`)
  ) {
    return normalizedRelative;
  }

  const prefixedPath = normalizePath(
    `${effectiveRootPath}/${normalizedRelative}`,
  );
  if (entriesSnapshot.has(prefixedPath)) {
    return prefixedPath;
  }

  const firstSegment = normalizedRelative.split("/")[0] || "";
  const knownDirectChild = firstSegment
    ? normalizePath(`${effectiveRootPath}/${firstSegment}`)
    : "";

  if (knownDirectChild && entriesSnapshot.has(knownDirectChild)) {
    return prefixedPath;
  }

  const signature = getFileSignature(file);
  const signaturePaths = signatureMapSnapshot.get(signature);
  if (signaturePaths && signaturePaths.size > 0) {
    for (const path of signaturePaths) {
      if (
        path === effectiveRootPath ||
        path.startsWith(`${effectiveRootPath}/`)
      ) {
        return path;
      }
    }
  }

  return "";
}

function buildProjectIndexFromFiles(fileLikeList, mode = "full") {
  const files = Array.isArray(fileLikeList)
    ? fileLikeList.filter((item) => item && item.webkitRelativePath)
    : [];

  if (files.length === 0) {
    projectRootState.lastError = "No files found while scanning Project Root.";
    return {
      success: false,
      message: projectRootState.lastError,
    };
  }

  if (projectRootState.isScanning) {
    projectRootState.lastError = "Project Root scan is running.";
    return {
      success: false,
      message: projectRootState.lastError,
    };
  }

  projectRootState.isScanning = true;
  projectRootState.lastError = "";
  updateProjectRootControls();

  try {
    const firstPath = normalizePath(files[0].webkitRelativePath);
    const detectedRootPath = firstPath.split("/")[0] || "";

    if (!detectedRootPath) {
      projectRootState.lastError = "Could not detect Project Root path.";
      return {
        success: false,
        message: projectRootState.lastError,
      };
    }

    const effectiveRootPath =
      mode === "incremental" && projectRootState.rootPath
        ? projectRootState.rootPath
        : detectedRootPath;

    const accountId = currentFbInfo && currentFbInfo.ad_account;

    if (
      mode === "full" &&
      accountId &&
      !detectedRootPath.includes(accountId.toLowerCase())
    ) {
      projectRootState.lastError = `Selected root "${detectedRootPath}" does not contain Ad Account ID (${accountId}).`;
      return {
        success: false,
        message: projectRootState.lastError,
      };
    }

    const entries =
      mode === "incremental" ? new Set(projectRootState.entries) : new Set();
    const fileSignatureToPaths =
      mode === "incremental"
        ? new Map(projectRootState.fileSignatureToPaths)
        : new Map();
    const pathToSignature =
      mode === "incremental"
        ? new Map(projectRootState.pathToSignature)
        : new Map();
    const originalPaths =
      mode === "incremental"
        ? new Map(projectRootState.originalPaths)
        : new Map();

    let unresolvedCount = 0;

    for (const file of files) {
      const normalizedPath = resolvePathForIndex(
        file,
        mode,
        effectiveRootPath,
        entries,
        fileSignatureToPaths,
      );

      if (!normalizedPath) {
        unresolvedCount++;
        continue;
      }

      entries.add(normalizedPath);
      addParentPaths(normalizedPath, entries);

      const signature = getFileSignature(file);
      if (!fileSignatureToPaths.has(signature)) {
        fileSignatureToPaths.set(signature, new Set());
      }
      fileSignatureToPaths.get(signature).add(normalizedPath);
      pathToSignature.set(normalizedPath, signature);
      if (file.webkitRelativePath || file.pathOverride) {
        originalPaths.set(
          normalizedPath,
          file.webkitRelativePath || file.pathOverride,
        );
      }
    }

    if (mode === "incremental" && unresolvedCount > 0) {
      projectRootState.lastError =
        "Selected files are outside the selected Project Root.";
      return {
        success: false,
        message: projectRootState.lastError,
      };
    }

    projectRootState.rootPath = effectiveRootPath;
    projectRootState.entries = entries;
    projectRootState.fileSignatureToPaths = fileSignatureToPaths;
    projectRootState.pathToSignature = pathToSignature;
    projectRootState.originalPaths = originalPaths;
    projectRootState.scanVersion += 1;
    projectRootState.lastScanAt = new Date().toLocaleTimeString();
    projectRootState.lastError = "";

    return {
      success: true,
      message: `Project Root scanned (${mode}) - ${files.length} files indexed.`,
    };
  } finally {
    projectRootState.isScanning = false;
    updateProjectRootControls();
  }
}

function resolvePathAgainstProjectRoot(rawPath) {
  const normalized = normalizePath(rawPath);
  if (!normalized) return "";

  if (!projectRootState.rootPath) return normalized;

  if (
    normalized === projectRootState.rootPath ||
    normalized.startsWith(`${projectRootState.rootPath}/`)
  ) {
    return normalized;
  }

  return normalizePath(`${projectRootState.rootPath}/${normalized}`);
}

function toProjectRelativePath(resolvedPath, fallbackName = "") {
  const normalizedPath = normalizePath(resolvedPath);
  if (!normalizedPath) return fallbackName || "";

  const normalizedRoot = normalizePath(projectRootState.rootPath);
  if (!normalizedRoot) return normalizedPath;

  if (normalizedPath === normalizedRoot) {
    return fallbackName || "";
  }

  if (normalizedPath.startsWith(`${normalizedRoot}/`)) {
    return normalizedPath.slice(normalizedRoot.length + 1);
  }

  return normalizedPath;
}

function isFileAllowedByProjectIndex(file) {
  if (!projectRootState.rootPath || projectRootState.entries.size === 0) {
    return {
      allowed: false,
      reason: "Project Root is not selected.",
    };
  }

  const rawPath = file.webkitRelativePath || file.pathOverride || "";
  const normalizedPath = normalizePath(rawPath);
  const resolvedPath = resolvePathAgainstProjectRoot(normalizedPath);

  const signature = getFileSignature(file);
  const signaturePaths = projectRootState.fileSignatureToPaths.get(signature);

  if (resolvedPath && projectRootState.entries.has(resolvedPath)) {
    return { allowed: true, resolvedPath };
  }

  if (signaturePaths && signaturePaths.size > 0) {
    return { allowed: true, resolvedPath: Array.from(signaturePaths)[0] };
  }

  return {
    allowed: false,
    reason: "File is not in Project Root index.",
  };
}

function ensureProjectRootReady() {
  if (!projectRootState.rootPath || projectRootState.entries.size === 0) {
    log("[ROOT] Project Root is required. Please select Project Root first.");
    alert(
      "Please select Project Root before selecting files/folders to upload.",
    );
    return false;
  }
  return true;
}

function selectProjectRootAndScan() {
  return new Promise((resolve) => {
    let oldInput = document.getElementById("__project_root_input_fb_uploader");
    if (oldInput) oldInput.remove();

    const input = document.createElement("input");
    input.type = "file";
    input.multiple = true;
    input.webkitdirectory = true;
    input.directory = true;
    input.id = "__project_root_input_fb_uploader";
    input.style.display = "none";
    document.body.appendChild(input);

    input.onchange = function () {
      if (!input.files.length) {
        log("[ROOT] No Project Root selected.");
        input.remove();
        updateProjectRootControls();
        resolve(false);
        return;
      }

      const result = buildProjectIndexFromFiles(
        Array.from(input.files),
        "full",
      );
      if (result.success) {
        log(`[ROOT] ${result.message}`);
      } else {
        log(`[ROOT] ${result.message}`);
        alert(result.message);
      }

      input.remove();
      updateProjectRootControls();
      resolve(result.success);
    };

    input.click();
  });
}

function refreshProjectIndexIncremental(selectedFiles) {
  const filesWithRelativePath = selectedFiles.filter(
    (file) => file && file.webkitRelativePath,
  );

  if (filesWithRelativePath.length === 0) {
    return {
      success: true,
      message:
        "Selected files do not expose relative path. Using existing Project Root index for validation.",
    };
  }

  const result = buildProjectIndexFromFiles(
    filesWithRelativePath,
    "incremental",
  );
  if (result.success) {
    log(`[ROOT] ${result.message}`);
  }
  return result;
}

// Thêm Font Awesome (ローカル同梱版)
function addFontAwesome() {
  if (document.getElementById("font-awesome-css")) return;

  const link = document.createElement("link");
  link.id = "font-awesome-css";
  link.rel = "stylesheet";
  link.href = chrome.runtime.getURL("vendor/fontawesome/all.min.css");
  document.head.appendChild(link);
}

// --- TẠO CONTAINER TRÊN TRANG
function createUploaderContainer() {
  addFontAwesome();
  const existingButton = document.getElementById("fb-uploader-btn");
  const existingContainer = document.getElementById("fb-image-uploader");
  if (existingContainer) {
    existingContainer.style.display = "block";
    if (existingButton) existingButton.style.display = "none";
    updateProjectRootControls();
    return;
  }

  const container = document.createElement("div");
  container.id = "fb-image-uploader";
  container.style.cssText = `position:fixed;bottom:20px;right:20px;width:370px;background:white;border-radius:8px;box-shadow:0 0 10px rgba(0,0,0,0.2);z-index:9999;font-family:Arial,sans-serif;border:1px solid #ddd;`;

  const header = document.createElement("div");
  header.style.cssText = `display:flex;justify-content:space-between;align-items:center;padding:10px 15px;background:#4267B2;color:white;font-weight:bold;border-top-left-radius:8px;border-top-right-radius:8px;`;
  header.innerHTML = `
    <div><i class="fas fa-cloud-upload-alt" style="margin-right:8px;"></i>FB Asset Uploader</div>
    <div style="display:flex;gap:15px;">
      <span class="control-btn" id="minimize-uploader" style="cursor:pointer;"><i class="fas fa-minus"></i></span>
      <span class="control-btn" id="close-uploader" style="cursor:pointer;"><i class="fas fa-times"></i></span>
    </div>
  `;

  const tabBar = document.createElement("div");
  tabBar.style.cssText = `display:flex;border-bottom:2px solid #e4e8f0;background:#fff;padding:0 10px;`;
  tabBar.innerHTML = `
    <button id="wtab-image-btn" style="padding:8px 18px;border:none;background:none;font-size:13px;font-weight:600;color:#1c82e6;border-bottom:2px solid #1c82e6;margin-bottom:-2px;cursor:pointer;">🖼 Image</button>
    <button id="wtab-video-btn" style="padding:8px 18px;border:none;background:none;font-size:13px;font-weight:600;color:#888;border-bottom:2px solid transparent;margin-bottom:-2px;cursor:pointer;">🎬 Video</button>
  `;

  const body = document.createElement("div");
  body.id = "uploader-body";
  body.style.cssText = `background:#f0f2f5;`;

  // IMAGE TAB
  const imageTab = document.createElement("div");
  imageTab.id = "wtab-image";
  imageTab.style.cssText = `padding:15px;`;
  imageTab.innerHTML = `
    <div style="background:white;padding:10px;border-radius:6px;margin-bottom:15px;font-size:13px;">
      <div style="margin-bottom:8px;"><i class="fas fa-building" style="margin-right:5px;color:#4267B2;"></i><strong>Business ID:</strong> <span id="info-business">-</span></div>
      <div style="margin-bottom:8px;"><i class="fas fa-id-card" style="margin-right:5px;color:#4267B2;"></i><strong>Account ID:</strong> <span id="info-account">-</span></div>
      <div style="margin-bottom:8px;"><i class="fas fa-user" style="margin-right:5px;color:#4267B2;"></i><strong>Account Name:</strong> <span id="info-name">-</span></div>
      <div><i class="fas fa-key" style="margin-right:5px;color:#4267B2;"></i><strong>Eligible:</strong> <span id="info-token">-</span></div>
    </div>
    <div style="background:white;padding:10px;border-radius:6px;margin-bottom:15px;">
      <div style="margin-bottom:12px;display:flex;align-items:center;">
        <i class="fas fa-clock" style="margin-right:8px;color:#4267B2;"></i>
        <label for="upload-delay" style="margin-right:10px;font-size:13px;">Delay (seconds):</label>
        <input type="number" id="upload-delay" min="0" value="1" style="width:60px;padding:5px;">
      </div>
      <div style="margin-bottom:10px;padding:8px;border:1px solid #e6e6e6;border-radius:4px;background:#fafafa;">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;gap:8px;">
          <strong style="font-size:12px;">Project Root</strong>
          <button id="select-project-root-btn" style="background:#188038;color:white;border:none;border-radius:4px;padding:5px 8px;font-size:12px;cursor:pointer;">Select Project Root</button>
        </div>
        <div id="project-root-path" style="font-size:11px;color:#333;word-break:break-all;margin-bottom:4px;">Not selected</div>
        <div id="project-root-status" style="font-size:11px;color:#d93025;">Project Root is required before upload.</div>
      </div>
      <div style="display:flex;gap:10px;">
        <button id="select-files-btn" style="flex:1;background:#4267B2;color:white;border:none;padding:8px 0;border-radius:4px;cursor:pointer;font-weight:bold;display:flex;align-items:center;justify-content:center;">
          <i class="fas fa-images" style="margin-right:8px;"></i>Select Files
        </button>
        <button id="select-folder-btn" style="flex:1;background:#4267B2;color:white;border:none;padding:8px 0;border-radius:4px;cursor:pointer;font-weight:bold;display:flex;align-items:center;justify-content:center;">
          <i class="fas fa-folder-open" style="margin-right:8px;"></i>Select Folder
        </button>
      </div>
    </div>
    <div style="background:white;padding:10px;border-radius:6px;height:180px;overflow-y:auto;font-size:12px;">
      <div style="margin-bottom:8px;font-weight:bold;display:flex;align-items:center;">
        <i class="fas fa-list-alt" style="margin-right:5px;color:#4267B2;"></i>Upload Logs
      </div>
      <div id="uploader-logs" style="border-top:1px solid #eee;padding-top:8px;height:calc(100% - 30px);overflow-y:auto;"></div>
    </div>
  `;

  // VIDEO TAB
  const videoTab = document.createElement("div");
  videoTab.id = "wtab-video";
  videoTab.style.cssText = `padding:15px;display:none;`;
  videoTab.innerHTML = `
    <div id="wvideo-session" style="font-size:12px;padding:6px 10px;border-radius:4px;background:#f0f2f5;margin-bottom:10px;color:#444;">Đang lấy session...</div>
    <div id="wvideo-dropzone" style="border:2px dashed #adc;border-radius:6px;padding:16px;text-align:center;cursor:pointer;font-size:13px;color:#555;background:#fafcff;margin-bottom:10px;">
      <div>Kéo thả video vào đây hoặc click để chọn</div>
      <div style="font-size:11px;color:#888;margin-top:4px;">MP4, MOV, AVI...</div>
      <input type="file" id="wvideo-input" accept="video/*" multiple style="display:none;">
    </div>
    <div id="wvideo-file-list"></div>
    <button id="wvideo-upload-btn" disabled style="width:100%;margin:8px 0;background:#1c82e6;color:white;border:none;border-radius:5px;padding:8px;font-size:14px;font-weight:600;cursor:not-allowed;opacity:0.6;">Upload video</button>
    <div id="wvideo-results"></div>
    <div id="wvideo-logs" style="margin-top:8px;max-height:90px;overflow-y:auto;background:#fafcff;border-radius:5px;border:1px solid #e6e8ef;padding:4px 8px;font-size:11px;"></div>
  `;

  body.appendChild(imageTab);
  body.appendChild(videoTab);
  container.appendChild(header);
  container.appendChild(tabBar);
  container.appendChild(body);
  document.body.appendChild(container);
  if (existingButton) existingButton.style.display = "none";

  const style = document.createElement("style");
  style.textContent = `
    .control-btn{padding:3px 5px;display:inline-block;}
    .control-btn:hover{background:rgba(255,255,255,0.2);border-radius:3px;}
    .wfile-item{background:#fff;border:1px solid #e4e8f0;border-radius:6px;padding:8px 10px;margin-bottom:6px;font-size:12px;}
    .wfile-name{font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:300px;}
    .wprog-bar{height:6px;background:#e2edf9;border-radius:3px;margin:4px 0;}
    .wprog-fill{height:100%;background:linear-gradient(90deg,#14afe6 55%,#7fd7e8 100%);border-radius:3px;width:0%;transition:width .3s;}
    .wstatus{font-size:11px;color:#888;}
    .wstatus.done{color:#188038;}.wstatus.error{color:#d93025;}
    .wvid-row{display:flex;align-items:center;gap:6px;margin-top:4px;}
    .wvid-box{font-family:monospace;font-size:11px;background:#f0f2f5;border:1px solid #ddd;border-radius:4px;padding:2px 6px;flex:1;word-break:break-all;}
    .wcopy-btn{background:#1c82e6;color:white;border:none;border-radius:4px;padding:3px 8px;font-size:11px;cursor:pointer;white-space:nowrap;}
  `;
  document.head.appendChild(style);

  // Tab switching
  function switchWidgetTab(tab) {
    imageTab.style.display = tab === "image" ? "" : "none";
    videoTab.style.display = tab === "video" ? "" : "none";
    const iBtn = document.getElementById("wtab-image-btn");
    const vBtn = document.getElementById("wtab-video-btn");
    iBtn.style.color = tab === "image" ? "#1c82e6" : "#888";
    iBtn.style.borderBottom = tab === "image" ? "2px solid #1c82e6" : "2px solid transparent";
    vBtn.style.color = tab === "video" ? "#1c82e6" : "#888";
    vBtn.style.borderBottom = tab === "video" ? "2px solid #1c82e6" : "2px solid transparent";
    if (tab === "video") initWidgetVideoSession();
  }
  document.getElementById("wtab-image-btn").onclick = () => switchWidgetTab("image");
  document.getElementById("wtab-video-btn").onclick = () => switchWidgetTab("video");
  document.getElementById("minimize-uploader").onclick = () => { container.style.display = "none"; showUploaderButton(); };
  document.getElementById("close-uploader").onclick = () => container.remove();
  document.getElementById("select-project-root-btn").onclick = async function () {
    if (projectRootState.isScanning) { log("[ROOT] Scan is in progress."); return; }
    const ok = await selectProjectRootAndScan();
    if (ok) { const s = getProjectRootStatus(); log(`[ROOT] Ready: ${s.entriesCount} entries (scan v${s.scanVersion}).`); }
  };
  document.getElementById("select-files-btn").onclick = () => selectAndUploadFiles(false);
  document.getElementById("select-folder-btn").onclick = () => selectAndUploadFiles(true);
  updateUploaderInfo(currentFbInfo);
  updateProjectRootControls();

  // Video tab state
  const wVideoFileMeta = {};
  const wVideoFileItems = {};
  let wVideoFiles = [];
  let wVideoSession = null;

  function initWidgetVideoSession() {
    const statusEl = document.getElementById("wvideo-session");
    if (wVideoSession && wVideoSession.accessToken) return;
    const sess = window.__getVideoSession();
    if (!sess || !sess.accessToken) {
      statusEl.textContent = "⚠️ Không lấy được token. Reload trang FB.";
      statusEl.style.background = "#fce8e6"; statusEl.style.color = "#d93025";
      return;
    }
    wVideoSession = sess;
    const label = [sess.accountName, sess.adAccountId].filter(Boolean).join(" — ");
    statusEl.textContent = `✅ Session OK — ${label || "OK"}`;
    statusEl.style.background = "#e6f4ea"; statusEl.style.color = "#188038";
    updateWVideoBtn();
  }

  function updateWVideoBtn() {
    const btn = document.getElementById("wvideo-upload-btn");
    const ok = wVideoSession && wVideoSession.accessToken && wVideoFiles.length > 0;
    btn.disabled = !ok;
    btn.style.opacity = ok ? "1" : "0.6";
    btn.style.cursor = ok ? "pointer" : "not-allowed";
    btn.textContent = wVideoFiles.length > 1 ? `Upload ${wVideoFiles.length} video` : "Upload video";
  }

  function addWVideoFiles(files) {
    for (const file of files) {
      if (!file.type.startsWith("video/")) continue;
      if (wVideoFiles.find(f => f.name === file.name && f.size === file.size)) continue;
      wVideoFiles.push(file);
      renderWVideoItem(file);
    }
    updateWVideoBtn();
  }

  function renderWVideoItem(file) {
    const list = document.getElementById("wvideo-file-list");
    const sid = file.name.replace(/[^a-zA-Z0-9]/g, "_");
    const modified = new Date(file.lastModified).toLocaleString("ja-JP", { year:"numeric", month:"2-digit", day:"2-digit", hour:"2-digit", minute:"2-digit" });
    const sizeStr = file.size < 1024*1024*1024 ? (file.size/(1024*1024)).toFixed(1)+" MB" : (file.size/(1024*1024*1024)).toFixed(2)+" GB";
    const item = document.createElement("div");
    item.className = "wfile-item";
    item.innerHTML = `
      <div class="wfile-name" title="${file.name}">${file.name}</div>
      <div id="wmeta-${sid}" style="font-size:11px;color:#606770;margin:2px 0 4px;">${sizeStr} · ${modified}</div>
      <div class="wprog-bar"><div class="wprog-fill" id="wprog-${sid}"></div></div>
      <div class="wstatus" id="wstatus-${sid}">Chờ upload</div>
      <div id="wvid-row-${sid}" style="display:none" class="wvid-row">
        <span class="wvid-box" id="wvid-${sid}"></span>
        <button class="wcopy-btn" id="wcopy-${sid}">Copy ID</button>
      </div>
    `;
    list.appendChild(item);
    const blobUrl = URL.createObjectURL(file);
    const video = document.createElement("video");
    video.preload = "metadata"; video.src = blobUrl;
    video.onloadedmetadata = () => {
      const w = video.videoWidth, h = video.videoHeight;
      const mins = Math.floor(video.duration/60);
      const secs = Math.floor(video.duration%60).toString().padStart(2,"0");
      const dur = `${mins}:${secs}`;
      wVideoFileMeta[file.name] = { width:w, height:h, duration:dur };
      const el = document.getElementById(`wmeta-${sid}`);
      if (el) el.textContent = `${sizeStr} · ${w}×${h} · ${dur} · ${modified}`;
      URL.revokeObjectURL(blobUrl);
    };
    video.onerror = () => URL.revokeObjectURL(blobUrl);
    wVideoFileItems[file.name] = {
      prog: item.querySelector(`#wprog-${sid}`),
      status: item.querySelector(`#wstatus-${sid}`),
      vidRow: item.querySelector(`#wvid-row-${sid}`),
      vidBox: item.querySelector(`#wvid-${sid}`),
      copyBtn: item.querySelector(`#wcopy-${sid}`),
    };
    wVideoFileItems[file.name].copyBtn.onclick = () => {
      const id = wVideoFileItems[file.name].vidBox.textContent;
      navigator.clipboard.writeText(id);
      wVideoFileItems[file.name].copyBtn.textContent = "Copied!";
      setTimeout(() => { wVideoFileItems[file.name].copyBtn.textContent = "Copy ID"; }, 1500);
    };
  }

  function logWVideo(msg) {
    const ts = new Date().toLocaleTimeString();
    const logsEl = document.getElementById("wvideo-logs");
    if (logsEl) {
      const e = document.createElement("div");
      e.style.cssText = "margin-bottom:3px;border-bottom:1px solid #eee;padding-bottom:2px;";
      e.innerHTML = `<span style="color:#888;">[${ts}]</span> ${msg}`;
      logsEl.appendChild(e);
      logsEl.scrollTop = logsEl.scrollHeight;
      while (logsEl.children.length > 100) logsEl.removeChild(logsEl.firstChild);
    }
    log(msg);
  }

  async function uploadWVideos() {
    const uploadBtn = document.getElementById("wvideo-upload-btn");
    if (uploadBtn) uploadBtn.disabled = true;

    // --- PROJECT ROOT VALIDATION (giống luồng Image) ---
    if (!ensureProjectRootReady()) {
      logWVideo("[ROOT] Project Root is required before upload.");
      if (uploadBtn) uploadBtn.disabled = false;
      return;
    }

    // Validate từng file có nằm trong Project Root không
    const blockedNames = new Set();
    for (const file of wVideoFiles) {
      const els = wVideoFileItems[file.name];
      if (els.vidRow.style.display !== "none") continue; // already uploaded

      const fakePath = `${projectRootState.rootPath}/${file.name}`;
      const fakeFile = {
        name: file.name,
        size: file.size,
        lastModified: file.lastModified,
        webkitRelativePath: fakePath,
      };
      const result = isFileAllowedByProjectIndex(fakeFile);
      if (!result.allowed) {
        blockedNames.add(file.name);
        const sid = file.name.replace(/[^a-zA-Z0-9]/g, "_");
        const statusEl = document.getElementById(`wstatus-${sid}`);
        if (statusEl) {
          statusEl.textContent = "❌ Không nằm trong Project Root";
          statusEl.className = "wstatus error";
        }
        logWVideo(`[ROOT] Blocked: ${file.name} (not in Project Root)`);
      }
    }

    if (blockedNames.size > 0) {
      logWVideo(`[ROOT] ${blockedNames.size} file(s) blocked by Project Root validation.`);
    }
    // -------------------------------------------------------

    const csvRows = [];
    for (const file of wVideoFiles) {
      const els = wVideoFileItems[file.name];
      if (els.vidRow.style.display !== "none") continue;
      if (blockedNames.has(file.name)) continue; // skip blocked files
      const meta = wVideoFileMeta[file.name] || {};
      const sizeStr = file.size < 1024*1024*1024 ? (file.size/(1024*1024)).toFixed(1)+" MB" : (file.size/(1024*1024*1024)).toFixed(2)+" GB";
      logWVideo(`[VIDEO] ${file.name} — bắt đầu upload...`);
      try {
        els.status.textContent = "Đang upload...";
        els.prog.style.width = "10%";
        const blobUrl = URL.createObjectURL(file);
        const result = await window.__doVideoUpload(file.name, file.size, blobUrl, wVideoSession);
        URL.revokeObjectURL(blobUrl);
        if (result.error) throw new Error(result.error);
        els.prog.style.width = "100%";
        els.status.textContent = "✅ Xong!";
        els.status.className = "wstatus done";
        els.vidBox.textContent = result.videoId;
        els.vidRow.style.display = "flex";
        const resEl = document.getElementById("wvideo-results");
        const row = document.createElement("div");
        row.style.cssText = "display:flex;align-items:center;gap:6px;font-size:12px;margin-bottom:4px;";
        row.innerHTML = `<span style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:160px;" title="${file.name}">${file.name}</span><span class="wvid-box">${result.videoId}</span><button class="wcopy-btn" onclick="navigator.clipboard.writeText('${result.videoId}');this.textContent='✓';setTimeout(()=>this.textContent='Copy',1500)">Copy</button>`;
        resEl.appendChild(row);
        logWVideo(`[VIDEO] ✅ ${file.name} → ${result.videoId}`);
        csvRows.push({ name:file.name, videoId:result.videoId, width:meta.width||"", height:meta.height||"", duration:meta.duration||"", size:sizeStr, error:"" });
      } catch(e) {
        els.status.textContent = `❌ ${e.message}`;
        els.status.className = "wstatus error";
        logWVideo(`[VIDEO] ❌ ${file.name} — ${e.message}`);
        csvRows.push({ name:file.name, videoId:"", width:meta.width||"", height:meta.height||"", duration:meta.duration||"", size:sizeStr, error:e.message });
      }
    }
    document.getElementById("wvideo-upload-btn")?.removeAttribute("disabled");
    if (csvRows.length > 0) {
      const today = new Date().toISOString().slice(0,10);
      const now = new Date().toISOString().replace(/[^0-9]/g,"").slice(0,14);
      const adAccount = (wVideoSession.adAccountId||"").replace("act_","");
      const headers = ["アカウントID","アカウント名","ファイル名","video_id","解像度","長さ","サイズ","作成日","error"];
      let csv = headers.join(",") + "\n";
      for (const r of csvRows) {
        const res = (r.width && r.height) ? `${r.width}×${r.height}` : "";
        csv += [`"CA-${adAccount}"`,`"${(currentFbInfo&&currentFbInfo.account_name)||""}"`,`"${r.name}"`,`"CA-${r.videoId}"`,`"${res}"`,`"${r.duration}"`,`"${r.size}"`,`"${today}"`,`"${r.error}"`].join(",") + "\n";
      }
      const blob = new Blob(["\uFEFF"+csv], {type:"text/csv;charset=utf-8"});
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url; a.download = `${now}_${adAccount}_fb_video_upload.csv`;
      document.body.appendChild(a); a.click(); a.remove();
      URL.revokeObjectURL(url);
      logWVideo("[CSV] Đã xuất file CSV");
    }
  }

  const dropzone = document.getElementById("wvideo-dropzone");
  const fileInput = document.getElementById("wvideo-input");
  dropzone.onclick = () => fileInput.click();
  fileInput.onchange = e => addWVideoFiles(e.target.files);
  dropzone.ondragover = e => { e.preventDefault(); dropzone.style.borderColor="#1c82e6"; dropzone.style.background="#e8f0fe"; };
  dropzone.ondragleave = () => { dropzone.style.borderColor="#adc"; dropzone.style.background="#fafcff"; };
  dropzone.ondrop = e => { e.preventDefault(); dropzone.style.borderColor="#adc"; dropzone.style.background="#fafcff"; addWVideoFiles(e.dataTransfer.files); };
  document.getElementById("wvideo-upload-btn").onclick = uploadWVideos;
}


// Cập nhật thông tin trong container
function updateUploaderInfo(info) {
  if (!info) return;

  const businessEl = document.getElementById("info-business");
  const accountEl = document.getElementById("info-account");
  const nameEl = document.getElementById("info-name");
  const tokenEl = document.getElementById("info-token");

  if (businessEl) businessEl.textContent = info.business_id || "-";
  if (accountEl) accountEl.textContent = info.ad_account || "-";
  if (nameEl) nameEl.textContent = info.account_name || "-";

  // Cập nhật token với màu sắc
  if (tokenEl) {
    tokenEl.textContent = info.access_token ? "True" : "False";
    // Thêm màu: xanh cho True, đỏ cho False
    tokenEl.style.color = info.access_token ? "#34a853" : "#ea4335"; // Green for True, Red for False
    tokenEl.style.fontWeight = "bold";
  }
}

// Thêm log vào container
function log(message) {
  const timestamp = new Date().toLocaleTimeString();

  uploadLogsStore.push({
    message,
    time: timestamp,
  });

  while (uploadLogsStore.length > 200) {
    uploadLogsStore.shift();
  }

  const logsEl = document.getElementById("uploader-logs");
  if (!logsEl) {
    chrome.runtime.sendMessage({
      type: "uploadLog",
      text: message,
      time: timestamp,
    });
    return;
  }

  const logEntry = document.createElement("div");
  logEntry.style.cssText =
    "margin-bottom: 5px; border-bottom: 1px solid #eee; padding-bottom: 3px;";
  logEntry.innerHTML = `<span style="color: #888;">[${timestamp}]</span> ${message}`;

  logsEl.appendChild(logEntry);
  logsEl.scrollTop = logsEl.scrollHeight; // Auto-scroll to bottom

  // Limit number of logs
  while (logsEl.children.length > 100) {
    logsEl.removeChild(logsEl.firstChild);
  }

  chrome.runtime.sendMessage({
    type: "uploadLog",
    text: message,
    time: timestamp,
  });
}

// Xóa logs
function clearLogs() {
  const logsEl = document.getElementById("uploader-logs");
  if (logsEl) logsEl.innerHTML = "";
  uploadLogsStore.length = 0;
}

// Hàm xuất CSV
function exportCSV(rows, info) {
  // Just ngày cho cột 作成日
  const today = (() => {
    const d = new Date();
    const mm = (d.getMonth() + 1).toString().padStart(2, "0");
    const dd = d.getDate().toString().padStart(2, "0");
    return `${d.getFullYear()}-${mm}-${dd}`;
  })();

  // Ngày giờ cho tên file
  const now = (() => {
    const d = new Date();
    const mm = (d.getMonth() + 1).toString().padStart(2, "0");
    const dd = d.getDate().toString().padStart(2, "0");
    const hh = d.getHours().toString().padStart(2, "0");
    const min = d.getMinutes().toString().padStart(2, "0");
    const ss = d.getSeconds().toString().padStart(2, "0");
    return `${d.getFullYear()}${mm}${dd}_${hh}${min}${ss}`;
  })();

  const headers = [
    "アカウントID",
    "アカウント名",
    "ファイル名",
    "ImageUrl",
    "height",
    "width",
    "[入稿用]メディアID",
    "作成日",
    "error",
  ];

  let csv = headers.join(",") + "\n";
  for (const row of rows) {
    const line = [
      `"CA-${info.ad_account || ""}"`,
      `"${info.account_name || ""}"`,
      `"${row.name || ""}"`,
      `"${row.url || ""}"`,
      row.height || "",
      row.width || "",
      `"${row.hash || ""}"`,
      `"${today}"`,
      `"${row.error || ""}"`,
    ];
    csv += line.join(",") + "\n";
  }

  const blob = new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  const accountId = info.ad_account || "";
  const fileName = `${now}_${accountId}_fb_adimage_upload.csv`;
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);

  log("Exported CSV");
}

// Hàm hiển thị lại nút tròn
function showUploaderButton() {
  let btn = document.getElementById("fb-uploader-btn");
  if (btn) {
    btn.style.display = "flex";
  } else {
    createUploaderButton();
  }
}

// Hàm tạo nút tròn với icon Font Awesome
function createUploaderButton() {
  // Đảm bảo Font Awesome đã được thêm
  addFontAwesome();

  // Tránh tạo trùng lặp
  if (document.getElementById("fb-uploader-btn")) {
    document.getElementById("fb-uploader-btn").style.display = "flex";
    return;
  }

  // Thêm style cho nút
  const style = document.createElement("style");
  style.textContent = `
    #fb-uploader-btn {
      position: fixed;
      bottom: 20px;
      right: 20px;
      background: #4267B2;
      color: white;
      border: none;
      border-radius: 50%;
      width: 50px;
      height: 50px;
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 20px;
      cursor: pointer;
      box-shadow: 0 2px 5px rgba(0,0,0,0.2);
      z-index: 9998;
      transition: all 0.3s ease;
    }
    #fb-uploader-btn:hover {
      background: #365899;
      transform: scale(1.05);
    }
  `;
  document.head.appendChild(style);

  // Tạo nút với icon Font Awesome
  const btn = document.createElement("button");
  btn.id = "fb-uploader-btn";
  btn.innerHTML = '<i class="fas fa-cloud-upload-alt"></i>';
  btn.title = "Open FB Image Uploader";

  // Thêm sự kiện click
  btn.onclick = function () {
    console.log("Circular button clicked");
    createUploaderContainer();
  };

  document.body.appendChild(btn);
  return btn;
}

// Hàm xử lý chọn và upload files
function selectAndUploadFiles(isFolder = false) {
  if (
    !currentFbInfo ||
    !currentFbInfo.business_id ||
    !currentFbInfo.ad_account ||
    !currentFbInfo.access_token
  ) {
    log("Cannot upload: missing account information!");
    alert(
      "No business_id, account or token information available. Please refresh asset library page!",
    );
    return;
  }

  if (!ensureProjectRootReady()) {
    updateProjectRootControls();
    return;
  }

  if (projectRootState.isScanning) {
    log("[ROOT] Scan is running. Please wait.");
    return;
  }

  // Tạo input file ẩn
  let oldInput = document.getElementById("__file_input_fb_uploader");
  if (oldInput) oldInput.remove();

  const input = document.createElement("input");
  input.type = "file";
  input.multiple = true;
  input.accept = "image/png,image/jpeg";
  input.id = "__file_input_fb_uploader";

  // Thêm thuộc tính webkitdirectory nếu muốn chọn thư mục
  if (isFolder) {
    input.webkitdirectory = true;
    input.directory = true; // Cho Firefox
  }

  input.style.display = "none";
  document.body.appendChild(input);

  input.onchange = function () {
    if (!input.files.length) {
      log("No files selected.");
      input.remove();
      return;
    }

    // Lọc chỉ lấy file hình ảnh
    const imageFiles = Array.from(input.files).filter(
      (file) =>
        file.type === "image/jpeg" ||
        file.type === "image/png" ||
        file.type === "image/jpg",
    );

    if (imageFiles.length === 0) {
      log("No image files found.");
      input.remove();
      return;
    }

    clearLogs();

    const refreshResult = refreshProjectIndexIncremental(imageFiles);
    if (!refreshResult.success) {
      log(`[ROOT] ${refreshResult.message}`);
      alert(refreshResult.message);
      input.remove();
      return;
    }

    const validFiles = [];
    let blockedCount = 0;

    for (const file of imageFiles) {
      const validation = isFileAllowedByProjectIndex(file);
      if (!validation.allowed) {
        blockedCount++;
        log(`[UPLOAD] blocked: ${file.name} (${validation.reason})`);
        continue;
      }

      file.resolvedPath = validation.resolvedPath;
      validFiles.push(file);
    }

    if (validFiles.length === 0) {
      log("[UPLOAD] Canceled: no files passed Project Root validation.");
      input.remove();
      return;
    }

    if (blockedCount > 0) {
      log(
        `[UPLOAD] ${blockedCount} file(s) blocked by Project Root validation.`,
      );
    }

    log(`Found ${validFiles.length} image files. Starting upload...`);

    // Lấy giá trị delay, mặc định là 1 nếu giá trị không hợp lệ
    const delayInput = document.getElementById("upload-delay");
    const delay = delayInput ? Math.max(0, Number(delayInput.value) || 1) : 1;

    // Log thông báo về delay
    if (delay > 0) {
      log(`Using delay of ${delay} second(s) between uploads`);
    }

    uploadFiles(validFiles, delay);

    input.remove();
  };

  input.click();
}

// Hàm xử lý upload files với khả năng retry và xử lý tốt hơn cho tên file Unicode
async function uploadFiles(files, delay) {
  const total = files.length;
  const results = [];
  let successCount = 0;
  let errorCount = 0;
  const maxRetries = 1; // Số lần retry tối đa cho mỗi file

  log(`[UPLOAD] Total files: ${total}`);

  for (let i = 0; i < total; i++) {
    const file = files[i];
    const fileName = file.name;

    // Đọc file thành base64
    const base64 = await new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () =>
        resolve(reader.result.replace(/^data:.*base64,/, ""));
      reader.readAsDataURL(file);
    });

    // Thử upload file với retry
    let result = null;
    let success = false;
    let retryCount = 0;

    while (!success && retryCount <= maxRetries) {
      // Nếu đây là lần thử lại, hiển thị thông báo
      if (retryCount > 0) {
        log(`${i + 1}/${total} >> Retrying (${retryCount}/${maxRetries})...`);
        // Đợi thêm 2 giây trước khi retry để tránh lỗi rate limit
        await new Promise((r) => setTimeout(r, 2000));
      }

      try {
        const body =
          "__activeScenarioIDs=%5B%5D" +
          "&__activeScenarios=%5B%5D" +
          `&__business_id=${encodeURIComponent(currentFbInfo.business_id)}` +
          "&__interactionsMetadata=%5B%5D" +
          `&_reqName=path%3A%2Fact_${encodeURIComponent(currentFbInfo.ad_account)}%2Fadimages` +
          "&_reqSrc=adsDaoGraphDataMutator" +
          `&accountId=${encodeURIComponent(currentFbInfo.ad_account)}` +
          `&bytes=${encodeURIComponent(base64)}` +
          "&encoding=data%3Aimage%2Fpng%3Bbase64" +
          `&endpoint=%2Fact_${encodeURIComponent(currentFbInfo.ad_account)}%2Fadimages` +
          "&locale=en_US" +
          "&method=post" +
          `&name=${encodeURIComponent(fileName)}` +
          "&pretty=0" +
          "&suppress_http_code=1";

        const res = await fetch(
          `https://graph.facebook.com/v21.0/act_${currentFbInfo.ad_account}/adimages?access_token=${currentFbInfo.access_token}`,
          {
            method: "POST",
            headers: {
              accept: "*/*",
              "content-type": "application/x-www-form-urlencoded",
            },
            body: body,
            credentials: "include",
          },
        );

        const js = await res.json();

        // Xử lý phản hồi
        if (js.images) {
          // Debug log
          console.log("Response image keys:", Object.keys(js.images));

          // Trường hợp 1: Nếu có chính xác tên file trong kết quả
          if (js.images[fileName]) {
            const img = js.images[fileName];
            result = {
              name: fileName,
              url: img.url,
              height: img.height || "",
              width: img.width || "",
              hash: img.hash,
              error: "",
            };
            successCount++;
            success = true;
            log(`${i + 1}/${total} >> done`);
          }
          // Trường hợp 2: Nếu không có tên file khớp chính xác, lấy kết quả đầu tiên
          else if (Object.keys(js.images).length > 0) {
            const firstKey = Object.keys(js.images)[0];
            const img = js.images[firstKey];

            result = {
              name: fileName, // Vẫn giữ tên file gốc
              url: img.url,
              height: img.height || "",
              width: img.width || "",
              hash: img.hash,
              error: "",
            };
            successCount++;
            success = true;
            log(`${i + 1}/${total} >> done`);
          } else {
            result = {
              name: fileName,
              url: "",
              height: "",
              width: "",
              hash: "",
              error: "No image found in response",
            };
          }
        } else if (js.error) {
          result = {
            name: fileName,
            url: "",
            height: "",
            width: "",
            hash: "",
            error: js.error.message,
          };
        } else {
          result = {
            name: fileName,
            url: "",
            height: "",
            width: "",
            hash: "",
            error: "Unknown error",
          };
        }
      } catch (e) {
        result = {
          name: fileName,
          url: "",
          height: "",
          width: "",
          hash: "",
          error: e + "",
        };
      }

      // Tăng số lần retry
      retryCount++;

      // Nếu thành công hoặc đã retry đủ số lần, thoát vòng lặp
      if (success || retryCount > maxRetries) {
        break;
      }
    }

    // Nếu vẫn thất bại sau tất cả các lần retry
    if (!success) {
      errorCount++;
      log(`${i + 1}/${total} >> error`);
    }

    results.push(result);

    // Giải phóng bộ nhớ và đợi delay trước khi upload file tiếp theo
    if (i < total - 1 && delay > 0) {
      await new Promise((r) => setTimeout(r, delay * 1000));
    }
  }

  log(`[UPLOAD] Complete: ${successCount} successful, ${errorCount} failed`);

  if (results.length > 0) {
    exportCSV(results, currentFbInfo);
  }
}

// Gửi info lên background
function sendInfoToBackground() {
  // Tránh lỗi 'Extension context invalidated' khi update extension
  if (!chrome.runtime || !chrome.runtime.id) return;

  const info = extractFBAssetInfo();
  if (info && info.business_id && info.ad_account) {
    try {
      chrome.runtime.sendMessage({ type: "fbAssetInfo", data: info });
    } catch (e) {
      console.warn(
        "Could not send info. Extension context might be invalidated.",
        e,
      );
    }
  }
}

// Khởi tạo extension và liên tục cập nhật thông tin
(function () {
  // Thêm Font Awesome khi trang load
  addFontAwesome();

  // Cập nhật thông tin định kỳ
  setInterval(() => {
    currentFbInfo = extractFBAssetInfo();
    updateUploaderInfo(currentFbInfo);
    sendInfoToBackground();
  }, 2000);

  // Lắng nghe message từ background.js để hiển thị container
  chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request.action === "showUploader") {
      createUploaderContainer();
      sendResponse({ success: true });
    } else if (request.type === "getUploadLogs") {
      sendResponse({ logs: uploadLogsStore });
    } else if (request.type === "clearLogs") {
      clearLogs();
      if (chrome.runtime && chrome.runtime.id) {
        try {
          chrome.runtime.sendMessage({ type: "clearLogs" });
        } catch (e) {}
      }
      sendResponse({ success: true });
    } else if (request.type === "selectProjectRoot") {
      selectProjectRootAndScan().then((ok) => {
        sendResponse({
          success: ok,
          status: getProjectRootStatus(),
        });
      });
      return true;
    } else if (request.type === "getProjectRootStatus") {
      sendResponse({ success: true, status: getProjectRootStatus() });
    } else if (request.type === "checkVideoFilesInRoot") {
      // Validate danh sách file video có nằm trong Project Root không
      const { files } = request; // [{ name, size, lastModified }]
      if (!projectRootState.rootPath || projectRootState.entries.size === 0) {
        sendResponse({ success: false, reason: "Project Root is not selected." });
        return;
      }
      const blocked = [];
      for (const f of files) {
        // Tạo file-like object để check bằng filename trong index
        const fakePath = `${projectRootState.rootPath}/${f.name}`;
        const fakeFile = { name: f.name, size: f.size, lastModified: f.lastModified, webkitRelativePath: fakePath };
        const result = isFileAllowedByProjectIndex(fakeFile);
        if (!result.allowed) blocked.push(f.name);
      }
      sendResponse({ success: true, blocked });
      return;
    } else if (
      request.type === "UPLOAD_IMAGES_TO_FB" ||
      request.type === "START_UPLOAD_PROCESS"
    ) {
      // Legacy support for popup.js integration
      const { files, info, delay } = request;
      (async function () {
        if (info) {
          currentFbInfo = info;
        }

        if (!ensureProjectRootReady()) {
          sendResponse({ success: false, reason: "Project Root is required." });
          return;
        }

        // Convert file objects from popup
        const processedFiles = files.map((f) => {
          const file = new File([new Blob([atob(f.base64)])], f.name, {
            type: "image/jpeg",
          });
          file.base64 = f.base64;
          file.pathOverride = f.webkitRelativePath;
          file.signatureOverride = f.signature || "";
          return file;
        });

        const refreshResult = refreshProjectIndexIncremental(processedFiles);
        if (!refreshResult.success) {
          log(`[ROOT] ${refreshResult.message}`);
          sendResponse({ success: false, reason: refreshResult.message });
          return;
        }

        const validatedFiles = [];
        let blockedCount = 0;

        for (const file of processedFiles) {
          const validation = isFileAllowedByProjectIndex(file);
          if (!validation.allowed) {
            blockedCount++;
            log(`[UPLOAD] blocked: ${file.name} (${validation.reason})`);
            continue;
          }

          file.resolvedPath = validation.resolvedPath;
          validatedFiles.push(file);
        }

        if (validatedFiles.length === 0) {
          sendResponse({
            success: false,
            reason: "No files passed Project Root validation.",
          });
          return;
        }

        if (blockedCount > 0) {
          log(
            `[UPLOAD] ${blockedCount} file(s) blocked by Project Root validation.`,
          );
        }

        // Use same upload function
        await uploadFiles(validatedFiles, delay);
        sendResponse({ success: true, blockedCount });
      })();
      return true;
    }
    return true;
  });

  // Thêm nút vào trang để mở container sau khi trang đã load
  setTimeout(() => {
    createUploaderButton();
  }, 2000);
})();

// ══════════════════════════════════════════════════════════
// VIDEO UPLOAD SESSION — dùng cho tab Video trong popup
// ══════════════════════════════════════════════════════════
(function () {
  function parsePageScripts() {
    const results = {};
    for (const s of document.querySelectorAll("script")) {
      const text = s.textContent;
      if (!text) continue;
      if (!results.fbDtsg) {
        const m = text.match(/DTSGInitData",\[\],\{"token":"(.*?)"/)
               || text.match(/\["DTSGInitialData"\s*,\s*\[\]\s*,\s*{[\s\S]*?"token"\s*:\s*"([^"]+)"/)
               || text.match(/name="fb_dtsg" value="(.*?)"/);
        if (m) results.fbDtsg = m[1];
      }
      if (!results.lsd) {
        const m = text.match(/\["LSD"\s*,\s*\[\]\s*,\s*{[\s\S]*?"token"\s*:\s*"([^"]+)"/)
               || text.match(/"LSD"\s*,\s*\[\s*\]\s*,\s*\{\s*"token"\s*:\s*"([^"]+)"/);
        if (m) results.lsd = m[1];
      }
      if (!results.userId)      { const m = text.match(/"USER_ID"\s*:\s*"(\d+)"/); if (m) results.userId = m[1]; }
      if (!results.revision)    { const m = text.match(/"revision"\s*:\s*(\d+)/); if (m) results.revision = m[1]; }
      if (!results.hasteSession){ const m = text.match(/"haste_session"\s*:\s*"([^"]+)"/); if (m) results.hasteSession = m[1]; }
      if (!results.jazoest)     { const m = text.match(/"jazoest"\s*:\s*"?(\d+)"?/); if (m) results.jazoest = m[1]; }
    }
    return results;
  }

  function getVideoSession() {
    // Dùng chung currentFbInfo (single source of truth cho token/account/business)
    const fbInfo = currentFbInfo || extractFBAssetInfo();
    const accessToken = fbInfo && fbInfo.access_token || null;
    const adAccountId = fbInfo && fbInfo.ad_account ? "act_" + fbInfo.ad_account : null;
    const businessId  = fbInfo && fbInfo.business_id || null;
    const accountName = fbInfo && fbInfo.account_name || null;

    // Parse session params (fbDtsg, lsd, userId...) từ page scripts / window.require
    const parsed = parsePageScripts();
    let sessionParams = {
      __user: parsed.userId || "",
      __a: "1",
      __ccg: "GOOD",
      __rev: parsed.revision || "",
      __hs: parsed.hasteSession || "",
      __spin_b: "trunk",
      __spin_t: String(Math.floor(Date.now() / 1000)),
      __jssesw: "1",
      dpr: "1",
      jazoest: parsed.jazoest || "25554",
    };
    try {
      const env = window.require("Env");
      sessionParams = {
        __user: String(env.user || parsed.userId || ""),
        __a: "1",
        __ccg: env.ccg || "GOOD",
        __rev: String(env.revision || parsed.revision || ""),
        __s: env.sessionID || "",
        __hsi: String(env.hsi || ""),
        __spin_r: String(env.spinR || env.revision || parsed.revision || ""),
        __spin_b: env.spinB || "trunk",
        __spin_t: String(env.spinT || Math.floor(Date.now() / 1000)),
        __hs: env.haste_session || parsed.hasteSession || "",
        __jssesw: "1",
        dpr: "1",
        __dyn: env.dyn || "",
        __hsdp: env.hsdp || "",
        __hblp: env.hblp || "",
        jazoest: parsed.jazoest || "25554",
      };
    } catch (_) {}

    return {
      accessToken,
      fbDtsg: parsed.fbDtsg || null,
      lsd: parsed.lsd || null,
      sessionParams,
      adAccountId,
      businessId,
      accountName,
      userId: sessionParams.__user || null,
    };
  }

  // Expose ra global để các IIFE khác và popup có thể dùng
  window.__getVideoSession = getVideoSession;
  window.__doVideoUpload = doVideoUpload;

  // Thêm handler GET_SESSION vào message listener hiện có
  chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request.type === "GET_SESSION") {
      sendResponse(getVideoSession());
    }
    return true;
  });

  // ── Video upload core (chạy trực tiếp trong content.js context) ──
  async function doVideoUpload(fileName, fileSize, blobUrl, sess) {
    try {
      const accessToken = sess.accessToken;
      const adAccountId = sess.adAccountId;
      const businessId = sess.businessId || "";
      const fbDtsg = sess.fbDtsg || "";
      const lsd = sess.lsd || "";
      const sp = sess.sessionParams || {};
      const userId = sp.__user || sess.userId || "";
      const aaid = (adAccountId || "").replace("act_", "");

      if (!accessToken || !adAccountId) throw new Error("Thiếu accessToken hoặc adAccountId");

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
      [
        ["file_size", String(fileSize)],
        ["file_extension", fileName.split(".").pop() || "mp4"],
        ["target_id", adAccountId],
        ["source", "ads_interfaces"],
        ["composer_dialog_version", "null"],
        ["waterfall_id", waterfallId],
        ["composer_session_id", "undefined"],
        ["composer_entry_point_ref", "ads_power_editor"],
        ["composer_work_shared_draft_mode", "null"],
        ["has_file_been_replaced", "false"],
        ["supports_chunking", "true"],
        ["supports_file_api", "true"],
        ["partition_start_offset", "0"],
        ["partition_end_offset", String(Math.min(CHUNK, fileSize))],
        ["creator_product", "CORE_VIDEOS"],
        ["original_file_hash", "undefined"],
        ["spherical", "false"],
        ["spherical_metadata", "[object Object]"],
        ["video_publisher_action_source", "null"],
        ["upload_source", "ads_interfaces"],
        ["upload_phase", "start"],
      ].forEach(([k, v]) => startForm.append(k, v));

      const startText = await (await fetch(endpoint, {
        method: "POST", credentials: "include",
        headers: { "x_fb_video_waterfall_id": waterfallId },
        body: startForm,
      })).text();
      console.log("[doVideoUpload] START →", startText.substring(0, 200));
      const startData = JSON.parse(startText);
      if (startData.error) throw new Error(`[start] ${startData.error.message}`);
      // Extract as string via regex để tránh số lớn bị làm tròn bởi JS float
      const videoId = (startText.match(/"video_id"\s*:\s*"?(\d+)"?/) || [])[1] || String(startData.video_id);
      const uploadSessionId = (startText.match(/"upload_session_id"\s*:\s*"?(\d+)"?/) || [])[1] || String(startData.upload_session_id);
      console.log("[doVideoUpload] START OK", videoId, uploadSessionId);

      // ═══ PHASE 2: TRANSFER — parallel rupload, per-partition transfer POST ═══
      const partitions = [];
      for (let s = 0; s < fileSize; s += CHUNK) partitions.push({ start: s, end: Math.min(s + CHUNK, fileSize) });

      let reqIdx = 116;
      // Bước 2a: upload tất cả chunks lên rupload song song → lấy token
      const ruploadResults = await Promise.all(partitions.map(async ({ start, end }) => {
        const params = new URLSearchParams({
          __aaid: aaid, __bid: businessId, __user: userId, __a: "1",
          __req: String.fromCharCode(reqIdx++),
          __hs: sp.__hs || "", dpr: "1", __ccg: sp.__ccg || "GOOD",
          __rev: sp.__rev || "", __s: sp.__s || "", __hsi: sp.__hsi || "",
          __dyn: sp.__dyn || "", __hsdp: sp.__hsdp || "", __hblp: sp.__hblp || "",
          fb_dtsg: fbDtsg, jazoest: sp.jazoest || "25554", lsd,
          __spin_r: sp.__rev || "", __spin_b: "trunk",
          __spin_t: sp.__spin_t || String(Math.floor(Date.now() / 1000)),
          __jssesw: "1",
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
        console.log(`[doVideoUpload] rupload ${start}-${end}:`, r.status, txt.substring(0, 120));
        if (!r.ok) throw new Error(`[rupload ${start}-${end}] HTTP ${r.status}: ${txt}`);
        const d = JSON.parse(txt);
        if (d.error) throw new Error(JSON.stringify(d.error));
        if (!d.h) throw new Error(`[rupload] no token: ${txt}`);
        return { start, end, token: d.h };
      }));

      // Bước 2b: gửi transfer POST riêng cho từng partition (theo code mới)
      for (const { start, end, token } of ruploadResults) {
        console.log(`[doVideoUpload] transfer ${start}-${end}`);
        const tf = new FormData();
        tf.append("fbuploader_video_file_chunk", token);
        [
          ["composer_session_id", "undefined"],
          ["video_id", String(videoId)],
          ["start_offset", String(start)],
          ["end_offset", String(end)],
          ["source", "ads_interfaces"],
          ["target_id", adAccountId],
          ["waterfall_id", waterfallId],
          ["composer_entry_point_ref", "ads_power_editor"],
          ["composer_work_shared_draft_mode", "null"],
          ["composer_dialog_version", "null"],
          ["has_file_been_replaced", "false"],
          ["supports_chunking", "true"],
          ["upload_speed", "0"],
          ["partition_start_offset", String(start)],
          ["partition_end_offset", String(end)],
          ["upload_session_id", String(uploadSessionId)],
          ["upload_phase", "transfer"],
          ["upload_source", "ads_interfaces"],
        ].forEach(([k, v]) => tf.append(k, v));

        const tdText = await (await fetch(endpoint, {
          method: "POST", credentials: "include",
          headers: { "x_fb_video_waterfall_id": waterfallId },
          body: tf,
        })).text();
        console.log(`[doVideoUpload] transfer ${start}-${end}:`, tdText.substring(0, 200));
        let td = {};
        try { td = JSON.parse(tdText); } catch (_) {}
        if (td.error) throw new Error(`[transfer] ${td.error.message}`);
        console.log(`[doVideoUpload] TRANSFER partition OK: ${td.start_offset}->${td.end_offset}`);
      }

      // ═══ PHASE 3: FINISH ═══
      const ff = new FormData();
      [
        ["spherical", "false"],
        ["video_id", String(videoId)],
        ["target_id", adAccountId],
        ["source", "ads_interfaces"],
        ["waterfall_id", waterfallId],
        ["creator_product", "CORE_VIDEOS"],
        ["composer_entry_point_ref", "ads_power_editor"],
        ["composer_dialog_version", "null"],
        ["has_file_been_replaced", "false"],
        ["supports_chunking", "true"],
        ["upload_session_id", String(uploadSessionId)],
        ["upload_phase", "finish"],
        ["upload_source", "ads_interfaces"],
        ["title", fileName],
        ["thumbnail_type", "generated_default"],
      ].forEach(([k, v]) => ff.append(k, v));

      const fdText = await (await fetch(endpoint, {
        method: "POST", credentials: "include",
        headers: { "x_fb_video_waterfall_id": waterfallId },
        body: ff,
      })).text();
      console.log("[doVideoUpload] FINISH →", fdText.substring(0, 200));
      const fd = JSON.parse(fdText);
      if (fd.error) throw new Error(`[finish] ${fd.error.message}`);
      console.log("[doVideoUpload] FINISH OK", videoId);
      return { videoId, accessToken };
    } catch (e) {
      console.error("[doVideoUpload] ERROR", e.message);
      return { error: e.message };
    }
  }

})();
