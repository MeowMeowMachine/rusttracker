// Shared lists for the clan dashboard and the wipe plan template that every new wipe starts from.
// Priority: 1 = Kritisch, 2 = Hoch, 3 = Mittel, 4 = Optional. Inside a phase the dashboard sorts by priority.
// Game facts as of Dec 2026: since the "Printed and Polished" update (Nov 2026) the tech trees cost
// blueprint fragments (T1), pages (T2) and books (T3) instead of scrap; the Research Table still costs scrap.
// Workbench recipes changed several times in 2025/2026, so the plan says "check the cost at the bench".
'use strict';

// when: rough time after the wipe; name: what the phase is about
const PHASES = [
  { id: 'prep', when: 'Vor dem Wipe', name: 'Vorbereitung', hint: 'Planung, Rollen, Bauplatz' },
  { id: 'start', when: 'Erste Stunde', name: 'Überleben & Bauplatz', hint: 'Tools, Starter-Base, TC, Bags' },
  { id: 'early', when: 'Tag 1', name: 'Early Game', hint: 'Workbench 1, Fragmente, Stein-Base' },
  { id: 't2', when: 'Tag 1–2', name: 'Tier 2', hint: 'Workbench 2, Seiten, Base härten' },
  { id: 'mid', when: 'Tag 2–4', name: 'Tier 3 & Mid-Wipe', hint: 'Workbench 3, Bücher, Turrets, erste Raids' },
  { id: 'late', when: 'Ab Tag 4', name: 'Late-Wipe', hint: 'Raids, Monumente, Base halten' },
  { id: 'end', when: 'Wipe-Ende', name: 'Endspurt', hint: 'Alles raushauen, Recap, nächster Wipe' },
];

const PRIORITIES = [
  { id: 1, name: 'Kritisch' }, { id: 2, name: 'Hoch' }, { id: 3, name: 'Mittel' }, { id: 4, name: 'Optional' },
];

const CATEGORIES = [
  { id: 'Orga', icon: '📋' }, { id: 'Base', icon: '🏠' }, { id: 'Farm', icon: '⛏️' }, { id: 'Tech', icon: '🔬' },
  { id: 'Comps', icon: '⚙️' }, { id: 'Monumente', icon: '🏭' }, { id: 'PvP', icon: '🔫' }, { id: 'Verteidigung', icon: '🛡️' },
  { id: 'Elektrik', icon: '⚡' }, { id: 'Raid', icon: '💣' }, { id: 'Mobilität', icon: '🚁' }, { id: 'Versorgung', icon: '🍖' },
];

// role tags for members (and suggested roles on tasks); custom tags are allowed too
const ROLES = [
  { id: 'Leader', icon: '👑', color: '#e3b341' },
  { id: 'Farmer', icon: '⛏️', color: '#7fb069' },
  { id: 'Comps', icon: '⚙️', color: '#a3acb9' },
  { id: 'PvP', icon: '🔫', color: '#e5534b' },
  { id: 'Builder', icon: '🧱', color: '#c98b5b' },
  { id: 'Elektrik', icon: '⚡', color: '#f2cc60' },
  { id: 'Raider', icon: '💣', color: '#f0883e' },
  { id: 'Defender', icon: '🛡️', color: '#539bf5' },
  { id: 'Roamer', icon: '🧭', color: '#3fb9a5' },
  { id: 'Monumente', icon: '🏭', color: '#a68bfa' },
  { id: 'Crafter', icon: '🔨', color: '#d4a373' },
  { id: 'Scout', icon: '👁️', color: '#8ecae6' },
  { id: 'Pilot', icon: '🚁', color: '#94c973' },
];

// farm log resources; quick = amounts for the one-click buttons
const BIG = [500, 1000, 2500, 5000, 10000], MID = [50, 100, 250, 500, 1000], SMALL = [1, 5, 10, 25, 100];
const RESOURCES = [
  { id: 'wood', name: 'Holz', icon: '🪵', quick: BIG },
  { id: 'stone', name: 'Stein', icon: '🪨', quick: BIG },
  { id: 'metal_ore', name: 'Metallerz', icon: '⛏️', quick: BIG },
  { id: 'sulfur_ore', name: 'Sulfur-Erz', icon: '🟡', quick: BIG },
  { id: 'hqm_ore', name: 'HQM-Erz', icon: '🔹', quick: MID },
  { id: 'metal', name: 'Metal Fragments', icon: '🔩', quick: BIG },
  { id: 'sulfur', name: 'Sulfur', icon: '💛', quick: BIG },
  { id: 'hqm', name: 'HQ Metal', icon: '🔷', quick: MID },
  { id: 'scrap', name: 'Scrap', icon: '♻️', quick: MID },
  { id: 'comps', name: 'Komponenten', icon: '⚙️', quick: SMALL },
  { id: 'bp_frag', name: 'Blueprint-Fragmente', icon: '📄', quick: SMALL },
  { id: 'bp_page', name: 'Blueprint-Seiten', icon: '📃', quick: SMALL },
  { id: 'bp_book', name: 'Blueprint-Bücher', icon: '📘', quick: SMALL },
  { id: 'cloth', name: 'Stoff', icon: '🧵', quick: MID },
  { id: 'leather', name: 'Leder', icon: '🟫', quick: MID },
  { id: 'fat', name: 'Tierfett', icon: '🥓', quick: MID },
  { id: 'bone', name: 'Knochen', icon: '🦴', quick: MID },
  { id: 'lgf', name: 'Low Grade Fuel', icon: '🛢️', quick: MID },
  { id: 'charcoal', name: 'Charcoal', icon: '⬛', quick: BIG },
  { id: 'gunpowder', name: 'Gunpowder', icon: '💥', quick: MID },
  { id: 'crude', name: 'Crude Oil', icon: '🛢', quick: MID },
  { id: 'food', name: 'Essen', icon: '🍖', quick: SMALL },
];

const t = (phase, priority, category, title, details, roles = []) => ({ phase, priority, category, title, details, roles });

const TEMPLATE = [
  // ---------- before the wipe ----------
  t('prep', 1, 'Orga', 'Server & Wipe-Zeit festlegen',
    'Server mit passendem Teamlimit und Wipe-Rhythmus wählen. Force-Wipe ist am ersten Donnerstag im Monat um 19:00 UTC (20:00 Uhr Winterzeit, 21:00 Uhr Sommerzeit). Alle sind pünktlich online.', ['Leader']),
  t('prep', 1, 'Orga', 'Rollen verteilen & Aufgaben zuweisen',
    'Jedem unter „Team“ seine Tags geben (Farmer, Comps, PvP, Builder …) und hier im Plan die Aufgaben zuweisen. So weiß jeder ab Minute 1, was seine Priorität ist.', ['Leader']),
  t('prep', 2, 'Base', 'Bauplatz + 2 Ausweichplätze auf der Map wählen',
    'Map vorab ansehen (z. B. rustmaps.com): Nähe zu Recycler, Stein- und Sulfur-Nodes und Wasser, nicht direkt neben großen Monumenten. Grid-Koordinaten in den Wipe-Infos eintragen.', ['Builder', 'Scout']),
  t('prep', 2, 'Base', 'Base-Design festlegen',
    'Starter (2×1 oder 2×2) und Ausbau-Plan mit Airlock, Honeycomb und Shooting Floor vorher abstimmen – spart am Wipe-Tag viel Zeit.', ['Builder']),
  t('prep', 2, 'Orga', 'Treffpunkt, Voice & Callouts klären',
    'Spawn-Strand bzw. Treffpunkt ausmachen, Voice-Channel bereit, Callouts in Grid-Koordinaten. Codes nur im Voice teilen, nie im Chat.', ['Leader']),
  t('prep', 3, 'Orga', 'Clan-Agent starten & combatlog binden',
    'Unter „Kills“ den Clan-Agent laden und starten – er liest nur die Datei output_log.txt und fasst das Spiel nicht an (Anti-Cheat-sicher). In der F1-Konsole einmal  bind k combatlog  eingeben: nach jedem Tod K drücken, dann steht der ganze Kampf im Kill-Feed.'),

  // ---------- wipe start, first hour ----------
  t('start', 1, 'Farm', 'Steine & Holz sammeln, Stein-Tools craften',
    'Stone Hatchet + Stone Pickaxe, dazu Speer oder Bogen. Nicht alleine rumlaufen – zusammen farmen.', ['Farmer']),
  t('start', 1, 'Base', 'Bauplatz sichern: Starter-Base bauen',
    'Kleine 2×1 oder 2×2 Base mit Tür. Sobald genug Steine da sind, sofort auf Stein upgraden.', ['Builder']),
  t('start', 1, 'Base', 'Tool Cupboard (TC) setzen & alle autorisieren',
    'TC als Erstes in die Base, alle Teammates autorisieren und Upkeep-Ressourcen (Holz/Stein) einlagern. Ohne TC kann jeder an eurer Base bauen.', ['Builder']),
  t('start', 1, 'Base', 'Schloss an jede Tür (Code Lock sobald möglich)',
    'Erst Key Lock, sobald 100 Metal Fragments da sind Code Locks. Code nur im Voice teilen.', ['Builder']),
  t('start', 1, 'Base', 'Sleeping Bags setzen & an alle verteilen',
    'Bags in der Base und 1–2 als Backup draußen. Bags an Teammates übertragen (Bag anschauen, E gedrückt halten), damit jeder an der Base spawnt.'),
  t('start', 2, 'Farm', 'Hanf / Stoff sammeln',
    'Cloth für Sleeping Bags, Bandagen und Kleidung. Hanf wächst überall auf Wiesen.', ['Farmer']),
  t('start', 2, 'PvP', 'Verteidigung: Bogen, Pfeile, Speere',
    'Hunting Bow + Pfeile für jeden, ein paar Speere in der Base. Fremde am Bauplatz sofort vertreiben.', ['PvP', 'Defender']),
  t('start', 2, 'Comps', 'Straßen-Barrels & Kisten looten',
    'Barrels und Kisten an Straßen bringen Scrap, Komponenten und Blueprint-Fragmente – die braucht ihr ab jetzt für den T1-Tech-Tree.', ['Comps', 'Roamer']),
  t('start', 2, 'Base', 'Furnace bauen & Erz schmelzen',
    'Ofen in die Base, Metallerz rein (Holz als Brennstoff). Metal Fragments für Code Locks, Workbench und Türen.', ['Crafter']),
  t('start', 3, 'Versorgung', 'Essen & Wasser sichern',
    'Pilze, Kürbisse, Fleisch (am Lagerfeuer kochen). Wasserflasche besorgen.'),

  // ---------- day 1: early game ----------
  t('early', 1, 'Tech', 'Workbench Level 1 bauen',
    'Kosten am Bench prüfen (zuletzt ca. 500 Holz + 100 Metal Fragments). Erst mit Workbench 1 lassen sich T1-Items im Tech-Tree freischalten und craften.', ['Crafter']),
  t('early', 1, 'Tech', 'Blueprint-Fragmente farmen (T1-Tech-Tree)',
    'Seit dem Update „Printed and Polished“ (Nov. 2026) kosten Tech-Tree-Freischaltungen keinen Scrap mehr: T1 = Blueprint-Fragmente, T2 = Seiten, T3 = Bücher. Fragmente gibt es in Straßen-Barrels und normalen Kisten. 10 Fragmente lassen sich im Inventar zu 1 Seite aufwerten.', ['Comps', 'Roamer']),
  t('early', 1, 'Tech', 'Wichtigste T1-Blueprints lernen',
    'Zuerst was die Base sicher macht und Kämpfe gewinnt: bessere Türen, eine brauchbare Waffe, Medizin. Gefundene Items lassen sich gezielt am Research Table lernen (kostet weiterhin Scrap).', ['Crafter']),
  t('early', 1, 'Base', 'Base komplett auf Stein + Airlock',
    'Alle Wände und Decken auf Stein, Eingang als Airlock (zwei Türen hintereinander), keine offenen Fenster.', ['Builder']),
  t('early', 1, 'Base', 'Sheet Metal Doors statt Holztüren',
    'Holztüren sind mit Feuer schnell offen. Sheet Metal Doors an alle Außentüren.', ['Builder', 'Crafter']),
  t('early', 2, 'Tech', 'Research Table bauen',
    'Damit lernt ihr gefundene Items (Waffen, Türen, Werkzeuge) direkt – kostet Scrap pro Item.', ['Crafter']),
  t('early', 2, 'Comps', 'Recycler-Runs: Komponenten zu Scrap & Material',
    'Nicht benötigte Comps am Recycler (Outpost, Bandit Camp, Monumente) recyceln. Gears, Springs und Pipes für Waffen und Türen behalten!', ['Comps']),
  t('early', 2, 'Farm', 'Metallerz & Sulfur-Erz farmen',
    'Pickaxe oder Salvaged Icepick, Nodes rund um die Base abfarmen. Sulfur von Anfang an horten – das ist eure Raid- und Munitions-Währung.', ['Farmer']),
  t('early', 2, 'Farm', 'Tiere jagen: Leder, Tierfett, Fleisch',
    'Tierfett + Stoff = Low Grade Fuel (Ofen, Fackeln, Miner\'s Hat). Leder für Kleidung und Rüstung.', ['Farmer']),
  t('early', 2, 'Monumente', 'Kleine Monumente looten',
    'Gas Station, Supermarket, Lighthouse, Satellite Dish: Kisten, Comps, Fragmente, oft ein Recycler in der Nähe.', ['Comps', 'Monumente', 'Roamer']),
  t('early', 2, 'PvP', 'Erste Waffen & Rüstung',
    'Vom Bogen zu Crossbow, Revolver oder Double Barrel (je nach Tech-Tree); Holz- oder Knochen-Rüstung, Roadsign wenn möglich.', ['PvP']),
  t('early', 2, 'Base', 'Öfen-Batterie & Kisten-System',
    'Mehrere Furnaces für Metall und Sulfur, Kisten nach Ressourcen sortieren und beschriften.', ['Crafter']),
  t('early', 3, 'Orga', 'Upkeep-Timer im Dashboard stellen',
    'Im TC steht, wie lange der Upkeep reicht. In der Übersicht einen Timer setzen, damit niemand das Auffüllen vergisst.', ['Leader']),
  t('early', 3, 'Versorgung', 'Wasser & Pflanzbeete',
    'Water Barrel bzw. Water Catcher und Pflanzbeete (Kürbis, Mais) – spart Essenssuche.'),

  // ---------- day 1–2: tier 2 ----------
  t('t2', 1, 'Tech', 'Workbench Level 2 bauen',
    'Braucht Metal Fragments + High Quality Metal (Kosten am Bench prüfen – das Rezept wurde 2025/2026 mehrfach geändert). Danach T2-Tech-Tree mit Blueprint-Seiten.', ['Crafter']),
  t('t2', 1, 'Tech', 'Blueprint-Seiten sammeln (T2-Tech-Tree)',
    'Monument-Puzzles (Keycard- und Fuse-Räume), Supply Drops (2 Seiten), Military Crates mit kleiner Chance – oder 10 Fragmente zu 1 Seite aufwerten.', ['Comps', 'Monumente']),
  t('t2', 1, 'Base', 'Kern härten: Sheet Metal & Garage Doors',
    'Loot- und TC-Raum auf Sheet Metal upgraden, Garage Doors als Innentüren. Loot auf mehrere Räume verteilen.', ['Builder']),
  t('t2', 1, 'Base', 'Honeycomb (Waben) um den Kern',
    'Zusätzliche Wand- und Fundament-Schichten rund um den Kern vervielfachen die Raid-Kosten – der günstigste Schutz überhaupt.', ['Builder']),
  t('t2', 2, 'Tech', 'T2-Waffen & Medizin lernen',
    'z. B. Semi-Automatic Rifle, Thompson oder Custom SMG und Medical Syringes – damit gewinnt ihr die meisten Mid-Game-Kämpfe.', ['Crafter', 'PvP']),
  t('t2', 2, 'Verteidigung', 'Fallen & Turrets in die Airlocks',
    'Shotgun Traps, Flame Turrets und später Auto Turrets in Eingang und Airlock gegen Door-Camper und Raider.', ['Defender', 'Builder']),
  t('t2', 2, 'Monumente', 'Mittlere Monumente mit Keycards',
    'Train Yard, Water Treatment, Power Plant, Airfield, Military Tunnels: Keycard- und Fuse-Puzzles bringen Seiten und bessere Kisten. Nur mit Ausrüstung und zu zweit.', ['Monumente', 'PvP']),
  t('t2', 2, 'Farm', 'Sulfur-Stack aufbauen (Ziel 10k+)',
    'Für Explosive Ammo, Satchels, C4 und Raketen. Ofen-Plätze für Sulfur reservieren.', ['Farmer']),
  t('t2', 2, 'Farm', 'Charcoal & Gunpowder herstellen',
    'Holz im Ofen ergibt Charcoal; daraus mit Sulfur Gunpowder craften – die Grundlage für Munition und Sprengstoff.', ['Crafter']),
  t('t2', 2, 'Elektrik', 'Strom: Solar/Wind + Batterie',
    'Für Licht, Turrets und Alarme. Smart Alarm mit Rust+ schickt Raid-Warnungen aufs Handy.', ['Elektrik']),
  t('t2', 1, 'Elektrik', 'Raid-Alarm bauen & mit Rust+ koppeln',
    'Seismic Sensor (meldet Explosionen in der Nähe, Workbench 2) mit Strom an einen Smart Alarm hängen. Den Smart Alarm per Rust+ koppeln und im Dashboard unter „Alarm & Rust+“ eintragen: Dann klingeln bei einem Raid alle Handys. Storage Monitor an den TC hängen und ebenfalls koppeln, dann zeigt das Dashboard Upkeep und Bestand.', ['Elektrik', 'Defender']),
  t('t2', 3, 'Mobilität', 'Minicopter oder Boot besorgen',
    'Mobilität für Monument-Runs, Outpost/Bandit-Camp-Shops und Oil Rig. Fuel nicht vergessen.', ['Pilot']),
  t('t2', 3, 'Base', 'Shooting Floor & Dach-Peaks',
    'Ein Stockwerk mit Embrasures zum Verteidigen bei Online-Raids, Dach mit Peek-Möglichkeit.', ['Builder', 'Defender']),
  t('t2', 3, 'Base', 'Stash- oder Backup-Base',
    'Kleine Zweitbase oder vergrabene Stashes mit Kits und Sulfur – falls die Hauptbase fällt.', ['Builder']),

  // ---------- day 2–4: mid wipe ----------
  t('mid', 1, 'Tech', 'Workbench Level 3 bauen',
    'Metal Fragments + viel High Quality Metal (Kosten am Bench prüfen). Ab jetzt T3-Tech-Tree mit Blueprint-Büchern.', ['Crafter']),
  t('mid', 1, 'Tech', 'Blueprint-Bücher sammeln (T3)',
    'Hackable Locked Crates (Oil Rig, Cargo Ship, Chinook-Drop) enthalten 2 Bücher, Elite Crates mit ca. 10 % Chance. Gruppen-Runs planen.', ['PvP', 'Monumente']),
  t('mid', 1, 'PvP', 'T3-Waffen & Metal-Rüstung',
    'Assault Rifle, Bolt Action, Metal Facemask und Chestplate – das Endgame-Kit. Kits in der Base vorbereiten.', ['Crafter', 'PvP']),
  t('mid', 1, 'Verteidigung', 'Auto Turrets mit Strom',
    'Turrets an Eingängen und auf dem Dach, an einer Batterie mit Puffer. Autorisierung aller Teammates prüfen.', ['Elektrik', 'Defender']),
  t('mid', 2, 'Monumente', 'Oil Rig / Cargo Ship / Launch Site',
    'Locked Crates (Bücher), Elite Crates, HQM. Nur in voller Gruppe, Rückweg absichern.', ['PvP', 'Monumente', 'Pilot']),
  t('mid', 2, 'Raid', 'Raid-Ziele scouten',
    'Gegner im Tracker beobachten: Das Gegner-Radar zeigt, wann sie offline sind. Base-Typ notieren und den Sulfur-Bedarf im Raid-Rechner ausrechnen.', ['Scout', 'Raider']),
  t('mid', 2, 'Raid', 'Sprengstoff craften: Explo Ammo, Satchels, C4, Raketen',
    'C4 braucht Tech Trash, Raketen brauchen Metal Pipes – rechtzeitig sammeln. Raid-Kits in eine eigene Kiste.', ['Raider', 'Crafter']),
  t('mid', 2, 'Base', 'Kern auf Armored + mehr Honeycomb',
    'HQM in einen Armored-Kern und weitere Honeycomb-Schichten stecken – vor allem um TC und Loot.', ['Builder']),
  t('mid', 2, 'Elektrik', 'Industrial: Conveyor & Auto-Sortierung',
    'Öfen automatisch befüllen und Loot sortieren – spart jeden Tag viel Zeit.', ['Elektrik']),
  t('mid', 3, 'PvP', 'Bradley & Patrol Heli',
    'Viel HQM und Elite-Loot, aber nur mit voller Ausrüstung und genug Munition.', ['PvP']),
  t('mid', 3, 'Farm', 'Quarry / Pumpjack an Monumenten',
    'Sulfur- oder HQM-Quarry bzw. Pumpjack mit Diesel laufen lassen und bewachen.', ['Farmer']),
  t('mid', 3, 'Orga', 'Online-Raid-Verteidigung planen',
    'Wer verteidigt wo? Bags in der Base, Munitionskisten am Shooting Floor, Callouts absprechen.', ['Leader', 'Defender']),

  // ---------- day 4+: late wipe ----------
  t('late', 1, 'Raid', 'Raids planen & durchziehen',
    'Ziel, Uhrzeit (wenn der Gegner offline ist – Radar!), Sulfur-Bedarf und Rollen festlegen: Raider, Defender, Scout. Timer für den Raid-Start setzen.', ['Raider', 'Leader']),
  t('late', 1, 'Base', 'Upkeep & Base-Wartung',
    'Upkeep auffüllen, beschädigte Wände reparieren, Fallen und Turrets nachladen.', ['Builder']),
  t('late', 2, 'Verteidigung', 'Base weiter härten',
    'Armored Walls und Türen nachrüsten, mehr Honeycomb, Bunker-Eingang, High External Walls.', ['Builder', 'Defender']),
  t('late', 2, 'Monumente', 'Regelmäßige Elite- & Locked-Crate-Runs',
    'Oil Rig, Cargo, Launch Site, Underwater Labs – HQM und Bücher für den Rest des Tech-Trees.', ['Monumente', 'PvP']),
  t('late', 2, 'Farm', 'Sulfur-Nachschub stabil halten',
    'Weiter farmen und recyceln – Raids und Verteidigung verbrauchen viel.', ['Farmer']),
  t('late', 3, 'PvP', 'Roaming: Monumente kontrollieren',
    'Als Gruppe Monumente und die Gegend um Outpost kontrollieren, Loot abfangen.', ['Roamer', 'PvP']),
  t('late', 3, 'Base', 'Loot auf mehrere Bases verteilen',
    'Gegen Totalverlust: einen Teil des Loots in die Zweitbase oder in Stashes.', ['Builder']),

  // ---------- wipe end ----------
  t('end', 1, 'Raid', 'Wipe-Ende: Sulfur & Loot verbrauchen',
    'Am letzten Tag alles in Raids und Kämpfe stecken – beim Wipe verschwindet es sowieso.', ['Raider', 'PvP']),
  t('end', 2, 'Orga', 'Wipe-Recap im Dashboard',
    'Kill-Feed, Farm-Stats und erledigte Aufgaben anschauen: Was lief gut, was nicht? Rollen für den nächsten Wipe anpassen.', ['Leader']),
  t('end', 3, 'Orga', 'Nächsten Wipe anlegen',
    'Im Wipe-Plan „Neuer Wipe“: frischer Plan aus dieser Vorlage oder die Aufgaben vom letzten Wipe übernehmen.', ['Leader']),
];

module.exports = { PHASES, PRIORITIES, CATEGORIES, ROLES, RESOURCES, TEMPLATE };
