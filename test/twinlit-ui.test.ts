import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { twinlitOptions } from "../apps/web/public/twinlit-ui.js";

const daily = { days: 3, timezone: "Africa/Cairo", labels: ["2026-12-15", "2026-12-16", "2026-12-17"], exams: [4, 0, 6], previous: [2, 2, 1], byModality: [{ modality: "CT", exams: 7 }, { modality: "MR", exams: 3 }] };
const o = (d = daily, c = 2, l = "en") => twinlitOptions(d, c, l) as any;

describe("Twinlit overview options from real figures", () => {
  it("real series, live: false, one side; a quiet day is a real zero", () => {
    const x = o();
    assert.equal(x.live, false); assert.equal(x.single, true);
    assert.deepEqual(x.data.kpi.life.series, [4, 0, 6]); assert.deepEqual(x.data.kpi.life.compare, [2, 2, 1]);
    assert.equal(x.data.kpi.life.value, 10); assert.equal(x.data.kpi.life.delta, "+100%");
    assert.equal(x.data.kpi.life.breakdown[0][1], "6"); assert.equal(x.data.kpi.life.breakdown[1][1], "0");
  });
  it("no previous period gives no percentage rather than an invented one", () => assert.equal(o({ ...daily, previous: [0, 0, 0] }).data.kpi.life.delta, "–"));
  it("attention is the open critical count; the feed lists real modalities", () => {
    const x = o(); assert.equal(x.data.alert.life.big, "2");
    assert.deepEqual(x.data.feed.life.items.map((i: any) => [i.title, i.time]), [["CT", "7"], ["MR", "3"]]);
  });
  it("slots without data are hidden; the note says where the figures come from; Arabic is available", () => {
    const x = o(); assert.deepEqual(x.hide, ["night", "rings", "range", "sleep", "insight"]);
    assert.match(x.note, /own records/); assert.match(o(daily, 0, "ar").note, /سجلات/);
  });
});
