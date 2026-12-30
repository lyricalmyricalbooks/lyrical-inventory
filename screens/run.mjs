// The screen finder: node screens/run.mjs <find|shoot> --out folder [--pages a,b] [--map file] [--after]
//   find    opens the practice copy, presses everything, writes map.json (every screen and how to reach it) and missed.json
//   shoot   pictures of every screen in the map: day, night and phone
// screens/compare.mjs then says what a redesign changed. See screens/README.md.
import fs from "node:fs";
import path from "node:path";
import { serve } from "./app.mjs";
import { explore, indexList } from "./finder.mjs";
import { codeList } from "./list.mjs";
import CANT from "./recipes.mjs";
import { keyOf, shoot } from "./shoot.mjs";

const flag = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d; };
const what = process.argv[2], out = path.resolve(flag("out", "shots/screens"));
if (!["find", "shoot"].includes(what)) throw new Error("Say find or shoot (screens/README.md)");
fs.mkdirSync(out, { recursive: true });
const mapFile = path.resolve(flag("map", path.join(out, "map.json")));
const list = indexList(codeList());
const live = await serve();
try {
  if (what === "find") {
    const only = flag("pages")?.split(",");
    const starts = only ? live.starts.filter((s) => only.includes(s.page) || only.includes(s.name)) : live.starts;
    // Running some pages again (--pages) adds to what the folder already holds instead of replacing it.
    const kept = only && fs.existsSync(mapFile) ? JSON.parse(fs.readFileSync(mapFile, "utf8")).screens : [];
    const screens = [];
    const whole = () => { const again = new Set(screens.map(keyOf)); return [...screens, ...kept.filter((x) => !again.has(keyOf(x)))]; };
    const save = () => fs.writeFileSync(mapFile, JSON.stringify({ app: "inventory", screens: whole() }, null, 1));
    const { covered, stats } = await explore({ browser: live.browser, app: live.app, list, starts, minutes: Number(flag("minutes", 60)), perPage: Number(flag("per-page", 1)), depth: Number(flag("depth", 3)), log: (m) => { console.log(m); save(); }, found: async (s) => { screens.push(s); } });
    for (const x of whole()) for (const id of x.ids) covered.add(id);
    save();
    const why = (i) => Object.entries(CANT.cantOpen).find(([part]) => i.id.includes(part))?.[1] || CANT.byKind[i.kind];
    const missed = list.items.filter((i) => !covered.has(i.id)).map((i) => ({ ...i, why: why(i) }));
    fs.writeFileSync(path.join(out, "missed.json"), JSON.stringify(missed, null, 1));
    const count = (l) => l.reduce((o, i) => ({ ...o, [i.kind]: (o[i.kind] || 0) + 1 }), {});
    console.log({ ...stats, screens: whole().length, inCode: count(list.items), notOpened: count(missed) });
  } else {
    const map = JSON.parse(fs.readFileSync(mapFile, "utf8"));
    // Recipes are functions, so a saved map gets them back by name.
    for (const s of map.screens) { const r = live.app.recipes.find((x) => x.name && x.name === s.start.name); if (r) s.start = r; }
    await shoot({ ...live, map, out, near: process.argv.includes("--after") });
  }
} finally { await live.close(); }
process.exit(0);
