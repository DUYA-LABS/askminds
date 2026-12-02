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
