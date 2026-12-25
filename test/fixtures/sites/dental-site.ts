/**
 * A small fictional website ("Maple Street Dental") served from memory, for extraction and
 * crawler tests. Pages carry the usual chrome (menu, cookie banner, footer) around their
 * content, plus the traps a real crawler meets: robots.txt rules, a redirect, a noindex
 * page, external links, a PDF link, tracking parameters and a canonical tag.
 */

export const SITE_ORIGIN = "https://maple-dental.example";

export type FixtureResponse = {
  status: number;
  contentType: string;
  body: string;
  location?: string;
};

function page(title: string, main: string, head = ""): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>${title} | Maple Street Dental</title>
  ${head}
  <style>.banner { position: fixed }</style>
  <script>window.analytics = { track() {} };</script>
</head>
<body>
  <div class="cookie-banner" role="dialog">We use cookies to improve your experience. <button>Accept</button></div>
  <header>
    <a href="/" class="logo">Maple Street Dental</a>
    <nav>
      <ul>
        <li><a href="/">Home</a></li>
        <li><a href="/services">Services</a></li>
        <li><a href="/about">About us</a></li>
        <li><a href="/contact">Contact</a></li>
        <li><a href="/blog/">Blog</a></li>
      </ul>
    </nav>
  </header>
  <main>${main}</main>
  <footer>
    <p>© 2026 Maple Street Dental. All rights reserved.</p>
    <a href="/privacy">Privacy policy</a>
    <a href="https://social.example/maple-dental">Follow us</a>
  </footer>
</body>
</html>`;
}

const html = (body: string): FixtureResponse => ({
  status: 200,
  contentType: "text/html; charset=utf-8",
  body,
});

export const DENTAL_SITE: Record<string, FixtureResponse> = {
  "/robots.txt": {
    status: 200,
    contentType: "text/plain",
    body: `User-agent: *\nDisallow: /private/\nSitemap: ${SITE_ORIGIN}/sitemap.xml\n`,
  },
  "/sitemap.xml": {
    status: 200,
    contentType: "application/xml",
    body: `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>${SITE_ORIGIN}/</loc></url>
  <url><loc>${SITE_ORIGIN}/services</loc></url>
  <url><loc>${SITE_ORIGIN}/about</loc></url>
  <url><loc>${SITE_ORIGIN}/contact</loc></url>
  <url><loc>${SITE_ORIGIN}/draft</loc></url>
  <url><loc>${SITE_ORIGIN}/private/staff</loc></url>
  <url><loc>https://other-site.example/page</loc></url>
</urlset>`,
  },
  "/": html(
    page(
      "Home",
      `<h1>Gentle dental care in Springfield</h1>
      <p>Maple Street Dental has looked after families in Springfield since 2009. We offer
      check-ups, cleanings, fillings, whitening and emergency appointments, and we always
      explain the options and the costs before any treatment starts.</p>
      <p>New patients are welcome. Most appointments can be booked online, and we keep a few
      same-day slots free every morning for dental emergencies.</p>
      <p>See our <a href="/services?utm_source=homepage#prices">services and prices</a>,
      read the <a href="/files/new-patient-form.pdf">new patient form</a>, or
      <a href="mailto:hello@maple-dental.example">email us</a>.
      Old link: <a href="/old-services">our treatments</a>.</p>`,
    ),
  ),
  "/services": html(
    page(
      "Services",
      `<article>
        <h1>Services and prices</h1>
        <p>All prices include an exam by one of our dentists and a written treatment plan.
        We accept most PPO insurance plans and will file the claim for you, so you only pay
        your share on the day of the visit.</p>
        <h2>Check-ups and cleaning</h2>
        <p>A routine check-up takes about 45 minutes and includes a professional cleaning,
        polishing and an oral cancer screening. We recommend one every six months.</p>
        <ul>
          <li>Adult check-up and cleaning</li>
          <li>Children's check-up (under 12)</li>
          <li>Digital X-rays when needed</li>
        </ul>
        <h2>Prices</h2>
        <table>
          <tr><th>Treatment</th><th>Price</th></tr>
          <tr><td>Check-up and cleaning</td><td>$120</td></tr>
          <tr><td>Whitening</td><td>$350</td></tr>
        </table>
        <h3>Payment plans</h3>
        <p>For treatments over $500 we offer interest-free payment plans over 6 or 12 months,
        with no credit check required.</p>
      </article>`,
      `<link rel="canonical" href="${SITE_ORIGIN}/services">`,
    ),
  ),
  "/old-services": { status: 301, contentType: "text/plain", body: "", location: "/services" },
  "/about": html(
    page(
      "About us",
      `<h1>About us</h1>
      <p>Dr. Jane Rivera opened Maple Street Dental after fifteen years in hospital dentistry.
      Our team of three dentists and four hygienists speaks English and Spanish, and our
      office is fully wheelchair accessible with free parking behind the building.</p>
      <p>We believe dental visits should never be stressful. Ask about our quiet room and
      noise-cancelling headphones if you feel anxious.</p>`,
    ),
  ),
  "/contact": html(
    page(
      "Contact",
      `<h1>Contact</h1>
      <p>123 Maple Street, Springfield</p>
      <p>Phone: (555) 010-2000</p>`,
    ),
  ),
  "/blog/": html(
    page(
      "Blog",
      `<h1>Blog</h1>
      <p><a href="/blog/flossing">How to floss properly</a></p>`,
    ),
  ),
  "/blog/flossing": html(
    page(
      "How to floss properly",
      `<h1>How to floss properly</h1>
      <p>Use about 18 inches of floss, wind most of it around your middle fingers, and guide it
      gently between your teeth with a rubbing motion. Curve it into a C shape against each
      tooth and slide it under the gumline. Use a clean section for every tooth.</p>`,
    ),
  ),
  "/draft": html(
    page(
      "Draft",
      "<h1>Coming soon</h1><p>This page is not finished yet and should not be indexed by anyone.</p>",
      '<meta name="robots" content="noindex, nofollow">',
    ),
  ),
  "/private/staff": html(page("Staff", "<h1>Staff rota</h1><p>Internal only.</p>")),
  "/privacy": html(
    page(
      "Privacy policy",
      `<h1>Privacy policy</h1>
      <p>We only use the information you give us to provide dental care and to contact you
      about your appointments. We never sell your information to anyone.</p>`,
    ),
  ),
};
