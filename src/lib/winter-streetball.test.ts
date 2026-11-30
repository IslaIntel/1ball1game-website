import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CANCELED_SESSION_MESSAGE,
  WINTER_SCHEDULE,
  checkoutSessionError,
  winterSessionById,
  winterSessionFor,
  winterSessionText,
} from "./winter-streetball";

const wednesday = WINTER_SCHEDULE.find((day) => day.day === "Wednesday");
const fivePm = wednesday?.sessions.find((session) => session.time === "5–6 pm");

test("Wednesday 5–6 pm is the 4th grade boys team on the existing session id", () => {
  assert.ok(fivePm);
  assert.equal(fivePm.id, "winter-2026-wed-1700-4g");
  assert.equal(fivePm.group, "4th grade boys");
  assert.equal(fivePm.gender, "Male");
  assert.equal(fivePm.grade, "4th Grade");
  assert.equal(fivePm.grades, undefined);
  assert.equal(
    WINTER_SCHEDULE.flatMap((day) => day.sessions.map((session) => session.group)).includes(
      "4th and 5th grade girls",
    ),
    false,
  );
});

test("a 4th grade boy can still use the Wednesday 5–6 pm session", () => {
  assert.equal(
    checkoutSessionError([
      { sessionId: "winter-2026-wed-1700-4g", grade: "4th Grade", gender: "Male" },
    ]),
    null,
  );
  const session = winterSessionFor({
    sessionId: "winter-2026-wed-1700-4g",
    grade: "4th Grade",
    gender: "Male",
  });
  assert.equal(session && winterSessionText(session), "Wednesdays, 5–6 pm (4th grade boys)");
});

test("a saved girls signup is rejected and is not moved to the boys session", () => {
  for (const grade of ["4th Grade", "5th Grade"]) {
    assert.equal(
      checkoutSessionError([
        { sessionId: "winter-2026-wed-1700-4g", grade, gender: "Female" },
      ]),
      CANCELED_SESSION_MESSAGE,
    );
    assert.equal(
      winterSessionFor({ sessionId: "winter-2026-wed-1700-4g", grade, gender: "Female" }),
      null,
    );
  }
});

test("the other Wednesday boys session is unchanged", () => {
  const sixPm = winterSessionById("winter-2026-wed-1800-4b");
  assert.equal(sixPm?.group, "4th grade boys");
  assert.equal(sixPm?.time, "6–7 pm");
  assert.equal(sixPm?.gender, "Male");
});
