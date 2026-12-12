import { expect, type Page } from "@playwright/test";

// Shared UI path. Publication and delivery must happen outside the browser.
export async function sendToIT(page: Page) {
  await page.getByRole("button", {name: "Connection", exact: true}).click();
  await page.getByRole("button", {name: "Start", exact: true}).click();
  await page.getByRole("button", {name: "Yes", exact: true}).click();
  await page.getByRole("button", {name: "Skip ahead and send this to IT"}).click();
  await page.getByLabel("Note for IT (optional)").fill("Relay pilot request");
  await page.getByRole("button", {name: "Send to IT", exact: true}).click();
  await expect(page.getByRole("heading", {name: "On its way."})).toBeVisible();
  const reference = await page.locator(".closing .ref").innerText();
  expect(reference).toMatch(/^RSV-[0-9]+$/);
  await expect(page.getByRole("button", {name: "See it in the IT desk"})).toHaveCount(0);
  await page.reload();
  await page.getByRole("button", {name: "My requests", exact: true}).click();
  await page.getByRole("button", {name: new RegExp(reference+"\\b")}).click();
  await expect(page.getByRole("heading", {name: reference, exact: true})).toBeVisible();
  const acknowledgement = page.getByText("Your support request has reached the IT desk.", {exact: false});
  await expect.poll(async () => {
    await page.getByRole("button", {name: "Refresh", exact: true}).click();
    await expect(page.getByRole("status").filter({hasText:"Loading requests"})).toHaveCount(0);
    return acknowledgement.count();
  }, {timeout: 20000, intervals: [500,1000,2000]}).toBe(1);
  return reference;
}
