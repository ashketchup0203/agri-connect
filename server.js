// =========================================
// AGRI CONNECT SERVER
// Shows the website pages and talks to the database.
// Start it from VS Code: NPM Scripts > start
// =========================================
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const express = require('express');
const session = require('express-session');
const bcrypt = require('bcryptjs');
const multer = require('multer');
const db = require('./db');   // also loads .env

const app = express();
const ROOT = __dirname;

// ---------- Folders for uploaded files ----------
// Product photos are public (shown on the site).
// Certificates and vet records are private (never served to visitors).
// Online, set STORAGE_DIR (e.g. "storage") to a folder that survives restarts, such as a
// Clever Cloud FS Bucket. Public photos then go in STORAGE_DIR/public and private documents
// in STORAGE_DIR/private. Without it, the normal uploads and private_uploads folders are used.
const STORAGE_DIR = process.env.STORAGE_DIR ? path.resolve(ROOT, process.env.STORAGE_DIR) : null;
const PUBLIC_UPLOAD_DIR = STORAGE_DIR ? path.join(STORAGE_DIR, 'public') : path.join(ROOT, 'uploads');
const PHOTO_DIR = path.join(PUBLIC_UPLOAD_DIR, 'products');
const DOCUMENT_DIR = STORAGE_DIR ? path.join(STORAGE_DIR, 'private') : path.join(ROOT, 'private_uploads');
// Turns a saved path like "uploads/products/x.jpg" into where the file really is on disk
function uploadedFilePath(savedPath) {
  return path.join(PUBLIC_UPLOAD_DIR, savedPath.replace(/^uploads\//, ''));
}
fs.mkdirSync(PHOTO_DIR, { recursive: true });
fs.mkdirSync(DOCUMENT_DIR, { recursive: true });

// ---------- General setup ----------
// ONLINE is true when the site runs on a host such as Render (it sets RENDER=true),
// or when NODE_ENV=production is set in the host's settings.
const ONLINE = process.env.RENDER === 'true' || process.env.NODE_ENV === 'production';
if (!process.env.SESSION_SECRET) {
  if (ONLINE) {
    console.error('SESSION_SECRET is missing. Add it in the host\'s Environment settings (any long random text), then deploy again.');
    process.exit(1);
  }
  console.warn('Warning: SESSION_SECRET is missing from .env, using a temporary one. Users will be signed out when the server restarts.');
}
// Online hosts put the site behind their own HTTPS proxy; trust it so cookies can be secure
if (ONLINE) app.set('trust proxy', 1);

// Stripe webhook (optional): needs the raw request body, so it comes before express.json()
app.post('/api/stripe/webhook', express.raw({ type: 'application/json' }), handleStripeWebhook);

// ---------- Sign-ins saved in the database ----------
// Keeps people signed in when the server restarts or the free host puts it to sleep.
class DatabaseSessionStore extends session.Store {
  constructor() {
    super();
    this.ready = db.query(`CREATE TABLE IF NOT EXISTS Web_session (
      Session_id VARCHAR(128) NOT NULL PRIMARY KEY,
      Expires_at DATETIME NOT NULL,
      Data TEXT NOT NULL,
      INDEX (Expires_at))`).catch(err => console.error('Could not create the Web_session table:', err.message));
    // Clear out old sign-ins once an hour
    setInterval(() => {
      db.query('DELETE FROM Web_session WHERE Expires_at < NOW()').catch(() => {});
    }, 60 * 60 * 1000).unref();
  }
  expiry(sess) {
    const ms = sess && sess.cookie && sess.cookie.expires
      ? new Date(sess.cookie.expires).getTime()
      : Date.now() + 24 * 60 * 60 * 1000;   // browser-session cookies: keep for 1 day
    return new Date(ms);
  }
  get(sid, cb) {
    this.ready.then(() => db.query('SELECT Data FROM Web_session WHERE Session_id = ? AND Expires_at > NOW()', [sid]))
      .then(([rows]) => cb(null, rows.length ? JSON.parse(rows[0].Data) : null))
      .catch(cb);
  }
  set(sid, sess, cb) {
    this.ready.then(() => db.query(
      'INSERT INTO Web_session (Session_id, Expires_at, Data) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE Expires_at = VALUES(Expires_at), Data = VALUES(Data)',
      [sid, this.expiry(sess), JSON.stringify(sess)]))
      .then(() => cb && cb(null)).catch(err => cb && cb(err));
  }
  touch(sid, sess, cb) {
    this.ready.then(() => db.query('UPDATE Web_session SET Expires_at = ? WHERE Session_id = ?', [this.expiry(sess), sid]))
      .then(() => cb && cb(null)).catch(err => cb && cb(err));
  }
  destroy(sid, cb) {
    this.ready.then(() => db.query('DELETE FROM Web_session WHERE Session_id = ?', [sid]))
      .then(() => cb && cb(null)).catch(err => cb && cb(err));
  }
}

app.use(express.json());
app.use(session({
  name: 'agri.sid',
  secret: process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex'),
  store: new DatabaseSessionStore(),
  resave: false,
  saveUninitialized: false,
  cookie: { httpOnly: true, sameSite: 'lax', secure: ONLINE }
}));

// ---------- Limit sign-in attempts ----------
// After 10 wrong passwords for the same email (or 30 from the same device) in 15 minutes,
// sign-in is paused for that email/device until the 15 minutes are up.
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const failedLogins = new Map();   // key -> { count, since }
function loginBlocked(keys) {
  const now = Date.now();
  return keys.some(([key, max]) => {
    const entry = failedLogins.get(key);
    if (!entry) return false;
    if (now - entry.since > LOGIN_WINDOW_MS) { failedLogins.delete(key); return false; }
    return entry.count >= max;
  });
}
function recordFailedLogin(keys) {
  const now = Date.now();
  for (const [key] of keys) {
    const entry = failedLogins.get(key);
    if (!entry || now - entry.since > LOGIN_WINDOW_MS) failedLogins.set(key, { count: 1, since: now });
    else entry.count++;
  }
}
setInterval(() => {
  const now = Date.now();
  for (const [key, entry] of failedLogins) if (now - entry.since > LOGIN_WINDOW_MS) failedLogins.delete(key);
}, LOGIN_WINDOW_MS).unref();

// ---------- Website files ----------
// The pages live in the main project folder, next to server.js.
// Only these are shared with visitors: .html pages and images in the main folder,
// plus the css, js, img and uploads folders. Everything else (server.js, db.js,
// .env, scripts, node_modules, private_uploads) is never sent to the browser.
// The admin pages (admin-pages folder) are only shared with signed-in admins.
const PUBLIC_FILE = /^\/(?:$|[^/]+\.(?:html|png|jpe?g|webp|svg|ico)$|(?:css|js|img|uploads)\/[^]+|admin-pages\/[a-z0-9-]+\.html)$/i;
const ADMIN_PAGE = /^\/admin-pages\/([a-z0-9-]+\.html)$/i;
const SIGN_IN_URL = '/Agri%20Connect%20-%20Sign%20In.html';
const staticFiles = express.static(ROOT, { dotfiles: 'ignore', index: 'index.html' });
const uploadedFiles = express.static(PUBLIC_UPLOAD_DIR, { dotfiles: 'ignore', index: false });

app.use(async (req, res, next) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return next();
  if (req.path.startsWith('/api/')) return next();
  if (!PUBLIC_FILE.test(req.path) || req.path.includes('..')) return next();

  const adminPage = req.path.match(ADMIN_PAGE);
  if (adminPage) {
    try {
      const user = req.session.userId ? await loadUser(req.session.userId) : null;
      if (!user) return res.redirect(`${SIGN_IN_URL}?next=admin-pages/${adminPage[1]}`);
      if (user.role !== 'Admin') return res.redirect('/index.html');
      res.set('Cache-Control', 'no-store');   // so a signed-out browser can't show it from memory
    } catch (err) {
      return next(err);
    }
  }
  if (req.path.startsWith('/uploads/')) {
    req.url = req.url.slice('/uploads'.length);
    return uploadedFiles(req, res, next);
  }
  staticFiles(req, res, next);
});


// =========================================
// HELPERS
// =========================================

const PARISHES = ['Clarendon', 'Hanover', 'Kingston', 'Manchester', 'Portland', 'St. Andrew', 'St. Ann',
  'St. Catherine', 'St. Elizabeth', 'St. James', 'St. Mary', 'St. Thomas', 'Trelawny', 'Westmoreland'];

// Password rule used everywhere: at least 1 number and 1 special character
function passwordMeetsRule(password) {
  return /[0-9]/.test(password) && /[^A-Za-z0-9\s]/.test(password);
}

// Loads the signed-in user, plus their customer or farmer details
// =========================================
// SUSPENSIONS AND BANS
// A suspended (until a date) or banned account can't sign in, and is signed out straight away.
// A banned or suspended farmer's listings are hidden from the marketplace.
// =========================================
// For queries that join the farmer's User row as "u": true while the account may be used
const ACTIVE_ACCOUNT_SQL = "(u.Account_status = 'Active' OR (u.Account_status = 'Suspended' AND u.Suspended_until <= NOW()))";

// null if the account can be used, otherwise { status, until, reason, message }
async function accountRestriction(userId) {
  let rows;
  try {
    [rows] = await db.query(
      `SELECT Account_status, Restriction_reason, TIMESTAMPDIFF(SECOND, NOW(), Suspended_until) AS Left_s
       FROM \`User\` WHERE User_id = ?`, [userId]);
  } catch (err) {
    if (err.code === 'ER_BAD_FIELD_ERROR') return null;   // before "npm run update-database"
    throw err;
  }
  const r = rows[0];
  if (!r || r.Account_status === 'Active') return null;
  if (r.Account_status === 'Suspended' && !(Number(r.Left_s) > 0)) {
    // The suspension is over: the account works again
    await db.query("UPDATE `User` SET Account_status = 'Active', Suspended_until = NULL, Restriction_reason = NULL WHERE User_id = ? AND Account_status = 'Suspended'", [userId]);
    return null;
  }
  const until = r.Account_status === 'Suspended'
    ? jamaicaLabel(new Date(Date.now() + Number(r.Left_s) * 1000), { day: 'numeric', month: 'long', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true })
    : null;
  const reason = r.Restriction_reason ? ` Reason: ${r.Restriction_reason}` : '';
  return {
    status: r.Account_status,
    until,
    reason: r.Restriction_reason || '',
    message: r.Account_status === 'Banned'
      ? `This account has been banned from Agri Connect.${reason}`
      : `This account is suspended until ${until}.${reason}`
  };
}

async function loadUser(userId) {
  if (await accountRestriction(userId)) return null;   // suspended or banned: treated as signed out
  const [rows] = await db.query(
    `SELECT u.User_id, u.F_name, u.L_name, u.Email, u.Phone_num, u.Parish, u.Role,
            c.Customer_id, f.Farmer_id, f.Farm_parish, f.Farm_name, r.Verif_status
     FROM \`User\` u
     LEFT JOIN Customer c ON c.User_id = u.User_id
     LEFT JOIN Farmer f ON f.User_id = u.User_id
     LEFT JOIN RADA_Record r ON r.Farmer_id = f.Farmer_id
     WHERE u.User_id = ?`,
    [userId]
  );
  if (rows.length === 0) return null;

  const row = rows[0];
  return {
    id: row.User_id,
    firstName: row.F_name,
    lastName: row.L_name,
    email: row.Email,
    phone: row.Phone_num,
    parish: row.Parish,
    role: row.Role,
    customerId: row.Customer_id || null,
    farmer: row.Farmer_id ? {
      farmerId: row.Farmer_id,
      farmName: row.Farm_name,
      farmParish: row.Farm_parish,
      verifStatus: row.Verif_status || 'Pending',
      verified: row.Verif_status === 'Verified'
    } : null
  };
}

// Where each kind of user goes after signing in
function homePageFor(user) {
  if (user.role === 'Farmer' && user.farmer) return 'overview.html';   // the farmer hub
  if (user.role === 'Admin') return 'admin-pages/admin.html';          // the admin dashboard
  return 'index.html';
}

// Signs the user in by starting a fresh session
function startSession(req, userId, remember) {
  return new Promise((resolve, reject) => {
    req.session.regenerate(err => {
      if (err) return reject(err);
      req.session.userId = userId;
      if (remember) req.session.cookie.maxAge = 30 * 24 * 60 * 60 * 1000;   // 30 days
      req.session.save(saveErr => (saveErr ? reject(saveErr) : resolve()));
    });
  });
}

// Stops the request unless a farmer is signed in (any farmer, verified or not)
async function requireFarmer(req, res, next) {
  try {
    if (!req.session.userId) return res.status(401).json({ error: 'Please sign in.' });
    const user = await loadUser(req.session.userId);
    if (!user) {
      req.session.destroy(() => {});
      return res.status(401).json({ error: 'Please sign in again.' });
    }
    if (user.role !== 'Farmer' || !user.farmer) {
      return res.status(403).json({ error: 'Only farmer accounts can use the farmer hub.' });
    }
    req.user = user;
    next();
  } catch (err) {
    next(err);
  }
}

// Stops the request unless a verified farmer is signed in
async function requireVerifiedFarmer(req, res, next) {
  try {
    if (!req.session.userId) {
      return res.status(401).json({ error: 'Please sign in to create a listing.' });
    }
    const user = await loadUser(req.session.userId);
    if (!user) {
      req.session.destroy(() => {});
      return res.status(401).json({ error: 'Please sign in again.' });
    }
    if (user.role !== 'Farmer' || !user.farmer) {
      return res.status(403).json({ error: 'Only farmer accounts can create listings.' });
    }
    if (user.farmer.verifStatus === 'Rejected') {
      return res.status(403).json({ error: 'Your farmer application was declined, so you can\'t publish listings. Contact support for help.' });
    }
    if (!user.farmer.verified && (await getSettings()).requireFarmerVerification) {
      return res.status(403).json({ error: 'Your farm must be RADA verified before you can publish listings.' });
    }
    req.user = user;
    next();
  } catch (err) {
    next(err);
  }
}

// ---------- Admins and their access levels ----------
// Full: everything. Operations: farmers, listings, orders, reports.
// Support: disputes, community (chat reports, suspensions, bans), orders, reports. Every admin sees the overview.
const ADMIN_AREAS = {
  Full: ['overview', 'farmers', 'listings', 'orders', 'disputes', 'community', 'reports', 'settings'],
  Operations: ['overview', 'farmers', 'listings', 'orders', 'reports'],
  Support: ['overview', 'orders', 'disputes', 'community', 'reports']
};
async function loadAdmin(userId) {
  const [rows] = await db.query('SELECT Admin_id, Access_level FROM Admin WHERE User_id = ?', [userId]);
  const level = rows.length && ADMIN_AREAS[rows[0].Access_level] ? rows[0].Access_level : 'Full';
  return { adminId: rows.length ? rows[0].Admin_id : null, accessLevel: level, areas: ADMIN_AREAS[level] };
}

// Stops the request unless an Admin with access to this area is signed in
function adminOnly(area) {
  return async (req, res, next) => {
    try {
      if (!req.session.userId) return res.status(401).json({ error: 'Please sign in as an admin.' });
      const user = await loadUser(req.session.userId);
      if (!user) {
        req.session.destroy(() => {});
        return res.status(401).json({ error: 'Please sign in again.' });
      }
      if (user.role !== 'Admin') return res.status(403).json({ error: 'Only admin accounts can do this.' });
      user.admin = await loadAdmin(user.id);
      if (!user.admin.areas.includes(area)) {
        return res.status(403).json({ error: `Your admin access (${user.admin.accessLevel}) doesn't include ${area}. Ask a Full admin to change it.` });
      }
      req.user = user;
      next();
    } catch (err) {
      next(err);
    }
  };
}

// ---------- Marketplace settings (admin Settings page) ----------
const SETTING_DEFAULTS = {
  require_farmer_verification: 'true',
  review_new_listings: 'true',
  maintenance_mode: 'false',
  support_email: 'support@agriconnect.jm'
};
async function getSettings() {
  const values = { ...SETTING_DEFAULTS };
  try {
    const [rows] = await db.query('SELECT Setting_key, Setting_value FROM Platform_Setting');
    for (const row of rows) values[row.Setting_key] = row.Setting_value;
  } catch (err) {
    // The table only exists after "npm run update-database"; until then use the defaults
    if (err.code !== 'ER_NO_SUCH_TABLE') throw err;
  }
  return {
    requireFarmerVerification: values.require_farmer_verification !== 'false',
    reviewNewListings: values.review_new_listings !== 'false',
    maintenanceMode: values.maintenance_mode === 'true',
    supportEmail: values.support_email
  };
}

// Deletes files that were uploaded for a listing that could not be saved
function removeUploadedFiles(req) {
  const groups = Object.values(req.files || {});
  for (const files of groups) {
    for (const file of files) fs.unlink(file.path, () => {});
  }
}

const SHORT_DATE = { day: 'numeric', month: 'short', year: 'numeric' };
const LONG_DATE = { day: 'numeric', month: 'long', year: 'numeric' };
function formatDate(value, options) {
  if (!value) return '';
  const date = value instanceof Date ? value : new Date(value);
  return date.toLocaleDateString('en-GB', { ...options, timeZone: 'UTC' });
}


// =========================================
// PRODUCTS: database rows -> what the pages show
// =========================================
const PRODUCT_SELECT = `
  SELECT p.Product_id, p.Name, p.Category, p.Subcategory, p.Tag, p.Quantity, p.Price, p.Image,
         p.Description, p.Unit, p.Parish, p.Pickup_location, p.Farm_pickup, p.Delivery, p.Status,
         f.Farmer_id, f.Farm_name, u.F_name, u.L_name, r.Verif_status,
         c.Product_id AS Crop_id, c.Variety, c.Harvest_date, c.Growing_method, c.Min_order,
         c.Grade, c.Spray_use, c.Storage, c.Packaging,
         l.Product_id AS Livestock_id, l.Species_breed, l.Sex, l.Age, l.Live_weight,
         l.Animal_id, l.Health, l.Transport
  FROM Product p
  JOIN Farmer f ON f.Farmer_id = p.Farmer_id
  JOIN \`User\` u ON u.User_id = f.User_id
  LEFT JOIN RADA_Record r ON r.Farmer_id = f.Farmer_id
  LEFT JOIN Crop_Detail c ON c.Product_id = p.Product_id
  LEFT JOIN Livestock_Detail l ON l.Product_id = p.Product_id`;

function toDisplayProduct(row) {
  const isLivestock = row.Category === 'Livestock';
  const fullName = `${row.F_name} ${row.L_name}`;
  const verified = row.Verif_status === 'Verified';

  let harvestDate = 'Ready for pickup';
  let farmDesc = row.Description || '';
  let labels = ['VARIETY', 'GROWING METHOD', 'HARVEST DATE', 'STORAGE'];
  let details = ['—', '—', '—', '—'];

  if (row.Livestock_id) {
    // Live animals
    labels = ['BREED', 'AGE', 'WEIGHT', 'HEALTH'];
    details = [
      row.Species_breed || '—',
      row.Age || '—',
      row.Live_weight ? `${Number(row.Live_weight)} kg` : '—',
      row.Health || '—'
    ];
    farmDesc = [row.Health, row.Transport].filter(Boolean).join('. ') || farmDesc;
  } else if (row.Crop_id) {
    // Crops, and animal products such as eggs, pork and cheese
    if (isLivestock) labels = ['PRODUCT', 'METHOD', 'DATE', 'STORAGE'];
    details = [
      row.Variety || '—',
      row.Growing_method || '—',
      formatDate(row.Harvest_date, SHORT_DATE) || '—',
      row.Storage || '—'
    ];
    harvestDate = `${isLivestock ? 'Prepared' : 'Harvested'} ${formatDate(row.Harvest_date, LONG_DATE)}`;
    farmDesc = row.Spray_use || farmDesc;
  }

  return {
    id: row.Product_id,
    title: row.Name,
    tag: row.Tag || (isLivestock ? 'Health checked' : 'Freshly harvested'),
    price: Number(row.Price),
    unit: row.Unit || (isLivestock ? 'head' : 'lb'),
    parish: row.Parish || '',
    categoryGroup: row.Category,
    category: row.Subcategory ? `${row.Category} - ${row.Subcategory}` : row.Category,
    description: row.Description || '',
    stock: row.Quantity,
    minOrder: row.Min_order || 1,
    image: row.Image || 'img/png_ver/logo2.png',
    harvestDate,
    harvestLoc: `From ${row.Farm_name || fullName} in ${row.Parish || 'Jamaica'}.`,
    farmerId: row.Farmer_id,
    farmerFarm: row.Farm_name || fullName,
    farmerName: `${fullName} · ${verified ? 'Verified farmer' : 'Farmer'}`,
    farmerInitials: `${row.F_name.charAt(0)}${row.L_name.charAt(0)}`.toUpperCase(),
    farmDesc,
    detailLabels: labels,
    details,
    farmPickup: !!row.Farm_pickup,
    delivery: !!row.Delivery,
    pickupLocation: row.Pickup_location || '',
    verified
  };
}


// =========================================
// FILE UPLOADS (create listing photos and documents)
// =========================================
const IMAGE_TYPES = ['image/jpeg', 'image/png'];
const DOCUMENT_TYPES = ['application/pdf', 'image/jpeg', 'image/png'];

const upload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, file.fieldname === 'Image' ? PHOTO_DIR : DOCUMENT_DIR),
    filename: (req, file, cb) => {
      const ext = path.extname(file.originalname).toLowerCase().replace(/[^.a-z0-9]/g, '');
      cb(null, `${Date.now()}-${crypto.randomBytes(6).toString('hex')}${ext}`);
    }
  }),
  limits: { fileSize: 10 * 1024 * 1024, files: 7 },   // 10 MB each
  fileFilter: (req, file, cb) => {
    const allowed = file.fieldname === 'Image' ? IMAGE_TYPES : DOCUMENT_TYPES;
    if (allowed.includes(file.mimetype)) return cb(null, true);
    const err = new Error(file.fieldname === 'Image'
      ? 'Photos must be JPG or PNG files.'
      : 'Documents must be PDF, JPG or PNG files.');
    err.status = 400;
    cb(err);
  }
});

const listingUploads = upload.fields([
  { name: 'Image', maxCount: 5 },
  { name: 'Crop_document', maxCount: 1 },
  { name: 'Vet_record', maxCount: 1 }
]);


// =========================================
// LISTING VALIDATION
// =========================================
const UNITS = {
  Crops: ['lb', 'kg', 'dozen', 'bunch', 'bundle', 'head', 'crate'],
  Livestock: ['head', 'pair', 'lot', 'bird', 'lb', 'dozen']
};
const GRADES = ['Grade A · Large, unblemished', 'Grade B · Medium, minor marks', 'Mixed sizes', 'Processing grade'];
const SEXES = ['Male', 'Female', 'Mixed (group)'];
const METHODS = ['', 'Conventional', 'Organic', 'Greenhouse', 'Hydroponic'];

// Checks the form on the server too, so bad data can never reach the database.
// Returns { errors: [...field names], values: {...cleaned values} }
function validateListing(body) {
  const errors = [];
  const text = (name, max) => {
    const value = (body[name] || '').toString().trim();
    return max ? value.slice(0, max) : value;
  };
  const required = (name, value) => { if (!value) errors.push(name); return value; };
  const positiveNumber = (name, isInteger) => {
    const value = Number(body[name]);
    const ok = Number.isFinite(value) && value > 0 && (!isInteger || Number.isInteger(value));
    if (!ok) errors.push(name);
    return value;
  };
  const oneOf = (name, list, isRequired = true) => {
    const value = text(name);
    if ((isRequired || value) && !list.includes(value)) errors.push(name);
    return value;
  };

  const category = body.Category === 'Livestock' ? 'Livestock' : (body.Category === 'Crops' ? 'Crops' : null);
  if (!category) errors.push('Category');

  const values = {
    category,
    name: required('Name', text('Name', 100)),
    description: required('Description', text('Description', 2000)),
    price: positiveNumber('Price'),
    unit: oneOf('Unit', UNITS[category] || []),
    quantity: positiveNumber('Quantity', true),
    parish: oneOf('Parish', PARISHES),
    pickupLocation: required('Pickup_location', text('Pickup_location', 255)),
    farmPickup: true,   // buyers can always collect from the pickup location
    delivery: oneOf('Delivery', ['Yes', 'No']) === 'Yes'
  };

  if (category === 'Crops') {
    const harvestDate = text('Harvest_date');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(harvestDate) || isNaN(Date.parse(harvestDate))) errors.push('Harvest_date');
    const minOrderText = text('Min_order');
    let minOrder = null;
    if (minOrderText) minOrder = positiveNumber('Min_order', true);

    values.details = {
      variety: required('Variety', text('Variety', 100)),
      harvestDate,
      growingMethod: oneOf('Growing_method', METHODS, false) || null,
      minOrder,
      grade: oneOf('Grade', GRADES),
      sprayUse: required('Spray_use', text('Spray_use', 255)),
      storage: required('Storage', text('Storage', 255)),
      packaging: text('Packaging', 100) || null
    };
  }

  if (category === 'Livestock') {
    values.details = {
      speciesBreed: required('Species_breed', text('Species_breed', 100)),
      sex: oneOf('Sex', SEXES),
      age: required('Age', text('Age', 50)),
      liveWeight: positiveNumber('Live_weight'),
      animalId: text('Animal_id', 50) || null,
      health: required('Health', text('Health', 255)),
      transport: required('Transport', text('Transport', 255))
    };
  }

  return { errors, values };
}


// =========================================
// ROUTES: TESTING
// =========================================

// Open http://localhost:3000/api/test to check the database connection
app.get('/api/test', async (req, res) => {
  try {
    const [rows] = await db.query('SELECT COUNT(*) AS users FROM `User`');
    res.json({ connected: true, users: rows[0].users });
  } catch (err) {
    res.status(500).json({ connected: false, error: err.message });
  }
});


// =========================================
// ROUTES: ACCOUNTS
// =========================================

// Create Account page
app.post('/api/auth/signup', async (req, res, next) => {
  const body = req.body || {};
  const clean = (value, max) => (value || '').toString().trim().slice(0, max);

  const role = body.role === 'farmer' ? 'Farmer' : (body.role === 'buyer' ? 'Customer' : null);
  const firstName = clean(body.firstName, 50);
  const lastName = clean(body.lastName, 50);
  const email = clean(body.email, 100).toLowerCase();
  const phone = clean(body.phone, 20);
  const parish = clean(body.parish, 50);
  const password = (body.password || '').toString();
  const farmName = clean(body.farmName, 100);
  const radaNumber = clean(body.radaNumber, 50);

  const errors = [];
  if (!role) errors.push('role');
  if (!firstName) errors.push('first-name');
  if (!lastName) errors.push('last-name');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) errors.push('email');
  if (!/^[0-9+()\-\s]{7,20}$/.test(phone)) errors.push('phone');
  if (!PARISHES.includes(parish)) errors.push('parish');
  if (password.length < 8 || !passwordMeetsRule(password)) errors.push('password');
  if (role === 'Farmer' && !farmName) errors.push('farm-name');
  if (role === 'Farmer' && !radaNumber) errors.push('rada-number');
  if (body.agreed !== true) errors.push('terms');
  if (errors.length > 0) {
    return res.status(400).json({ error: 'Please check the highlighted fields.', fields: errors });
  }

  let conn;
  try {
    const [existing] = await db.query('SELECT User_id FROM `User` WHERE Email = ?', [email]);
    if (existing.length > 0) {
      return res.status(409).json({ error: 'An account with this email already exists. Try signing in instead.', fields: ['email'] });
    }
    if (role === 'Farmer') {
      const [radaTaken] = await db.query('SELECT RADA_id FROM RADA_Record WHERE RADA_reg_num = ?', [radaNumber]);
      if (radaTaken.length > 0) {
        return res.status(409).json({ error: 'This RADA registration number is already linked to an account.', fields: ['rada-number'] });
      }
    }

    const hash = await bcrypt.hash(password, 10);
    conn = await db.getConnection();
    await conn.beginTransaction();

    const [userResult] = await conn.query(
      'INSERT INTO `User` (F_name, L_name, Email, Phone_num, Parish, Role, Password_hash) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [firstName, lastName, email, phone, parish, role, hash]
    );
    const userId = userResult.insertId;

    if (role === 'Customer') {
      await conn.query('INSERT INTO Customer (User_id, Customer_type) VALUES (?, ?)', [userId, 'Individual']);
    } else {
      const [farmerResult] = await conn.query(
        'INSERT INTO Farmer (User_id, Farm_parish, Farm_name) VALUES (?, ?, ?)',
        [userId, parish, farmName]
      );
      // New farmers wait for RADA verification before they can publish
      await conn.query(
        "INSERT INTO RADA_Record (Farmer_id, RADA_reg_num, Verif_status) VALUES (?, ?, 'Pending')",
        [farmerResult.insertId, radaNumber]
      );
    }

    await conn.commit();
    conn.release();
    conn = null;

    await startSession(req, userId, false);
    const user = await loadUser(userId);
    res.status(201).json({ user, redirect: role === 'Farmer' ? 'overview.html' : 'index.html' });
  } catch (err) {
    if (conn) {
      await conn.rollback().catch(() => {});
      conn.release();
    }
    if (err.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({ error: 'An account with these details already exists.', fields: ['email'] });
    }
    next(err);
  }
});

// Sign In page
app.post('/api/auth/login', async (req, res, next) => {
  try {
    const email = (req.body.email || '').toString().trim();
    const password = (req.body.password || '').toString();
    const remember = req.body.remember === true;

    if (!email || !password) {
      return res.status(400).json({ error: 'Enter your email address and password.' });
    }

    const limitKeys = [[`email:${email.toLowerCase()}`, 10], [`ip:${req.ip}`, 30]];
    if (loginBlocked(limitKeys)) {
      return res.status(429).json({ error: 'Too many sign-in attempts. Please wait 15 minutes and try again, or use "Forgot password".' });
    }

    const [rows] = await db.query('SELECT User_id, Password_hash FROM `User` WHERE Email = ?', [email]);
    const storedHash = rows.length ? rows[0].Password_hash : null;
    const passwordOk = storedHash && storedHash.startsWith('$2')
      ? await bcrypt.compare(password, storedHash)
      : false;

    if (!passwordOk) {
      recordFailedLogin(limitKeys);
      return res.status(401).json({ error: 'Incorrect email or password.' });
    }
    failedLogins.delete(limitKeys[0][0]);
    const restriction = await accountRestriction(rows[0].User_id);
    if (restriction) {
      const settings = await getSettings();
      return res.status(403).json({ error: `${restriction.message} If you think this is a mistake, email ${settings.supportEmail}.`, restricted: restriction.status });
    }

    await startSession(req, rows[0].User_id, remember);
    const user = await loadUser(rows[0].User_id);
    // Signed in with a temporary password from an admin: choose a new one first
    if (await mustChangePassword(user.id)) {
      user.mustChangePassword = true;
      return res.json({ user, redirect: 'settings.html#security' });
    }
    res.json({ user, redirect: homePageFor(user) });
  } catch (err) {
    next(err);
  }
});

app.post('/api/auth/logout', (req, res) => {
  req.session.destroy(() => {
    res.clearCookie('agri.sid');
    res.json({ ok: true });
  });
});

// Who is signed in? Used by the page headers, create listing and checkout
app.get('/api/me', async (req, res, next) => {
  try {
    // Answers { user: null } when nobody is signed in (not an error)
    if (!req.session.userId) return res.json({ user: null });
    const user = await loadUser(req.session.userId);
    if (!user) {
      req.session.destroy(() => {});
      return res.json({ user: null });
    }
    if (user.role === 'Admin') user.admin = await loadAdmin(user.id);
    user.mustChangePassword = await mustChangePassword(user.id);
    res.json({ user });
  } catch (err) {
    next(err);
  }
});


// =========================================
// ROUTES: PRODUCTS
// =========================================

// Approved products for the marketplace
// =========================================
// FAVOURITES (the heart button) — saved per account in the Favorite table
// =========================================
async function favoriteIds(userId) {
  try {
    const [rows] = await db.query('SELECT Product_id FROM Favorite WHERE User_id = ? ORDER BY Created_at DESC', [userId]);
    return rows.map(r => r.Product_id);
  } catch (err) {
    if (err.code === 'ER_NO_SUCH_TABLE') return [];   // before "npm run update-database"
    throw err;
  }
}

app.get('/api/favorites', async (req, res, next) => {
  try {
    if (!req.session.userId) return res.json({ signedIn: false, ids: [] });
    res.json({ signedIn: true, ids: await favoriteIds(req.session.userId) });
  } catch (err) {
    next(err);
  }
});

// Save or un-save one product: body { saved: true | false }
app.post('/api/favorites/:productId', requireSignedIn, async (req, res, next) => {
  try {
    const productId = Number(req.params.productId);
    if (!Number.isInteger(productId) || productId < 1) return res.status(400).json({ error: 'Unknown product.' });
    if (req.body.saved) {
      const [found] = await db.query('SELECT Product_id FROM Product WHERE Product_id = ?', [productId]);
      if (!found.length) return res.status(404).json({ error: 'That product no longer exists.' });
      await db.query('INSERT IGNORE INTO Favorite (User_id, Product_id) VALUES (?, ?)', [req.user.id, productId]);
    } else {
      await db.query('DELETE FROM Favorite WHERE User_id = ? AND Product_id = ?', [req.user.id, productId]);
    }
    res.json({ ids: await favoriteIds(req.user.id) });
  } catch (err) {
    next(err);
  }
});

// Hearts clicked before signing in are added to the account after signing in
app.post('/api/favorites', requireSignedIn, async (req, res, next) => {
  try {
    const ids = (Array.isArray(req.body.ids) ? req.body.ids : [])
      .map(Number).filter(id => Number.isInteger(id) && id > 0).slice(0, 200);
    if (ids.length) {
      const [found] = await db.query('SELECT Product_id FROM Product WHERE Product_id IN (?)', [ids]);
      for (const row of found) {
        await db.query('INSERT IGNORE INTO Favorite (User_id, Product_id) VALUES (?, ?)', [req.user.id, row.Product_id]);
      }
    }
    res.json({ ids: await favoriteIds(req.user.id) });
  } catch (err) {
    next(err);
  }
});

// The support email set in Admin -> Settings (used by the Help Centre's "Email support" button)
app.get('/api/support', async (req, res, next) => {
  try {
    res.json({ email: (await getSettings()).supportEmail });
  } catch (err) {
    next(err);
  }
});

app.get('/api/products', async (req, res, next) => {
  try {
    const [rows] = await db.query(`${PRODUCT_SELECT} WHERE p.Status = 'Approved' AND ${ACTIVE_ACCOUNT_SQL} ORDER BY p.Product_id`);
    res.json(rows.map(toDisplayProduct));
  } catch (err) {
    next(err);
  }
});

// One approved product, with all its photos (product page)
app.get('/api/products/:id', async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(404).json({ error: 'Product not found.' });

    const [rows] = await db.query(`${PRODUCT_SELECT} WHERE p.Product_id = ? AND p.Status = 'Approved' AND ${ACTIVE_ACCOUNT_SQL}`, [id]);
    if (rows.length === 0) return res.status(404).json({ error: 'Product not found.' });

    const product = toDisplayProduct(rows[0]);
    const [images] = await db.query(
      'SELECT Image_path FROM Product_Image WHERE Product_id = ? ORDER BY Sort_order', [id]);
    product.images = images.length ? images.map(img => img.Image_path) : [product.image];
    res.json(product);
  } catch (err) {
    next(err);
  }
});

// Create a listing (create listing page). Saved as "Pending" until an admin approves it.
app.post('/api/products', requireVerifiedFarmer, listingUploads, async (req, res, next) => {
  const { errors, values } = validateListing(req.body);
  if (errors.length > 0) {
    removeUploadedFiles(req);
    return res.status(400).json({ error: 'Some required fields are missing or invalid.', fields: errors });
  }

  const photos = (req.files && req.files.Image) || [];
  const photoPaths = photos.map(file => `uploads/products/${file.filename}`);
  const documentFile = req.files && (req.files.Crop_document || req.files.Vet_record);
  const documentName = documentFile ? documentFile[0].filename : null;

  let conn;
  let listingStatus = 'Pending';
  try {
    // New listings wait for an admin, unless an admin turned that off in Settings
    if (!(await getSettings()).reviewNewListings) listingStatus = 'Approved';
    conn = await db.getConnection();
    await conn.beginTransaction();

    const [result] = await conn.query(
      `INSERT INTO Product
         (Farmer_id, Name, Category, Quantity, Price, Image, Description, Unit,
          Parish, Pickup_location, Farm_pickup, Delivery, Status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [req.user.farmer.farmerId, values.name, values.category, values.quantity, values.price,
       photoPaths[0] || null, values.description, values.unit, values.parish,
       values.pickupLocation, values.farmPickup, values.delivery, listingStatus]
    );
    const productId = result.insertId;
    const d = values.details;

    if (values.category === 'Crops') {
      await conn.query(
        `INSERT INTO Crop_Detail
           (Product_id, Variety, Harvest_date, Growing_method, Min_order, Grade,
            Spray_use, Storage, Packaging, Certificate_file)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [productId, d.variety, d.harvestDate, d.growingMethod, d.minOrder, d.grade,
         d.sprayUse, d.storage, d.packaging, documentName]
      );
    } else {
      await conn.query(
        `INSERT INTO Livestock_Detail
           (Product_id, Species_breed, Sex, Age, Live_weight, Animal_id, Health, Transport, Vet_record_file)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [productId, d.speciesBreed, d.sex, d.age, d.liveWeight, d.animalId,
         d.health, d.transport, documentName]
      );
    }

    for (let i = 0; i < photoPaths.length; i++) {
      await conn.query(
        'INSERT INTO Product_Image (Product_id, Image_path, Sort_order) VALUES (?, ?, ?)',
        [productId, photoPaths[i], i]
      );
    }

    await conn.commit();
    res.status(201).json({ productId, status: listingStatus });
  } catch (err) {
    if (conn) await conn.rollback().catch(() => {});
    removeUploadedFiles(req);
    next(err);
  } finally {
    if (conn) conn.release();
  }
});


// =========================================
// ROUTES: MY LISTINGS (my-listings.html)
// Current listings: on the marketplace, waiting for review, or paused by the farmer.
// Previous listings: sold out, not approved, or deleted (kept when they have orders).
// =========================================
const LISTING_LOW_STOCK = 10;
function listingState(p) {
  if (p.Status === 'Removed') return 'Deleted';
  if (p.Status === 'Rejected') return 'Not approved';
  if (p.Status === 'Paused') return 'Paused';
  if (p.Status === 'Pending') return 'Pending review';
  if (p.Quantity <= 0) return 'Sold out';
  if (p.Quantity <= LISTING_LOW_STOCK) return 'Low stock';
  return 'Active';
}

// One of this farmer's listings (or an error to send back)
async function ownListing(req, productId) {
  const [rows] = await db.query(
    `SELECT p.*, cd.Min_order,
            (SELECT COUNT(*) FROM Order_Item oi WHERE oi.Product_id = p.Product_id) AS Order_lines
     FROM Product p LEFT JOIN Crop_Detail cd ON cd.Product_id = p.Product_id
     WHERE p.Product_id = ? AND p.Farmer_id = ?`, [productId, req.user.farmer.farmerId]);
  return rows[0] || null;
}

app.get('/api/farmer/listings', requireFarmerAccount, async (req, res, next) => {
  try {
    const [rows] = await db.query(
      `SELECT p.Product_id, p.Name, p.Category, p.Subcategory, p.Quantity, p.Price, p.Unit, p.Image, p.Status,
              p.Description, p.Delivery, p.Farm_pickup, p.Pickup_location, cd.Min_order,
              TIMESTAMPDIFF(SECOND, p.Created_at, NOW()) AS Age_s,
              (SELECT COALESCE(SUM(oi.Quantity), 0) FROM Order_Item oi JOIN \`Order\` o ON o.Order_id = oi.Order_id
                WHERE oi.Product_id = p.Product_id AND o.Status NOT IN ('Cancelled', 'Awaiting payment')) AS Sold,
              (SELECT COUNT(*) FROM Order_Item oi WHERE oi.Product_id = p.Product_id) AS Order_lines,
              (SELECT COUNT(*) FROM Order_Item oi JOIN \`Order\` o ON o.Order_id = oi.Order_id
                WHERE oi.Product_id = p.Product_id AND o.Status IN ('Awaiting payment', 'Pending', 'Confirmed', 'Shipped')) AS Open_orders
       FROM Product p LEFT JOIN Crop_Detail cd ON cd.Product_id = p.Product_id
       WHERE p.Farmer_id = ?
       ORDER BY p.Product_id DESC`, [req.user.farmer.farmerId]);
    const listings = rows.map(p => {
      const state = listingState(p);
      return {
        id: p.Product_id,
        name: p.Name,
        category: p.Category,
        subcategory: p.Subcategory || '',
        price: Number(p.Price),
        unit: p.Unit || '',
        quantity: p.Quantity,
        minOrder: p.Min_order || null,
        image: p.Image || 'img/png_ver/logo1.png',
        description: p.Description || '',
        delivery: !!p.Delivery,
        pickupLocation: p.Pickup_location || '',
        status: p.Status,
        state,
        current: ['Active', 'Low stock', 'Pending review', 'Paused'].includes(state),
        sold: Number(p.Sold),
        hasOrders: Number(p.Order_lines) > 0,
        openOrders: Number(p.Open_orders),
        created: adminDate(p.Age_s)
      };
    });
    const settings = await getSettings();
    res.json({
      farm: { name: req.user.farmer.farmName, parish: req.user.farmer.farmParish, verified: req.user.farmer.verified },
      units: UNITS,
      reviewEdits: settings.reviewNewListings,
      listings
    });
  } catch (err) {
    next(err);
  }
});

// Edit a listing. Price, stock and delivery changes go live straight away.
// A new name, description or photo goes back to review (if admins review listings).
const editUpload = upload.fields([{ name: 'Image', maxCount: 1 }]);
app.post('/api/farmer/listings/:id', requireFarmerAccount, editUpload, async (req, res, next) => {
  try {
    const p = await ownListing(req, Number(req.params.id));
    if (!p) { removeUploadedFiles(req); return res.status(404).json({ error: 'Listing not found.' }); }
    if (p.Status === 'Removed') { removeUploadedFiles(req); return res.status(409).json({ error: 'This listing was deleted. Relist it first.' }); }
    const b = req.body;
    const text = (name, max) => (b[name] == null ? '' : b[name].toString().trim().slice(0, max));
    const fields = [];
    const name = text('name', 100);
    const description = text('description', 2000);
    const price = Math.round(Number(b.price) * 100) / 100;
    const quantity = Number(b.quantity);
    const unit = text('unit', 20);
    const minOrder = b.minOrder === '' || b.minOrder == null ? null : Number(b.minOrder);
    const pickupLocation = text('pickupLocation', 255);
    const delivery = b.delivery === 'true' || b.delivery === true || b.delivery === 'Yes';
    if (!name) fields.push('name');
    if (description.length < 10) fields.push('description');
    if (!(price > 0)) fields.push('price');
    if (!Number.isInteger(quantity) || quantity < 0) fields.push('quantity');
    if (!(UNITS[p.Category] || []).includes(unit)) fields.push('unit');
    if (minOrder !== null && (!Number.isInteger(minOrder) || minOrder < 1)) fields.push('minOrder');
    if (!pickupLocation) fields.push('pickupLocation');
    if (fields.length) {
      removeUploadedFiles(req);
      return res.status(400).json({ error: 'Check the highlighted fields. The description needs at least 10 characters.', fields });
    }

    const photo = req.files && req.files.Image ? `uploads/products/${req.files.Image[0].filename}` : null;
    const needsReview = (await getSettings()).reviewNewListings && p.Status === 'Approved' &&
      (name !== p.Name || description !== (p.Description || '') || !!photo);
    const status = needsReview ? 'Pending' : p.Status;
    await db.query(
      `UPDATE Product SET Name = ?, Description = ?, Price = ?, Quantity = ?, Unit = ?, Pickup_location = ?,
              Delivery = ?, Status = ?, Updated_at = NOW()${photo ? ', Image = ?' : ''} WHERE Product_id = ?`,
      [name, description, price, quantity, unit, pickupLocation, delivery ? 1 : 0, status, ...(photo ? [photo] : []), p.Product_id]);
    if (p.Category === 'Crops') await db.query('UPDATE Crop_Detail SET Min_order = ? WHERE Product_id = ?', [minOrder, p.Product_id]);
    if (photo) {
      await db.query('UPDATE Product_Image SET Sort_order = Sort_order + 1 WHERE Product_id = ?', [p.Product_id]);
      await db.query('INSERT INTO Product_Image (Product_id, Image_path, Sort_order) VALUES (?, ?, 0)', [p.Product_id, photo]);
    }
    res.json({ ok: true, status, sentForReview: needsReview });
  } catch (err) {
    removeUploadedFiles(req);
    next(err);
  }
});

// Pause (hide from the marketplace) or put back on sale
app.post('/api/farmer/listings/:id/pause', requireFarmerAccount, async (req, res, next) => {
  try {
    const p = await ownListing(req, Number(req.params.id));
    if (!p) return res.status(404).json({ error: 'Listing not found.' });
    if (p.Status !== 'Approved') return res.status(409).json({ error: 'Only listings that are on the marketplace can be paused.' });
    await db.query("UPDATE Product SET Status = 'Paused', Updated_at = NOW() WHERE Product_id = ?", [p.Product_id]);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

app.post('/api/farmer/listings/:id/resume', requireFarmerAccount, async (req, res, next) => {
  try {
    const p = await ownListing(req, Number(req.params.id));
    if (!p) return res.status(404).json({ error: 'Listing not found.' });
    if (!['Paused', 'Removed'].includes(p.Status)) return res.status(409).json({ error: 'This listing is not paused or deleted.' });
    // A paused listing was already approved. A deleted one is checked again if admins review listings.
    const review = p.Status === 'Removed' && (await getSettings()).reviewNewListings;
    await db.query('UPDATE Product SET Status = ?, Updated_at = NOW() WHERE Product_id = ?', [review ? 'Pending' : 'Approved', p.Product_id]);
    res.json({ ok: true, status: review ? 'Pending' : 'Approved' });
  } catch (err) {
    next(err);
  }
});

// Delete: listings that were never ordered are removed completely.
// Listings with orders are kept for the order records, but hidden from everyone ("Deleted").
app.post('/api/farmer/listings/:id/delete', requireFarmerAccount, async (req, res, next) => {
  try {
    const p = await ownListing(req, Number(req.params.id));
    if (!p) return res.status(404).json({ error: 'Listing not found.' });
    if (Number(p.Order_lines) > 0) {
      await db.query("UPDATE Product SET Status = 'Removed', Updated_at = NOW() WHERE Product_id = ?", [p.Product_id]);
      return res.json({ ok: true, kept: true });
    }
    const [photos] = await db.query('SELECT Image_path FROM Product_Image WHERE Product_id = ?', [p.Product_id]);
    await db.query('DELETE FROM Product WHERE Product_id = ?', [p.Product_id]);
    for (const ph of photos) {
      if (ph.Image_path && ph.Image_path.startsWith('uploads/products/')) fs.unlink(uploadedFilePath(ph.Image_path), () => {});
    }
    res.json({ ok: true, kept: false });
  } catch (err) {
    next(err);
  }
});

// =========================================
// ROUTES: REVIEWS (product page, Reviews tab)
// Buyers can review a product once they have ordered it (one review each, which they can change).
// =========================================
async function hasOrdered(customerId, productId) {
  const [rows] = await db.query(
    `SELECT 1 FROM Order_Item oi JOIN \`Order\` o ON o.Order_id = oi.Order_id
     WHERE o.Customer_id = ? AND oi.Product_id = ? AND o.Status NOT IN ('Cancelled', 'Awaiting payment') LIMIT 1`,
    [customerId, productId]
  );
  return rows.length > 0;
}

app.get('/api/products/:id/reviews', async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(404).json({ error: 'Product not found.' });

    const [rows] = await db.query(
      `SELECT r.Rating, r.Comment, TIMESTAMPDIFF(SECOND, r.Created_at, NOW()) AS Age_s,
              r.Customer_id, u.F_name, u.L_name
       FROM Review r
       JOIN Customer c ON c.Customer_id = r.Customer_id
       JOIN \`User\` u ON u.User_id = c.User_id
       WHERE r.Product_id = ?
       ORDER BY r.Created_at DESC, r.Review_id DESC`,
      [id]
    );

    // What the person looking at the page can do
    let canReview = false;
    let myReview = null;
    let reason = 'signed-out';
    const user = req.session.userId ? await loadUser(req.session.userId) : null;
    if (user && user.customerId) {
      canReview = await hasOrdered(user.customerId, id);
      reason = canReview ? null : 'not-ordered';
      const mine = rows.find(r => r.Customer_id === user.customerId);
      if (mine) myReview = { rating: mine.Rating, comment: mine.Comment || '' };
    } else if (user) {
      reason = 'not-buyer';
    }

    const count = rows.length;
    const average = count ? Math.round((rows.reduce((sum, r) => sum + r.Rating, 0) / count) * 10) / 10 : 0;
    res.json({
      count,
      average,
      canReview,
      reason,
      myReview,
      reviews: rows.map(r => ({
        name: `${r.F_name} ${r.L_name.charAt(0)}.`,
        rating: r.Rating,
        comment: r.Comment || '',
        date: jamaicaLabel(new Date(Date.now() - Number(r.Age_s) * 1000), LONG_DATE)
      }))
    });
  } catch (err) {
    next(err);
  }
});

app.post('/api/products/:id/reviews', async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(404).json({ error: 'Product not found.' });
    if (!req.session.userId) return res.status(401).json({ error: 'Please sign in to leave a review.' });

    const user = await loadUser(req.session.userId);
    if (!user) return res.status(401).json({ error: 'Please sign in again.' });
    if (!user.customerId) return res.status(403).json({ error: 'Only buyer accounts can leave reviews.' });
    if (!(await hasOrdered(user.customerId, id))) {
      return res.status(403).json({ error: 'You can review this product after you have ordered it.' });
    }

    const rating = Number((req.body || {}).rating);
    const comment = ((req.body || {}).comment || '').toString().trim().slice(0, 500);
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
      return res.status(400).json({ error: 'Please choose a rating from 1 to 5 stars.' });
    }

    await db.query(
      `INSERT INTO Review (Product_id, Customer_id, Rating, Comment) VALUES (?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE Rating = VALUES(Rating), Comment = VALUES(Comment), Created_at = CURRENT_TIMESTAMP`,
      [id, user.customerId, rating, comment || null]
    );
    res.status(201).json({ ok: true });
  } catch (err) {
    next(err);
  }
});


// =========================================
// ROUTES: NOTIFICATIONS (the bell in the header)
// Each notification has a key; the browser remembers which keys have been seen.
// =========================================
const ORDER_UPDATES = {
  Pending: 'was placed. Waiting for the farmer to confirm.',
  Confirmed: 'was confirmed by the farmer.',
  Shipped: 'is on its way to you.',
  Delivered: 'was delivered. Enjoy, and leave a review!',
  Cancelled: 'was cancelled.',
  'Awaiting payment': 'is waiting for your card payment. Open My orders to pay.'
};

app.get('/api/notifications', async (req, res, next) => {
  try {
    if (!req.session.userId) return res.json({ signedIn: false, items: [] });
    const user = await loadUser(req.session.userId);
    if (!user) return res.json({ signedIn: false, items: [] });
    const items = [];

    if (user.customerId) {
      const [orders] = await db.query(
        `SELECT Order_id, Status, Delivery_method,
                TIMESTAMPDIFF(SECOND, Order_date, NOW()) AS Age_s
         FROM \`Order\` WHERE Customer_id = ? ORDER BY Order_date DESC, Order_id DESC LIMIT 8`,
        [user.customerId]
      );
      for (const o of orders) {
        const text = o.Status === 'Confirmed' && o.Delivery_method === 'Pickup'
          ? 'is ready for farm pickup.'
          : ORDER_UPDATES[o.Status] || `is ${o.Status.toLowerCase()}.`;
        items.push({ key: `order-${o.Order_id}-${o.Status}`, text: `Order ${orderNumber(o.Order_id)} ${text}`, ageSeconds: Number(o.Age_s) });
      }
    }

    if (user.farmer) {
      const farmerId = user.farmer.farmerId;
      const [newOrders] = await db.query(
        `SELECT o.Order_id, u.F_name, u.L_name, TIMESTAMPDIFF(SECOND, o.Order_date, NOW()) AS Age_s
         FROM \`Order\` o
         JOIN Customer c ON c.Customer_id = o.Customer_id
         JOIN \`User\` u ON u.User_id = c.User_id
         WHERE o.Status = 'Pending' AND EXISTS (
           SELECT 1 FROM Order_Item oi JOIN Product p ON p.Product_id = oi.Product_id
           WHERE oi.Order_id = o.Order_id AND p.Farmer_id = ?)
         ORDER BY o.Order_date DESC LIMIT 8`,
        [farmerId]
      );
      for (const o of newOrders) {
        items.push({
          key: `farm-order-${o.Order_id}`,
          text: `New order ${orderNumber(o.Order_id)} from ${o.F_name} ${o.L_name} needs your confirmation.`,
          link: 'overview.html#recent-orders',
          ageSeconds: Number(o.Age_s)
        });
      }
      const [listings] = await db.query(
        `SELECT Product_id, Name, Quantity, Unit, Status, TIMESTAMPDIFF(SECOND, Created_at, NOW()) AS Age_s
         FROM Product WHERE Farmer_id = ? AND (Status = 'Pending' OR (Status = 'Approved' AND Quantity <= ?))
         ORDER BY Product_id DESC LIMIT 8`,
        [farmerId, LOW_STOCK]
      );
      for (const p of listings) {
        items.push(p.Status === 'Pending'
          ? { key: `listing-${p.Product_id}-pending`, text: `Your listing “${p.Name}” is waiting for admin review.`, ageSeconds: Number(p.Age_s) }
          : { key: `listing-${p.Product_id}-low-${p.Quantity}`, text: `“${p.Name}” is running low: ${p.Quantity} ${p.Unit || 'left'}${p.Unit ? ' left' : ''}.`,
              link: `product.html?id=${p.Product_id}`, ageSeconds: null });
      }
      if (!user.farmer.verified) {
        items.push({ key: 'rada-pending', text: 'Your RADA verification is still being reviewed.', ageSeconds: null });
      }
    }

    // Disputes: questions waiting on this buyer or farmer, and decisions made
    try {
      const mine = user.customerId
        ? ['d.Customer_id = ?', user.customerId]
        : user.farmer
          ? ['EXISTS (SELECT 1 FROM Order_Item oi JOIN Product p ON p.Product_id = oi.Product_id WHERE oi.Order_id = d.Order_id AND p.Farmer_id = ?)', user.farmer.farmerId]
          : null;
      if (mine) {
        const [cases] = await db.query(
          `SELECT d.Dispute_id, d.Order_id, d.Status, d.Outcome,
                  TIMESTAMPDIFF(SECOND, COALESCE(d.Resolved_at, d.Created_at), NOW()) AS Age_s
           FROM Dispute d WHERE ${mine[0]} AND (d.Status <> 'Resolved' OR d.Resolved_at > NOW() - INTERVAL 14 DAY)
           ORDER BY d.Dispute_id DESC LIMIT 5`, [mine[1]]);
        for (const c of cases) {
          const order = orderNumber(c.Order_id);
          const link = `orders.html#order-${c.Order_id}`;
          if (c.Status === 'Resolved') {
            items.push({ key: `dispute-${c.Dispute_id}-resolved`, text: `Case ${disputeNumber(c.Dispute_id)} about order ${order} was resolved: ${c.Outcome}.`, link, ageSeconds: Number(c.Age_s) });
          } else if (c.Status === 'Awaiting response') {
            items.push({ key: `dispute-${c.Dispute_id}-ask`, text: `Our team may need more information about order ${order}. Check the case.`, link, ageSeconds: null });
          } else if (user.farmer) {
            items.push({ key: `dispute-${c.Dispute_id}-farm`, text: `A buyer reported a problem with order ${order}. You can reply on the case.`, link, ageSeconds: Number(c.Age_s) });
          }
        }
      }
      if (user.role === 'Admin') {
        const [[open]] = await db.query("SELECT COUNT(*) AS N FROM Dispute WHERE Status = 'Open'");
        if (open.N) items.push({ key: `admin-disputes-${open.N}`, text: `${open.N} dispute(s) need a decision.`, link: 'admin-pages/admin-disputes.html', ageSeconds: null });
      }
    } catch (err) {
      if (err.code !== 'ER_NO_SUCH_TABLE') throw err;   // before "npm run update-database"
    }

    // Unread chat messages
    if (user.customerId || user.farmer) {
      try {
        const side = user.customerId ? 'Buyer' : 'Farmer';
        const [chats] = await db.query(
          `SELECT c.Conversation_id, COUNT(*) AS N, f.Farm_name, bu.F_name, bu.L_name,
                  MIN(TIMESTAMPDIFF(SECOND, m.Created_at, NOW())) AS Age_s
           FROM Message m JOIN Conversation c ON c.Conversation_id = m.Conversation_id
           JOIN Farmer f ON f.Farmer_id = c.Farmer_id
           JOIN Customer cu ON cu.Customer_id = c.Customer_id JOIN \`User\` bu ON bu.User_id = cu.User_id
           WHERE m.Read_at IS NULL AND m.Sender_role <> ? AND ${side === 'Buyer' ? 'c.Customer_id' : 'c.Farmer_id'} = ?
           GROUP BY c.Conversation_id, f.Farm_name, bu.F_name, bu.L_name LIMIT 5`,
          [side, side === 'Buyer' ? user.customerId : user.farmer.farmerId]);
        for (const c of chats) {
          const from = side === 'Buyer' ? c.Farm_name : `${c.F_name} ${c.L_name}`;
          items.push({ key: `chat-${c.Conversation_id}-${c.N}`, text: `${c.N} new message${Number(c.N) === 1 ? '' : 's'} from ${from}.`,
            link: `messages.html?c=${c.Conversation_id}`, ageSeconds: Number(c.Age_s) });
        }
      } catch (err) {
        if (err.code !== 'ER_NO_SUCH_TABLE') throw err;   // before "npm run update-database"
      }
    }

    // Warnings from the Agri Connect team (last 30 days)
    try {
      const [warnings] = await db.query(
        `SELECT Action_id, Reason, TIMESTAMPDIFF(SECOND, Created_at, NOW()) AS Age_s FROM Account_Action
         WHERE User_id = ? AND Action = 'Warned' AND Created_at >= NOW() - INTERVAL 30 DAY ORDER BY Action_id DESC LIMIT 3`, [user.id]);
      for (const w of warnings) {
        items.push({ key: `warning-${w.Action_id}`, text: `Warning from the Agri Connect team: ${w.Reason} Please keep messages respectful, or your account may be suspended.`, ageSeconds: Number(w.Age_s) });
      }
    } catch (err) {
      if (err.code !== 'ER_NO_SUCH_TABLE') throw err;
    }

    if (user.role === 'Admin') {
      try {
        const [[resets]] = await db.query("SELECT COUNT(*) AS N FROM Password_Reset_Request WHERE Status = 'Pending'");
        if (resets.N) items.push({ key: `admin-resets-${resets.N}`, text: resets.N === 1 ? '1 password reset request is waiting.' : `${resets.N} password reset requests are waiting.`, link: 'admin-pages/admin.html#password-resets', ageSeconds: null });
        const [[payouts]] = await db.query("SELECT COUNT(*) AS N FROM Payout WHERE Status = 'Requested'");
        if (payouts.N) items.push({ key: `admin-payouts-${payouts.N}`, text: payouts.N === 1 ? '1 farmer payout request to pay.' : `${payouts.N} farmer payout requests to pay.`, link: 'admin-pages/admin-orders.html#payouts', ageSeconds: null });
        const [[reported]] = await db.query("SELECT COUNT(DISTINCT Message_id) AS N FROM Message_Report WHERE Status = 'Open'");
        if (reported.N) items.push({ key: `admin-community-${reported.N}`, text: reported.N === 1 ? '1 reported message to review.' : `${reported.N} reported messages to review.`, link: 'admin-pages/admin-community.html', ageSeconds: null });
      } catch (err) {
        if (err.code !== 'ER_NO_SUCH_TABLE') throw err;   // before "npm run update-database"
      }
      const [[counts]] = await db.query(
        `SELECT (SELECT COUNT(*) FROM Product WHERE Status = 'Pending') AS listings,
                (SELECT COUNT(*) FROM RADA_Record WHERE Verif_status = 'Pending') AS farmers`
      );
      if (counts.listings) items.push({ key: `admin-listings-${counts.listings}`, text: `${counts.listings} listing(s) waiting for review.`, link: 'admin-pages/admin-listings.html', ageSeconds: null });
      if (counts.farmers) items.push({ key: `admin-rada-${counts.farmers}`, text: `${counts.farmers} farmer(s) waiting for RADA verification.`, link: 'admin-pages/admin-farmer-verification.html', ageSeconds: null });
    }

    // Leave out the kinds of updates this person turned off in Settings
    const prefs = await userSettings(user.id);
    const kind = key => (/^(order-|farm-order-)/.test(key) ? 'notifyOrders'
      : key.startsWith('chat-') ? 'notifyMessages'
        : key.startsWith('dispute-') ? 'notifyCases'
          : /^(listing-|rada-)/.test(key) ? 'notifyListings' : null);
    const shown = items.filter(item => { const k = kind(item.key || ''); return !k || prefs[k]; });
    res.json({ signedIn: true, role: user.role, items: shown, mustChangePassword: await mustChangePassword(user.id) });
  } catch (err) {
    next(err);
  }
});


// =========================================
// ROUTES: ORDERS (checkout page)
// =========================================
const DELIVERY_FEE = 800;

// =========================================
// STRIPE CARD PAYMENTS (test mode only)
// The buyer pays on Stripe's own secure page (Stripe Checkout), so card details never reach this site.
// Keys come from .env: STRIPE_SECRET_KEY (sk_test_...) and STRIPE_PUBLISHABLE_KEY (pk_test_...).
// Optional: STRIPE_WEBHOOK_SECRET (whsec_...) if you run "stripe listen". Without it, payments are
// still confirmed: when the buyer comes back to payment-complete.html, and by a check every few minutes.
// =========================================
const Stripe = require('stripe');
const STRIPE_SECRET = (process.env.STRIPE_SECRET_KEY || '').trim();
const STRIPE_IS_TEST_KEY = /^(sk|rk)_test_/.test(STRIPE_SECRET);
let stripe = null;
if (STRIPE_SECRET && !STRIPE_IS_TEST_KEY) {
  console.warn('Warning: STRIPE_SECRET_KEY is not a test key (sk_test_...). This school project only uses Stripe test mode, so card payments are turned off.');
} else if (STRIPE_SECRET) {
  // Fixed API version, so the site keeps working the same way whichever Stripe library version is installed
  const options = { apiVersion: '2025-08-27.basil' };
  // Only for testing without internet: point the Stripe library at a fake Stripe server
  if (process.env.STRIPE_API_HOST) {
    const url = new URL(process.env.STRIPE_API_HOST);
    Object.assign(options, { host: url.hostname, port: url.port, protocol: url.protocol.replace(':', '') });
  }
  stripe = Stripe(STRIPE_SECRET, options);
} else {
  console.warn('Note: STRIPE_SECRET_KEY is not in .env, so card payments are turned off (cash pickup orders still work).');
}
// Shown to buyers when card payments are off. (The reason is in the server's console: no Stripe keys in .env.)
const CARD_PAYMENTS_OFF = 'Card payments aren\'t available right now. Please try again later, or choose farm pickup and pay in cash.';
const toCents = amount => Math.round(Number(amount) * 100);   // Stripe counts J$ in cents
const PAY_WINDOW_MINUTES = 31;                                // Stripe's payment page stays open this long (30 is the minimum)

function siteAddress(req) {
  return `${req.protocol}://${req.get('host')}`;
}

// Make the Stripe payment page for an order
async function createCheckoutPage(req, orderId, user, lines, deliveryFee) {
  const site = siteAddress(req);
  const lineItems = lines.map(l => ({
    quantity: l.quantity,
    price_data: { currency: 'jmd', unit_amount: toCents(l.price), product_data: { name: `${l.name} (per ${l.unit || 'item'})` } }
  }));
  if (deliveryFee > 0) {
    lineItems.push({ quantity: 1, price_data: { currency: 'jmd', unit_amount: toCents(deliveryFee), product_data: { name: 'Home delivery' } } });
  }
  return stripe.checkout.sessions.create({
    mode: 'payment',   // payment methods come from the Stripe dashboard (cards are on by default)
    line_items: lineItems,
    customer_email: user.email,
    client_reference_id: String(orderId),
    metadata: { orderId: String(orderId), orderNumber: orderNumber(orderId) },
    payment_intent_data: {
      description: `Agri Connect order ${orderNumber(orderId)}`,
      metadata: { orderId: String(orderId), orderNumber: orderNumber(orderId) }
    },
    success_url: `${site}/payment-complete.html?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${site}/cart.html?payment=cancelled&order=${orderId}`,
    expires_at: Math.floor(Date.now() / 1000) + PAY_WINDOW_MINUTES * 60
  });
}

// The payment went through: the order goes to the farmer as a normal "Pending" order
async function markOrderPaid(orderId, checkout) {
  const [rows] = await db.query('SELECT Amount, Stripe_session_id FROM Payment WHERE Order_id = ?', [orderId]);
  if (!rows.length || rows[0].Stripe_session_id !== checkout.id) return false;   // not this site's order
  if (checkout.payment_status !== 'paid' || checkout.currency !== 'jmd' || checkout.amount_total !== toCents(rows[0].Amount)) {
    console.warn(`Stripe session ${checkout.id} doesn't match order ${orderId}; not marking it paid.`);
    return false;
  }
  const intent = typeof checkout.payment_intent === 'string' ? checkout.payment_intent : (checkout.payment_intent || {}).id;
  await db.query(
    "UPDATE Payment SET Payment_status = 'Completed', Stripe_trans_id = ?, Paid_at = NOW() WHERE Order_id = ? AND Payment_status = 'Pending'",
    [intent || null, orderId]);
  await db.query("UPDATE `Order` SET Status = 'Pending', Order_date = NOW() WHERE Order_id = ? AND Status = 'Awaiting payment'", [orderId]);
  return true;
}

// The buyer didn't pay (cancelled, or the page expired): remove the order and put the stock back.
// Their cart is only emptied after paying, so the items are still in it.
async function dropUnpaidOrder(orderId) {
  let conn;
  try {
    conn = await db.getConnection();
    await conn.beginTransaction();
    const [rows] = await conn.query('SELECT Status FROM `Order` WHERE Order_id = ? FOR UPDATE', [orderId]);
    if (!rows.length || rows[0].Status !== 'Awaiting payment') {
      await conn.rollback();
      return false;
    }
    await conn.query(
      `UPDATE Product p JOIN Order_Item oi ON oi.Product_id = p.Product_id
       SET p.Quantity = p.Quantity + oi.Quantity WHERE oi.Order_id = ?`, [orderId]);
    await conn.query('DELETE FROM `Order` WHERE Order_id = ?', [orderId]);   // items and payment go with it
    await conn.commit();
    return true;
  } catch (err) {
    if (conn) await conn.rollback().catch(() => {});
    throw err;
  } finally {
    if (conn) conn.release();
  }
}

// Ask Stripe what happened to an order that's waiting for payment
// Returns 'paid', 'open' (still on the payment page), 'dropped' or 'gone'
async function checkOrderPayment(orderId) {
  const [rows] = await db.query(
    `SELECT o.Status, p.Stripe_session_id FROM \`Order\` o LEFT JOIN Payment p ON p.Order_id = o.Order_id WHERE o.Order_id = ?`, [orderId]);
  if (!rows.length) return 'gone';
  if (rows[0].Status !== 'Awaiting payment') return 'paid';
  if (!stripe || !rows[0].Stripe_session_id) return 'open';
  const checkout = await stripe.checkout.sessions.retrieve(rows[0].Stripe_session_id);
  if (checkout.payment_status === 'paid' && await markOrderPaid(orderId, checkout)) return 'paid';
  if (checkout.status === 'expired') {
    await dropUnpaidOrder(orderId);
    return 'dropped';
  }
  return 'open';
}

// Every 5 minutes: catch payments where the buyer closed the tab before coming back,
// and clear out payment pages that expired
async function checkWaitingPayments() {
  try {
    const [rows] = await db.query(
      "SELECT Order_id, TIMESTAMPDIFF(MINUTE, Order_date, NOW()) AS Age_m FROM `Order` WHERE Status = 'Awaiting payment'");
    for (const r of rows) {
      if (stripe) await checkOrderPayment(r.Order_id).catch(err => console.warn(`Stripe check for order ${r.Order_id} failed: ${err.message}`));
      else if (r.Age_m > 60) await dropUnpaidOrder(r.Order_id);   // keys removed: don't keep stock locked
    }
  } catch (err) {
    if (err.code !== 'ER_BAD_FIELD_ERROR' && err.code !== 'ER_TRUNCATED_WRONG_VALUE_FOR_FIELD') {
      console.warn('Checking waiting payments failed:', err.message);
    }
  }
}
setInterval(checkWaitingPayments, 5 * 60 * 1000).unref();
setTimeout(checkWaitingPayments, 10 * 1000).unref();

// Send money back to the buyer's card. Cash orders are refunded by hand, so only the record changes.
// Returns the payment row after the refund.
async function refundPayment(orderId, amount, reason) {
  const [rows] = await db.query('SELECT Amount, Payment_method, Stripe_trans_id, Refunded_amount FROM Payment WHERE Order_id = ?', [orderId]);
  if (!rows.length) return null;
  const pay = rows[0];
  const left = Math.round((Number(pay.Amount) - Number(pay.Refunded_amount || 0)) * 100) / 100;
  const refund = Math.min(Math.round(Number(amount) * 100) / 100, left);
  if (!(refund > 0)) return pay;
  if (pay.Payment_method === 'Card' && pay.Stripe_trans_id) {
    if (!stripe) {
      const err = new Error('Card refunds aren\'t available right now. Please try again later.');
      err.status = 503;
      throw err;
    }
    await stripe.refunds.create({
      payment_intent: pay.Stripe_trans_id,
      amount: toCents(refund),
      reason: 'requested_by_customer',
      metadata: { orderId: String(orderId), orderNumber: orderNumber(orderId), note: (reason || '').slice(0, 400) }
    });
  }
  const refunded = Math.round((Number(pay.Refunded_amount || 0) + refund) * 100) / 100;
  await db.query('UPDATE Payment SET Refunded_amount = ?, Payment_status = ? WHERE Order_id = ?',
    [refunded, refunded >= Number(pay.Amount) ? 'Refunded' : 'Partly refunded', orderId]);
  return { ...pay, Refunded_amount: refunded };
}

// A clear message when Stripe refuses something. This is test mode, so Stripe's own
// explanation is shown too: it says exactly what to fix.
function stripeProblem(err, what) {
  if (err.type === 'StripeAuthenticationError') return 'The Stripe key in .env was not accepted. Check STRIPE_SECRET_KEY (it starts with sk_test_), then restart the server.';
  if (err.type === 'StripeConnectionError') return `${what} The server couldn't reach Stripe. Check the internet connection (some antivirus or school networks block it), then try again.`;
  if (err.type === 'StripePermissionError') return `${what} This Stripe key isn't allowed to do that. Use the secret key (sk_test_...), not a restricted key.`;
  return `${what} Stripe said: ${err.message}`;
}

// How a payment is described to buyers, farmers and admins
function paymentLabel(status, method, refunded, orderStatus) {
  const card = method === 'Card' || method === 'Debit card' || method === 'Credit card';
  if (orderStatus === 'Awaiting payment') return 'Waiting for card payment';
  if (status === 'Refunded') return card ? 'Refunded to card' : 'Refunded';
  if (status === 'Partly refunded') return `Paid by card · J$${Number(refunded || 0).toLocaleString('en-JM')} refunded`;
  if (status === 'Failed') return 'Payment failed';
  if (card) return status === 'Completed' ? 'Paid by card' : 'Card (not paid)';
  if (method === 'Cash') return status === 'Completed' ? 'Paid in cash' : 'Cash on pickup';
  return '';
}

// Optional webhook: Stripe tells us straight away when a payment finishes or a page expires
async function handleStripeWebhook(req, res) {
  const secret = (process.env.STRIPE_WEBHOOK_SECRET || '').trim();
  if (!stripe || !secret) return res.status(404).json({ error: 'Webhook not set up.' });
  let event;
  try {
    event = stripe.webhooks.constructEvent(req.body, req.headers['stripe-signature'], secret);
  } catch (err) {
    return res.status(400).send(`Webhook error: ${err.message}`);
  }
  try {
    const checkout = event.data.object;
    const orderId = Number(checkout.metadata && checkout.metadata.orderId);
    if (orderId && (event.type === 'checkout.session.completed' || event.type === 'checkout.session.async_payment_succeeded')) {
      await markOrderPaid(orderId, checkout);
    } else if (orderId && event.type === 'checkout.session.expired') {
      const [rows] = await db.query('SELECT Stripe_session_id FROM Payment WHERE Order_id = ?', [orderId]);
      if (rows.length && rows[0].Stripe_session_id === checkout.id) await dropUnpaidOrder(orderId);
    }
    res.json({ received: true });
  } catch (err) {
    console.error('Stripe webhook failed:', err.message);
    res.status(500).json({ error: 'Could not process the event.' });
  }
}

app.post('/api/orders', async (req, res, next) => {
  const body = req.body || {};
  const clean = (value, max) => (value || '').toString().trim().slice(0, max);

  let conn;
  try {
    if (!req.session.userId) {
      return res.status(401).json({ error: 'Please sign in to place your order.' });
    }
    const user = await loadUser(req.session.userId);
    if (!user) return res.status(401).json({ error: 'Please sign in again.' });
    if (!user.customerId) {
      return res.status(403).json({ error: 'Only buyer accounts can place orders. Sign in with a buyer account.' });
    }
    const settings = await getSettings();
    if (settings.maintenanceMode) {
      return res.status(503).json({ error: `New orders are paused for maintenance. Please try again later, or email ${settings.supportEmail}.` });
    }

    // Combine repeated products and check quantities
    const wanted = new Map();
    for (const item of Array.isArray(body.items) ? body.items : []) {
      const id = Number(item.productId);
      const qty = Number(item.quantity);
      if (!Number.isInteger(id) || id <= 0 || !Number.isInteger(qty) || qty <= 0) {
        return res.status(400).json({ error: 'Your basket has an item with an invalid quantity.' });
      }
      wanted.set(id, (wanted.get(id) || 0) + qty);
    }
    if (wanted.size === 0) return res.status(400).json({ error: 'Your basket is empty.' });

    const method = body.deliveryMethod === 'Pickup' ? 'Pickup' : 'Delivery';
    // Home delivery is paid by card (on Stripe's page); farm pickup can be card or cash
    const PAYMENT_METHODS = method === 'Delivery' ? ['Card'] : ['Card', 'Cash'];
    const paymentMethod = clean(body.paymentMethod, 30);
    const recipient = clean(body.recipientName, 100);
    const phone = clean(body.phone, 20);
    const address = clean(body.address, 255);
    const parish = clean(body.parish, 50);

    const fields = [];
    if (!recipient) fields.push('recipient-name');
    if (!/^[0-9+()\-\s]{7,20}$/.test(phone)) fields.push('recipient-phone');
    if (method === 'Delivery' && !address) fields.push('delivery-address');
    if (method === 'Delivery' && !PARISHES.includes(parish)) fields.push('delivery-parish');
    if (fields.length > 0) {
      return res.status(400).json({ error: 'Please complete your delivery details.', fields });
    }
    if (!PAYMENT_METHODS.includes(paymentMethod)) {
      return res.status(400).json({ error: method === 'Delivery'
        ? 'Home delivery is paid by card. Please choose card.'
        : 'Choose card or cash for farm pickup.' });
    }
    const payByCard = paymentMethod === 'Card';
    if (payByCard && !stripe) return res.status(503).json({ error: CARD_PAYMENTS_OFF });

    conn = await db.getConnection();
    await conn.beginTransaction();

    // Lock the products while we check stock, so two buyers can't buy the same last item
    const ids = [...wanted.keys()];
    const [products] = await conn.query(
      `SELECT p.Product_id, p.Name, p.Price, p.Quantity, p.Unit, p.Status, p.Delivery, p.Farm_pickup,
              ${ACTIVE_ACCOUNT_SQL} AS Seller_ok
       FROM Product p JOIN Farmer f ON f.Farmer_id = p.Farmer_id JOIN \`User\` u ON u.User_id = f.User_id
       WHERE p.Product_id IN (?) FOR UPDATE`,
      [ids]
    );
    const byId = new Map(products.map(p => [p.Product_id, p]));

    const problems = [];
    let subtotal = 0;
    for (const [id, qty] of wanted) {
      const product = byId.get(id);
      if (!product || product.Status !== 'Approved' || !Number(product.Seller_ok)) {
        problems.push('One item in your basket is no longer available.');
      } else if (method === 'Delivery' && !product.Delivery) {
        problems.push(`${product.Name} can't be delivered. Choose farm pickup or remove it.`);
      } else if (method === 'Pickup' && !product.Farm_pickup) {
        problems.push(`${product.Name} isn't available for farm pickup.`);
      } else if (qty > product.Quantity) {
        problems.push(`Only ${product.Quantity} ${product.Unit} of ${product.Name} left.`);
      } else {
        subtotal += qty * Number(product.Price);
      }
    }
    if (problems.length > 0) {
      await conn.rollback();
      return res.status(409).json({ error: problems.join(' ') });
    }

    const deliveryFee = method === 'Delivery' ? DELIVERY_FEE : 0;
    const total = subtotal + deliveryFee;

    const [orderResult] = await conn.query(
      `INSERT INTO \`Order\`
         (Customer_id, Status, Delivery_method, Recipient_name, Recipient_phone,
          Delivery_address, Delivery_parish, Delivery_fee)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [user.customerId, payByCard ? 'Awaiting payment' : 'Pending', method, recipient, phone,
       method === 'Delivery' ? address : null, method === 'Delivery' ? parish : null, deliveryFee]
    );
    const orderId = orderResult.insertId;

    for (const [id, qty] of wanted) {
      const product = byId.get(id);
      await conn.query(
        'INSERT INTO Order_Item (Order_id, Product_id, Quantity, Order_price) VALUES (?, ?, ?, ?)',
        [orderId, id, qty, product.Price]
      );
      await conn.query('UPDATE Product SET Quantity = Quantity - ? WHERE Product_id = ?', [qty, id]);
    }

    // Card: Pending until Stripe confirms the payment. Cash: Pending until the order is collected.
    // Card details are never sent to this server or stored.
    await conn.query(
      "INSERT INTO Payment (Order_id, Amount, Payment_status, Payment_method) VALUES (?, ?, 'Pending', ?)",
      [orderId, total, paymentMethod]
    );

    await conn.commit();
    conn.release();
    conn = null;

    if (!payByCard) {
      return res.status(201).json({ orderId, number: orderNumber(orderId), total, status: 'Pending' });
    }

    // Card: make the Stripe payment page and send the buyer there
    try {
      const lines = [...wanted].map(([id, qty]) => ({ name: byId.get(id).Name, unit: byId.get(id).Unit, price: Number(byId.get(id).Price), quantity: qty }));
      const checkout = await createCheckoutPage(req, orderId, user, lines, deliveryFee);
      await db.query('UPDATE Payment SET Stripe_session_id = ? WHERE Order_id = ?', [checkout.id, orderId]);
      res.status(201).json({ orderId, number: orderNumber(orderId), total, status: 'Awaiting payment', checkoutUrl: checkout.url });
    } catch (err) {
      console.error('Stripe payment page failed:', err.type || '', err.code || '', err.message);
      await dropUnpaidOrder(orderId).catch(() => {});
      res.status(502).json({ error: stripeProblem(err, 'Could not open the card payment page.') });
    }
  } catch (err) {
    if (conn) await conn.rollback().catch(() => {});
    next(err);
  } finally {
    if (conn) conn.release();
  }
});


// =========================================
// ROUTES: FARMER HUB (overview.html)
// =========================================
const LOW_STOCK = 10;            // a listing with this many units or fewer is "running low"
const FARM_TIME_ZONE = 'America/Jamaica';
const DAY_MS = 24 * 60 * 60 * 1000;

// "2026-11-18" for the day an instant falls on in Jamaica
function jamaicaDay(date) {
  return date.toLocaleDateString('en-CA', { timeZone: FARM_TIME_ZONE });
}
function jamaicaLabel(date, options) {
  return date.toLocaleDateString('en-GB', { ...options, timeZone: FARM_TIME_ZONE });
}
const orderNumber = id => `AC-${1000 + id}`;

// Everything the overview page shows, for the signed-in farmer
app.get('/api/farmer/overview', requireFarmer, async (req, res, next) => {
  try {
    const farmerId = req.user.farmer.farmerId;
    const now = Date.now();

    // Ages are worked out by the database ("seconds ago"), so the database's
    // own time zone doesn't matter. Days are then counted in Jamaica time.
    const [sales] = await db.query(
      `SELECT o.Order_id, TIMESTAMPDIFF(SECOND, o.Order_date, NOW()) AS Age_s,
              oi.Quantity * oi.Order_price AS Line_total
       FROM Order_Item oi
       JOIN Product p ON p.Product_id = oi.Product_id
       JOIN \`Order\` o ON o.Order_id = oi.Order_id
       WHERE p.Farmer_id = ? AND o.Status NOT IN ('Cancelled', 'Awaiting payment')
         AND o.Order_date >= NOW() - INTERVAL 70 DAY`,
      [farmerId]
    );
    const when = row => new Date(now - Number(row.Age_s) * 1000);

    // Sales this month vs last month
    const today = new Date(now);
    const thisMonth = jamaicaDay(today).slice(0, 7);                 // "2026-11"
    const [y, m] = thisMonth.split('-').map(Number);
    const lastMonth = m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
    let monthSales = 0;
    let lastMonthSales = 0;

    // Sales for each of the last 7 days, and the 7 days before that
    const week = [];
    for (let i = 6; i >= 0; i--) {
      const day = new Date(now - i * DAY_MS);
      week.push({ key: jamaicaDay(day), letter: jamaicaLabel(day, { weekday: 'narrow' }), total: 0 });
    }
    const weekByDay = new Map(week.map(d => [d.key, d]));
    const prevWeekStart = jamaicaDay(new Date(now - 13 * DAY_MS));
    let prevWeekSales = 0;

    for (const row of sales) {
      const day = jamaicaDay(when(row));
      const amount = Number(row.Line_total);
      if (day.startsWith(thisMonth)) monthSales += amount;
      if (day.startsWith(lastMonth)) lastMonthSales += amount;
      if (weekByDay.has(day)) weekByDay.get(day).total += amount;
      else if (day >= prevWeekStart && day < week[0].key) prevWeekSales += amount;
    }
    const weekSales = week.reduce((sum, d) => sum + d.total, 0);

    // Listings
    const [listings] = await db.query(
      `SELECT Product_id, Name, Category, Quantity, Price, Unit, Image, Status
       FROM Product WHERE Farmer_id = ? AND Status <> 'Removed' ORDER BY Product_id DESC`,
      [farmerId]
    );
    const listingState = p => {
      if (p.Status === 'Paused') return 'Paused';
      if (p.Status === 'Pending') return 'Pending review';
      if (p.Status === 'Rejected') return 'Not approved';
      if (p.Quantity <= 0) return 'Sold out';
      if (p.Quantity <= LOW_STOCK) return 'Low stock';
      return 'Active';
    };
    const live = listings.filter(p => p.Status === 'Approved' && p.Quantity > 0);

    // Orders that include this farmer's products (only this farmer's items are shown and counted)
    const [orderRows] = await db.query(
      `SELECT o.Order_id, o.Status, o.Delivery_method, o.Delivery_parish,
              TIMESTAMPDIFF(SECOND, o.Order_date, NOW()) AS Age_s,
              u.F_name, u.L_name, p.Name, p.Unit, oi.Quantity, oi.Order_price
       FROM \`Order\` o
       JOIN Customer c ON c.Customer_id = o.Customer_id
       JOIN \`User\` u ON u.User_id = c.User_id
       JOIN Order_Item oi ON oi.Order_id = o.Order_id
       JOIN Product p ON p.Product_id = oi.Product_id
       WHERE p.Farmer_id = ? AND o.Status <> 'Awaiting payment'
       ORDER BY o.Order_date DESC, o.Order_id DESC, oi.Order_item_id`,
      [farmerId]
    );
    const orders = new Map();
    for (const row of orderRows) {
      if (!orders.has(row.Order_id)) {
        orders.set(row.Order_id, {
          id: row.Order_id,
          number: orderNumber(row.Order_id),
          buyer: `${row.F_name} ${row.L_name}`,
          status: row.Status,
          pickup: row.Delivery_method === 'Pickup',
          date: jamaicaLabel(when(row), { day: 'numeric', month: 'short' }),
          place: row.Delivery_method === 'Pickup' ? 'Farm pickup' : (row.Delivery_parish || 'Delivery'),
          items: [],
          total: 0
        });
      }
      const order = orders.get(row.Order_id);
      order.items.push(`${row.Name} ${row.Quantity} ${row.Unit || ''}`.trim());
      order.total += row.Quantity * Number(row.Order_price);
    }
    const allOrders = [...orders.values()];
    const open = allOrders.filter(o => ['Pending', 'Confirmed', 'Shipped'].includes(o.status));
    const buyers = new Set(orderRows.filter(r => r.Status !== 'Cancelled').map(r => `${r.F_name} ${r.L_name}`));

    // Farm rating: average of the reviews on this farmer's products
    const [[rating]] = await db.query(
      `SELECT COUNT(*) AS Reviews, AVG(r.Rating) AS Average
       FROM Review r JOIN Product p ON p.Product_id = r.Product_id WHERE p.Farmer_id = ?`,
      [farmerId]
    );

    res.json({
      farmer: {
        firstName: req.user.firstName,
        lastName: req.user.lastName,
        farmName: req.user.farmer.farmName,
        parish: req.user.farmer.farmParish || req.user.parish,
        verified: req.user.farmer.verified,
        verifStatus: req.user.farmer.verifStatus
      },
      today: jamaicaLabel(today, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }),
      hour: Number(today.toLocaleString('en-GB', { hour: 'numeric', hour12: false, timeZone: FARM_TIME_ZONE })),
      stats: {
        monthSales,
        lastMonthSales,
        lastMonthName: jamaicaLabel(new Date(Date.UTC(y, m - 2, 15)), { month: 'long' }),
        activeListings: live.length,
        lowStock: live.filter(p => p.Quantity <= LOW_STOCK).length,
        pendingReview: listings.filter(p => p.Status === 'Pending').length,
        ordersToFulfil: open.length,
        needConfirmation: open.filter(o => o.status === 'Pending').length,
        buyers: buyers.size,
        reviews: Number(rating.Reviews),
        rating: rating.Reviews ? Math.round(Number(rating.Average) * 10) / 10 : null
      },
      recentOrders: allOrders.slice(0, 5),
      listings: listings.slice(0, 4).map(p => ({
        id: p.Product_id,
        name: p.Name,
        price: Number(p.Price),
        unit: p.Unit || (p.Category === 'Livestock' ? 'head' : 'lb'),
        quantity: p.Quantity,
        image: p.Image || 'img/png_ver/logo2.png',
        state: listingState(p),
        approved: p.Status === 'Approved'
      })),
      totalListings: listings.length,
      week: {
        days: week.map(d => ({ letter: d.letter, total: d.total })),
        total: weekSales,
        previousTotal: prevWeekSales,
        from: jamaicaLabel(new Date(now - 6 * DAY_MS), { day: 'numeric', month: 'short' }),
        to: jamaicaLabel(today, { day: 'numeric', month: 'short' })
      }
    });
  } catch (err) {
    next(err);
  }
});

// Farmer confirms a new order (Pending -> Confirmed)
app.post('/api/farmer/orders/:id/confirm', requireFarmer, async (req, res, next) => {
  try {
    const orderId = Number(req.params.id);
    if (!Number.isInteger(orderId) || orderId <= 0) return res.status(404).json({ error: 'Order not found.' });

    // Only an order that contains this farmer's products
    const [result] = await db.query(
      `UPDATE \`Order\` SET Status = 'Confirmed'
       WHERE Order_id = ? AND Status = 'Pending'
         AND EXISTS (SELECT 1 FROM Order_Item oi JOIN Product p ON p.Product_id = oi.Product_id
                     WHERE oi.Order_id = \`Order\`.Order_id AND p.Farmer_id = ?)`,
      [orderId, req.user.farmer.farmerId]
    );
    if (result.affectedRows === 0) {
      return res.status(409).json({ error: 'This order was already confirmed or is not one of yours.' });
    }
    res.json({ orderId, status: 'Confirmed' });
  } catch (err) {
    next(err);
  }
});


// Farmer moves an order on after confirming it:
//   Home delivery: Confirmed -> Shipped ("Out for delivery") -> Delivered
//   Farm pickup:   Confirmed ("Ready for pickup") -> Delivered ("Collected")
// An order with more than one farm can only be finished by the buyer ("I received my order") or an admin,
// so one farm can't close another farm's part of the order.
const FARMER_NEXT_STEP = {
  Delivery: { Confirmed: 'Shipped', Shipped: 'Delivered' },
  Pickup: { Confirmed: 'Delivered', Shipped: 'Delivered' }
};
app.post('/api/farmer/orders/:id/status', requireFarmer, async (req, res, next) => {
  try {
    const orderId = Number(req.params.id);
    const wanted = req.body.status;
    const [rows] = await db.query(
      `SELECT o.Status, o.Delivery_method,
              SUM(p.Farmer_id = ?) AS Mine, COUNT(DISTINCT p.Farmer_id) AS Farms
       FROM \`Order\` o JOIN Order_Item oi ON oi.Order_id = o.Order_id JOIN Product p ON p.Product_id = oi.Product_id
       WHERE o.Order_id = ? GROUP BY o.Order_id, o.Status, o.Delivery_method`, [req.user.farmer.farmerId, orderId]);
    if (!rows.length || !Number(rows[0].Mine)) return res.status(404).json({ error: 'Order not found.' });
    const o = rows[0];
    const next = (FARMER_NEXT_STEP[o.Delivery_method === 'Pickup' ? 'Pickup' : 'Delivery'] || {})[o.Status];
    if (!next || next !== wanted) {
      return res.status(409).json({ error: o.Status === 'Pending' ? 'Confirm the order first.' : 'This order has already moved on. Refresh the page.' });
    }
    if (next === 'Delivered' && Number(o.Farms) > 1) {
      return res.status(409).json({ error: 'This order includes another farm\'s produce, so the buyer marks it as received once everything has arrived.' });
    }
    await setOrderStatus(orderId, o.Status, next);
    res.json({ orderId, status: next });
  } catch (err) {
    next(err);
  }
});

// The buyer says the order arrived (or was collected)
app.post('/api/orders/:id/received', async (req, res, next) => {
  try {
    if (!req.session.userId) return res.status(401).json({ error: 'Please sign in.' });
    const user = await loadUser(req.session.userId);
    if (!user || !user.customerId) return res.status(403).json({ error: 'Only the buyer can do this.' });
    const orderId = Number(req.params.id);
    const [[o]] = await db.query('SELECT Status, Delivery_method FROM `Order` WHERE Order_id = ? AND Customer_id = ?', [orderId, user.customerId]);
    if (!o) return res.status(404).json({ error: 'Order not found.' });
    const ready = o.Status === 'Shipped' || (o.Status === 'Confirmed' && o.Delivery_method === 'Pickup');
    if (!ready) return res.status(409).json({ error: o.Status === 'Delivered' ? 'This order is already marked as received.' : 'The farmer hasn\'t sent this order yet.' });
    await setOrderStatus(orderId, o.Status, 'Delivered');
    res.json({ orderId, status: 'Delivered' });
  } catch (err) {
    next(err);
  }
});

// Change an order's status (only if it's still at "from"). A cash order counts as paid once it's handed over.
async function setOrderStatus(orderId, from, to) {
  const [result] = await db.query('UPDATE `Order` SET Status = ? WHERE Order_id = ? AND Status = ?', [to, orderId, from]);
  if (result.affectedRows && to === 'Delivered') {
    await db.query("UPDATE Payment SET Payment_status = 'Completed', Paid_at = COALESCE(Paid_at, NOW()) WHERE Order_id = ? AND Payment_method = 'Cash' AND Payment_status = 'Pending'", [orderId]);
  }
  return result.affectedRows > 0;
}


// =========================================
// ROUTES: ADMIN (admin-pages/*.html)
// Every route here checks that an Admin with access to that area is signed in (adminOnly).
// =========================================

// Ages come from the database ("seconds ago"), then are shown in Jamaica time,
// the same way as the farmer hub, so the database's own time zone doesn't matter.
const ageToDate = seconds => new Date(Date.now() - Number(seconds) * 1000);
const adminDate = seconds => (seconds == null ? '' : jamaicaLabel(ageToDate(seconds), SHORT_DATE));

// Dashboard numbers and the short "action needed" lists
app.get('/api/admin/overview', adminOnly('overview'), async (req, res, next) => {
  try {
    const [[farmers]] = await db.query(
      `SELECT SUM(Verif_status = 'Pending') AS Pending, SUM(Verif_status = 'Verified') AS Verified,
              SUM(Verif_status = 'Rejected') AS Rejected FROM RADA_Record`);
    const [[listings]] = await db.query(
      `SELECT SUM(Status = 'Pending') AS Pending, SUM(Status = 'Approved') AS Approved,
              SUM(Status = 'Approved' AND Category = 'Livestock') AS Livestock,
              SUM(Status = 'Rejected') AS Rejected FROM Product`);
    const [[orders]] = await db.query(
      `SELECT COUNT(*) AS Month_count, COALESCE(SUM(p.Amount), 0) AS Month_value
       FROM \`Order\` o LEFT JOIN Payment p ON p.Order_id = o.Order_id
       WHERE o.Status NOT IN ('Cancelled', 'Awaiting payment') AND TIMESTAMPDIFF(SECOND, o.Order_date, NOW()) BETWEEN ? AND ?`, thisMonthAges());
    const [[waiting]] = await db.query("SELECT COUNT(*) AS N FROM `Order` WHERE Status = 'Pending'");
    let disputes = { open: 0, overdue: 0, list: [] };
    try {
      const [rows] = await db.query(
        `SELECT d.Dispute_id, d.Order_id, d.Reason, d.Status, u.F_name, u.L_name,
                TIMESTAMPDIFF(SECOND, d.Created_at, NOW()) AS Age_s
         FROM Dispute d JOIN Customer c ON c.Customer_id = d.Customer_id JOIN \`User\` u ON u.User_id = c.User_id
         WHERE d.Status <> 'Resolved' ORDER BY d.Created_at`);
      disputes = {
        open: rows.length,
        overdue: rows.filter(r => Number(r.Age_s) >= DISPUTE_DAYS * 86400).length,
        list: rows.slice(0, 3).map(r => ({
          id: r.Dispute_id, number: disputeNumber(r.Dispute_id), orderNumber: orderNumber(r.Order_id),
          reason: r.Reason, status: r.Status, buyer: `${r.F_name} ${r.L_name}`, opened: adminDate(r.Age_s),
          overdue: Number(r.Age_s) >= DISPUTE_DAYS * 86400
        }))
      };
    } catch (err) {
      if (err.code !== 'ER_NO_SUCH_TABLE') throw err;
    }

    res.json({
      stats: {
        farmersPending: Number(farmers.Pending || 0),
        farmersVerified: Number(farmers.Verified || 0),
        listingsPending: Number(listings.Pending || 0),
        listingsActive: Number(listings.Approved || 0),
        listingsLivestock: Number(listings.Livestock || 0),
        ordersThisMonth: Number(orders.Month_count || 0),
        orderValueThisMonth: Number(orders.Month_value || 0),
        ordersWaiting: Number(waiting.N || 0),
        disputesOpen: disputes.open,
        disputesOverdue: disputes.overdue,
        month: jamaicaLabel(new Date(), { month: 'long', year: 'numeric' })
      },
      farmers: (await adminFarmers('Pending')).slice(0, 5),
      listings: (await adminListings('Pending')).slice(0, 5),
      orders: (await adminOrders('all')).slice(0, 5),
      disputes: disputes.list,
      access: req.user.admin
    });
  } catch (err) {
    next(err);
  }
});

// ---- Farmers ----
async function adminFarmers(status) {
  const [rows] = await db.query(
    `SELECT f.Farmer_id, f.Farm_name, f.Farm_parish, u.F_name, u.L_name, u.Email, u.Phone_num, u.Parish,
            r.RADA_reg_num, r.Verif_status, r.Verif_date,
            (SELECT COUNT(*) FROM Product p WHERE p.Farmer_id = f.Farmer_id) AS Listings
     FROM Farmer f
     JOIN \`User\` u ON u.User_id = f.User_id
     LEFT JOIN RADA_Record r ON r.Farmer_id = f.Farmer_id
     WHERE COALESCE(r.Verif_status, 'Pending') = ?
     ORDER BY f.Farmer_id DESC`,
    [status]
  );
  return rows.map(r => ({
    id: r.Farmer_id,
    name: `${r.F_name} ${r.L_name}`,
    farmName: r.Farm_name || `${r.F_name} ${r.L_name}`,
    parish: r.Farm_parish || r.Parish || '',
    email: r.Email,
    phone: r.Phone_num || '',
    radaNumber: r.RADA_reg_num || '',
    status: r.Verif_status || 'Pending',
    decided: r.Verif_date ? formatDate(r.Verif_date, SHORT_DATE) : '',
    listings: Number(r.Listings)
  }));
}

const FARMER_STATUSES = ['Pending', 'Verified', 'Rejected'];
app.get('/api/admin/farmers', adminOnly('farmers'), async (req, res, next) => {
  try {
    const status = FARMER_STATUSES.includes(req.query.status) ? req.query.status : 'Pending';
    const [[counts]] = await db.query(
      `SELECT SUM(Verif_status = 'Pending') AS Pending, SUM(Verif_status = 'Verified') AS Verified,
              SUM(Verif_status = 'Rejected') AS Rejected FROM RADA_Record`);
    res.json({
      counts: { Pending: Number(counts.Pending || 0), Verified: Number(counts.Verified || 0), Rejected: Number(counts.Rejected || 0) },
      farmers: await adminFarmers(status)
    });
  } catch (err) {
    next(err);
  }
});

// Approve (Verified), decline (Rejected) or move back to Pending
app.post('/api/admin/farmers/:id/status', adminOnly('farmers'), async (req, res, next) => {
  try {
    const farmerId = Number(req.params.id);
    const status = req.body.status;
    if (!Number.isInteger(farmerId) || farmerId <= 0) return res.status(404).json({ error: 'Farmer not found.' });
    if (!FARMER_STATUSES.includes(status)) return res.status(400).json({ error: 'Choose Verified, Rejected or Pending.' });

    const [result] = await db.query(
      'UPDATE RADA_Record SET Verif_status = ?, Verif_date = ? WHERE Farmer_id = ?',
      [status, status === 'Pending' ? null : jamaicaDay(new Date()), farmerId]
    );
    if (result.affectedRows === 0) {
      return res.status(404).json({ error: 'This farmer has no RADA record to review.' });
    }
    res.json({ farmerId, status });
  } catch (err) {
    next(err);
  }
});

// ---- Listings ----
async function adminListings(status) {
  const [rows] = await db.query(
    `${PRODUCT_SELECT} WHERE p.Status = ? ORDER BY p.Product_id DESC`,
    [status]
  );
  const [ages] = await db.query(
    'SELECT Product_id, TIMESTAMPDIFF(SECOND, Created_at, NOW()) AS Age_s FROM Product WHERE Status = ?', [status]);
  const ageById = new Map(ages.map(a => [a.Product_id, a.Age_s]));
  const [docs] = await db.query(
    `SELECT p.Product_id, c.Certificate_file, l.Vet_record_file FROM Product p
     LEFT JOIN Crop_Detail c ON c.Product_id = p.Product_id
     LEFT JOIN Livestock_Detail l ON l.Product_id = p.Product_id WHERE p.Status = ?`, [status]);
  const docById = new Map(docs.map(d => [d.Product_id, d.Certificate_file || d.Vet_record_file || null]));

  return rows.map(row => {
    const p = toDisplayProduct(row);
    return {
      id: p.id,
      title: p.title,
      farm: p.farmerFarm,
      farmer: `${row.F_name} ${row.L_name}`,
      farmerVerified: p.verified,
      category: p.category,
      categoryGroup: p.categoryGroup,
      price: p.price,
      unit: p.unit,
      stock: p.stock,
      parish: p.parish,
      image: p.image,
      description: p.description,
      detailLabels: p.detailLabels,
      details: p.details,
      delivery: p.delivery,
      farmPickup: p.farmPickup,
      pickupLocation: p.pickupLocation,
      status: row.Status,
      submitted: adminDate(ageById.get(p.id)),
      document: docById.get(p.id) ? `/api/admin/documents/${encodeURIComponent(docById.get(p.id))}` : null
    };
  });
}

const LISTING_STATUSES = ['Pending', 'Approved', 'Rejected'];
app.get('/api/admin/listings', adminOnly('listings'), async (req, res, next) => {
  try {
    const status = LISTING_STATUSES.includes(req.query.status) ? req.query.status : 'Pending';
    const [[counts]] = await db.query(
      `SELECT SUM(Status = 'Pending') AS Pending, SUM(Status = 'Approved') AS Approved,
              SUM(Status = 'Rejected') AS Rejected FROM Product`);
    res.json({
      counts: { Pending: Number(counts.Pending || 0), Approved: Number(counts.Approved || 0), Rejected: Number(counts.Rejected || 0) },
      listings: await adminListings(status)
    });
  } catch (err) {
    next(err);
  }
});

// Approve (goes live), reject / suspend (taken off the marketplace) or move back to Pending
app.post('/api/admin/listings/:id/status', adminOnly('listings'), async (req, res, next) => {
  try {
    const productId = Number(req.params.id);
    const status = req.body.status;
    if (!Number.isInteger(productId) || productId <= 0) return res.status(404).json({ error: 'Listing not found.' });
    if (!LISTING_STATUSES.includes(status)) return res.status(400).json({ error: 'Choose Approved, Rejected or Pending.' });

    const [rows] = await db.query(
      `SELECT r.Verif_status FROM Product p LEFT JOIN RADA_Record r ON r.Farmer_id = p.Farmer_id WHERE p.Product_id = ?`,
      [productId]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Listing not found.' });
    if (status === 'Approved' && rows[0].Verif_status === 'Rejected') {
      return res.status(409).json({ error: "This farmer's application was declined, so their listings can't be approved." });
    }
    if (status === 'Approved' && rows[0].Verif_status !== 'Verified' && (await getSettings()).requireFarmerVerification) {
      return res.status(409).json({ error: "This farmer isn't verified yet. Verify the farmer first, then approve the listing." });
    }

    await db.query('UPDATE Product SET Status = ? WHERE Product_id = ?', [status, productId]);
    res.json({ productId, status });
  } catch (err) {
    next(err);
  }
});

// Certificates and vet records uploaded with a listing (private: admins only)
app.get('/api/admin/documents/:name', adminOnly('listings'), (req, res) => {
  const name = path.basename(req.params.name);
  const file = path.join(DOCUMENT_DIR, name);
  if (!fs.existsSync(file)) return res.status(404).json({ error: 'Document not found.' });
  res.sendFile(file);
});

// ---- Orders ----
const ORDER_FILTERS = {
  all: "o.Status <> ''",
  waiting: "o.Status = 'Pending'",
  active: "o.Status IN ('Confirmed', 'Shipped')",
  delivered: "o.Status = 'Delivered'",
  cancelled: "o.Status = 'Cancelled'"
};
async function adminOrders(filter) {
  const where = ORDER_FILTERS[filter] || ORDER_FILTERS.all;
  const [rows] = await db.query(
    `SELECT o.Order_id, o.Status, o.Delivery_method, o.Recipient_name, o.Recipient_phone, o.Delivery_address,
            o.Delivery_parish, o.Delivery_fee, TIMESTAMPDIFF(SECOND, o.Order_date, NOW()) AS Age_s,
            u.F_name, u.L_name, u.Email, pay.Amount, pay.Payment_status, pay.Payment_method, pay.Refunded_amount, pay.Stripe_trans_id,
            oi.Quantity, oi.Order_price, pr.Name, pr.Unit, f.Farm_name
     FROM \`Order\` o
     JOIN Customer c ON c.Customer_id = o.Customer_id
     JOIN \`User\` u ON u.User_id = c.User_id
     LEFT JOIN Payment pay ON pay.Order_id = o.Order_id
     LEFT JOIN Order_Item oi ON oi.Order_id = o.Order_id
     LEFT JOIN Product pr ON pr.Product_id = oi.Product_id
     LEFT JOIN Farmer f ON f.Farmer_id = pr.Farmer_id
     WHERE ${where}
     ORDER BY o.Order_id DESC, oi.Order_item_id`
  );
  const orders = new Map();
  for (const r of rows) {
    if (!orders.has(r.Order_id)) {
      orders.set(r.Order_id, {
        id: r.Order_id,
        number: orderNumber(r.Order_id),
        date: adminDate(r.Age_s),
        isoDate: jamaicaDay(ageToDate(r.Age_s)),
        status: r.Status,
        buyer: `${r.F_name} ${r.L_name}`,
        buyerEmail: r.Email,
        parish: r.Delivery_parish || '',
        recipient: r.Recipient_name || '',
        phone: r.Recipient_phone || '',
        method: r.Delivery_method || 'Delivery',
        address: [r.Delivery_address, r.Delivery_parish].filter(Boolean).join(', '),
        deliveryFee: Number(r.Delivery_fee || 0),
        total: Number(r.Amount || 0),
        paymentStatus: r.Payment_status || 'Pending',
        paymentMethod: r.Payment_method || '',
        payment: paymentLabel(r.Payment_status, r.Payment_method, r.Refunded_amount, r.Status),
        stripeId: r.Stripe_trans_id || '',
        farms: [],
        items: []
      });
    }
    const order = orders.get(r.Order_id);
    if (r.Name) {
      order.items.push({ name: r.Name, quantity: r.Quantity, unit: r.Unit || '', price: Number(r.Order_price) });
      if (r.Farm_name && !order.farms.includes(r.Farm_name)) order.farms.push(r.Farm_name);
    }
  }
  const list = [...orders.values()];
  let disputes = new Map();
  try {
    disputes = await disputesForOrders(list.map(o => o.id));
  } catch (err) {
    if (err.code !== 'ER_NO_SUCH_TABLE') throw err;   // before "npm run update-database"
  }
  for (const o of list) {
    const d = disputes.get(o.id);
    o.dispute = d ? { id: d.id, number: d.number, status: d.status, reason: d.reason } : null;
  }
  return list;
}

app.get('/api/admin/orders', adminOnly('orders'), async (req, res, next) => {
  try {
    const [[counts]] = await db.query(
      `SELECT COUNT(*) AS Total, SUM(Status = 'Pending') AS Waiting, SUM(Status IN ('Confirmed','Shipped')) AS Active,
              SUM(Status = 'Delivered') AS Delivered, SUM(Status = 'Cancelled') AS Cancelled,
              COALESCE(SUM(IF(Status NOT IN ('Cancelled', 'Awaiting payment'), (SELECT Amount FROM Payment p WHERE p.Order_id = o.Order_id), 0)), 0) AS Value
       FROM \`Order\` o`);
    res.json({
      counts: {
        all: Number(counts.Total || 0), waiting: Number(counts.Waiting || 0), active: Number(counts.Active || 0),
        delivered: Number(counts.Delivered || 0), cancelled: Number(counts.Cancelled || 0), value: Number(counts.Value || 0)
      },
      orders: await adminOrders(req.query.filter)
    });
  } catch (err) {
    next(err);
  }
});

// =========================================
// ROUTES: CARD PAYMENT RESULT (payment-complete.html, cart.html, orders.html)
// =========================================
// The buyer's own order that is (or was) waiting for card payment
async function buyerOrder(req, orderId) {
  if (!req.session.userId) return { status: 401, error: 'Please sign in.' };
  const user = await loadUser(req.session.userId);
  if (!user || !user.customerId) return { status: 403, error: 'Only the buyer who placed the order can do this.' };
  const [rows] = await db.query(
    `SELECT o.Order_id, o.Status, p.Amount, p.Stripe_session_id FROM \`Order\` o LEFT JOIN Payment p ON p.Order_id = o.Order_id
     WHERE o.Order_id = ? AND o.Customer_id = ?`, [orderId, user.customerId]);
  if (!rows.length) return { status: 404, error: 'Order not found.' };
  return { order: rows[0], user };
}

// payment-complete.html: Stripe sends the buyer back here with the session id
app.get('/api/payments/confirm', async (req, res, next) => {
  try {
    if (!stripe) return res.status(503).json({ error: CARD_PAYMENTS_OFF });
    const sessionId = (req.query.session_id || '').toString();
    if (!/^cs_(test_)?[A-Za-z0-9_]+$/.test(sessionId)) return res.status(400).json({ error: 'That payment link is not valid.' });
    const checkout = await stripe.checkout.sessions.retrieve(sessionId);
    const orderId = Number(checkout.metadata && checkout.metadata.orderId);
    const found = await buyerOrder(req, orderId);
    if (found.error) return res.status(found.status).json({ error: found.error });
    if (found.order.Stripe_session_id !== checkout.id) return res.status(404).json({ error: 'Order not found.' });
    const state = await checkOrderPayment(orderId);
    res.json({
      state,   // paid | open | dropped | gone
      orderId,
      number: orderNumber(orderId),
      total: Number(found.order.Amount),
      email: checkout.customer_details ? checkout.customer_details.email : null
    });
  } catch (err) {
    next(err);
  }
});

// orders.html "Pay now": go back to the Stripe page for an order that isn't paid yet
app.post('/api/orders/:id/pay', async (req, res, next) => {
  try {
    if (!stripe) return res.status(503).json({ error: CARD_PAYMENTS_OFF });
    const found = await buyerOrder(req, Number(req.params.id));
    if (found.error) return res.status(found.status).json({ error: found.error });
    if (found.order.Status !== 'Awaiting payment') return res.status(409).json({ error: 'This order is already paid.' });
    const state = await checkOrderPayment(found.order.Order_id);
    if (state === 'paid') return res.json({ paid: true });
    if (state !== 'open') {
      return res.status(410).json({ error: 'The payment page for this order expired, so the order was removed and nothing was charged. Place the order again from your cart.' });
    }
    const checkout = await stripe.checkout.sessions.retrieve(found.order.Stripe_session_id);
    res.json({ checkoutUrl: checkout.url });
  } catch (err) {
    next(err);
  }
});

// The buyer clicked "back" on Stripe's page, or "Cancel" on orders.html: nothing is charged
app.post('/api/orders/:id/cancel-payment', async (req, res, next) => {
  try {
    const found = await buyerOrder(req, Number(req.params.id));
    if (found.error) return res.status(found.status).json({ error: found.error });
    if (found.order.Status !== 'Awaiting payment') return res.json({ cancelled: false, paid: true });
    if (stripe && found.order.Stripe_session_id) {
      const checkout = await stripe.checkout.sessions.retrieve(found.order.Stripe_session_id);
      if (checkout.payment_status === 'paid' && await markOrderPaid(found.order.Order_id, checkout)) {
        return res.json({ cancelled: false, paid: true });   // they paid just before cancelling
      }
      if (checkout.status === 'open') await stripe.checkout.sessions.expire(checkout.id).catch(() => {});
    }
    await dropUnpaidOrder(found.order.Order_id);
    res.json({ cancelled: true });
  } catch (err) {
    next(err);
  }
});

// Move an order along, or cancel it (cancelling puts the stock back)
const ORDER_STATUSES = ['Pending', 'Confirmed', 'Shipped', 'Delivered', 'Cancelled'];
app.post('/api/admin/orders/:id/status', adminOnly('orders'), async (req, res, next) => {
  const orderId = Number(req.params.id);
  const status = req.body.status;
  if (!Number.isInteger(orderId) || orderId <= 0) return res.status(404).json({ error: 'Order not found.' });
  if (!ORDER_STATUSES.includes(status)) return res.status(400).json({ error: 'That is not an order status.' });

  let conn;
  try {
    const [[before]] = await db.query('SELECT Status FROM `Order` WHERE Order_id = ?', [orderId]);
    if (before && before.Status === 'Awaiting payment') {
      if (status !== 'Cancelled') return res.status(409).json({ error: 'This order hasn\'t been paid yet, so it can\'t move on. You can cancel it.' });
      const [[pay]] = await db.query('SELECT Stripe_session_id FROM Payment WHERE Order_id = ?', [orderId]);
      if (stripe && pay && pay.Stripe_session_id) await stripe.checkout.sessions.expire(pay.Stripe_session_id).catch(() => {});
      await dropUnpaidOrder(orderId);
      return res.json({ orderId, status: 'Cancelled', removed: true });
    }
    // Cancelling a card-paid order sends the money back to the card first (if that fails, nothing changes)
    let refunded = 0;
    if (status === 'Cancelled' && before && before.Status !== 'Cancelled') {
      const [[pay]] = await db.query('SELECT Amount, Refunded_amount, Payment_method, Payment_status FROM Payment WHERE Order_id = ?', [orderId]);
      if (pay && pay.Payment_method === 'Card' && ['Completed', 'Partly refunded'].includes(pay.Payment_status)) {
        refunded = Number(pay.Amount) - Number(pay.Refunded_amount || 0);
        try {
          await refundPayment(orderId, refunded, `Order cancelled by ${adminName(req.user)}`);
        } catch (err) {
          return res.status(err.status || 502).json({ error: err.status ? err.message : stripeProblem(err, 'The order was not cancelled because Stripe could not refund the card.') });
        }
      }
    }
    conn = await db.getConnection();
    await conn.beginTransaction();
    const [rows] = await conn.query('SELECT Status FROM `Order` WHERE Order_id = ? FOR UPDATE', [orderId]);
    if (rows.length === 0) {
      await conn.rollback();
      return res.status(404).json({ error: 'Order not found.' });
    }
    const current = rows[0].Status;
    if (current === 'Cancelled') {
      await conn.rollback();
      return res.status(409).json({ error: 'This order was cancelled and can no longer be changed.' });
    }
    if (status === 'Cancelled') {
      // Put the items back in stock
      await conn.query(
        `UPDATE Product p JOIN Order_Item oi ON oi.Product_id = p.Product_id
         SET p.Quantity = p.Quantity + oi.Quantity WHERE oi.Order_id = ?`, [orderId]);
      await conn.query("UPDATE Payment SET Payment_status = 'Refunded' WHERE Order_id = ? AND Payment_status = 'Completed' AND Payment_method <> 'Card'", [orderId]);
    }
    if (status === 'Delivered') {
      await conn.query("UPDATE Payment SET Payment_status = 'Completed' WHERE Order_id = ? AND Payment_status = 'Pending'", [orderId]);
    }
    await conn.query('UPDATE `Order` SET Status = ? WHERE Order_id = ?', [status, orderId]);
    await conn.commit();
    res.json({ orderId, status, refunded });
  } catch (err) {
    if (conn) await conn.rollback().catch(() => {});
    next(err);
  } finally {
    if (conn) conn.release();
  }
});


// =========================================
// ROUTES: MY ORDERS (orders.html)
// Buyers see their orders and can report a problem (opens a dispute).
// Farmers see the orders that include their products.
// =========================================
const DISPUTE_REASONS = [
  'Damaged or poor quality',
  'Wrong or missing items',
  'Quantity received differs',
  'Not delivered / pickup failed',
  'Other'
];

// Disputes (with their case history) for a set of orders
async function disputesForOrders(orderIds) {
  const byOrder = new Map();
  if (!orderIds.length) return byOrder;
  const [rows] = await db.query(
    `SELECT Dispute_id, Order_id, Reason, Description, Status, Outcome, Refund_amount, Resolution_note,
            TIMESTAMPDIFF(SECOND, Created_at, NOW()) AS Age_s
     FROM Dispute WHERE Order_id IN (?) ORDER BY Dispute_id`, [orderIds]);
  if (!rows.length) return byOrder;
  const [events] = await db.query(
    `SELECT Dispute_id, Actor, Actor_name, Note, TIMESTAMPDIFF(SECOND, Created_at, NOW()) AS Age_s
     FROM Dispute_Event WHERE Dispute_id IN (?) ORDER BY Event_id`, [rows.map(r => r.Dispute_id)]);
  for (const r of rows) {
    byOrder.set(r.Order_id, {
      id: r.Dispute_id,
      number: disputeNumber(r.Dispute_id),
      reason: r.Reason,
      description: r.Description,
      status: r.Status,
      outcome: r.Outcome,
      refundAmount: r.Refund_amount == null ? null : Number(r.Refund_amount),
      resolutionNote: r.Resolution_note || '',
      opened: adminDate(r.Age_s),
      events: events.filter(e => e.Dispute_id === r.Dispute_id).map(e => ({
        actor: e.Actor, name: e.Actor_name || e.Actor, note: e.Note, when: adminDateTime(e.Age_s)
      }))
    });
  }
  return byOrder;
}
const disputeNumber = id => `D-${String(id).padStart(3, '0')}`;
const adminDateTime = seconds => (seconds == null ? '' :
  ageToDate(seconds).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true, timeZone: FARM_TIME_ZONE }));

app.get('/api/my/orders', async (req, res, next) => {
  try {
    if (!req.session.userId) return res.status(401).json({ error: 'Please sign in to see your orders.' });
    const user = await loadUser(req.session.userId);
    if (!user) return res.status(401).json({ error: 'Please sign in again.' });
    if (!user.customerId && !user.farmer) {
      return res.status(403).json({ error: 'Admins manage orders from the admin dashboard.', redirect: 'admin-pages/admin-orders.html' });
    }

    const params = [];
    let where;
    if (user.customerId) {
      where = 'o.Customer_id = ?';
      params.push(user.customerId);
    } else {
      where = "pr.Farmer_id = ? AND o.Status <> 'Awaiting payment'";   // only this farmer's paid items
      params.push(user.farmer.farmerId);
    }
    const [rows] = await db.query(
      `SELECT o.Order_id, o.Status, o.Delivery_method, o.Recipient_name, o.Recipient_phone, o.Delivery_address,
              o.Delivery_parish, o.Delivery_fee, TIMESTAMPDIFF(SECOND, o.Order_date, NOW()) AS Age_s,
              u.F_name, u.L_name, u.Parish AS Buyer_parish, pay.Amount, pay.Payment_status, pay.Payment_method,
              pay.Refunded_amount, oi.Quantity, oi.Order_price, pr.Product_id, pr.Name, pr.Unit, f.Farm_name,
              f.Farm_parish, f.Farmer_id, o.Order_date
       FROM \`Order\` o
       JOIN Customer c ON c.Customer_id = o.Customer_id
       JOIN \`User\` u ON u.User_id = c.User_id
       LEFT JOIN Payment pay ON pay.Order_id = o.Order_id
       JOIN Order_Item oi ON oi.Order_id = o.Order_id
       JOIN Product pr ON pr.Product_id = oi.Product_id
       JOIN Farmer f ON f.Farmer_id = pr.Farmer_id
       WHERE ${where}
       ORDER BY o.Order_id DESC, oi.Order_item_id`, params);

    const orders = new Map();
    for (const r of rows) {
      if (!orders.has(r.Order_id)) {
        orders.set(r.Order_id, {
          id: r.Order_id,
          number: orderNumber(r.Order_id),
          date: adminDate(r.Age_s),
          status: r.Status,
          buyer: `${r.F_name} ${r.L_name}`,
          method: r.Delivery_method || 'Delivery',
          recipient: r.Recipient_name || '',
          phone: r.Recipient_phone || '',
          address: [r.Delivery_address, r.Delivery_parish].filter(Boolean).join(', '),
          deliveryFee: user.customerId ? Number(r.Delivery_fee || 0) : 0,
          total: user.customerId ? Number(r.Amount || 0) : 0,
          paymentStatus: r.Payment_status || 'Pending',
          paymentMethod: r.Payment_method || '',
          payment: paymentLabel(r.Payment_status, r.Payment_method, r.Refunded_amount, r.Status),
          refunded: Number(r.Refunded_amount || 0),
          dateIso: new Date(r.Order_date).toISOString(),
          buyerParish: r.Delivery_parish || r.Buyer_parish || '',
          farmParishes: [],
          farms: [],
          items: []
        });
      }
      const order = orders.get(r.Order_id);
      order.items.push({ productId: r.Product_id, name: r.Name, quantity: r.Quantity, unit: r.Unit || '', price: Number(r.Order_price) });
      if (!order.farms.includes(r.Farm_name)) order.farms.push(r.Farm_name);
      if (r.Farm_parish && !order.farmParishes.includes(r.Farm_parish)) order.farmParishes.push(r.Farm_parish);
      order.items[order.items.length - 1].farm = r.Farm_name;
      order.items[order.items.length - 1].farmerId = r.Farmer_id;
      if (!user.customerId) order.total += r.Quantity * Number(r.Order_price);   // the farmer's share
    }
    const list = [...orders.values()];
    let disputes = new Map();
    try {
      disputes = await disputesForOrders(list.map(o => o.id));
    } catch (err) {
      if (err.code !== 'ER_NO_SUCH_TABLE') throw err;   // before "npm run update-database"
    }
    for (const o of list) o.dispute = disputes.get(o.id) || null;

    const settings = await getSettings();
    res.json({
      role: user.customerId ? 'Customer' : 'Farmer',
      name: `${user.firstName} ${user.lastName}`,
      supportEmail: settings.supportEmail,
      platformFeeRate: PLATFORM_FEE_RATE,
      reasons: DISPUTE_REASONS,
      orders: list
    });
  } catch (err) {
    next(err);
  }
});

// A buyer reports a problem with one of their orders
app.post('/api/orders/:id/dispute', async (req, res, next) => {
  try {
    if (!req.session.userId) return res.status(401).json({ error: 'Please sign in.' });
    const user = await loadUser(req.session.userId);
    if (!user || !user.customerId) return res.status(403).json({ error: 'Only the buyer who placed the order can report a problem.' });
    const orderId = Number(req.params.id);
    const reason = (req.body.reason || '').toString();
    const description = (req.body.description || '').toString().trim().slice(0, 1000);
    if (!DISPUTE_REASONS.includes(reason)) return res.status(400).json({ error: 'Choose what went wrong.', fields: ['reason'] });
    if (description.length < 10) return res.status(400).json({ error: 'Tell us what happened (at least 10 characters).', fields: ['description'] });

    const [orders] = await db.query('SELECT Status FROM `Order` WHERE Order_id = ? AND Customer_id = ?', [orderId, user.customerId]);
    if (!orders.length) return res.status(404).json({ error: 'Order not found.' });
    if (orders[0].Status === 'Cancelled') return res.status(409).json({ error: 'This order was cancelled, so there is nothing to report.' });
    if (orders[0].Status === 'Awaiting payment') return res.status(409).json({ error: 'This order isn\'t paid yet. Pay for it or cancel it from My orders.' });
    const [open] = await db.query("SELECT 1 FROM Dispute WHERE Order_id = ? AND Status <> 'Resolved'", [orderId]);
    if (open.length) return res.status(409).json({ error: 'You already reported a problem with this order. Our team is looking into it.' });

    const [result] = await db.query(
      'INSERT INTO Dispute (Order_id, Customer_id, Reason, Description) VALUES (?, ?, ?, ?)',
      [orderId, user.customerId, reason, description]);
    await db.query(
      "INSERT INTO Dispute_Event (Dispute_id, Actor, Actor_name, Note) VALUES (?, 'Buyer', ?, ?)",
      [result.insertId, `${user.firstName} ${user.lastName}`, `Reported a problem: ${reason}. ${description}`]);
    res.status(201).json({ disputeId: result.insertId, number: disputeNumber(result.insertId) });
  } catch (err) {
    next(err);
  }
});

// The buyer, or a farmer whose products are in the order, adds a reply to the case
app.post('/api/disputes/:id/reply', async (req, res, next) => {
  try {
    if (!req.session.userId) return res.status(401).json({ error: 'Please sign in.' });
    const user = await loadUser(req.session.userId);
    if (!user) return res.status(401).json({ error: 'Please sign in again.' });
    const disputeId = Number(req.params.id);
    const note = (req.body.note || '').toString().trim().slice(0, 1000);
    if (note.length < 2) return res.status(400).json({ error: 'Write a reply first.' });

    const [rows] = await db.query(
      `SELECT d.Status, d.Customer_id,
              EXISTS (SELECT 1 FROM Order_Item oi JOIN Product p ON p.Product_id = oi.Product_id
                      WHERE oi.Order_id = d.Order_id AND p.Farmer_id = ?) AS Is_farmer
       FROM Dispute d WHERE d.Dispute_id = ?`,
      [user.farmer ? user.farmer.farmerId : 0, disputeId]);
    if (!rows.length) return res.status(404).json({ error: 'Case not found.' });
    const d = rows[0];
    const actor = user.customerId && user.customerId === d.Customer_id ? 'Buyer' : (Number(d.Is_farmer) ? 'Farmer' : null);
    if (!actor) return res.status(403).json({ error: 'Only the buyer and farmer on this order can reply.' });
    if (d.Status === 'Resolved') return res.status(409).json({ error: 'This case is closed.' });

    const name = actor === 'Farmer' && user.farmer.farmName ? user.farmer.farmName : `${user.firstName} ${user.lastName}`;
    await db.query('INSERT INTO Dispute_Event (Dispute_id, Actor, Actor_name, Note) VALUES (?, ?, ?, ?)', [disputeId, actor, name, note]);
    // A reply answers an admin's question, so the case goes back to the admins
    if (d.Status === 'Awaiting response') await db.query("UPDATE Dispute SET Status = 'Open' WHERE Dispute_id = ?", [disputeId]);
    res.status(201).json({ ok: true });
  } catch (err) {
    next(err);
  }
});


// =========================================
// ROUTES: ADMIN DISPUTES (admin-disputes.html)
// =========================================
const DISPUTE_STATUSES = ['Open', 'Awaiting response', 'Resolved'];
const DISPUTE_DAYS = 3;   // admins aim to resolve a case within 3 days

app.get('/api/admin/disputes', adminOnly('disputes'), async (req, res, next) => {
  try {
    const status = DISPUTE_STATUSES.includes(req.query.status) ? req.query.status : 'Open';
    const [[counts]] = await db.query(
      `SELECT SUM(Status = 'Open') AS Open, SUM(Status = 'Awaiting response') AS Awaiting,
              SUM(Status = 'Resolved') AS Resolved,
              SUM(Status = 'Resolved' AND TIMESTAMPDIFF(SECOND, Resolved_at, NOW()) BETWEEN ? AND ?) AS Resolved_month,
              SUM(Status <> 'Resolved' AND Created_at < NOW() - INTERVAL ${DISPUTE_DAYS} DAY) AS Overdue
       FROM Dispute`, thisMonthAges());
    const [rows] = await db.query(
      `SELECT d.Dispute_id, d.Order_id, TIMESTAMPDIFF(SECOND, d.Created_at, NOW()) AS Age_s,
              u.F_name, u.L_name, u.Email, u.Phone_num, pay.Amount, o.Status AS Order_status,
              ra.F_name AS R_first, ra.L_name AS R_last,
              (SELECT GROUP_CONCAT(DISTINCT f.Farm_name SEPARATOR ', ') FROM Order_Item oi
                 JOIN Product p ON p.Product_id = oi.Product_id JOIN Farmer f ON f.Farmer_id = p.Farmer_id
                 WHERE oi.Order_id = d.Order_id) AS Farms,
              (SELECT GROUP_CONCAT(DISTINCT fu.Email SEPARATOR ', ') FROM Order_Item oi
                 JOIN Product p ON p.Product_id = oi.Product_id JOIN Farmer f ON f.Farmer_id = p.Farmer_id
                 JOIN \`User\` fu ON fu.User_id = f.User_id WHERE oi.Order_id = d.Order_id) AS Farm_emails
       FROM Dispute d
       JOIN \`Order\` o ON o.Order_id = d.Order_id
       JOIN Customer c ON c.Customer_id = d.Customer_id
       JOIN \`User\` u ON u.User_id = c.User_id
       LEFT JOIN Payment pay ON pay.Order_id = d.Order_id
       LEFT JOIN Admin ad ON ad.Admin_id = d.Resolved_by
       LEFT JOIN \`User\` ra ON ra.User_id = ad.User_id
       WHERE d.Status = ?
       ORDER BY ${status === 'Resolved' ? 'd.Resolved_at DESC' : 'd.Created_at ASC'}`, [status]);
    const details = await disputesForOrders(rows.map(r => r.Order_id));
    const disputes = rows.map(r => {
      const d = [...details.values()].find(x => x.id === r.Dispute_id);
      const ageDays = Number(r.Age_s) / 86400;
      return {
        ...d,
        orderId: r.Order_id,
        orderNumber: orderNumber(r.Order_id),
        orderStatus: r.Order_status,
        orderTotal: Number(r.Amount || 0),
        buyer: `${r.F_name} ${r.L_name}`,
        buyerContact: [r.Email, r.Phone_num].filter(Boolean).join(' · '),
        farms: r.Farms || '',
        farmContact: r.Farm_emails || '',
        due: status === 'Resolved' ? '' : (ageDays >= DISPUTE_DAYS ? 'Overdue' : (ageDays >= DISPUTE_DAYS - 1 ? 'Due today' : `Due in ${Math.ceil(DISPUTE_DAYS - ageDays)} days`)),
        resolvedBy: r.R_first ? `${r.R_first} ${r.R_last}` : ''
      };
    });
    res.json({
      counts: {
        Open: Number(counts.Open || 0), 'Awaiting response': Number(counts.Awaiting || 0),
        Resolved: Number(counts.Resolved || 0), resolvedThisMonth: Number(counts.Resolved_month || 0),
        overdue: Number(counts.Overdue || 0)
      },
      outcomes: ['Full refund', 'Partial refund', 'Replacement', 'No refund'],
      disputes
    });
  } catch (err) {
    next(err);
  }
});

async function loadDisputeForAdmin(disputeId) {
  const [rows] = await db.query(
    `SELECT d.Dispute_id, d.Order_id, d.Status, d.Refund_amount, pay.Amount FROM Dispute d
     LEFT JOIN Payment pay ON pay.Order_id = d.Order_id WHERE d.Dispute_id = ?`, [disputeId]);
  return rows[0] || null;
}
const adminName = user => `${user.firstName} ${user.lastName}`;

// Ask the buyer and/or the farmer for more information
app.post('/api/admin/disputes/:id/request-info', adminOnly('disputes'), async (req, res, next) => {
  try {
    const d = await loadDisputeForAdmin(Number(req.params.id));
    if (!d) return res.status(404).json({ error: 'Case not found.' });
    if (d.Status === 'Resolved') return res.status(409).json({ error: 'This case is closed. Reopen it first.' });
    const who = ['Buyer', 'Farmer', 'Both'].includes(req.body.who) ? req.body.who : 'Both';
    const note = (req.body.note || '').toString().trim().slice(0, 900);
    if (note.length < 5) return res.status(400).json({ error: 'Write what you need from them.' });
    const to = { Buyer: 'the buyer', Farmer: 'the farmer', Both: 'the buyer and the farmer' }[who];
    await db.query("UPDATE Dispute SET Status = 'Awaiting response' WHERE Dispute_id = ?", [d.Dispute_id]);
    await db.query("INSERT INTO Dispute_Event (Dispute_id, Actor, Actor_name, Note) VALUES (?, 'Admin', ?, ?)",
      [d.Dispute_id, adminName(req.user), `Asked ${to}: ${note}`]);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// An internal note on the case
app.post('/api/admin/disputes/:id/note', adminOnly('disputes'), async (req, res, next) => {
  try {
    const d = await loadDisputeForAdmin(Number(req.params.id));
    if (!d) return res.status(404).json({ error: 'Case not found.' });
    const note = (req.body.note || '').toString().trim().slice(0, 1000);
    if (note.length < 2) return res.status(400).json({ error: 'Write a note first.' });
    await db.query("INSERT INTO Dispute_Event (Dispute_id, Actor, Actor_name, Note) VALUES (?, 'Admin', ?, ?)",
      [d.Dispute_id, adminName(req.user), `Note: ${note}`]);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// Decide the outcome and close the case
const DISPUTE_OUTCOMES = ['Full refund', 'Partial refund', 'Replacement', 'No refund'];
app.post('/api/admin/disputes/:id/resolve', adminOnly('disputes'), async (req, res, next) => {
  try {
    const d = await loadDisputeForAdmin(Number(req.params.id));
    if (!d) return res.status(404).json({ error: 'Case not found.' });
    if (d.Status === 'Resolved') return res.status(409).json({ error: 'This case is already resolved.' });
    const outcome = req.body.outcome;
    const note = (req.body.note || '').toString().trim().slice(0, 1000);
    if (!DISPUTE_OUTCOMES.includes(outcome)) return res.status(400).json({ error: 'Choose an outcome.', fields: ['outcome'] });
    if (note.length < 5) return res.status(400).json({ error: 'Explain the decision. Both parties will see it.', fields: ['note'] });

    const orderTotal = Number(d.Amount || 0);
    let refund = null;
    if (outcome === 'Full refund') refund = orderTotal;
    if (outcome === 'Partial refund') {
      refund = Math.round(Number(req.body.refundAmount) * 100) / 100;
      if (!(refund > 0 && refund < orderTotal)) {
        return res.status(400).json({ error: `A partial refund must be more than J$0 and less than the order total (J$${orderTotal.toLocaleString('en-JM')}).`, fields: ['refund'] });
      }
    }

    // Send the money back first: card payments are refunded through Stripe.
    // If Stripe refuses, the case stays open so the admin can try again.
    if (refund) {
      try {
        await refundPayment(d.Order_id, refund, `${disputeNumber(d.Dispute_id)}: ${note}`);
      } catch (err) {
        return res.status(err.status || 502).json({ error: err.status ? err.message : stripeProblem(err, 'Stripe could not refund the card.') });
      }
    }
    await db.query(
      `UPDATE Dispute SET Status = 'Resolved', Outcome = ?, Refund_amount = ?, Resolution_note = ?,
              Resolved_at = NOW(), Resolved_by = ? WHERE Dispute_id = ?`,
      [outcome, refund, note, req.user.admin.adminId, d.Dispute_id]);
    const money = n => `J$${Number(n).toLocaleString('en-JM')}`;
    await db.query("INSERT INTO Dispute_Event (Dispute_id, Actor, Actor_name, Note) VALUES (?, 'Admin', ?, ?)",
      [d.Dispute_id, adminName(req.user), `Resolved: ${outcome}${refund ? ` (${money(refund)})` : ''}. ${note}`]);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

app.post('/api/admin/disputes/:id/reopen', adminOnly('disputes'), async (req, res, next) => {
  try {
    const d = await loadDisputeForAdmin(Number(req.params.id));
    if (!d) return res.status(404).json({ error: 'Case not found.' });
    if (d.Status !== 'Resolved') return res.status(409).json({ error: 'This case is already open.' });
    const [[pay]] = await db.query('SELECT Payment_method, Refunded_amount FROM Payment WHERE Order_id = ?', [d.Order_id]);
    if (pay && pay.Payment_method === 'Card' && Number(pay.Refunded_amount) > 0 && d.Refund_amount) {
      return res.status(409).json({ error: 'The refund was already sent back to the buyer\'s card, so this case can\'t be reopened. Open a new case if needed.' });
    }
    await db.query(
      "UPDATE Dispute SET Status = 'Open', Outcome = NULL, Refund_amount = NULL, Resolved_at = NULL, Resolved_by = NULL WHERE Dispute_id = ?",
      [d.Dispute_id]);
    await db.query("UPDATE Payment SET Payment_status = 'Pending' WHERE Order_id = ? AND Payment_status = 'Refunded' AND Payment_method <> 'Card'", [d.Order_id]);
    await db.query("INSERT INTO Dispute_Event (Dispute_id, Actor, Actor_name, Note) VALUES (?, 'Admin', ?, 'Reopened the case')",
      [d.Dispute_id, adminName(req.user)]);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});


// =========================================
// ROUTES: ADMIN REPORTS (admin-reports.html)
// Days are Jamaica days (UTC-5 all year). The database works in its own time zone, so periods are
// turned into "seconds ago" ranges, the same way the farmer hub counts days.
// All money in JMD. Cancelled orders are left out of order value.
// =========================================
function reportPeriod(query) {
  const isDay = v => /^\d{4}-\d{2}-\d{2}$/.test(v || '') && !isNaN(new Date(`${v}T00:00:00Z`));
  const today = jamaicaDay(new Date());
  const to = isDay(query.to) ? query.to : today;
  const from = isDay(query.from) ? query.from : jamaicaDay(new Date(Date.now() - 29 * DAY_MS));
  return from <= to ? { from, to } : { from: to, to: from };
}
const JAMAICA_OFFSET_MS = 5 * 60 * 60 * 1000;   // Jamaica has no daylight saving time
function periodAges(from, to) {
  const now = Date.now();
  const start = Date.parse(`${from}T00:00:00Z`) + JAMAICA_OFFSET_MS;
  const end = Date.parse(`${to}T00:00:00Z`) + JAMAICA_OFFSET_MS + DAY_MS;
  // [youngest age, oldest age] in seconds, for "TIMESTAMPDIFF(...) BETWEEN ? AND ?"
  return [Math.floor((now - end) / 1000) + 1, Math.ceil((now - start) / 1000)];
}
// From the 1st of this month (Jamaica time) until now
function thisMonthAges() {
  const today = jamaicaDay(new Date());
  return periodAges(`${today.slice(0, 7)}-01`, today);
}
const dayLabel = day => new Date(`${day}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });

app.get('/api/admin/reports', adminOnly('reports'), async (req, res, next) => {
  try {
    const { from, to } = reportPeriod(req.query);
    const inPeriod = 'TIMESTAMPDIFF(SECOND, o.Order_date, NOW()) BETWEEN ? AND ?';
    const ages = periodAges(from, to);
    const [[totals]] = await db.query(
      `SELECT COUNT(*) AS Orders, COALESCE(SUM(p.Amount), 0) AS Value, COALESCE(SUM(o.Delivery_fee), 0) AS Fees,
              COUNT(DISTINCT o.Customer_id) AS Buyers
       FROM \`Order\` o LEFT JOIN Payment p ON p.Order_id = o.Order_id
       WHERE ${inPeriod} AND o.Status NOT IN ('Cancelled', 'Awaiting payment')`, ages);
    const [daily] = await db.query(
      `SELECT TIMESTAMPDIFF(SECOND, o.Order_date, NOW()) AS Age_s, COALESCE(p.Amount, 0) AS Value
       FROM \`Order\` o LEFT JOIN Payment p ON p.Order_id = o.Order_id
       WHERE ${inPeriod} AND o.Status NOT IN ('Cancelled', 'Awaiting payment')`, ages);
    const [parishes] = await db.query(
      `SELECT COALESCE(o.Delivery_parish, u.Parish, 'Not given') AS Parish, COUNT(*) AS Orders, COALESCE(SUM(p.Amount), 0) AS Value
       FROM \`Order\` o JOIN Customer c ON c.Customer_id = o.Customer_id JOIN \`User\` u ON u.User_id = c.User_id
       LEFT JOIN Payment p ON p.Order_id = o.Order_id
       WHERE ${inPeriod} AND o.Status NOT IN ('Cancelled', 'Awaiting payment') GROUP BY Parish ORDER BY Value DESC`, ages);
    const [statuses] = await db.query(
      `SELECT o.Status, COUNT(*) AS N FROM \`Order\` o WHERE ${inPeriod} GROUP BY o.Status`, ages);
    const [products] = await db.query(
      `SELECT pr.Name, f.Farm_name, SUM(oi.Quantity) AS Qty, pr.Unit, SUM(oi.Quantity * oi.Order_price) AS Value
       FROM Order_Item oi JOIN \`Order\` o ON o.Order_id = oi.Order_id
       JOIN Product pr ON pr.Product_id = oi.Product_id JOIN Farmer f ON f.Farmer_id = pr.Farmer_id
       WHERE ${inPeriod} AND o.Status NOT IN ('Cancelled', 'Awaiting payment')
       GROUP BY pr.Product_id, pr.Name, f.Farm_name, pr.Unit ORDER BY Value DESC LIMIT 5`, ages);
    const [[listings]] = await db.query(
      `SELECT SUM(Status = 'Approved' AND Category <> 'Livestock') AS Crops, SUM(Status = 'Approved' AND Category = 'Livestock') AS Livestock,
              SUM(Status = 'Pending') AS Pending FROM Product`);
    const [[farmers]] = await db.query(
      `SELECT SUM(Verif_status = 'Verified') AS Verified, SUM(Verif_status = 'Pending') AS Pending FROM RADA_Record`);
    let disputesOpened = 0;
    try {
      const [[d]] = await db.query('SELECT COUNT(*) AS N FROM Dispute d WHERE TIMESTAMPDIFF(SECOND, d.Created_at, NOW()) BETWEEN ? AND ?', ages);
      disputesOpened = Number(d.N);
    } catch (err) {
      if (err.code !== 'ER_NO_SUCH_TABLE') throw err;
    }
    let exports = [];
    try {
      const [rows] = await db.query(
        `SELECT r.Report_type, r.Date_from, r.Date_to, r.Row_count, TIMESTAMPDIFF(SECOND, r.Generated_Date, NOW()) AS Age_s,
                u.F_name, u.L_name
         FROM Reports r LEFT JOIN Admin a ON a.Admin_id = r.Admin_id LEFT JOIN \`User\` u ON u.User_id = a.User_id
         ORDER BY r.Report_id DESC LIMIT 8`);
      exports = rows.map(r => ({
        type: r.Report_type,
        period: `${formatDate(r.Date_from, SHORT_DATE)} – ${formatDate(r.Date_to, SHORT_DATE)}`,
        rows: r.Row_count,
        when: adminDateTime(r.Age_s),
        by: r.F_name ? `${r.F_name} ${r.L_name}` : ''
      }));
    } catch (err) {
      if (err.code !== 'ER_BAD_FIELD_ERROR') throw err;   // before "npm run update-database"
    }

    // One bar per day (or per month for periods longer than 62 days), including days with no orders
    const byDay = new Map();
    for (const d of daily) {
      const day = jamaicaDay(ageToDate(d.Age_s));
      if (!byDay.has(day)) byDay.set(day, { Orders: 0, Value: 0 });
      byDay.get(day).Orders += 1;
      byDay.get(day).Value += Number(d.Value);
    }
    let chart = [];
    const start = new Date(`${from}T12:00:00Z`);
    const end = new Date(`${to}T12:00:00Z`);
    const days = Math.round((end - start) / DAY_MS) + 1;
    if (days <= 62) {
      for (let i = 0; i < days; i++) {
        const day = new Date(start.getTime() + i * DAY_MS).toISOString().slice(0, 10);
        const row = byDay.get(day);
        chart.push({ label: dayLabel(day), value: row ? Number(row.Value) : 0, orders: row ? Number(row.Orders) : 0 });
      }
    } else {
      const months = new Map();
      for (let i = 0; i < days; i++) {
        const day = new Date(start.getTime() + i * DAY_MS).toISOString().slice(0, 10);
        const key = day.slice(0, 7);
        if (!months.has(key)) months.set(key, { label: new Date(`${key}-15T12:00:00Z`).toLocaleDateString('en-GB', { month: 'short', year: '2-digit', timeZone: 'UTC' }), value: 0, orders: 0 });
        const row = byDay.get(day);
        if (row) { months.get(key).value += Number(row.Value); months.get(key).orders += Number(row.Orders); }
      }
      chart = [...months.values()];
    }

    const status = Object.fromEntries(statuses.map(s => [s.Status, Number(s.N)]));
    res.json({
      period: { from, to, label: `${dayLabel(from)} – ${dayLabel(to)} ${to.slice(0, 4)}`, days },
      totals: {
        value: Number(totals.Value), orders: Number(totals.Orders), buyers: Number(totals.Buyers),
        average: totals.Orders ? Number(totals.Value) / Number(totals.Orders) : 0, deliveryFees: Number(totals.Fees)
      },
      chart,
      parishes: parishes.map(p => ({ parish: p.Parish, orders: Number(p.Orders), value: Number(p.Value) })),
      fulfilment: {
        waiting: status.Pending || 0, confirmed: (status.Confirmed || 0) + (status.Shipped || 0),
        delivered: status.Delivered || 0, cancelled: status.Cancelled || 0, disputes: disputesOpened
      },
      topProducts: products.map(p => ({ name: p.Name, farm: p.Farm_name, quantity: Number(p.Qty), unit: p.Unit || '', value: Number(p.Value) })),
      listings: { crops: Number(listings.Crops || 0), livestock: Number(listings.Livestock || 0), pending: Number(listings.Pending || 0) },
      farmers: { verified: Number(farmers.Verified || 0), pending: Number(farmers.Pending || 0) },
      exports
    });
  } catch (err) {
    next(err);
  }
});

// Spreadsheet downloads (CSV). Each download is recorded in the Reports table.
const REPORT_TYPES = { orders: 'Orders & payments', farmers: 'Farmers', listings: 'Listings' };
app.get('/api/admin/reports/export', adminOnly('reports'), async (req, res, next) => {
  try {
    const type = REPORT_TYPES[req.query.type] ? req.query.type : 'orders';
    const { from, to } = reportPeriod(req.query);
    let header;
    let rows;
    if (type === 'orders') {
      header = ['Order', 'Date', 'Status', 'Buyer', 'Buyer email', 'Farms', 'Items', 'Method', 'Parish', 'Delivery fee (JMD)', 'Total (JMD)', 'Payment status', 'Payment method'];
      const list = (await adminOrders('all')).filter(o => o.isoDate >= from && o.isoDate <= to);
      rows = list.map(o => [o.number, o.date, o.status, o.buyer, o.buyerEmail, o.farms.join('; '),
        o.items.map(i => `${i.name} ${i.quantity} ${i.unit}`.trim()).join('; '), o.method, o.parish, o.deliveryFee, o.total, o.paymentStatus, o.paymentMethod]);
    } else if (type === 'farmers') {
      header = ['Farmer', 'Farm', 'Parish', 'Email', 'Phone', 'RADA number', 'Status', 'Decided on', 'Listings'];
      const all = [];
      for (const s of FARMER_STATUSES) all.push(...await adminFarmers(s));
      rows = all.map(f => [f.name, f.farmName, f.parish, f.email, f.phone, f.radaNumber, f.status, f.decided, f.listings]);
    } else {
      header = ['Listing', 'Farm', 'Category', 'Price (JMD)', 'Unit', 'Stock', 'Parish', 'Status', 'Submitted'];
      const all = [];
      for (const s of LISTING_STATUSES) all.push(...await adminListings(s));
      rows = all.map(l => [l.title, l.farm, l.category, l.price, l.unit, l.stock, l.parish, l.status, l.submitted]);
    }
    try {
      await db.query('INSERT INTO Reports (Admin_id, Report_type, Date_from, Date_to, Row_count) VALUES (?, ?, ?, ?, ?)',
        [req.user.admin.adminId, REPORT_TYPES[type], from, to, rows.length]);
    } catch (err) {
      if (err.code !== 'ER_BAD_FIELD_ERROR') throw err;   // before "npm run update-database"
    }
    const cell = v => `"${String(v == null ? '' : v).replace(/"/g, '""')}"`;
    const csv = [header, ...rows].map(r => r.map(cell).join(',')).join('\r\n');
    res.set('Content-Type', 'text/csv; charset=utf-8');
    res.set('Content-Disposition', `attachment; filename="agri-connect-${type}-${from}-to-${to}.csv"`);
    res.send('﻿' + csv);   // the mark at the start makes Excel read J$ and accents correctly
  } catch (err) {
    next(err);
  }
});


// =========================================
// ROUTES: ADMIN SETTINGS + TEAM (admin-settings.html) — Full admins only
// =========================================
app.get('/api/admin/settings', adminOnly('settings'), async (req, res, next) => {
  try {
    const [admins] = await db.query(
      `SELECT a.Admin_id, a.Access_level, u.User_id, u.F_name, u.L_name, u.Email
       FROM Admin a JOIN \`User\` u ON u.User_id = a.User_id WHERE u.Role = 'Admin' ORDER BY a.Admin_id`);
    let updated = null;
    try {
      const [[row]] = await db.query(
        `SELECT TIMESTAMPDIFF(SECOND, s.Updated_at, NOW()) AS Age_s, u.F_name, u.L_name FROM Platform_Setting s
         LEFT JOIN Admin a ON a.Admin_id = s.Updated_by LEFT JOIN \`User\` u ON u.User_id = a.User_id
         ORDER BY s.Updated_at DESC LIMIT 1`);
      if (row && row.F_name) updated = { when: adminDateTime(row.Age_s), by: `${row.F_name} ${row.L_name}` };
    } catch (err) {
      if (err.code !== 'ER_NO_SUCH_TABLE') throw err;
    }
    res.json({
      settings: await getSettings(),
      updated,
      me: req.user.admin.adminId,
      levels: Object.keys(ADMIN_AREAS),
      admins: admins.map(a => ({
        id: a.Admin_id, name: `${a.F_name} ${a.L_name}`, email: a.Email,
        accessLevel: ADMIN_AREAS[a.Access_level] ? a.Access_level : 'Full'
      }))
    });
  } catch (err) {
    next(err);
  }
});

app.post('/api/admin/settings', adminOnly('settings'), async (req, res, next) => {
  try {
    const b = req.body || {};
    const email = (b.supportEmail || '').toString().trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'Enter a valid support email address.', fields: ['support-email'] });
    const values = {
      require_farmer_verification: b.requireFarmerVerification ? 'true' : 'false',
      review_new_listings: b.reviewNewListings ? 'true' : 'false',
      maintenance_mode: b.maintenanceMode ? 'true' : 'false',
      support_email: email.slice(0, 255)
    };
    for (const [key, value] of Object.entries(values)) {
      await db.query(
        `INSERT INTO Platform_Setting (Setting_key, Setting_value, Updated_by) VALUES (?, ?, ?)
         ON DUPLICATE KEY UPDATE Setting_value = VALUES(Setting_value), Updated_by = VALUES(Updated_by)`,
        [key, value, req.user.admin.adminId]);
    }
    res.json({ settings: await getSettings() });
  } catch (err) {
    if (err.code === 'ER_NO_SUCH_TABLE') return res.status(503).json({ error: 'Run "npm run update-database" first, then try again.' });
    next(err);
  }
});

async function fullAdminCount() {
  const [[row]] = await db.query(
    "SELECT COUNT(*) AS N FROM Admin a JOIN `User` u ON u.User_id = a.User_id WHERE u.Role = 'Admin' AND a.Access_level = 'Full'");
  return Number(row.N);
}

// Add an administrator (same rules as "npm run create-admin")
app.post('/api/admin/team', adminOnly('settings'), async (req, res, next) => {
  let conn;
  try {
    const b = req.body || {};
    const firstName = (b.firstName || '').toString().trim().slice(0, 50);
    const lastName = (b.lastName || '').toString().trim().slice(0, 50);
    const email = (b.email || '').toString().trim().toLowerCase().slice(0, 100);
    const password = (b.password || '').toString();
    const level = ADMIN_AREAS[b.accessLevel] ? b.accessLevel : null;
    const fields = [];
    if (!firstName) fields.push('team-first');
    if (!lastName) fields.push('team-last');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fields.push('team-email');
    if (password.length < 8 || !passwordMeetsRule(password)) fields.push('team-password');
    if (!level) fields.push('team-level');
    if (fields.length) {
      return res.status(400).json({ error: 'Check the highlighted fields. The password needs 8+ characters, a number and a special character.', fields });
    }
    const [taken] = await db.query('SELECT 1 FROM `User` WHERE Email = ?', [email]);
    if (taken.length) return res.status(409).json({ error: 'An account with this email already exists.', fields: ['team-email'] });

    const hash = await bcrypt.hash(password, 10);
    conn = await db.getConnection();
    await conn.beginTransaction();
    const [user] = await conn.query(
      "INSERT INTO `User` (F_name, L_name, Email, Phone_num, Parish, Role, Password_hash) VALUES (?, ?, ?, NULL, NULL, 'Admin', ?)",
      [firstName, lastName, email, hash]);
    await conn.query('INSERT INTO Admin (User_id, Access_level) VALUES (?, ?)', [user.insertId, level]);
    await conn.commit();
    res.status(201).json({ ok: true });
  } catch (err) {
    if (conn) await conn.rollback().catch(() => {});
    next(err);
  } finally {
    if (conn) conn.release();
  }
});

// Change an admin's access level
app.post('/api/admin/team/:id', adminOnly('settings'), async (req, res, next) => {
  try {
    const adminId = Number(req.params.id);
    const level = ADMIN_AREAS[req.body.accessLevel] ? req.body.accessLevel : null;
    if (!level) return res.status(400).json({ error: 'Choose Full, Operations or Support.' });
    if (adminId === req.user.admin.adminId) return res.status(409).json({ error: "You can't change your own access. Ask another Full admin." });
    const [rows] = await db.query('SELECT Access_level FROM Admin WHERE Admin_id = ?', [adminId]);
    if (!rows.length) return res.status(404).json({ error: 'Admin not found.' });
    await db.query('UPDATE Admin SET Access_level = ? WHERE Admin_id = ?', [level, adminId]);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// Remove an admin account
app.delete('/api/admin/team/:id', adminOnly('settings'), async (req, res, next) => {
  try {
    const adminId = Number(req.params.id);
    if (adminId === req.user.admin.adminId) return res.status(409).json({ error: "You can't remove your own account." });
    const [rows] = await db.query('SELECT User_id, Access_level FROM Admin WHERE Admin_id = ?', [adminId]);
    if (!rows.length) return res.status(404).json({ error: 'Admin not found.' });
    if (rows[0].Access_level === 'Full' && await fullAdminCount() <= 1) {
      return res.status(409).json({ error: 'There must always be at least one Full admin.' });
    }
    await db.query("DELETE FROM `User` WHERE User_id = ? AND Role = 'Admin'", [rows[0].User_id]);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});


// =========================================
// ROUTES: MY ACCOUNT (farmer-profile.html)
// Any signed-in buyer or farmer can view and change their own details.
// =========================================
const FARM_PHOTO_DIR = path.join(PUBLIC_UPLOAD_DIR, 'farms');
fs.mkdirSync(FARM_PHOTO_DIR, { recursive: true });
const farmPhotoUpload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, FARM_PHOTO_DIR),
    filename: (req, file, cb) => {
      const ext = path.extname(file.originalname).toLowerCase().replace(/[^.a-z0-9]/g, '');
      cb(null, `${Date.now()}-${crypto.randomBytes(6).toString('hex')}${ext}`);
    }
  }),
  limits: { fileSize: 10 * 1024 * 1024, files: 1 },
  fileFilter: (req, file, cb) => {
    if (IMAGE_TYPES.includes(file.mimetype)) return cb(null, true);
    const err = new Error('The farm photo must be a JPG or PNG file.');
    err.status = 400;
    cb(err);
  }
}).single('photo');

function requireSignedIn(req, res, next) {
  if (!req.session.userId) return res.status(401).json({ error: 'Please sign in.' });
  loadUser(req.session.userId).then(user => {
    if (!user) {
      req.session.destroy(() => {});
      return res.status(401).json({ error: 'Please sign in again.' });
    }
    req.user = user;
    next();
  }).catch(next);
}

// Extra farm details (added by update-database step 13)
async function farmDetails(farmerId) {
  const [rows] = await db.query(
    `SELECT f.Farm_location, f.Farm_bio, f.Farm_photo, r.RADA_reg_num, r.Verif_date
     FROM Farmer f LEFT JOIN RADA_Record r ON r.Farmer_id = f.Farmer_id WHERE f.Farmer_id = ?`, [farmerId]);
  const r = rows[0] || {};
  return {
    location: r.Farm_location || '',
    bio: r.Farm_bio || '',
    photo: r.Farm_photo || '',
    radaNumber: r.RADA_reg_num || '',
    verifiedOn: r.Verif_date ? formatDate(r.Verif_date, LONG_DATE) : ''
  };
}

app.get('/api/account', requireSignedIn, async (req, res, next) => {
  try {
    const user = req.user;
    if (user.role === 'Admin') return res.status(403).json({ error: 'Admins manage their account from the admin pages.', redirect: 'admin-pages/admin.html' });
    const account = { ...user, parishes: PARISHES };
    if (user.farmer) {
      account.farm = await farmDetails(user.farmer.farmerId);
      const [listings] = await db.query(
        `${PRODUCT_SELECT} WHERE p.Farmer_id = ? AND p.Status = 'Approved' ORDER BY p.Product_id DESC`, [user.farmer.farmerId]);
      account.listings = listings.map(toDisplayProduct).map(p => ({ id: p.id, title: p.title, price: p.price, unit: p.unit, image: p.image }));
      const [[pending]] = await db.query("SELECT COUNT(*) AS N FROM Product WHERE Farmer_id = ? AND Status = 'Pending'", [user.farmer.farmerId]);
      account.pendingListings = Number(pending.N);
    }
    res.json({ account });
  } catch (err) {
    next(err);
  }
});

// Personal information
app.post('/api/account', requireSignedIn, async (req, res, next) => {
  try {
    const clean = (value, max) => (value || '').toString().trim().slice(0, max);
    const firstName = clean(req.body.firstName, 50);
    const lastName = clean(req.body.lastName, 50);
    const email = clean(req.body.email, 100).toLowerCase();
    const phone = clean(req.body.phone, 20);
    const parish = clean(req.body.parish, 50);
    const fields = [];
    if (!firstName) fields.push('first-name');
    if (!lastName) fields.push('last-name');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fields.push('email');
    if (!/^[0-9+()\-\s]{7,20}$/.test(phone)) fields.push('phone');
    if (!PARISHES.includes(parish)) fields.push('parish');
    if (fields.length) return res.status(400).json({ error: 'Check the highlighted fields.', fields });
    const [taken] = await db.query('SELECT 1 FROM `User` WHERE Email = ? AND User_id <> ?', [email, req.user.id]);
    if (taken.length) return res.status(409).json({ error: 'Another account already uses this email address.', fields: ['email'] });
    await db.query('UPDATE `User` SET F_name = ?, L_name = ?, Email = ?, Phone_num = ?, Parish = ? WHERE User_id = ?',
      [firstName, lastName, email, phone, parish, req.user.id]);
    res.json({ user: await loadUser(req.user.id) });
  } catch (err) {
    next(err);
  }
});

// Farm details (farmers only). Changing the farm name or parish doesn't undo verification,
// but admins can see the new details on the Farmer verification page.
app.post('/api/account/farm', requireSignedIn, async (req, res, next) => {
  try {
    if (!req.user.farmer) return res.status(403).json({ error: 'Only farmer accounts have farm details.' });
    const clean = (value, max) => (value || '').toString().trim().slice(0, max);
    const farmName = clean(req.body.farmName, 100);
    const farmParish = clean(req.body.farmParish, 50);
    const location = clean(req.body.location, 100);
    const bio = clean(req.body.bio, 1000);
    const fields = [];
    if (farmName.length < 2) fields.push('farm-name');
    if (!PARISHES.includes(farmParish)) fields.push('farm-parish');
    if (fields.length) return res.status(400).json({ error: 'Check the highlighted fields.', fields });
    await db.query('UPDATE Farmer SET Farm_name = ?, Farm_parish = ?, Farm_location = ?, Farm_bio = ? WHERE Farmer_id = ?',
      [farmName, farmParish, location || null, bio || null, req.user.farmer.farmerId]);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// Farm cover photo (farmers only)
app.post('/api/account/farm-photo', requireSignedIn, (req, res, next) => {
  if (!req.user.farmer) return res.status(403).json({ error: 'Only farmer accounts have a farm photo.' });
  farmPhotoUpload(req, res, async err => {
    if (err) return next(err);
    try {
      if (!req.file) return res.status(400).json({ error: 'Choose a JPG or PNG photo.' });
      const photo = `uploads/farms/${req.file.filename}`;
      const [old] = await db.query('SELECT Farm_photo FROM Farmer WHERE Farmer_id = ?', [req.user.farmer.farmerId]);
      await db.query('UPDATE Farmer SET Farm_photo = ? WHERE Farmer_id = ?', [photo, req.user.farmer.farmerId]);
      const previous = old[0] && old[0].Farm_photo;
      if (previous && previous.startsWith('uploads/farms/')) fs.unlink(uploadedFilePath(previous), () => {});
      res.json({ photo });
    } catch (e) {
      fs.unlink(req.file.path, () => {});
      next(e);
    }
  });
});

// Change password (needs the current password)
app.post('/api/account/password', requireSignedIn, async (req, res, next) => {
  try {
    const current = (req.body.current || '').toString();
    const next1 = (req.body.password || '').toString();
    const [rows] = await db.query('SELECT Password_hash FROM `User` WHERE User_id = ?', [req.user.id]);
    const hash = rows[0] && rows[0].Password_hash;
    if (!hash || !hash.startsWith('$2') || !(await bcrypt.compare(current, hash))) {
      return res.status(400).json({ error: 'Your current password is not right.', fields: ['current-password'] });
    }
    if (next1.length < 8 || !passwordMeetsRule(next1)) {
      return res.status(400).json({ error: 'The new password needs 8+ characters, a number and a special character.', fields: ['new-password'] });
    }
    await db.query('UPDATE `User` SET Password_hash = ? WHERE User_id = ?', [await bcrypt.hash(next1, 10), req.user.id]);
    try {
      await db.query('UPDATE `User` SET Must_change_password = 0 WHERE User_id = ?', [req.user.id]);
    } catch (err) {
      if (err.code !== 'ER_BAD_FIELD_ERROR') throw err;   // before "npm run update-database"
    }
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});


// =========================================
// ROUTES: PUBLIC FARM PAGE (farmer-profile-view.html?id=...)
// =========================================
app.get('/api/farms/:id', async (req, res, next) => {
  try {
    const farmerId = Number(req.params.id);
    if (!Number.isInteger(farmerId) || farmerId <= 0) return res.status(404).json({ error: 'Farm not found.' });
    const [rows] = await db.query(
      `SELECT f.Farmer_id, f.Farm_name, f.Farm_parish, u.F_name, u.L_name, u.Parish, r.Verif_status
       FROM Farmer f JOIN \`User\` u ON u.User_id = f.User_id LEFT JOIN RADA_Record r ON r.Farmer_id = f.Farmer_id
       WHERE f.Farmer_id = ?`, [farmerId]);
    if (!rows.length || rows[0].Verif_status === 'Rejected') return res.status(404).json({ error: 'Farm not found.' });
    const f = rows[0];
    let viewer = null;
    if (req.session.userId) viewer = await loadUser(req.session.userId);
    const viewerIsOwner = !!(viewer && viewer.farmer && viewer.farmer.farmerId === farmerId);
    const [owner] = await db.query('SELECT User_id FROM Farmer WHERE Farmer_id = ?', [farmerId]);
    if (await accountRestriction(owner[0].User_id)) return res.status(404).json({ error: 'This farm isn\'t available right now.' });
    if (!viewerIsOwner && !(await userSettings(owner[0].User_id)).showFarmPage) {
      return res.status(403).json({ error: 'This farmer keeps their farm page private.', private: true });
    }
    const details = await farmDetails(farmerId);
    const [products] = await db.query(
      `${PRODUCT_SELECT} WHERE p.Farmer_id = ? AND p.Status = 'Approved' AND ${ACTIVE_ACCOUNT_SQL} ORDER BY p.Product_id DESC`, [farmerId]);
    const [[rating]] = await db.query(
      'SELECT COUNT(*) AS N, AVG(rv.Rating) AS Avg FROM Review rv JOIN Product p ON p.Product_id = rv.Product_id WHERE p.Farmer_id = ?', [farmerId]);
    let canMessage = false;
    let isOwner = false;
    if (req.session.userId) {
      const me = await loadUser(req.session.userId);
      canMessage = !!(me && me.customerId);
      isOwner = !!(me && me.farmer && me.farmer.farmerId === farmerId);
    }
    res.json({
      farm: {
        id: f.Farmer_id,
        name: f.Farm_name || `${f.F_name} ${f.L_name}`,
        farmer: `${f.F_name} ${f.L_name}`,
        initials: `${f.F_name.charAt(0)}${f.L_name.charAt(0)}`.toUpperCase(),
        parish: f.Farm_parish || f.Parish || '',
        location: details.location,
        bio: details.bio,
        photo: details.photo,
        verified: f.Verif_status === 'Verified',
        verifiedOn: details.verifiedOn,
        reviews: Number(rating.N),
        rating: rating.N ? Math.round(Number(rating.Avg) * 10) / 10 : null
      },
      products: products.map(toDisplayProduct),
      canMessage,
      isOwner
    });
  } catch (err) {
    next(err);
  }
});


// =========================================
// ROUTES: MESSAGES (chat between a buyer and a farmer)
// Buyers start a chat from a product or farm page; farmers reply.
// The pages check for new messages every few seconds.
// =========================================
// Which side of a conversation the signed-in user is on (or null)
async function conversationFor(user, conversationId) {
  const [rows] = await db.query(
    `SELECT c.Conversation_id, c.Customer_id, c.Farmer_id FROM Conversation c WHERE c.Conversation_id = ?`, [conversationId]);
  const c = rows[0];
  if (!c) return null;
  if (user.customerId && user.customerId === c.Customer_id) return { ...c, side: 'Buyer' };
  if (user.farmer && user.farmer.farmerId === c.Farmer_id) return { ...c, side: 'Farmer' };
  return null;
}

// List of my conversations, newest first
app.get('/api/conversations', requireSignedIn, async (req, res, next) => {
  try {
    const user = req.user;
    if (!user.customerId && !user.farmer) return res.json({ conversations: [], side: null });
    const side = user.customerId ? 'Buyer' : 'Farmer';
    const [rows] = await db.query(
      `SELECT c.Conversation_id, c.Farmer_id, c.Product_id, TIMESTAMPDIFF(SECOND, c.Last_message_at, NOW()) AS Age_s,
              f.Farm_name, fu.F_name AS Farmer_first, fu.L_name AS Farmer_last,
              bu.F_name AS Buyer_first, bu.L_name AS Buyer_last, p.Name AS Product_name,
              (SELECT IF(m.Removed_at IS NULL, m.Body, 'Message removed') FROM Message m WHERE m.Conversation_id = c.Conversation_id ORDER BY m.Message_id DESC LIMIT 1) AS Last_body,
              (SELECT COUNT(*) FROM Message m WHERE m.Conversation_id = c.Conversation_id AND m.Sender_role <> ? AND m.Read_at IS NULL) AS Unread
       FROM Conversation c
       JOIN Farmer f ON f.Farmer_id = c.Farmer_id JOIN \`User\` fu ON fu.User_id = f.User_id
       JOIN Customer cu ON cu.Customer_id = c.Customer_id JOIN \`User\` bu ON bu.User_id = cu.User_id
       LEFT JOIN Product p ON p.Product_id = c.Product_id
       WHERE ${side === 'Buyer' ? 'c.Customer_id = ?' : 'c.Farmer_id = ?'}
       ORDER BY c.Last_message_at DESC`,
      [side, side === 'Buyer' ? user.customerId : user.farmer.farmerId]);
    res.json({
      side,
      conversations: rows.map(r => ({
        id: r.Conversation_id,
        farmerId: r.Farmer_id,
        // the other person's name
        with: side === 'Buyer' ? (r.Farm_name || `${r.Farmer_first} ${r.Farmer_last}`) : `${r.Buyer_first} ${r.Buyer_last}`,
        withDetail: side === 'Buyer' ? `${r.Farmer_first} ${r.Farmer_last}` : 'Buyer',
        initials: side === 'Buyer' ? `${r.Farmer_first.charAt(0)}${r.Farmer_last.charAt(0)}` : `${r.Buyer_first.charAt(0)}${r.Buyer_last.charAt(0)}`,
        product: r.Product_name || '',
        productId: r.Product_id,
        last: r.Last_body || '',
        when: adminDateTime(r.Age_s),
        unread: Number(r.Unread)
      }))
    });
  } catch (err) {
    next(err);
  }
});

// A buyer opens (or reopens) the chat with a farmer
app.post('/api/conversations', requireSignedIn, async (req, res, next) => {
  try {
    const user = req.user;
    if (!user.customerId) {
      return res.status(403).json({ error: user.farmer ? 'Farmers reply to buyers from the Messages page.' : 'Sign in with a buyer account to message farmers.' });
    }
    const farmerId = Number(req.body.farmerId);
    const productId = Number(req.body.productId) || null;
    const [farm] = await db.query(
      `SELECT f.Farmer_id FROM Farmer f LEFT JOIN RADA_Record r ON r.Farmer_id = f.Farmer_id
       WHERE f.Farmer_id = ? AND COALESCE(r.Verif_status, 'Pending') <> 'Rejected'`, [farmerId]);
    if (!farm.length) return res.status(404).json({ error: 'Farm not found.' });
    if (productId) {
      const [p] = await db.query('SELECT 1 FROM Product WHERE Product_id = ? AND Farmer_id = ?', [productId, farmerId]);
      if (!p.length) return res.status(400).json({ error: 'That product is not from this farm.' });
    }
    await db.query(
      `INSERT INTO Conversation (Customer_id, Farmer_id, Product_id) VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE Product_id = COALESCE(VALUES(Product_id), Product_id)`,
      [user.customerId, farmerId, productId]);
    const [[c]] = await db.query('SELECT Conversation_id FROM Conversation WHERE Customer_id = ? AND Farmer_id = ?', [user.customerId, farmerId]);
    res.status(201).json({ conversationId: c.Conversation_id });
  } catch (err) {
    next(err);
  }
});

// Messages in one chat (and mark the other person's messages as read)
app.get('/api/conversations/:id/messages', requireSignedIn, async (req, res, next) => {
  try {
    const c = await conversationFor(req.user, Number(req.params.id));
    if (!c) return res.status(404).json({ error: 'Conversation not found.' });
    const after = Number(req.query.after) || 0;
    const [rows] = await db.query(
      `SELECT m.Message_id, m.Sender_role, m.Body, TIMESTAMPDIFF(SECOND, m.Created_at, NOW()) AS Age_s, m.Read_at IS NOT NULL AS Seen,
              m.Removed_at IS NOT NULL AS Removed,
              EXISTS (SELECT 1 FROM Message_Report mr WHERE mr.Message_id = m.Message_id AND mr.Reporter_user_id = ?) AS Reported
       FROM Message m WHERE m.Conversation_id = ? AND m.Message_id > ? ORDER BY m.Message_id`, [req.user.id, c.Conversation_id, after]);
    await db.query('UPDATE Message SET Read_at = NOW() WHERE Conversation_id = ? AND Sender_role <> ? AND Read_at IS NULL',
      [c.Conversation_id, c.side]);
    // Messages an admin removed, so an open chat can hide them without reloading
    const [removed] = await db.query('SELECT Message_id FROM Message WHERE Conversation_id = ? AND Removed_at IS NOT NULL', [c.Conversation_id]);
    res.json({
      side: c.side,
      removedIds: removed.map(r => r.Message_id),
      removedText: REMOVED_TEXT,
      messages: rows.map(m => ({
        id: m.Message_id,
        mine: m.Sender_role === c.side,
        body: Number(m.Removed) ? REMOVED_TEXT : m.Body,
        removed: !!Number(m.Removed),
        reported: !!Number(m.Reported),
        when: adminDateTime(m.Age_s),
        seen: !!Number(m.Seen)
      }))
    });
  } catch (err) {
    next(err);
  }
});

app.post('/api/conversations/:id/messages', requireSignedIn, async (req, res, next) => {
  try {
    const c = await conversationFor(req.user, Number(req.params.id));
    if (!c) return res.status(404).json({ error: 'Conversation not found.' });
    const body = (req.body.body || '').toString().trim().slice(0, 2000);
    if (!body) return res.status(400).json({ error: 'Type a message first.' });
    const otherUser = await otherPersonInChat(c);
    if (otherUser && await accountRestriction(otherUser)) {
      return res.status(409).json({ error: 'This account is suspended, so it can\'t receive messages right now.' });
    }
    const [result] = await db.query('INSERT INTO Message (Conversation_id, Sender_role, Body) VALUES (?, ?, ?)', [c.Conversation_id, c.side, body]);
    await db.query('UPDATE Conversation SET Last_message_at = NOW() WHERE Conversation_id = ?', [c.Conversation_id]);
    // Rude words: the message is still sent, but goes to the admins' Community page for review
    const flagged = hasOffensiveWords(body);
    if (flagged) {
      await db.query("INSERT INTO Message_Report (Message_id, Reporter_user_id, Reason) VALUES (?, NULL, 'Offensive language (automatic filter)')", [result.insertId])
        .catch(err => { if (err.code !== 'ER_NO_SUCH_TABLE') throw err; });
    }
    res.status(201).json({ id: result.insertId, flagged });
  } catch (err) {
    next(err);
  }
});


// =========================================
// COMMUNITY SAFETY (chat moderation, suspensions and bans)
// People can report a message they received. Messages with rude words are flagged automatically.
// Admins review reports on admin-pages/admin-community.html: remove the message, dismiss the report,
// and warn, suspend (for a number of days) or ban the account.
// =========================================
const REMOVED_TEXT = 'This message was removed by Agri Connect because it broke the community rules.';
const MESSAGE_REPORT_REASONS = ['Rude or abusive', 'Harassment or threats', 'Spam or scam', 'Asking to pay outside Agri Connect', 'Something else'];
// Common English and Jamaican swear words. The message is still sent; an admin decides what happens.
const OFFENSIVE_WORDS = ['fuck', 'fucking', 'fucker', 'shit', 'bitch', 'bastard', 'asshole', 'arsehole', 'cunt', 'dickhead',
  'motherfucker', 'whore', 'slut', 'retard', 'dumbass', 'bloodclaat', 'bloodclot', 'bumbaclaat', 'bumboclaat',
  'bumbaclot', 'rassclaat', 'rassclot', 'raasclaat', 'pussyclaat', 'pussyhole', 'battyman', 'fassy', 'kiss mi',
  'yuh mumma', 'wutless', 'eediot'];
function hasOffensiveWords(text) {
  const clean = ` ${text.toLowerCase().replace(/[^a-z\s]/g, ' ').replace(/\s+/g, ' ')} `;
  return OFFENSIVE_WORDS.some(word => clean.includes(` ${word} `) || clean.includes(` ${word}s `));
}

// The User_id of the other person in a chat
async function otherPersonInChat(c) {
  const [[row]] = await db.query(
    c.side === 'Buyer'
      ? 'SELECT User_id FROM Farmer WHERE Farmer_id = ?'
      : 'SELECT User_id FROM Customer WHERE Customer_id = ?',
    [c.side === 'Buyer' ? c.Farmer_id : c.Customer_id]);
  return row ? row.User_id : null;
}

// A buyer or farmer reports a message they received
app.post('/api/messages/:id/report', requireSignedIn, async (req, res, next) => {
  try {
    const messageId = Number(req.params.id);
    const [[m]] = await db.query('SELECT Message_id, Conversation_id, Sender_role FROM Message WHERE Message_id = ?', [messageId]);
    const c = m ? await conversationFor(req.user, m.Conversation_id) : null;
    if (!m || !c) return res.status(404).json({ error: 'Message not found.' });
    if (m.Sender_role === c.side) return res.status(400).json({ error: 'You can only report messages you received.' });
    const reason = MESSAGE_REPORT_REASONS.includes(req.body.reason) ? req.body.reason : null;
    if (!reason) return res.status(400).json({ error: 'Choose a reason.', reasons: MESSAGE_REPORT_REASONS });
    const note = (req.body.note || '').toString().trim().slice(0, 500) || null;
    const [already] = await db.query('SELECT 1 FROM Message_Report WHERE Message_id = ? AND Reporter_user_id = ?', [messageId, req.user.id]);
    if (!already.length) {
      await db.query('INSERT INTO Message_Report (Message_id, Reporter_user_id, Reason, Note) VALUES (?, ?, ?, ?)', [messageId, req.user.id, reason, note]);
    }
    res.status(201).json({ ok: true });
  } catch (err) {
    next(err);
  }
});
app.get('/api/messages/report-reasons', (req, res) => res.json({ reasons: MESSAGE_REPORT_REASONS }));

// ---- Admin: reported messages ----
function accountSummary(row, prefix) {
  return {
    id: row[`${prefix}_id`],
    name: `${row[`${prefix}_first`]} ${row[`${prefix}_last`]}`,
    status: row[`${prefix}_status`]
  };
}

app.get('/api/admin/moderation', adminOnly('community'), async (req, res, next) => {
  try {
    const status = ['Open', 'Removed', 'Dismissed'].includes(req.query.status) ? req.query.status : 'Open';
    const [rows] = await db.query(
      `SELECT mr.Report_id, mr.Reason, mr.Note, mr.Status, mr.Reporter_user_id, TIMESTAMPDIFF(SECOND, mr.Created_at, NOW()) AS Age_s,
              m.Message_id, m.Body, m.Sender_role, m.Conversation_id, m.Removed_at IS NOT NULL AS Removed,
              TIMESTAMPDIFF(SECOND, m.Created_at, NOW()) AS Sent_s,
              bu.User_id AS Buyer_id, bu.F_name AS Buyer_first, bu.L_name AS Buyer_last, bu.Account_status AS Buyer_status,
              fu.User_id AS Farmer_id, fu.F_name AS Farmer_first, fu.L_name AS Farmer_last, fu.Account_status AS Farmer_status,
              f.Farm_name, ru.F_name AS Reporter_first, ru.L_name AS Reporter_last
       FROM Message_Report mr JOIN Message m ON m.Message_id = mr.Message_id
       JOIN Conversation c ON c.Conversation_id = m.Conversation_id
       JOIN Customer cu ON cu.Customer_id = c.Customer_id JOIN \`User\` bu ON bu.User_id = cu.User_id
       JOIN Farmer f ON f.Farmer_id = c.Farmer_id JOIN \`User\` fu ON fu.User_id = f.User_id
       LEFT JOIN \`User\` ru ON ru.User_id = mr.Reporter_user_id
       WHERE mr.Status = ? ORDER BY mr.Report_id ${status === 'Open' ? 'ASC' : 'DESC'} LIMIT 100`, [status]);
    const [[counts]] = await db.query(
      `SELECT SUM(Status = 'Open') AS Open, SUM(Status = 'Removed') AS Removed, SUM(Status = 'Dismissed') AS Dismissed FROM Message_Report`);
    // How many times each sender has been reported before (to spot repeat offenders)
    const priorFor = {};
    if (rows.length) {
      const [prior] = await db.query(
        `SELECT IF(m.Sender_role = 'Buyer', cu.User_id, f.User_id) AS Sender_id, COUNT(DISTINCT m.Message_id) AS N
         FROM Message_Report mr JOIN Message m ON m.Message_id = mr.Message_id
         JOIN Conversation c ON c.Conversation_id = m.Conversation_id
         JOIN Customer cu ON cu.Customer_id = c.Customer_id JOIN Farmer f ON f.Farmer_id = c.Farmer_id
         WHERE mr.Status <> 'Dismissed' GROUP BY Sender_id`);
      prior.forEach(p => { priorFor[p.Sender_id] = Number(p.N); });
    }
    res.json({
      counts: { Open: Number(counts.Open || 0), Removed: Number(counts.Removed || 0), Dismissed: Number(counts.Dismissed || 0) },
      reports: rows.map(r => {
        const buyer = accountSummary(r, 'Buyer');
        const farmer = { ...accountSummary(r, 'Farmer'), farm: r.Farm_name || '' };
        const sender = r.Sender_role === 'Buyer' ? { ...buyer, role: 'Buyer' } : { ...farmer, role: 'Farmer' };
        const receiver = r.Sender_role === 'Buyer' ? { ...farmer, role: 'Farmer' } : { ...buyer, role: 'Buyer' };
        return {
          id: r.Report_id,
          reason: r.Reason,
          note: r.Note || '',
          status: r.Status,
          automatic: r.Reporter_user_id == null,
          reporter: r.Reporter_user_id == null ? 'Automatic word filter' : `${r.Reporter_first} ${r.Reporter_last}`,
          reported: adminDateTime(r.Age_s),
          message: { id: r.Message_id, body: r.Body, sent: adminDateTime(r.Sent_s), removed: !!Number(r.Removed), conversationId: r.Conversation_id },
          sender: { ...sender, reports: priorFor[sender.id] || 0 },
          receiver
        };
      })
    });
  } catch (err) {
    if (err.code === 'ER_NO_SUCH_TABLE' || err.code === 'ER_BAD_FIELD_ERROR') return res.status(503).json({ error: 'The database needs updating: run "npm run update-database", then restart the server.' });
    next(err);
  }
});

// The whole chat, so the admin can see what led up to a reported message
app.get('/api/admin/conversations/:id', adminOnly('community'), async (req, res, next) => {
  try {
    const [[c]] = await db.query(
      `SELECT c.Conversation_id, bu.F_name AS B_first, bu.L_name AS B_last, fu.F_name AS F_first, fu.L_name AS F_last, f.Farm_name
       FROM Conversation c JOIN Customer cu ON cu.Customer_id = c.Customer_id JOIN \`User\` bu ON bu.User_id = cu.User_id
       JOIN Farmer f ON f.Farmer_id = c.Farmer_id JOIN \`User\` fu ON fu.User_id = f.User_id WHERE c.Conversation_id = ?`, [Number(req.params.id)]);
    if (!c) return res.status(404).json({ error: 'Conversation not found.' });
    const [messages] = await db.query(
      `SELECT m.Message_id, m.Sender_role, m.Body, m.Removed_at IS NOT NULL AS Removed, TIMESTAMPDIFF(SECOND, m.Created_at, NOW()) AS Age_s,
              (SELECT COUNT(*) FROM Message_Report mr WHERE mr.Message_id = m.Message_id) AS Reports
       FROM Message m WHERE m.Conversation_id = ? ORDER BY m.Message_id`, [c.Conversation_id]);
    res.json({
      buyer: `${c.B_first} ${c.B_last}`,
      farmer: `${c.F_first} ${c.F_last}${c.Farm_name ? ` (${c.Farm_name})` : ''}`,
      messages: messages.map(m => ({
        id: m.Message_id, from: m.Sender_role, body: m.Body, removed: !!Number(m.Removed),
        when: adminDateTime(m.Age_s), reports: Number(m.Reports)
      }))
    });
  } catch (err) {
    next(err);
  }
});

app.post('/api/admin/moderation/:id/:action', adminOnly('community'), async (req, res, next) => {
  try {
    const action = req.params.action;
    if (!['remove', 'dismiss', 'restore'].includes(action)) return res.status(404).json({ error: 'Unknown action.' });
    const [[r]] = await db.query('SELECT Report_id, Message_id, Status FROM Message_Report WHERE Report_id = ?', [Number(req.params.id)]);
    if (!r) return res.status(404).json({ error: 'Report not found.' });
    const adminId = req.user.admin.adminId;
    if (action === 'remove') {
      await db.query('UPDATE Message SET Removed_at = NOW(), Removed_by = ? WHERE Message_id = ? AND Removed_at IS NULL', [adminId, r.Message_id]);
      // Every open report about this message is closed with it
      await db.query("UPDATE Message_Report SET Status = 'Removed', Handled_by = ?, Handled_at = NOW() WHERE Message_id = ? AND Status = 'Open'", [adminId, r.Message_id]);
    } else if (action === 'dismiss') {
      await db.query("UPDATE Message_Report SET Status = 'Dismissed', Handled_by = ?, Handled_at = NOW() WHERE Message_id = ? AND Status = 'Open'", [adminId, r.Message_id]);
    } else {
      // Put a removed message back (removed by mistake)
      await db.query('UPDATE Message SET Removed_at = NULL, Removed_by = NULL WHERE Message_id = ?', [r.Message_id]);
      await db.query("UPDATE Message_Report SET Status = 'Dismissed', Handled_by = ?, Handled_at = NOW() WHERE Message_id = ? AND Status = 'Removed'", [adminId, r.Message_id]);
    }
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// ---- Admin: accounts (suspend, ban, reinstate) ----
app.get('/api/admin/users', adminOnly('community'), async (req, res, next) => {
  try {
    const q = (req.query.q || '').toString().trim().slice(0, 100);
    const status = ['Active', 'Suspended', 'Banned'].includes(req.query.status) ? req.query.status : '';
    const where = ['u.Role <> \'Admin\''];
    const params = [];
    if (q) {
      where.push("(CONCAT(u.F_name, ' ', u.L_name) LIKE ? OR u.Email LIKE ? OR f.Farm_name LIKE ? OR u.Phone_num LIKE ?)");
      params.push(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`);
    }
    if (status === 'Active') {
      where.push(ACTIVE_ACCOUNT_SQL);
    } else if (status) {
      where.push(`u.Account_status = ? AND NOT ${ACTIVE_ACCOUNT_SQL}`);
      params.push(status);
    }
    const [rows] = await db.query(
      `SELECT u.User_id, u.F_name, u.L_name, u.Email, u.Phone_num, u.Role, u.Account_status, u.Restriction_reason,
              TIMESTAMPDIFF(SECOND, NOW(), u.Suspended_until) AS Left_s, f.Farm_name,
              (SELECT COUNT(DISTINCT m.Message_id) FROM Message_Report mr JOIN Message m ON m.Message_id = mr.Message_id
                 JOIN Conversation c ON c.Conversation_id = m.Conversation_id
                 LEFT JOIN Customer cu ON cu.Customer_id = c.Customer_id LEFT JOIN Farmer ff ON ff.Farmer_id = c.Farmer_id
               WHERE mr.Status <> 'Dismissed' AND ((m.Sender_role = 'Buyer' AND cu.User_id = u.User_id) OR (m.Sender_role = 'Farmer' AND ff.User_id = u.User_id))) AS Reports
       FROM \`User\` u LEFT JOIN Farmer f ON f.User_id = u.User_id
       WHERE ${where.join(' AND ')}
       ORDER BY (u.Account_status <> 'Active') DESC, Reports DESC, u.User_id DESC LIMIT 100`, params);
    const [history] = rows.length ? await db.query(
      `SELECT a.User_id, a.Action, a.Reason, TIMESTAMPDIFF(SECOND, a.Created_at, NOW()) AS Age_s,
              TIMESTAMPDIFF(SECOND, NOW(), a.Until) AS Until_s, au.F_name, au.L_name
       FROM Account_Action a LEFT JOIN Admin ad ON ad.Admin_id = a.Admin_id LEFT JOIN \`User\` au ON au.User_id = ad.User_id
       WHERE a.User_id IN (?) ORDER BY a.Action_id DESC`, [rows.map(r => r.User_id)]) : [[]];
    const [[counts]] = await db.query(
      `SELECT SUM(u.Account_status = 'Banned') AS Banned,
              SUM(u.Account_status = 'Suspended' AND u.Suspended_until > NOW()) AS Suspended
       FROM \`User\` u WHERE u.Role <> 'Admin'`);
    res.json({
      counts: { suspended: Number(counts.Suspended || 0), banned: Number(counts.Banned || 0) },
      users: rows.map(r => {
        const expired = r.Account_status === 'Suspended' && !(Number(r.Left_s) > 0);
        const state = expired ? 'Active' : r.Account_status;
        return {
          id: r.User_id,
          name: `${r.F_name} ${r.L_name}`,
          email: r.Email,
          phone: r.Phone_num || '',
          role: r.Role === 'Customer' ? 'Buyer' : r.Role,
          farm: r.Farm_name || '',
          status: state,
          until: state === 'Suspended' ? jamaicaLabel(new Date(Date.now() + Number(r.Left_s) * 1000), { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true }) : '',
          reason: state === 'Active' ? '' : (r.Restriction_reason || ''),
          reports: Number(r.Reports),
          history: history.filter(h => h.User_id === r.User_id).slice(0, 10).map(h => ({
            action: h.Action,
            reason: h.Reason || '',
            when: adminDateTime(h.Age_s),
            by: h.F_name ? `${h.F_name} ${h.L_name}` : 'An admin',
            until: h.Until_s == null ? '' : jamaicaLabel(new Date(Date.now() + Number(h.Until_s) * 1000), SHORT_DATE)
          }))
        };
      })
    });
  } catch (err) {
    if (err.code === 'ER_NO_SUCH_TABLE' || err.code === 'ER_BAD_FIELD_ERROR') return res.status(503).json({ error: 'The database needs updating: run "npm run update-database", then restart the server.' });
    next(err);
  }
});

// action: warn | suspend (days 1-365) | ban | reinstate
app.post('/api/admin/users/:id/restrict', adminOnly('community'), async (req, res, next) => {
  try {
    const userId = Number(req.params.id);
    const action = req.body.action;
    const reason = (req.body.reason || '').toString().trim().slice(0, 500);
    if (!['warn', 'suspend', 'ban', 'reinstate'].includes(action)) return res.status(400).json({ error: 'Choose what to do.' });
    const [[u]] = await db.query('SELECT User_id, Role, F_name, L_name FROM `User` WHERE User_id = ?', [userId]);
    if (!u) return res.status(404).json({ error: 'Account not found.' });
    if (u.Role === 'Admin') return res.status(409).json({ error: 'Admin accounts are managed in Settings → Team.' });
    if (action !== 'reinstate' && reason.length < 5) return res.status(400).json({ error: 'Write the reason. The person sees it when they try to sign in.', fields: ['reason'] });
    const adminId = req.user.admin.adminId;
    const name = `${u.F_name} ${u.L_name}`;
    if (action === 'suspend') {
      const days = Number(req.body.days);
      if (!Number.isInteger(days) || days < 1 || days > 365) return res.status(400).json({ error: 'Choose how many days (1 to 365).', fields: ['days'] });
      await db.query("UPDATE `User` SET Account_status = 'Suspended', Suspended_until = NOW() + INTERVAL ? DAY, Restriction_reason = ? WHERE User_id = ?", [days, reason, userId]);
      await db.query("INSERT INTO Account_Action (User_id, Action, Until, Reason, Admin_id) VALUES (?, 'Suspended', NOW() + INTERVAL ? DAY, ?, ?)", [userId, days, reason, adminId]);
      return res.json({ ok: true, message: `${name} is suspended for ${days} day${days === 1 ? '' : 's'}. They've been signed out.` });
    }
    if (action === 'ban') {
      await db.query("UPDATE `User` SET Account_status = 'Banned', Suspended_until = NULL, Restriction_reason = ? WHERE User_id = ?", [reason, userId]);
      await db.query("INSERT INTO Account_Action (User_id, Action, Reason, Admin_id) VALUES (?, 'Banned', ?, ?)", [userId, reason, adminId]);
      return res.json({ ok: true, message: `${name} is banned. They've been signed out and can't sign in again.` });
    }
    if (action === 'reinstate') {
      await db.query("UPDATE `User` SET Account_status = 'Active', Suspended_until = NULL, Restriction_reason = NULL WHERE User_id = ?", [userId]);
      await db.query("INSERT INTO Account_Action (User_id, Action, Reason, Admin_id) VALUES (?, 'Reinstated', ?, ?)", [userId, reason || null, adminId]);
      return res.json({ ok: true, message: `${name}'s account works again.` });
    }
    // warn: recorded on the account's history (shown here, so the next admin sees it)
    await db.query("INSERT INTO Account_Action (User_id, Action, Reason, Admin_id) VALUES (?, 'Warned', ?, ?)", [userId, reason, adminId]);
    res.json({ ok: true, message: `A warning was added to ${name}'s record.` });
  } catch (err) {
    next(err);
  }
});

// =========================================
// ROUTES: FORGOT PASSWORD (forgot-password.html)
// The site can't send emails yet, so a person asks for help and an admin
// checks who they are (by phone), then sets a temporary password.
// They must choose a new password the next time they sign in.
// =========================================
const digitsOnly = value => (value || '').toString().replace(/\D/g, '');

app.post('/api/auth/forgot', async (req, res, next) => {
  try {
    const email = (req.body.email || '').toString().trim().toLowerCase().slice(0, 100);
    const phone = (req.body.phone || '').toString().trim().slice(0, 20);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'Enter the email address on your account.', fields: ['email'] });
    if (digitsOnly(phone).length < 7) return res.status(400).json({ error: 'Enter the phone number on your account, so our team can call you.', fields: ['phone'] });

    const [users] = await db.query('SELECT User_id FROM `User` WHERE Email = ?', [email]);
    if (users.length) {
      const [open] = await db.query("SELECT 1 FROM Password_Reset_Request WHERE User_id = ? AND Status = 'Pending'", [users[0].User_id]);
      if (!open.length) {
        await db.query('INSERT INTO Password_Reset_Request (User_id, Phone_given) VALUES (?, ?)', [users[0].User_id, phone]);
      }
    }
    // Same answer whether or not the email has an account, so nobody can use this page to find out who is signed up
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// A temporary password that meets the site's password rule
function temporaryPassword() {
  const letters = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ';
  let middle = '';
  for (let i = 0; i < 6; i++) middle += letters[crypto.randomInt(letters.length)];
  return `Agri-${middle}${crypto.randomInt(10, 100)}!`;
}

app.get('/api/admin/password-resets', adminOnly('overview'), async (req, res, next) => {
  try {
    const [rows] = await db.query(
      `SELECT r.Request_id, r.Phone_given, TIMESTAMPDIFF(SECOND, r.Created_at, NOW()) AS Age_s,
              u.User_id, u.F_name, u.L_name, u.Email, u.Phone_num, u.Role
       FROM Password_Reset_Request r JOIN \`User\` u ON u.User_id = r.User_id
       WHERE r.Status = 'Pending' ORDER BY r.Request_id`);
    res.json({
      requests: rows.map(r => {
        const given = digitsOnly(r.Phone_given);
        const onFile = digitsOnly(r.Phone_num);
        return {
          id: r.Request_id,
          name: `${r.F_name} ${r.L_name}`,
          email: r.Email,
          role: r.Role === 'Customer' ? 'Buyer' : r.Role,
          phoneGiven: r.Phone_given || '',
          phoneOnFile: r.Phone_num || 'none on file',
          // compare the last 7 digits, so "876-555-1111" and "(876) 5551111" match
          phoneMatches: !!onFile && given.slice(-7) === onFile.slice(-7),
          requested: adminDateTime(r.Age_s)
        };
      })
    });
  } catch (err) {
    next(err);
  }
});

app.post('/api/admin/password-resets/:id/reset', adminOnly('overview'), async (req, res, next) => {
  try {
    const [rows] = await db.query(
      `SELECT r.Request_id, r.Status, u.User_id, u.Role, u.F_name, u.L_name, u.Phone_num
       FROM Password_Reset_Request r JOIN \`User\` u ON u.User_id = r.User_id WHERE r.Request_id = ?`, [Number(req.params.id)]);
    const r = rows[0];
    if (!r) return res.status(404).json({ error: 'Request not found.' });
    if (r.Status !== 'Pending') return res.status(409).json({ error: 'This request was already handled.' });
    if (r.Role === 'Admin' && req.user.admin.accessLevel !== 'Full') {
      return res.status(403).json({ error: 'Only a Full admin can reset another admin\'s password.' });
    }
    const password = temporaryPassword();
    await db.query('UPDATE `User` SET Password_hash = ?, Must_change_password = 1 WHERE User_id = ?', [await bcrypt.hash(password, 10), r.User_id]);
    await db.query("UPDATE Password_Reset_Request SET Status = 'Completed', Handled_at = NOW(), Handled_by = ? WHERE Request_id = ?",
      [req.user.admin.adminId, r.Request_id]);
    // Shown to the admin once, to read out on the phone. It is never stored in plain text.
    res.json({ name: `${r.F_name} ${r.L_name}`, phone: r.Phone_num || '', temporaryPassword: password });
  } catch (err) {
    next(err);
  }
});

app.post('/api/admin/password-resets/:id/dismiss', adminOnly('overview'), async (req, res, next) => {
  try {
    const [result] = await db.query(
      "UPDATE Password_Reset_Request SET Status = 'Dismissed', Handled_at = NOW(), Handled_by = ? WHERE Request_id = ? AND Status = 'Pending'",
      [req.user.admin.adminId, Number(req.params.id)]);
    if (!result.affectedRows) return res.status(404).json({ error: 'Request not found or already handled.' });
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});


// =========================================
// ROUTES: FARMER PAYOUTS (payouts.html)
// Earnings come from the farmer's own items in each order (minus any refund
// decided in a dispute). An order's earnings become available once it is
// delivered and has no open problem report. Farmers connect a Stripe account and
// request a payout; an admin sends it through Stripe from the admin Orders page.
// Cash pickup orders aren't included: the farmer was paid in cash.
// =========================================
const payoutRef = id => `PO-${String(id).padStart(4, '0')}`;
// Agri Connect keeps 10% of what the farmer sells when the buyer pays by card through Stripe.
// Cash pickup orders are paid to the farmer in person, so there's no fee.
const PLATFORM_FEE_RATE = 0.10;

function requireFarmerAccount(req, res, next) {
  requireSignedIn(req, res, () => {
    if (!req.user.farmer) return res.status(403).json({ error: 'Only farmer accounts have payouts.' });
    next();
  });
}

// Every order with this farmer's items, and what the farmer earns from each
async function farmerEarnings(farmerId) {
  const [rows] = await db.query(
    `SELECT o.Order_id, o.Status, TIMESTAMPDIFF(SECOND, o.Order_date, NOW()) AS Age_s,
            u.F_name, u.L_name,
            SUM(IF(p.Farmer_id = ?, oi.Quantity * oi.Order_price, 0)) AS Mine,
            SUM(oi.Quantity * oi.Order_price) AS All_items,
            (SELECT d.Status FROM Dispute d WHERE d.Order_id = o.Order_id ORDER BY d.Dispute_id DESC LIMIT 1) AS Case_status,
            (SELECT COALESCE(SUM(d.Refund_amount), 0) FROM Dispute d WHERE d.Order_id = o.Order_id AND d.Status = 'Resolved') AS Refunded,
            (SELECT pi.Payout_id FROM Payout_Item pi JOIN Payout po ON po.Payout_id = pi.Payout_id
              WHERE pi.Order_id = o.Order_id AND po.Farmer_id = ? AND po.Status <> 'Cancelled' LIMIT 1) AS Payout_id
     FROM \`Order\` o
     JOIN Order_Item oi ON oi.Order_id = o.Order_id
     JOIN Product p ON p.Product_id = oi.Product_id
     JOIN Customer c ON c.Customer_id = o.Customer_id JOIN \`User\` u ON u.User_id = c.User_id
     WHERE o.Status NOT IN ('Cancelled', 'Awaiting payment')
       AND NOT EXISTS (SELECT 1 FROM Payment pm WHERE pm.Order_id = o.Order_id AND pm.Payment_method = 'Cash')
     GROUP BY o.Order_id, o.Status, o.Order_date, u.F_name, u.L_name
     HAVING Mine > 0
     ORDER BY o.Order_id DESC`, [farmerId, farmerId]);
  return rows.map(r => {
    const mine = Number(r.Mine);
    // A refund is shared between the farms in the order by their share of the items
    const refundShare = Math.min(mine, Number(r.Refunded) * (mine / Number(r.All_items || mine)));
    const sold = mine - refundShare;
    const fee = Math.round(sold * PLATFORM_FEE_RATE * 100) / 100;
    const amount = Math.round((sold - fee) * 100) / 100;
    const openCase = r.Case_status && r.Case_status !== 'Resolved';
    let state;
    if (r.Payout_id) state = 'In payout';
    else if (r.Status === 'Delivered' && !openCase) state = 'Available';
    else state = 'Pending';
    const reason = openCase ? 'Problem reported · on hold' : {
      Pending: 'Needs your confirmation', Confirmed: 'Confirmed · not delivered yet', Shipped: 'On its way to the buyer', Delivered: 'Delivered'
    }[r.Status];
    return {
      orderId: r.Order_id, number: orderNumber(r.Order_id), buyer: `${r.F_name} ${r.L_name}`, date: adminDate(r.Age_s),
      amount, sold: Math.round(sold * 100) / 100, fee, refunded: Math.round(refundShare * 100) / 100, state, reason, payoutId: r.Payout_id || null
    };
  }).filter(o => o.amount > 0);
}

app.get('/api/farmer/payouts', requireFarmerAccount, async (req, res, next) => {
  try {
    const farmerId = req.user.farmer.farmerId;
    const earnings = await farmerEarnings(farmerId);
    const payoutAccount = await farmerStripeAccount(farmerId);
    const [payouts] = await db.query(
      `SELECT po.Payout_id, po.Amount, po.Status, TIMESTAMPDIFF(SECOND, po.Requested_at, NOW()) AS Age_s,
              TIMESTAMPDIFF(SECOND, po.Paid_at, NOW()) AS Paid_s, COUNT(pi.Order_id) AS Orders
       FROM Payout po LEFT JOIN Payout_Item pi ON pi.Payout_id = po.Payout_id
       WHERE po.Farmer_id = ? GROUP BY po.Payout_id ORDER BY po.Payout_id DESC LIMIT 20`, [farmerId]);
    const [[paidMonth]] = await db.query(
      `SELECT COALESCE(SUM(Amount), 0) AS Total, COUNT(*) AS N FROM Payout
       WHERE Farmer_id = ? AND Status = 'Paid' AND TIMESTAMPDIFF(SECOND, Paid_at, NOW()) BETWEEN ? AND ?`,
      [farmerId, ...thisMonthAges()]);

    const sum = list => Math.round(list.reduce((t, o) => t + o.amount, 0) * 100) / 100;
    const available = earnings.filter(o => o.state === 'Available');
    const pending = earnings.filter(o => o.state === 'Pending');
    res.json({
      farm: { name: req.user.farmer.farmName, parish: req.user.farmer.farmParish, verified: req.user.farmer.verified },
      stats: {
        available: sum(available), availableOrders: available.length,
        pending: sum(pending), pendingOrders: pending.length,
        paidThisMonth: Number(paidMonth.Total), paidThisMonthCount: Number(paidMonth.N),
        month: jamaicaLabel(new Date(), { month: 'long' })
      },
      stripe: payoutAccount,
      platformFeeRate: PLATFORM_FEE_RATE,
      openRequest: payouts.some(p => p.Status === 'Requested'),
      payouts: payouts.map(p => ({
        id: p.Payout_id, reference: payoutRef(p.Payout_id), amount: Number(p.Amount), status: p.Status, orders: Number(p.Orders),
        requested: adminDate(p.Age_s), paid: p.Paid_s == null ? '' : adminDate(p.Paid_s),
        items: earnings.filter(o => o.payoutId === p.Payout_id).map(o => ({ number: o.number, buyer: o.buyer, amount: o.amount }))
      })),
      available: available.slice(0, 10),
      pending: pending.slice(0, 10)
    });
  } catch (err) {
    next(err);
  }
});

// ---- Stripe payout account (Stripe Connect, test mode) ----
// Each farmer gets their own Stripe account. They add their bank details on Stripe's page,
// so this site never sees or stores bank account numbers.
async function farmerStripeAccount(farmerId) {
  const [[row]] = await db.query('SELECT Stripe_account_id FROM Farmer WHERE Farmer_id = ?', [farmerId]);
  const id = row && row.Stripe_account_id;
  if (!stripe) return { available: false, connected: false, ready: false };
  if (!id) return { available: true, connected: false, ready: false };
  try {
    const acct = await stripe.accounts.retrieve(id);
    const caps = acct.capabilities || {};
    const ready = caps.transfers === 'active' || caps.stripe_balance_stripe_transfers === 'active' ||
      (!!acct.details_submitted && !!acct.payouts_enabled);
    return {
      available: true,
      connected: true,
      ready,
      detailsSubmitted: !!acct.details_submitted,
      payoutsEnabled: !!acct.payouts_enabled,
      email: acct.email || '',
      account: `…${id.slice(-6)}`
    };
  } catch (err) {
    // The account was made with different Stripe keys (another group member's), so start again
    if (err.code === 'account_invalid' || err.statusCode === 403 || err.code === 'resource_missing') {
      await db.query('UPDATE Farmer SET Stripe_account_id = NULL WHERE Farmer_id = ?', [farmerId]);
      return { available: true, connected: false, ready: false };
    }
    return { available: true, connected: true, ready: false, error: stripeProblem(err, 'Could not check your Stripe account.') };
  }
}

// Calls to Stripe's newer v2 API (JSON). The installed Stripe library only covers v1,
// and Stripe says v1 endpoints (account links, login links, transfers) work with v2 accounts.
const STRIPE_V2_VERSION = '2026-11-18.endive';

// The country of the Agri Connect Stripe account (farmers' Stripe accounts are made in the same country)
let platformCountryCache = null;
async function platformCountry() {
  if (!platformCountryCache) {
    const me = await stripe.accounts.retrieve();
    platformCountryCache = me.country || 'US';
  }
  return platformCountryCache;
}
function stripeV2(method, apiPath, body) {
  return new Promise((resolve, reject) => {
    const base = new URL(process.env.STRIPE_API_HOST || 'https://api.stripe.com');
    const lib = base.protocol === 'http:' ? require('http') : require('https');
    const data = body ? JSON.stringify(body) : '';
    const request = lib.request({
      hostname: base.hostname,
      port: base.port || undefined,
      path: apiPath,
      method,
      headers: {
        Authorization: `Bearer ${STRIPE_SECRET}`,
        'Stripe-Version': STRIPE_V2_VERSION,
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(data)
      }
    }, response => {
      let raw = '';
      response.on('data', chunk => { raw += chunk; });
      response.on('end', () => {
        let out = {};
        try { out = JSON.parse(raw); } catch (err) { /* not JSON */ }
        if (response.statusCode >= 400) {
          const err = new Error((out.error && out.error.message) || `Stripe returned ${response.statusCode}`);
          err.type = response.statusCode === 401 ? 'StripeAuthenticationError' : 'StripeInvalidRequestError';
          err.statusCode = response.statusCode;
          err.code = out.error && out.error.code;
          return reject(err);
        }
        resolve(out);
      });
    });
    request.setTimeout(20000, () => request.destroy(new Error('Stripe took too long to answer.')));
    request.on('error', err => reject(Object.assign(err, { type: 'StripeConnectionError' })));
    request.end(data);
  });
}

// "Connect with Stripe" / "Finish setting up": opens Stripe's sign-up page for this farmer
app.post('/api/farmer/stripe/connect', requireFarmerAccount, async (req, res, next) => {
  try {
    if (!stripe) return res.status(503).json({ error: 'Payouts aren\'t available right now. Please try again later.' });
    const farmerId = req.user.farmer.farmerId;
    let [[row]] = await db.query('SELECT Stripe_account_id FROM Farmer WHERE Farmer_id = ?', [farmerId]);
    let accountId = row && row.Stripe_account_id;
    try {
      if (!accountId) {
        // Stripe now only lets new platforms create connected accounts with Accounts v2.
        // The account is a "recipient": it can receive transfers from Agri Connect.
        const acct = await stripeV2('POST', '/v2/core/accounts', {
          display_name: req.user.farmer.farmName || `${req.user.firstName} ${req.user.lastName}`,
          contact_email: req.user.email,
          identity: { country: await platformCountry() },   // same country as the Agri Connect Stripe account
          dashboard: 'express',
          defaults: { responsibilities: { fees_collector: 'application', losses_collector: 'application' } },
          configuration: { recipient: { capabilities: { stripe_balance: { stripe_transfers: { requested: true } } } } },
          metadata: { farmerId: String(farmerId) }
        });
        accountId = acct.id;
        await db.query('UPDATE Farmer SET Stripe_account_id = ? WHERE Farmer_id = ?', [accountId, farmerId]);
      }
      const link = await stripe.accountLinks.create({
        account: accountId,
        type: 'account_onboarding',
        refresh_url: `${siteAddress(req)}/payouts.html?stripe=retry`,
        return_url: `${siteAddress(req)}/payouts.html?stripe=done`
      });
      res.json({ url: link.url });
    } catch (err) {
      console.error('Stripe Connect failed:', err.type || '', err.message);
      const hint = /signed up for Connect/i.test(err.message || '')
        ? ' In the Stripe dashboard, open "Connect" and click "Get started" once, then try again.' : '';
      res.status(502).json({ error: stripeProblem(err, 'Could not open Stripe.') + hint });
    }
  } catch (err) {
    next(err);
  }
});

// "Open Stripe dashboard": where the farmer sees their payouts and bank account
app.post('/api/farmer/stripe/dashboard', requireFarmerAccount, async (req, res, next) => {
  try {
    if (!stripe) return res.status(503).json({ error: 'Payouts aren\'t available right now. Please try again later.' });
    const [[row]] = await db.query('SELECT Stripe_account_id FROM Farmer WHERE Farmer_id = ?', [req.user.farmer.farmerId]);
    if (!row || !row.Stripe_account_id) return res.status(409).json({ error: 'Connect with Stripe first.' });
    try {
      const link = await stripe.accounts.createLoginLink(row.Stripe_account_id);
      res.json({ url: link.url });
    } catch (err) {
      res.status(502).json({ error: stripeProblem(err, 'Could not open your Stripe dashboard.') });
    }
  } catch (err) {
    next(err);
  }
});

// Ask for everything that's available to be paid out
app.post('/api/farmer/payouts/request', requireFarmerAccount, async (req, res, next) => {
  const farmerId = req.user.farmer.farmerId;
  let conn;
  try {
    const account = await farmerStripeAccount(farmerId);
    if (!account.ready) return res.status(409).json({ error: 'Connect your Stripe account first (and finish Stripe\'s set-up), so we know where to send the money.' });
    const [open] = await db.query("SELECT 1 FROM Payout WHERE Farmer_id = ? AND Status = 'Requested'", [farmerId]);
    if (open.length) return res.status(409).json({ error: 'You already have a payout request being processed.' });
    const available = (await farmerEarnings(farmerId)).filter(o => o.state === 'Available');
    const total = Math.round(available.reduce((t, o) => t + o.amount, 0) * 100) / 100;
    if (!available.length || total <= 0) return res.status(409).json({ error: 'There is nothing to pay out yet. Earnings become available once orders are delivered.' });

    conn = await db.getConnection();
    await conn.beginTransaction();
    const [payout] = await conn.query('INSERT INTO Payout (Farmer_id, Amount) VALUES (?, ?)', [farmerId, total]);
    for (const o of available) {
      await conn.query('INSERT INTO Payout_Item (Payout_id, Order_id, Amount) VALUES (?, ?, ?)', [payout.insertId, o.orderId, o.amount]);
    }
    await conn.commit();
    res.status(201).json({ reference: payoutRef(payout.insertId), amount: total, orders: available.length });
  } catch (err) {
    if (conn) await conn.rollback().catch(() => {});
    next(err);
  } finally {
    if (conn) conn.release();
  }
});

// ---- Admin side (admin Orders page) ----
app.get('/api/admin/payouts', adminOnly('orders'), async (req, res, next) => {
  try {
    const status = ['Requested', 'Paid', 'Cancelled'].includes(req.query.status) ? req.query.status : 'Requested';
    const [rows] = await db.query(
      `SELECT po.Payout_id, po.Amount, po.Status, TIMESTAMPDIFF(SECOND, po.Requested_at, NOW()) AS Age_s,
              TIMESTAMPDIFF(SECOND, po.Paid_at, NOW()) AS Paid_s, f.Farm_name, u.F_name, u.L_name, u.Phone_num,
              f.Stripe_account_id, po.Stripe_transfers, po.Note,
              (SELECT COUNT(*) FROM Payout_Item pi WHERE pi.Payout_id = po.Payout_id) AS Orders
       FROM Payout po JOIN Farmer f ON f.Farmer_id = po.Farmer_id JOIN \`User\` u ON u.User_id = f.User_id
       WHERE po.Status = ? ORDER BY po.Payout_id ${status === 'Requested' ? 'ASC' : 'DESC'} LIMIT 50`, [status]);
    res.json({
      payouts: rows.map(r => ({
        id: r.Payout_id, reference: payoutRef(r.Payout_id), amount: Number(r.Amount), status: r.Status, orders: Number(r.Orders),
        farm: r.Farm_name, farmer: `${r.F_name} ${r.L_name}`, phone: r.Phone_num || '',
        bank: r.Stripe_account_id ? `Stripe account …${r.Stripe_account_id.slice(-6)}` : 'No Stripe account',
        transfers: r.Stripe_transfers || '',
        note: r.Note || '',
        requested: adminDate(r.Age_s), paid: r.Paid_s == null ? '' : adminDate(r.Paid_s)
      }))
    });
  } catch (err) {
    next(err);
  }
});

// Send a payout through Stripe: one transfer per order, taken from that order's card payment
// (so it works even while Stripe is still settling the buyer's money).
async function sendPayoutWithStripe(payoutId) {
  const [[po]] = await db.query(
    `SELECT po.Payout_id, po.Status, po.Stripe_transfers, f.Stripe_account_id
     FROM Payout po JOIN Farmer f ON f.Farmer_id = po.Farmer_id WHERE po.Payout_id = ?`, [payoutId]);
  if (!po) return { status: 404, error: 'Payout not found.' };
  if (po.Status !== 'Requested') return { status: 409, error: 'This payout was already handled.' };
  if (!po.Stripe_account_id) return { status: 409, error: 'This farmer hasn\'t connected a Stripe account yet.' };
  const [items] = await db.query(
    `SELECT pi.Order_id, pi.Amount, pay.Amount AS Order_total, pay.Stripe_trans_id
     FROM Payout_Item pi LEFT JOIN Payment pay ON pay.Order_id = pi.Order_id WHERE pi.Payout_id = ?`, [payoutId]);
  const missing = items.filter(i => !i.Stripe_trans_id).map(i => orderNumber(i.Order_id));
  if (missing.length) {
    return { status: 409, error: `${missing.join(', ')} ${missing.length === 1 ? 'was' : 'were'} not paid through Stripe (older test orders), so this payout can't be sent through Stripe. Use "Mark as paid" if you paid the farmer another way.` };
  }
  const done = po.Stripe_transfers ? JSON.parse(po.Stripe_transfers) : {};
  for (const item of items) {
    if (done[item.Order_id]) continue;   // already sent on an earlier try
    const intent = await stripe.paymentIntents.retrieve(item.Stripe_trans_id, { expand: ['latest_charge.balance_transaction'] });
    const charge = intent.latest_charge;
    const bt = charge && charge.balance_transaction;
    if (!charge || !bt) throw Object.assign(new Error(`Stripe has no completed charge for ${orderNumber(item.Order_id)}.`), { status: 409 });
    // The farmer's share of what Stripe received for this order (Stripe converts J$ to the platform's currency)
    const share = Math.min(1, Number(item.Amount) / Number(item.Order_total));
    const amount = Math.floor(bt.amount * share);
    const transfer = await stripe.transfers.create({
      amount,
      currency: bt.currency,
      destination: po.Stripe_account_id,
      source_transaction: charge.id,
      transfer_group: payoutRef(payoutId),
      description: `${payoutRef(payoutId)} · order ${orderNumber(item.Order_id)}`,
      metadata: { payout: payoutRef(payoutId), order: orderNumber(item.Order_id), jmd: String(item.Amount) }
    }, { idempotencyKey: `${payoutRef(payoutId)}-${item.Order_id}-${po.Stripe_account_id}` });
    done[item.Order_id] = transfer.id;
    await db.query('UPDATE Payout SET Stripe_transfers = ? WHERE Payout_id = ?', [JSON.stringify(done), payoutId]);
  }
  return { ok: true, transfers: Object.values(done) };
}

app.post('/api/admin/payouts/:id/:action', adminOnly('orders'), async (req, res, next) => {
  try {
    const action = req.params.action;
    const payoutId = Number(req.params.id);
    if (!['send', 'paid', 'cancel'].includes(action)) return res.status(404).json({ error: 'Unknown action.' });
    if (action === 'send') {
      if (!stripe) return res.status(503).json({ error: 'Payouts aren\'t available right now. Please try again later.' });
      let out;
      try {
        out = await sendPayoutWithStripe(payoutId);
      } catch (err) {
        console.error('Stripe payout failed:', err.type || '', err.message);
        return res.status(err.status || 502).json({ error: err.status ? err.message : stripeProblem(err, 'The payout was not sent.') });
      }
      if (out.error) return res.status(out.status).json({ error: out.error });
      await db.query(
        "UPDATE Payout SET Status = 'Paid', Paid_at = NOW(), Paid_by = ?, Note = 'Sent through Stripe' WHERE Payout_id = ? AND Status = 'Requested'",
        [req.user.admin.adminId, payoutId]);
      return res.json({ ok: true, transfers: out.transfers });
    }
    const [result] = await db.query(
      action === 'paid'
        ? "UPDATE Payout SET Status = 'Paid', Paid_at = NOW(), Paid_by = ?, Note = 'Marked as paid by hand' WHERE Payout_id = ? AND Status = 'Requested'"
        : "UPDATE Payout SET Status = 'Cancelled', Paid_by = ? WHERE Payout_id = ? AND Status = 'Requested'",
      [req.user.admin.adminId, payoutId]);
    if (!result.affectedRows) return res.status(409).json({ error: 'This payout was already handled.' });
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});


// =========================================
// ROUTES: PERSONAL SETTINGS (settings.html)
// =========================================
const SETTING_COLUMNS = {
  notifyOrders: 'Notify_orders', notifyMessages: 'Notify_messages', notifyCases: 'Notify_cases',
  notifyListings: 'Notify_listings', showFarmPage: 'Show_farm_page'
};
async function userSettings(userId) {
  const prefs = { notifyOrders: true, notifyMessages: true, notifyCases: true, notifyListings: true, showFarmPage: true };
  try {
    const [rows] = await db.query('SELECT * FROM User_Setting WHERE User_id = ?', [userId]);
    if (rows[0]) for (const [key, col] of Object.entries(SETTING_COLUMNS)) prefs[key] = !!rows[0][col];
  } catch (err) {
    if (err.code !== 'ER_NO_SUCH_TABLE') throw err;   // before "npm run update-database"
  }
  return prefs;
}
async function mustChangePassword(userId) {
  try {
    const [rows] = await db.query('SELECT Must_change_password FROM `User` WHERE User_id = ?', [userId]);
    return !!(rows[0] && Number(rows[0].Must_change_password));
  } catch (err) {
    if (err.code === 'ER_BAD_FIELD_ERROR') return false;
    throw err;
  }
}

app.get('/api/settings', requireSignedIn, async (req, res, next) => {
  try {
    const u = req.user;
    res.json({
      user: { firstName: u.firstName, lastName: u.lastName, email: u.email, role: u.role,
        farmerId: u.farmer ? u.farmer.farmerId : null, farmName: u.farmer ? u.farmer.farmName : null },
      settings: await userSettings(u.id),
      mustChangePassword: await mustChangePassword(u.id),
      supportEmail: (await getSettings()).supportEmail
    });
  } catch (err) {
    next(err);
  }
});

app.post('/api/settings', requireSignedIn, async (req, res, next) => {
  try {
    const values = Object.entries(SETTING_COLUMNS).map(([key]) => (req.body[key] ? 1 : 0));
    await db.query(
      `INSERT INTO User_Setting (User_id, ${Object.values(SETTING_COLUMNS).join(', ')}) VALUES (?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE ${Object.values(SETTING_COLUMNS).map(c => `${c} = VALUES(${c})`).join(', ')}`,
      [req.user.id, ...values]);
    res.json({ settings: await userSettings(req.user.id) });
  } catch (err) {
    next(err);
  }
});

// Everything the site holds about you, as a file (no password)
app.get('/api/settings/my-data', requireSignedIn, async (req, res, next) => {
  try {
    const u = req.user;
    const data = { exported: new Date().toISOString(), account: { ...u, settings: await userSettings(u.id) } };
    if (u.farmer) {
      data.farm = await farmDetails(u.farmer.farmerId);
      const [listings] = await db.query('SELECT Product_id, Name, Category, Price, Unit, Quantity, Status, Created_at FROM Product WHERE Farmer_id = ?', [u.farmer.farmerId]);
      data.listings = listings;
      data.earnings = await farmerEarnings(u.farmer.farmerId);
    }
    if (u.customerId) {
      const [orders] = await db.query(
        `SELECT o.Order_id, o.Order_date, o.Status, o.Delivery_method, o.Delivery_address, o.Delivery_parish, p.Amount
         FROM \`Order\` o LEFT JOIN Payment p ON p.Order_id = o.Order_id WHERE o.Customer_id = ?`, [u.customerId]);
      data.orders = orders;
      const [reviews] = await db.query('SELECT Product_id, Rating, Comment FROM Review WHERE Customer_id = ?', [u.customerId]).catch(() => [[]]);
      data.reviews = reviews;
    }
    try {
      const [messages] = await db.query(
        `SELECT m.Conversation_id, m.Sender_role, m.Body, m.Created_at FROM Message m JOIN Conversation c ON c.Conversation_id = m.Conversation_id
         WHERE ${u.customerId ? 'c.Customer_id' : 'c.Farmer_id'} = ? ORDER BY m.Message_id`,
        [u.customerId || (u.farmer ? u.farmer.farmerId : 0)]);
      data.messages = messages;
    } catch (err) {
      if (err.code !== 'ER_NO_SUCH_TABLE') throw err;
    }
    res.set('Content-Disposition', `attachment; filename="agri-connect-my-data-${jamaicaDay(new Date())}.json"`);
    res.type('application/json').send(JSON.stringify(data, null, 2));
  } catch (err) {
    next(err);
  }
});


// =========================================
// UNKNOWN ADDRESSES + ERRORS
// (A page that doesn't exist gets an empty 404, so the browser shows its own
//  "This page can't be found / HTTP ERROR 404" page.)
// =========================================

// Unknown API address
app.use('/api', (req, res) => {
  res.status(404).json({ error: 'Not found.' });
});

// Unknown page
app.use((req, res) => {
  res.status(404).end();
});

// Errors (bad uploads, database problems)
app.use((err, req, res, next) => {
  if (err instanceof multer.MulterError) {
    const messages = {
      LIMIT_FILE_SIZE: 'Each file must be 10 MB or smaller.',
      LIMIT_FILE_COUNT: 'Please choose up to 5 photos.',
      LIMIT_UNEXPECTED_FILE: 'Please choose up to 5 photos.'
    };
    removeUploadedFiles(req);
    return res.status(400).json({ error: messages[err.code] || 'There was a problem with the uploaded files.' });
  }
  if (err.status === 400) {
    removeUploadedFiles(req);
    return res.status(400).json({ error: err.message });
  }
  if (err.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'The request could not be read.' });
  }
  if (err.code === 'ER_NO_SUCH_TABLE' || err.code === 'ER_BAD_FIELD_ERROR') {
    console.error('The database is missing a table or column. Run "npm run update-database", then start the server again.\n', err.message);
    return res.status(503).json({ error: 'The database needs updating. Run "npm run update-database" in VS Code, then try again.' });
  }
  if (err.code === 'ER_USER_LIMIT_REACHED' || err.code === 'ER_CON_COUNT_ERROR') {
    console.error('Database is full: all 5 connections are in use. Close MySQL Workbench, ' +
      "disconnect VS Code's SQLTools, and stop any other copy of this server.");
    return res.status(503).json({ error: 'The database is busy right now. Please try again in a moment.' });
  }
  console.error(err);
  res.status(500).json({ error: 'Something went wrong on our side. Please try again.' });
});


const PORT = process.env.PORT || 3000;
const server = app.listen(PORT, () => console.log(`Agri Connect running at http://localhost:${PORT}`));
server.on('error', err => {
  if (err.code === 'EADDRINUSE') {
    console.error(`\nPort ${PORT} is already in use: another copy of the Agri Connect server is still running.\n` +
      'Stop that copy first (close the terminal it is running in, or end "Node.js JavaScript Runtime" in Task Manager), then run start again.\n');
    process.exit(1);
  }
  throw err;
});
