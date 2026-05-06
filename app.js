/**
 * 轻图 · 图片压缩逻辑（支持批量，单次最多 10 张）
 * 使用 Canvas 重绘并导出 Blob，全部在浏览器本地完成。
 */

(function () {
  "use strict";

  /** 单次最多上传张数 */
  var MAX_FILES = 10;

  /** @type {HTMLInputElement | null} */
  var fileInput = document.getElementById("file-input");
  /** @type {HTMLElement | null} */
  var dropzone = document.getElementById("dropzone");
  /** @type {HTMLElement | null} */
  var controls = document.getElementById("controls");
  /** @type {HTMLElement | null} */
  var previewSection = document.getElementById("preview-section");
  /** @type {HTMLElement | null} */
  var batchList = document.getElementById("batch-list");
  /** @type {HTMLElement | null} */
  var statsEl = document.getElementById("stats");
  /** @type {HTMLElement | null} */
  var batchCountEl = document.getElementById("batch-count");
  /** @type {HTMLInputElement | null} */
  var scaleRange = document.getElementById("scale-range");
  /** @type {HTMLInputElement | null} */
  var qualityRange = document.getElementById("quality-range");
  /** @type {HTMLElement | null} */
  var scaleValue = document.getElementById("scale-value");
  /** @type {HTMLElement | null} */
  var qualityValue = document.getElementById("quality-value");
  /** @type {HTMLSelectElement | null} */
  var formatSelect = document.getElementById("format-select");
  /** @type {HTMLButtonElement | null} */
  var btnDownload = document.getElementById("btn-download");
  /** @type {HTMLElement | null} */
  var btnDownloadLabel = document.getElementById("btn-download-label");
  /** @type {HTMLButtonElement | null} */
  var btnReset = document.getElementById("btn-reset");

  /**
   * @typedef {Object} BatchItem
   * @property {File} file
   * @property {string} originalUrl
   * @property {string} compressedUrl
   * @property {Blob | null} compressedBlob
   * @property {string} mimeUsed
   * @property {number} outW
   * @property {number} outH
   * @property {'pending'|'ok'|'error'} compressState
   */

  /** @type {BatchItem[]} */
  var items = [];
  /** 防抖 */
  var compressTimer = 0;
  /** 每次参数变更递增，用于丢弃过期的异步压缩结果 */
  var compressGeneration = 0;

  /**
   * @param {number} bytes
   * @returns {string}
   */
  function formatBytes(bytes) {
    if (bytes === 0) return "0 B";
    var k = 1024;
    var sizes = ["B", "KB", "MB", "GB"];
    var i = Math.floor(Math.log(bytes) / Math.log(k));
    var n = bytes / Math.pow(k, i);
    return (i === 0 ? n : n.toFixed(i >= 2 ? 2 : 1)) + " " + sizes[i];
  }

  /**
   * @param {string} mime
   * @returns {string}
   */
  function extensionFromMime(mime) {
    if (mime === "image/jpeg") return "jpg";
    if (mime === "image/png") return "png";
    if (mime === "image/webp") return "webp";
    if (mime === "image/gif") return "gif";
    return "bin";
  }

  /**
   * @param {HTMLInputElement} input
   */
  function updateRangeTrack(input) {
    var min = Number(input.min);
    var max = Number(input.max);
    var val = Number(input.value);
    var pct = ((val - min) / (max - min)) * 100;
    input.style.background = "linear-gradient(90deg, var(--color-accent) " + pct + "%, #e5e5ea " + pct + "%)";
  }

  /**
   * @param {string} originalMime
   * @returns {string}
   */
  function resolveOutputMime(originalMime) {
    var sel = formatSelect && formatSelect.value;
    if (sel === "auto") return originalMime || "image/jpeg";
    return sel;
  }

  /**
   * @param {string} mime
   * @returns {string}
   */
  function canvasSafeMime(mime) {
    if (mime === "image/gif") return "image/png";
    return mime;
  }

  /**
   * @param {string} name
   * @returns {string}
   */
  function safeZipBaseName(name) {
    return name.replace(/[/\\?%*:|"<>]/g, "_").replace(/\.[^.]+$/, "") || "image";
  }

  /**
   * @param {BatchItem} item
   */
  function revokeItemUrls(item) {
    if (item.originalUrl) URL.revokeObjectURL(item.originalUrl);
    if (item.compressedUrl) URL.revokeObjectURL(item.compressedUrl);
    item.originalUrl = "";
    item.compressedUrl = "";
    item.compressedBlob = null;
    item.mimeUsed = "";
  }

  function revokeAllItems() {
    for (var i = 0; i < items.length; i++) {
      revokeItemUrls(items[i]);
    }
    items = [];
  }

  /**
   * @param {FileList | File[]} raw
   * @returns {File[]}
   */
  function pickImageFiles(raw) {
    var arr = [];
    var len = raw.length;
    for (var i = 0; i < len; i++) {
      var f = raw[i];
      if (f && f.type && f.type.indexOf("image/") === 0) arr.push(f);
    }
    return arr;
  }

  function updateDownloadButton() {
    if (!btnDownload || !btnDownloadLabel) return;
    var n = items.length;
    var finished = items.every(function (it) {
      return it.compressState === "ok" || it.compressState === "error";
    });
    var hasOk = items.some(function (it) {
      return it.compressState === "ok" && it.compressedBlob;
    });
    btnDownload.disabled = n === 0 || !finished || !hasOk;
    if (n <= 1) {
      btnDownloadLabel.textContent = "下载压缩图";
    } else {
      btnDownloadLabel.textContent = "打包下载 ZIP";
    }
  }

  function updateBatchCountLine() {
    if (!batchCountEl) return;
    var n = items.length;
    if (n === 0) {
      batchCountEl.textContent = "";
      return;
    }
    batchCountEl.textContent = "当前已选 " + n + " 张 · 单次最多 " + MAX_FILES + " 张";
  }

  function updateGlobalStats() {
    if (!statsEl) return;
    var before = 0;
    var after = 0;
    var ready = 0;
    for (var i = 0; i < items.length; i++) {
      before += items[i].file.size;
      if (items[i].compressState === "ok" && items[i].compressedBlob) {
        after += items[i].compressedBlob.size;
        ready++;
      }
    }
    if (items.some(function (it) { return it.compressState === "pending"; })) {
      statsEl.innerHTML =
        '<div class="stat"><span class="stat__label">合计（压缩前）</span>' +
        '<span class="stat__value stat__value--before">' +
        formatBytes(before) +
        "</span></div>" +
        '<span class="stat__arrow" aria-hidden="true">…</span>' +
        '<div class="stat"><span class="stat__label">状态</span>' +
        '<span class="stat__value stat__value--after">已完成 ' +
        ready +
        "/" +
        items.length +
        "</span></div>";
      return;
    }
    var saved = before > 0 && after > 0 ? ((1 - after / before) * 100).toFixed(1) : "0";
    var savedNum = parseFloat(saved);
    var badge = "";
    if (ready === 0) {
      badge = '<span class="stat__badge">没有成功压缩的图片</span>';
    } else if (savedNum > 0) {
      badge = '<span class="stat__badge">约减少 ' + saved + "%</span>";
    } else if (savedNum < 0) {
      badge = '<span class="stat__badge">合计体积略增</span>';
    }
    statsEl.innerHTML =
      '<div class="stat">' +
      '<span class="stat__label">合计 · 压缩前</span>' +
      '<span class="stat__value stat__value--before">' +
      formatBytes(before) +
      "</span></div>" +
      '<span class="stat__arrow" aria-hidden="true">→</span>' +
      '<div class="stat">' +
      '<span class="stat__label">合计 · 压缩后</span>' +
      '<span class="stat__value stat__value--after">' +
      (ready > 0 ? formatBytes(after) : "—") +
      "</span>" +
      badge +
      "</div>";
  }

  /**
   * @param {HTMLElement} root
   * @param {number} index
   * @param {string} phase loading | done | error
   * @param {string} [errMsg]
   */
  function setRowStatus(root, index, phase, errMsg) {
    var status = root.querySelector('[data-role="status"]');
    var imgC = root.querySelector(".batch-item__img--compressed");
    if (status) {
      if (phase === "loading") status.textContent = "处理中…";
      else if (phase === "done") status.textContent = "";
      else status.textContent = errMsg || "处理失败";
    }
    if (imgC && phase === "loading") imgC.removeAttribute("src");
  }

  /**
   * @param {number} gen
   */
  function prepareRowsForCompressRun(gen) {
    if (gen !== compressGeneration || !batchList) return;
    for (var i = 0; i < items.length; i++) {
      var item = items[i];
      if (item.compressedUrl) URL.revokeObjectURL(item.compressedUrl);
      item.compressedUrl = "";
      item.compressedBlob = null;
      item.mimeUsed = "";
      item.compressState = "pending";
      var row = batchList.querySelector('.batch-item[data-index="' + i + '"]');
      if (row) {
        setRowStatus(row, i, "loading");
        var metaC = row.querySelector('[data-role="meta-compressed"]');
        if (metaC) metaC.textContent = "—";
        var btnOne = row.querySelector("[data-download-one]");
        if (btnOne) btnOne.disabled = true;
      }
    }
    updateGlobalStats();
    updateDownloadButton();
  }

  /**
   * @param {BatchItem} item
   * @param {number} index
   * @param {number} gen
   * @returns {Promise<void>}
   */
  function compressOneItem(item, index, gen) {
    if (!scaleRange || !qualityRange || !batchList) return Promise.resolve();
    if (gen !== compressGeneration) return Promise.resolve();

    var scale = Number(scaleRange.value) / 100;
    var quality = Number(qualityRange.value) / 100;
    var outMime = canvasSafeMime(resolveOutputMime(item.file.type));

    var row = batchList.querySelector('.batch-item[data-index="' + index + '"]');
    if (row) setRowStatus(row, index, "loading");

    return new Promise(function (resolve) {
      var img = new Image();
      img.crossOrigin = "anonymous";
      img.onload = function () {
        if (gen !== compressGeneration) {
          resolve();
          return;
        }
        var nw = img.naturalWidth;
        var nh = img.naturalHeight;
        var w = Math.max(1, Math.round(nw * scale));
        var h = Math.max(1, Math.round(nh * scale));

        var canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        var ctx = canvas.getContext("2d");
        if (!ctx) {
          if (row) setRowStatus(row, index, "error", "无法创建画布");
          item.compressState = "error";
          updateGlobalStats();
          updateDownloadButton();
          resolve();
          return;
        }
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = "high";
        ctx.drawImage(img, 0, 0, w, h);

        function applyBlob(blob, mimeUsed) {
          if (gen !== compressGeneration) {
            resolve();
            return;
          }
          if (item.compressedUrl) URL.revokeObjectURL(item.compressedUrl);
          item.compressedBlob = blob;
          item.mimeUsed = mimeUsed;
          item.outW = w;
          item.outH = h;
          item.compressedUrl = URL.createObjectURL(blob);
          item.compressState = "ok";

          if (row) {
            setRowStatus(row, index, "done");
            var imgC = row.querySelector(".batch-item__img--compressed");
            var metaC = row.querySelector('[data-role="meta-compressed"]');
            if (imgC) imgC.src = item.compressedUrl;
            if (metaC) {
              metaC.textContent =
                formatBytes(blob.size) +
                " · " +
                w +
                "×" +
                h +
                " · " +
                mimeUsed.split("/")[1].toUpperCase();
            }
            var btnOne = row.querySelector("[data-download-one]");
            if (btnOne) btnOne.disabled = false;
          }
          updateGlobalStats();
          updateDownloadButton();
          resolve();
        }

        function tryToBlob(mime, q) {
          if (gen !== compressGeneration) {
            resolve();
            return;
          }
          var useQ = (mime === "image/jpeg" || mime === "image/webp") && typeof q === "number";
          canvas.toBlob(
            function (blob) {
              if (gen !== compressGeneration) {
                resolve();
                return;
              }
              if (blob) {
                applyBlob(blob, mime);
                return;
              }
              if (mime === "image/webp") {
                tryToBlob("image/jpeg", q);
                return;
              }
              if (row) setRowStatus(row, index, "error", "无法导出该格式");
              item.compressedBlob = null;
              item.compressState = "error";
              updateGlobalStats();
              updateDownloadButton();
              resolve();
            },
            mime,
            useQ ? q : undefined
          );
        }

        tryToBlob(
          outMime,
          outMime === "image/jpeg" || outMime === "image/webp" ? quality : undefined
        );
      };
      img.onerror = function () {
        if (gen !== compressGeneration) {
          resolve();
          return;
        }
        if (row) setRowStatus(row, index, "error", "无法读取图片");
        item.compressedBlob = null;
        item.compressState = "error";
        updateGlobalStats();
        updateDownloadButton();
        resolve();
      };
      img.src = item.originalUrl;
    });
  }

  /**
   * @param {number} gen
   */
  function compressSequential(gen) {
    if (!items.length) return;
    var i = 0;
    function next() {
      if (gen !== compressGeneration) return;
      if (i >= items.length) {
        updateGlobalStats();
        updateDownloadButton();
        return;
      }
      var idx = i++;
      compressOneItem(items[idx], idx, gen).then(next);
    }
    next();
  }

  function scheduleCompress() {
    window.clearTimeout(compressTimer);
    compressTimer = window.setTimeout(function () {
      if (!items.length) return;
      compressGeneration += 1;
      var gen = compressGeneration;
      prepareRowsForCompressRun(gen);
      compressSequential(gen);
    }, 100);
  }

  /**
   * @param {File[]} files
   */
  function renderBatchSkeleton(files) {
    if (!batchList) return;
    batchList.innerHTML = "";
    for (var i = 0; i < files.length; i++) {
      var f = files[i];
      var art = document.createElement("article");
      art.className = "batch-item";
      art.setAttribute("data-index", String(i));
      art.innerHTML =
        '<header class="batch-item__head">' +
        '<h3 class="batch-item__name"></h3>' +
        '<span class="batch-item__badge" data-role="status">等待处理…</span>' +
        "</header>" +
        '<div class="batch-item__meta">' +
        '<span data-role="meta-original"></span>' +
        "</div>" +
        '<div class="batch-item__grid">' +
        '<figure class="batch-item__fig">' +
        '<figcaption class="batch-item__cap">原图</figcaption>' +
        '<div class="batch-item__frame">' +
        '<img class="batch-item__img batch-item__img--original" alt="" />' +
        "</div></figure>" +
        '<figure class="batch-item__fig">' +
        '<figcaption class="batch-item__cap">压缩后</figcaption>' +
        '<div class="batch-item__frame">' +
        '<img class="batch-item__img batch-item__img--compressed" alt="" />' +
        "</div>" +
        '<p class="batch-item__foot" data-role="meta-compressed">—</p>' +
        "</figure></div>" +
        '<div class="batch-item__actions">' +
        '<button type="button" class="btn btn--ghost btn--small" data-download-one disabled>下载此张</button>' +
        "</div>";

      var nameEl = art.querySelector(".batch-item__name");
      if (nameEl) nameEl.textContent = f.name;

      var imgO = art.querySelector(".batch-item__img--original");
      var mo = art.querySelector('[data-role="meta-original"]');
      if (imgO) imgO.alt = "原图：" + f.name;
      if (imgO) imgO.src = items[i].originalUrl;
      if (mo) mo.textContent = formatBytes(f.size) + " · 原文件";

      var btnOne = art.querySelector("[data-download-one]");
      if (btnOne) btnOne.setAttribute("data-index", String(i));

      batchList.appendChild(art);
    }
  }

  /**
   * @param {FileList | null} list
   */
  function loadFiles(list) {
    if (!list || !list.length) return;
    var picked = pickImageFiles(list);
    if (!picked.length) {
      alert("请选择图片文件（PNG、JPG 等）。");
      return;
    }
    var truncated = false;
    if (picked.length > MAX_FILES) {
      picked = picked.slice(0, MAX_FILES);
      truncated = true;
    }
    if (truncated) {
      alert("一次最多处理 " + MAX_FILES + " 张，已自动只保留前 " + MAX_FILES + " 张。");
    }

    revokeAllItems();
    if (fileInput) fileInput.value = "";

    for (var i = 0; i < picked.length; i++) {
      var file = picked[i];
      items.push({
        file: file,
        originalUrl: URL.createObjectURL(file),
        compressedUrl: "",
        compressedBlob: null,
        mimeUsed: "",
        outW: 0,
        outH: 0,
        compressState: "pending",
      });
    }

    if (controls) controls.hidden = false;
    if (previewSection) previewSection.hidden = false;
    if (formatSelect) formatSelect.value = "auto";

    updateBatchCountLine();
    renderBatchSkeleton(picked);
    compressGeneration += 1;
    var gen = compressGeneration;
    prepareRowsForCompressRun(gen);
    compressSequential(gen);
  }

  function reset() {
    compressGeneration += 1;
    revokeAllItems();
    if (fileInput) fileInput.value = "";
    if (batchList) batchList.innerHTML = "";
    if (controls) controls.hidden = true;
    if (previewSection) previewSection.hidden = true;
    if (btnDownload) btnDownload.disabled = true;
    if (statsEl) statsEl.innerHTML = "";
    if (batchCountEl) batchCountEl.textContent = "";
  }

  /**
   * @param {number} index
   */
  function downloadOne(index) {
    var item = items[index];
    if (!item || item.compressState !== "ok" || !item.compressedBlob || !item.file) return;
    var mime = item.compressedBlob.type || item.mimeUsed || "image/jpeg";
    var ext = extensionFromMime(mime);
    var base = safeZipBaseName(item.file.name);
    var a = document.createElement("a");
    a.href = item.compressedUrl || URL.createObjectURL(item.compressedBlob);
    a.download = base + "_compressed." + ext;
    a.rel = "noopener";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  }

  function downloadPrimary() {
    if (!items.length || !btnDownload) return;
    if (items.length === 1) {
      downloadOne(0);
      return;
    }
    downloadZip();
  }

  function downloadZip() {
    if (typeof window.JSZip === "undefined") {
      alert("打包功能需要加载 JSZip 脚本，请检查网络后刷新页面；您仍可逐张点击「下载此张」。");
      return;
    }
    var okItems = items.filter(function (it) {
      return it.compressState === "ok" && it.compressedBlob;
    });
    if (!okItems.length) return;

    var zip = new window.JSZip();
    var folder = zip.folder("compressed");
    if (!folder) {
      alert("无法创建压缩包。");
      return;
    }
    var used = Object.create(null);
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      if (it.compressState !== "ok" || !it.compressedBlob) continue;
      var mime = it.compressedBlob.type || it.mimeUsed;
      var ext = extensionFromMime(mime);
      var base = safeZipBaseName(it.file.name);
      var name = base + "_compressed." + ext;
      var n = 1;
      while (used[name]) {
        name = base + "_compressed_" + n + "." + ext;
        n++;
      }
      used[name] = true;
      folder.file(name, it.compressedBlob);
    }
    zip.generateAsync({ type: "blob" }).then(function (blob) {
      var url = URL.createObjectURL(blob);
      var a = document.createElement("a");
      a.href = url;
      a.download = "轻图_压缩包_" + okItems.length + "张.zip";
      a.rel = "noopener";
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.setTimeout(function () {
        URL.revokeObjectURL(url);
      }, 4000);
    });
  }

  /* 事件：上传区 */
  if (dropzone && fileInput) {
    dropzone.addEventListener("click", function () {
      fileInput.click();
    });
    dropzone.addEventListener("keydown", function (e) {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        fileInput.click();
      }
    });
    fileInput.addEventListener("change", function () {
      if (fileInput.files) loadFiles(fileInput.files);
    });
    ["dragenter", "dragover"].forEach(function (ev) {
      dropzone.addEventListener(ev, function (e) {
        e.preventDefault();
        e.stopPropagation();
        dropzone.classList.add("dropzone--drag");
      });
    });
    ["dragleave", "drop"].forEach(function (ev) {
      dropzone.addEventListener(ev, function (e) {
        e.preventDefault();
        e.stopPropagation();
        dropzone.classList.remove("dropzone--drag");
      });
    });
    dropzone.addEventListener("drop", function (e) {
      var dt = e.dataTransfer;
      if (!dt || !dt.files || !dt.files.length) return;
      loadFiles(dt.files);
    });
  }

  if (batchList) {
    batchList.addEventListener("click", function (e) {
      var t = e.target;
      if (!t || !t.closest) return;
      var btn = t.closest("[data-download-one]");
      if (!btn || !batchList.contains(btn)) return;
      var idx = parseInt(btn.getAttribute("data-index") || "-1", 10);
      if (idx >= 0) downloadOne(idx);
    });
  }

  if (scaleRange && scaleValue) {
    scaleRange.addEventListener("input", function () {
      scaleValue.textContent = scaleRange.value + "%";
      updateRangeTrack(scaleRange);
      scheduleCompress();
    });
    updateRangeTrack(scaleRange);
    scaleValue.textContent = scaleRange.value + "%";
  }
  if (qualityRange && qualityValue) {
    qualityRange.addEventListener("input", function () {
      qualityValue.textContent = qualityRange.value + "%";
      updateRangeTrack(qualityRange);
      scheduleCompress();
    });
    updateRangeTrack(qualityRange);
    qualityValue.textContent = qualityRange.value + "%";
  }
  if (formatSelect) {
    formatSelect.addEventListener("change", scheduleCompress);
  }
  if (btnDownload) btnDownload.addEventListener("click", downloadPrimary);
  if (btnReset) btnReset.addEventListener("click", reset);
})();
