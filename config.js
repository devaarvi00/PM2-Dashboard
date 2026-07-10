/**
 * PM2 Dashboard (Express + EJS) - configuration.
 *
 * Server-rendered port of pm2-hawkeye core features (process list, control,
 * log tail). Update checker, alerting and deploy features are not included.
 */

module.exports = {
  host: '0.0.0.0',
  port: 3040,

  auth: {
    username: 'admin',
    // scrypt(password, salt, 64). Generate new values with:
    //   node -e "const c=require('crypto');const s=c.randomBytes(16).toString('hex');console.log(s, c.scryptSync('YOUR_PASSWORD', Buffer.from(s,'hex'), 64).toString('hex'))"
    passwordSalt: 'ca625aa9b18d2f8a02f46ff8e820da64',
    passwordHash:
      '1e37d10c9682b1c808d57d927a5407e2c4ef0a83545e57df9bca055df10a80ca70a065012069e75483185bb1847fcd2b51072905a72b682df727e4597c7b26d1',
  },

  sessionTtlMs: 8 * 60 * 60 * 1000, // 8 hours

  login: {
    maxFailures: 10,
    lockoutMs: 5 * 60 * 1000,
  },

  logs: {
    tailBytes: 65536, // how much of each log file to read
    maxLines: 300, // lines rendered on the process page
  },
};
