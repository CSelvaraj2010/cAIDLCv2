# Setting up WorkOS sign-in

cAIDLCv2 signs people in with WorkOS AuthKit (`docs/adr/0002-collaboration-on-postgres.md`). This page sets it up for local development and says what changes for production.

## 1. WorkOS dashboard

1. Sign in at dashboard.workos.com and pick the environment with the switcher at the top left. Staging keys start `sk_test_`; Production keys start `sk_live_`. Each environment has its own keys and its own redirects.
2. **Authentication:** turn on AuthKit and at least one sign-in method (email and password, Google, or Microsoft).
3. **Applications → your application → Redirects tab.** Redirect URIs belong to an application, and each environment has its own. Make sure it is the application whose client ID is in `WORKOS_CLIENT_ID` (an environment can hold several applications, each with its own client ID):

| Setting | Local development value |
| --- | --- |
| Redirect URI (set as default) | `http://localhost:3000/callback` |
| Sign-in endpoint (initiate login URL) | `http://localhost:3000/sign-in` |
| Sign-out redirect | `http://localhost:3000/` |
| App homepage URL | `http://localhost:3000` |

   The redirect URI must match `NEXT_PUBLIC_WORKOS_REDIRECT_URI` exactly: same port, `localhost` rather than `127.0.0.1`, no trailing slash. Plain `http://localhost` is allowed in Staging only.

4. **API Keys:** copy the API key (`sk_…`) and that application's client ID (`client_…`).

Type each value exactly, or paste it without the sentence around it: a URI saved as `http://localhost:3000/callback.` with a trailing period does not match.

## 2. `apps/web/.env.local`

Next.js reads only `apps/web/`, not the repo-root `.env`. This file is git-ignored.

```
WORKOS_CLIENT_ID=client_...
WORKOS_API_KEY=sk_test_...
WORKOS_COOKIE_PASSWORD=<32 or more random characters>
NEXT_PUBLIC_WORKOS_REDIRECT_URI=http://localhost:3000/callback
CAIDLC_BOOTSTRAP_ADMIN_EMAIL=<the email you sign in with>

# Live updates (apps/realtime reads the same secret from the repo-root .env)
CAIDLC_REALTIME_SECRET=<32 or more random characters, identical in both files>
NEXT_PUBLIC_CAIDLC_REALTIME_URL=ws://127.0.0.1:4200/ws

# Answering gates from the browser (the worker's control API; the same token as the worker's)
CAIDLC_WORKER_URL=http://127.0.0.1:4100
CAIDLC_WORKER_TOKEN=<the worker's CAIDLC_WORKER_TOKEN>
```

Generate a password or secret with:

```
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

Start the web app on the port the redirect URI names, and the realtime server beside it:

```
pnpm --filter web dev
pnpm --filter @caidlc/realtime dev
```

## 3. First sign-in and members

- Signing in with `CAIDLC_BOOTSTRAP_ADMIN_EMAIL` makes that person platform admin and Owner of the default space. It is needed once.
- An Owner or Admin invites people by email at `/members`. The invite becomes a member when that person signs in with the same email.
- Anyone else can sign in but opens no space.

## 4. Production

- Use the Production environment's keys, and an `https://` redirect URI on the real domain, for example `https://aidlc.example.com/callback`. Set the other three redirects to match.
- Use a new `WORKOS_COOKIE_PASSWORD` and `CAIDLC_REALTIME_SECRET`, kept in the secret store and never shared with development.
- Never set `CAIDLC_AUTH=off`. It turns sign-in off and is for development on one machine only.

## When something goes wrong

| Symptom | Cause |
| --- | --- |
| Every page redirects to `/setup` | A `WORKOS_*` variable is missing from `apps/web/.env.local`, or the app was not restarted after editing it |
| WorkOS reports an invalid redirect URI | The application's Redirect URI does not exactly match `NEXT_PUBLIC_WORKOS_REDIRECT_URI`. Read the error page's "Did you mean" line: it shows the registered value, and a stray trailing `.` or `/` is the usual cause. Also check it was added to the application and environment that own `WORKOS_CLIENT_ID` |
| Signed in but "not a member of this space" | The email is not the bootstrap email and has not been invited |
| Sign out fails | The Sign-out redirect is not set in the dashboard |
| The intent page says "Not live" | The realtime server is not running, or `CAIDLC_REALTIME_SECRET` differs between the two files |
| A gate shows "The worker is not reachable" instead of buttons | The worker is not running (`worker serve`), or `CAIDLC_WORKER_URL` / `CAIDLC_WORKER_TOKEN` are missing from `apps/web/.env.local` or differ from the worker's |
| Every page says "This page couldn't load" | Postgres is not running. Start it; the next request retries the migration |
