# Security notes

- **Accounts**: scrypt password hashes, hashed session tokens in HttpOnly SameSite=Lax cookies (Secure when
  `PUBLIC_URL` is https). Sign-in attempts are counted per email and network address (IPv6 per /64) before
  the password is checked; a browser that signed in before is exempt from the shared per-email limit, so a
  stranger cannot lock you out.
- **Roles**: owners manage brands, start runs and website checks (they spend money or make outbound
  requests) and manage people; members view everything. Checked on the server for every request.
- **Website check**: only http(s); private, local and special addresses are refused in every written form
  (including IPv4 inside IPv6), and the check happens when the connection is made, so changing DNS after the
  check (DNS rebinding) does not help. Redirects, time and size are bounded.
- **Secrets**: API keys live in `.env` only; they are never sent to the browser, logged or stored in the
  database.
- **CSV**: exported cells that start with `=`, `+`, `-` or `@` are escaped.
- **Audit log**: brand changes, runs, website checks and people changes are recorded in `audit_log`.

Put AskMinds behind HTTPS if anyone reaches it over a network, set `PUBLIC_URL=https://...`, keep `.env`
private and back up the data folder.

Report vulnerabilities to arthur@duyalabs.xyz rather than in a public issue.

## Behind a reverse proxy

Set `TRUST_PROXY=true` only when your own reverse proxy (nginx, Caddy, Traefik) sits in front. Sign-in limits then use the client address your proxy adds to `X-Forwarded-For` (the last entry, which a client cannot forge). Without it, every visitor shares the proxy's address: limits still stop guessing, and browsers that signed in before are never locked out, but a stranger's failed attempts can pause sign-in from new browsers for 15 minutes.

Requests are only answered for `localhost`, IP addresses, the `PUBLIC_URL` host and names in `ALLOWED_HOSTS`. This blocks DNS-rebinding attacks, where a website points its own domain at your server to reach it from your browser.

## First run

Until the owner account exists, creating it from anywhere other than the computer the app runs on (including through Docker or a reverse proxy) needs a one-time setup code printed in the log at startup (`docker compose logs`). Nobody who merely reaches a fresh install can claim it.
