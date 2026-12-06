'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const cp = require('child_process');
const repository = path.resolve(__dirname, '..');
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'WowAltBoard-protection-'));
const application = path.join(temporary, 'board');
const game = path.join(temporary, 'game');
const data = path.join(application, 'data');
const week = Math.ceil(Date.now() / 604800000) * 604800 + 604800;
const environment = require('./dom-stub.js').makeEnv([]);
['app/i18n.js', 'app/lua-parser.js', 'app/labels.js', 'app/model.js', 'app/history.js'].forEach(environment.load);
let checks = 0;

function write(filename, content) {
  fs.mkdirSync(path.dirname(filename), { recursive: true });
  fs.writeFileSync(filename, content, 'utf8');
}
function saved(account) {
  return path.join(game, '_retail_/WTF/Account', account, 'SavedVariables/AlterEgo.lua');
}
function lua(prefix, count, reset, money) {
  const characters = Array.from({ length: count }, function (unused, index) {
    return '["Player-' + prefix + '-' + index + '"] = { info = { name = "Fixture", level = 90 }, money = '
      + (money || 0) + ', currentSeason = 18 }';
  });
  return 'OtherDB = { characters = { ["Player-decoy"] = {} } }\nAlterEgoDB = { global = { weeklyReset = '
    + (reset || week) + ', characters = { ' + characters.join(',') + ' }, note = "Player-decoy" } }\n';
}
function config(extra) {
  write(path.join(application, 'tools/config.json'), JSON.stringify(Object.assign({
    wowPaths: [game], includeFlavors: ['_retail_'], absorbDownloadedSettings: false,
    checkForUpdates: false, collectBackups: false, readBagSync: false
  }, extra)));
}
function scan(args, expectedError) {
  const result = cp.spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File',
    path.join(application, 'tools/scan.ps1')].concat(args || []), { encoding: 'utf8', timeout: 60000 });
  if (result.error) throw result.error;
  if (expectedError) {
    assert.notStrictEqual(result.status, 0);
    assert.ok(result.stdout.includes('SCAN_ERROR=' + expectedError), result.stdout);
    checks++;
    return;
  }
  assert.strictEqual(result.status, 0, result.stdout + result.stderr);
  const context = { window: {} };
  vm.runInNewContext(fs.readFileSync(path.join(data, 'data.js'), 'utf8'), context);
  vm.runInNewContext(fs.readFileSync(path.join(data, 'scan-status.js'), 'utf8'), context);
  assert.strictEqual(context.window.AE_DATA.scanId, context.window.AE_SCAN_STATUS.scanId);
  return context.window.AE_DATA;
}
function count(raw) { return environment.g.AE.buildModel(raw).characters.length; }
function history(reset) {
  const context = { window: {} };
  vm.runInNewContext(fs.readFileSync(path.join(data, 'history', reset + '.js'), 'utf8'), context);
  return context.window.AE_HISTORY[0];
}
function historyWeeks() {
  const context = { window: {} };
  vm.runInNewContext(fs.readFileSync(path.join(data, 'manifest.js'), 'utf8'), context);
  context.window.AE_MANIFEST.history.forEach(function (entry) {
    vm.runInNewContext(fs.readFileSync(path.join(data, entry.file), 'utf8'), context);
  });
  return environment.g.AE.historyWeeksForTest(context.window.AE_HISTORY);
}
function verify(condition, message) { assert.ok(condition, message); checks++; }

try {
  fs.mkdirSync(path.join(game, '_retail_/Interface'), { recursive: true });
  write(path.join(game, '_retail_/WTF/Config.wtf'), 'SET lastAddonVersion "120107"\n');
  write(path.join(game, '_retail_/Interface/AddOns/AlterEgo/AlterEgo.toc'), '## Interface: 120105\n## Version: v1.6.9\n');
  ['scan.ps1', 'scan-protection.ps1', 'scan-lua.cs'].forEach(function (name) {
    const source = path.join(repository, 'tools', name);
    if (fs.existsSync(source)) write(path.join(application, 'tools', name), fs.readFileSync(source));
  });
  const laterReset = week + 32 * 3600;
  const endedUSReset = Math.floor(Date.now() / 1000) - 3600;
  const activeCNReset = endedUSReset + 32 * 3600;
  config();
  write(saved('US'), lua('US', 1, endedUSReset, 456));
  write(saved('CN'), lua('CN', 1, activeCNReset, 654));
  const legacyBaseline = scan();
  const legacyCapturedAt = endedUSReset - 86400;
  const legacyHistory = 'window.AE_HISTORY = window.AE_HISTORY || [];\nwindow.AE_HISTORY.push({\n'
    + '  week: ' + activeCNReset + ',\n  capturedAt: ' + legacyCapturedAt + ',\n  sources: [\n'
    + legacyBaseline.sources.map(function (source) {
      return '    {\n      id: ' + JSON.stringify(source.id) + ',\n      displayName: ' + JSON.stringify(source.displayName)
        + ',\n      lua: ' + JSON.stringify(source.lua) + ',\n    },\n';
    }).join('') + '  ],\n});\n';
  const legacyHistoryPath = path.join(data, 'history', activeCNReset + '.js');
  const legacyArchivePath = path.join(data, 'history', activeCNReset + '-legacy.js');
  write(legacyHistoryPath, legacyHistory);
  fs.unlinkSync(path.join(data, 'history', endedUSReset + '.js'));
  write(saved('US'), lua('US', 1, endedUSReset + 604800, 789));
  scan();
  verify(fs.existsSync(legacyArchivePath) && fs.readFileSync(legacyArchivePath, 'utf8') === legacyHistory,
    'first upgraded scan preserves the exact mixed snapshot before replacing an active regional bucket');
  const recoveredUS = historyWeeks().find(function (entry) { return entry.week === endedUSReset; });
  const legacyUSId = legacyBaseline.sources.find(function (source) { return source.account === 'US'; }).id;
  verify(recoveredUS && recoveredUS.characters[legacyUSId + '/Player-US-0'].money === 456
    && recoveredUS.characters[legacyUSId + '/Player-US-0'].capturedAt === legacyCapturedAt,
    'upgrading after the US reset retains ended US progress from the still-active CN snapshot');
  verify(history(activeCNReset).sources.length === 1 && history(activeCNReset).regional === true,
    'upgraded canonical history contains only its region and declares the new format');
  scan();
  verify(fs.readFileSync(legacyArchivePath, 'utf8') === legacyHistory
    && fs.readdirSync(path.join(data, 'history')).filter(function (name) { return name.endsWith('-legacy.js'); }).length === 1,
    'repeated scans keep one immutable legacy copy per original week');
  config({ historyWeeksToKeep: 1 });
  write(saved('US'), lua('US', 1, week));
  write(saved('CN'), lua('CN', 1, laterReset));
  const regionalBaseline = scan();
  verify(fs.existsSync(path.join(data, 'history', week + '.js')),
    'the earlier regional reset must have its own history snapshot');
  verify(history(week).sources.length === 1
    && history(week).sources[0].id === regionalBaseline.sources.find(function (source) { return source.account === 'US'; }).id
    && history(laterReset).sources.length === 1
    && history(laterReset).sources[0].id === regionalBaseline.sources.find(function (source) { return source.account === 'CN'; }).id,
    'US and CN weekly progress is recorded separately and both survive one-week retention');
  write(saved('US'), lua('US', 1, week, 12345));
  scan();
  verify(environment.g.AE.buildModel(history(week)).characters[0].money === 12345,
    'the earlier region continues updating while the later region is unchanged');
  fs.unlinkSync(saved('US'));
  let regional = scan();
  const missingUS = regional.sources.find(function (source) { return source.account === 'US'; });
  scan(['-AcceptSource', missingUS.sourceKey, '-AcceptFingerprint', missingUS.protection.fingerprint]);
  verify(history(week).sources.length === 0 && count(history(laterReset)) === 1,
    'accepting removal clears only that source current week and preserves the other region');
  write(saved('US'), lua('US', 1, week + 604800));
  write(saved('CN'), lua('CN', 1, laterReset + 604800));
  scan();
  verify(!fs.existsSync(path.join(data, 'history', week + '.js'))
    && !fs.existsSync(path.join(data, 'history', laterReset + '.js'))
    && count(history(week + 604800)) === 1 && count(history(laterReset + 604800)) === 1,
    'one-week retention keeps both regions latest snapshots and expires both previous snapshots');
  verify(!fs.existsSync(legacyArchivePath), 'legacy copies expire under the configured weekly retention span');
  config({ excludeAccounts: ['US', 'CN'] });
  scan();
  fs.unlinkSync(saved('US'));
  fs.unlinkSync(saved('CN'));
  config();
  write(saved('A'), lua('A', 1));
  write(saved('B'), lua('B', 10));
  write(saved('B') + '.bak', lua('B', 10));
  const baseline = scan();
  verify(count(baseline) === 11, 'baseline has eleven characters');
  verify(baseline.scanWarnings.some(function (warning) { return warning.code === 'addon_interface'; }),
    'older addon interface declaration is diagnosed');
  write(saved('A'), lua('A', 1, week, 123450000));
  write(saved('B'), lua('A', 1));
  write(saved('B') + '.bak', lua('A', 1));
  let current = scan();
  verify(count(current) === 11, 'copied valid Lua must preserve all prior characters');
  verify(count(history(week)) === 11, 'same-week history must preserve all prior characters');
  verify(environment.g.AE.buildModel(current).characters[0].gold === 12345, 'healthy accounts continue updating');
  let protectedSource = current.sources.find(function (source) { return source.account === 'B'; });
  verify(protectedSource.protection.reason === 'characters_removed', 'shrinkage has an explicit reason');
  verify(protectedSource.protection.previousCount === 10 && protectedSource.protection.currentCount === 1,
    'warning reports old/new counts');
  verify(current.scanWarnings.some(function (warning) { return warning.code === 'duplicate_guids'; }),
    'duplicated GUIDs across candidate accounts are reported');
  const snapshotCount = fs.readdirSync(path.join(data, 'snapshots')).length;
  const trustedLua = protectedSource.lua;
  const oldToken = protectedSource.protection.fingerprint;
  current = scan();
  verify(count(current) === 11 && fs.readdirSync(path.join(data, 'snapshots')).length === snapshotCount,
    'repeated bad scans do not displace the trusted snapshot');
  for (let update = 0; update < 10; update++) {
    write(saved('A'), lua('A', 1, week, 123450001 + update));
    current = scan();
  }
  verify(fs.readdirSync(path.join(data, 'snapshots')).length <= 8 && count(current) === 11,
    'snapshot retention is bounded while the anomalous account remains trusted');
  const trustedState = JSON.parse(fs.readFileSync(path.join(data, 'scan-state.json'), 'utf8').replace(/^\uFEFF/, ''));
  verify(trustedState.sources.find(function (source) { return source.account === 'B'; }).lua === trustedLua,
    'snapshot rotation cannot evict the last trusted account payload');
  write(saved('B'), lua('B', 0));
  current = scan();
  verify(count(current) === 11, 'empty character table is protected');
  scan(['-AcceptSource', protectedSource.sourceKey, '-AcceptFingerprint', oldToken], 'ACCEPT_CHANGED');
  write(saved('B'), lua('C', 10));
  current = scan();
  verify(count(current) === 11 && current.sources[1].lua === trustedLua, 'same-count GUID replacement is protected');
  write(saved('B'), 'AlterEgoDB = { global = { characters = {}, broken = ) } }');
  write(saved('B') + '.bak', lua('B', 10));
  current = scan();
  verify(count(current) === 11 && current.sources[1].degraded, 'invalid primary uses semantically valid backup');
  fs.unlinkSync(saved('B'));
  current = scan();
  verify(count(current) === 11 && current.sources[1].degraded, 'missing primary still reads backup');
  fs.unlinkSync(saved('B') + '.bak');
  current = scan();
  verify(count(current) === 11 && current.sources[1].protection.reason === 'source_missing', 'missing account is retained');
  write(saved('A'), lua('A', 1, week + 604800));
  current = scan();
  verify(count(current) === 11 && count(history(week)) === 10, 'each source remains in its own reset bucket when another source advances');
  verify(count(history(week + 604800)) === 1, 'old preserved progress is not inserted into a new week');
  fs.unlinkSync(saved('A'));
  current = scan();
  verify(count(current) === 11 && current.sources.every(function (source) { return source.protection; }),
    'loss of every source still exposes the preserved board');
  config({ excludeAccounts: ['B'] });
  current = scan();
  verify(count(current) === 1, 'explicit account exclusion is respected');
  write(saved('A'), lua('A', 2, week + 604800));
  scan();
  write(saved('A'), lua('A', 1, week + 604800));
  current = scan();
  verify(count(current) === 2, 'two-to-one shrinkage is protected');
  protectedSource = current.sources[0];
  current = scan(['-AcceptSource', protectedSource.sourceKey, '-AcceptFingerprint', protectedSource.protection.fingerprint]);
  verify(count(current) === 1 && !current.sources[0].protection, 'explicit acceptance adopts the current source');
  verify(count(scan()) === 1, 'acceptance persists');
  const semanticLua = 'OtherDB = { ["Player-decoy"] = {} }\n-- ["Player-comment"] = {}\n'
    + 'AlterEgoDB = { ["global"] = { ["weeklyReset"] = ' + (week + 604800) + ', ["characters"] = {'
    + '["Player-A-\\048"] = { info = { name = "Fixture" }, currentSeason = 18, '
    + 'note = [==[ } ["Player-fake"] = { } ]==], another = "\\u{41}\\x42\\z   C", flag = false, value = -1.25e+2 },'
    + '["Player-removed"] = nil --[[ skipped inline function ]]\n} } }\n';
  write(saved('A'), semanticLua);
  current = scan();
  verify(count(current) === 1 && !current.sources[0].protection,
    'literal parser matches JS for escaped keys, comments, long strings, numbers and nil');
  const recoveryState = fs.readFileSync(path.join(data, 'scan-state.json'), 'utf8');
  config({ excludeAccounts: ['A', 'B'] });
  verify(count(scan()) === 0, 'explicit exclusion of every source publishes an empty board');
  write(path.join(data, 'scan-state.json'), recoveryState);
  config({ includeFlavors: ['_classic_'] });
  verify(count(scan()) === 0, 'explicit flavor exclusion removes the old retail source');
  write(path.join(data, 'scan-state.json'), recoveryState);
  const secondGame = path.join(temporary, 'second-game');
  fs.mkdirSync(path.join(secondGame, '_retail_/Interface'), { recursive: true });
  write(path.join(secondGame, '_retail_/WTF/Account/A/SavedVariables/AlterEgo.lua'), lua('SECOND', 1));
  config({ wowPaths: [game, secondGame], excludeAccounts: ['B'] });
  current = scan();
  verify(count(current) === 2 && new Set(current.sources.map(function (source) { return source.id; })).size === 2,
    'same account names across installs retain distinct source and row identities');
  config({ wowPaths: [secondGame] });
  current = scan();
  verify(count(current) === 1 && current.sources[0].wowRoot === secondGame, 'explicit install change does not restore old sources');
  const endedReset = Math.floor(Date.now() / 1000) - 86400;
  write(path.join(secondGame, '_retail_/WTF/Account/A/SavedVariables/AlterEgo.lua'), lua('SECOND', 1, endedReset));
  scan();
  const endedPath = path.join(data, 'history', endedReset + '.js');
  const endedWeek = fs.readFileSync(endedPath, 'utf8');
  write(path.join(secondGame, '_retail_/WTF/Account/A/SavedVariables/AlterEgo.lua'), lua('SECOND', 0, endedReset));
  current = scan();
  scan(['-AcceptSource', current.sources[0].sourceKey, '-AcceptFingerprint', current.sources[0].protection.fingerprint]);
  verify(fs.readFileSync(endedPath, 'utf8') === endedWeek,
    'accepting a later deletion cannot rewrite an already ended week');
  write(path.join(secondGame, '_retail_/WTF/Account/A/SavedVariables/AlterEgo.lua'), lua('SECOND', 1));
  scan();
  config({ wowPaths: [secondGame] });
  write(path.join(secondGame, '_retail_/WTF/Account/A/SavedVariables/AlterEgo.lua'), lua('SECOND', 0));
  current = scan();
  const removalSource = current.sources[0];
  fs.unlinkSync(path.join(secondGame, '_retail_/WTF/Account/A/SavedVariables/AlterEgo.lua'));
  current = scan();
  scan(['-AcceptSource', removalSource.sourceKey, '-AcceptFingerprint', removalSource.protection.fingerprint], 'ACCEPT_CHANGED');
  current = scan(['-AcceptSource', current.sources[0].sourceKey, '-AcceptFingerprint', current.sources[0].protection.fingerprint]);
  verify(count(current) === 0, 'explicitly accepted missing source is removed');
  verify(count(scan()) === 0, 'accepted empty board stays usable on subsequent scans');
  const legacy = baseline.sources.map(function (source) {
    return '    {\n' + ['id', 'account', 'displayName', 'flavor', 'wowRoot', 'path', 'usedPath', 'degraded', 'size', 'mtime', 'mtimeLocal', 'lua']
      .map(function (field) { return '      ' + field + ': ' + JSON.stringify(source[field]) + ',\n'; }).join('') + '    },\n';
  }).join('');
  fs.unlinkSync(path.join(data, 'scan-state.json'));
  config();
  write(path.join(data, 'data.js'), 'window.AE_DATA = {\n  scannedAt: 1796500000,\n  sources: [\n' + legacy + '  ],\n};\n');
  write(saved('B'), lua('A', 1));
  current = scan();
  verify(count(current) === 11, 'first upgraded scan safely migrates legacy data.js before publishing');
  const published = fs.readFileSync(path.join(data, 'data.js'), 'utf8');
  config({ wowPaths: [path.join(temporary, 'missing-install')] });
  scan([], 'NO_WOW');
  verify(fs.readFileSync(path.join(data, 'data.js'), 'utf8') === published,
    'an unavailable explicitly configured install cannot silently fall back to another install');
  config();
  write(path.join(data, 'scan-state.json'), '{invalid');
  scan([], 'STATE_INVALID');
  verify(fs.readFileSync(path.join(data, 'data.js'), 'utf8') === published, 'damaged trusted state cannot overwrite current data');
  console.log('Scan protection: ' + checks + ' checks passed');
} finally {
  const resolved = path.resolve(temporary);
  if (path.dirname(resolved) !== path.resolve(os.tmpdir()) || !path.basename(resolved).startsWith('WowAltBoard-protection-')) {
    throw new Error('Unsafe test cleanup path');
  }
  fs.rmSync(resolved, { recursive: true, force: true });
}
