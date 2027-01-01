import assert from "node:assert/strict";
import test from "node:test";
import {
  GENDER_OPTIONS,
  clearGenderDrafts,
  genderForRow,
  genderForVoice,
  genderLabel,
  genderRowIds,
  isGenericSpeaker,
  speakerLabel,
  trackGenderWrite,
  voiceForGender,
  waitForGenderWrites,
} from "../src/components/voiceGender.ts";

test("character gender always maps to exactly one Khmer AI voice", () => {
  assert.equal(voiceForGender("female"), "km-KH-SreymomNeural");
  assert.equal(voiceForGender("male"), "km-KH-PisethNeural");
  assert.equal(genderForVoice("km-KH-SreymomNeural"), "female");
  assert.equal(genderForVoice("km-KH-PisethNeural"), "male");
  assert.deepEqual(
    GENDER_OPTIONS.map(option => [option.value, option.voice]),
    [
      ["female", "km-KH-SreymomNeural"],
      ["male", "km-KH-PisethNeural"],
    ],
  );
  assert.equal(genderLabel("female"), "Female — Sreymom voice");
  assert.equal(genderLabel("male"), "Male — Piseth voice");
});

test("legacy lines use their saved voice until a gender is assigned", () => {
  assert.equal(genderForRow({ gender: "female" }), "female");
  assert.equal(genderForRow({ gender: "male" }), "male");
  assert.equal(genderForRow({ voice: "km-KH-SreymomNeural" }), "female");
  assert.equal(genderForRow({ voice: "km-KH-PisethNeural" }), "male");
  assert.equal(genderForRow({}), "male");
});

test("placeholder speaker labels are distinguished from named characters", () => {
  assert.equal(isGenericSpeaker("Speaker 1"), true);
  assert.equal(isGenericSpeaker("说话人 2"), true);
  assert.equal(isGenericSpeaker("Alice"), false);
  assert.equal(isGenericSpeaker("Speaker A"), false);
  assert.equal(speakerLabel(""), "Speaker 1");
  assert.equal(speakerLabel(" Alice "), "Alice");
});

test("gender changes target all lines of a named character but one placeholder line", () => {
  const rows = [
    { id: "1", speaker: "Alice" },
    { id: "2", speaker: "Alice" },
    { id: "3", speaker: "Speaker 1" },
    { id: "4", speaker: "Speaker 1" },
  ];
  assert.deepEqual(genderRowIds(rows, rows[0]), ["1", "2"]);
  assert.deepEqual(genderRowIds(rows, rows[2]), ["3"]);
});

test("clearing saved gender drafts keeps other subtitle edits", () => {
  const drafts = {
    "1": { gender: "female", translated: "ក" },
    "2": { gender: "female" },
    "3": { translated: "ខ" },
  };
  assert.deepEqual(clearGenderDrafts(drafts, ["1", "2", "3"]), {
    "1": { translated: "ក" },
    "3": { translated: "ខ" },
  });
});

test("voice generation and rendering wait for in-flight gender saves", async () => {
  let finish;
  const write = new Promise(resolve => { finish = resolve; });
  let waited = false;
  const tracked = trackGenderWrite(write);
  const waiting = waitForGenderWrites().then(() => { waited = true; });
  await Promise.resolve();
  assert.equal(waited, false);
  finish("saved");
  await tracked;
  await waiting;
  assert.equal(waited, true);

  const failed = trackGenderWrite(Promise.reject(new Error("gender save failed")));
  failed.catch(() => {});
  await assert.rejects(waitForGenderWrites(), /gender save failed/);
});
