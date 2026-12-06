/*
 * WowAltBoard - app/history.js
 *
 * The weekly trend view. Snapshots are stored as raw Lua (so the same parser
 * serves both views) and are loaded ONLY when this view is first opened -- at
 * ~0.5 MB per week, eagerly loading a year of them would make the page slow to
 * open for a feature most visits never use.
 *
 * The reason this feature has to exist: AlterEgo stores only the CURRENT state.
 * "How many treasure maps did I get and use each week" is not in the saved data
 * at all, and can only be reconstructed by comparing snapshots over time. The
 * first run therefore shows a single week; the view fills in as weeks pass.
 */
(function (global) {
  'use strict';

  var AE = global.AE = global.AE || {};
  var L = AE.Labels;
  var doc = global.document;

  var loaded = false;
  var loading = false;
  var weeks = [];       // [{week, label, characters: {key: distilled}}]

  function tr(s, ctx) { return AE.t ? AE.t(s, ctx) : s; }
  function tn(s, vars) { return AE.tn ? AE.tn(s, vars) : s; }
  function ts(s) { return AE.ts ? AE.ts(s) : s; }

  function el(tag, cls, text) {
    var n = doc.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = ts(text);
    return n;
  }

  /**
   * Load the snapshot scripts in manifest order.
   *
   * script.async = false is MANDATORY. Dynamically inserted scripts default to
   * async, which means they execute in completion order, not insertion order --
   * and every snapshot does AE_HISTORY.push(), so async ordering would scramble
   * the weekly sequence and silently corrupt every delta.
   */
  function loadSnapshots(done) {
    var manifest = (global.AE_MANIFEST && global.AE_MANIFEST.history) || [];
    if (!manifest.length) { done([]); return; }

    global.AE_HISTORY = [];
    var remaining = manifest.length;
    var failed = [];

    manifest.forEach(function (entry) {
      var s = doc.createElement('script');
      s.src = 'data/' + entry.file;
      s.async = false;
      s.charset = 'utf-8';
      s.onload = function () { if (--remaining === 0) done(failed); };
      s.onerror = function () {
        // onerror does fire for a missing file:// script, so a manifest entry
        // whose file was deleted is a real, handleable case.
        failed.push(entry.file);
        if (--remaining === 0) done(failed);
      };
      doc.head.appendChild(s);
    });
  }

  /** Reduce one snapshot to the handful of numbers a trend view needs. */
  function distill(snapshot) {
    var out = {};
    (snapshot.sources || []).forEach(function (src) {
      var db;
      try {
        db = AE.parseLuaGlobals(src.lua).globals.AlterEgoDB;
      } catch (e) { return; }
      if (!db || !db.global) return;
      var reset = Number(db.global.weeklyReset) || Number(src.weeklyReset) || 0;
      if (snapshot.week && reset && reset !== snapshot.week) return;

      var chars = AE.asMap(db.global.characters);
      Object.keys(chars).forEach(function (guid) {
        var c = chars[guid];
        if (!c || typeof c !== 'object') return;
        var info = c.info || {};
        var mp = c.mythicplus || {};
        var vault = c.vault || {};
        var ilvl = info.ilvl || {};

        var perDungeon = {};
        AE.asArray(mp.dungeons).forEach(function (d) {
          // Keyed by challengeModeID, never by position.
          if (d && d.challengeModeID != null) perDungeon[d.challengeModeID] = d.rating || 0;
        });

        var vaultUnlocked = {};
        AE.asArray(vault.slots).forEach(function (s) {
          if (!s || s.type == null) return;
          if (!vaultUnlocked[s.type]) vaultUnlocked[s.type] = 0;
          if ((s.progress || 0) >= (s.threshold || 0) && (s.threshold || 0) > 0) {
            vaultUnlocked[s.type]++;
          }
        });

        var map = null;
        AE.asArray(c.currencies).forEach(function (cur) {
          if (cur && cur.currencyType === 'delveMap') {
            map = {
              bag: cur.bagCount || 0,
              used: cur.questCompleted === true,
              buff: cur.hasBuff === true
            };
          }
        });

        var runs = mp.numCompletedDungeonRuns || {};

        out[src.id + '/' + guid] = {
          protection: src.protection || null,
          capturedAt: src.capturedAt || snapshot.capturedAt,
          name: info.name || '?',
          realm: info.realm || '?',
          classFile: (info.class || {}).file || '',
          level: info.level || 0,
          ilvl: ilvl.level || 0,
          rating: mp.rating || 0,
          // **只数大秘境**，和主表 / 导出同一个口径（app/columns.js 那一列的注释
          // 讲了为什么：史诗 / 英雄是非钥石难度，答的是另一个问题）。
          // 原来这里是三者之和，于是同一个号同一周，主表写 4、趋势写 5 ——
          // 而这个视图的全部用途就是比较数字。合计仍然留在下面 runsAll 里。
          runs: (runs.mythicPlus || 0),
          runsAll: (runs.mythicPlus || 0) + (runs.mythic || 0) + (runs.heroic || 0),
          perDungeon: perDungeon,
          vault: vaultUnlocked,
          map: map,
          money: c.money || 0
        };
      });
    });
    return out;
  }

  function historyWeeks(snapshots) {
    var latest = Object.create(null);
    var byWeek = Object.create(null);
    (snapshots || []).forEach(function (snapshot) {
      var previous = latest[snapshot.week];
      var snapshotAt = Number(snapshot.capturedAt) || 0;
      var previousAt = previous ? Number(previous.capturedAt) || 0 : 0;
      if (!previous || snapshotAt > previousAt
          || (snapshotAt === previousAt && (!previous.regional || snapshot.regional))) {
        latest[snapshot.week] = snapshot;
      }
    });

    (snapshots || []).forEach(function (snapshot) {
      var key = snapshot.week;
      var sources = snapshot.sources || [];
      if (!sources.length && Number(key) > 0) byWeek[key] = byWeek[key] || Object.create(null);
      sources.forEach(function (source) {
        var db;
        try { db = AE.parseLuaGlobals(source.lua).globals.AlterEgoDB; } catch (error) { return; }
        if (!db || !db.global) return;
        var reset = Number(db.global.weeklyReset) || Number(source.weeklyReset) || Number(snapshot.week);
        if (!isFinite(reset) || reset <= 0) return;
        var capturedAt = Number(source.capturedAt) || Number(snapshot.capturedAt) || 0;
        var exact = latest[reset];
        if (exact && capturedAt <= (Number(exact.capturedAt) || 0)
            && !(exact.sources || []).some(function (entry) { return entry.id === source.id; })) return;
        var bucket = byWeek[reset] = byWeek[reset] || Object.create(null);
        var previous = bucket[source.id];
        var snapshotAt = Number(snapshot.capturedAt) || 0;
        var regional = snapshot.regional === true;
        if (previous && (previous.capturedAt > capturedAt
            || (previous.capturedAt === capturedAt && previous.snapshotAt > snapshotAt)
            || (previous.capturedAt === capturedAt && previous.snapshotAt === snapshotAt
                && ((previous.regional && !regional)
                    || (previous.regional === regional && previous.week === reset))))) return;
        bucket[source.id] = {
          source: Object.assign({}, source, { capturedAt: capturedAt }),
          capturedAt: capturedAt,
          snapshotAt: snapshotAt,
          regional: regional,
          week: Number(snapshot.week)
        };
      });
    });

    return Object.keys(byWeek).sort(function (first, second) { return first - second; }).map(function (key) {
      var reset = Number(key);
      var date = new Date(reset * 1000);
      var sources = Object.keys(byWeek[key]).sort().map(function (id) { return byWeek[key][id].source; });
      return {
        week: reset,
        label: date.getFullYear() + '-' + ('0' + (date.getMonth() + 1)).slice(-2) + '-' + ('0' + date.getDate()).slice(-2),
        characters: distill({ week: reset, sources: sources })
      };
    });
  }

  function buildWeeks(failed) {
    var manifest = (global.AE_MANIFEST && global.AE_MANIFEST.history) || [];
    var included = Object.create(null);
    manifest.forEach(function (entry) { included[entry.week] = true; });
    weeks = historyWeeks((global.AE_HISTORY || []).filter(function (snapshot) { return included[snapshot.week]; }));
    loaded = true;
    return failed;
  }

  // ------------------------------------------------------------------ render

  function delta(cur, prev) {
    if (prev == null || cur == null) return null;
    var d = cur - prev;
    if (!d) return null;
    return d;
  }

  function deltaSpan(d, suffix) {
    if (d == null) return null;
    var s = el('span', d > 0 ? 'delta up' : 'delta down',
               (d > 0 ? '+' : '') + d + (suffix || ''));
    return s;
  }

  function render(body, failedFiles) {
    body.innerHTML = '';

    if (failedFiles && failedFiles.length) {
      body.appendChild(el('p', 'note',
        tn('有 {n} 个快照文件读取失败：{files}', {
          n: failedFiles.length, files: failedFiles.join('、')
        })));
    }

    if (!weeks.length) {
      body.appendChild(el('p', 'note',
        '还没有历史快照。每次运行启动脚本都会按“游戏周”存一份，所以下一次周重置之后这里才会出现第二行数据。'));
      return;
    }

    body.appendChild(el('p', 'note',
      tn('共 {n} 份周快照。按各数据源的游戏周重置时间分别记录，日期按本机时区显示。', { n: weeks.length }) +
      (weeks.length === 1 ? tr('目前只有本周，等下周重置后就能看到变化。') : '')));

    /*
     * 趋势的角色集合**跟随主表筛选**：首页不显示的角色（隐藏的账号 / 角色 /
     * 服务器、搜索词、最低等级、只看本周活跃），这里也不画 —— 否则主表里
     * 精心筛过的十来个角色，打开趋势又是一整页几十行，筛选等于只管了主表。
     *
     * key 是 `sourceId + '/' + guid`，和 model 里 ch.key 同一套（distill 那边
     * 就是照它拼的），所以直接按 key 求交集。
     */
    var visKeys = AE.trendVisibleKeys(AE.state.model, AE.state.settings);
    var keys = {};
    weeks.forEach(function (w) {
      Object.keys(w.characters).forEach(function (k) { if (visKeys[k]) keys[k] = true; });
    });
    if (!Object.keys(keys).length) {
      body.appendChild(el('p', 'note',
        '历史快照里的角色都被主表的筛选挡掉了 —— 这里跟随主表：在首页生效的隐藏账号 / 角色 / 服务器、搜索词，同样作用在这里。'));
      return;
    }
    var last = weeks[weeks.length - 1];
    var order = Object.keys(keys).sort(function (a, b) {
      var ra = (last.characters[a] || {}).rating || 0;
      var rb = (last.characters[b] || {}).rating || 0;
      if (ra !== rb) return rb - ra;
      var na = (last.characters[a] || {}).name || '';
      var nb = (last.characters[b] || {}).name || '';
      return String(na).localeCompare(String(nb), 'zh-Hans-CN');
    });

    var metrics = [
      { id: 'rating', label: '大秘境评分', get: function (r) { return r.rating; } },
      { id: 'ilvl', label: '装等', get: function (r) { return r.ilvl ? Math.ceil(r.ilvl) : 0; } },
      // 标签写清是哪一种「完成」—— 和主表那一列同名同义（都只数大秘境）。
      { id: 'runs', label: '本周大秘境本数', get: function (r) { return r.runs; } },
      {
        id: 'vault', label: '宝库解锁', text: function (r) {
          return L.vaultTypeOrder.map(function (t) {
            return (r.vault[t] || 0);
          }).join('/');
        }
      },
      {
        id: 'map', label: '藏宝图', text: function (r) {
          if (!r.map) return '·';
          return tn('{n} 张', { n: r.map.bag || 0 }) + ' · ' + tr(r.map.used ? '已用' : '未用');
        }
      },
      { id: 'gold', label: '金币', get: function (r) { return Math.floor(r.money / 10000); } }
    ];

    var sel = doc.getElementById('trend-metric');
    /*
     * 上次选的指标要在打开时回来。select 是 index.html 里的静态元素，页面一
     * 刷新它的 value 就回到第一个 option —— 不恢复的话「想看金币趋势」的人
     * 每次打开面板都得重新选一遍，而那个选择明明是可以记住的。
     * main.js 里那个 change 监听负责写入，这里负责读回；两边用的都是
     * settings.trendMetric。
     */
    var keep = (AE.state && AE.state.settings && AE.state.settings.trendMetric) || '';
    if (keep && sel && sel.options) {
      for (var ri = 0; ri < sel.options.length; ri++) {
        if (sel.options[ri].value === keep) { sel.value = keep; break; }
      }
    }
    var active = metrics[0];
    for (var i = 0; i < metrics.length; i++) {
      if (metrics[i].id === sel.value) active = metrics[i];
    }

    var table = el('table', 'mini-table trend');
    var hr = el('tr');
    hr.appendChild(el('th', null, '角色'));
    weeks.forEach(function (w) {
      var heading = el('th', 'num', w.label);
      heading.title = tn('周重置：{when}', { when: new Date(w.week * 1000).toLocaleString() });
      hr.appendChild(heading);
    });
    table.appendChild(hr);

    var s = AE.state.settings;
    order.forEach(function (k) {
      // `row`, not `tr`: a local `tr` shadowed the tr() translator above, so the
      // first week missing a character threw "tr is not a function" and the
      // whole trend panel showed an error instead of a table.
      var row = el('tr');
      var latest = null;
      for (var wi = weeks.length - 1; wi >= 0; wi--) {
        if (weeks[wi].characters[k]) { latest = weeks[wi].characters[k]; break; }
      }
      var nameTd = el('td');
      // A span, not the cell: on light surfaces the class colour is a chip.
      var nameText = el('span', null, latest ? latest.name : k);
      if (latest && s.classColors) {
        L.paintClassColor(nameText, latest.classFile);
        nameText.classList.add('cls-color');
      }
      nameTd.appendChild(nameText);
      nameTd.title = latest ? (latest.name + ' - ' + latest.realm) : k;
      row.appendChild(nameTd);

      var prevVal = null;
      weeks.forEach(function (w) {
        var r = w.characters[k];
        var td = el('td', 'num');
        if (!r) {
          td.className += ' empty';
          td.textContent = '·';
          td.title = tr('这一周该数据源里没有这个角色');
          row.appendChild(td);
          return;
        }
        if (active.text) {
          td.textContent = active.text(r);
        } else {
          var v = active.get(r);
          td.appendChild(doc.createTextNode(v ? AE.fmt.group3(v) : '·'));
          var dd = deltaSpan(delta(v, prevVal));
          if (dd) td.appendChild(dd);
          prevVal = v;
        }
        // A week with nothing to show gets the same quiet dot as a missing week;
        // a bright "·" next to a dim one looked like two different things.
        if (td.textContent === '·') td.className += ' empty';
        if (r.protection) {
          td.appendChild(el('span', 'sub', ' *'));
          td.title = tn('扫描保护保留的旧数据，采集于 {when}', { when: new Date(r.capturedAt * 1000).toLocaleString() });
        }
        row.appendChild(td);
      });
      table.appendChild(row);
    });

    body.appendChild(table);
  }

  // ------------------------------------------------------------------- entry

  // 口径能被单独验：趋势里的「本周大秘境本数」必须和主表那一列同一个定义
  // （只数大秘境）。第 20 轮这两处曾经差一个数（主表 4、趋势 5）。
  AE.distillForTest = distill;
  AE.historyWeeksForTest = historyWeeks;

  /**
   * 主表当前筛选下可见的角色 key 集合（趋势只画这些人）。
   *
   * 独立成纯函数是为了能在 node 套件里直接测 —— render() 依赖异步加载的
   * 历史快照，而「隐藏一个账号之后趋势里少了几行」这件事不需要快照就能验。
   * AE.isVisible 来自 app/render.js（浏览器里它先于本文件加载）。
   */
  AE.trendVisibleKeys = function (model, settings) {
    var out = {};
    var chars = (model && model.characters) || [];
    for (var i = 0; i < chars.length; i++) {
      if (AE.isVisible(chars[i])) out[chars[i].key] = 1;
    }
    return out;
  };

  AE.openTrends = function () {
    var view = doc.getElementById('trend');
    var body = doc.getElementById('trend-body');
    AE.openPanel('trend');

    if (loaded) { render(body, null); return; }
    if (loading) return;

    loading = true;
    body.innerHTML = '';
    body.appendChild(el('p', 'note', '正在载入历史快照…'));
    loadSnapshots(function (failed) {
      loading = false;
      try {
        buildWeeks(failed);
        render(body, failed);
      } catch (e) {
        body.innerHTML = '';
        body.appendChild(el('p', 'note', tn('历史数据处理失败：{msg}', { msg: e.message })));
      }
    });
  };

  AE.closeTrends = function () {
    doc.getElementById('trend').classList.remove('open');
    if (AE.updateBackdrop) AE.updateBackdrop();
  };

  AE.rerenderTrends = function () {
    if (!loaded) return;
    render(doc.getElementById('trend-body'), null);
  };

})(typeof window !== 'undefined' ? window : globalThis);
