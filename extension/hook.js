// Runs in the page's MAIN world at document_start, before three.js loads.
// three.js announces every Scene it constructs on window.__THREE_DEVTOOLS__
// when that object exists, so defining it here hands us the live scenes.
(function () {
  'use strict';

  const { meshesToStl, collectMeshes, triangleCount } = window.__tripoStl;
  const sceneRefs = [];

  if (typeof window.__THREE_DEVTOOLS__ === 'undefined') {
    window.__THREE_DEVTOOLS__ = new EventTarget();
  }
  // Viewers keep one scene (and camera) per loaded model and switch between
  // them, so "the model on screen" isn't the newest scene. A scene can also be
  // drawn by several renderers (the visible one, plus ones making thumbnails
  // or caching), so remember who drew what and when.
  const drawLog = new WeakMap(); // scene -> Map(renderer -> last draw time)

  function noteDraw(scene, renderer) {
    let byRenderer = drawLog.get(scene);
    if (!byRenderer) drawLog.set(scene, (byRenderer = new Map()));
    byRenderer.set(renderer, performance.now());
  }

  window.__THREE_DEVTOOLS__.addEventListener('observe', (event) => {
    const object = event.detail;
    if (!object) return;
    if (object.isScene) sceneRefs.push(new WeakRef(object));
    if (object.isWebGLRenderer && typeof object.render === 'function' && !object.__stlWrapped) {
      object.__stlWrapped = true;
      const render = object.render;
      object.render = function (scene, ...rest) {
        if (scene && scene.isScene) noteDraw(scene, this);
        return render.call(this, scene, ...rest);
      };
    }
  });

  function liveScenes() {
    return sceneRefs.map((ref) => ref.deref()).filter(Boolean);
  }

  function onScreen(canvas) {
    if (!canvas || !canvas.isConnected) return false;
    if (canvas.checkVisibility && !canvas.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
    const r = canvas.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && r.bottom > 0 && r.right > 0 &&
      r.top < window.innerHeight && r.left < window.innerWidth;
  }

  // Each model's viewer also draws a gizmo scene (a few hundred triangles);
  // anything smaller than this isn't a model. A fixed floor, not a share of the
  // biggest: cached models differ in size by 6x or more.
  const MIN_MODEL_TRIANGLES = 1000;

  // The scene showing the current model: the model a renderer with a visible
  // canvas drew most recently (each cached model keeps its own renderer, and
  // only the current one's canvas is on the page). Failing that, the model
  // drawn most recently anywhere; with no draw info at all, every scene.
  let sceneInfo = '';
  function currentScenes() {
    const scenes = liveScenes();
    const now = performance.now();
    const sized = scenes.map((scene) => {
      const found = collectMeshes([scene]);
      let drawnAt = -1;
      let shownAt = -1;
      for (const [renderer, time] of drawLog.get(scene) || []) {
        drawnAt = Math.max(drawnAt, time);
        if (time > shownAt && onScreen(renderer.domElement)) shownAt = time;
      }
      const size = Math.max(0, ...found.map((m) => triangleCount(m.geometry)));
      return { scene, size, drawnAt, shownAt };
    });
    sceneInfo = 'per scene: largest mesh triangles @ ms since a visible canvas drew it: ' +
      sized.map((e) => e.size + '@' + (e.shownAt < 0 ? 'never' : Math.round(now - e.shownAt))).join(' / ');
    const models = sized.filter((entry) => entry.size >= MIN_MODEL_TRIANGLES);
    for (const key of ['shownAt', 'drawnAt']) {
      const seen = models.filter((entry) => entry[key] >= 0).sort((a, b) => a[key] - b[key]);
      if (seen.length) return [seen[seen.length - 1].scene];
    }
    return scenes;
  }


  // Meshy's workspace URL never names the model, but selecting one makes the
  // app XHR its task JSON (then the parent's, for unnamed texture/remesh
  // passes). Remember those responses; we never make requests of our own.
  const MESHY_TASK = /\/meshyd-api\/web\/v2\/tasks\/[0-9a-f-]{36}(\?|$)/;
  const meshyTasks = new Map();
  let meshyCurrent = null;

  if (/(^|\.)meshy\.ai$/.test(location.hostname)) {
    const open = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (method, url, ...rest) {
      if (MESHY_TASK.test(String(url))) {
        this.addEventListener('load', () => {
          try {
            const task = JSON.parse(this.responseText).result;
            if (!task || !task.id) return;
            meshyTasks.set(task.id, task);
            // A parent fetched for the current task isn't a new selection.
            if (!meshyCurrent || meshyCurrent.parent !== task.id) meshyCurrent = task;
          } catch (error) {
            // not JSON; ignore
          }
        });
      }
      return open.call(this, method, url, ...rest);
    };
  }

  function meshyName() {
    for (let task = meshyCurrent; task; task = meshyTasks.get(task.parent)) {
      if (task.name) return task.name;
    }
    return '';
  }

  // Hi3D titles every model, but the workspace URL doesn't say which is shown.
  // Its history and record responses give each one's face count, which equals
  // the triangle count of the preview mesh, so remember title by face count.
  // Again, only responses the app fetches itself are read.
  const HI3D_RECORDS = /\/aigc\/api\/generate\/user\/(list|record)-pre-sign/;
  const hi3dTitles = new Map();

  function rememberTitles(body) {
    const data = body && body.data;
    for (const record of (data && data.dataList) || (data ? [data] : [])) {
      const title = record && record.seoMetadataDto && record.seoMetadataDto.title;
      if (title && record.numFaces) hi3dTitles.set(Number(record.numFaces), title);
    }
  }

  if (/(^|\.)(hi3d|hitem3d)\.ai$/.test(location.hostname)) {
    const open = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (method, url, ...rest) {
      if (HI3D_RECORDS.test(String(url))) {
        this.addEventListener('load', () => {
          try {
            rememberTitles(this.responseType === 'json' ? this.response : JSON.parse(this.responseText));
          } catch (error) {
            // not JSON; ignore
          }
        });
      }
      return open.call(this, method, url, ...rest);
    };

    const originalFetch = window.fetch;
    window.fetch = function (input, ...rest) {
      const request = originalFetch.call(this, input, ...rest);
      if (HI3D_RECORDS.test(String((input && input.url) || input))) {
        request.then((response) => response.clone().json()).then(rememberTitles).catch(() => {});
      }
      return request;
    };
  }

  const toSlug = (text) =>
    text.replace(/[^\p{L}\p{N}_-]+/gu, '-').replace(/^-|-$/g, '').slice(0, 80);

  function fileName(extension, triangles) {
    const name = meshyName() || hi3dTitles.get(triangles) ||
      location.pathname.split('/').filter(Boolean).pop() || 'model';
    return (toSlug(name) || 'model') + '.' + extension;
  }

  function save(data, type, extension, triangles) {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([data], { type }));
    link.download = fileName(extension, triangles);
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 60000);
  }

  // format 'stl' (geometry only) or 'glb' (geometry + materials + textures).
  async function exportModel(format) {
    const meshes = collectMeshes(currentScenes());
    if (!meshes.length) throw new Error('No model found — reload page');
    for (const mesh of meshes) {
      if (typeof mesh.updateWorldMatrix === 'function') mesh.updateWorldMatrix(true, false);
    }
    const triangles = meshes.reduce((sum, mesh) => sum + triangleCount(mesh.geometry), 0);
    if (format === 'glb') {
      if (!window.__tripoGlb) throw new Error('GLB exporter not loaded — reload extension');
      save(await window.__tripoGlb.meshesToGlb(meshes), 'model/gltf-binary', 'glb', triangles);
    } else {
      save(meshesToStl(meshes), 'model/stl', 'stl', triangles);
    }
    return triangles;
  }

  // The page's own Export/Download button (Tripo, Meshy, Hi3D); text match is the fallback if the key changes.
  const EXPORT_BUTTON =
    'button[data-trace-key$="export_button"], button[data-testid="viewer-download-btn"], ' +
    'button.model-download-popover__download-btn';
  const EXPORT_LABEL = /^Export( STL)?$/;
  let toast = null;
  let toastTimer = 0;
  let busy = false;

  function notify(text, sticky) {
    if (!toast) {
      toast = document.createElement('div');
      toast.style.cssText =
        'position:fixed;right:16px;bottom:16px;z-index:2147483647;padding:10px 16px;' +
        'border-radius:8px;background:#f5c518;color:#111;pointer-events:none;' +
        'font:600 13px system-ui,sans-serif;box-shadow:0 2px 10px rgba(0,0,0,.4)';
    }
    toast.textContent = text;
    // Attach to <html>, not <body>: the app's hydration replaces body children.
    document.documentElement.appendChild(toast);
    clearTimeout(toastTimer);
    if (!sticky) toastTimer = setTimeout(() => toast.remove(), 3000);
  }

  function runExport(format = 'stl') {
    if (busy) return;
    busy = true;
    const label = format.toUpperCase();
    notify('Exporting ' + label + '…', true);
    // Defer so the toast paints before the export blocks the main thread.
    setTimeout(async () => {
      try {
        const triangles = await exportModel(format);
        notify(triangles.toLocaleString() + ' triangles saved as ' + label);
      } catch (error) {
        console.error('[tripo-stl]', error);
        notify(error.message);
      }
      busy = false;
    }, 50);
  }

  // Fired by background.js when the extension's toolbar icon is clicked.
  window.addEventListener('tripo-stl-export', () => runExport('stl'));

  function isExportButton(target) {
    if (!(target instanceof Element)) return false;
    if (target.closest(EXPORT_BUTTON)) return true;
    const button = target.closest('button');
    return !!button && EXPORT_LABEL.test(button.textContent.trim());
  }

  // Hide the logged-out "Start creating in minutes" promo card. It has no
  // stable id, so match its fixed-corner utility classes plus its heading.
  const PROMO_CARD = 'div.fixed.bottom-6.right-6';
  const PROMO_TEXT = /start creating in minutes/i;
  let pageScan = 0;

  // Only maps that carry colour count. Normal, roughness and AO maps exist on
  // plain grey models too (the preview here is a clay render) and say nothing
  // about whether the model is coloured.
  const COLOR_MAPS = ['map', 'emissiveMap'];
  const uniformCache = new WeakMap();

  // True when a colour attribute actually varies. Plain white/grey vertex
  // colours are common on untextured models, so they don't count.
  function colorVaries(attribute) {
    if (uniformCache.has(attribute)) return uniformCache.get(attribute);
    let varies = false;
    const count = attribute.count;
    const size = attribute.itemSize || 3;
    const step = Math.max(1, Math.floor(count / 2000));
    const read = (i, c) => (attribute.getComponent ? attribute.getComponent(i, c) : attribute.array[i * size + c]);
    const first = [read(0, 0), read(0, 1), read(0, 2)];
    for (let i = step; i < count && !varies; i += step) {
      for (let c = 0; c < 3; c++) {
        if (Math.abs(read(i, c) - first[c]) > 0.02) { varies = true; break; }
      }
    }
    uniformCache.set(attribute, varies);
    return varies;
  }

  // Why the model counts as coloured (a GLB would keep something an STL
  // can't), or '' if it doesn't. The reason is logged to the console.
  function colorReason() {
    let meshes = [];
    try {
      meshes = collectMeshes(currentScenes());
    } catch (error) { return ''; }
    for (const mesh of meshes) {
      const colored = mesh.geometry && mesh.geometry.attributes && mesh.geometry.attributes.color;
      for (const material of [].concat(mesh.material || [])) {
        if (!material || material.visible === false || (material.transparent && material.opacity === 0)) continue;
        if (material.vertexColors && colored && colorVaries(colored)) return 'vertex colours on ' + (mesh.name || 'mesh');
        for (const key of COLOR_MAPS) {
          if (material[key] && material[key].image) return key + ' texture on ' + (mesh.name || 'mesh');
        }
      }
    }
    return '';
  }

  let lastReason = null;
  function modelHasColor() {
    const reason = colorReason();
    if (reason !== lastReason) {
      lastReason = reason;
      console.info('[tripo-stl] GLB button ' + (reason ? 'shown: ' + reason : 'hidden: no colour data') + ' [' + sceneInfo + ']');
    }
    return !!reason;
  }

  // A second button beside the export one, cloned so it matches the site's
  // styling, offering the textured GLB. Only present while the model has colour.
  function syncGlbButtons() {
    const show = modelHasColor();
    for (const button of document.querySelectorAll(EXPORT_BUTTON + ', [data-stl-glb]')) {
      const isClone = button.hasAttribute('data-stl-glb');
      const next = button.nextElementSibling;
      const hasClone = !!next && next.hasAttribute('data-stl-glb');
      if (isClone) {
        // Orphaned (original gone) or colour no longer present.
        const prev = button.previousElementSibling;
        if (!show || !prev || prev.hasAttribute('data-stl-glb') || !prev.matches(EXPORT_BUTTON)) button.remove();
        continue;
      }
      if (!show) { button.removeAttribute('data-stl-joined'); continue; }
      if (hasClone) { button.setAttribute('data-stl-joined', '1'); continue; }
      button.setAttribute('data-stl-joined', '1');
      const clone = button.cloneNode(true);
      clone.removeAttribute('data-stl-joined'); // the GLB end keeps its rounded right side
      clone.setAttribute('data-stl-glb', '1');
      clone.title = 'Save GLB with textures (STL has geometry only)';
      const walker = document.createTreeWalker(clone, NodeFilter.SHOW_TEXT);
      for (let node; (node = walker.nextNode()); ) {
        node.nodeValue = node.nodeValue.replace(/STL/, 'GLB');
      }
      for (const svg of clone.querySelectorAll('svg')) svg.remove(); // text-only button
      button.insertAdjacentElement('afterend', clone);
    }
  }

  // Relabel the hijacked button so it says what it now does.
  function relabelExport() {
    for (const button of document.querySelectorAll(EXPORT_BUTTON)) {
      if (button.hasAttribute('data-stl-glb')) continue;
      const walker = document.createTreeWalker(button, NodeFilter.SHOW_TEXT);
      for (let node; (node = walker.nextNode()); ) {
        if (node.nodeValue.trim() === 'Export') node.nodeValue = 'Export STL';
      }
      // Icon-only buttons (Meshy) get a label after the icon.
      if (!button.textContent.trim() && !button.dataset.stlLabelled) {
        button.dataset.stlLabelled = '1';
        button.append('STL');
      }
      button.title = "Export STL from preview (Shift+click for the site's download)";
    }
  }

  // Hi3D's download button is a fixed square (width = height = a size var),
  // which clips the added label; widen it. The gold membership badge goes too,
  // since the button no longer leads to the paywall.
  const PAGE_CSS =
    '[data-stl-glb],[data-stl-labelled]{font-size:.75em!important}' +
    // Joined pair: flat inner edges, 1px apart.
    '[data-stl-joined]{border-top-right-radius:0!important;border-bottom-right-radius:0!important;' +
    'border-right-width:0!important}' +
    '[data-stl-glb]{margin-left:1px!important;border-top-left-radius:0!important;' +
    'border-bottom-left-radius:0!important}' +
    '.model-download-popover__download-btn[data-stl-labelled]{' +
    'width:auto!important;padding:0 12px!important;gap:4px!important;white-space:nowrap!important}' +
    '.model-download-popover__download-btn[data-stl-labelled] .model-download-popover__vip-icon{display:none!important}';
  let pageStyle = null;

  function tidyPage() {
    pageScan = 0;
    if (!pageStyle) {
      pageStyle = document.createElement('style');
      pageStyle.textContent = PAGE_CSS;
    }
    // Re-attach if the app's hydration dropped it.
    if (!pageStyle.isConnected) (document.head || document.documentElement).appendChild(pageStyle);
    relabelExport();
    syncGlbButtons();
    for (const card of document.querySelectorAll(PROMO_CARD)) {
      if (PROMO_TEXT.test(card.textContent)) card.style.setProperty('display', 'none', 'important');
    }
  }

  // The app is an SPA and re-renders both, so rescan (once per frame) on DOM changes.
  new MutationObserver(() => {
    if (!pageScan) pageScan = requestAnimationFrame(tidyPage);
  }).observe(document.documentElement, { childList: true, subtree: true, characterData: true });

  // Models load into the canvas without necessarily touching the DOM.
  setInterval(() => {
    if (!pageScan) pageScan = requestAnimationFrame(tidyPage);
  }, 2000);

  // Take over the page's Export button. Registered on window in the capture
  // phase at document_start, so it runs before any of the app's handlers.
  // Shift+click falls through to the site's own export; the added GLB button
  // (or Ctrl/Cmd+click on the STL one) saves a textured GLB instead.
  window.addEventListener(
    'click',
    (event) => {
      if (event.shiftKey || !isExportButton(event.target)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      const glb = event.target.closest('[data-stl-glb]') || event.ctrlKey || event.metaKey;
      runExport(glb ? 'glb' : 'stl');
    },
    true
  );

  // Hi3D opens its upgrade dialog on press, before click fires, so the press
  // and release events have to stop here too. No preventDefault, so the click
  // still gets synthesised and reaches the handler above.
  for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup']) {
    window.addEventListener(
      type,
      (event) => {
        if (event.shiftKey || !isExportButton(event.target)) return;
        event.stopImmediatePropagation();
      },
      true
    );
  }
})();
