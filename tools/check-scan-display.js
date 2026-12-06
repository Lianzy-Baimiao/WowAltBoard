'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const stub = require('./dom-stub.js');
const ids = Array.from(fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8').matchAll(/id="([^"]+)"/g), function (match) { return match[1]; });
const environment = stub.makeEnv(ids);
environment.byId.tbody = stub.makeEl('tbody');
function withChildren(node) {
  Object.defineProperty(node, 'childNodes', { get: function () { return node.children; } });
  return node;
}
Object.keys(environment.byId).forEach(function (id) { withChildren(environment.byId[id]); });
environment.doc.createElement = function (tag) { return withChildren(stub.makeEl(tag)); };
environment.g.getComputedStyle = function () { return { getPropertyValue: function () { return ''; } }; };
environment.g.__AE_FORCE_LANG = 'zh';
['app/i18n.js', 'app/i18n-en.js', 'app/lua-parser.js', 'app/labels.js', 'app/model.js',
  'app/settings.js', 'app/columns.js', 'app/layouts.js', 'app/history.js', 'app/render.js', 'app/panel.js'].forEach(environment.load);
const application = environment.g.AE;
application.saveSettings = function () {};
application.openPanel = function () {};
const protection = { reason: 'characters_removed', previousCount: 2, currentCount: 1,
  capturedAt: 1796500000, fingerprint: 'b'.repeat(64) };
const raw = {
  scannedAt: 1796500300, addonTables: {
    'Currencies.lua': 'Data.currencies = { { id = 280562, currencyType = "item", seasonID = 18 } }'
  },
  sources: [{ id: 'source', sourceKey: 'a'.repeat(64), account: 'TEST', protection: protection,
    capturedAt: protection.capturedAt, weeklyReset: 1796860800,
    lua: 'AlterEgoDB = { global = { weeklyReset = 1796860800, characters = { ["Player-1"] = {'
      + 'info = { name = "Fixture", level = 90 }, currentSeason = 18, currencies = {'
      + '{ id = 280562, currencyType = "item", name = "晋升毒液石", quantity = 5, bagCount = 2 },'
      + '{ currencyID = 3008, currencyType = "crest", name = "Crest", quantity = 10 },'
      + '{ id = 280563, currencyType = "item", name = "Unknown bags", quantity = 3 } } } } } }'
  }],
  scanWarnings: [{ code: 'duplicate_guids', account: 'A', otherAccount: 'B' }]
};
const model = application.buildModel(raw);
const settings = application.settingsDefaults();
settings.panelTab = 'data';
application.state.model = model;
application.state.settings = settings;
application.state.columns = application.buildColumns(model);
const character = model.characters[0];
assert.strictEqual(character.currencies.byId[280562].bagCount, 2);
assert.strictEqual(character.currencies.byId[280563].bagCount, null);
assert.strictEqual(character.currencies.byId[3008].quantity, 10);
assert.ok(model.columns.currencyIds.includes(280562));
assert.ok(!model.columns.offSeasonCurrencies[280562]);
assert.strictEqual(application.Labels.currencyTypeZh.item, '物品');
const column = application.buildColumns(model).find(function (entry) { return entry.id === 'cur:280562'; });
const cell = stub.makeEl('td');
column.render(cell, character, { settings: settings });
assert.strictEqual(cell.textContent, '5');
assert.ok(cell.title.includes('2') && cell.title.includes('背包'));
assert.ok(column.headTitle().includes('itemID 280562'));
application.render(model, settings);
assert.ok(environment.byId['panel-body'].textContent.includes('确认接受当前变化'));
assert.ok(environment.byId['warning-text'].textContent.includes('扫描保护'));
assert.ok(environment.byId['warning-text'].textContent.includes('重复角色'));
assert.strictEqual(environment.byId['warning-close'].style.display, 'none');
settings.dismissedWarning = 'anything';
application.render(model, settings);
assert.notStrictEqual(environment.byId.warnings.style.display, 'none');
application.openDrawer(character);
assert.ok(environment.byId['drawer-body'].textContent.includes('采集于'));
assert.ok(environment.byId['drawer-body'].textContent.includes('背包'));
assert.ok(environment.byId['drawer-body'].textContent.includes('晋升毒液石'));
const distilled = application.distillForTest({ week: 1796860800, sources: raw.sources });
assert.ok(distilled['source/Player-1'].protection);
assert.strictEqual(distilled['source/Player-1'].capturedAt, protection.capturedAt);
assert.deepStrictEqual(application.distillForTest({ week: 1797465600, sources: raw.sources }), {});
const legacySource = Object.assign({}, raw.sources[0]);
delete legacySource.weeklyReset;
assert.deepStrictEqual(application.distillForTest({ week: 1797465600, sources: [legacySource] }), {},
  'legacy snapshots use the reset in their saved Lua instead of combining different weeks or regions');
assert.strictEqual(application.t('物品'), '物品');
const usReset = 1796742000;
const cnReset = usReset + 32 * 3600;
function regionalSource(id, reset, lastUpdate) {
  return { id: id, account: id, lua: 'AlterEgoDB = { global = { weeklyReset = ' + reset
    + ', characters = { ["Player-' + id + '"] = { lastUpdate = ' + lastUpdate
    + ', info = { name = "' + id + '", level = 90 }, mythicplus = { numCompletedDungeonRuns = { mythicPlus = 1 } } } } } }' };
}
const historyAt = usReset - 5 * 86400;
function historySource(id, reset, capturedAt, runs) {
  const source = regionalSource(id, reset, historyAt);
  if (capturedAt) source.capturedAt = capturedAt;
  source.lua = source.lua.replace('mythicPlus = 1', 'mythicPlus = ' + runs);
  return source;
}
const legacyHistory = [{ week: cnReset, capturedAt: historyAt, sources: [
  historySource('US', usReset, null, 3), historySource('CN', cnReset, null, 4)
] }];
const originalHistory = JSON.stringify(legacyHistory);
let historyWeeks = application.historyWeeksForTest(legacyHistory);
assert.deepStrictEqual(historyWeeks.map(function (entry) { return entry.week; }), [usReset, cnReset],
  'legacy mixed-region snapshots expose both real reset buckets');
assert.strictEqual(historyWeeks[0].characters['US/Player-US'].runs, 3);
assert.strictEqual(historyWeeks[1].characters['CN/Player-CN'].runs, 4);
assert.strictEqual(historyWeeks[0].characters['US/Player-US'].capturedAt, historyAt);
assert.strictEqual(JSON.stringify(legacyHistory), originalHistory, 'regrouping leaves raw historical snapshots intact');
const repeatedHistory = legacyHistory.concat([{ week: usReset + 604800, capturedAt: historyAt + 20, sources: [
  historySource('US', usReset + 604800, null, 1), historySource('CN', cnReset, null, 6)
] }]);
historyWeeks = application.historyWeeksForTest(repeatedHistory);
assert.strictEqual(historyWeeks[1].characters['CN/Player-CN'].runs, 6,
  'a source repeated in legacy files uses its latest capture within its actual reset');
assert.deepStrictEqual(application.historyWeeksForTest(repeatedHistory.slice().reverse()), historyWeeks,
  'manifest ordering cannot change the selected source capture');
const archivedHistory = legacyHistory.concat([{ week: cnReset, capturedAt: historyAt + 10, regional: true,
  sources: [historySource('CN', cnReset, historyAt + 10, 5)] }]);
historyWeeks = application.historyWeeksForTest(archivedHistory);
assert.strictEqual(historyWeeks[0].characters['US/Player-US'].runs, 3,
  'a retained legacy copy remains readable beside its rewritten canonical snapshot');
assert.strictEqual(historyWeeks[1].characters['CN/Player-CN'].runs, 5);
const sameTimeHistory = legacyHistory.concat([{ week: cnReset, capturedAt: historyAt, regional: true,
  sources: [historySource('CN', cnReset, historyAt, 8)] }]);
historyWeeks = application.historyWeeksForTest(sameTimeHistory);
assert.strictEqual(historyWeeks[1].characters['CN/Player-CN'].runs, 8,
  'canonical regional data wins payload ties with an archived legacy snapshot');
assert.deepStrictEqual(application.historyWeeksForTest(sameTimeHistory.slice().reverse()), historyWeeks);
sameTimeHistory[1].sources = [];
historyWeeks = application.historyWeeksForTest(sameTimeHistory);
assert.deepStrictEqual(historyWeeks[1].characters, {},
  'same-second canonical account removal is authoritative over archived payloads');
assert.deepStrictEqual(application.historyWeeksForTest(sameTimeHistory.slice().reverse()), historyWeeks);
const currentUS = { week: usReset, capturedAt: historyAt + 20,
  sources: [historySource('US', usReset, historyAt + 20, 7)] };
const retainedUS = historySource('US', usReset, historyAt + 5, 2);
retainedUS.protection = protection;
const retainedHistory = [{ week: cnReset, capturedAt: historyAt + 30, sources: [retainedUS] }, currentUS];
historyWeeks = application.historyWeeksForTest(retainedHistory);
assert.strictEqual(historyWeeks[0].characters['US/Player-US'].runs, 7,
  'a fresh snapshot cannot make an older retained source newer');
retainedUS.capturedAt = historyAt + 20;
retainedUS.lua = currentUS.sources[0].lua;
historyWeeks = application.historyWeeksForTest(retainedHistory);
assert.ok(historyWeeks[0].characters['US/Player-US'].protection,
  'the latest protection marker survives when the retained source capture is unchanged');
assert.strictEqual(historyWeeks[0].characters['US/Player-US'].capturedAt, historyAt + 20);
const acceptedRemoval = { week: usReset, capturedAt: historyAt + 40, sources: [] };
historyWeeks = application.historyWeeksForTest(retainedHistory.concat([acceptedRemoval]));
assert.deepStrictEqual(historyWeeks[0].characters, {},
  'an explicitly cleared current bucket must not be backfilled from legacy snapshots');
retainedHistory[0].capturedAt = historyAt + 50;
historyWeeks = application.historyWeeksForTest(retainedHistory.concat([acceptedRemoval]));
assert.deepStrictEqual(historyWeeks[0].characters, {},
  'an old retained source stays removed even inside a newer foreign snapshot');
const newerUS = { week: cnReset, capturedAt: historyAt + 60,
  sources: [historySource('US', usReset, historyAt + 60, 9)] };
historyWeeks = application.historyWeeksForTest([acceptedRemoval, newerUS]);
assert.strictEqual(historyWeeks[0].characters['US/Player-US'].runs, 9,
  'a genuinely newer source can supersede an older empty snapshot');
const replacedUS = historySource('US', usReset, historyAt + 70, 10);
replacedUS.lua = replacedUS.lua.replace('Player-US', 'Player-replacement');
historyWeeks = application.historyWeeksForTest([currentUS,
  { week: cnReset, capturedAt: historyAt + 70, sources: [replacedUS] }]);
assert.deepStrictEqual(Object.keys(historyWeeks[0].characters), ['US/Player-replacement'],
  'latest source payloads replace whole accounts instead of resurrecting removed characters');
const regionalModel = application.buildModel({ scannedAt: usReset - 3 * 86400, sources: [
  regionalSource('US', usReset, usReset - 6 * 86400),
  regionalSource('CN', cnReset, cnReset - 2 * 86400),
  regionalSource('CN-old', cnReset, cnReset - 8 * 86400),
  regionalSource('expired', usReset - 7 * 86400, usReset - 8 * 86400)
] });
const regionalSettings = application.settingsDefaults();
regionalSettings.weeklyActiveOnly = true;
application.state.model = regionalModel;
application.state.settings = regionalSettings;
assert.ok(application.isVisible(regionalModel.characters[0]), 'a US character active since Tuesday must not use the later CN week start');
assert.ok(application.isVisible(regionalModel.characters[1]), 'a CN character active in its own week stays visible');
assert.ok(!application.isVisible(regionalModel.characters[2]), 'a CN character from before its Thursday reset is not active this week');
assert.ok(!application.isVisible(regionalModel.characters[3]), 'an expired source cannot contribute activity to the current week');
console.log('Scan display: item totals/bags, optional column, preserved-data warnings, details, regional activity and legacy regional-history recovery passed');
