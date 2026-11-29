/**
 * 校徽管理与在线预处理（零第三方依赖，纯浏览器 Canvas 2D）：
 *  - 支持本地上传 / 拖拽 / 远程图片网址拉取（服务端代拉绕过 CORS）
 *  - 去除轮廓外背景：仅从图像四边外围做 BFS 连通域泛洪填充，绝不破坏校徽轮廓内部的白色区域
 *  - 自动紧致裁边：精确裁剪透明留白并居中输出 256×256 透明底 PNG
 *  - 实时对比原图 / 深色大屏 / 浅色大屏三种预览，一键保存到 data/logos/
 */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const esc = window.escapeHTML;

  if (!$('logos')) return;

  let sourceImg = null;       // HTMLImageElement
  let sourceDataUrl = '';     // 原始 dataUrl
  let processedDataUrl = '';  // 处理后的透明底 PNG dataUrl
  let toastTimer = null;

  function toast(msg, isErr) {
    const el = $('toast');
    if (!el) return;
    el.textContent = msg;
    el.className = 'toast' + (isErr ? ' err' : '');
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, isErr ? 4500 : 2600);
  }

  /** 计算两像素 RGB 的加权色差（0..255 尺度） */
  function colorDist(r1, g1, b1, r2, g2, b2) {
    const dr = r1 - r2, dg = g1 - g2, db = b1 - b2;
    return Math.sqrt(0.299 * dr * dr + 0.587 * dg * dg + 0.114 * db * db);
  }

  /**
   * 仅从图像外边缘做 BFS 去除轮廓外背景：
   *  - 若四边大部分原本已是透明，说明本身就是透明底，直接跳过以免误伤
   *  - 从四边不透明像素取中位数作为背景色（兼容纯白、灰白或纯色底）
   *  - 仅沿四邻域向内扩张，遇到校徽外轮廓即停止，轮廓内部的白色像素 100% 保留
   *  - 对紧贴外轮廓的 1px 半过渡边缘做柔化，消除深色底下的白边锯齿
   */
  function removeOuterBackground(imgData, tol) {
    const { width: w, height: h, data } = imgData;
    const total = w * h;

    // 1. 统计四边像素，判断是否需要去底并估计背景色
    const borderR = [], borderG = [], borderB = [];
    let borderTotal = 0, borderOpaque = 0;
    const sampleBorder = (x, y) => {
      borderTotal++;
      const idx = (y * w + x) * 4;
      if (data[idx + 3] >= 180) {
        borderOpaque++;
        borderR.push(data[idx]);
        borderG.push(data[idx + 1]);
        borderB.push(data[idx + 2]);
      }
    };
    for (let x = 0; x < w; x++) { sampleBorder(x, 0); sampleBorder(x, h - 1); }
    for (let y = 1; y < h - 1; y++) { sampleBorder(0, y); sampleBorder(w - 1, y); }
    if (borderOpaque < borderTotal * 0.18) return false; // 原本已是透明底

    const median = (arr) => {
      arr.sort((a, b) => a - b);
      return arr[Math.floor(arr.length / 2)];
    };
    const bgR = median(borderR), bgG = median(borderG), bgB = median(borderB);

    // 2. 从四边起点执行 BFS 泛洪，仅标记与外边缘连通的背景像素
    const visited = new Uint8Array(total);
    const removed = new Uint8Array(total);
    const queue = new Int32Array(total);
    let head = 0, tail = 0;

    const trySeed = (x, y) => {
      const p = y * w + x;
      if (visited[p]) return;
      const idx = p * 4;
      const a = data[idx + 3];
      if (a < 16 || colorDist(data[idx], data[idx + 1], data[idx + 2], bgR, bgG, bgB) <= tol) {
        visited[p] = 1;
        removed[p] = 1;
        queue[tail++] = p;
      }
    };
    for (let x = 0; x < w; x++) { trySeed(x, 0); trySeed(x, h - 1); }
    for (let y = 1; y < h - 1; y++) { trySeed(0, y); trySeed(w - 1, y); }

    while (head < tail) {
      const p = queue[head++];
      const x = p % w, y = (p - x) / w;
      const step = (nx, ny) => {
        const np = ny * w + nx;
        if (visited[np]) return;
        visited[np] = 1;
        const idx = np * 4;
        const a = data[idx + 3];
        if (a < 16 || colorDist(data[idx], data[idx + 1], data[idx + 2], bgR, bgG, bgB) <= tol) {
          removed[np] = 1;
          queue[tail++] = np;
        }
      };
      if (x > 0) step(x - 1, y);
      if (x + 1 < w) step(x + 1, y);
      if (y > 0) step(x, y - 1);
      if (y + 1 < h) step(x, y + 1);
    }

    // 3. 清空外背景像素，并对紧邻外背景的 1px 抗锯齿边缘做平滑过渡
    for (let p = 0; p < total; p++) {
      if (removed[p]) {
        data[p * 4 + 3] = 0;
        continue;
      }
      const x = p % w, y = (p - x) / w;
      const nearBg = (x > 0 && removed[p - 1]) || (x + 1 < w && removed[p + 1]) ||
        (y > 0 && removed[p - w]) || (y + 1 < h && removed[p + w]);
      if (!nearBg) continue;
      const idx = p * 4;
      const d = colorDist(data[idx], data[idx + 1], data[idx + 2], bgR, bgG, bgB);
      const softLimit = tol * 1.65;
      if (d < softLimit && tol > 0) {
        const ratio = Math.max(0, Math.min(1, (d - tol * 0.85) / (softLimit - tol * 0.85)));
        data[idx + 3] = Math.round(data[idx + 3] * ratio);
      }
    }
    return true;
  }

  function processImage() {
    if (!sourceImg) return;
    const removeBg = $('logoRemoveBg').checked;
    const trimMargin = $('logoTrim').checked;
    const tol = Number($('logoTol').value) || 32;
    $('logoTolVal').textContent = String(tol);

    // 1. 先绘制到工作画布（限制最大 512px，保证响应迅捷且足够清晰）
    const maxWork = 512;
    const iw = sourceImg.naturalWidth || sourceImg.width || 256;
    const ih = sourceImg.naturalHeight || sourceImg.height || 256;
    const scale = Math.min(1, maxWork / Math.max(iw, ih));
    const w = Math.max(1, Math.round(iw * scale));
    const h = Math.max(1, Math.round(ih * scale));

    const work = document.createElement('canvas');
    work.width = w;
    work.height = h;
    const wctx = work.getContext('2d', { willReadFrequently: true });
    wctx.drawImage(sourceImg, 0, 0, w, h);

    const imgData = wctx.getImageData(0, 0, w, h);
    let bgRemoved = false;
    if (removeBg) bgRemoved = removeOuterBackground(imgData, tol);
    wctx.putImageData(imgData, 0, 0);

    // 2. 紧致裁边（扫描 alpha > 12 的像素包围盒）
    let minX = 0, minY = 0, maxX = w - 1, maxY = h - 1;
    if (trimMargin) {
      let fx0 = w, fy0 = h, fx1 = -1, fy1 = -1;
      const d = imgData.data;
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          if (d[(y * w + x) * 4 + 3] > 12) {
            if (x < fx0) fx0 = x;
            if (x > fx1) fx1 = x;
            if (y < fy0) fy0 = y;
            if (y > fy1) fy1 = y;
          }
        }
      }
      if (fx1 >= fx0 && fy1 >= fy0) {
        minX = fx0; minY = fy0; maxX = fx1; maxY = fy1;
      }
    }

    const cw = Math.max(1, maxX - minX + 1);
    const ch = Math.max(1, maxY - minY + 1);
    const outSize = 256;
    const pad = Math.round(outSize * 0.025);
    const inner = outSize - pad * 2;
    const fit = Math.min(inner / cw, inner / ch);
    const dw = Math.round(cw * fit);
    const dh = Math.round(ch * fit);

    const out = document.createElement('canvas');
    out.width = outSize;
    out.height = outSize;
    const octx = out.getContext('2d');
    octx.imageSmoothingEnabled = true;
    octx.imageSmoothingQuality = 'high';
    octx.drawImage(work, minX, minY, cw, ch, Math.round((outSize - dw) / 2), Math.round((outSize - dh) / 2), dw, dh);

    processedDataUrl = out.toDataURL('image/png');
    $('logoOrigImg').src = sourceDataUrl;
    $('logoOutDark').src = processedDataUrl;
    $('logoOutLight').src = processedDataUrl;
    $('logoPreviewBox').hidden = false;
    $('logoSaveBtn').disabled = false;
    $('logoMetaHint').textContent = `原图 ${iw}×${ih} → 输出 ${outSize}×${outSize} 透明 PNG` +
      (bgRemoved ? ' · 已去除外轮廓背景' : (removeBg ? ' · 原图外围已透明' : '')) +
      (trimMargin ? ' · 已自动裁边' : '');
  }

  function loadDataUrl(dataUrl, suggestedName) {
    const img = new Image();
    img.onload = () => {
      sourceImg = img;
      sourceDataUrl = dataUrl;
      if (suggestedName && !$('logoName').value.trim()) {
        $('logoName').value = suggestedName;
      }
      processImage();
    };
    img.onerror = () => toast('无法解析该图片，请更换文件或链接', true);
    img.src = dataUrl;
  }

  function readLocalFile(file) {
    if (!file) return;
    if (file.size > 8 * 1024 * 1024) return toast('图片超过 8 MB，请压缩后再上传', true);
    const reader = new FileReader();
    reader.onload = () => {
      const stem = file.name.replace(/\.[^.]+$/, '');
      loadDataUrl(String(reader.result || ''), stem);
    };
    reader.onerror = () => toast('读取本地图片失败', true);
    reader.readAsDataURL(file);
  }

  async function fetchFromUrl() {
    const url = $('logoUrl').value.trim();
    if (!url) return toast('请先输入图片网址', true);
    const btn = $('logoFetchUrlBtn');
    btn.disabled = true;
    btn.textContent = '拉取中…';
    try {
      const r = await API.post('/api/logos/fetch-url', { url });
      loadDataUrl(r.dataUrl, r.filename || '');
      toast('图片已拉取并完成预处理预览');
    } catch (e) {
      toast(e.message || '拉取图片失败', true);
    } finally {
      btn.disabled = false;
      btn.textContent = '拉取';
    }
  }

  async function saveLogo() {
    const name = $('logoName').value.trim();
    if (!name) { $('logoName').focus(); return toast('请先填写学校名称或简称', true); }
    if (!processedDataUrl) return toast('请先上传图片或从网址拉取图片', true);
    const btn = $('logoSaveBtn');
    btn.disabled = true;
    try {
      const r = await API.post('/api/logos', { name, dataUrl: processedDataUrl });
      toast(`已保存校徽「${r.name}」，刷新大屏立即生效`);
      await loadLibrary();
    } catch (e) {
      toast('保存失败：' + e.message, true);
    } finally {
      btn.disabled = false;
    }
  }

  function clearEditor() {
    sourceImg = null;
    sourceDataUrl = '';
    processedDataUrl = '';
    $('logoPreviewBox').hidden = true;
    $('logoSaveBtn').disabled = true;
    $('logoUrl').value = '';
    $('logoMetaHint').textContent = '选择本地图片或输入网址后可实时预览去背景与裁边效果';
  }

  async function loadLibrary() {
    try {
      const d = await API.get('/api/logos');
      const custom = d.customList || [];
      const builtin = d.builtinList || [];
      $('customLogoCount').textContent = `${custom.length} 个`;
      $('builtinLogoCount').textContent = String(builtin.length);

      const cGrid = $('customLogoGrid');
      if (!custom.length) {
        cGrid.innerHTML = '<div class="source-empty" style="grid-column:1/-1">还没有自定义校徽。在上方上传图片或填网址即可添加，同名校徽会优先覆盖内置版本。</div>';
      } else {
        cGrid.innerHTML = custom.map((it) => `
          <div class="logo-card">
            <div class="logo-thumb"><img src="${esc(it.url)}?t=${Date.now()}" alt="${esc(it.name)} 校徽"></div>
            <div class="logo-card-name" title="${esc(it.name)}">${esc(it.name)}</div>
            <div class="logo-card-sub">${esc(it.filename)} · ${(it.size / 1024).toFixed(1)} KB</div>
            <button class="link-btn danger" type="button" data-del-logo="${esc(it.filename)}">删除</button>
          </div>`).join('');
        cGrid.querySelectorAll('[data-del-logo]').forEach((b) => b.addEventListener('click', async () => {
          const fname = b.dataset.delLogo;
          if (!confirm(`确定删除自定义校徽「${fname}」？`)) return;
          try {
            await API.del('/api/logos/' + encodeURIComponent(fname));
            toast('校徽已删除');
            await loadLibrary();
          } catch (e) { toast('删除失败：' + e.message, true); }
        }));
      }

      const bGrid = $('builtinLogoGrid');
      bGrid.innerHTML = builtin.map((it) => `
        <div class="logo-card">
          <div class="logo-thumb"><img src="${esc(it.url)}" alt="${esc(it.name)} 校徽" loading="lazy"></div>
          <div class="logo-card-name" title="${esc(it.name)}">${esc(it.name)}</div>
          <div class="logo-card-sub">${esc(it.filename)}</div>
        </div>`).join('');
    } catch (e) { /* 静默 */ }
  }

  function bind() {
    $('logoFetchUrlBtn').onclick = fetchFromUrl;
    $('logoUrl').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); fetchFromUrl(); } });
    $('logoFile').onchange = (e) => { readLocalFile(e.target.files[0]); e.target.value = ''; };
    const dz = $('logoDropzone');
    dz.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('logoFile').click(); } };
    ['dragenter', 'dragover'].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add('over'); }));
    ['dragleave', 'drop'].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.remove('over'); }));
    dz.addEventListener('drop', (e) => readLocalFile(e.dataTransfer.files[0]));

    $('logoRemoveBg').onchange = processImage;
    $('logoTrim').onchange = processImage;
    $('logoTol').oninput = processImage;
    $('logoSaveBtn').onclick = saveLogo;
    $('logoClearBtn').onclick = clearEditor;
  }

  bind();
  loadLibrary();
})();
