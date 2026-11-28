/* quran-data.js
 * محمّل نص القرآن الكريم (الرسم العثماني) من alquran.cloud — مشترك بين صفحة المصحف وصفحة القرآن.
 *  - مهلة زمنية لكل طلب + إعادة محاولة تلقائية
 *  - إن فشل التحميل الكامل: تحميل السور بالتوازي (6 طلبات معًا) مع حفظ ما تم تحميله بين المحاولات
 *  - تخزين دائم في IndexedDB: أول زيارة فقط تحتاج إنترنت، وما بعدها فوري ويعمل دون اتصال
 */
(function (global) {
  'use strict';

  var FULL_URL  = 'https://api.alquran.cloud/v1/quran/quran-uthmani';
  var SURAH_URL = 'https://api.alquran.cloud/v1/surah/';
  var DB_NAME = 'dawnly-quran', STORE = 'kv', KEY = 'quran-uthmani-v2';

  var partial = {};   // رقم السورة -> بيانات خام (تبقى محفوظة بين محاولات الإعادة)
  var memo = null;    // النسخة الجاهزة في الذاكرة

  var AR_DIGITS = '٠١٢٣٤٥٦٧٨٩';
  function toAr(n) { return String(n).replace(/\d/g, function (d) { return AR_DIGITS[+d]; }); }
  function delay(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  /* ---------- الشبكة: مهلة + إعادة محاولة ---------- */
  function fetchJSON(url, ms) {
    return new Promise(function (resolve, reject) {
      var ctl = ('AbortController' in global) ? new AbortController() : null;
      var timer = setTimeout(function () { if (ctl) ctl.abort(); reject(new Error('timeout')); }, ms);
      fetch(url, ctl ? { signal: ctl.signal } : {})
        .then(function (r) { if (!r.ok) throw new Error('http ' + r.status); return r.json(); })
        .then(function (j) { clearTimeout(timer); resolve(j); })
        .catch(function (e) { clearTimeout(timer); reject(e); });
    });
  }
  function withRetry(fn, tries) {
    return fn().catch(function (e) {
      if (tries <= 1) throw e;
      return delay(700).then(function () { return withRetry(fn, tries - 1); });
    });
  }

  /* ---------- معالجة النص ---------- */
  // يزيل التشكيل والتطويل ويوحّد ألف الوصل لمقارنة الكلمات بأمان مهما اختلف رسم الحروف
  function stripMarks(s) {
    return s.replace(/[\u064B-\u065F\u0670\u0640]/g, '').replace(/\u0671/g, '\u0627');
  }
  // الخادم يضع البسملة في أول آية من كل سورة (عدا الفاتحة)؛ نفصلها لتُعرض سطرًا مستقلًا
  function stripBasmala(t) {
    var w = t.split(/\s+/);
    if (w.length > 4 && stripMarks(w[0]) === 'بسم') {
      return { text: w.slice(4).join(' ').trim(), bas: true };
    }
    return { text: t, bas: false };
  }
  // تحويل البيانات الخام إلى شكل موحّد وخفيف
  function normalize(rawSurahs) {
    return {
      surahs: rawSurahs.map(function (s) {
        var ayahs = s.ayahs.map(function (a) {
          var t = a.text, bas = false;
          if (a.numberInSurah === 1 && s.number !== 1 && s.number !== 9) {
            var r = stripBasmala(t); t = r.text; bas = r.bas;
          }
          return { g: a.number, n: a.numberInSurah, t: t, page: a.page, juz: a.juz, saj: !!a.sajda, bas: bas };
        });
        // ملاحظة: الرابط الكامل لا يرسل numberOfAyahs، لذا نحسب العدد من الآيات نفسها
        return { n: s.number, name: s.name, total: ayahs.length, ayahs: ayahs };
      })
    };
  }

  /* ---------- التحقق من سلامة البيانات ---------- */
  function validRaw(raw) {
    if (!Array.isArray(raw) || raw.length !== 114) return false;
    var total = 0;
    for (var i = 0; i < raw.length; i++) {
      var s = raw[i];
      if (!s || !Array.isArray(s.ayahs) || !s.ayahs.length) return false;
      total += s.ayahs.length;
    }
    return total >= 6200 && total <= 6300;
  }
  function okNormalized(c) {
    if (!c || !Array.isArray(c.surahs) || c.surahs.length !== 114) return false;
    for (var i = 0; i < 114; i++) {
      if (!c.surahs[i] || !c.surahs[i].ayahs || !c.surahs[i].ayahs.length) return false;
    }
    return true;
  }

  /* ---------- التخزين الدائم (IndexedDB) ---------- */
  function openDB() {
    return new Promise(function (res, rej) {
      if (!global.indexedDB) return rej(new Error('no idb'));
      var rq = global.indexedDB.open(DB_NAME, 1);
      rq.onupgradeneeded = function () { rq.result.createObjectStore(STORE); };
      rq.onsuccess = function () { res(rq.result); };
      rq.onerror = function () { rej(rq.error); };
    });
  }
  function cacheGet() {
    return openDB().then(function (db) {
      return new Promise(function (res, rej) {
        var r = db.transaction(STORE).objectStore(STORE).get(KEY);
        r.onsuccess = function () { res(r.result || null); };
        r.onerror = function () { rej(r.error); };
      });
    }).catch(function () { return null; });
  }
  function cachePut(v) {
    return openDB().then(function (db) {
      return new Promise(function (res, rej) {
        var tx = db.transaction(STORE, 'readwrite');
        tx.objectStore(STORE).put(v, KEY);
        tx.oncomplete = res;
        tx.onerror = function () { rej(tx.error); };
      });
    }).catch(function () { /* التخزين اختياري: الفشل لا يمنع القراءة */ });
  }

  /* ---------- التحميل الاحتياطي: سورة سورة بالتوازي ---------- */
  function loadBySurah(onStatus) {
    var nums = [], i;
    for (i = 1; i <= 114; i++) nums.push(i);
    var done = Object.keys(partial).length, next = 0, failed = false;
    function status() { onStatus('جارٍ تحميل السور… ' + toAr(done) + ' / ١١٤'); }
    status();

    function worker() {
      return new Promise(function (resolve, reject) {
        (function step() {
          if (failed) return resolve();
          while (next < nums.length && partial[nums[next]]) next++;
          if (next >= nums.length) return resolve();
          var n = nums[next++];
          withRetry(function () { return fetchJSON(SURAH_URL + n + '/quran-uthmani', 15000); }, 3)
            .then(function (j) {
              var d = j && j.data;
              if (!d || !Array.isArray(d.ayahs) || !d.ayahs.length) throw new Error('bad surah');
              partial[n] = d; done++; status(); step();
            })
            .catch(function (e) { failed = true; reject(e); });
        })();
      });
    }

    var ws = [];
    for (i = 0; i < 6; i++) ws.push(worker());
    return Promise.all(ws).then(function () {
      var raw = nums.map(function (n) { return partial[n]; });
      if (!validRaw(raw)) throw new Error('bad data');
      return raw;
    });
  }

  /* ---------- الواجهة العامة ---------- */
  // تحميل المصحف كاملًا (يُستخدم في صفحة المصحف)
  function loadAll(onStatus) {
    onStatus = onStatus || function () {};
    if (memo) return Promise.resolve(memo);
    return cacheGet().then(function (cached) {
      if (okNormalized(cached)) { memo = cached; return cached; }
      onStatus('جارٍ تحميل المصحف الكريم…');
      return withRetry(function () {
        return fetchJSON(FULL_URL, 30000).then(function (j) {
          var raw = j && j.data && j.data.surahs;
          if (!validRaw(raw)) throw new Error('bad data');
          return raw;
        });
      }, 2)
        .catch(function () { return loadBySurah(onStatus); })
        .then(function (raw) {
          var n = normalize(raw);
          memo = n;
          cachePut(n);
          return n;
        });
    });
  }

  // جلب سورة واحدة (يُستخدم في صفحة القرآن): من التخزين إن وُجد، وإلا طلب صغير واحد
  function getSurah(num) {
    var ready = memo ? Promise.resolve(memo) : cacheGet().then(function (c) {
      if (okNormalized(c)) memo = c;
      return memo;
    });
    return ready.then(function (m) {
      if (m) return m.surahs[num - 1];
      return withRetry(function () { return fetchJSON(SURAH_URL + num + '/quran-uthmani', 15000); }, 3)
        .then(function (j) {
          var d = j && j.data;
          if (!d || !Array.isArray(d.ayahs) || !d.ayahs.length) throw new Error('bad surah');
          return normalize([d]).surahs[0];
        });
    });
  }

  global.QuranData = { loadAll: loadAll, getSurah: getSurah, toAr: toAr };
})(window);
