/* PWall webOS — search → shuffle HLS from Pornhub, D-pad / keys */
(function () {
  "use strict";

  var UA =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

  var searchPanel = document.getElementById("search");
  var playerPanel = document.getElementById("player");
  var qInput = document.getElementById("q");
  var goBtn = document.getElementById("go");
  var statusEl = document.getElementById("status");
  var video = document.getElementById("vid");
  var overlay = document.getElementById("overlay");

  var queue = [];
  var history = [];
  var current = null;
  var qualityIndex = 0;
  var hls = null;
  var playing = false;
  var overlayTimer = null;

  // ---------- UI ----------
  function showSearch() {
    playing = false;
    destroyHls();
    video.removeAttribute("src");
    video.load();
    playerPanel.classList.add("hidden");
    searchPanel.classList.remove("hidden");
    qInput.focus();
  }

  function showPlayer() {
    playing = true;
    searchPanel.classList.add("hidden");
    playerPanel.classList.remove("hidden");
  }

  function setStatus(t) {
    statusEl.textContent = t || "";
  }

  function setOverlay(t) {
    overlay.textContent = t || "";
    overlay.classList.remove("fade");
    if (overlayTimer) clearTimeout(overlayTimer);
    overlayTimer = setTimeout(function () {
      overlay.classList.add("fade");
    }, 4000);
  }

  // ---------- Network ----------
  function httpGet(url) {
    return fetch(url, {
      method: "GET",
      credentials: "omit",
      headers: {
        "User-Agent": UA,
        Accept: "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9",
        Referer: "https://www.pornhub.com/",
        // Age cookies as header only helps some stacks; query pages still work without
      },
    }).then(function (r) {
      if (!r.ok) throw new Error("HTTP " + r.status);
      return r.text();
    });
  }

  function searchVideos(term) {
    var encoded = encodeURIComponent(term);
    var pages = [1, 2, 3, 4];
    var all = [];

    function one(page) {
      var url =
        "https://www.pornhub.com/webmasters/search?search=" +
        encoded +
        "&thumbsize=medium&page=" +
        page +
        "&ordering=mostviewed";
      return httpGet(url).then(function (body) {
        var json = JSON.parse(body);
        var videos = json.videos || [];
        videos.forEach(function (v) {
          if (v.video_id) {
            all.push({
              id: v.video_id,
              title: v.title || v.video_id,
              url: v.url || "https://www.pornhub.com/view_video.php?viewkey=" + v.video_id,
              streams: null,
            });
          }
        });
      });
    }

    // sequential to stay polite
    return pages
      .reduce(function (p, page) {
        return p.then(function () {
          if (all.length >= 80) return;
          return one(page).then(function () {
            return new Promise(function (res) {
              setTimeout(res, 200);
            });
          });
        });
      }, Promise.resolve())
      .then(function () {
        // unique by id
        var seen = {};
        return all.filter(function (v) {
          if (seen[v.id]) return false;
          seen[v.id] = true;
          return true;
        });
      });
  }

  function extractHlsList(html) {
    var idx = html.indexOf('"mediaDefinitions"');
    if (idx < 0) idx = html.indexOf("mediaDefinitions");
    if (idx < 0) return fallbackM3u8(html);

    var start = html.indexOf("[", idx);
    if (start < 0) return fallbackM3u8(html);

    var depth = 0;
    var end = -1;
    for (var i = start; i < html.length; i++) {
      if (html[i] === "[") depth++;
      else if (html[i] === "]") {
        depth--;
        if (depth === 0) {
          end = i;
          break;
        }
      }
    }
    if (end <= start) return fallbackM3u8(html);

    var out = [];
    try {
      var arr = JSON.parse(html.substring(start, end + 1));
      for (var j = 0; j < arr.length; j++) {
        var o = arr[j];
        if (!o || String(o.format).toLowerCase() !== "hls") continue;
        var q = 0;
        if (typeof o.quality === "number") q = o.quality;
        else if (typeof o.quality === "string") q = parseInt(o.quality, 10) || 0;
        else if (Array.isArray(o.quality) && o.quality.length) q = parseInt(o.quality[0], 10) || 0;
        var videoUrl = o.videoUrl || "";
        if (videoUrl && q > 0) out.push({ q: q, url: videoUrl });
      }
    } catch (e) {
      return fallbackM3u8(html);
    }

    // Prefer 720 → 480 → 1080 → 240
    var order = [720, 480, 1080, 360, 240];
    out.sort(function (a, b) {
      var pa = order.indexOf(a.q);
      var pb = order.indexOf(b.q);
      if (pa < 0) pa = 100 - a.q / 10;
      if (pb < 0) pb = 100 - b.q / 10;
      return pa - pb;
    });
    return out;
  }

  function fallbackM3u8(html) {
    var re = /https?:\/\/[^"'\s]+\.m3u8[^"'\s]*/g;
    var m;
    var hits = [];
    while ((m = re.exec(html))) {
      var u = m[0];
      if (u.indexOf("phncdn") >= 0 || u.indexOf("cv.") >= 0) hits.push(u);
    }
    // unique
    var seen = {};
    return hits
      .filter(function (u) {
        if (seen[u]) return false;
        seen[u] = true;
        return true;
      })
      .map(function (u, i) {
        return { q: 1000 - i, url: u };
      });
  }

  function resolveStreams(entry) {
    if (entry.streams && entry.streams.length) return Promise.resolve(entry.streams);
    var pageUrl = entry.url;
    return httpGet(pageUrl).then(function (html) {
      var list = extractHlsList(html);
      entry.streams = list;
      return list;
    });
  }

  // ---------- Playback ----------
  function destroyHls() {
    if (hls) {
      try {
        hls.destroy();
      } catch (e) {}
      hls = null;
    }
  }

  function playUrl(url) {
    destroyHls();
    video.pause();

    if (window.Hls && Hls.isSupported()) {
      hls = new Hls({
        enableWorker: true,
        xhrSetup: function (xhr) {
          // Mirror Android headers so CDN accepts the request
          xhr.setRequestHeader("Referer", "https://www.pornhub.com/");
          xhr.setRequestHeader("Origin", "https://www.pornhub.com");
        },
      });
      hls.loadSource(url);
      hls.attachMedia(video);
      hls.on(Hls.Events.MANIFEST_PARSED, function () {
        video.play().catch(function () {});
      });
      hls.on(Hls.Events.ERROR, function (_e, data) {
        if (data && data.fatal) {
          setOverlay("Stream error — trying next quality…");
          if (!tryNextQuality()) playNext();
        }
      });
    } else if (video.canPlayType("application/vnd.apple.mpegurl")) {
      // Safari / some TV engines
      video.src = url;
      video.play().catch(function () {});
    } else {
      setOverlay("HLS not supported on this device");
      setTimeout(playNext, 800);
    }
  }

  function tryNextQuality() {
    if (!current || !current.streams) return false;
    qualityIndex++;
    if (qualityIndex >= current.streams.length) return false;
    var s = current.streams[qualityIndex];
    setOverlay(current.title + "  ·  " + s.q + "p");
    playUrl(s.url);
    return true;
  }

  function playEntry(entry) {
    current = entry;
    qualityIndex = 0;
    setOverlay(entry.title);
    resolveStreams(entry)
      .then(function (streams) {
        if (!streams || !streams.length) {
          setOverlay("No stream — next…");
          setTimeout(playNext, 500);
          return;
        }
        var s = streams[0];
        setOverlay(entry.title + "  ·  " + s.q + "p");
        playUrl(s.url);
      })
      .catch(function (err) {
        setOverlay("Resolve failed — next…");
        setTimeout(playNext, 600);
      });
  }

  function shuffle(arr) {
    var a = arr.slice();
    for (var i = a.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1));
      var t = a[i];
      a[i] = a[j];
      a[j] = t;
    }
    return a;
  }

  function playNext() {
    if (!queue.length) {
      if (history.length) {
        queue = shuffle(history);
        history = [];
      } else {
        showSearch();
        setStatus("Queue empty");
        return;
      }
    }
    var next = queue.shift();
    history.push(next);
    playEntry(next);
  }

  function playPrevious() {
    if (history.length < 2) return;
    var cur = history.pop();
    queue.unshift(cur);
    var prev = history[history.length - 1];
    playEntry(prev);
  }

  function startSearch() {
    var term = (qInput.value || "").trim();
    if (!term) {
      setStatus("Enter a search term");
      return;
    }
    setStatus('Searching “' + term + "”…");
    goBtn.disabled = true;
    searchVideos(term)
      .then(function (list) {
        goBtn.disabled = false;
        if (!list.length) {
          setStatus('No results for “' + term + "”");
          return;
        }
        queue = shuffle(list);
        history = [];
        setStatus("Found " + list.length + " — starting");
        showPlayer();
        playNext();
      })
      .catch(function (e) {
        goBtn.disabled = false;
        setStatus("Error: " + (e.message || e).toString().slice(0, 80));
      });
  }

  // ---------- Keys (webOS remote + keyboard) ----------
  // webOS: history.back / magic remote; also key codes
  document.addEventListener(
    "keydown",
    function (e) {
      var code = e.keyCode || e.which;
      // Right / media next
      if (code === 39 || code === 228 || code === 417 || e.key === "ArrowRight") {
        if (playing) {
          e.preventDefault();
          playNext();
        }
        return;
      }
      // Left / media prev
      if (code === 37 || code === 227 || code === 412 || e.key === "ArrowLeft") {
        if (playing) {
          e.preventDefault();
          playPrevious();
        }
        return;
      }
      // Back / Escape
      if (code === 461 || code === 27 || code === 8 || e.key === "GoBack" || e.key === "Escape" || e.key === "Backspace") {
        if (playing) {
          e.preventDefault();
          showSearch();
          return;
        }
        // second back — exit app on webOS
        if (window.close) window.close();
        return;
      }
      // Enter / Play on search
      if ((code === 13 || e.key === "Enter") && !playing) {
        e.preventDefault();
        startSearch();
      }
      // Space / pause
      if ((code === 32 || e.key === " ") && playing) {
        e.preventDefault();
        if (video.paused) video.play();
        else video.pause();
      }
    },
    true
  );

  // webOS back button via webOS API if available
  document.addEventListener("webOSRelaunch", function () {});
  if (typeof webOS !== "undefined" && webOS.platformBack) {
    // older
  }
  // Luna service style back is handled via key 461 above

  video.addEventListener("ended", function () {
    playNext();
  });
  video.addEventListener("error", function () {
    setOverlay("Video error — next quality…");
    if (!tryNextQuality()) playNext();
  });

  goBtn.addEventListener("click", startSearch);
  qInput.addEventListener("keydown", function (e) {
    if (e.key === "Enter" || e.keyCode === 13) startSearch();
  });

  // Focus for TV
  qInput.focus();
})();
