import type { Page } from "@playwright/test";

export class ImportHistoryPage {
  constructor(private readonly page: Page) {}

  get section() {
    return this.page.getByRole("region", { name: "Import history", exact: true });
  }

  get undoConfirmation() {
    return this.page.getByRole("group", { name: "Undo import confirmation", exact: true });
  }

  get undoResult() {
    return this.section.getByRole("status", { name: "Import undo result", exact: true });
  }

  async open(): Promise<void> {
    const navigationButton = this.page.getByRole("button", { name: "Import history", exact: true });
    if (await navigationButton.getAttribute("aria-pressed") !== "true") {
      await navigationButton.click();
    }
  }

  async requestUndo(fileName: string): Promise<void> {
    await this.section.getByRole("row")
      .filter({ hasText: fileName })
      .getByRole("button", { name: `Undo import ${fileName}`, exact: true })
      .click();
  }

  async confirmUndo(): Promise<void> {
    await this.undoConfirmation.getByRole("button", { name: "Confirm undo", exact: true }).click();
  }
}
