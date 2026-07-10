/**
 * PM2 Dashboard - Express + EJS, fully server-rendered.
 *
 * Pages:
 *   GET  /login                 login form
 *   POST /login                 authenticate
 *   GET  /logout                destroy session
 *   GET  /                      process list
 *   GET  /process/:id           process detail + log tail
 *   POST /process/:id/action    restart / reload / stop / start (form post)
 */

const express = require('express');
const session = require('express-session');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const pm2 = require('pm2');
const config = require('./config');

const app = express();
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.use(express.urlencoded({ extended: false }));
app.use('/public', express.static(path.join(__dirname, 'public')));

app.use(
  session({
    name: 'pm2dash',
    secret: crypto.randomBytes(32).toString('hex'),
    resave: false,
    saveUninitialized: false,
    rolling: true,
    cookie: {
      httpOnly: true,
      sameSite: 'strict',
      maxAge: config.sessionTtlMs,
    },
  })
);

// ── Auth helpers ──────────────────────────────────────────────────────────────

/**
 * Constant-time scrypt credential check.
 * @param {string} username
 * @param {string} password
 * @returns {boolean}
 */
function verifyCredentials(username, password) {
  const userOk = username.trim().toLowerCase() === config.auth.username.toLowerCase();
  let passOk = false;
  try {
    const derived = crypto.scryptSync(password, Buffer.from(config.auth.passwordSalt, 'hex'), 64);
    passOk = crypto.timingSafeEqual(derived, Buffer.from(config.auth.passwordHash, 'hex'));
  } catch {
    passOk = false;
  }
  return userOk && passOk;
}

/** Redirect to /login when the session is not authenticated. */
function requireAuth(req, res, next) {
  if (req.session.authenticated) return next();
  res.redirect('/login');
}

/** Validate the CSRF token of state-changing form posts. */
function requireCsrf(req, res, next) {
  const sent = String(req.body._csrf || '');
  const expected = req.session.csrf || '';
  if (expected !== '' && sent.length === expected.length && crypto.timingSafeEqual(Buffer.from(sent), Buffer.from(expected))) {
    return next();
  }
  res.status(403).send('Invalid CSRF token.');
}

/** Return the session CSRF token, creating it on first use. */
function csrfToken(req) {
  if (!req.session.csrf) req.session.csrf = crypto.randomBytes(32).toString('hex');
  return req.session.csrf;
}

// ── PM2 helpers ───────────────────────────────────────────────────────────────

/**
 * List PM2 processes, trimmed for the views.
 * @returns {Promise<Array<object>>}
 */
function listProcesses() {
  return new Promise((resolve, reject) => {
    pm2.list((err, list) => {
      if (err) return reject(err);
      resolve(
        list
          .map((p) => ({
            pm_id: p.pm_id,
            name: p.name,
            status: p.pm2_env.status,
            pid: p.pid || 0,
            cpu: p.monit ? p.monit.cpu : 0,
            memory: p.monit ? p.monit.memory : 0,
            restarts: p.pm2_env.restart_time || 0,
            uptimeMs: p.pm2_env.status === 'online' && p.pm2_env.pm_uptime ? Math.max(0, Date.now() - p.pm2_env.pm_uptime) : 0,
            mode: p.pm2_env.exec_mode || '',
            outLog: p.pm2_env.pm_out_log_path || '',
            errLog: p.pm2_env.pm_err_log_path || '',
          }))
          .sort((a, b) => a.pm_id - b.pm_id)
      );
    });
  });
}

/**
 * Run a PM2 control command on a process id.
 * `start` uses pm2.restart, which also starts stopped processes.
 * @param {string} cmd restart | reload | stop | start
 * @param {number} pmId
 * @returns {Promise<void>}
 */
function controlProcess(cmd, pmId) {
  const fn = { restart: pm2.restart, reload: pm2.reload, stop: pm2.stop, start: pm2.restart }[cmd];
  if (!fn) return Promise.reject(new Error('Unknown command'));
  return new Promise((resolve, reject) => {
    fn.call(pm2, pmId, (err) => (err ? reject(err) : resolve()));
  });
}

/**
 * Read the tail of a log file and return tagged lines.
 * @param {string} file
 * @param {'out'|'err'} src
 * @returns {Array<{ts: string, src: string, text: string}>}
 */
function tailFile(file, src) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const start = Math.max(0, size - config.logs.tailBytes);
    const buf = Buffer.alloc(size - start);
    fs.readSync(fd, buf, 0, buf.length, start);
    return buf
      .toString('utf8')
      .split('\n')
      .map((l) => l.replace(/\r$/, ''))
      .filter((l) => l !== '')
      .map((text) => {
        const m = text.match(/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})/);
        return { ts: m ? m[1] : '', src, text };
      });
  } catch {
    return [];
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/**
 * Merged, chronologically sorted tail of a process' stdout + stderr logs.
 * @param {{outLog: string, errLog: string}} proc
 * @param {{q?: string, stream?: string}} filter
 * @returns {Array<{ts: string, src: string, text: string}>}
 */
function mergedLogs(proc, filter) {
  let lines = [...tailFile(proc.outLog, 'out'), ...tailFile(proc.errLog, 'err')];
  lines.sort((a, b) => a.ts.localeCompare(b.ts));
  if (filter.stream === 'err') lines = lines.filter((l) => l.src === 'err');
  if (filter.q) {
    const q = filter.q.toLowerCase();
    lines = lines.filter((l) => l.text.toLowerCase().includes(q));
  }
  return lines.slice(-config.logs.maxLines);
}

// ── View formatting helpers (exposed to EJS) ─────────────────────────────────

app.locals.fmtBytes = (b) => {
  if (b >= 1073741824) return (b / 1073741824).toFixed(1) + ' GB';
  if (b >= 1048576) return (b / 1048576).toFixed(1) + ' MB';
  if (b >= 1024) return (b / 1024).toFixed(1) + ' KB';
  return b + ' B';
};

app.locals.fmtUptime = (ms) => {
  if (ms <= 0) return '-';
  const s = Math.floor(ms / 1000);
  if (s < 60) return s + 's';
  if (s < 3600) return Math.floor(s / 60) + 'm ' + (s % 60) + 's';
  if (s < 86400) return Math.floor(s / 3600) + 'h ' + Math.floor((s % 3600) / 60) + 'm';
  return Math.floor(s / 86400) + 'd ' + Math.floor((s % 86400) / 3600) + 'h';
};

// ── Routes ───────────────────────────────────────────────────────────────────

app.get('/login', (req, res) => {
  if (req.session.authenticated) return res.redirect('/');
  res.render('login', { error: null });
});

app.post('/login', (req, res) => {
  const fails = req.session.loginFails || 0;
  const lastFail = req.session.loginLastFail || 0;
  if (fails >= config.login.maxFailures && Date.now() - lastFail < config.login.lockoutMs) {
    return res.status(429).render('login', { error: 'Too many failed attempts. Try again later.' });
  }
  if (verifyCredentials(req.body.username || '', req.body.password || '')) {
    req.session.regenerate((err) => {
      if (err) return res.status(500).render('login', { error: 'Session error.' });
      req.session.authenticated = true;
      res.redirect('/');
    });
    return;
  }
  req.session.loginFails = fails + 1;
  req.session.loginLastFail = Date.now();
  res.status(401).render('login', { error: 'Invalid username or password.' });
});

app.get('/logout', (req, res) => {
  req.session.destroy(() => res.redirect('/login'));
});

app.get('/', requireAuth, async (req, res) => {
  try {
    const processes = await listProcesses();
    res.render('index', {
      processes,
      csrf: csrfToken(req),
      auto: req.query.auto !== 'off',
      flash: req.query.msg || null,
      flashError: req.query.err || null,
    });
  } catch (err) {
    res.status(502).render('error', { message: 'Failed to query the PM2 daemon: ' + err.message });
  }
});

app.get('/process/:id', requireAuth, async (req, res) => {
  const pmId = Number.parseInt(req.params.id, 10);
  if (Number.isNaN(pmId)) return res.status(400).render('error', { message: 'Invalid process id.' });
  try {
    const processes = await listProcesses();
    const proc = processes.find((p) => p.pm_id === pmId);
    if (!proc) return res.status(404).render('error', { message: 'Process not found.' });
    const filter = { q: (req.query.q || '').slice(0, 200), stream: req.query.stream === 'err' ? 'err' : 'all' };
    res.render('process', {
      proc,
      processes,
      logs: mergedLogs(proc, filter),
      filter,
      csrf: csrfToken(req),
      auto: req.query.auto !== 'off',
      flash: req.query.msg || null,
      flashError: req.query.err || null,
    });
  } catch (err) {
    res.status(502).render('error', { message: 'Failed to query the PM2 daemon: ' + err.message });
  }
});

app.post('/process/:id/action', requireAuth, requireCsrf, async (req, res) => {
  const pmId = Number.parseInt(req.params.id, 10);
  const cmd = req.body.cmd;
  const back = req.body.back === 'list' ? '/' : `/process/${pmId}`;
  if (Number.isNaN(pmId) || !['restart', 'reload', 'stop', 'start'].includes(cmd)) {
    return res.status(400).render('error', { message: 'Invalid process id or command.' });
  }
  try {
    await controlProcess(cmd, pmId);
    res.redirect(back + '?msg=' + encodeURIComponent(`${cmd} succeeded`));
  } catch (err) {
    res.redirect(back + '?err=' + encodeURIComponent(`${cmd} failed: ${err.message}`));
  }
});

// ── Boot ─────────────────────────────────────────────────────────────────────

pm2.connect((err) => {
  if (err) {
    console.error('Unable to connect to the PM2 daemon:', err.message);
    process.exit(1);
  }
  app.listen(config.port, config.host, () => {
    console.log(`PM2 Dashboard (Express/EJS) listening on http://${config.host}:${config.port}`);
  });
});
