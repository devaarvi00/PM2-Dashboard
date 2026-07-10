# PM2-Dashboard

A lightweight, server-rendered web dashboard for [PM2](https://pm2.keymetrics.io/). Restart, reload, stop and start your PM2 processes, and view their deploy/runtime logs — all from the browser.

Built with **Express + EJS** — no frontend build step, no websockets, just plain server-rendered pages.

## Features

- 🔐 **Login protected** — scrypt-hashed password, session cookies, CSRF protection, login rate-limiting/lockout
- 📋 **Process list** — status, PID, CPU, memory, restarts, uptime and exec mode for every PM2 process
- 🔁 **Process control** — restart / reload / stop / start any process from the UI
- 📜 **Log viewer** — merged, chronologically sorted tail of a process' stdout + stderr logs
- 🔎 **Log filtering** — search logs by text, or show only the error stream
- 🔄 **Auto refresh** — pages can auto-refresh so you can watch a deploy/restart live

## Requirements

- Node.js 18+
- A running PM2 daemon on the same machine (the dashboard talks to it over the local PM2 API)

## Getting started

```bash
git clone https://github.com/devaarvi00/PM2-Dashboard.git
cd PM2-Dashboard
npm install
npm start
```

Then open http://localhost:3040 and log in.

Default credentials: username `admin` (set your own password — see below).

## Configuration

All settings live in [`config.js`](config.js):

| Setting | Default | Description |
|---|---|---|
| `host` / `port` | `0.0.0.0` / `3040` | Where the dashboard listens |
| `auth.username` | `admin` | Login username |
| `auth.passwordSalt` / `auth.passwordHash` | — | scrypt password hash (see below) |
| `sessionTtlMs` | 8 hours | Session lifetime |
| `login.maxFailures` / `login.lockoutMs` | 10 / 5 min | Login brute-force lockout |
| `logs.tailBytes` | 64 KB | How much of each log file to read |
| `logs.maxLines` | 300 | Log lines rendered on the process page |

### Setting your password

Generate a new salt + hash and paste them into `config.js`:

```bash
node -e "const c=require('crypto');const s=c.randomBytes(16).toString('hex');console.log('salt:',s);console.log('hash:',c.scryptSync('YOUR_PASSWORD',Buffer.from(s,'hex'),64).toString('hex'))"
```

## Running the dashboard under PM2

You can manage the dashboard itself with PM2 too:

```bash
pm2 start server.js --name pm2-dashboard
pm2 save
```

## Project structure

```
├── server.js          # Express app: auth, routes, PM2 + log helpers
├── config.js          # Host/port, credentials, session & log settings
├── views/             # EJS templates (login, process list, process detail, error)
│   └── partials/      # Shared head & topbar
└── public/            # Stylesheet
```

## Security notes

- Passwords are stored as scrypt hashes and compared in constant time
- All state-changing actions require a CSRF token
- Sessions are regenerated on login; cookies are `httpOnly` + `SameSite=Strict`
- If you expose the dashboard beyond localhost, put it behind HTTPS (e.g. an nginx reverse proxy)

## License

ISC
