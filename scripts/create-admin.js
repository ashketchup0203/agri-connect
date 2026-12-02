// =========================================
// CREATE AN ADMIN ACCOUNT
// Run from the VS Code terminal:  npm run create-admin
// Asks for the new admin's name, email and password, then creates the account
// with the Admin role. Admins can't sign up on the website, so this is the only
// way to make one. Uses the database details in .env.
// =========================================
require('dotenv').config();
const readline = require('readline');
const bcrypt = require('bcryptjs');
const db = require('../db');

// Same password rule as the website: at least 1 number and 1 special character
function passwordMeetsRule(password) {
  return password.length >= 8 && /[0-9]/.test(password) && /[^A-Za-z0-9\s]/.test(password);
}

// Reads one typed line per question (works when typing, and when answers are pasted in all at once)
const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const typedLines = [];
const waiting = [];
rl.on('line', line => (waiting.length ? waiting.shift()(line.trim()) : typedLines.push(line.trim())));
rl.on('close', () => waiting.splice(0).forEach(resolve => resolve('')));
function ask(question) {
  process.stdout.write(question);
  return new Promise(resolve => (typedLines.length ? resolve(typedLines.shift()) : waiting.push(resolve)));
}

async function main() {
  console.log('\nCreate an Agri Connect admin account\n');

  const firstName = await ask('First name: ');
  const lastName = await ask('Last name: ');
  const email = (await ask('Email: ')).toLowerCase();
  const phone = await ask('Phone (optional, press Enter to skip): ');
  const password = await ask('Password (8+ characters, with a number and a special character): ');

  if (!firstName || !lastName) throw new Error('First and last name are required.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('That email address is not valid.');
  if (!passwordMeetsRule(password)) {
    throw new Error('The password needs at least 8 characters, 1 number and 1 special character (e.g. ! @ # $).');
  }

  const [taken] = await db.query('SELECT 1 FROM `User` WHERE Email = ?', [email]);
  if (taken.length > 0) throw new Error('An account with this email already exists.');

  const hash = await bcrypt.hash(password, 10);
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const [user] = await conn.query(
      "INSERT INTO `User` (F_name, L_name, Email, Phone_num, Parish, Role, Password_hash) VALUES (?, ?, ?, ?, NULL, 'Admin', ?)",
      [firstName, lastName, email, phone || null, hash]
    );
    await conn.query("INSERT INTO Admin (User_id, Access_level) VALUES (?, 'Full')", [user.insertId]);
    await conn.commit();
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }

  console.log(`\nDone. ${firstName} ${lastName} can now sign in on the normal sign-in page with ${email}.`);
  console.log('They will be taken to the admin dashboard.\n');
}

main()
  .catch(err => {
    console.error(`\nThe admin account was NOT created: ${err.message}\n`);
    process.exitCode = 1;
  })
  .finally(() => {
    rl.close();
    db.end();
  });
