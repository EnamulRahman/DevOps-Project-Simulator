// Play each portal as ONE continuous world: every ticket starts from your finished previous ticket
// (that's the default in the app). Each ticket must still start unsolved and be solvable from there.
const { load } = require("./engine.test.js");
let fail = 0;
for (const track of ["ecs", "eks"]) {
  const OD = load(track); let s = null;
  for (const [i, t] of OD.TICKETS.entries()) {
    s = i === 0 ? t.setup() : OD.carryWorld(s, t);
    if (t.checks(s).every((c) => c.ok)) { console.log(`✗ ${t.id}: already passes when carried over`); fail++; }
    for (const step of OD.solutionOf(t, s)) OD.applyStep(s, step);
    const bad = t.checks(s).filter((c) => !c.ok);
    if (bad.length) { console.log(`✗ ${t.id} (carried): ${bad.map((c) => c.label).join(" | ")}`); fail++; } else console.log(`✓ ${t.id} carried`);
  }
}
process.exit(fail ? 1 : 0);
