import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

const accessible = async (page: Page) => expect((await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag2aaa"]).analyze()).violations).toEqual([]);

test("from an empty server to an acknowledged ticket", async ({ browser, page }) => {
  const problems: string[] = [];
  page.on("pageerror", (e) => problems.push(e.message));

  await test.step("the first visitor needs the setup code", async () => {
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Set up Resolve" })).toBeVisible();
    await accessible(page);
    await page.getByLabel("Setup code").fill("wrong");
    await page.getByLabel("Organization name").fill("Harbor College IT");
    await page.getByLabel("Your name").fill("Ada Admin");
    await page.getByLabel("Work email").fill("ada@harbor.test");
    await page.getByLabel("Choose a password").fill("three quiet lanterns");
    await page.getByRole("button", { name: "Create the help desk" }).click();
    await expect(page.getByRole("alert")).toContainText("setup code");
    await page.getByLabel("Setup code").fill(process.env.RESOLVE_SETUP_CODE!);
    await page.getByRole("button", { name: "Create the help desk" }).click();
    await expect(page.getByRole("heading", { name: "People" })).toBeVisible();
    await expect(page.locator(".wordmark-org")).toHaveText("Harbor College IT");
  });

  const invite = async (name: string, email: string, role: string) => {
    await page.getByLabel("Name", { exact: true }).fill(name);
    await page.getByLabel("Work email").fill(email);
    await page.getByRole("combobox", { name: "Role", exact: true }).selectOption({ label: role });
    await page.getByRole("button", { name: "Invite" }).click();
    const box = page.getByRole("group", { name: `Link for ${name}` });
    const link = await box.getByLabel("Link to send").inputValue();
    await accessible(page);
    await box.getByRole("button", { name: "Done" }).click();
    return link;
  };
  const techLink = await invite("Theo Tech", "theo@harbor.test", "Technician");
  const userLink = await invite("Uma User", "uma@harbor.test", "Requester");

  const join = async (link: string, password: string) => {
    const other = await (await browser.newContext()).newPage();
    other.on("pageerror", (e) => problems.push(e.message));
    await other.goto(link);
    await other.getByLabel("Choose a password").fill(password);
    await other.getByRole("button", { name: "Save and continue" }).click();
    await expect(other.getByRole("heading", { name: "What's going wrong?" })).toBeVisible();
    expect(other.url()).not.toContain("welcome");
    return other;
  };
  const user = await join(userLink, "copper kettle morning");
  const tech = await join(techLink, "seven paper boats");

  await test.step("a link works once", async () => {
    const again = await (await browser.newContext()).newPage();
    await again.goto(userLink);
    await expect(again.getByRole("heading", { name: "This link doesn’t work" })).toBeVisible();
  });

  await test.step("the requester is guided, then sends a ticket", async () => {
    await user.getByLabel("Describe the problem").fill("Wi-Fi connects but websites do not load.");
    await user.getByRole("button", { name: "Wi-Fi & Network" }).click();
    await user.getByRole("combobox", { name: "Device", exact: true }).selectOption("Laptop");
    await user.getByRole("combobox", { name: "System", exact: true }).selectOption("macOS");
    await user.getByRole("button", { name: "Start", exact: true }).click();
    await user.getByRole("button", { name: "Yes", exact: true }).click();
    await user.getByRole("button", { name: "Yes", exact: true }).click();
    await user.reload();
    await user.getByRole("button", { name: "All of them", exact: true }).click();
    await user.getByRole("button", { name: "Nothing changed", exact: true }).click();
    await user.getByRole("button", { name: "Skip ahead and send this to IT" }).click();
    await user.getByLabel("Add screenshot or photo").setInputFiles("tests/fixtures/support.png");
    await user.getByRole("button", { name: "Send to IT", exact: true }).click();
    await user.getByRole("button", { name: "View my requests" }).click();
  });

  await test.step("Relay delivers the confirmation", async () => {
    await expect(async () => {
      await user.getByRole("button", { name: "Refresh", exact: true }).click();
      await expect(user.locator(".message-system")).toHaveCount(1, { timeout: 1500 });
    }).toPass({ timeout: 30_000 });
    await expect(user.getByRole("button", { name: "View support.png" })).toBeVisible();
  });

  await test.step("the technician answers and the requester reads it", async () => {
    await tech.getByRole("button", { name: "IT desk" }).click();
    await tech.getByRole("button", { name: /^Open RSV.*Uma User/ }).click();
    await tech.getByLabel("Message", { exact: true }).fill("Try the guest network for now.");
    await tech.getByRole("button", { name: "Send & wait for reply" }).click();
    await expect(tech.locator(".ticket-workflow")).toContainText("Theo Tech");
    await user.getByRole("button", { name: "Refresh", exact: true }).click();
    await expect(user.getByText("Try the guest network for now.")).toBeVisible();
    await expect(tech.getByRole("button", { name: "People" })).toHaveCount(0);
  });

  await test.step("removing access ends the session", async () => {
    await page.reload();
    await page.getByRole("button", { name: "People" }).click();
    page.once("dialog", (d) => d.accept());
    await page.getByRole("button", { name: "Remove access for Uma User" }).click();
    await expect(page.getByText("Access removed").first()).toBeVisible();
    await user.getByRole("button", { name: "Refresh", exact: true }).click();
    await expect(user.getByRole("heading", { name: "Sign in" })).toBeVisible();
  });

  await test.step("someone can change their own password", async () => {
    await tech.reload();
    await tech.getByRole("button", { name: "Account", exact: true }).click();
    await tech.getByLabel("Current password").fill("seven paper boats");
    await tech.getByLabel("New password").fill("eight paper boats now");
    await tech.getByRole("button", { name: "Change password" }).click();
    await expect(tech.getByText("Password changed")).toBeVisible();
    await accessible(tech);
    await tech.getByRole("button", { name: /^Sign out/ }).click();
    await tech.getByLabel("Work email").fill("theo@harbor.test");
    await tech.getByLabel("Password").fill("eight paper boats now");
    await tech.getByRole("button", { name: "Sign in" }).click();
    await expect(tech.getByRole("heading", { name: "What's going wrong?" })).toBeVisible();
  });
  expect(problems).toEqual([]);
});
