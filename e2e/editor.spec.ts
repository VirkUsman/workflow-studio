import { expect, test, type Page } from "@playwright/test";

async function addNode(page: Page, type: string) {
  await page.getByLabel("Node type", { exact: true }).selectOption(type);
  await page.getByRole("button", { name: "Add node" }).click();
}

async function connect(page: Page, from: string, to: string) {
  await page.getByTestId(`port-out-${from}`).click();
  await page.getByTestId(`port-in-${to}`).click();
}

test("editor rejects a cycle, then builds, runs and inspects a dead letter", async ({ page }) => {
  await page.goto("/editor");
  await page.getByLabel("Workflow name").fill("e2e pipeline");

  await addNode(page, "noop"); // n1
  await addNode(page, "noop"); // n2
  await addNode(page, "fail"); // n3
  await addNode(page, "noop"); // n4
  await expect(page.getByTestId("valid")).toBeVisible();

  await connect(page, "n1", "n2");
  await connect(page, "n2", "n3");
  await connect(page, "n3", "n4");
  await expect(page.getByTestId("edge-n1-n2")).toBeAttached();
  await expect(page.getByTestId("edge-n3-n4")).toBeAttached();

  // a back edge makes a cycle: the editor names it and blocks saving
  await connect(page, "n3", "n1");
  await expect(page.getByTestId("issues")).toContainText("cycle");
  await expect(page.getByRole("button", { name: "Save and run" })).toBeDisabled();
  await page.getByTestId("edge-n3-n1").locator("path").nth(1).dispatchEvent("click");
  await page.getByRole("button", { name: "Delete selected" }).click();
  await expect(page.getByTestId("valid")).toBeVisible();

  // drag a node: its position changes
  const before = await page.getByTestId("node-n4").boundingBox();
  await page.getByTestId("node-n4").locator("rect").hover();
  await page.mouse.down();
  await page.mouse.move(before!.x + 60, before!.y + 120, { steps: 5 });
  await page.mouse.up();
  const after = await page.getByTestId("node-n4").boundingBox();
  expect(Math.abs(after!.y - before!.y)).toBeGreaterThan(40);

  // the failing node gets two quick attempts
  await page.getByTestId("node-n3").locator("rect").click();
  await page.getByLabel("Max attempts").fill("2");
  await page.getByLabel("Backoff base (ms)").fill("20");

  await page.getByRole("button", { name: "Save and run" }).click();
  await expect(page).toHaveURL(/\/runs\/[0-9a-f-]{36}/);
  const runShort = page.url().split("/runs/")[1].slice(0, 8);

  await expect(page.getByTestId("run-status")).toHaveText("failed", { timeout: 20_000 });
  await expect(page.getByTestId("row-n1")).toContainText("succeeded");
  await expect(page.getByTestId("row-n3")).toContainText("dead");
  await expect(page.getByTestId("row-n4")).toContainText("skipped");

  await page.getByRole("main").getByRole("link", { name: "dead letters" }).click();
  const row = page.getByRole("row").filter({ hasText: runShort });
  await expect(row).toContainText("n3");
  await expect(row).toContainText("boom");
  await row.getByRole("button", { name: "Inspect" }).click();
  await expect(page.getByTestId("payload")).toContainText('"type": "fail"');

  // requeue: the node fails again, so a new dead letter replaces the handled one
  await row.getByRole("button", { name: "Requeue" }).click();
  await expect(page.getByTestId("note")).toHaveText("Requeued");
  await expect(async () => {
    await page.reload();
    await expect(page.getByRole("row").filter({ hasText: runShort })).toHaveCount(1);
  }).toPass({ timeout: 10_000 });
});
