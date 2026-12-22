"use strict";

window.chatStickers = (() => {
  const entries = new Map();
  const cache = new Map();
  const pending = new Map();
  const queue = [];
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
  let running = 0;
  let generation = 0;
  let player;

  function loadPlayer() {
    if (!player) {
      player = new Promise((resolve, reject) => {
        const script = document.createElement("script");
        script.src = "vendor/lottie-5.13.0/lottie_light_canvas.min.js";
        script.onload = () => window.lottie ? resolve(window.lottie) : reject(Error());
        script.onerror = reject;
        document.head.append(script);
      }).catch(error => {
        player = null;
        throw error;
      });
    }
    return player;
  }

  // Limit concurrent TDLib downloadFile calls. Share repeated sticker requests.
  function pump() {
    while (running < 3 && queue.length) {
      const job = queue.shift();
      if (!job.wanted.some(test => test())) {
        pending.delete(job.url);
        job.reject(Error("Offscreen"));
        continue;
      }
      running++;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 25000);
      job.controller = controller;
      fetch(job.url, {signal:controller.signal, cache:"no-store"})
        .then(async res => {
          if (!res.ok) throw Error();
          const blob = await res.blob();
          if (!blob.size || blob.size > 2 * 1024 * 1024) throw Error();
          if (job.generation === generation) {
            cache.set(job.url, blob);
            if (cache.size > 32) cache.delete(cache.keys().next().value);
          }
          job.resolve(blob);
        })
        .catch(job.reject)
        .finally(() => {
          clearTimeout(timer);
          if (pending.get(job.url) === job) pending.delete(job.url);
          running--;
          pump();
        });
    }
  }

  function file(url, wanted) {
    if (cache.has(url)) return Promise.resolve(cache.get(url));
    const existing = pending.get(url);
    if (existing) {
      existing.wanted.push(wanted);
      return existing.promise;
    }
    const job = {url, generation, wanted:[wanted]};
    job.promise = new Promise((resolve, reject) => Object.assign(job, {resolve,reject}));
    pending.set(url, job);
    queue.push(job);
    pump();
    return job.promise;
  }

  async function uncompress(blob) {
    if (blob.size > 256 * 1024) throw Error();
    const reader = blob.stream().pipeThrough(new DecompressionStream("gzip")).getReader();
    const chunks = [];
    let total = 0;
    for (;;) {
      const {value,done} = await reader.read();
      if (done) break;
      total += value.length;
      if (total > 4 * 1024 * 1024) {
        await reader.cancel();
        throw Error();
      }
      chunks.push(value);
    }
    const data = JSON.parse(await new Blob(chunks).text());
    // Telegram stickers are self-contained vector animations. Reject external resources.
    if (!Array.isArray(data?.layers) || data.fonts?.list?.length ||
        data.assets?.some(asset => asset.p || asset.u) ||
        !(data.w > 0 && data.w <= 1024 && data.h > 0 && data.h <= 1024)) throw Error();
    return data;
  }

  function release(entry) {
    entry.animation?.destroy();
    entry.animation = null;
    if (entry.video) {
      entry.video.pause();
      entry.video.removeAttribute("src");
      entry.video.load();
      entry.video = null;
    }
    if (entry.url) URL.revokeObjectURL(entry.url);
    entry.url = null;
    entry.el.textContent = entry.media.emoji || "貼圖";
  }

  function show(entry, thumbnail = false) {
    const {el, media, base} = entry;
    const token = ++entry.version;
    const valid = () => entry.version === token && entry.visible && !document.hidden;
    const id = thumbnail ? media.thumbnail_id : media.file_id;
    const format = thumbnail ? "thumbnail" : media.format;
    const fail = () => {
      if (!valid()) return;
      entry.version++;
      release(entry);
      if (!thumbnail && media.thumbnail_id && media.thumbnail_id !== id) show(entry, true);
    };
    if (!id || !["tgs","webm","webp","thumbnail"].includes(format)) return fail();
    file(base + encodeURIComponent(id), valid).then(async blob => {
      if (!valid()) return;
      if (format === "tgs") {
        const [lottie, animationData] = await Promise.all([loadPlayer(), uncompress(blob)]);
        if (!valid()) return;
        const container = document.createElement("div");
        container.className = "sticker-canvas";
        el.replaceChildren(container);
        const animation = entry.animation = lottie.loadAnimation({
          container, renderer:"canvas", animationData, loop:true, autoplay:!reduced.matches,
          rendererSettings:{dpr:1,clearCanvas:true}
        });
        animation.addEventListener("data_failed", fail);
        animation.addEventListener("error", fail);
        if (reduced.matches) animation.goToAndStop(0, true);
        return;
      }
      const video = format === "webm";
      const child = document.createElement(video ? "video" : "img");
      child.onerror = fail;
      if (video) {
        entry.video = child;
        child.muted = child.loop = child.playsInline = true;
      } else child.alt = media.emoji || "貼圖";
      const type = video ? "video/webm" : format === "webp" ? "image/webp" : "image/jpeg";
      entry.url = URL.createObjectURL(blob.slice(0,blob.size,type));
      child.src = entry.url;
      el.replaceChildren(child);
      if (video && !reduced.matches) child.play().catch(fail);
    }).catch(fail);
  }

  function refresh(entry) {
    const needed = entry.visible && !document.hidden;
    if (entry.active === needed) return;
    entry.active = needed;
    if (needed) show(entry);
    else {
      entry.version++;
      release(entry);
    }
  }

  const observer = new IntersectionObserver(changes => {
    for (const change of changes) {
      const entry = entries.get(change.target);
      if (!entry) continue;
      entry.visible = change.isIntersecting;
      refresh(entry);
    }
  }, {root:document.getElementById("messageBox")});

  document.addEventListener("visibilitychange", () => entries.forEach(refresh));

  function create(media, base) {
    const el = document.createElement("div");
    el.className = "sticker-view";
    el.setAttribute("role","img");
    el.setAttribute("aria-label", media.emoji ? "貼圖 " + media.emoji : "貼圖");
    const ratio = media.width > 0 && media.height > 0 ? media.width / media.height : 1;
    el.style.aspectRatio = String(Math.max(1, Math.min(3, ratio)));
    el.textContent = media.emoji || "貼圖";
    entries.set(el,{el,media,base,visible:false,active:false,version:0});
    observer.observe(el);
    return el;
  }

  function clear(purge = false) {
    observer.disconnect();
    entries.forEach(entry => {
      entry.version++;
      release(entry);
    });
    entries.clear();
    if (purge) {
      generation++;
      cache.clear();
      pending.forEach(job => job.controller?.abort());
      pending.clear();
    }
  }

  return {create,clear};
})();
