# STRYX website

A responsive STRYX marketing site with a React/Vite frontend and a small Express API. SQLite stores interest registrations and admin sessions in the server's `data/` directory. Public visitors can submit registrations; the private `/admin` dashboard requires credentials configured on the server.

## Local setup

Requirements: Node.js 20+ and npm.

```sh
npm install
cp .env.example .env
```

Set `SESSION_SECRET` to a long random value and set a strong `ADMIN_EMAIL` and `ADMIN_PASSWORD` in `.env`. Then build and run:

```sh
npm run build
npm start
```

Open `http://localhost:3000`; admin is at `http://localhost:3000/admin`. During development, run the API with `npm start` and the Vite server with `npm run dev` in another terminal. Vite proxies `/api` to port 3000.

## Data and admin

The SQLite database is created at `data/stryx.sqlite`. Back up this file regularly and keep the `data/` directory on persistent storage in deployment. Interest rows include name, unique email, created time, status, internal notes and source. The public API only permits inserts and returns a generic success for duplicate email addresses. Admin list, detail updates, deletion and CSV export are behind an HTTP-only session cookie. Login and public submissions are rate limited; the interest endpoint validates email server-side and includes a honeypot field.

Configure a unique secret and administrator credentials before deployment. Use HTTPS in production so secure session cookies are enabled. The default session store is SQLite backed. For a multi-instance deployment, replace the local SQLite database and session store with a managed PostgreSQL database and shared session store. The frontend never receives database credentials.

## Brand configuration

Store and social URLs, and the optional contact email, are configured in `src/main.jsx` in the `config` object. Empty links intentionally render as unavailable/Coming Soon. Add only verified STRYX destinations. The product imagery is an original inline vector illustration; replace it and the media placeholders when approved product photography and video are available.

Update `PUBLIC_SITE_URL` and the canonical domain in `public/robots.txt` and `public/sitemap.xml` if deploying to another host. Privacy policy and terms content should be reviewed and added before launch.

## Deployment

Build the frontend with `npm run build`, then run `npm start` with production environment variables. The Express server serves `dist/` and the API from the same origin. Configure your hosting provider to preserve `data/` across restarts and set `NODE_ENV=production`, `PORT`, `SESSION_SECRET`, `ADMIN_EMAIL`, and `ADMIN_PASSWORD`.

### Vercel

Vercel uses Node.js 22 for this project (`engines.node`), which avoids the native SQLite compile failure seen on Node.js 26. Redeploy after pushing this setting. The Vite frontend can build on Vercel, but this project's Express API and local SQLite database are designed for a persistent Node server; Vercel's static Vite deployment does not automatically run `server/index.js` or provide durable local database storage. To use Vercel for the complete site, move the API and registrations to Vercel Functions with a hosted database such as Supabase/Postgres, or host the existing Express app and persistent SQLite database on a persistent Node host.
