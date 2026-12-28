import assert from "node:assert/strict";

import { ResolveSchedule } from "../schedule";

describe("ResolveSchedule", () => {
  it("refuses a name that only Object.prototype answers", () => {
    assert.throws(
      () => ResolveSchedule("constructor"),
      /Unknown providerSchedule "constructor"; known: payment-interface/,
    );
  });
});
