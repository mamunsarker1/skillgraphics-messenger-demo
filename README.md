# SkillGraphics Office Messenger

Real working office messenger: username + password login, 1:1 messaging,
online presence, typing indicator, unread counts, file attach (max 3 MB),
search, dark mode. All 59 employees from the demo roster are seeded.

## Logins
- **Admin:** username `mamunur-rasid`
- **Staff:** username = first name key from the roster (e.g. `mottaleb`, `anondo`, `abir`).
  Full list is in `roster.json`; Admin also sees everyone in the chat list.
- **Default password for everyone (first login): `Skill@1234`**
- First login forces a password change. Admin can reset any user's password
  back to the default from the chat header ("Reset password" button).

## Run locally
```
node server.js        # Node 22.5+ , no npm install needed
```
Open http://localhost:3000

## Put it online (free)
Any Node host works; the app has zero dependencies and stores data in
`data.db` (SQLite) next to `server.js`.

- **Render.com (free):** New → Web Service → connect the GitHub repo →
  Build command: *(leave empty)* → Start command: `node server.js`.
  Note: Render's free disk is temporary — data resets on redeploy/restart
  unless a persistent disk is attached. For permanent data use a host with
  a persistent volume (e.g. Railway volume, Fly.io volume, or any small VPS)
  and set `DB_PATH` to a path on that volume.
- **Office PC / LAN:** run `node server.js` on one office PC and open
  `http://<that-pc-ip>:3000` from other PCs on the same network. That PC
  must stay on while people chat.

## Environment variables (optional)
- `PORT` — port to listen on (default 3000)
- `DB_PATH` — where to keep the SQLite database (default `./data.db`)
- `DEFAULT_PASSWORD` — default/reset password (default `Skill@1234`)
