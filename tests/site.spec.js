const { test, expect } = require("@playwright/test");

// Sydney is UTC+11 in December (daylight saving).
const sydney = (dateTime) => new Date(`${dateTime}+11:00`);

const CHIPPO = "19 DEC 2026 — THE CHIPPO (w/ Flyss, Bedtime)";
const TICKETS = "https://tickets.oztix.com.au/outlet/event/c2cb4f44-995d-4564-a827-fe5804620ecd";

test.beforeEach(async ({ page }) => {
  // Keep tests offline and fast: block YouTube, fonts and analytics.
  await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => route.abort());
});

async function openAt(page, dateTime) {
  await page.clock.setFixedTime(sydney(dateTime));
  await page.goto("/");
}

async function structuredData(page) {
  const blocks = await page.locator('script[type="application/ld+json"]').allTextContents();
  return blocks.flatMap((text) => [].concat(JSON.parse(text)));
}

const upcoming = (page) => page.locator("#shows-upcoming li");
const past = (page) => page.locator("#shows-past li");

test.describe("shows", () => {
  test("before the gig, the Chippo show is upcoming with a ticket link", async ({ page }) => {
    await openAt(page, "2026-12-08T12:00:00");

    await expect(upcoming(page)).toHaveCount(1);
    await expect(upcoming(page).first()).toHaveText(`${CHIPPO} — BUY TICKETS`);
    await expect(upcoming(page).getByRole("link", { name: "BUY TICKETS" })).toHaveAttribute("href", TICKETS);

    await expect(past(page)).toHaveCount(8);
    await expect(past(page).first()).toContainText("28 AUG 2026 — LANSDOWNE HOTEL");
    await expect(past(page).last()).toContainText("2 SEP 2025 — MOSHPIT");
  });

  test("it is still upcoming at 11:59pm on the night", async ({ page }) => {
    await openAt(page, "2026-12-19T23:59:00");
    await expect(upcoming(page).first()).toHaveText(`${CHIPPO} — BUY TICKETS`);
  });

  test("from midnight on 20 Dec it moves to the top of past, without the ticket link", async ({ page }) => {
    await openAt(page, "2026-12-20T00:00:00");

    await expect(upcoming(page)).toHaveText(["None right now."]);
    await expect(past(page)).toHaveCount(9);
    await expect(past(page).first()).toHaveText(CHIPPO);
    await expect(page.getByRole("link", { name: "BUY TICKETS" })).toHaveCount(0);
  });

  test("shows written in any order are sorted: upcoming soonest first, past newest first", async ({ page }) => {
    // Serve the real page with two extra shows added at the end of the list.
    await page.route("**/", async (route) => {
      const res = await route.fetch();
      const html = (await res.text()).replace(
        '<li data-date="2025-09-02">',
        '<li data-date="2027-03-01">1 MAR 2027 — LATER</li><li data-date="2026-12-10">10 DEC 2026 — EARLIER</li>' +
          '<li data-date="2025-09-02">'
      );
      await route.fulfill({ response: res, body: html });
    });
    await openAt(page, "2026-12-15T12:00:00");

    await expect(upcoming(page)).toHaveText([`${CHIPPO} — BUY TICKETS`, "1 MAR 2027 — LATER"]);
    await expect(past(page).first()).toHaveText("10 DEC 2026 — EARLIER");
    await expect(past(page).nth(1)).toContainText("28 AUG 2026");
  });
});

test.describe("listen", () => {
  test("has one set of band-wide links at the top, then the releases", async ({ page }) => {
    await openAt(page, "2026-12-08T12:00:00");
    const listen = page.locator(".grid__listen");

    // The links are the first thing after the heading, and appear nowhere else in the section.
    await expect(listen.locator("h2 + nav.links a")).toHaveText(["SPOTIFY", "BANDCAMP", "STREAMING"]);
    await expect(listen.locator("nav")).toHaveCount(1);
    await expect(listen.getByRole("link", { name: "SPOTIFY" })).toHaveAttribute("href", /open\.spotify\.com\/artist\//);

    await expect(listen.locator(".release p")).toHaveText([/Hard if you try/, /Naked/]);
  });
});

test.describe("structured data for Google", () => {
  test("lists the upcoming show as a MusicEvent with venue and tickets", async ({ page }) => {
    await openAt(page, "2026-12-08T12:00:00");
    const events = (await structuredData(page)).filter((d) => d["@type"] === "MusicEvent");

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      name: "Sunlark at The Chippo Hotel",
      description: "Sunlark live at The Chippo Hotel (w/ Flyss, Bedtime). Alt-rock/grunge from Sydney.",
      startDate: "2026-12-19",
      location: {
        name: "The Chippo Hotel",
        address: { streetAddress: "87-91 Abercrombie St", addressLocality: "Chippendale", postalCode: "2008" },
      },
      offers: { url: TICKETS, price: "17.85", priceCurrency: "AUD" },
    });
  });

  test("drops the event once the show is over", async ({ page }) => {
    await openAt(page, "2026-12-20T00:00:00");
    const events = (await structuredData(page)).filter((d) => d["@type"] === "MusicEvent");
    expect(events).toHaveLength(0);
  });

  test("describes the band as a MusicGroup", async ({ page }) => {
    await openAt(page, "2026-12-08T12:00:00");
    const band = (await structuredData(page)).find((d) => d["@type"] === "MusicGroup");
    expect(band).toMatchObject({ name: "Sunlark", url: "https://sunlarkband.com/" });
  });
});

test.describe("SEO basics", () => {
  test("page has one h1, a canonical URL and an up-to-date description", async ({ page }) => {
    await openAt(page, "2026-12-08T12:00:00");
    await expect(page.locator("h1")).toHaveCount(1);
    await expect(page.locator("h1 img")).toHaveAttribute("alt", "Sunlark");
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute("href", "https://sunlarkband.com/");
    const description = await page.locator('meta[name="description"]').getAttribute("content");
    expect(description).not.toMatch(/writing/i);
  });

  test("every image referenced for sharing and search exists", async ({ page, request }) => {
    await openAt(page, "2026-12-08T12:00:00");
    const urls = [
      await page.locator('meta[property="og:image"]').getAttribute("content"),
      ...(await structuredData(page)).flatMap((d) => [d.image, d.logo]).filter(Boolean),
    ];
    for (const url of new Set(urls)) {
      expect(url, "must be an absolute sunlarkband.com URL").toMatch(/^https:\/\/sunlarkband\.com\//);
      const res = await request.get(new URL(url).pathname);
      expect(res.status(), url).toBe(200);
    }
  });

  test("robots.txt and sitemap.xml are served", async ({ request }) => {
    expect((await request.get("/robots.txt")).status()).toBe(200);
    expect((await request.get("/sitemap.xml")).status()).toBe(200);
  });

  test("the page runs without JavaScript errors", async ({ page }) => {
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await openAt(page, "2026-12-08T12:00:00");
    expect(errors).toEqual([]);
  });
});
