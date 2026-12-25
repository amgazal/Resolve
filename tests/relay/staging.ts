import { chromium, expect } from "@playwright/test";
import { sendToIT } from "./requester";

const { STAGING_UI_ORIGIN: ui, STAGING_SUPABASE_ORIGIN: db, STAGING_EMAIL: email,
  STAGING_PASSWORD: password, APPROVED_STAGING_ORIGIN: approved } = process.env;
if (!ui || !db || !email || !password || approved !== ui ||
    !/^https:\/\/[a-z0-9.-]*staging[a-z0-9.-]*$/.test(ui) || new URL(ui).origin !== ui ||
    !/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(db)) {
  throw new Error("Supply explicitly approved staging origins and synthetic requester credentials");
}
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ serviceWorkers: "block" });
  await page.route("**/*", route =>
    [ui,db].includes(new URL(route.request().url()).origin) ? route.continue() : route.abort());
  await page.goto(ui);
  await page.getByLabel("Work email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button",{name:"Sign in",exact:true}).click();
  await expect(page.getByRole("heading",{name:"What's going wrong?"})).toBeVisible();
  await page.getByRole("combobox",{name:"Device",exact:true}).selectOption("Laptop");
  await page.getByRole("combobox",{name:"System",exact:true}).selectOption("macOS");
  console.info("Requester acknowledgement verified", await sendToIT(page));
} catch {
  // Playwright diagnostics can include filled inputs.
  throw new Error("Staging requester check failed. Inspect sanitized service logs.");
} finally {
  await browser.close();
}
