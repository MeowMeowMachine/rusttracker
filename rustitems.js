// Rust item ids (as Rust+ storage monitors report them) and short names (as Steam stats use them),
// mapped to the clan dashboard's farm resources. Unknown ids show up as "Item <id>".
'use strict';

const ITEMS = {
  '-151838493': ['wood', 'Holz'], '-2099697608': ['stones', 'Stein'], '-4031221': ['metal.ore', 'Metallerz'],
  '-1157596551': ['sulfur.ore', 'Sulfur-Erz'], '-1982036270': ['hq.metal.ore', 'HQM-Erz'], '69511070': ['metal.fragments', 'Metal Fragments'],
  '-1581843485': ['sulfur', 'Sulfur'], '317398316': ['metal.refined', 'HQ Metal'], '-932201673': ['scrap', 'Scrap'],
  '-858312878': ['cloth', 'Stoff'], '1381010055': ['leather', 'Leder'], '-1018587433': ['fat.animal', 'Tierfett'],
  '-946369541': ['lowgradefuel', 'Low Grade Fuel'], '-1938052175': ['charcoal', 'Charcoal'], '-265876753': ['gunpowder', 'Gunpowder'],
  '-321733511': ['crude.oil', 'Crude Oil'], '1719978075': ['bone.fragments', 'Knochen'], '-592016202': ['explosives', 'Explosives'],
  '1248356124': ['explosive.timed', 'C4'], '-742865266': ['ammo.rocket.basic', 'Rakete'], '-1321651331': ['ammo.rifle.explosive', 'Explo Ammo'],
  '-1211166256': ['ammo.rifle', '5.56 Munition'], '785728077': ['ammo.pistol', 'Pistolenmunition'], '-1685290200': ['ammo.shotgun', 'Schrot'],
  '73681876': ['techparts', 'Tech Trash'], '479143914': ['gears', 'Gears'], '95950017': ['metalpipe', 'Metal Pipe'],
  '-1021495308': ['metalspring', 'Metal Spring'], '1414245522': ['rope', 'Rope'], '1234880403': ['sewingkit', 'Sewing Kit'],
  '2019042823': ['tarp', 'Tarp'], '-1994909036': ['sheetmetal', 'Sheet Metal'], '176787552': ['riflebody', 'Rifle Body'],
  '573926264': ['semibody', 'Semi Body'], '1230323789': ['smgbody', 'SMG Body'], '-1673693549': ['propanetank', 'Propane Tank'],
  '1199391518': ['roadsigns', 'Road Signs'], '1079279582': ['syringe.medical', 'Medical Syringe'], '254522515': ['largemedkit', 'Large Medkit'],
  '-2072273936': ['bandage', 'Bandage'], '1568388703': ['diesel_barrel', 'Diesel'],
};

// item short name -> farm resource id (see RESOURCES in wipe-plan.js)
const SHORT_TO_RESOURCE = {
  wood: 'wood', stones: 'stone', stone: 'stone', 'metal.ore': 'metal_ore', 'sulfur.ore': 'sulfur_ore', 'hq.metal.ore': 'hqm_ore',
  'metal.fragments': 'metal', sulfur: 'sulfur', 'metal.refined': 'hqm', scrap: 'scrap', cloth: 'cloth', leather: 'leather',
  'fat.animal': 'fat', lowgradefuel: 'lgf', charcoal: 'charcoal', gunpowder: 'gunpowder', 'crude.oil': 'crude', 'bone.fragments': 'bone',
};

function itemInfo(id) {
  const it = ITEMS[String(id)];
  return it ? { short: it[0], name: it[1], resource: SHORT_TO_RESOURCE[it[0]] || null } : { short: null, name: `Item ${id}`, resource: null };
}

module.exports = { ITEMS, SHORT_TO_RESOURCE, itemInfo };
