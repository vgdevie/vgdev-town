// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { confirmDialog } from "./confirm-dialog";

describe("confirmDialog", () => {
  it.each([
    ["accept", true],
    ["cancel", false],
  ])("resolves %s as %s and removes itself", async (button, expected) => {
    const answer = confirmDialog({
      message: "Restart?",
      accept: "Update",
      cancel: "Cancel",
    });
    document
      .querySelector<HTMLButtonElement>(`.confirm-dialog__${button}`)!
      .click();
    await expect(answer).resolves.toBe(expected);
    expect(document.querySelector(".confirm-dialog")).toBeNull();
  });
});
