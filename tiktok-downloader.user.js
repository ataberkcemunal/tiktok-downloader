// ==UserScript==
// @name         TikTok Downloader
// @version      0.5.4
// @description  Adds a download button to TikTok videos and photo posts that saves the best quality without a watermark.
// @icon         data:image/svg+xml,%3Csvg%20xmlns='http://www.w3.org/2000/svg'%20viewBox='0%200%2048%2048'%3E%3Crect%20width='48'%20height='48'%20rx='13'%20fill='%23010101'/%3E%3Cg%20fill='none'%20stroke='%2325f4ee'%20stroke-width='3.4'%20stroke-linecap='round'%20stroke-linejoin='round'%3E%3Cpath%20d='M24%2010v18M16.5%2021l7.5%207.5%207.5-7.5'/%3E%3Cpath%20stroke='%23fe2c55'%20d='M11.5%2030v2.5a5.5%205.5%200%200%200%205.5%205.5h14a5.5%205.5%200%200%200%205.5-5.5V30'/%3E%3C/g%3E%3C/svg%3E
// @match        https://www.tiktok.com/*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_deleteValue
// @grant        GM_listValues
// @grant        GM_registerMenuCommand
// @grant        unsafeWindow
// @sandbox      raw
// @inject-into  page
// @run-at       document-start
// @noframes
// @updateURL    https://raw.githubusercontent.com/ataberkcemunal/tiktok-downloader/main/tiktok-downloader.user.js
// @downloadURL  https://raw.githubusercontent.com/ataberkcemunal/tiktok-downloader/main/tiktok-downloader.user.js
// ==/UserScript==
/*
 * TikTok Downloader
 *
 * Adds a download button that saves a TikTok video in the best quality TikTok's web player
 * offers, without the watermark. Photo posts are saved as one image per photo, at full size.
 * The button goes under Share in the feed and on a video's page, beside Favourites in the
 * viewer opened from a grid, and on a small bar over every thumbnail (profile, search,
 * explore, the videos beside a video) that shows while the pointer is over it, and beside
 * Share under a story.
 *
 * For a photo post, the button saves the photo that is showing (its label says which, "3/7"),
 * and a second one under it saves every photo (thumbnails save every photo). A profile's picture gets a button that saves it at its largest.
 *
 * On a profile, "All posts" at the end of the row of tabs (Videos, Reposts, Liked) opens a tab with its posts as
 * cards, as in Instagram Downloader: each holds the video, or every photo of a photo post side
 * by side, at full size, with download buttons. More load as the tab is scrolled; a switch
 * shows only photo posts. Clicking a photo (or Enlarge on a video) shows it large, and the arrow
 * keys lead from there through the photos and the posts.
 *
 * Quality: every video comes in several versions (video.bitrateInfo). TikTok's player and its
 * own Download button use a 540p H.264 one (the Download file also has a watermark and a
 * 4-second end card); the largest is often 720p or 1080p H.265. The versions are ranked by
 * pixels, then bitrate, then codec (H.265 first), and the first one that downloads completely
 * is saved. H.264 is never above 540p, so H.264-only mode (localStorage
 * "tiktokDownloader.codec" = "h264") gives smaller, more compatible files at that size.
 *
 * Data: TikTok sends each video's details (itemStruct) in its API responses; they are caught
 * as they arrive (fetch and XMLHttpRequest are wrapped) and kept by video id. A video that was
 * loaded before that (when started as a bookmarklet) is looked up with TikTok's item detail
 * API, and if that fails, read from its page.
 *
 * As a bookmarklet, each click turns the buttons on or off. As a userscript (AUTO_START), the
 * buttons appear on their own, and the script starts before TikTok so no response is missed.
 *
 * Every comment is a block comment and every statement ends with a semicolon, so the code
 * still runs when a browser collapses the bookmarklet onto a single line.
 */
(() => {
  "use strict";

  /* True in Tampermonkey, whether the loader reads this file or the built userscript runs. */
  const AUTO_START = typeof GM_registerMenuCommand === "function";
  /* Set by build.js to the userscript's version. */
  const VERSION = "0.5.4";
  const HOST_TAG = "tiktok-downloader";
  const LOG = "[TikTok Downloader]";
  const CODEC_SETTING = "tiktokDownloader.codec";
  const DONE_SETTING = "tiktokDownloader.downloaded";

  /* ---------- General helpers ---------- */

  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

  /* Text made safe for a file name: no characters file systems refuse, at most `max` characters,
     not cut in the middle of an emoji. */
  const cleanName = (text, max = 60) =>
    (text || "").replace(/[\\/:*?"<>|\u0000-\u001f]/g, " ").replace(/#\S+/g, "").replace(/\s+/g, " ").trim().slice(0, max)
      .replace(/[\ud800-\udbff]$/, "").trim();

  const extensionOf = type =>
    ({ "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/heic": "heic", "video/mp4": "mp4" })[type] || "";

  /* The browser's own fetch, taken before TikTok wraps it. Files from TikTok's servers are fetched
     with it; TikTok's API is called through window.fetch, which TikTok signs. */
  /* The page's own window. With Tampermonkey's GM_* functions granted, the script's "window"
     can be Tampermonkey's wrapper around it, and the page's is unsafeWindow; the fetch and
     XMLHttpRequest of the page must be the ones wrapped. */
  const page = typeof unsafeWindow === "object" && unsafeWindow ? unsafeWindow : window;
  const shared = page.__tiktokDownloaderShared || (page.__tiktokDownloaderShared = {
    items: new Map(),
    nativeFetch: page.fetch.bind(page),
    listening: false,
  });
  const items = shared.items;

  /* ---------- Catching TikTok's data ---------- */

  const isItem = value => value && typeof value === "object" && typeof value.id === "string" && /^\d+$/.test(value.id) &&
    value.author && (value.video || value.imagePost);

  /* Keeps every video found in a response, however deep it is (itemList, itemInfo.itemStruct,
     data[].item …). A newer copy replaces an older one: its addresses are fresher. */
  /* TikTok's own copy of a post in the page (its React state) names the author by username
     only, with the display name beside it; made to look like the API's, where the author is an
     object. */
  function normalizeItem(item) {
    if (typeof item.author !== "string") return item;
    return {
      ...item,
      author: { uniqueId: item.author, nickname: item.nickname || "", id: item.authorId, secUid: item.authorSecId },
    };
  }

  function collectItems(value, depth = 0) {
    if (!value || typeof value !== "object" || depth > 7) return;
    if (isItem(value)) {
      items.set(value.id, normalizeItem(value));
      return;
    }
    for (const key in value) collectItems(value[key], depth + 1);
  }

  function collectText(text) {
    if (!text || text[0] !== "{" && text[0] !== "[") return;
    try {
      collectItems(JSON.parse(text));
    } catch (ignored) {}
  }

  const isApiUrl = url => /\/api\//.test(String(url || ""));

  /* The last address of TikTok's own API requests that carries its usual parameters (device,
     browser, region …), as signed: the list of a profile's posts is asked for with the same. */
  const rememberApiUrl = url => {
    if (/[?&]device_id=/.test(String(url || ""))) shared.apiUrl = String(url);
  };

  /* Wraps fetch and XMLHttpRequest once to read TikTok's API responses. The responses themselves
     are left untouched. */
  function startListening() {
    if (shared.listening) return;
    shared.listening = true;

    const pageFetch = page.fetch;
    page.fetch = function (input) {
      const result = pageFetch.apply(this, arguments);
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input?.url;
      if (isApiUrl(url)) {
        rememberApiUrl(url);
        result.then(response => response.clone().text()).then(collectText).catch(() => {});
      }
      return result;
    };

    const open = page.XMLHttpRequest.prototype.open;
    page.XMLHttpRequest.prototype.open = function (method, url) {
      if (isApiUrl(url)) {
        rememberApiUrl(url);
        this.addEventListener("load", () => {
          try {
            if (this.responseType === "" || this.responseType === "text") collectText(this.responseText);
            else if (this.responseType === "json") collectItems(this.response);
          } catch (ignored) {}
        });
      }
      return open.apply(this, arguments);
    };
  }

  /* The details TikTok put in the page when it was first loaded (an opened video). */
  function collectPageData(doc = document) {
    const script = doc.getElementById("__UNIVERSAL_DATA_FOR_REHYDRATION__");
    if (script) collectText(script.textContent);
  }

  /* A post's details from the page itself: TikTok's buttons and entries keep the post they
     show in their React props (the Share button's, a few levels up, as "item"). Only a full copy
     counts: one with every version of the video, or the photos. Nothing is downloaded, so this
     works even when TikTok answers requests with a check page instead. */
  const ITEM_HOLDERS = '[data-e2e="share-icon"], [data-e2e="browse-favorite-icon"], [data-e2e="share-btn"], ' +
    '[data-more-menu-item-id], article, [data-e2e="user-post-item"]';
  function itemFromPage(id) {
    for (const element of document.querySelectorAll(ITEM_HOLDERS)) {
      const key = Object.keys(element).find(name => name.startsWith("__reactFiber$"));
      let fiber = key && element[key];
      for (let depth = 0; fiber && depth < 40; depth++, fiber = fiber.return) {
        const props = fiber.memoizedProps;
        if (!props || typeof props !== "object") continue;
        for (const name in props) {
          const value = props[name];
          if (isItem(value) && value.id === id && (value.video?.bitrateInfo?.length || value.imagePost?.images?.length)) {
            return normalizeItem(value);
          }
        }
      }
    }
    return null;
  }

  /* A post's details: kept ones, the page's own copy, TikTok's item detail API, then the post's
     own page. fresh (the addresses may have expired) asks TikTok first and uses the page's copy
     only if that fails. */
  async function itemFor(id, { fresh = false } = {}) {
    if (!fresh && items.has(id)) return items.get(id);
    const fromPage = () => {
      const item = itemFromPage(id);
      if (item) items.set(id, item);
      return item;
    };
    if (!fresh && fromPage()) return items.get(id);
    try {
      const response = await page.fetch("/api/item/detail/?aid=1988&itemId=" + id, { credentials: "include" });
      const data = await response.json();
      const item = data?.itemInfo?.itemStruct;
      if (isItem(item) && item.id === id) {
        items.set(id, normalizeItem(item));
        return items.get(id);
      }
    } catch (error) {
      console.warn(LOG, "item detail failed", error);
    }
    const kept = items.get(id);
    try {
      const response = await shared.nativeFetch("/@i/video/" + id, { credentials: "include" });
      collectPageData(new DOMParser().parseFromString(await response.text(), "text/html"));
    } catch (error) {
      console.warn(LOG, "post page failed", error);
    }
    /* A new copy from the post's page; otherwise the page's own copy, or a kept one. */
    if (items.get(id) && items.get(id) !== kept) return items.get(id);
    if (fromPage() || items.has(id)) return items.get(id);
    throw new Error("Couldn't find this video's details. Reload the page and try again.");
  }

  /* ---------- Choosing the best version ---------- */

  const codecOf = name => /265|hvc|hev|bytevc1/i.test(name || "") ? "h265" : "h264";

  /* Every version of a video, best first: most pixels, then highest bitrate, then H.265. The
     player's own address comes last, for when no version works. */
  function rankVariants(item) {
    const video = item.video || {};
    const h264Only = localStorage.getItem(CODEC_SETTING) === "h264";
    const variants = (video.bitrateInfo || [])
      .map(info => ({
        name: info.GearName,
        width: info.PlayAddr?.Width || 0,
        height: info.PlayAddr?.Height || 0,
        bitrate: info.Bitrate || 0,
        codec: codecOf(info.CodecType),
        size: Number(info.PlayAddr?.DataSize) || 0,
        urls: [...new Set(info.PlayAddr?.UrlList || [])],
      }))
      .filter(variant => variant.urls.length && (!h264Only || variant.codec === "h264"))
      .sort((a, b) =>
        b.width * b.height - a.width * a.height ||
        b.bitrate - a.bitrate ||
        (a.codec === "h265" ? 0 : 1) - (b.codec === "h265" ? 0 : 1));
    if (video.playAddr) {
      variants.push({ name: "playAddr", width: video.width || 0, height: video.height || 0, bitrate: video.bitrate || 0,
        codec: codecOf(video.codecType), size: 0, urls: [video.playAddr] });
    }
    return variants;
  }

  /* "1080p H.265", from a version's size and codec. */
  const qualityLabel = variant => variant ? Math.min(variant.width, variant.height) + "p" : "";
  const qualityTitle = variant => variant
    ? variant.width + "×" + variant.height + " · " + (variant.codec === "h265" ? "H.265" : "H.264") +
      (variant.bitrate ? " · " + (variant.bitrate / 1e6).toFixed(1) + " Mbps" : "")
    : "";

  const isPhotoPost = item => !!item?.imagePost?.images?.length;

  /* ---------- What was downloaded ---------- */

  /* Downloads are remembered in this browser, so their buttons turn pink: "v:<id>" a
     video, "p:<id>:<n>" one photo of a post (counted from 0), "a:<id>" all of a post's photos,
     "u:<username>" a profile picture. A story is remembered for a day (it is gone after that),
     anything else for good. Each key maps to the time it is forgotten, or null for never. */
  const DAY = 24 * 60 * 60 * 1000;
  const STORE = "downloaded";
  const downloaded = new Map();
  const isDownloaded = key => {
    if (!key || !downloaded.has(key)) return false;
    const until = downloaded.get(key);
    return until === null || until > Date.now();
  };

  /* Buttons that show a check mark, painted again once the saved downloads have been read. */
  const paintable = new Set();
  /* Forgets the buttons no longer in the page or whose tab was closed, which would otherwise be
     kept in memory. */
  const dropGone = () => {
    for (const button of paintable) {
      if (button.painted && (!button.isConnected || button.ownerDocument?.defaultView === null)) paintable.delete(button);
    }
  };
  const repaintAll = () => {
    dropGone();
    for (const button of paintable) button.repaint?.();
  };

  const request = r => new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });

  /* Where downloads are kept: Tampermonkey's own storage when it is granted (it survives
     clearing TikTok's site data), one value per download, "d:<key>"; otherwise IndexedDB. */
  const gm = typeof GM_getValue === "function" && typeof GM_setValue === "function" &&
    typeof GM_listValues === "function" && typeof GM_deleteValue === "function";

  /* Reads every saved download into the map, dropping those whose time is up, and moves over
     older lists: the localStorage one of the first versions (a story's, due within a day,
     keeps its time; any other is kept for good) and, with Tampermonkey's storage, the
     IndexedDB one, which is then deleted. */
  const database = (async () => {
    const now = Date.now();
    const moved = [];
    const keep = (key, until) => {
      if (until !== null && until <= now) return false;
      if (!downloaded.has(key)) downloaded.set(key, until);
      return true;
    };
    let db = null;
    try {
      if (gm) {
        for (const name of GM_listValues()) {
          if (name.startsWith("d:") && !keep(name.slice(2), GM_getValue(name, null))) GM_deleteValue(name);
        }
        /* Details of downloads that are forgotten (a story after a day) go with them. */
        for (const name of GM_listValues()) {
          if (name.startsWith("i:") && !downloaded.has(name.slice(2))) GM_deleteValue(name);
        }
      }
      const open = indexedDB.open("tiktokDownloader", 1);
      open.onupgradeneeded = () => open.result.createObjectStore(STORE);
      db = await request(open);
      const store = db.transaction(STORE, "readwrite").objectStore(STORE);
      const keys = await request(store.getAllKeys());
      const values = await request(store.getAll());
      keys.forEach((key, index) => {
        if (!keep(key, values[index])) store.delete(key);
        else if (gm) moved.push(key);
      });
      try {
        const old = JSON.parse(localStorage.getItem(DONE_SETTING) || "null");
        if (old) {
          for (const [key, until] of Object.entries(old)) {
            if (until <= now || downloaded.has(key)) continue;
            keep(key, until <= now + DAY ? until : null);
            if (gm) moved.push(key);
            else store.put(downloaded.get(key), key);
          }
          localStorage.removeItem(DONE_SETTING);
        }
      } catch (error) {
        console.warn(LOG, "couldn't move the old downloads", error);
      }
      if (gm) {
        for (const key of moved) GM_setValue("d:" + key, downloaded.get(key));
        db.close();
        indexedDB.deleteDatabase("tiktokDownloader");
        db = null;
      }
    } catch (error) {
      console.warn(LOG, "couldn't read the list of downloads", error);
    } finally {
      repaintAll();
    }
    return db;
  })();

  function markDownloaded(key) {
    if (!key) return;
    const id = key.split(":")[1];
    const until = items.get(id)?.story ? Date.now() + DAY : null;
    downloaded.set(key, until);
    if (gm) {
      GM_setValue("d:" + key, until);
      rememberDetails(key);
      return;
    }
    database.then(db => {
      if (db) db.transaction(STORE, "readwrite").objectStore(STORE).put(until, key);
    }).catch(error => console.warn(LOG, "couldn't remember the download", error));
  }

  /* Forgets a download: its button is no longer pink, and it leaves the list of downloads. */
  function forgetDownload(key) {
    downloaded.delete(key);
    if (gm) {
      GM_deleteValue("d:" + key);
      GM_deleteValue("i:" + key);
    } else {
      database.then(db => {
        if (db) db.transaction(STORE, "readwrite").objectStore(STORE).delete(key);
      }).catch(() => {});
    }
    repaintAll();
  }

  /* What a download was, for the list of downloads, kept beside it in Tampermonkey's storage as
     "i:<key>": whose it is, its caption, a link to it, what was saved, when, and a small picture
     (kept as a file: the addresses of TikTok's pictures stop working after a few days). */
  function describeDownload(key) {
    const [type, id, number] = key.split(":");
    if (type === "u") {
      return { owner: id, name: profileNickname(id), kind: "Profile picture", link: "https://www.tiktok.com/@" + id,
        picture: profilePictureUrls(id)[0] };
    }
    const item = items.get(id);
    if (!item) return null;
    const photos = item.imagePost?.images || [];
    const owner = item.author?.uniqueId || "";
    const details = {
      owner, name: item.author?.nickname || "", text: item.desc || "",
      link: "https://www.tiktok.com/@" + (owner || "i") + "/" + (photos.length ? "photo" : "video") + "/" + id,
      posted: item.createTime ? item.createTime * 1000 : null,
    };
    const photoUrl = index => photos[index]?.imageURL?.urlList?.[0];
    if (type === "p") {
      const index = Number(number);
      return { ...details, kind: (item.story ? "Story photo " : "Photo ") + (index + 1) + "/" + photos.length, picture: photoUrl(index) };
    }
    if (type === "a") return { ...details, kind: "All " + photos.length + " photos", picture: photoUrl(0) };
    return { ...details, kind: item.story ? "Story" : "Video", picture: item.video?.cover || item.video?.originCover };
  }

  function rememberDetails(key) {
    let details = null;
    try {
      details = describeDownload(key);
    } catch (error) {
      console.warn(LOG, "couldn't describe the download", error);
    }
    if (!details) return;
    const { picture, ...kept } = details;
    const record = { ...kept, at: Date.now() };
    GM_setValue("i:" + key, record);
    if (!picture) return;
    fetchChecked(picture, { kind: "image" })
      .then(smallPicture)
      .then(thumb => {
        if (downloaded.has(key)) GM_setValue("i:" + key, { ...record, thumb });
      })
      .catch(error => console.warn(LOG, "couldn't keep a small picture", error));
  }

  /* A picture at most 128 px on its longer side, as a JPEG data address (a few kB). */
  async function smallPicture(blob) {
    const bitmap = await createImageBitmap(blob);
    const scale = Math.min(1, 128 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    return canvas.toDataURL("image/jpeg", 0.7);
  }

  /* ---------- Downloading ---------- */

  /* Downloads a file, reporting progress (0–1) when its size is known, and checks what came back:
     the right status, a video that starts as an MP4 file, an image of the right type,
     and the expected size. Anything else throws, so the next address can be tried. */
  async function fetchChecked(url, { kind, size = 0, onProgress } = {}) {
    /* Asked for as a range from the start, as TikTok's player does (the answer is the whole file,
       status 206), and never from the browser's cache: a range cached earlier by the player could
       come back cut short. TikTok's own servers (video files) refuse a request without the
       session's cookies (403), while the image servers refuse one with them (CORS), so cookies are
       sent only to tiktok.com, and left out once more if the browser blocks the request. */
    const options = credentials => ({
      credentials,
      cache: "no-store",
      headers: kind === "video" ? { Range: "bytes=0-" } : {},
    });
    const ownServer = /(^|\.)tiktok\.com$/.test(new URL(url, location.href).hostname);
    let response;
    try {
      response = await shared.nativeFetch(url, options(ownServer ? "include" : "omit"));
    } catch (error) {
      if (!ownServer) throw error;
      response = await shared.nativeFetch(url, options("omit"));
    }
    if (!response.ok) throw new Error("HTTP " + response.status);
    const range = response.headers.get("content-range");
    if (response.status === 206 && range && !/^bytes 0-/.test(range)) throw new Error("Unexpected range " + range);
    const type = (response.headers.get("content-type") || "").split(";")[0].trim();
    if (kind !== "video" && !type.startsWith(kind + "/")) throw new Error("Unexpected file type " + type);
    const total = size || Number(response.headers.get("content-length")) || 0;
    const chunks = [];
    let received = 0;
    const reader = response.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      received += value.length;
      if (total && onProgress) onProgress(Math.min(received / total, 1));
    }
    const blob = new Blob(chunks, { type: kind === "video" ? "video/mp4" : type });
    if (kind === "video") {
      const head = new Uint8Array(await blob.slice(0, 8).arrayBuffer());
      if (String.fromCharCode(...head.slice(4, 8)) !== "ftyp") throw new Error("Not an MP4 file");
    }
    if (size && blob.size !== size) throw new Error("Incomplete file (" + blob.size + " of " + size + " bytes)");
    return blob;
  }

  /* Waits before each new try of the best size. TikTok's servers sometimes refuse (403) for a
     short while, at every address and even with fresh ones, and then serve the same file again. */
  const RETRY_DELAYS = [0, 1500, 4000];

  /* The best version that downloads completely, with the best one there was. The best size is
     tried several times, with the details fetched again before each new try (the addresses
     expire); a lower size is saved only after that. */
  async function downloadBestVideo(item, onProgress) {
    const failures = [];
    const pixels = variant => variant.width * variant.height;
    const attempt = async list => {
      for (const variant of list) {
        for (const url of variant.urls) {
          try {
            const blob = await fetchChecked(url, { kind: "video", size: variant.size, onProgress });
            console.info(LOG, "saved " + variant.name + " (" + qualityTitle(variant) + ") from " + new URL(url).host);
            return { blob, variant };
          } catch (error) {
            failures.push(variant.name + " @ " + new URL(url).host + ": " + error.message);
          }
        }
      }
      return null;
    };

    let variants = rankVariants(item);
    const best = variants[0];
    if (!best) throw new Error("This video has no downloadable file.");
    const isBestSize = variant => pixels(variant) === pixels(best);
    for (let round = 0; round < RETRY_DELAYS.length; round++) {
      if (round) {
        await wait(RETRY_DELAYS[round]);
        try {
          variants = rankVariants(await itemFor(item.id, { fresh: true }));
        } catch (error) {
          failures.push("refresh: " + error.message);
        }
      }
      const result = await attempt(variants.filter(isBestSize));
      if (result) return { ...result, best };
    }
    const result = await attempt(variants.filter(variant => !isBestSize(variant)));
    if (result) return { ...result, best };
    console.warn(LOG, "every version failed", failures);
    throw new Error("Couldn't download this video.");
  }

  /* "@account - first words of the caption - 7704344985625169172". */
  /* "username (Display Name)", as in Instagram Downloader; just the username when the display
     name is missing or the same. */
  function ownerName(uniqueId, nickname) {
    const name = cleanName(nickname, 60);
    return name && name.toLowerCase() !== (uniqueId || "").toLowerCase() ? uniqueId + " (" + name + ")" : uniqueId;
  }

  /* A file's name: "username (Display Name) - caption - id". */
  function fileBase(item) {
    const parts = [ownerName(item.author?.uniqueId || "tiktok", item.author?.nickname)];
    const caption = cleanName(item.desc, 60);
    if (caption) parts.push(caption);
    parts.push(item.id);
    return parts.join(" - ");
  }

  function saveBlob(blob, name) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = name;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }

  /* Each photo of a photo post as its own file, at the size TikTok stores it. The addresses are
     signed, so they are used as they are. */
  /* One photo of a photo post, saved as "… - 03.jpg", counted from 1. */
  async function savePhoto(item, index) {
    const images = item.imagePost.images;
    let blob = null;
    for (const url of images[index].imageURL?.urlList || []) {
      try {
        blob = await fetchChecked(url, { kind: "image" });
        break;
      } catch (error) {
        console.warn(LOG, "photo " + (index + 1) + " failed at " + new URL(url).host, error);
      }
    }
    if (!blob) throw new Error("Couldn't download photo " + (index + 1) + " of " + images.length + ".");
    const width = Math.max(2, String(images.length).length);
    saveBlob(blob, fileBase(item) + " - " + String(index + 1).padStart(width, "0") + "." + (extensionOf(blob.type) || "jpg"));
  }

  /* Every photo is remembered on its own too, so each one's button turns pink. Returns the key to
     remember the whole by, as downloadItem and downloadShownPhoto do: what a post is may only be
     known once its details have been looked up. */
  async function downloadPhotos(item, onProgress) {
    const images = item.imagePost.images;
    for (let index = 0; index < images.length; index++) {
      await savePhoto(item, index);
      markDownloaded("p:" + item.id + ":" + index);
      onProgress?.((index + 1) / images.length);
      /* Browsers drop downloads started too close together. */
      if (index < images.length - 1) await wait(250);
    }
    return "a:" + item.id;
  }

  /* doc: the page whose button was clicked, where a message is shown. */
  async function downloadItem(id, onProgress, doc = document) {
    const item = await itemFor(id);
    if (isPhotoPost(item)) return downloadPhotos(item, onProgress);
    const { blob, variant, best } = await downloadBestVideo(item, onProgress);
    saveBlob(blob, fileBase(item) + ".mp4");
    if (best && variant.width * variant.height < best.width * best.height) {
      toast("Saved " + qualityLabel(variant) + ": the " + qualityLabel(best) + " version couldn't be downloaded.", doc);
    }
    return "v:" + item.id;
  }

  /* ---------- One photo, profile picture ---------- */

  /* The largest of several images: each candidate (an address or a list of addresses for the
     same image) is downloaded and measured, since the addresses don't say how big they are. */
  async function largestImage(candidates) {
    let best = null;
    for (const candidate of candidates) {
      for (const url of [].concat(candidate)) {
        try {
          const blob = await fetchChecked(url, { kind: "image" });
          const bitmap = await createImageBitmap(blob);
          const pixels = bitmap.width * bitmap.height;
          bitmap.close();
          if (!best || pixels > best.pixels) best = { blob, pixels };
          break;
        } catch (error) {
          console.warn(LOG, "image failed at " + new URL(url).host, error);
        }
      }
    }
    if (!best) throw new Error("Couldn't download the image.");
    return best.blob;
  }

  /* The photo of a photo post that is showing: the largest visible picture on screen whose
     address names one of the post's photos (addresses differ in size and signature, but share
     the photo's key, the last part of the path before "~"). */
  const photoKey = url => {
    try {
      return new URL(url, location.href).pathname.split("/").pop().split("~")[0];
    } catch (error) {
      return "";
    }
  };
  function shownPhotoIndex(item, scope) {
    const keys = item.imagePost.images.map(image => new Set((image.imageURL?.urlList || []).map(photoKey)));
    const view = { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
    let best = null;
    for (const image of (scope || document).querySelectorAll("img")) {
      const key = photoKey(image.currentSrc || image.src);
      const index = keys.findIndex(set => set.has(key));
      if (index < 0) continue;
      const box = image.getBoundingClientRect();
      const width = Math.min(box.right, view.right) - Math.max(box.left, view.left);
      const height = Math.min(box.bottom, view.bottom) - Math.max(box.top, view.top);
      const area = width > 0 && height > 0 ? width * height : 0;
      if (area && (!best || area > best.area)) best = { index, area };
    }
    return best ? best.index : -1;
  }

  async function downloadShownPhoto(id, scope) {
    const item = await itemFor(id);
    const images = item.imagePost?.images || [];
    const index = shownPhotoIndex(item, scope);
    if (index < 0 || !images[index]) throw new Error("Couldn't tell which photo is showing.");
    await savePhoto(item, index);
    return "p:" + item.id + ":" + index;
  }

  /* The addresses of a profile's picture (avatarLarger, 1080 at most): from a video of theirs
     that is already known, the page's own data, and the picture shown on the page (which TikTok
     asks for at 1080 too). */
  function profilePictureUrls(uniqueId, avatar, doc = document) {
    const urls = [];
    for (const item of items.values()) {
      if (item.author?.uniqueId === uniqueId && item.author.avatarLarger) {
        urls.push(item.author.avatarLarger);
        break;
      }
    }
    try {
      const data = JSON.parse(doc.getElementById("__UNIVERSAL_DATA_FOR_REHYDRATION__")?.textContent || "{}");
      const user = data.__DEFAULT_SCOPE__?.["webapp.user-detail"]?.userInfo?.user;
      if (user?.uniqueId === uniqueId) urls.push(user.avatarLarger);
    } catch (ignored) {}
    const shown = avatar?.querySelector("img");
    if (shown) urls.push(shown.currentSrc || shown.src);
    return [...new Set(urls.filter(url => /^https?:/.test(url || "")))];
  }

  /* The profile's display name: from a video of theirs that is already known, the page's own
     data, or the name shown under the username on the profile. */
  function profileNickname(uniqueId) {
    for (const item of items.values()) {
      if (item.author?.uniqueId === uniqueId && item.author.nickname) return item.author.nickname;
    }
    try {
      const data = JSON.parse(document.getElementById("__UNIVERSAL_DATA_FOR_REHYDRATION__")?.textContent || "{}");
      const user = data.__DEFAULT_SCOPE__?.["webapp.user-detail"]?.userInfo?.user;
      if (user?.uniqueId === uniqueId && user.nickname) return user.nickname;
    } catch (ignored) {}
    return document.querySelector('[data-e2e="user-subtitle"]')?.textContent || "";
  }

  const profilePictureName = uniqueId => ownerName(uniqueId, profileNickname(uniqueId)) + " - profile picture";

  /* Saves the largest of them; the profile page is fetched only if none of them works (TikTok
     sometimes answers that with a check page instead). */
  async function downloadProfilePicture(uniqueId, avatar) {
    let blob = null;
    try {
      blob = await largestImage(profilePictureUrls(uniqueId, avatar));
    } catch (error) {
      const response = await shared.nativeFetch("/@" + encodeURIComponent(uniqueId), { credentials: "include" });
      const doc = new DOMParser().parseFromString(await response.text(), "text/html");
      const url = profilePictureUrls(uniqueId, null, doc)[0];
      if (!url) throw new Error("Couldn't find this profile's picture.");
      blob = await fetchChecked(url, { kind: "image" });
    }
    saveBlob(blob, profilePictureName(uniqueId) + "." + (extensionOf(blob.type) || "jpg"));
  }

  /* Opens the profile's picture in a new tab of ours, as Instagram Downloader does, rather than
     at its own address: the picture is the same file at the same size (the largest of the
     addresses), but saving it from here gives it a readable name ("username (Display Name) -
     profile picture.jpg") instead of the server's. The tab is opened at once (inside the click,
     so pop-up blockers allow it) and filled in once the picture has been downloaded. */
  function openProfilePicture(uniqueId, avatar) {
    const tab = openLoadingTab();
    if (!tab) return;
    const name = profilePictureName(uniqueId);
    const urls = profilePictureUrls(uniqueId, avatar);
    largestImage(urls)
      .then(blob => showImage(tab, { blob }, name))
      .catch(() => {
        if (urls[0]) showImage(tab, { url: urls[0] }, name);
        else if (!tab.closed) tab.document.body.textContent = "Couldn't find this profile's picture.";
      });
  }

  /* ---------- Opening in a tab ---------- */

  /* What a page or tab of ours does with a key, called before anything else sees it. Extensions
     that enlarge pictures under the pointer (PhotoShow) keep Esc to themselves while it is over
     one, with a listener on the window added as the page finishes loading. Listeners there run in
     the order they were added, so ours is added as soon as the page starts or the tab opens. */
  const keyHandlers = new WeakMap();
  function catchKeys(tab) {
    if (keyHandlers.has(tab)) return;
    keyHandlers.set(tab, null);
    tab.addEventListener("keydown", event => keyHandlers.get(tab)?.(event), true);
  }

  /* A tab can be opened from another tab of ours (from) as well: the click is in that one. */
  function openLoadingTab(from = window) {
    const tab = from.open("about:blank", "_blank");
    if (!tab) {
      from.alert("Allow pop-ups for tiktok.com to open pictures in a new tab.");
      return null;
    }
    catchKeys(tab);
    tab.document.title = "Loading…";
    tab.document.body.style.cssText =
      "margin:0;min-height:100vh;background:#111;color:#888;font:14px -apple-system,sans-serif;" +
      "display:flex;align-items:center;justify-content:center";
    tab.document.body.textContent = "Loading…";
    return tab;
  }

  /* The photo of the viewer, drawn on a canvas. Extensions that enlarge the picture under the
     pointer (PhotoShow) keep Esc to themselves while it is over an <img>, and can be listening
     before this script; they leave a canvas alone. The image stays inside it, unseen, for its
     load and error events. */
  function photoCanvas(image) {
    const canvas = image.ownerDocument.createElement("canvas");
    canvas.width = canvas.height = 0;
    canvas.setAttribute("role", "img");
    canvas.setAttribute("aria-label", image.alt);
    canvas.append(image);
    image.addEventListener("load", () => {
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      canvas.getContext("2d").drawImage(image, 0, 0);
    });
    return canvas;
  }

  /* Click: zooms to full size (twice the size for small photos), or fits the photo again. Wheel or
     trackpad pinch: zooms in and out, down to the fitted size. Both keep the point under the
     pointer in place. A zoomed photo is moved by dragging it. box: the flex container holding the
     image; scroller: what scrolls while it is zoomed, box itself or the page. */
  const zoomFactor = event => {
    const pixels = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 400 : 1);
    /* A pinch arrives as a wheel event with Ctrl and much smaller steps. */
    return Math.exp(-Math.max(-120, Math.min(120, pixels)) * (event.ctrlKey ? 0.01 : 0.002));
  };
  function makeZoomable(image, box, scroller, fitStyle) {
    /* A canvas has the photo's own size as its width. */
    const fullWidth = () => image.naturalWidth ?? image.width;
    /* The width when fitted; 0 while it is fitted. */
    let fitWidth = 0;
    let drag = null;
    let dragged = false;
    image.draggable = false;
    const fit = () => {
      fitWidth = 0;
      box.style.alignItems = box.style.justifyContent = "center";
      image.style.cssText = fitStyle;
    };
    const zoomTo = (width, event) => {
      const before = image.getBoundingClientRect();
      if (!fitWidth) fitWidth = before.width;
      const ratioX = (event.clientX - before.left) / before.width;
      const ratioY = (event.clientY - before.top) / before.height;
      /* margin:auto keeps a photo that still fits centred, while a larger one starts at the edge
         and can be scrolled to every side; centring it with justify-content would cut off its top
         and left. */
      box.style.alignItems = box.style.justifyContent = "flex-start";
      image.style.cssText = "flex:none;margin:auto;max-width:none;max-height:none;cursor:zoom-out;width:" + width + "px";
      const after = image.getBoundingClientRect();
      scroller.scrollLeft += after.left + ratioX * after.width - event.clientX;
      scroller.scrollTop += after.top + ratioY * after.height - event.clientY;
    };
    image.addEventListener("click", event => {
      if (dragged) {
        dragged = false;
        return;
      }
      if (fitWidth) fit();
      else zoomTo(Math.max(fullWidth(), image.getBoundingClientRect().width * 2), event);
    });
    image.addEventListener("wheel", event => {
      /* Sideways scrolling still moves a zoomed photo. */
      if (!event.deltaY || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
      event.preventDefault();
      const now = image.getBoundingClientRect().width;
      if (!now || !fullWidth()) return;
      const smallest = fitWidth || now;
      const width = Math.min(now * zoomFactor(event), Math.max(fullWidth(), smallest) * 4);
      if (width > smallest * 1.01) zoomTo(width, event);
      else if (fitWidth) fit();
    }, { passive: false });
    image.addEventListener("pointerdown", event => {
      dragged = false;
      /* Touch scrolls by itself. */
      if (!fitWidth || event.button || event.pointerType === "touch") return;
      drag = { x: event.clientX, y: event.clientY, left: scroller.scrollLeft, top: scroller.scrollTop };
      image.setPointerCapture(event.pointerId);
    });
    image.addEventListener("pointermove", event => {
      if (!drag) return;
      const x = event.clientX - drag.x;
      const y = event.clientY - drag.y;
      if (!dragged && Math.hypot(x, y) < 5) return;
      dragged = true;
      image.style.cursor = "grabbing";
      scroller.scrollLeft = drag.left - x;
      scroller.scrollTop = drag.top - y;
    });
    const drop = () => {
      drag = null;
      if (fitWidth) image.style.cursor = "zoom-out";
    };
    image.addEventListener("pointerup", drop);
    image.addEventListener("pointercancel", drop);
  }

  /* Shows a picture in the tab, from a downloaded file or, when it couldn't be downloaded, from
     its address. Click and wheel zoom (makeZoomable). Only a downloaded file gets a Download button (and the S key): a picture shown from its address couldn't be downloaded. */
  function showImage(tab, { blob, url }, namePrefix) {
    if (tab.closed) return;
    const doc = tab.document;
    const name = namePrefix + "." + (blob ? extensionOf(blob.type) || "jpg" : "jpg");
    doc.title = name;
    doc.body.textContent = "";
    doc.body.style.cssText =
      "margin:0;min-height:100vh;box-sizing:border-box;padding-bottom:" + (blob ? 80 : 0) + "px;background:#111;" +
      "color:#ccc;font:14px -apple-system,sans-serif;display:flex;align-items:center;justify-content:center";
    const image = doc.createElement("img");
    image.src = blob ? tab.URL.createObjectURL(blob) : url;
    const fitStyle = "max-width:100vw;max-height:calc(100vh - " + (blob ? 80 : 0) + "px);object-fit:contain;cursor:zoom-in";
    image.style.cssText = fitStyle;
    doc.body.append(image);

    makeZoomable(image, doc.body, doc.scrollingElement, fitStyle);

    /* Esc goes back: closing the tab shows the one it was opened from. */
    catchKeys(tab);
    keyHandlers.set(tab, event => {
      if (event.key === "Escape" && !doc.fullscreenElement) tab.close();
    });

    if (blob) {
      /* The Download button, fixed at the bottom centre so it stays in reach while zoomed. */
      const host = doc.createElement(HOST_TAG);
      host.style.cssText = "position:fixed;left:50%;bottom:20px;transform:translateX(-50%);z-index:1";
      const root = host.attachShadow({ mode: "open" });
      const style = doc.createElement("style");
      style.textContent = PILL_CSS + "button.busy svg{animation:spin .8s linear infinite}@keyframes spin{to{transform:rotate(360deg)}}";
      const bar = doc.createElement("div");
      bar.className = "pill";
      const button = makeSmallButton("download", "Download (S)", () => saveBlob(blob, name));
      bar.append(button);
      root.append(style, bar);
      doc.body.append(host);
      doc.addEventListener("keydown", event => {
        if (!event.metaKey && !event.ctrlKey && !event.altKey && event.key.toLowerCase() === "s") {
          event.preventDefault();
          if (!event.repeat) button.click();
        }
      });
    }
    tab.focus();
  }

  /* ---------- All posts in one tab ---------- */

  /* As in Instagram Downloader: a tab with the profile's posts as cards, newest first (pinned
     ones first, as on the profile), each holding the video, or every photo of a photo post side
     by side, at full size. More load as the tab is scrolled; a switch shows only photo posts. */

  /* TikTok answers a few lists in a row (about ten within a few minutes), then sends empty
     answers and shows a puzzle on its page (its own profile grid stops loading too) until it is
     solved. So pages are asked for only as the tab is scrolled, with a pause
     between them, and an empty answer is tried again later, waiting longer each time. */
  const POSTS_PAUSE = 2500;
  const POSTS_RETRY = [10000, 20000, 40000, 60000, 120000];

  /* The profile's secUid, which TikTok's list of posts asks for: from the page's own data, a
     known video of theirs, or the profile's page. */
  async function profileSecUid(uniqueId) {
    const same = name => (name || "").toLowerCase() === uniqueId.toLowerCase();
    const fromData = doc => {
      try {
        const data = JSON.parse(doc.getElementById("__UNIVERSAL_DATA_FOR_REHYDRATION__")?.textContent || "{}");
        const user = data.__DEFAULT_SCOPE__?.["webapp.user-detail"]?.userInfo?.user;
        return same(user?.uniqueId) && user.secUid ? user.secUid : null;
      } catch (error) {
        return null;
      }
    };
    const known = fromData(document);
    if (known) return known;
    for (const item of items.values()) {
      if (same(item.author?.uniqueId) && item.author.secUid) return item.author.secUid;
    }
    const response = await shared.nativeFetch("/@" + encodeURIComponent(uniqueId), { credentials: "include" });
    const fetched = fromData(new DOMParser().parseFromString(await response.text(), "text/html"));
    if (!fetched) throw new Error("Couldn't find this profile. Reload the page and try again.");
    return fetched;
  }

  /* The next 16 posts, through TikTok's own fetch, which signs the request (unsigned, the answer
     is empty). Every post comes with all its versions, or its photos. */
  const SHARED_PARAMS = ["WebIdLastTime", "aid", "app_language", "app_name", "browser_language", "browser_name",
    "browser_online", "browser_platform", "browser_version", "channel", "clientABVersions", "cookie_enabled",
    "data_collection_enabled", "device_id", "device_platform", "focus_state", "history_len", "is_fullscreen",
    "is_page_visible", "language", "odinId", "os", "priority_region", "region", "screen_height", "screen_width",
    "tz_name", "user_is_login", "webcast_language"];

  /* The parameters TikTok's own requests carry, from the last one seen or, failing that, one the
     browser lists among the page's loads. */
  function sharedParams() {
    const urls = [shared.apiUrl, ...performance.getEntriesByType("resource").map(entry => entry.name).reverse()];
    const url = urls.find(name => /^https:\/\/www\.tiktok\.com\/api\/.*[?&]device_id=/.test(name || ""));
    const params = {};
    if (url) {
      const found = new URL(url).searchParams;
      for (const name of SHARED_PARAMS) if (found.has(name)) params[name] = found.get(name);
    }
    return params;
  }

  async function fetchPostsPage(secUid, cursor, uniqueId) {
    const profile = "https://www.tiktok.com/@" + encodeURIComponent(uniqueId);
    const query = new URLSearchParams({
      aid: "1988", ...sharedParams(), from_page: "user", referer: profile, root_referer: profile, secUid,
      count: "16", cursor, coverFormat: "2", needPinnedItemIds: "true", post_item_list_request_type: "0", enable_cache: "false",
    });
    /* A dropped connection counts as no answer, so it is tried again too. */
    const response = await page.fetch("/api/post/item_list/?" + query, { credentials: "include" }).catch(() => null);
    const data = response?.ok ? await response.json().catch(() => null) : null;
    if (!data) {
      const error = new Error("TikTok isn't sending the posts right now. If the TikTok tab shows a puzzle, solve it there.");
      error.limited = true;
      throw error;
    }
    if (data.statusCode) throw new Error("TikTok didn't send the posts (" + (data.statusMsg || "code " + data.statusCode) + ").");
    const list = (data.itemList || []).filter(isItem).map(normalizeItem);
    for (const item of list) items.set(item.id, item);
    return { list, cursor: String(data.cursor || ""), hasMore: !!data.hasMore };
  }

  /* How many posts the profile says it has, or 0 if that isn't known: from the page's own data or
     from the posts themselves. */
  function profilePostCount(uniqueId, list) {
    try {
      const data = JSON.parse(document.getElementById("__UNIVERSAL_DATA_FOR_REHYDRATION__")?.textContent || "{}");
      const info = data.__DEFAULT_SCOPE__?.["webapp.user-detail"]?.userInfo;
      if (info?.user?.uniqueId?.toLowerCase() === uniqueId.toLowerCase()) {
        return Number(info.statsV2?.videoCount ?? info.stats?.videoCount) || 0;
      }
    } catch (ignored) {}
    const item = list.find(found => found.authorStatsV2 || found.authorStats);
    return Number(item?.authorStatsV2?.videoCount ?? item?.authorStats?.videoCount) || 0;
  }

  const GALLERY_CSS = [
    "body{margin:0;background:#111;color:#ddd;font:14px -apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif}",
    "main{max-width:1600px;margin:0 auto;padding:28px 28px 80px}",
    "h1{margin:0 0 4px;font-size:22px;font-weight:600;color:#fff}",
    ".status{color:#888;margin-bottom:24px}",
    ".note{color:#888;padding:8px 0}",
    ".filter{display:inline-flex;align-items:center;gap:6px;margin:-12px 0 24px;color:#bbb;cursor:pointer;user-select:none}",
    "main.only-photos .post.video{display:none}",
    /* A dense grid of cards, each as many cells wide as it has photos (set by layoutPosts);
       everything in a 9:16 box like TikTok's grid, shown whole. */
    ".posts{--cell:170px;display:grid;grid-template-columns:repeat(var(--columns,4),minmax(0,1fr));grid-auto-flow:row dense;gap:14px}",
    ".post{min-width:0;padding:8px;border-radius:12px;background:#181818}",
    ".post.photos{background:#161a22;box-shadow:inset 0 0 0 1px rgba(138,180,248,.4)}",
    ".post-head{display:flex;align-items:center;gap:8px;min-height:30px;margin:0 2px 8px;font-size:12px;color:#999}",
    ".post-head .date{color:#eee;font-weight:600;white-space:nowrap}",
    ".post-head .items-count{padding:1px 7px;border-radius:999px;background:rgba(138,180,248,.18);color:#a8c7fa;font-weight:600}",
    ".post-head .spacer{flex:1}",
    ".post-head a{color:#8ab4f8;text-decoration:none;white-space:nowrap}",
    ".grid{display:grid;grid-template-columns:repeat(var(--span,1),minmax(0,1fr));gap:8px;align-items:start}",
    ".tile{position:relative;border-radius:10px;overflow:hidden;background:#1d1d1d}",
    ".tile img,.tile video{display:block;width:100%;aspect-ratio:9/16;object-fit:contain;background:#0b0b0b}",
    ".tile img{cursor:zoom-in}",
    ".tile " + HOST_TAG + "{position:absolute;inset:0;pointer-events:none;opacity:0;transition:opacity .15s}",
    ".tile:hover " + HOST_TAG + ",.tile:focus-within " + HOST_TAG + "{opacity:1}",
    ".label{position:absolute;right:8px;top:8px;padding:2px 8px;border-radius:999px;background:rgba(0,0,0,.55);color:#fff;font-size:12px;pointer-events:none}",
  ].join("");

  const SPIN_CSS = "button.busy svg{animation:spin .8s linear infinite}@keyframes spin{to{transform:rotate(360deg)}}";

  /* A frosted pill of buttons in one of our tabs. */
  function tabButtons(doc, css, buttons) {
    const host = doc.createElement(HOST_TAG);
    const root = host.attachShadow({ mode: "open" });
    const style = doc.createElement("style");
    style.textContent = PILL_CSS + SPIN_CSS + css;
    const bar = doc.createElement("div");
    bar.className = "pill bar";
    bar.append(...buttons);
    root.append(style, bar);
    return host;
  }

  function openAllPosts(uniqueId) {
    const tab = openLoadingTab();
    if (!tab) return;
    showAllPosts(tab, uniqueId).catch(error => {
      console.error(LOG, error);
      if (tab.closed) return;
      const status = tab.document.querySelector(".status");
      if (status) status.textContent = error.message || "Couldn't load the posts.";
      else tab.document.body.textContent = error.message || "Couldn't load the posts.";
    });
  }

  async function showAllPosts(tab, uniqueId) {
    const secUid = await profileSecUid(uniqueId);
    if (tab.closed) return;
    const owner = ownerName(uniqueId, profileNickname(uniqueId));
    const doc = tab.document;
    doc.title = uniqueId + " · Posts";
    doc.body.removeAttribute("style");
    doc.body.textContent = "";
    const style = doc.createElement("style");
    style.textContent = GALLERY_CSS + VIEWER_CSS;
    doc.head.append(style);
    const main = doc.createElement("main");
    const h1 = doc.createElement("h1");
    h1.textContent = owner + " · Posts";
    const status = doc.createElement("div");
    status.className = "status";
    status.textContent = "Loading posts…";
    const filter = doc.createElement("label");
    filter.className = "filter";
    const onlyPhotos = doc.createElement("input");
    onlyPhotos.type = "checkbox";
    onlyPhotos.addEventListener("change", () => main.classList.toggle("only-photos", onlyPhotos.checked));
    filter.append(onlyPhotos, doc.createTextNode(" Only photo posts"));
    const list = doc.createElement("div");
    list.className = "posts";
    const end = doc.createElement("div");
    end.className = "note";
    main.append(h1, status, filter, list, end);
    /* While more posts may come; the viewer waits for them at the last one. */
    main.dataset.loading = "";
    doc.body.append(main);
    tab.addEventListener("resize", () => layoutPosts(list));
    tab.focus();

    /* Waits in whichever of the two tabs runs its timers sooner. Browsers slow a hidden page's
       timers down to one a minute after a while, and this page is hidden behind the posts tab:
       with its timers alone the list stopped growing. */
    const pause = ms => new Promise(resolve => {
      setTimeout(resolve, ms);
      if (!tab.closed) tab.setTimeout(resolve, ms);
    });
    /* The next page is asked for once the end of the list comes within a few screens. */
    const nearEnd = () => end.getBoundingClientRect().top < tab.innerHeight * 3;
    const seen = new Set();
    let photoPosts = 0;
    let cursor = "0";
    let total = 0;
    let emptyPages = 0;
    for (let page = 0; ; page++) {
      if (tab.closed) return;
      while (page > 0 && !nearEnd()) {
        await pause(300);
        if (tab.closed) return;
      }
      let result = null;
      for (let attempt = 0; !result; attempt++) {
        end.textContent = "Loading more posts…";
        try {
          const answer = await fetchPostsPage(secUid, cursor, uniqueId);
          /* TikTok sometimes sends a page without posts though more follow. It is passed over if
             it says where to go on, and otherwise asked for again. */
          const moved = answer.cursor && answer.cursor !== cursor;
          if (!answer.list.length && answer.hasMore && !(moved && emptyPages < 5)) {
            throw Object.assign(new Error("TikTok sent an empty page."), { limited: true });
          }
          emptyPages = answer.list.length ? 0 : emptyPages + 1;
          result = answer;
        } catch (error) {
          /* Any other error gets two more tries. */
          if (!error.limited && attempt >= 2) {
            end.textContent = "";
            if (!seen.size) throw error;
            status.textContent = seen.size + " posts loaded. " + error.message;
            delete main.dataset.loading;
            return;
          }
          /* Tried again after a while, counting down. */
          const until = Date.now() + POSTS_RETRY[Math.min(attempt, POSTS_RETRY.length - 1)];
          while (Date.now() < until) {
            if (tab.closed) return;
            end.textContent = error.message + " Trying again in " + Math.ceil((until - Date.now()) / 1000) + " s…";
            await pause(1000);
          }
        }
      }
      if (tab.closed) return;
      for (const item of result.list) {
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        if (isPhotoPost(item)) photoPosts++;
        addPostCard(tab, list, item);
      }
      layoutPosts(list);
      total = total || profilePostCount(uniqueId, result.list);
      const more = result.hasMore && result.cursor && result.cursor !== cursor;
      status.textContent = seen.size + (total > seen.size ? " of " + total : "") + (Math.max(total, seen.size) === 1 ? " post" : " posts") +
        " loaded" + (more ? " (scroll for more)" : "") + ", " + photoPosts +
        (photoPosts === 1 ? " photo post" : " photo posts") + ". Click a photo to enlarge it, then use the arrow keys; hover for buttons.";
      if (!more) break;
      cursor = result.cursor;
      end.textContent = "";
      await pause(POSTS_PAUSE);
    }
    delete main.dataset.loading;
    end.textContent = seen.size && total > seen.size
      ? "TikTok's list ends here, at " + seen.size + " of " + total + " posts. The others may be private or removed."
      : seen.size ? "That's all the posts." : "This profile has no posts that can be shown.";
  }

  /* A post's card: one line with its date, how many photos it has, a link to it and, for several
     photos, a button that downloads them all (the caption shows on hover), then the video or each photo. */
  function addPostCard(tab, parent, item) {
    const doc = tab.document;
    const id = item.id;
    const photos = isPhotoPost(item) ? item.imagePost.images : null;
    const count = photos ? photos.length : 1;
    const taken = item.createTime ? new Date(item.createTime * 1000) : null;
    const card = doc.createElement("article");
    card.className = "post " + (photos ? "photos" : "video");
    card.dataset.count = count;
    const head = doc.createElement("div");
    head.className = "post-head";
    if (item.desc) head.title = item.desc;
    const date = doc.createElement("span");
    date.className = "date";
    date.textContent = taken ? taken.toLocaleDateString() : "Post";
    if (taken) date.title = taken.toLocaleString();
    head.append(date);
    if (count > 1) {
      const badge = doc.createElement("span");
      badge.className = "items-count";
      badge.textContent = count;
      badge.title = count + " photos";
      head.append(badge);
    }
    const spacer = doc.createElement("span");
    spacer.className = "spacer";
    const link = doc.createElement("a");
    link.href = "https://www.tiktok.com/@" + encodeURIComponent(item.author?.uniqueId || "i") + "/" + (photos ? "photo" : "video") + "/" + id;
    link.target = "_blank";
    link.rel = "noopener";
    link.title = "Open the post on TikTok";
    link.textContent = "Post ↗";
    head.append(spacer, link);
    /* Only for several photos: a video or single photo has its download button on it. Downloading
       them all repaints the buttons of each photo too. */
    if (count > 1) {
      const all = makeSmallButton("stack", "Download all " + count + " photos",
        onProgress => downloadItem(id, onProgress, doc), () => "a:" + id, repaintAll);
      head.append(tabButtons(doc, ".pill{padding:2px}.pill button{width:28px;height:28px}.pill svg{width:16px;height:16px}", [all]));
    }
    const grid = doc.createElement("div");
    grid.className = "grid";
    card.append(head, grid);
    parent.append(card);

    if (photos) {
      photos.forEach((image, index) => grid.append(photoTile(tab, item, image, index)));
    } else {
      grid.append(videoTile(tab, item));
    }
  }

  function photoTile(tab, item, image, index) {
    const doc = tab.document;
    const count = item.imagePost.images.length;
    const urls = image.imageURL?.urlList || [];
    const tile = doc.createElement("div");
    tile.className = "tile";
    const element = doc.createElement("img");
    element.loading = "lazy";
    element.decoding = "async";
    element.src = urls[0] || "";
    if (image.imageWidth && image.imageHeight) tile.title = image.imageWidth + "×" + image.imageHeight;
    const width = Math.max(2, String(count).length);
    const name = fileBase(item) + " - " + String(index + 1).padStart(width, "0");
    const open = () => {
      const opened = openLoadingTab(tab);
      if (!opened) return;
      largestImage([urls])
        .then(blob => showImage(opened, { blob }, name))
        .catch(() => showImage(opened, { url: urls[0] }, name));
    };
    const enlarge = () => openViewer(tab, tile);
    element.addEventListener("click", enlarge);
    const saveButton = () => makeSmallButton("download", "Download photo", () => savePhoto(item, index), () => "p:" + item.id + ":" + index, repaintAll);
    const openButton = () => makeSmallButton("open", "Open in new tab", open);
    /* What the viewer needs to show this tile; the download button comes first there. */
    tile.view = { item, urls, buttons: () => [saveButton(), openButton()] };
    tile.append(element, tabButtons(doc, ".bar{position:absolute;left:8px;top:8px;pointer-events:auto}", [
      makeSmallButton("expand", "Enlarge", enlarge),
      openButton(),
      saveButton(),
    ]));
    if (count > 1) {
      const badge = doc.createElement("span");
      badge.className = "label";
      badge.textContent = index + 1 + "/" + count;
      tile.append(badge);
    }
    return tile;
  }

  /* The video plays here at its best size; it is loaded only once it is played. */
  function videoTile(tab, item) {
    const doc = tab.document;
    const best = rankVariants(item)[0];
    const tile = doc.createElement("div");
    tile.className = "tile";
    const element = doc.createElement("video");
    element.controls = true;
    element.preload = "none";
    element.playsInline = true;
    const cover = item.video?.originCover || item.video?.cover;
    if (cover) element.poster = cover;
    const sources = [...(best?.urls || []), item.video?.playAddr].filter(Boolean);
    let tried = 0;
    element.src = sources[0] || "";
    element.addEventListener("error", () => {
      if (++tried < sources.length) element.src = sources[tried];
    });
    if (best) tile.title = qualityTitle(best);
    const saveButton = () => makeSmallButton("download", "Download video" + (best ? " · " + qualityTitle(best) : ""),
      onProgress => downloadItem(item.id, onProgress, doc), () => "v:" + item.id, repaintAll);
    tile.view = { item, isVideo: true, urls: sources, cover, buttons: () => [saveButton()] };
    tile.append(element, tabButtons(doc, ".bar{position:absolute;left:8px;top:8px;pointer-events:auto}", [
      makeSmallButton("expand", "Enlarge", () => openViewer(tab, tile)),
      saveButton(),
    ]));
    if (best) {
      const badge = doc.createElement("span");
      badge.className = "label";
      badge.textContent = qualityLabel(best);
      tile.append(badge);
    }
    return tile;
  }

  /* ---------- The viewer of the posts tab ---------- */

  const VIEWER_CSS = [
    /* The tab is still scrolled from here (scrollIntoView), just not by hand. */
    "html:has(>body>.viewer){overflow:hidden}",
    ".viewer{position:fixed;inset:0;box-sizing:border-box;width:100vw;height:100vh;height:100dvh;max-width:none;max-height:none;margin:0;padding:0;border:0;",
    "background:#0c0c0c;color:#ddd;font:14px -apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;outline:none;overflow:hidden}",
    ".viewer[open]{display:grid;grid-template:auto minmax(0,1fr) auto/minmax(0,1fr)}",
    ".viewer-head{display:flex;align-items:center;gap:12px;min-height:34px;padding:10px 14px 10px 18px}",
    ".viewer-title{flex:none;color:#fff;font-weight:600;white-space:nowrap}",
    ".viewer-count{flex:none;padding:1px 8px;border-radius:999px;background:rgba(138,180,248,.18);color:#a8c7fa;font-size:12px;font-weight:600}",
    ".viewer-text{flex:1;min-width:0;color:#999;font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}",
    ".viewer-head a{flex:none;color:#8ab4f8;text-decoration:none}",
    ".viewer-head a:hover{text-decoration:underline}",
    ".viewer [hidden]{display:none!important}",
    ".viewer-stage{grid-area:2/1;display:flex;align-items:center;justify-content:center;min-height:0;overflow:auto;overscroll-behavior:contain}",
    ".viewer-stage canvas,.viewer-stage video{display:block;max-width:100%;max-height:100%;object-fit:contain}",
    /* TikTok's videos can be small; they fill the height as on TikTok. */
    ".viewer-stage video{height:100%}",
    ".viewer-foot{display:flex;justify-content:center;min-height:40px;padding:12px}",
    ".viewer button{all:unset;box-sizing:border-box;flex:none;display:grid;place-items:center;width:34px;height:34px;border-radius:50%;color:#fff;cursor:pointer}",
    ".viewer button:hover{background:rgba(255,255,255,.16)}",
    ".viewer button:focus-visible{outline:2px solid #fff;outline-offset:2px}",
    ".viewer svg{width:20px;height:20px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}",
    ".viewer .viewer-nav{grid-area:2/1;align-self:center;z-index:1;width:44px;height:44px;margin:0 14px;background:rgba(40,40,40,.7)}",
    ".viewer .viewer-nav:hover{background:rgba(80,80,80,.85)}",
    ".viewer-note{grid-area:2/1;place-self:end center;z-index:1;margin:0 16px 12px;padding:6px 14px;border-radius:999px;background:rgba(0,0,0,.72);color:#fff;pointer-events:none}",
  ].join("");

  /* Where a move leads: the tile's index, or -1 if there is none. groups: the post each tile
     belongs to, in order; move: "next" and "previous" for one photo or video on or back,
     "nextGroup" and "previousGroup" for the first one of the post after or before. */
  function viewerTarget(groups, at, move) {
    if (move === "next") return at + 1 < groups.length ? at + 1 : -1;
    if (move === "previous") return at - 1;
    if (move === "nextGroup") return groups.findIndex((group, index) => index > at && group !== groups[at]);
    const last = groups.indexOf(groups[at]) - 1;
    return last < 0 ? -1 : groups.indexOf(groups[last]);
  }

  /* The tiles in the order they are seen: row by row, left to right, each post's own together. The
     posts' dense grid moves small cards up into gaps, so the page's own order can differ. */
  function tilesAsSeen(tiles, groupOf) {
    const boxes = new Map();
    for (const tile of tiles) {
      const group = groupOf(tile);
      if (!boxes.has(group)) boxes.set(group, group.getBoundingClientRect());
    }
    const boxOf = tile => boxes.get(groupOf(tile));
    return [...tiles].sort((a, b) =>
      Math.round(boxOf(a).top) - Math.round(boxOf(b).top) || boxOf(a).left - boxOf(b).left);
  }

  const VIEWER_KEYS = { ArrowRight: "next", ArrowLeft: "previous", ArrowDown: "nextGroup", ArrowUp: "previousGroup" };

  /* Shows a tile's photo or video over the tab, large, as in Instagram Downloader. The arrow keys
     and the buttons at the sides lead through every tile (those the filter hides are skipped),
     and the tab scrolls along behind, which also makes it load more posts. */
  function openViewer(tab, firstTile) {
    const doc = tab.document;
    if (doc.querySelector(".viewer")) return;
    const main = doc.querySelector("main");
    for (const playing of main.querySelectorAll("video")) playing.pause();
    /* Closing a dialog gives the focus back to the button that opened it: wanted only when the
       keyboard was used. */
    const expandOf = item => item.querySelector(HOST_TAG)?.shadowRoot?.querySelector("button");
    const opener = expandOf(firstTile);
    const keyboardOpen = opener?.matches(":focus-visible");
    if (!keyboardOpen) opener?.blur();

    const make = (tag, className) => {
      const element = doc.createElement(tag);
      element.className = className;
      return element;
    };
    const makeNav = (className, iconName, label, action) => {
      const button = makeSmallButton(iconName, label, action);
      button.className = className;
      return button;
    };
    const viewer = make("dialog", "viewer");
    viewer.setAttribute("aria-label", "Viewer");
    viewer.tabIndex = -1;
    const head = make("div", "viewer-head");
    const title = make("span", "viewer-title");
    const count = make("span", "viewer-count");
    const text = make("span", "viewer-text");
    const link = make("a", "");
    link.target = "_blank";
    link.rel = "noopener";
    link.textContent = "Open on TikTok ↗";
    head.append(title, count, text, link, makeNav("", "close", "Close (Esc)", () => close()));
    const stage = make("div", "viewer-stage");
    const previous = makeNav("viewer-nav", "previous", "Previous (←), previous post (↑)", () => go("previous"));
    const next = makeNav("viewer-nav", "next", "Next (→), next post (↓)", () => go("next"));
    previous.style.justifySelf = "start";
    next.style.justifySelf = "end";
    const note = make("div", "viewer-note");
    note.setAttribute("role", "status");
    const foot = make("div", "viewer-foot");
    viewer.append(head, stage, previous, next, note, foot);

    let tile = null;
    let video = null;
    let buttons = [];
    /* A move past the last tile while the tab still loads: made once there is a tile. */
    let waiting = null;
    /* The sound chosen on one video holds for the next ones. */
    let sound = { volume: 1, muted: false };

    const groupOf = item => item.closest("article");
    let tiles, groups;
    const indexTiles = () => {
      tiles = tilesAsSeen([...main.querySelectorAll(".tile")].filter(item => item.getClientRects().length), groupOf);
      groups = tiles.map(groupOf);
    };
    indexTiles();
    /* Another width lays the posts out anew; the gallery's own listener, added earlier, runs first. */
    const onResize = () => {
      indexTiles();
      updateNav();
    };
    tab.addEventListener("resize", onResize);
    const targetOf = move => tiles[viewerTarget(groups, tiles.indexOf(tile), move)] || null;
    const say = message => {
      note.textContent = message;
      note.hidden = !message;
    };
    /* The tab's own line says why when TikTok makes it wait. */
    const sayLoading = () => say(main.querySelector(".note").textContent || "Loading more posts…");

    /* The parts that change as the tab goes on loading. */
    const updateNav = () => {
      previous.hidden = !targetOf("previous");
      next.hidden = !targetOf("next") && !("loading" in main.dataset);
    };

    const stopVideo = () => {
      if (!video) return;
      const old = video;
      video = null;
      old.pause();
      old.removeAttribute("src");
      old.load();
    };

    /* Loads the first of the addresses that works. */
    const load = (element, urls, onFail) => {
      let tried = 0;
      element.addEventListener("error", () => {
        if (!element.isConnected || !element.hasAttribute("src")) return;
        if (++tried < urls.length) {
          element.src = urls[tried];
          if (element === video) element.play().catch(() => {});
        } else onFail();
      });
      if (urls[0]) element.src = urls[0];
      else onFail();
    };

    const show = item => {
      stopVideo();
      waiting = null;
      tile = item;
      const { view } = tile;
      say("");
      stage.style.cssText = "";
      stage.scrollTo(0, 0);
      if (view.isVideo) {
        const player = doc.createElement("video");
        video = player;
        player.controls = true;
        player.playsInline = true;
        if (view.cover) player.poster = view.cover;
        player.volume = sound.volume;
        player.muted = sound.muted;
        player.addEventListener("volumechange", () => { sound = { volume: player.volume, muted: player.muted }; });
        stage.replaceChildren(player);
        load(player, view.urls, () => say("This video can't be played here, but it can still be downloaded."));
        player.play().catch(() => {});
      } else {
        const image = doc.createElement("img");
        image.alt = view.item.desc || "Photo";
        const photo = photoCanvas(image);
        photo.style.cssText = "cursor:zoom-in";
        makeZoomable(photo, stage, stage, "cursor:zoom-in");
        stage.replaceChildren(photo);
        load(image, view.urls, () => say("This photo couldn't be loaded."));
      }

      const hadFocus = foot.contains(doc.activeElement);
      buttons = view.buttons();
      foot.replaceChildren(tabButtons(doc, "", buttons));

      const group = groupOf(tile);
      const siblings = [...group.querySelectorAll(".tile")];
      title.textContent = group.querySelector(".date").textContent;
      title.title = group.querySelector(".date").title;
      count.textContent = siblings.indexOf(tile) + 1 + " / " + siblings.length;
      count.hidden = siblings.length < 2;
      text.textContent = text.title = view.item.desc || "";
      link.href = group.querySelector(".post-head a").href;
      updateNav();
      if (hadFocus || doc.activeElement?.hidden) viewer.focus();
      tile.scrollIntoView({ block: "center" });
      for (const move of ["next", "previous"]) {
        const near = targetOf(move)?.view;
        const picture = near && (near.isVideo ? near.cover : near.urls[0]);
        if (picture) new tab.Image().src = picture;
      }
    };

    const go = move => {
      const target = targetOf(move);
      if (target) show(target);
      else if ("loading" in main.dataset && move.startsWith("next")) {
        waiting = move;
        /* From an earlier photo of the last post, its end may still be off the screen. */
        tiles[tiles.length - 1]?.scrollIntoView({ block: "center" });
        sayLoading();
      }
    };

    const onKeyDown = event => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
      if (key === " ") {
        if (event.composedPath()[0].matches?.("button, a")) return;
        if (video && !event.repeat) {
          if (video.paused) video.play().catch(() => {});
          else video.pause();
        }
      } else if (VIEWER_KEYS[key]) go(VIEWER_KEYS[key]);
      else if (key === "Escape") {
        /* In full screen the browser leaves full screen first. */
        if (doc.fullscreenElement) return;
        close();
      } else if (key === "s") {
        /* Presses the button, so it shows progress as if clicked. */
        if (!event.repeat) buttons[0].click();
      } else if (!["PageUp", "PageDown", "Home", "End"].includes(key)) return;
      /* Neither the tab behind nor the video's own controls act on these keys. */
      event.preventDefault();
      event.stopPropagation();
    };
    catchKeys(tab);
    keyHandlers.set(tab, onKeyDown);

    /* A click on a button leaves the focus where it was, so Space still plays the video. */
    viewer.addEventListener("mousedown", event => {
      if (event.composedPath()[0].closest?.("button")) event.preventDefault();
    });
    stage.addEventListener("click", event => {
      if (event.target === stage) close();
    });

    const observer = new tab.MutationObserver(() => {
      indexTiles();
      if (waiting && targetOf(waiting)) {
        go(waiting);
        return;
      }
      if (waiting && "loading" in main.dataset) sayLoading();
      else if (waiting) {
        waiting = null;
        say("");
      }
      updateNav();
    });
    observer.observe(main, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-loading"] });

    /* All at once: the dialog's own close event can come late, and until then the viewer would
       stay in the page and keep the next one from opening. */
    const close = () => {
      if (!viewer.isConnected) return;
      stopVideo();
      observer.disconnect();
      keyHandlers.set(tab, null);
      tab.removeEventListener("resize", onResize);
      viewer.close();
      viewer.remove();
      tile.scrollIntoView({ block: "nearest" });
      if (keyboardOpen) expandOf(tile)?.focus({ preventScroll: true });
    };
    viewer.addEventListener("cancel", event => {
      event.preventDefault();
      close();
    });
    viewer.addEventListener("close", close);

    doc.body.append(viewer);
    viewer.showModal();
    /* Or the first button would have the focus, and Space would press it. */
    viewer.focus();
    show(firstTile);
  }

  /* Lays the cards out on the grid: as many columns as fit, and each card as wide as its photos,
     up to the whole row; a card with more photos than fit in a row wraps them inside. */
  function layoutPosts(list) {
    const style = list.ownerDocument.defaultView.getComputedStyle(list);
    const gap = parseFloat(style.columnGap) || 0;
    const cell = parseFloat(style.getPropertyValue("--cell")) || 170;
    const columns = Math.max(1, Math.floor((list.clientWidth + gap) / (cell + gap)));
    list.style.setProperty("--columns", columns);
    for (const card of list.children) {
      const span = Math.min(columns, Number(card.dataset.count) || 1);
      if (card.style.getPropertyValue("--span") !== String(span)) {
        card.style.setProperty("--span", span);
        card.style.gridColumn = "span " + span;
      }
    }
  }

  /* All posts: one more item at the end of the row of tabs (Videos, Reposts, Liked …), an icon
     and a label in the look of the tabs that aren't selected (copied from them), turning to
     the selected tab's colour on hover. It opens a tab rather than switching, so no underline.
     Where the row has no room for the label, only the icon shows. */
  const POSTS_TAB_CSS = [
    ":host{all:initial;display:flex;align-items:stretch;margin-left:var(--gap,32px);flex:none}",
    "button{all:unset;box-sizing:border-box;display:flex;align-items:center;gap:var(--icon-gap,4px);cursor:pointer;",
    "color:var(--fg,#73747b);font:var(--font,600 18px/24px sans-serif);white-space:nowrap;transition:color .15s}",
    "button:hover{color:var(--hover,currentColor)}",
    "button:focus-visible{outline:2px solid currentColor;outline-offset:2px;border-radius:4px}",
    "svg{width:1em;height:1em;flex:none;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}",
    ":host([data-compact]) .text{display:none}",
  ].join("");

  function makePostsTabHost(uniqueId) {
    const host = document.createElement(HOST_TAG);
    host.dataset.id = "@" + uniqueId;
    host.dataset.posts = "";
    const root = host.attachShadow({ mode: "open" });
    const style = document.createElement("style");
    style.textContent = POSTS_TAB_CSS;
    const button = makeSmallButton("open", "All posts in a new tab, with every photo of photo posts", () => openAllPosts(uniqueId));
    const text = document.createElement("span");
    text.className = "text";
    text.textContent = "All posts";
    button.append(text);
    root.append(style, button);
    host.refresh = () => {};
    isolateEvents(host);
    return host;
  }

  /* ---------- Buttons ---------- */

  const ICONS = {
    download: ["M12 3.5v11", "m7.5 10.5 4.5 4.5 4.5-4.5", "M4 16.5v2A2.5 2.5 0 0 0 6.5 21h11a2.5 2.5 0 0 0 2.5-2.5v-2"],
    expand: ["M14 4h6v6", "m20 4-7 7", "M10 20H4v-6", "m4 20 7-7"],
    previous: ["m15 4.5-7.5 7.5 7.5 7.5"],
    next: ["m9 4.5 7.5 7.5-7.5 7.5"],
    close: ["m5.5 5.5 13 13", "m18.5 5.5-13 13"],
    /* An arrow out of a box: open in a new tab. */
    open: ["M11 4.5H6.5a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V13", "M14.5 3.5h6v6", "m20.5 3.5-9 9"],
    /* Two photos, one behind the other: every photo of a post. */
    stack: ["M8.5 7.5h10a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-10a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2z", "M3.5 15.5v-10a2 2 0 0 1 2-2h10", "m6.5 17.5 3.8-3.8a1.5 1.5 0 0 1 2.1 0l4 4"],
    /* A picture: the photo that is showing. */
    frame: ["M5 3.5h14A1.5 1.5 0 0 1 20.5 5v14a1.5 1.5 0 0 1-1.5 1.5H5A1.5 1.5 0 0 1 3.5 19V5A1.5 1.5 0 0 1 5 3.5z", "M9 7.5a1.75 1.75 0 1 1 0 3.5 1.75 1.75 0 0 1 0-3.5z", "m20.5 15.5-4.8-4.8a1.5 1.5 0 0 0-2.1 0L4 20.3"],
    busy: ["M12 3a9 9 0 1 0 9 9"],
    done: ["m5 12.5 4.5 4.5L19 7"],
    /* A thick check mark, among the filled icons. */
    doneSolid: { solid: ["M9.5 18.75a1.75 1.75 0 0 1-1.24-.51l-4.5-4.5a1.75 1.75 0 1 1 2.48-2.48l3.26 3.27 8.26-8.27a1.75 1.75 0 1 1 2.48 2.48l-9.5 9.5a1.75 1.75 0 0 1-1.24.51z"] },
    /* Filled versions, for the buttons among TikTok's own filled icons (like, comment,
       favourite, share). An arrow over a tray: */
    downloadSolid: { solid: [
      "M12 2a1.75 1.75 0 0 1 1.75 1.75v7.6l2.51-2.5a1.75 1.75 0 1 1 2.48 2.47l-5.5 5.5a1.75 1.75 0 0 1-2.48 0l-5.5-5.5a1.75 1.75 0 1 1 2.48-2.47l2.51 2.5v-7.6A1.75 1.75 0 0 1 12 2z",
      "M3.75 15a1.75 1.75 0 0 1 1.75 1.75v1.25c0 .28.22.5.5.5h12a.5.5 0 0 0 .5-.5v-1.25a1.75 1.75 0 1 1 3.5 0V18a4 4 0 0 1-4 4H6a4 4 0 0 1-4-4v-1.25A1.75 1.75 0 0 1 3.75 15z",
    ] },
    /* A photo in front of another, with a mountain and a sun cut out of it: */
    stackSolid: { solid: [
      "M5 2.5h10.5a1.5 1.5 0 0 1 0 3h-10v10a1.5 1.5 0 0 1-3 0V5A2.5 2.5 0 0 1 5 2.5z",
      "M9.5 7.5h10A2.5 2.5 0 0 1 22 10v9a2.5 2.5 0 0 1-2.5 2.5h-10A2.5 2.5 0 0 1 7 19v-9a2.5 2.5 0 0 1 2.5-2.5zM12 10a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3zM10 19h9.5l-3.2-4.2-2.1 2.6-1.4-1.6z",
    ] },
  };

  /* The frosted pill that holds small buttons: the extra buttons beside the main one, and the
     bars over thumbnails and the profile picture. */
  /* TikTok's own pink-red (a liked heart), for buttons whose file has been downloaded. */
  const DONE_COLOUR = "#fe2c55";

  const PILL_CSS = [
    ".pill{display:flex;gap:2px;padding:3px;border-radius:999px;color:#fff;",
    "background:rgba(22,22,22,.55);-webkit-backdrop-filter:blur(14px) saturate(1.6);backdrop-filter:blur(14px) saturate(1.6);",
    "box-shadow:0 2px 12px rgba(0,0,0,.22),inset 0 0 0 .5px rgba(255,255,255,.18)}",
    ".pill button{all:unset;box-sizing:border-box;width:34px;height:34px;border-radius:999px;display:grid;place-items:center;",
    "cursor:pointer;color:inherit;background:transparent;transition:background .15s,transform .1s}",
    ".pill button:hover{background:rgba(255,255,255,.16);opacity:1}",
    ".pill button:active{transform:scale(.88)}",
    ".pill button:focus-visible{outline:2px solid currentColor;outline-offset:2px}",
    ".pill svg{width:19px;height:19px;fill:none;stroke:currentColor;stroke-width:1.9;stroke-linecap:round;stroke-linejoin:round}",
    ".pill .percent{font:700 10px/1 -apple-system,sans-serif}",
    ".pill button.downloaded{color:" + DONE_COLOUR + "}",
  ].join("");

  function icon(name) {
    const namespace = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(namespace, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    /* An icon is a list of outline paths, or { solid: [...] } for a filled one. (Not "fill":
       every list already has a fill method.) */
    const shape = ICONS[name];
    const solid = !Array.isArray(shape);
    if (solid) svg.classList.add("solid");
    for (const data of solid ? shape.solid : shape) {
      const path = document.createElementNS(namespace, "path");
      path.setAttribute("d", data);
      if (solid) path.setAttribute("fill-rule", "evenodd");
      svg.append(path);
    }
    return svg;
  }

  /* Looks like TikTok's own buttons in the column: a 48 px circle with a small bold label under
     it. Colours are copied from the Share button, so light and dark themes both match. A photo
     post has a second one under it, for every photo. */
  const ACTION_CSS = [
    ":host{all:initial;display:flex;flex-direction:column;align-items:center;margin-top:var(--gap,0px)}",
    /* Sizes and spaces are copied from the Share button (set by makeActionHost): the space above
       its circle, the circle and icon sizes, and the space between the circle and its label. */
    ".unit{display:flex;flex-direction:column;align-items:center;padding-top:var(--pad,0px)}",
    ".unit[hidden]{display:none}",
    ".unit + .unit{margin-top:var(--unit-gap,0px)}",
    "button{all:unset;box-sizing:border-box;width:var(--size,48px);height:var(--size,48px);border-radius:999px;display:grid;place-items:center;",
    "cursor:pointer;background:var(--circle,rgba(22,24,35,.06));color:var(--fg,currentColor);transition:transform .1s,opacity .15s}",
    "button:hover{opacity:.75}",
    "button:active{transform:scale(.9)}",
    "button:focus-visible{outline:2px solid currentColor;outline-offset:2px}",
    "svg{width:var(--icon,24px);height:var(--icon,24px);fill:none;stroke:currentColor;stroke-width:2.2;stroke-linecap:round;stroke-linejoin:round}",
    "svg.solid{fill:currentColor;stroke:none}",
    "button.downloaded{color:" + DONE_COLOUR + "}",
    "button.busy svg{animation:spin .8s linear infinite}",
    "@keyframes spin{to{transform:rotate(360deg)}}",
    ".percent{font:700 12px/1 var(--font,-apple-system,sans-serif)}",
    ".label{margin-top:var(--label-gap,0px);font:700 12px/16px var(--font,-apple-system,sans-serif);color:var(--label,currentColor);text-align:center;white-space:nowrap}",
    /* In the viewer opened from a grid, the buttons sit in a row: a 32 px circle with its label
       beside it. */
    ":host([data-row]){flex-direction:row;gap:20px;margin:0}",
    ":host([data-row]) .unit{flex-direction:row;gap:6px;padding:0}",
    ":host([data-row]) .label{margin:0}",
    ":host([data-row]) .unit + .unit{margin:0}",
    ":host([data-row]) button{width:32px;height:32px}",
    ":host([data-row]) svg{width:18px;height:18px}",
    /* Moved under the row when it doesn't fit in it. */
    ":host([data-below]){margin-top:12px;align-self:flex-start}",
    /* Under a story, among its round buttons: side by side, no background and no label. */
    ":host([data-story]){flex-direction:row;gap:4px;margin:0}",
    ":host([data-story]) .unit{padding:0}",
    ":host([data-story]) .unit + .unit{margin:0}",
    ":host([data-story]) button{background:transparent}",
    ":host([data-story]) .label{display:none}",
  ].join("");

  /* The circle element and the label of TikTok's Share button, to copy colours from: the first
     element with a background that is round. */
  function shareStyle(share) {
    const circle = [...share.querySelectorAll("*")].find(element => {
      const style = getComputedStyle(element);
      const box = element.getBoundingClientRect();
      const round = style.borderRadius.endsWith("%") || parseFloat(style.borderRadius) >= Math.min(box.width, box.height) / 2 - 1;
      return round && box.width >= 24 && !/^(transparent|rgba\(0, 0, 0, 0\))$/.test(style.backgroundColor);
    });
    const label = share.querySelector("strong");
    const svg = share.querySelector("svg");
    const labelStyle = label && getComputedStyle(label);
    /* The layout: Share's icon box (its circle, or a bare icon in the For You feed) and label,
       measured from the box Share sits in. */
    const box = share.parentElement?.getBoundingClientRect();
    const iconBox = share.firstElementChild?.getBoundingClientRect();
    const labelBox = label?.getBoundingClientRect();
    const svgBox = svg?.getBoundingClientRect();
    const px = value => Math.max(0, Math.round(value)) + "px";
    const measured = box && iconBox && iconBox.width >= 16 && iconBox.height >= 16;
    return {
      circle: circle ? getComputedStyle(circle).backgroundColor : "",
      fg: svg ? getComputedStyle(svg).color : "",
      label: labelStyle ? labelStyle.color : "",
      font: labelStyle ? labelStyle.fontFamily : "",
      size: measured ? px(Math.max(iconBox.width, iconBox.height)) : "",
      icon: svgBox && svgBox.width >= 12 ? px(Math.min(svgBox.width, 28)) : "",
      pad: measured ? px(iconBox.top - box.top) : "",
      labelGap: measured && labelBox ? px(labelBox.top - iconBox.bottom) : "",
    };
  }

  /* The buttons for one post. The first saves the video, or for a photo post the photo that is
     showing; its label shows the quality that will be saved, or which photo ("3/7"), once the
     post's details are known (hovering looks them up if they aren't yet). A photo post with
     more than one photo also gets a second button, under the first, that saves them all. */
  function makeActionHost(id, share, { row = false, story = false, scope = () => null } = {}) {
    const host = document.createElement(HOST_TAG);
    host.dataset.id = id;
    if (row) host.dataset.row = "";
    if (story) host.dataset.story = "";
    const root = host.attachShadow({ mode: "open" });
    const style = document.createElement("style");
    style.textContent = ACTION_CSS;
    const colours = shareStyle(share);
    /* No round background behind Share (the For You feed shows bare icons): none here either. */
    host.style.setProperty("--circle", colours.circle || "transparent");
    if (colours.fg) host.style.setProperty("--fg", colours.fg);
    if (colours.label) host.style.setProperty("--label", colours.label);
    if (colours.font) host.style.setProperty("--font", colours.font);
    if (!row && !story) {
      for (const [name, value] of [["--size", colours.size], ["--icon", colours.icon], ["--pad", colours.pad], ["--label-gap", colours.labelGap]]) {
        if (value) host.style.setProperty(name, value);
      }
    }
    if (story) host.style.setProperty("--fg", getComputedStyle(share).color);
    /* The space TikTok leaves between its own buttons: a margin under each, or the column's gap. */
    const shareGap = !row && !story && share.parentElement?.nextElementSibling ? getComputedStyle(share.parentElement).marginBottom : "";
    if (shareGap && shareGap !== "0px") host.style.setProperty("--gap", shareGap);
    const columnGap = share.parentElement?.parentElement ? getComputedStyle(share.parentElement.parentElement).rowGap : "";
    const unitGap = shareGap && shareGap !== "0px" ? shareGap : /px$/.test(columnGap) && columnGap !== "0px" ? columnGap : "";
    if (unitGap) host.style.setProperty("--unit-gap", unitGap);

    const makeUnit = iconName => {
      const unit = document.createElement("div");
      unit.className = "unit";
      const button = document.createElement("button");
      button.type = "button";
      button.append(icon(iconName));
      const label = document.createElement("span");
      label.className = "label";
      unit.append(button, label);
      return { unit, button, label };
    };
    /* Filled icons, like TikTok's own, except under a story, whose icons are outlines. */
    const mainIcon = story ? "download" : "downloadSolid";
    const allIcon = story ? "stack" : "stackSolid";
    const main = makeUnit(mainIcon);
    main.label.textContent = "Save";
    const all = makeUnit(allIcon);
    all.unit.hidden = true;
    root.append(style, main.unit, all.unit);

    /* Which photo is showing, kept up to date while the post's photos slide by. */
    let watching = 0;
    let added = false;
    const showIndex = item => {
      const count = item.imagePost.images.length;
      const index = shownPhotoIndex(item, scope());
      main.label.textContent = index >= 0 ? index + 1 + "/" + count : "Photo";
      main.button.repaint?.();
    };
    const watch = item => {
      if (watching) return;
      watching = setInterval(() => {
        if (host.isConnected) added = true;
        else if (added) {
          clearInterval(watching);
          return;
        }
        showIndex(item);
      }, 400);
    };

    const describe = item => {
      if (isPhotoPost(item)) {
        const count = item.imagePost.images.length;
        showIndex(item);
        watch(item);
        main.button.title = count > 1 ? "Download the photo that is showing" : "Download the photo";
        all.unit.hidden = count < 2;
        all.label.textContent = "All " + count;
        all.button.title = "Download all " + count + " photos";
        all.button.setAttribute("aria-label", all.button.title);
      } else {
        const best = rankVariants(item)[0];
        main.label.textContent = qualityLabel(best) || "Save";
        main.button.title = "Download video · " + qualityTitle(best);
        all.unit.hidden = true;
      }
      main.button.setAttribute("aria-label", main.button.title);
      main.button.repaint?.();
      all.button.repaint?.();
    };
    host.refresh = () => {
      if (items.has(id)) describe(items.get(id));
    };
    host.refresh();
    host.addEventListener("pointerenter", () => {
      if (!items.has(id)) itemFor(id).then(describe).catch(() => {});
    });

    const after = () => {
      if (items.has(id)) describe(items.get(id));
    };
    /* What the main button saves: the video, or the photo showing. */
    const mainKey = () => {
      const item = items.get(id);
      if (!item) return null;
      if (!isPhotoPost(item)) return "v:" + id;
      const index = shownPhotoIndex(item, scope());
      return index >= 0 ? "p:" + id + ":" + index : null;
    };
    wireButton(main.button, mainIcon, async onProgress => {
      const item = await itemFor(id);
      return isPhotoPost(item) ? downloadShownPhoto(id, scope()) : downloadItem(id, onProgress);
    }, after, mainKey);
    wireButton(all.button, allIcon, onProgress => downloadItem(id, onProgress), after, () => "a:" + id);
    main.button.repaint();
    all.button.repaint();
    isolateEvents(host);
    return host;
  }

  /* Clicking a button runs its action. While a download runs: a spinner, then the percentage
     (when the action reports it), then a check mark; an error is shown. An action that returns
     nothing (opening a tab) runs inside the click, so pop-up blockers allow it. A button with a
     key (doneKey, a function, since a photo post's key changes with the photo showing) turns
     pink once that has been downloaded, and still downloads it again when clicked. An action that
     gives back a key is remembered by that one: it knows what was saved.
     button.repaint() shows the right icon and title for its key. */
  function wireButton(button, iconName, action, after, doneKey) {
    const setIcon = name => button.replaceChildren(icon(name));
    let doneTimer = 0;
    /* A button in a tab of ours reports there: the TikTok page is behind it. */
    const report = message => (button.ownerDocument?.defaultView || window).alert(message);
    if (doneKey) paintable.add(button);
    button.repaint = () => {
      button.painted = true;
      if (button.classList.contains("busy") || button.querySelector(".percent")) return;
      const title = (button.title || "").replace(/ · Downloaded.*$/, "");
      /* Downloaded: the same icon in TikTok's pink, as a liked heart turns red. */
      const done = isDownloaded(doneKey?.());
      setIcon(iconName);
      button.classList.toggle("downloaded", done);
      button.title = done ? title + " · Downloaded, click to download again" : title;
      button.setAttribute("aria-label", button.title);
    };
    button.addEventListener("click", () => {
      if (button.classList.contains("busy") || button.querySelector(".percent")) return;
      const key = doneKey?.();
      const onProgress = fraction => {
        const text = document.createElement("span");
        text.className = "percent";
        text.textContent = Math.round(fraction * 100) + "%";
        button.classList.remove("busy");
        button.replaceChildren(text);
      };
      let result;
      try {
        result = action(onProgress);
      } catch (error) {
        console.error(LOG, error);
        report(error?.message || "Something went wrong.");
        return;
      }
      if (!(result instanceof Promise)) return;
      clearTimeout(doneTimer);
      button.classList.add("busy");
      setIcon("busy");
      result.then(
        saved => {
          /* Remembered, then painted at once, so the check mark already shows in pink. */
          markDownloaded(typeof saved === "string" ? saved : key);
          button.classList.remove("busy");
          button.replaceChildren();
          button.repaint();
          setIcon(Array.isArray(ICONS[iconName]) ? "done" : "doneSolid");
          after?.();
          doneTimer = setTimeout(() => {
            button.replaceChildren();
            button.repaint();
          }, 1500);
        },
        error => {
          button.classList.remove("busy");
          button.replaceChildren();
          button.repaint();
          console.error(LOG, error);
          report(error?.message || "Download failed.");
        });
    });
  }

  /* The main button downloads the video, or every photo of a photo post. */
  function wireDownload(button, id, describe) {
    wireButton(button, "download", onProgress => downloadItem(id, onProgress), () => {
      if (items.has(id)) describe(items.get(id));
    }, () => (isPhotoPost(items.get(id)) ? "a:" : "v:") + id);
    button.repaint();
  }

  function makeSmallButton(iconName, label, action, doneKey, after = null) {
    const button = document.createElement("button");
    button.type = "button";
    button.title = label;
    button.setAttribute("aria-label", label);
    button.append(icon(iconName));
    wireButton(button, iconName, action, after, doneKey);
    if (doneKey) button.repaint();
    return button;
  }

  /* Taps on our buttons don't reach TikTok, which would pause the video, open it or follow a
     tile's link. Of the keys only those that press a button stop here: a clicked button keeps the
     focus, and Esc or the arrow keys must still reach TikTok. */
  function isolateEvents(host) {
    for (const type of ["pointerdown", "pointerup", "mousedown", "mouseup", "touchstart", "touchend", "click", "dblclick", "contextmenu", "keydown"]) {
      host.addEventListener(type, event => {
        if (type === "keydown" && event.key !== "Enter" && event.key !== " ") return;
        event.stopPropagation();
        if (type === "click" || type === "dblclick") event.preventDefault();
      });
    }
  }

  /* A small frosted bar over a thumbnail (profile, search, explore, the videos beside a video):
     it shows while the pointer is over the thumbnail, or a button has keyboard focus. */
  const TILE_CSS = PILL_CSS + [
    ":host{all:initial;position:absolute;inset:0;pointer-events:none;z-index:2}",
    ".bar{position:absolute;left:8px;top:8px;opacity:0;pointer-events:none;transition:opacity .15s}",
    /* A button keeps focus after a click, so only keyboard focus keeps a bar showing. */
    ":host([data-hover]) .bar,.bar:has(:focus-visible){opacity:1;pointer-events:auto}",
    /* Over the profile picture, as in Instagram Downloader: open at the bottom left, download at
       the bottom right. */
    ".bar.avatar-left{left:0;top:auto;bottom:0}",
    ".bar.avatar-right{left:auto;right:0;top:auto;bottom:0}",
    "button.busy svg{animation:spin .8s linear infinite}",
    "@keyframes spin{to{transform:rotate(360deg)}}",
  ].join("");

  /* The bar for one thumbnail. Its details aren't looked up on hover (a grid has dozens of them),
     only when the button is clicked; the title shows the quality when they are already known. */
  function makeTileHost(id) {
    const host = document.createElement(HOST_TAG);
    host.dataset.id = id;
    host.dataset.tile = "";
    const root = host.attachShadow({ mode: "open" });
    const style = document.createElement("style");
    style.textContent = TILE_CSS;
    const bar = document.createElement("div");
    bar.className = "pill bar";
    const button = document.createElement("button");
    button.type = "button";
    button.append(icon("download"));
    bar.append(button);
    root.append(style, bar);
    const describe = item => {
      const best = isPhotoPost(item) ? null : rankVariants(item)[0];
      button.title = isPhotoPost(item)
        ? "Download " + item.imagePost.images.length + " photos at full size"
        : "Download video · " + qualityTitle(best);
      button.setAttribute("aria-label", button.title);
      button.repaint?.();
    };
    button.title = "Download";
    button.setAttribute("aria-label", "Download");
    host.refresh = () => {
      if (items.has(id)) describe(items.get(id));
    };
    host.refresh();
    wireDownload(button, id, describe);
    isolateEvents(host);
    return host;
  }

  /* The bar over a profile's picture, with one button that saves it at its largest. */
  function makeAvatarHost(uniqueId, avatar) {
    const host = document.createElement(HOST_TAG);
    host.dataset.id = "@" + uniqueId;
    host.dataset.tile = "";
    host.dataset.avatar = "";
    const root = host.attachShadow({ mode: "open" });
    const style = document.createElement("style");
    style.textContent = TILE_CSS;
    const open = document.createElement("div");
    open.className = "pill bar avatar-left";
    open.append(makeSmallButton("open", "Open profile picture in a new tab", () => openProfilePicture(uniqueId, avatar)));
    const save = document.createElement("div");
    save.className = "pill bar avatar-right";
    save.append(makeSmallButton("download", "Download profile picture", () => downloadProfilePicture(uniqueId, avatar), () => "u:" + uniqueId));
    root.append(style, open, save);
    host.refresh = () => {};
    isolateEvents(host);
    return host;
  }


  /* A thumbnail's link, and the box its bar goes in: the link itself or the nearest ancestor of
     the same size that is positioned (so the bar can sit over it). */
  const TILE_LINK = 'a[href*="/video/"], a[href*="/photo/"]';
  const tileBoxes = new WeakMap();
  function tileBoxOf(link) {
    const known = tileBoxes.get(link);
    if (known?.contains(link)) return known;
    const size = link.getBoundingClientRect();
    if (size.width < 80 || size.height < 80) return null;
    if (!link.querySelector("img, picture, canvas, video")) return null;
    let box = link;
    for (let depth = 0; depth < 4 && box; depth++, box = box.parentElement) {
      const rect = box.getBoundingClientRect();
      if (Math.abs(rect.width - size.width) > 2 || Math.abs(rect.height - size.height) > 2) break;
      if (getComputedStyle(box).position !== "static") {
        tileBoxes.set(link, box);
        return box;
      }
    }
    return null;
  }

  /* Shows the bar of a thumbnail's box while the pointer is over it. Set up once per box, since
     TikTok reuses boxes for other videos. */
  const hoverBoxes = new WeakSet();
  function trackHover(box) {
    if (hoverBoxes.has(box)) return;
    hoverBoxes.add(box);
    const set = on => box.querySelector(":scope > " + HOST_TAG + "[data-tile]")?.toggleAttribute("data-hover", on);
    box.addEventListener("pointerenter", () => set(true));
    box.addEventListener("pointerleave", () => set(false));
  }

  /* The id of the video in one feed entry: from its "more" menu button (photo posts have no
     player), its player (xgwrapper-0-<id>), a link to it, or,
     for the first entry of a video's own page, the page address. */
  function idOfEntry(entry) {
    const menu = entry.querySelector("[data-more-menu-item-id]")?.dataset.moreMenuItemId;
    if (/^\d{8,}$/.test(menu || "")) return menu;
    const player = entry.querySelector('[id^="xgwrapper-"]');
    const fromPlayer = player?.id.match(/(\d{8,})$/)?.[1];
    if (fromPlayer) return fromPlayer;
    const link = entry.querySelector('a[href*="/video/"], a[href*="/photo/"]');
    const fromLink = link?.getAttribute("href").match(/\/(?:video|photo)\/(\d+)/)?.[1];
    if (fromLink) return fromLink;
    if (/-0$/.test(entry.id)) return location.pathname.match(/\/(?:video|photo)\/(\d+)/)?.[1] || null;
    return null;
  }

  const ENTRY = '[data-e2e="recommend-list-item-container"], article';

  /* The feed entry in the middle of the screen, which is the one playing. Since late 2026 the
     For You feed shows a single row of buttons beside the feed, outside every entry, and that
     row belongs to this entry. */
  function entryOnScreen() {
    const middle = innerHeight / 2;
    for (const entry of document.querySelectorAll(ENTRY)) {
      const box = entry.getBoundingClientRect();
      if (box.top <= middle && box.bottom > middle) return entry;
    }
    return null;
  }

  /* Adds a button under Share in every feed entry (For You, Following, a video's page and the
     videos after it), and keeps it there as TikTok reuses entries for other videos, or as the
     feed scrolls when the buttons sit beside it. */
  function startButtons() {
    const hosts = new Set();

    const scan = () => {
      for (const share of document.querySelectorAll('[data-e2e="share-icon"]')) {
        /* Inside an entry the id comes from the entry. The row beside the For You feed belongs
           to the entry on screen; its own "more" menu names that post, which also works for
           photo posts (they have no player to read the id from). The full-window viewer some
           visitors get from a grid (December 2026) has no entries and no such menu: there the
           address names the post. */
        const inside = share.closest(ENTRY);
        const chrome = inside ? null : share.closest('[data-e2e="anchoring-chrome-host"]');
        const fromMenu = chrome?.querySelector("[data-more-menu-item-id]")?.dataset.moreMenuItemId;
        const fromAddress = inside ? null : location.pathname.match(/\/(?:video|photo)\/(\d{8,})/)?.[1];
        const entry = inside || entryOnScreen();
        const column = share.parentElement?.parentElement;
        if (!column || !entry && !fromMenu && !fromAddress) continue;
        const id = /^\d{8,}$/.test(fromMenu || "") ? fromMenu : fromAddress || idOfEntry(entry);
        const existing = column.querySelector(":scope > " + HOST_TAG);
        if (existing && existing.dataset.id === id) continue;
        existing?.remove();
        if (!id) continue;
        const host = makeActionHost(id, share, { scope: () => share.closest(ENTRY) || entryOnScreen() });
        share.parentElement.after(host);
        hosts.add(host);
      }
      /* The viewer opened from a grid (profile, search, explore): its buttons are in a row, and
         the address shows which video it is. */
      const favorite = document.querySelector('[data-e2e="browse-favorite-icon"]')?.closest("button");
      const row = favorite?.parentElement;
      /* The row is the left half of a line whose right half holds the share icons. */
      const line = row?.parentElement?.parentElement;
      if (line?.parentElement) {
        /* The address names the post, except in the viewer opened from a video shared in
           messages (the address stays as it was): there the link under the description (Copy
           link) names it, or for a video its player (xgwrapper-<n>-<id>). */
        const id = location.pathname.match(/\/(?:video|photo)\/(\d{8,})/)?.[1] ||
          document.querySelector('[data-e2e="browse-video-link"]')?.textContent.match(/\/(?:video|photo)\/(\d{8,})/)?.[1] ||
          document.querySelector('[data-e2e="browse-video"] [id^="xgwrapper-"]')?.id.match(/-(\d{8,})$/)?.[1] || null;
        const existing = row.parentElement.querySelector(":scope > " + HOST_TAG) ||
          line.parentElement.querySelector(":scope > " + HOST_TAG + "[data-below]");
        let host = existing && existing.dataset.id === id ? existing : null;
        if (!host) {
          existing?.remove();
          if (id) {
            host = makeActionHost(id, favorite, { row: true });
            row.after(host);
            hosts.add(host);
          }
        }
        /* Squeezed against the share icons (the halves shrink rather than overlap), it goes on a
           line of its own under the row instead, labels and all. Checked again on every scan,
           since the labels only appear once the post's details are known. */
        const group = line.querySelector('[data-e2e="browse-share-group"]');
        if (host && !("below" in host.dataset) && group &&
          host.getBoundingClientRect().right > group.getBoundingClientRect().left - 16) {
          host.dataset.below = "";
          line.after(host);
        }
      }
      /* A story (opened from a profile picture): its round buttons under it, like and share,
         each in a box of its own; the address names the story that is showing. */
      const storyShare = document.querySelector('[class*="StoriesSocialBarContainer"] [data-e2e="share-btn"]');
      const storyBox = storyShare?.parentElement;
      if (storyBox?.parentElement) {
        const id = location.pathname.match(/\/(?:video|photo)\/(\d{8,})/)?.[1] || null;
        const existing = storyBox.parentElement.querySelector(":scope > " + HOST_TAG);
        if (!(existing && existing.dataset.id === id)) {
          existing?.remove();
          if (id) {
            const host = makeActionHost(id, storyShare, { story: true });
            storyBox.after(host);
            hosts.add(host);
          }
        }
      }
      /* The profile picture on a profile page. */
      const avatar = document.querySelector('[data-e2e="user-avatar"]');
      const uniqueId = decodeURIComponent(location.pathname.match(/^\/@([^/?#]+)\/?$/)?.[1] || "");
      if (avatar && uniqueId && getComputedStyle(avatar).position !== "static") {
        const existing = avatar.querySelector(":scope > " + HOST_TAG + "[data-avatar]");
        if (existing?.dataset.id !== "@" + uniqueId) {
          existing?.remove();
          avatar.append(makeAvatarHost(uniqueId, avatar));
          trackHover(avatar);
        }
      }
      /* All posts in a new tab: an item at the end of the row of tabs. */
      const videosTab = uniqueId ? document.querySelector('[data-e2e="videos-tab"]') : null;
      const strip = videosTab?.parentElement;
      if (strip) {
        let item = strip.querySelector(":scope > " + HOST_TAG + "[data-posts]");
        if (item?.dataset.id !== "@" + uniqueId) {
          item?.remove();
          item = makePostsTabHost(uniqueId);
          strip.append(item);
          hosts.add(item);
        }
        const tabs = [...strip.querySelectorAll(':scope > [role="tab"]')].filter(tab => tab.getBoundingClientRect().width);
        const plain = tabs.find(tab => tab.getAttribute("aria-selected") !== "true");
        const selected = tabs.find(tab => tab.getAttribute("aria-selected") === "true");
        const set = (name, value) => {
          if (value && item.style.getPropertyValue(name) !== value) item.style.setProperty(name, value);
        };
        if (plain) {
          const look = getComputedStyle(plain);
          set("--fg", look.color);
          set("--font", look.font);
          set("--icon-gap", look.columnGap !== "normal" ? look.columnGap : "");
        }
        if (selected) set("--hover", getComputedStyle(selected).color);
        /* The space between two tabs side by side. */
        if (tabs.length > 1) {
          const space = tabs[1].getBoundingClientRect().left - tabs[0].getBoundingClientRect().right;
          if (space > 0) set("--gap", Math.round(space) + "px");
        }
        /* Too little room (the row overflows, or runs into the sorting buttons beside it): icon only. */
        const next = strip.nextElementSibling?.getBoundingClientRect();
        const box = item.getBoundingClientRect();
        const room = strip.parentElement?.getBoundingClientRect().right ?? innerWidth;
        const cramped = box.right > room + 1 || !!(next && next.width && box.right > next.left - 8);
        if (!cramped && "compact" in item.dataset) {
          /* Tried with the label again only if it would fit. */
          item.removeAttribute("data-compact");
          const wide = item.getBoundingClientRect();
          if (wide.right > room + 1 || next && next.width && wide.right > next.left - 8) item.dataset.compact = "";
        } else if (cramped) {
          item.dataset.compact = "";
        }
      }
      /* Thumbnails outside the feed: profile, search, explore, the videos beside a video. */
      for (const link of document.querySelectorAll(TILE_LINK)) {
        if (link.closest(ENTRY + ", " + HOST_TAG)) continue;
        const id = link.getAttribute("href").match(/\/(?:video|photo)\/(\d{8,})/)?.[1];
        const box = id && tileBoxOf(link);
        if (!box) continue;
        const existing = box.querySelector(":scope > " + HOST_TAG + "[data-tile]");
        if (existing && existing.dataset.id === id) continue;
        existing?.remove();
        const host = makeTileHost(id);
        box.append(host);
        trackHover(box);
        if (box.matches(":hover")) host.toggleAttribute("data-hover", true);
        hosts.add(host);
      }
      for (const host of hosts) {
        if (!host.isConnected) hosts.delete(host);
        else host.refresh();
      }
      dropGone();
    };

    /* On the next frame; a busy or hidden page can keep that waiting, so after 100 ms at most. */
    let queued = 0;
    const queueScan = () => {
      if (queued) return;
      const run = () => {
        if (!queued) return;
        clearTimeout(queued);
        queued = 0;
        try {
          scan();
        } catch (error) {
          console.error(LOG, error);
        }
      };
      requestAnimationFrame(run);
      queued = setTimeout(run, 100);
    };
    const observer = new MutationObserver(queueScan);
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["id", "href", "data-more-menu-item-id"] });
    /* Scrolling the feed changes which entry the buttons beside it belong to. */
    document.addEventListener("scroll", queueScan, { capture: true, passive: true });
    /* Leaving the page (opening a picture in a new tab, switching windows) hides the bars over
       thumbnails: the pointer may be elsewhere when the user comes back. */
    const onLeave = () => {
      for (const host of document.querySelectorAll(HOST_TAG + "[data-hover]")) host.removeAttribute("data-hover");
    };
    addEventListener("blur", onLeave);
    queueScan();

    return {
      stop() {
        observer.disconnect();
        document.removeEventListener("scroll", queueScan, { capture: true });
        removeEventListener("blur", onLeave);
        for (const host of document.querySelectorAll(HOST_TAG)) host.remove();
      },
    };
  }

  function toast(message, doc = document) {
    const note = doc.createElement("div");
    note.textContent = message;
    note.style.cssText = "position:fixed;left:50%;bottom:32px;transform:translateX(-50%);z-index:2147483647;padding:10px 16px;" +
      "border-radius:999px;background:rgba(22,22,22,.85);color:#fff;font:14px -apple-system,sans-serif;pointer-events:none";
    doc.documentElement.append(note);
    setTimeout(() => note.remove(), 2500);
  }

  /* ---------- The list of downloads ---------- */

  /* A panel over the page (opened from Tampermonkey's menu) listing what was downloaded, newest
     first: a small picture, whose it is, what was saved, the caption, when, a link to it and a
     button that forgets it (its button is no longer coloured). A search box filters the list.
     Downloads from before details were kept show what their key tells: what kind, and a link
     when one can be made. Several downloads of one post (its photos) share one line. */
  const PANEL_CSS = [
    ":host{all:initial;position:fixed;inset:0;z-index:2147483647;display:grid;place-items:center;background:rgba(0,0,0,.6);",
    "font:14px -apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#e8e8e8}",
    ".panel{width:min(880px,calc(100vw - 32px));height:min(82vh,920px);display:flex;flex-direction:column;background:#161616;",
    "border-radius:16px;box-shadow:0 24px 70px rgba(0,0,0,.55),inset 0 0 0 1px rgba(255,255,255,.06);overflow:hidden}",
    "header{display:flex;align-items:center;gap:12px;padding:16px 18px;border-bottom:1px solid #262626}",
    "h2{margin:0;font-size:17px;font-weight:600;color:#fff;white-space:nowrap}",
    ".count{color:#888;font-size:13px;white-space:nowrap}",
    "input{flex:1;min-width:0;box-sizing:border-box;background:#222;border:1px solid #2e2e2e;border-radius:999px;padding:8px 14px;",
    "color:#eee;font:inherit;outline:none}",
    "input:focus{border-color:#555}",
    "button{all:unset;box-sizing:border-box;cursor:pointer;display:grid;place-items:center;border-radius:50%;flex:none}",
    "button:focus-visible{outline:2px solid currentColor;outline-offset:1px}",
    ".close{width:32px;height:32px;color:#aaa}",
    ".close:hover{background:#262626;color:#fff}",
    "svg{width:18px;height:18px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}",
    ".list{flex:1;overflow:auto;padding:4px 8px 14px}",
    ".section{padding:16px 10px 6px;color:#888;font-size:12px;font-weight:600;letter-spacing:.03em}",
    ".row{display:flex;align-items:center;gap:12px;padding:8px 10px;border-radius:10px}",
    ".row:hover{background:#1f1f1f}",
    ".thumb{width:48px;height:64px;flex:none;border-radius:8px;background:#262626 center/cover no-repeat;display:grid;place-items:center;color:#555}",
    ".thumb.round{height:48px;border-radius:50%}",
    ".main{flex:1;min-width:0}",
    ".top{display:flex;align-items:center;gap:8px;min-width:0}",
    ".owner{font-weight:600;color:#fff;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}",
    ".kind{flex:none;padding:1px 8px;border-radius:999px;font-size:12px;font-weight:600;color:var(--accent);background:var(--accent-bg)}",
    ".text{color:#999;font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;margin-top:3px}",
    ".when{flex:none;color:#777;font-size:12px;text-align:right;white-space:nowrap}",
    "a{flex:none;color:#8ab4f8;text-decoration:none;font-size:13px;white-space:nowrap}",
    "a:hover{text-decoration:underline}",
    ".remove{width:30px;height:30px;color:#666}",
    ".remove:hover{background:#2a2a2a;color:#ff6b6b}",
    ".remove svg{width:16px;height:16px}",
    ".more{margin:12px auto 0;padding:8px 16px;border-radius:999px;background:#222;color:#ddd;display:block;width:max-content}",
    ".more:hover{background:#2a2a2a}",
    ".empty{padding:48px 16px;text-align:center;color:#777}",
  ].join("");

  const PANEL_ICONS = {
    close: ["M6 6l12 12", "M18 6 6 18"],
    remove: ["M4.5 7h15", "M9.5 7V5a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v2", "M6.5 7l1 12a1.5 1.5 0 0 0 1.5 1.5h6a1.5 1.5 0 0 0 1.5-1.5l1-12"],
    picture: ["M5 4h14a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z", "m20 15-5-5L5 20"],
  };
  function panelIcon(name) {
    const namespace = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(namespace, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    for (const data of PANEL_ICONS[name]) {
      const path = document.createElementNS(namespace, "path");
      path.setAttribute("d", data);
      svg.append(path);
    }
    return svg;
  }

  const PAGE_SIZE = 150;

  /* site: { title, accent, accentBg, groupOf(key, details), describeKey(key) → { kind, link, round, id },
     kindOf(kinds) }. */
  function openDownloads(site) {
    if (document.querySelector(HOST_TAG + "[data-panel]")) return;
    const records = [...downloaded.keys()].filter(isDownloaded).map(key => ({
      key,
      info: gm ? GM_getValue("i:" + key, null) : null,
    }));
    /* One line per post: the newest download of it leads, the others add what they saved. */
    const groups = new Map();
    for (const record of records) {
      const id = site.groupOf(record.key, record.info);
      const group = groups.get(id) || { keys: [], records: [] };
      group.keys.push(record.key);
      group.records.push(record);
      groups.set(id, group);
    }
    const lines = [...groups.values()].map(group => {
      group.records.sort((a, b) => (b.info?.at || 0) - (a.info?.at || 0));
      const lead = group.records.find(record => record.info) || group.records[0];
      const fallback = site.describeKey(lead.key);
      const info = lead.info || {};
      const kinds = [...new Set(group.records.map(record => record.info?.kind || site.describeKey(record.key).kind))];
      const owner = info.owner ? (info.name && info.name.toLowerCase() !== info.owner.toLowerCase() ? info.owner + " (" + info.name + ")" : info.owner) : "";
      return {
        keys: group.keys,
        at: info.at || 0,
        owner,
        text: info.text || "",
        kind: site.kindOf ? site.kindOf(kinds) : kinds.join(", "),
        link: info.link || fallback.link || "",
        thumb: group.records.map(record => record.info?.thumb).find(Boolean) || "",
        round: fallback.round,
        id: fallback.id || "",
      };
    }).sort((a, b) => b.at - a.at);

    const host = document.createElement(HOST_TAG);
    host.dataset.panel = "";
    /* What had the focus gets it back when the panel closes. */
    const opener = document.activeElement;
    host.style.setProperty("--accent", site.accent);
    host.style.setProperty("--accent-bg", site.accentBg);
    const root = host.attachShadow({ mode: "open" });
    const style = document.createElement("style");
    style.textContent = PANEL_CSS;
    const panel = document.createElement("div");
    panel.className = "panel";
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-modal", "true");
    panel.setAttribute("aria-label", site.title);
    const header = document.createElement("header");
    const title = document.createElement("h2");
    title.textContent = site.title;
    const count = document.createElement("span");
    count.className = "count";
    const search = document.createElement("input");
    search.type = "search";
    search.placeholder = "Search by account, caption or kind";
    search.setAttribute("aria-label", search.placeholder);
    const close = document.createElement("button");
    close.className = "close";
    close.title = "Close (Esc)";
    close.setAttribute("aria-label", "Close");
    close.append(panelIcon("close"));
    header.append(title, count, search, close);
    const list = document.createElement("div");
    list.className = "list";
    panel.append(header, list);
    root.append(style, panel);

    let shown = PAGE_SIZE;
    const matching = () => {
      const words = search.value.toLowerCase().split(/\s+/).filter(Boolean);
      return lines.filter(line => {
        const text = (line.owner + " " + line.text + " " + line.kind + " " + line.id).toLowerCase();
        return words.every(word => text.includes(word));
      });
    };
    const render = () => {
      const found = matching();
      count.textContent = found.length === lines.length ? lines.length + "" : found.length + " of " + lines.length;
      list.textContent = "";
      if (!found.length) {
        const empty = document.createElement("div");
        empty.className = "empty";
        empty.textContent = lines.length ? "Nothing matches the search." : "Nothing has been downloaded yet.";
        list.append(empty);
        return;
      }
      let section = null;
      for (const line of found.slice(0, shown)) {
        const name = line.at ? new Date(line.at).toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" })
          : "Earlier (no details were kept)";
        if (name !== section) {
          section = name;
          const heading = document.createElement("div");
          heading.className = "section";
          heading.textContent = name;
          list.append(heading);
        }
        list.append(renderLine(line));
      }
      if (found.length > shown) {
        const more = document.createElement("button");
        more.className = "more";
        more.textContent = "Show " + Math.min(PAGE_SIZE, found.length - shown) + " more";
        more.addEventListener("click", () => {
          shown += PAGE_SIZE;
          render();
        });
        list.append(more);
      }
    };
    const renderLine = line => {
      const row = document.createElement("div");
      row.className = "row";
      const thumb = document.createElement("div");
      thumb.className = "thumb" + (line.round ? " round" : "");
      if (line.thumb) thumb.style.backgroundImage = "url(\"" + line.thumb + "\")";
      else thumb.append(panelIcon("picture"));
      const main = document.createElement("div");
      main.className = "main";
      const top = document.createElement("div");
      top.className = "top";
      const owner = document.createElement("span");
      owner.className = "owner";
      owner.textContent = line.owner || line.id;
      const kind = document.createElement("span");
      kind.className = "kind";
      kind.textContent = line.kind;
      top.append(owner, kind);
      main.append(top);
      if (line.text) {
        const text = document.createElement("div");
        text.className = "text";
        text.textContent = line.text;
        text.title = line.text;
        main.append(text);
      }
      const when = document.createElement("span");
      when.className = "when";
      if (line.at) {
        when.textContent = new Date(line.at).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
        when.title = new Date(line.at).toLocaleString();
      }
      row.append(thumb, main, when);
      if (line.link) {
        const link = document.createElement("a");
        link.href = line.link;
        link.target = "_blank";
        link.rel = "noopener";
        link.textContent = "Open ↗";
        row.append(link);
      }
      const remove = document.createElement("button");
      remove.className = "remove";
      remove.title = "Forget this download (its button is no longer coloured; the file stays)";
      remove.setAttribute("aria-label", remove.title);
      remove.append(panelIcon("remove"));
      remove.addEventListener("click", () => {
        for (const key of line.keys) forgetDownload(key);
        lines.splice(lines.indexOf(line), 1);
        const index = [...list.querySelectorAll(".remove")].indexOf(remove);
        row.remove();
        const found = matching().length;
        count.textContent = found === lines.length ? lines.length + "" : found + " of " + lines.length;
        const left = list.querySelectorAll(".remove");
        (left[Math.min(index, left.length - 1)] || search).focus({ preventScroll: true });
      });
      row.append(remove);
      return row;
    };

    const shut = () => {
      host.remove();
      document.removeEventListener("keydown", onKey, true);
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
    const onKey = event => {
      /* Tab stays within the panel. */
      if (event.key === "Tab") {
        const stops = [...root.querySelectorAll("input, button, a[href]")];
        const first = stops[0];
        const last = stops[stops.length - 1];
        if (!root.activeElement || root.activeElement === (event.shiftKey ? first : last)) {
          event.preventDefault();
          (event.shiftKey ? last : first).focus();
        }
      }
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        shut();
      }
    };
    document.addEventListener("keydown", onKey, true);
    close.addEventListener("click", shut);
    host.addEventListener("click", event => {
      if (event.composedPath()[0] === host) shut();
    });
    /* Keys typed in the search box don't reach the site (which would pause a video or scroll). */
    for (const type of ["keydown", "keyup", "keypress"]) host.addEventListener(type, event => event.stopPropagation());
    search.addEventListener("input", () => {
      shown = PAGE_SIZE;
      render();
    });
    render();
    document.documentElement.append(host);
    search.focus();
  }

  /* How TikTok's downloads are listed: a post's video or photos share a line. */
  const DOWNLOADS_SITE = {
    title: "TikTok downloads",
    accent: DONE_COLOUR,
    accentBg: "rgba(254,44,85,.16)",
    groupOf: key => {
      const [type, id] = key.split(":");
      return type === "u" ? key : "post:" + id;
    },
    describeKey: key => {
      const [type, id, number] = key.split(":");
      if (type === "u") return { kind: "Profile picture", link: "https://www.tiktok.com/@" + id, round: true, id: "@" + id };
      return { kind: type === "v" ? "Video" : type === "a" ? "All photos" : "Photo " + (Number(number) + 1),
        link: "https://www.tiktok.com/@i/video/" + id, id };
    },
    /* "All 7 photos" covers its single photos; many single photos are counted. */
    kindOf: kinds => {
      const all = kinds.find(kind => kind.startsWith("All "));
      const photos = kinds.filter(kind => /Photo/.test(kind));
      const others = kinds.filter(kind => kind !== all && !photos.includes(kind));
      return [...(all ? [all] : photos.length > 3 ? [photos.length + " photos"] : photos), ...others].join(", ");
    },
  };

  /* ---------- Start ---------- */

  /* The listener starts at once (as a userscript, before TikTok's own code); the buttons once
     the page has a body. Each bookmarklet click turns the buttons on or off. */
  function start() {
    if (!/(^|\.)tiktok\.com$/.test(location.hostname)) {
      alert("TikTok Downloader only works on tiktok.com.");
      return;
    }
    startListening();
    console.info(LOG, "version " + VERSION);
    if (page.__tiktokDownloader) {
      page.__tiktokDownloader.stop();
      page.__tiktokDownloader = null;
      toast("TikTok Downloader is off.");
      return;
    }
    if (typeof GM_registerMenuCommand === "function") GM_registerMenuCommand("Downloads", () => openDownloads(DOWNLOADS_SITE));
    const begin = () => {
      collectPageData();
      page.__tiktokDownloader = startButtons();
      if (!AUTO_START) toast("TikTok Downloader is on. Click the bookmarklet again to turn it off.");
    };
    if (document.body) begin();
    else document.addEventListener("DOMContentLoaded", begin, { once: true });
  }

  try {
    start();
  } catch (error) {
    console.error(LOG, error);
    alert("Something went wrong: " + error.message);
  }
})();
